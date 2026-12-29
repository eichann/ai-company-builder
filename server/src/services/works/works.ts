/**
 * 「任せた仕事」 (shared/core/works.ts): the one record a task cut out of a consultation lives in. The member's own session
 * only (routes/works.ts): the AI proposes a work as the app's card, and only the member's press hands it over.
 *
 * - **Who sees it**: its requester (everything) and its checker (what it is for and its state — never the folders it reads
 *   nor the conversation it came from). Anyone else, another company included: the one 404. Read with the membership as it
 *   is now (the guard), and the folders filtered by what the requester reads now.
 * - **What it may read**: folders the requester reads when it is handed (one answer for a folder they do not read and one
 *   that is private: never which). The run reads them as the requester, so it never reads more than they do.
 * - **Moves**: `WORK_MOVES` only, compare-and-set on the version the press saw (a stop on the version read now: a stop
 *   always wins over a progress report). A finished work never changes (a database trigger).
 * - **Running it** (概念の棚卸し 12-21 2-1, owner decision 3): a work keeps only the request — what it is for, when it is done,
 *   who checks, its one line and its result. Its execution is a run of the run core (`ai_runs`, subject kind `work`, step
 *   `WORK_CLOUD_RUN_STEP`): claim, generation, lease and where a failure goes are the run's. This service answers only whether a
 *   run may take the work (`runSubjects`) and what the work becomes when the run ends. A work still held under the hold of the
 *   builds before (`lease_id`, `lease_until`) finishes on it (`cloudMayContinue` … `cloudReturned`); no run takes such a work,
 *   and nothing makes such a hold any more.
 * - **Checking it** (概念の棚卸し 12-21 2-8, owner decision 7): a work whose checker is another member asks them with one やること,
 *   theirs alone, made with the finish; its 完了 ends the work (the one way a check ends). A work its requester checks
 *   themselves makes none. A work that moves on before the check takes the やること back.
 * - Logs carry ids and codes only — never a title, a goal or a folder.
 */
import { aiStopCovers, type AiStopPolicyLike } from '../../../shared/core/agent-stop'
import { AI_RUN_PERSON_STATES, WORK_CLOUD_RUN_STEP } from '../../../shared/core/ai-runs'
import {
  WORK_CLOUD_LEASE_MS, WORK_CONVERSATION_GONE, WORK_CONVERSATION_KEPT_MS, WORK_MOVES, WORK_NOT_CONNECTED_RETRY_MS, WORK_OPEN_PER_MEMBER, WORK_CLOUD_REASON_WORDS, WORK_KINDS, WORK_PC_ONLY_REFUSED, WORK_PLACES, WORK_TURNS_MAX, parseWorkConversation, parseWorkFollowUp, parseWorkProgress, parseWorkResult, isWorkId, newWorkId, parseWorkInput, workCloudReason, workCloudWaitOf, workLine, workMoveAllowed, workStart,
  type WorkCloudReason, type WorkInput, type WorkKind, type WorkMove, type WorkRunPlace, type WorkState,
} from '../../../shared/core/works'
import type { CloudWorkFollowUp } from '../../../shared/types/cloud-runner'
import type { WorkStartAnswer, WorkView } from '../../../shared/types/works'
import type { SafeLog } from '../../lib/error-log'
import { logCode, logErrorName, logId } from '../../lib/error-log'
import type { Clock, IdGenerator } from '../../ports/clock'
import type { CompanyDataSource } from '../../ports/company-data'
import type { MembershipRepository } from '../../ports/memberships'
import type { Transactions } from '../../ports/transactions'
import type { RunSubjects } from '../../ports/run-subjects'
import type { WorkCheckTaskWriter, WorkCloudHandoff, WorkPageEnd, WorkRepository, WorkRow } from '../../ports/works'
import { WORK_CHECK_ACTOR } from '../../../shared/core/core-types'
import { newRecordId } from '../../../shared/core/records'
import { memberNow, type Member } from '../access'
import { ok, refuse, type Outcome, type Refusal } from '../outcome'
import { recordReader } from '../record-access'

const NOT_FOUND = () => refuse('not-found', '任せた仕事が見つかりません。', { code: 'WORK_NOT_FOUND' })
const BAD_INPUT = (problems: string[]) => refuse('bad-request', '任せる仕事の内容に正しくないところがあります。', { code: 'BAD_WORK', problems })
/** One answer for a folder that is not the member's to read and one that is private: never which. */
const PLACE_REFUSED = () => refuse('conflict', '読めないフォルダが入っています。あなたが読めるフォルダだけにしてください。', { code: 'WORK_PLACE' })
const CHECKER_REFUSED = () => refuse('conflict', '確かめる人が、この会社のメンバーにいません。', { code: 'WORK_CHECKER' })
/** The cloud reads only what both read (`readAsAsked`): such a work would never start. Never which folder. */
const CHECKER_CANNOT_READ = () => refuse('conflict', '確かめる人が読めないフォルダが入っているため、始められません。フォルダか、確かめる人を選び直してください。', { code: 'WORK_CHECKER_PLACE' })
const TOO_MANY = () => refuse('conflict', `まだ終わっていない任せた仕事が${WORK_OPEN_PER_MEMBER}件あります。どれかを終えるか止めてから、もう一度任せてください。`, { code: 'WORK_LIMIT' })
const CHANGED = () => refuse('conflict', 'この仕事は、表示のあとに変わりました。読み直してから、もう一度押してください。', { code: 'WORK_CHANGED' })
const NOT_NOW = (move: WorkMove) => refuse('conflict', move === 'stop' ? 'この仕事はもう終わっています。'
  : move === 'followUp' ? '続けて頼めるのは、できあがって確認を待っているときです。' : 'この仕事は、もう任せたあとです。', { code: 'WORK_STATE' })
const FOLLOW_UP_CLOSED = () => refuse('conflict', 'この仕事には、今は続けて頼めません。', { code: 'WORK_FOLLOW_UP' })
const CONVERSATION_ENDED = () => refuse('conflict', '前のやりとりがもう残っていないため、続けて頼めません。新しく頼み直してください。', { code: 'WORK_CONVERSATION_ENDED' })
const CONVERSATION_UNKNOWN = () => refuse('conflict', '前のやりとりを続けられるか、今は確かめられませんでした。少し待ってから、もう一度押してください。', { code: 'WORK_CONVERSATION_UNKNOWN' })
const TOO_MANY_TURNS = () => refuse('conflict', `続けて頼めるのは${WORK_TURNS_MAX - 1}回までです。新しく頼み直してください。`, { code: 'WORK_TURNS' })
const NOT_YOURS = () => refuse('forbidden', 'これは、仕事を任せた本人だけができます。', { code: 'WORK_NOT_REQUESTER' })
/** A run may not take the work now (moved on, stopped, held under an older build's hold, not the cloud's to run). */
const NOT_RUNNABLE = () => refuse('conflict', 'この仕事は、いまは進められません。', { code: 'WORK_NOT_RUNNABLE' })
/** The runner's run no longer holds the work (stopped, moved on, left): the runner's contract code for it (shared/types/cloud-runner.ts). */
const RUN_GONE = () => refuse('conflict', 'この仕事は、もうこの実行係のものではありません。', { code: 'RUN_SUPERSEDED' })
/** A run's finish without what it made: not a finish (the run stays as it was). */
const NO_RESULT = () => refuse('bad-request', 'できたものの無い「終わった」は受けません。', { code: 'WORK_NO_RESULT' })

/** Nothing would start the work as asked: refused before it is made or handed over, in the words of what to do instead. */
const CANNOT_START = (reason: WorkCloudReason) =>
  refuse('conflict', reason === 'PC_ONLY' ? WORK_PC_ONLY_REFUSED : WORK_CLOUD_REASON_WORDS[reason], { code: 'WORK_CANNOT_START', reason })

/** How long the runner is waited for when asked whether the member is connected (no answer: not known, the press goes on). */
const CONNECTED_WAIT_MS = 5_000
/** How many works a sweep reads at a time (it reads every page). */
const SWEEP_MAX = 200
/** How long a sweep waits for the dispatch's answer to one offer (no answer: not taken, asked again next time). */
const OFFER_WAIT_MS = 30_000
/** At most this many offers per company in one sweep (the rest wait for the next minute's). */
const OFFERS_PER_SWEEP = 10
const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('timeout')), ms)
  p.then(v => { clearTimeout(t); resolve(v) }, e => { clearTimeout(t); reject(e) })
})

/**
 * What the checker's やること says to do (the result is read where works are: the phone page's 「確かめる仕事」), with what was asked —
 * the checker sees that on the work already — so two works of one title are told apart.
 */
const checkPurpose = (goal: string) =>
  `AI に任せた仕事ができあがりました。スマホのページの「確かめる仕事」でできたものを読み、よければこのやることを完了にしてください。\n\n頼まれた内容：${goal.length <= 300 ? goal : `${goal.slice(0, 300)}…`}`

/**
 * Every work of a sweep's query, read a page at a time: works nothing can be done for (their people stopped or gone) never hide
 * the ones behind them (4原則の点検 12-21, finding 3).
 */
function* everyPage(read: (limit: number, after: WorkPageEnd | null) => WorkRow[]): Generator<WorkRow> {
  for (let page = read(SWEEP_MAX, null); page.length > 0; page = read(SWEEP_MAX, page[page.length - 1])) yield* page
}

/** How many works a list answers. */
export const WORKS_LISTED = 100

export interface WorkServiceDeps {
  works: WorkRepository
  memberships: Pick<MembershipRepository, 'roleOf'>
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  /** The stop in force for a member (agentStops.policyFor): a stopped member's work never goes to the cloud. */
  aiStops: (member: Pick<Member, 'companyId' | 'userId'>) => AiStopPolicyLike
  /** Is `path` an existing folder of the company? One refusal for a folder not there and one not the member's to read. */
  placeExists: (companyId: string, path: string) => Promise<boolean>
  /**
   * The hand-over to the cloud through the dispatch (ports/works.ts `WorkCloudHandoff`). Absent / null: this server hands no
   * work to the cloud (nothing can be handed over then, and it says why).
   */
  handoff?: WorkCloudHandoff | null
  /**
   * ［続けて頼む］ is offered (クラウド実行 付録F) only once the deployed runner carries a conversation on
   * (`CLOUD_RUNNER_FOLLOW_UPS=on`): a runner that does not know follow-ups would do the first request again. Absent: never.
   */
  followUps?: boolean
  /** The member as they are in the company now (services/access.ts `memberOf`): whose rights a cloud turn's folders are read with. */
  memberOf: (companyId: string, userId: string) => Member | null
  log: SafeLog
  /** One transaction for a stop and its run's end (absent: one after the other). */
  transactions?: Transactions
  /** End the work's open run for good (the run core's, services/ai-runs.ts `endOf`): a stopped work's run never goes on. */
  endRun?: (companyId: string, workId: string, code: string) => void
  /**
   * The checker's やること: the records' service writer, and whether やること are made for this member by themselves (「画面に出す物」).
   * Absent: none is made (the checker still finds the work in 「確かめる仕事」).
   */
  checkTasks?: { writer: WorkCheckTaskWriter; madeFor: (companyId: string, userId: string) => boolean }
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const versionOf = (body: unknown): number | null => (isObject(body) && Number.isInteger(body.version) && (body.version as number) >= 1 ? body.version as number : null)

export function createWorkService(deps: WorkServiceDeps) {
  const { works, clock } = deps
  /** When each member's subscription was last seen connected (`cloudConnected`), in this process. */
  const connectedSince = new Map<string, number>()
  const memberKey = (companyId: string, userId: string) => `${companyId}\u0000${userId}`
  /** A 「not connected」 refusal kept before the member was seen connected: no longer true. */
  const connectedSinceRefusal = (row: WorkRow) =>
    (connectedSince.get(memberKey(row.companyId, row.userId)) ?? -Infinity) >= Date.parse(row.updatedAt)

  function readerOf(member: Member) {
    return recordReader(member, deps.companyData.forCompany(member.companyId).scopes.listWithRules())
  }

  /** What the start of a member's work depends on now, whatever the work. */
  const startFacts = (owner: { companyId: string; userId: string }) => ({
    offered: !!deps.handoff,
    connected: deps.handoff?.connected(owner.companyId, owner.userId) ?? false,
    stopped: aiStopCovers(deps.aiStops({ companyId: owner.companyId, userId: owner.userId }), 'unattended-run'),
  })
  /** The same with the runner itself asked whether the member is connected (not answered: as the server knows it). */
  async function startFactsAsked(member: Member) {
    const known = startFacts(member)
    if (!known.offered || !known.connected || known.stopped || !deps.handoff?.connectedNow) return known
    const connected = await withTimeout(deps.handoff.connectedNow(member.companyId, member.userId), CONNECTED_WAIT_MS).catch(() => null)
    return { ...startFacts(member), ...(connected === false ? { connected: false } : {}) }
  }

  function cloudOf(row: WorkRow): WorkCloudReason | null {
    return workCloudReason({ state: row.state, place: row.place, kind: row.kind, ...startFacts(row) })
  }
  /** ［クラウドで始める］: not started, kept for the PC only (nothing starts it there), and the cloud could take it. */
  const mayMoveToCloud = (row: WorkRow) =>
    (row.state === 'draft' || row.state === 'waiting') && row.place === 'pc' && cloudOf({ ...row, place: 'cloud' }) === null

  /**
   * The work as `viewer` reads it. Its requester: everything (the folders they still read). Its checker: what it is for and
   * its state only — no folders, no conversation, no progress, no runner and no cloud facts (those are the requester's).
   */
  function view(row: WorkRow, viewer: Member): WorkView {
    const own = row.userId === viewer.userId
    const reads = own ? readerOf(viewer) : null
    const inputs = reads ? row.inputs.filter(p => reads.file(p)) : []
    const cloud = own ? cloudOf(row) : null
    const progress = !own || row.progressDone === null || row.progressUnit === null ? null
      : { done: row.progressDone, total: row.progressTotal, unit: row.progressUnit, step: row.progressStep }
    // Why the cloud did not take it: the requester's, and only while it still waits (a cloud fact, like `cloud`).
    const kept = own && row.state === 'waiting' ? row.cloudWait ?? null : null
    const cloudWait = kept === 'NOT_CONNECTED' && connectedSinceRefusal(row) ? null : kept
    const turn = row.turn ?? 1
    // Its run waits for a person, or nobody may read what it needs any more: its requester is told it will not start.
    const blocked = !own || row.state !== 'waiting' ? null : ended(row) ? 'ended' as const : turn > 1 && deps.followUps !== true ? 'followUpsOff' as const : waitsForPerson(row) ? 'stuck' as const : cloud === null && !readAsAsked(row) ? 'unreadable' as const : null
    const toCloud = own && mayMoveToCloud(row)
    // What the cloud made, now or in a turn before: its requester's and its checker's, each only while they read every folder it
    // was made from now (the text may carry what those folders hold — Codex on the runner's works). The run read only what both
    // read (adapters/company-files.ts `runnerCompanyFiles`), so a private folder below those folders never reaches the checker.
    const made = (text: string | null | undefined): string | null => {
      if (!text) return null
      const reader = reads ?? readerOf(viewer)
      return row.inputs.every(p => reader.file(p)) ? text : null
    }
    // The turns are the requester's: the checker reads the present result alone.
    const turns = own && turn > 1 ? works.turns(row.companyId, row.id).map(t => ({ ...t, result: made(t.result) })) : []
    return {
      id: row.id, title: row.title, goal: row.goal, inputs, inputsHidden: own ? row.inputs.length - inputs.length : 0, doneWhen: row.doneWhen, due: row.due,
      requesterId: row.userId, checkerId: row.checkerId, place: row.place, kind: row.kind, source: row.source,
      conversationId: own ? row.conversationId : null, state: row.state, runner: own ? row.runner : null, progress, cloud, cloudWait,
      line: workLine({ state: row.state, place: row.place, kind: row.kind, runner: own ? row.runner : null, progress, cloud, cloudWait, readerChecks: !own && row.checkerId === viewer.userId, blocked, toCloud, followUp: turn > 1 }),
      can: {
        confirm: own && workMoveAllowed('confirm', row.state) && cloud === null,
        drop: own && workMoveAllowed('drop', row.state),
        stop: own && workMoveAllowed('stop', row.state),
        toCloud,
        followUp: own && followUpOpen(row),
      },
      turn, turns,
      result: made(row.result),
      version: row.version, createdAt: row.createdAt, updatedAt: row.updatedAt,
    }
  }

  /**
   * The conversation the member's runner keeps for the work, while it can be carried on: gone with the runner (disconnected,
   * left) and after `WORK_CONVERSATION_KEPT_MS` — a run that has it already goes on to its end.
   */
  function conversationOf(row: WorkRow): string | null {
    const kept = works.conversationOf(row.companyId, row.id)
    return kept && (row.state === 'running' || Date.parse(kept.keptAt) + WORK_CONVERSATION_KEPT_MS > clock.nowMs()) ? kept.id : null
  }
  /** A follow-up that has nothing left to carry on: it never starts (its requester stops it and asks anew). */
  const ended = (row: WorkRow) => (row.turn ?? 1) > 1 && conversationOf(row) === null

  /**
   * ［続けて頼む］ is offered on this work now: switched on, waiting for its check, turns left, its conversation kept, and the cloud
   * could run it as asked (`runnable`; else the turn would only wait).
   */
  function followUpOpen(row: WorkRow): boolean {
    return deps.followUps === true && workMoveAllowed('followUp', row.state) && (row.turn ?? 1) < WORK_TURNS_MAX && conversationOf(row) !== null && runnable(row)
  }

  /** The member's runner says it can carry the conversation on now (false: it cannot; null: it does not say). */
  const runnerKeeps = (row: WorkRow, conversation: string): Promise<boolean | null> =>
    withTimeout(deps.handoff?.conversationKept?.(row.companyId, row.userId, row.id, conversation) ?? Promise.resolve(null), CONNECTED_WAIT_MS).catch(() => null)

  /** A run may start this work now: `runnable`, and a follow-up only while they are switched on and its conversation is kept. */
  const mayStart = (row: WorkRow) => runnable(row) && ((row.turn ?? 1) === 1 || (deps.followUps === true && !ended(row)))

  /** The work if `viewer` may see it: its requester, or its checker once it was handed. Anyone else: null (the one 404). */
  function visible(viewer: Member, workId: unknown): WorkRow | null {
    if (!isWorkId(workId)) return null
    const row = works.byId(viewer.companyId, workId)
    if (!row) return null
    if (row.userId === viewer.userId) return row
    // A draft (and a draft dropped) was never handed: its checker never sees it.
    return row.checkerId === viewer.userId && row.state !== 'draft' && row.state !== 'dropped' ? row : null
  }

  /**
   * May the requester hand this over now: every folder exists and is theirs to read (one answer for both), and the checker
   * is still a member who reads them too (else no run could take it). Read again after the awaits (a private folder made, or its readers changed, meanwhile counts).
   */
  async function handable(member: Member, inputs: readonly string[], checker: string): Promise<Outcome<true>> {
    if (checker !== member.userId && deps.memberships.roleOf(member.companyId, checker) === null) return CHECKER_REFUSED()
    if (!inputs.every(p => readerOf(member).file(p))) return PLACE_REFUSED()
    for (const p of inputs) {
      let exists = false
      try { exists = await deps.placeExists(member.companyId, p) } catch { exists = false }
      if (!exists) return PLACE_REFUSED()
    }
    const now = memberNow((c, u) => deps.memberships.roleOf(c, u), member.companyId, member.userId)
    if (now === null) return NOT_FOUND()
    const reads = readerOf(now)
    if (!inputs.every(p => reads.file(p))) return PLACE_REFUSED()
    const checks = checker === member.userId ? now : deps.memberOf(member.companyId, checker)
    if (checks === null) return CHECKER_REFUSED()
    const checkerReads = readerOf(checks)
    return inputs.every(p => checkerReads.file(p)) ? ok(true) : CHECKER_CANNOT_READ()
  }

  /** A new work of the member's, as they asked it. */
  function rowOf(member: Member, input: WorkInput, state: WorkState): WorkRow {
    const at = clock.now()
    return {
      companyId: member.companyId, id: newWorkId(deps.ids.newId().replace(/-/g, '').toLowerCase()),
      userId: member.userId, title: input.title, goal: input.goal, inputs: input.inputs, doneWhen: input.doneWhen, due: input.due, checkerId: input.checker ?? member.userId,
      place: input.place, kind: input.kind, source: input.source, conversationId: input.conversationId, ref: input.ref,
      state, runner: null, leaseUntil: null, leaseId: null,
      progressDone: null, progressTotal: null, progressUnit: null, progressStep: null, version: 1, createdAt: at, updatedAt: at,
    }
  }

  /** A requester's move, compare-and-set at `version` (null: the version read now). */
  function moveOwn(member: Member, workId: string, move: WorkMove, version: number | null, place?: WorkRunPlace): Outcome<WorkView> {
    const row = visible(member, workId)
    if (!row) return NOT_FOUND()
    if (row.userId !== member.userId) return NOT_YOURS()
    if (version !== null && version !== row.version) return CHANGED()
    if (!workMoveAllowed(move, row.state)) return NOT_NOW(move)
    const rule = WORK_MOVES[move]
    // A stop is not bound to a version: one update over the stoppable states, whatever a runner wrote meanwhile.
    const moved = works.move(member.companyId, row.id, move === 'stop' ? null : row.version, rule.from, {
      state: rule.to,
      ...(place ? { place } : {}),
      // A stopped work holds nothing: the PC's or the cloud's lease ends with it.
      ...(move === 'stop' ? { runner: null, leaseUntil: null, leaseId: null } : {}),
    }, clock.now())
    if (!moved) return CHANGED()
    deps.log.info('works', 'A work moved', { work: logId(row.id), move: logCode(move) })
    return ok(view(works.byId(member.companyId, row.id)!, member))
  }

  /** The work the cloud holds under this hold id now — running, the cloud's, this id, its hold not lapsed — or null. */
  const cloudHeld = (companyId: string, workId: string, leaseId: string): WorkRow | null => {
    const row = isWorkId(workId) ? works.byId(companyId, workId) : null
    if (!row || row.state !== 'running' || row.runner !== 'cloud' || row.leaseId !== leaseId) return null
    return row.leaseUntil !== null && Date.parse(row.leaseUntil) > clock.nowMs() ? row : null
  }
  /** The cloud may take or keep this work now: its own reasons (place, kind, connected, stop) and its member still a member. */
  const mayGoToCloud = (row: WorkRow) => cloudOf(row) === null && deps.memberships.roleOf(row.companyId, row.userId) !== null
  const later = (ms: number) => new Date(clock.nowMs() + ms).toISOString()
  /** Held under a hold of the builds before the run core took works over: only that hold's road finishes it. */
  const oldHold = (row: WorkRow) => row.leaseId !== null
  const runsOf = (row: WorkRow) => deps.companyData.forCompany(row.companyId).aiRuns.runsOf({ kind: 'work', id: row.id })
  /** The work's run not closed yet, if any (one per work at a time: the run core's open index). */
  const openRunOf = (row: WorkRow) => runsOf(row).find(r => r.closedAt === null) ?? null
  /** Its open run waits for a person (never taken again by itself). */
  function waitsForPerson(row: WorkRow): boolean {
    const r = openRunOf(row)
    return r !== null && (AI_RUN_PERSON_STATES as readonly string[]).includes(r.state)
  }
  /**
   * Whether a run may take the work now as far as its run is concerned: none open, or the one open is free to take — its
   * lease over, given back, or its retry time come (never one waiting for a person).
   */
  function runFree(row: WorkRow, nowMs: number): boolean {
    const r = openRunOf(row)
    if (!r) return true
    if (r.state === 'running') return r.claimExpiresAt !== null && Date.parse(r.claimExpiresAt) <= nowMs
    if (r.state === 'retry_later') return r.retryAt === null || Date.parse(r.retryAt) <= nowMs
    return r.state === 'open'
  }
  /** The work as its run holds it now: running, no older hold, this run its live one (state running, lease not over). */
  function heldByRun(companyId: string, workId: string, runId: string): WorkRow | null {
    const row = isWorkId(workId) ? works.byId(companyId, workId) : null
    if (!row || row.state !== 'running' || oldHold(row)) return null
    const r = deps.companyData.forCompany(companyId).aiRuns.byId(runId)
    if (!r || r.subject.kind !== 'work' || r.subject.id !== workId || r.state !== 'running') return null
    return r.claimExpiresAt !== null && Date.parse(r.claimExpiresAt) > clock.nowMs() ? row : null
  }
  /** Who reads what a run makes: its requester, then its checker if another. */
  const readersOf = (row: WorkRow) => (row.checkerId === row.userId ? [row.userId] : [row.userId, row.checkerId])
  /**
   * Whether the work can still be done as asked: its requester and its checker (if another) are members and read every folder it
   * names now (Codex on #1369: what is made of a folder its checker does not read could never be shown to them).
   */
  function readAsAsked(row: WorkRow): boolean {
    return readersOf(row).every(userId => {
      const reader = deps.memberOf(row.companyId, userId)
      if (reader === null) return false
      const reads = readerOf(reader)
      return row.inputs.every(p => reads.file(p))
    })
  }
  /** The cloud's run may go on with the work now: the cloud may take it, and it can still be done as asked. */
  const runnable = (row: WorkRow) => mayGoToCloud(row) && readAsAsked(row)
  /**
   * What the cloud runner is to do for this work (its claim): the work's own words, the folders it may read and what was saved
   * so far — or null when it may not run now (`runnable`): a folder someone no longer reads is never named to the runner.
   */
  function turnOf(row: WorkRow): { workId: string; title: string; goal: string; doneWhen: string; due: string | null; inputs: string[]; progress: { done: number; total: number | null; unit: string | null; step: string | null } | null; turn: number; followUp: CloudWorkFollowUp | null } | null {
    if (!runnable(row)) return null
    const progress = row.progressDone === null ? null : { done: row.progressDone, total: row.progressTotal, unit: row.progressUnit, step: row.progressStep }
    const turn = row.turn ?? 1
    const followUp = turn > 1 ? followUpOf(row, turn) : null
    // A follow-up without its conversation is not run at all (never started over without it).
    if (turn > 1 && followUp === null) return null
    return { workId: row.id, title: row.title, goal: row.goal, doneWhen: row.doneWhen, due: row.due, inputs: [...row.inputs], progress, turn, followUp }
  }
  /** A follow-up turn as the runner reads it (付録F): the request, and the conversation of its own it is to carry on. */
  function followUpOf(row: WorkRow, turn: number): CloudWorkFollowUp | null {
    const request = works.turns(row.companyId, row.id).find(t => t.turn === turn)?.request ?? null
    const conversation = conversationOf(row)
    return request === null || conversation === null ? null : { request, conversation }
  }

  /**
   * A finished work's one 「確かめる」 for its checker (another member), in the finish's own transaction: owner-only for them (they
   * see the work's title already; the result stays on the work, read under its own rule). Its id, or null when none was made.
   */
  function askCheck(row: WorkRow): string | null {
    const tasks = deps.checkTasks
    if (!tasks || row.checkerId === row.userId || !tasks.madeFor(row.companyId, row.checkerId)) return null
    if (!deps.companyData.forCompany(row.companyId).records.settings().enabled) return null
    const id = newRecordId('task', deps.ids.newId())
    const made = tasks.writer.create(row.companyId, {
      type: 'task', id, title: `確かめる：${row.title}`, personalOwner: row.checkerId, actor: WORK_CHECK_ACTOR, note: '任せた仕事ができあがりました',
      fields: { assignee: row.checkerId, requested_by: row.checkerId, purpose: checkPurpose(row.goal) },
      // No notice of its own (as a job's やること): it is in 「あなたの番」 — and nothing is sent for a finish that rolls back.
      quiet: true,
    })
    if (!made.ok) deps.log.warn('works', 'A check was not asked', { work: logId(row.id), code: logCode(made.reason) })
    return made.ok ? id : null
  }
  /** The work moved on before its check ended: its やること is taken back (one the checker already closed stays as it is). */
  function takeCheckBack(row: WorkRow, note: string): void {
    if (!deps.checkTasks || !row.checkTaskId) return
    const task = deps.companyData.forCompany(row.companyId).records.states([row.checkTaskId])[0]
    if (!task || !['todo', 'in_progress', 'waiting', 'review', 'declined', 'preparing'].includes(task.state ?? '')) return
    const taken = deps.checkTasks.writer.transition(row.companyId, {
      recordId: row.checkTaskId, action: 'dismiss', expectedVersion: task.version, to: 'dismissed', note, quiet: true, actor: WORK_CHECK_ACTOR,
    })
    if (!taken.ok) deps.log.warn('works', 'A check was not taken back', { work: logId(row.id), code: logCode(taken.reason) })
  }
  /**
   * The やること was finished: the work is done — only from `check`, only the one its last finish asked, and only when its checker
   * finished it (their own AI at their request counts as them; someone it was handed to does not: they may not even read it) —
   * and only while it is still finished (one its checker opened again is no check, whatever its ledger says it once was).
   */
  function checked(row: WorkRow): void {
    if (!row.checkTaskId) return
    const records = deps.companyData.forCompany(row.companyId).records
    if (records.states([row.checkTaskId])[0]?.state !== 'done') return
    const task = records.ledger(row.checkTaskId).filter(e => e.toState === 'done' && e.fromState !== 'done').at(-1)
    if (task?.actorId !== row.checkerId) return
    if (works.move(row.companyId, row.id, row.version, ['check'], { state: 'done' }, clock.now())) deps.log.info('works', 'A work was checked', { work: logId(row.id) })
  }

  /**
   * The work as a run's subject (ports/run-subjects.ts; the run core asks, services/ai-runs.ts): only its requester's own cloud
   * runner's run (`WORK_CLOUD_RUN_STEP`), only a work handed over and waiting — or running under its own run, never under an
   * older build's hold — that the cloud may take and can do as asked; the run takes it in the claim's transaction, and its
   * finish moves it (done → waiting for its checker with what it made; anything else → waiting again).
   */
  const runSubjects: RunSubjects<Refusal> = {
    resolve(member, subject, step) {
      if (subject.kind !== 'work' || step !== WORK_CLOUD_RUN_STEP || !isWorkId(subject.id)) return NOT_FOUND()
      const row = works.byId(member.companyId, subject.id)
      if (!row || row.userId !== member.userId) return NOT_FOUND()
      if ((row.state !== 'waiting' && row.state !== 'running') || turnOf(row) === null) return NOT_RUNNABLE()
      return ok({ pin: null })
    },
    claiming(member, subject) {
      // First in the claim's transaction, before any run is looked at: a work held under an older build's hold, moved on, or not
      // the member's is not taken (the older hold's road finishes it: exactly one road runs a work).
      if (subject.kind !== 'work') return null
      const row = isWorkId(subject.id) ? works.byId(member.companyId, subject.id) : null
      if (!row || row.userId !== member.userId) return NOT_FOUND()
      return (row.state === 'waiting' || row.state === 'running') && !oldHold(row) ? null : NOT_RUNNABLE()
    },
    claimed(member, run) {
      // The run takes the work, in the claim's transaction (a compare-and-set: a stop or another move meanwhile rolls it back).
      // An older build's hold was refused first in this same transaction (`claiming`).
      const row = works.byId(member.companyId, run.subject.id)
      if (!row) return NOT_RUNNABLE()
      if (row.state === 'running') return null
      return row.state === 'waiting' && works.move(member.companyId, row.id, row.version, ['waiting'], { state: 'running', runner: 'cloud', leaseUntil: null, cloudWait: null }, clock.now()) ? null : NOT_RUNNABLE()
    },
    finishing(member, run, body) {
      const row = works.byId(member.companyId, run.subject.id)
      if (!row || row.state !== 'running' || oldHold(row)) return RUN_GONE()
      const p = body.progress === undefined ? null : parseWorkProgress(body.progress)
      const saved = p ? { progressDone: p.done, progressTotal: p.total, progressUnit: p.unit, progressStep: p.step } : {}
      const at = clock.now()
      if (run.state === 'done') {
        // What the cloud made, kept on the work (never in the repository): only while the cloud may still run it (stopped, left,
        // disconnected: no result), and a finish without one is not a finish.
        const made = body.result === undefined ? null : parseWorkResult(body.result)
        if (made === null) return NO_RESULT()
        if (!runnable(row)) return RUN_GONE()
        // A follow-up (付録F) is answered only by a run that names its turn and the conversation it carried on: a runner that does
        // not know follow-ups would have answered the first request again.
        const turn = row.turn ?? 1
        const carried = turn > 1 ? conversationOf(row) : null
        if (turn > 1 && (body.turn !== turn || carried === null || body.continued !== carried)) return RUN_GONE()
        if (!works.move(member.companyId, row.id, row.version, ['running'], { state: 'check', runner: null, result: made, checkTaskId: askCheck(row), ...saved }, at)) return RUN_GONE()
        // Only what the runner says it kept can be carried on (none: the result stands, and nothing is offered).
        works.keepConversation(member.companyId, row.id, parseWorkConversation(body.conversation), at)
        deps.log.info('works', 'A run finished a work', { work: logId(row.id) })
        return null
      }
      // Given back, failed or waiting for a person: the work waits again with what was saved. Whether and when a run takes it
      // again is the run's (its retry time, or a person).
      if (!works.move(member.companyId, row.id, row.version, ['running'], { state: 'waiting', runner: null, ...saved }, at)) return RUN_GONE()
      // The runner has no such conversation any more: nothing was run, and nothing says it can be carried on.
      if (isObject(body.failure) && body.failure.code === WORK_CONVERSATION_GONE) works.keepConversation(member.companyId, row.id, null, at)
      deps.log.info('works', 'A run gave a work back', { work: logId(row.id), state: logCode(run.state) })
      return null
    },
    renewRefusal(member, run) {
      // Stopped, left, disconnected, moved on, or no longer read by whom it is for: the runner stops its AI.
      const row = works.byId(member.companyId, run.subject.id)
      return row && row.state === 'running' && !oldHold(row) && runnable(row) ? null : RUN_GONE()
    },
    // A work's run reaches no record route and binds no record token: its runner reads through its own route only.
    routeRefusal() { return NOT_RUNNABLE() },
    hides(member, run) {
      const row = isWorkId(run.subject.id) ? works.byId(member.companyId, run.subject.id) : null
      return !row || row.userId !== member.userId
    },
    bindsTokens() { return false },
    afterDone() { /* the work moved in the finish (`finishing`) */ },
    afterFailed() { /* the work moved in the finish (`finishing`) */ },
  }

  return {
    /** The member's works (`mine`), or those they check (`check`). */
    list(member: Member, viewName: unknown): Outcome<{ works: WorkView[] }> {
      const rows = viewName === 'check' ? works.ofChecker(member.companyId, member.userId, WORKS_LISTED) : works.ofUser(member.companyId, member.userId, WORKS_LISTED)
      return ok({ works: rows.map(r => view(r, member)) })
    },

    get(member: Member, workId: unknown): Outcome<WorkView> {
      const row = visible(member, workId)
      return row ? ok(view(row, member)) : NOT_FOUND()
    },

    /**
     * What the member may hand over now (`workStart`), and the work this card's press (`ref`) already made, if any: what a screen
     * offers and says before anything is pressed.
     */
    async start(member: Member, kind: unknown, ref: unknown): Promise<Outcome<WorkStartAnswer>> {
      const asked = kind ?? 'company'
      if (!(WORK_KINDS as readonly unknown[]).includes(asked)) return BAD_INPUT(['kind'])
      const start = workStart({ ...await startFactsAsked(member), kind: asked as WorkKind })
      const made = typeof ref === 'string' && ref !== '' ? works.byRef(member.companyId, member.userId, ref) : null
      return ok({ ...start, work: made ? view(made, member) : null })
    },

    /**
     * Hand a work over (`confirm: true`, the chat card's press) or keep it as a draft to confirm (a phone request). The same
     * `ref` again (a press retried, a double press) answers the work it made: one press, one work.
     */
    async create(member: Member, raw: unknown): Promise<Outcome<WorkView>> {
      const parsed = parseWorkInput(raw)
      if (!parsed.ok) return BAD_INPUT(parsed.problems)
      const { input, confirm } = parsed
      // A press retried: the work it made, whatever changed since (it was checked when it was made).
      const made = input.ref ? works.byRef(member.companyId, member.userId, input.ref) : null
      if (made) return ok(view(made, member))
      // Nothing would start it (an older app still sends such places): never kept as a work that waits for ever.
      const cannot = workCloudReason({ state: 'draft', place: input.place, kind: input.kind, ...await startFactsAsked(member) })
      const checker = input.checker ?? member.userId
      const fits = cannot !== null ? CANNOT_START(cannot) : await handable(member, input.inputs, checker)
      // After the awaits, in one synchronous stretch (one process): the ref and the ceiling are read with the insert. The ref
      // first: a press that made its work meanwhile is answered with it, never refused.
      const again = input.ref ? works.byRef(member.companyId, member.userId, input.ref) : null
      if (again) return ok(view(again, member))
      if (!fits.ok) return fits
      if (works.openCount(member.companyId, member.userId) >= WORK_OPEN_PER_MEMBER) return TOO_MANY()
      const row = rowOf(member, input, confirm ? 'waiting' : 'draft')
      works.insert(row)
      deps.log.info('works', 'A work was made', { work: logId(row.id), source: logCode(input.source), state: logCode(row.state) })
      return ok(view(row, member))
    },

    /**
     * ［やめる］ on a card whose press may or may not have arrived (its answer was lost): the work that press (`ref`) made, as it is
     * now; or, none made, the press is kept as dropped — so it makes nothing when it arrives late (`create` answers a ref's work
     * first). No await: either this or the press comes first. Nothing is handed over, so nothing is checked — and the folders are not
     * kept: how many of them the member reads would tell a private folder from a missing one.
     */
    withdraw(member: Member, raw: unknown): Outcome<WorkView> {
      const parsed = parseWorkInput(raw)
      if (!parsed.ok || parsed.input.ref === null) return BAD_INPUT(parsed.ok ? ['ref'] : parsed.problems)
      const made = works.byRef(member.companyId, member.userId, parsed.input.ref)
      if (made) return ok(view(made, member))
      const row = rowOf(member, { ...parsed.input, inputs: [] }, 'dropped')
      works.insert(row)
      deps.log.info('works', 'A press was withdrawn', { work: logId(row.id) })
      return ok(view(row, member))
    },

    /**
     * ［任せる］ on a draft, at the version shown; the place may be chosen again on the same press. The folders and the checker
     * are checked again now (a draft may wait a while). With a place, also ［クラウドで始める］ on a waiting work kept for the PC
     * only: the member's own press, never moved silently.
     */
    async confirm(member: Member, workId: string, body: unknown): Promise<Outcome<WorkView>> {
      const version = versionOf(body)
      if (version === null) return BAD_INPUT(['version'])
      const place = isObject(body) ? body.place : undefined
      if (place !== undefined && !(WORK_PLACES as readonly unknown[]).includes(place)) return BAD_INPUT(['place'])
      const row = visible(member, workId)
      const move: WorkMove = row?.state === 'waiting' && row.place === 'pc' && place !== undefined ? 'toCloud' : 'confirm'
      if (row && row.userId === member.userId && workMoveAllowed(move, row.state)) {
        const cannot = workCloudReason({ state: row.state, place: (place ?? row.place) as WorkRunPlace, kind: row.kind, ...await startFactsAsked(member) })
        if (cannot !== null) return CANNOT_START(cannot)
        const fits = await handable(member, row.inputs, row.checkerId)
        if (!fits.ok) return fits
      }
      return moveOwn(member, workId, move, version, place as WorkRunPlace | undefined)
    },

    drop(member: Member, workId: string, body: unknown): Outcome<WorkView> {
      const version = versionOf(body)
      if (version === null) return BAD_INPUT(['version'])
      return moveOwn(member, workId, 'drop', version)
    },

    /**
     * One sweep of a company (the server's timer): an older build's hold that lapsed lets the work wait again; a work whose run's
     * lease ran out (its runner vanished) waits again too; a waiting work the cloud may take — allowed, connected, its kind,
     * nobody stopped, its run free to take — is offered to the dispatch, at any time of day (a time window, if any, is the
     * dispatch's company setting, never this code's). The offer makes no hold: the member's runner's claim takes the work through
     * the run core (`runSubjects`). The server never runs a work. Returns how many the cloud took.
     */
    async sweep(companyId: string): Promise<number> {
      // Holds of the builds before that lapsed (a runner that went silent): the work waits again — then a run takes it.
      for (const row of works.lapsedHolds(companyId, clock.now(), SWEEP_MAX)) {
        if (works.move(companyId, row.id, row.version, ['running'], { state: 'waiting', runner: null, leaseId: null }, clock.now())) {
          deps.log.info('works', 'A hold lapsed; the work waits again', { work: logId(row.id), runner: logCode(row.runner) })
        }
      }
      // A finished work whose checker's やること was not made (its write failed, or their switch was off then): asked now.
      for (const row of everyPage((limit, after) => works.checksNotAsked(companyId, limit, after))) {
        const ask = () => {
          const id = askCheck(row)
          if (id !== null && !works.move(companyId, row.id, row.version, ['check'], { checkTaskId: id }, clock.now())) throw new Error('work check: the work moved')
        }
        try { if (deps.transactions) deps.transactions.run(ask); else ask() } catch { /* it moved meanwhile: looked at again */ }
      }
      // A check that ended while the work missed it (the process stopped between the two): the work is done now.
      for (const row of everyPage((limit, after) => works.checkedElsewhere(companyId, limit, after))) checked(row)
      // A run's lease that ran out: the work waits again (the next claim takes the same run over, its generation raised).
      const nowMs = clock.nowMs()
      for (const row of everyPage((limit, after) => works.runningWithoutHold(companyId, limit, after))) {
        const r = openRunOf(row)
        const live = r !== null && r.state === 'running' && r.claimExpiresAt !== null && Date.parse(r.claimExpiresAt) > nowMs
        if (live) continue
        if (works.move(companyId, row.id, row.version, ['running'], { state: 'waiting', runner: null }, clock.now())) {
          deps.log.info('works', 'A run lapsed; the work waits again', { work: logId(row.id) })
        }
      }
      works.dropConversations(companyId, new Date(nowMs - WORK_CONVERSATION_KEPT_MS).toISOString())
      const handoff = deps.handoff
      if (!handoff) return 0
      let taken = 0
      let asked = 0
      // Every waiting work is looked at, a page at a time (works nothing can run never hide the ones behind them), each once: a
      // refused one goes to the end of the line and is not asked again in this sweep.
      const seen = new Set<string>()
      for (const listed of everyPage((limit, after) => works.cloudCandidates(companyId, limit, after))) {
        if (asked >= OFFERS_PER_SWEEP) break
        if (seen.has(listed.id)) continue
        seen.add(listed.id)
        // Read again now (an earlier offer's await may have let it be stopped or taken meanwhile).
        const row = works.byId(companyId, listed.id)
        if (!row || row.state !== 'waiting' || oldHold(row) || !mayStart(row)) continue
        // Its run waits for a person, or for its retry time: not offered (the run decides when it may go again).
        if (!runFree(row, clock.nowMs())) continue
        // Refused because the member's own subscription is not connected: their runner would refuse every minute until they
        // connect, so it is asked again only now and then (`cloudConnected` clears it at once when their settings show it).
        if (row.cloudWait === 'NOT_CONNECTED' && !connectedSinceRefusal(row) && Date.parse(row.updatedAt) + WORK_NOT_CONNECTED_RETRY_MS > clock.nowMs()) continue
        asked += 1
        // A follow-up only to a runner that says, now, that it can carry the conversation on (it may have been signed in another
        // way, or be an older build, since the request was taken): one that cannot is never started.
        const conversation = (row.turn ?? 1) > 1 ? conversationOf(row) : null
        if (conversation !== null) {
          const kept = await runnerKeeps(row, conversation)
          const now = works.byId(companyId, row.id)
          if (now?.version !== row.version || conversationOf(now) !== conversation) continue
          if (kept === false) works.keepConversation(companyId, row.id, null, clock.now())
          if (kept !== true) continue
        }
        const offeredAtMs = clock.nowMs()
        let answer
        try {
          answer = await withTimeout(handoff.offer({ companyId, userId: row.userId, workId: row.id }), OFFER_WAIT_MS)
        } catch { answer = { taken: false as const, code: 'NO_ANSWER' } }
        if (answer.taken) {
          taken += 1
          // On its way since an earlier sweep: it takes no place among this one's offers (ten of them would hide the rest).
          if (answer.already) asked -= 1
          // Why it waited before is no longer true (only at the version offered: a claim meanwhile moved it on).
          if (row.cloudWait) works.move(companyId, row.id, row.version, ['waiting'], { cloudWait: null }, clock.now())
          deps.log.info('works', 'A work went to the cloud', { work: logId(row.id) })
          continue
        }
        // Not taken: why, kept on the work as a stable code (never the answer itself) — only at the version offered (a runner
        // that claimed meanwhile moved it on). A 「not connected」 answer to an offer made before the member connected is stale:
        // nothing is kept, so the next sweep asks.
        const wait = workCloudWaitOf(answer.code)
        const stale = wait === 'NOT_CONNECTED' && (connectedSince.get(memberKey(companyId, row.userId)) ?? -Infinity) >= offeredAtMs
        works.move(companyId, row.id, row.version, ['waiting'], { cloudWait: stale ? null : wait }, clock.now())
        deps.log.info('works', 'The cloud did not take a work', { work: logId(row.id), code: logCode(answer.code) })
      }
      return taken
    },

    /**
     * The member's own subscription is connected now (their settings read the runner's status, cloud-runner-connection.ts): their
     * works refused for not being connected before now are asked again at the next sweep rather than after
     * `WORK_NOT_CONNECTED_RETRY_MS`, and no longer say so. Only a mark in this process — no work is moved; after a restart
     * the retry interval alone applies.
     */
    cloudConnected(companyId: string, userId: string): void {
      const nowMs = clock.nowMs()
      // Marks older than the retry interval no longer change anything: dropped, so the map stays small.
      for (const [key, at] of connectedSince) if (at + WORK_NOT_CONNECTED_RETRY_MS < nowMs) connectedSince.delete(key)
      connectedSince.set(memberKey(companyId, userId), nowMs)
    },

    /**
     * The dispatch's way back (its runner route calls these; ports/works.ts): may the cloud still run this work — held by
     * the cloud under this hold id, the member still a member, still connected, their unattended AI not stopped? Asked
     * before each step and before the result; a yes renews the hold.
     */
    cloudMayContinue(companyId: string, workId: string, leaseId: string): boolean {
      const row = cloudHeld(companyId, workId, leaseId)
      if (!row || !runnable(row)) return false
      return works.move(companyId, row.id, row.version, ['running'], { leaseUntil: later(WORK_CLOUD_LEASE_MS) }, clock.now())
    },

    /**
     * Whether the cloud still holds this work under this hold id (read only, nothing renewed): what the dispatch's settle
     * and start ask (クラウド実行, cloud-dispatch.ts `workHeld`).
     */
    cloudHolds(companyId: string, workId: string, leaseId: string): boolean {
      const row = cloudHeld(companyId, workId, leaseId)
      return !!row && runnable(row)
    },

    /**
     * What the member's cloud runner is to do for this work (its claim, cloud-runs.ts): the work's own words and the folders it
     * may read, and what was saved so far — only while the cloud holds it under this hold id (else null). The folders are
     * those the work names; the runner reads them with the member's rights only (nothing more is handed here).
     */
    cloudTurn(companyId: string, workId: string, leaseId: string): ReturnType<typeof turnOf> {
      const row = cloudHeld(companyId, workId, leaseId)
      return row ? turnOf(row) : null
    },

    /**
     * Who will read what the cloud makes of this work — its requester, then its checker if another — while the cloud holds it
     * under this hold id (else null). The runner reads only what all of them read now (cloud-runs.ts `workFiles`).
     */
    cloudReaders(companyId: string, workId: string, leaseId: string): string[] | null {
      const row = cloudHeld(companyId, workId, leaseId)
      return row ? readersOf(row) : null
    },

    /** The cloud finished (the work waits for its checker) or gave it back (it waits again with what is saved). */
    cloudReturned(companyId: string, workId: string, leaseId: string, outcome: 'finished' | 'gave_back', progress?: unknown, result?: unknown): boolean {
      const row = cloudHeld(companyId, workId, leaseId)
      if (!row) return false
      // A result is taken only while the cloud may still hold it (stopped, left, disconnected: no result); giving back always.
      if (outcome === 'finished' && !runnable(row)) return false
      // What the cloud made, kept on the work (never in the repository); a finish without one is not a finish.
      const made = result === undefined ? null : parseWorkResult(result)
      if (outcome === 'finished' && made === null) return false
      const p = progress === undefined ? null : parseWorkProgress(progress)
      const saved = p ? { progressDone: p.done, progressTotal: p.total, progressUnit: p.unit, progressStep: p.step } : {}
      const at = clock.now()
      const moved = works.move(companyId, row.id, row.version, ['running'], outcome === 'finished'
        ? { state: 'check', runner: null, leaseUntil: null, leaseId: null, result: made, checkTaskId: askCheck(row), ...saved }
        : { state: 'waiting', runner: null, leaseUntil: at, leaseId: null, ...saved }, at)
      if (moved) deps.log.info('works', 'The cloud returned a work', { work: logId(row.id), outcome: logCode(outcome) })
      return moved
    },

    /**
     * The record engine's after-act (composition.ts): a 「確かめる」 this service made was finished by its checker → its work is done.
     * Never throws (the checker's own action stands; the sweep catches up).
     */
    checkActed(companyId: string, change: { type: string; entry: { recordId: string; toState: string | null } }): void {
      if (change.type !== 'task' || change.entry.toState !== 'done') return
      try {
        const row = works.byCheckTask(companyId, change.entry.recordId)
        if (row && row.state === 'check') checked(row)
      } catch (e) {
        deps.log.warn('works', 'A finished check was not taken', { company: logId(companyId), error: logErrorName(e) })
      }
    },

    /** The run core's subject for works (services/run-subjects.ts `runSubjectsByKind`, wired in composition.ts). */
    runSubjects,

    /**
     * The runner route's reads for a work its run holds (cloud-runs.ts, the run's own pass): what it is to do (the claim's
     * answer and every file read), and who will read what it makes — only while that run holds it (else null).
     */
    runTurn(companyId: string, workId: string, runId: string) {
      const row = heldByRun(companyId, workId, runId)
      return row ? turnOf(row) : null
    },
    runReaders(companyId: string, workId: string, runId: string): string[] | null {
      const row = heldByRun(companyId, workId, runId)
      return row ? readersOf(row) : null
    },
    /** Whether that run holds the work and the cloud may still run it (the runner's `GET /stop`). */
    runHolds(companyId: string, workId: string, runId: string): boolean {
      const row = heldByRun(companyId, workId, runId)
      return !!row && runnable(row)
    },
    /**
     * Whether a run may take the work now (the dispatch asks before it offers, at its start and at the runner's claim): waiting,
     * no older hold, the cloud may take it and it can be done as asked, its run free to take.
     */
    runMayStart(companyId: string, workId: string): boolean {
      const row = isWorkId(workId) ? works.byId(companyId, workId) : null
      return !!row && row.state === 'waiting' && !oldHold(row) && mayStart(row) && runFree(row, clock.nowMs())
    },
    /**
     * The subscription's quota ran out during the work's run (cloud-runs.ts, in the run's give-back transaction): the work waits
     * again with what was saved; nothing counts as a failure.
     */
    runGaveBack(companyId: string, workId: string): boolean {
      const row = isWorkId(workId) ? works.byId(companyId, workId) : null
      if (!row || row.state !== 'running' || oldHold(row)) return false
      return works.move(companyId, row.id, row.version, ['running'], { state: 'waiting', runner: null }, clock.now())
    },

    /**
     * ［続けて頼む］ (クラウド実行 付録F): the requester adds a request to a work waiting for its check, at the version shown. The
     * member's runner is asked first whether it can still carry the conversation on (it may have dropped it, or be signed in
     * another way now): if not, or if it does not say, the request is not taken. Taken, the work waits again as its next turn (its
     * result kept with the turn that made it, its checker's やること taken back).
     */
    async followUp(member: Member, workId: string, body: unknown): Promise<Outcome<WorkView>> {
      const version = versionOf(body)
      const request = isObject(body) ? parseWorkFollowUp(body.note) : null
      if (version === null || request === null) return BAD_INPUT([...(version === null ? ['version'] : []), ...(request === null ? ['note'] : [])])
      /** The work and its conversation if it may be asked now (looked at again after the runner answered). */
      const askable = (): { ok: true; row: WorkRow; conversation: string } | Refusal => {
        const row = visible(member, workId)
        if (!row) return NOT_FOUND()
        if (row.userId !== member.userId) return NOT_YOURS()
        if (version !== row.version) return CHANGED()
        if (!workMoveAllowed('followUp', row.state)) return NOT_NOW('followUp')
        if ((row.turn ?? 1) >= WORK_TURNS_MAX) return TOO_MANY_TURNS()
        const conversation = conversationOf(row)
        if (conversation === null) return CONVERSATION_ENDED()
        return followUpOpen(row) ? { ok: true, row, conversation } : FOLLOW_UP_CLOSED()
      }
      const before = askable()
      if (!before.ok) return before
      const kept = await runnerKeeps(before.row, before.conversation)
      const now = askable()
      if (!now.ok) return now
      if (now.conversation !== before.conversation) return CHANGED()
      if (kept === null) return CONVERSATION_UNKNOWN()
      const { row } = now
      if (!kept) {
        works.keepConversation(member.companyId, row.id, null, clock.now())
        return CONVERSATION_ENDED()
      }
      const ask = () => {
        // Its checker may have finished their やること without the work hearing of it (a restart in between): then it is done.
        checked(row)
        if (!works.followUp(member.companyId, row.id, row.version, request, clock.now())) return false
        takeCheckBack(row, '続けて頼まれたため、できあがってからもう一度お願いします')
        return true
      }
      if (!(deps.transactions ? deps.transactions.run(ask) : ask())) return CHANGED()
      deps.log.info('works', 'A follow-up was asked', { work: logId(row.id), turn: (row.turn ?? 1) + 1 })
      return ok(view(works.byId(member.companyId, row.id)!, member))
    },

    /** ［止める］: from any unfinished state, whatever version a runner wrote meanwhile (a stop always wins). */
    stop(member: Member, workId: string): Outcome<WorkView> {
      const stopIt = () => {
        // Its checker may have finished their やること without the work hearing of it (a restart in between): then it is done,
        // and a done work is not stopped.
        const seen = visible(member, workId)
        if (seen?.state === 'check') checked(seen)
        const before = visible(member, workId)
        const moved = moveOwn(member, workId, 'stop', null)
        // Its run ends with it (whoever holds it: every later call of the runner is refused).
        if (moved.ok) deps.endRun?.(member.companyId, workId, 'WORK_STOPPED')
        // …and so does its checker's やること, if it waited for one.
        if (moved.ok && before?.state === 'check') takeCheckBack(before, '任せた仕事が止められたため、確かめは要らなくなりました')
        return moved
      }
      const r = deps.transactions ? deps.transactions.run(stopIt) : stopIt()
      // Not moved: it finished (or was stopped) between the read and the update.
      return !r.ok && r.body.code === 'WORK_CHANGED' ? NOT_NOW('stop') : r
    },
  }
}

export type WorkService = ReturnType<typeof createWorkService>
