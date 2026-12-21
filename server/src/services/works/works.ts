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
 * - Logs carry ids and codes only — never a title, a goal or a folder.
 */
import { AI_STOPPED_WORDS, aiStopCovers, type AiStopPolicyLike } from '../../../shared/core/agent-stop'
import {
  WORK_CLOUD_LEASE_MS, WORK_MOVES, WORK_NOT_CONNECTED_RETRY_MS, WORK_OPEN_PER_MEMBER, WORK_PC_GRACE_MS, WORK_PC_LEASE_MS, WORK_PLACES, parseWorkProgress, parseWorkResult, isWorkId, newWorkId, parseWorkInput, workCloudReason, workCloudWaitOf, workLine, workMoveAllowed,
  type WorkCloudReason, type WorkMove, type WorkRunPlace,
} from '../../../shared/core/works'
import type { WorkView } from '../../../shared/types/works'
import type { SafeLog } from '../../lib/error-log'
import { logCode, logId } from '../../lib/error-log'
import type { Clock, IdGenerator } from '../../ports/clock'
import type { CompanyDataSource } from '../../ports/company-data'
import type { MembershipRepository } from '../../ports/memberships'
import type { WorkCloudHandoff, WorkRepository, WorkRow } from '../../ports/works'
import { memberNow, type Member } from '../access'
import { ok, refuse, type Outcome, type Refusal } from '../outcome'
import { recordReader } from '../record-access'

const NOT_FOUND = () => refuse('not-found', '任せた仕事が見つかりません。', { code: 'WORK_NOT_FOUND' })
const BAD_INPUT = (problems: string[]) => refuse('bad-request', '任せる仕事の内容に正しくないところがあります。', { code: 'BAD_WORK', problems })
/** One answer for a folder that is not the member's to read and one that is private: never which. */
const PLACE_REFUSED = () => refuse('conflict', '読めないフォルダが入っています。あなたが読めるフォルダだけにしてください。', { code: 'WORK_PLACE' })
const CHECKER_REFUSED = () => refuse('conflict', '確かめる人が、この会社のメンバーにいません。', { code: 'WORK_CHECKER' })
const TOO_MANY = () => refuse('conflict', `まだ終わっていない任せた仕事が${WORK_OPEN_PER_MEMBER}件あります。どれかを終えるか止めてから、もう一度任せてください。`, { code: 'WORK_LIMIT' })
const CHANGED = () => refuse('conflict', 'この仕事は、表示のあとに変わりました。読み直してから、もう一度押してください。', { code: 'WORK_CHANGED' })
const NOT_NOW = (move: WorkMove) => refuse('conflict', move === 'stop' ? 'この仕事はもう終わっています。' : 'この仕事は、もう任せたあとです。', { code: 'WORK_STATE' })
const NOT_YOURS = () => refuse('forbidden', 'これは、仕事を任せた本人だけができます。', { code: 'WORK_NOT_REQUESTER' })
/** The member's unattended AI is stopped: the one sentence of the stop (never who or why). */
const STOPPED = () => refuse('unavailable', AI_STOPPED_WORDS, { code: 'AI_STOPPED' })
const NOT_HELD = () => refuse('conflict', 'このPCは、この仕事を受け持っていません（止められたか、ほかで動いています）。', { code: 'WORK_NOT_HELD' })
const NOT_FOR_PC = () => refuse('conflict', 'この仕事は、PCでは動かさない設定です。', { code: 'WORK_NOT_FOR_PC' })

/** At most this many works are looked at by one sweep of a company. */
const SWEEP_MAX = 200
/** How long a sweep waits for the dispatch's answer to one offer (no answer: not taken, asked again next time). */
const OFFER_WAIT_MS = 30_000
/** At most this many offers per company in one sweep (the rest wait for the next minute's). */
const OFFERS_PER_SWEEP = 10
const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('timeout')), ms)
  p.then(v => { clearTimeout(t); resolve(v) }, e => { clearTimeout(t); reject(e) })
})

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
   * work to the cloud (a work then runs on the PC only, and says why).
   */
  handoff?: WorkCloudHandoff | null
  /** The member as they are in the company now (services/access.ts `memberOf`): whose rights a cloud turn's folders are read with. */
  memberOf?: (companyId: string, userId: string) => Member | null
  log: SafeLog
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

  function cloudOf(row: WorkRow): WorkCloudReason | null {
    const owner = { companyId: row.companyId, userId: row.userId }
    return workCloudReason({
      state: row.state, place: row.place, kind: row.kind,
      offered: !!deps.handoff,
      connected: deps.handoff?.connected(row.companyId, row.userId) ?? false,
      stopped: aiStopCovers(deps.aiStops(owner), 'unattended-run'),
    })
  }

  /**
   * The work as `viewer` reads it. Its requester: everything (the folders they still read). Its checker: what it is for and
   * its state only — no folders, no conversation, no progress, no runner and no cloud facts (those are the requester's).
   */
  function view(row: WorkRow, viewer: Member): WorkView {
    const own = row.userId === viewer.userId
    const reads = own ? readerOf(viewer) : null
    const inputs = reads ? row.inputs.filter(p => reads.file(p)) : []
    const resultReader = row.result ? (reads ?? readerOf(viewer)) : null
    const cloud = own ? cloudOf(row) : null
    const progress = !own || row.progressDone === null || row.progressUnit === null ? null
      : { done: row.progressDone, total: row.progressTotal, unit: row.progressUnit, step: row.progressStep }
    // Why the cloud did not take it: the requester's, and only while it still waits (a cloud fact, like `cloud`).
    const kept = own && row.state === 'waiting' ? row.cloudWait ?? null : null
    const cloudWait = kept === 'NOT_CONNECTED' && connectedSinceRefusal(row) ? null : kept
    return {
      id: row.id, title: row.title, goal: row.goal, inputs, inputsHidden: own ? row.inputs.length - inputs.length : 0, doneWhen: row.doneWhen, due: row.due,
      requesterId: row.userId, checkerId: row.checkerId, place: row.place, kind: row.kind, source: row.source,
      conversationId: own ? row.conversationId : null, state: row.state, runner: own ? row.runner : null, progress, cloud, cloudWait,
      line: workLine({ state: row.state, place: row.place, kind: row.kind, runner: own ? row.runner : null, progress, cloud, cloudWait, readerChecks: !own && row.checkerId === viewer.userId }),
      can: {
        confirm: own && workMoveAllowed('confirm', row.state),
        drop: own && workMoveAllowed('drop', row.state),
        stop: own && workMoveAllowed('stop', row.state),
      },
      // What the cloud made: its requester's and its checker's, each only while they read every folder it was made from now
      // (the text may carry what those folders hold — Codex on the runner's works). The run read only what both read
      // (adapters/company-files.ts `runnerCompanyFiles`), so a private folder below those folders never reaches the checker.
      result: row.result && resultReader && row.inputs.every(p => resultReader.file(p)) ? row.result : null,
      version: row.version, createdAt: row.createdAt, updatedAt: row.updatedAt,
    }
  }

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
   * is still a member. Read again after the awaits (a private folder made, or its readers changed, meanwhile counts).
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
    if (checker !== member.userId && deps.memberships.roleOf(member.companyId, checker) === null) return CHECKER_REFUSED()
    return ok(true)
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

  /**
   * The member's own work, running on this PC under the hold the body names, and the hold not lapsed (a lapsed hold is not
   * renewed: the work waits again, and the PC takes it anew).
   */
  function heldByPc(member: Member, workId: string, body: unknown): WorkRow | Refusal {
    const row = visible(member, workId)
    if (!row) return NOT_FOUND()
    if (row.userId !== member.userId) return NOT_YOURS()
    const leaseId = isObject(body) && typeof body.leaseId === 'string' ? body.leaseId : null
    if (row.state !== 'running' || row.runner !== 'pc' || leaseId === null || row.leaseId !== leaseId) return NOT_HELD()
    if (row.leaseUntil === null || Date.parse(row.leaseUntil) <= clock.nowMs()) return NOT_HELD()
    return row
  }
  const newLeaseId = () => deps.ids.newId().replace(/-/g, '').toLowerCase()
  /** The cloud may take or keep this work now: its own reasons (place, kind, connected, stop) and its member still a member. */
  /** The work the cloud holds under this hold id now — running, the cloud's, this id, its hold not lapsed — or null. */
  const cloudHeld = (companyId: string, workId: string, leaseId: string): WorkRow | null => {
    const row = isWorkId(workId) ? works.byId(companyId, workId) : null
    if (!row || row.state !== 'running' || row.runner !== 'cloud' || row.leaseId !== leaseId) return null
    return row.leaseUntil !== null && Date.parse(row.leaseUntil) > clock.nowMs() ? row : null
  }
  const mayGoToCloud = (row: WorkRow) => cloudOf(row) === null && deps.memberships.roleOf(row.companyId, row.userId) !== null
  const isRefusal = (v: WorkRow | Refusal): v is Refusal => (v as Refusal).ok === false
  const later = (ms: number) => new Date(clock.nowMs() + ms).toISOString()
  /** The member's unattended AI is stopped now (the PC's run and the cloud's hand-over both ask). */
  const stoppedNow = (member: Pick<Member, 'companyId' | 'userId'>) => aiStopCovers(deps.aiStops(member), 'unattended-run')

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
      const checker = input.checker ?? member.userId
      const fits = await handable(member, input.inputs, checker)
      if (!fits.ok) return fits
      // After the awaits, in one synchronous stretch (one process): the ref and the ceiling are read with the insert.
      const again = input.ref ? works.byRef(member.companyId, member.userId, input.ref) : null
      if (again) return ok(view(again, member))
      if (works.openCount(member.companyId, member.userId) >= WORK_OPEN_PER_MEMBER) return TOO_MANY()
      const at = clock.now()
      const row: WorkRow = {
        companyId: member.companyId, id: newWorkId(deps.ids.newId().replace(/-/g, '').toLowerCase()),
        userId: member.userId, title: input.title, goal: input.goal, inputs: input.inputs, doneWhen: input.doneWhen, due: input.due, checkerId: checker,
        place: input.place, kind: input.kind, source: input.source, conversationId: input.conversationId, ref: input.ref,
        state: confirm ? 'waiting' : 'draft', runner: null, leaseUntil: null, leaseId: null,
        progressDone: null, progressTotal: null, progressUnit: null, progressStep: null, version: 1, createdAt: at, updatedAt: at,
      }
      works.insert(row)
      deps.log.info('works', 'A work was made', { work: logId(row.id), source: logCode(input.source), state: logCode(row.state) })
      return ok(view(row, member))
    },

    /**
     * ［任せる］ on a draft, at the version shown; the place may be chosen again on the same press. The folders and the checker
     * are checked again now (a draft may wait a while).
     */
    async confirm(member: Member, workId: string, body: unknown): Promise<Outcome<WorkView>> {
      const version = versionOf(body)
      if (version === null) return BAD_INPUT(['version'])
      const place = isObject(body) ? body.place : undefined
      if (place !== undefined && !(WORK_PLACES as readonly unknown[]).includes(place)) return BAD_INPUT(['place'])
      const row = visible(member, workId)
      if (row && row.userId === member.userId && row.state === 'draft') {
        const fits = await handable(member, row.inputs, row.checkerId)
        if (!fits.ok) return fits
      }
      return moveOwn(member, workId, 'confirm', version, place as WorkRunPlace | undefined)
    },

    drop(member: Member, workId: string, body: unknown): Outcome<WorkView> {
      const version = versionOf(body)
      if (version === null) return BAD_INPUT(['version'])
      return moveOwn(member, workId, 'drop', version)
    },

    /**
     * The member's PC takes a waiting work: never a 「クラウド」 work, never one another place holds, never while the member's
     * unattended AI is stopped. The answer carries the hold's own id (`leaseId`): only that PC reports, finishes or lets go,
     * and its hold lasts `WORK_PC_LEASE_MS` unless a report renews it before then.
     */
    claim(member: Member, workId: string): Outcome<WorkView & { leaseId: string }> {
      const row = visible(member, workId)
      if (!row) return NOT_FOUND()
      if (row.userId !== member.userId) return NOT_YOURS()
      if (row.place === 'cloud') return NOT_FOR_PC()
      if (stoppedNow(member)) return STOPPED()
      if (row.state !== 'waiting') return NOT_HELD()
      const leaseId = newLeaseId()
      if (!works.move(member.companyId, row.id, row.version, ['waiting'], { state: 'running', runner: 'pc', leaseUntil: later(WORK_PC_LEASE_MS), leaseId, cloudWait: null }, clock.now())) return NOT_HELD()
      deps.log.info('works', 'A PC took a work', { work: logId(row.id) })
      return ok({ ...view(works.byId(member.companyId, row.id)!, member), leaseId })
    },

    /** The PC's report: how far it got (§3.1 「30社中8社」), renewing its hold. Refused once stopped (it then stops too). */
    report(member: Member, workId: string, body: unknown): Outcome<WorkView> {
      const held = heldByPc(member, workId, body)
      if (isRefusal(held)) return held
      if (stoppedNow(member)) return STOPPED()
      const progress = isObject(body) && body.progress !== undefined ? parseWorkProgress(body.progress) : null
      if (isObject(body) && body.progress !== undefined && progress === null) return BAD_INPUT(['progress'])
      // A report that arrives late (an older one after a newer) never takes the count back.
      const stale = progress !== null && held.progressDone !== null && progress.done < held.progressDone
      const change = { leaseUntil: later(WORK_PC_LEASE_MS), ...(progress && !stale ? { progressDone: progress.done, progressTotal: progress.total, progressUnit: progress.unit, progressStep: progress.step } : {}) }
      if (!works.move(member.companyId, held.id, held.version, ['running'], change, clock.now())) return NOT_HELD()
      return ok(view(works.byId(member.companyId, held.id)!, member))
    },

    /** The PC finished: the work waits for its checker. */
    finish(member: Member, workId: string, body: unknown): Outcome<WorkView> {
      const held = heldByPc(member, workId, body)
      if (isRefusal(held)) return held
      // Stopped meanwhile: no result is taken (the PC lets go instead).
      if (stoppedNow(member)) return STOPPED()
      if (!works.move(member.companyId, held.id, held.version, ['running'], { state: 'check', runner: null, leaseUntil: null, leaseId: null }, clock.now())) return NOT_HELD()
      deps.log.info('works', 'A work is ready to check', { work: logId(held.id) })
      return ok(view(works.byId(member.companyId, held.id)!, member))
    },

    /**
     * The PC lets go (closing, or ［クラウドで続行］): the work waits again with what is saved, and — if the cloud may take it —
     * goes to the cloud at the next sweep without the grace a never-taken work gets.
     */
    release(member: Member, workId: string, body: unknown): Outcome<WorkView> {
      const held = heldByPc(member, workId, body)
      if (isRefusal(held)) return held
      const at = clock.now()
      // `leaseUntil` kept (as now) marks "a PC held it": the sweep hands it over at once.
      if (!works.move(member.companyId, held.id, held.version, ['running'], { state: 'waiting', runner: null, leaseUntil: at, leaseId: null }, at)) return NOT_HELD()
      deps.log.info('works', 'A PC let a work go', { work: logId(held.id) })
      return ok(view(works.byId(member.companyId, held.id)!, member))
    },

    /**
     * One sweep of a company (the server's timer): a PC's hold that lapsed lets the work wait again (引き継ぎ中); a waiting
     * work the cloud may take — allowed, connected, its kind, nobody stopped, no PC holding it — is offered to the dispatch,
     * at any time of day (a time window, if any, is the dispatch's company setting, never this code's). The server never
     * runs a work. Returns how many the cloud took.
     */
    async sweep(companyId: string): Promise<number> {
      // Holds that lapsed (a PC that stopped answering, a cloud runner that never came or went silent): the work waits again.
      for (const row of works.lapsedHolds(companyId, clock.now(), SWEEP_MAX)) {
        if (works.move(companyId, row.id, row.version, ['running'], { state: 'waiting', runner: null, leaseId: null }, clock.now())) {
          deps.log.info('works', 'A hold lapsed; the work waits again', { work: logId(row.id), runner: logCode(row.runner) })
        }
      }
      const handoff = deps.handoff
      if (!handoff) return 0
      let taken = 0
      let asked = 0
      for (const listed of works.cloudCandidates(companyId, SWEEP_MAX)) {
        if (asked >= OFFERS_PER_SWEEP) break
        // Read again now (an earlier offer's await may have let it be stopped or taken by the PC meanwhile).
        const row = works.byId(companyId, listed.id)
        if (!row || row.state !== 'waiting' || !mayGoToCloud(row)) continue
        // 「自動」 waits a while for the member's PC first, unless a PC already held it and let go.
        if (row.place === 'auto' && row.leaseUntil === null && Date.parse(row.updatedAt) + WORK_PC_GRACE_MS > clock.nowMs()) continue
        // Refused because the member's own subscription is not connected: their runner would refuse every minute until they
        // connect, so it is asked again only now and then (`cloudConnected` clears it at once when their settings show it).
        if (row.cloudWait === 'NOT_CONNECTED' && !connectedSinceRefusal(row) && Date.parse(row.updatedAt) + WORK_NOT_CONNECTED_RETRY_MS > clock.nowMs()) continue
        // The hold is the cloud's **before** the offer (a fast runner's first `cloudMayContinue` finds it), under a new hold id
        // that every call back names; it lapses unless the runner asks within `WORK_CLOUD_LEASE_MS`.
        const leaseId = newLeaseId()
        if (!works.move(companyId, row.id, row.version, ['waiting'], { state: 'running', runner: 'cloud', leaseUntil: later(WORK_CLOUD_LEASE_MS), leaseId, cloudWait: null }, clock.now())) continue
        asked += 1
        const offeredAtMs = clock.nowMs()
        let answer
        try {
          answer = await withTimeout(handoff.offer({ companyId, userId: row.userId, workId: row.id, version: row.version + 1, leaseId }), OFFER_WAIT_MS)
        } catch { answer = { taken: false as const, code: 'NO_ANSWER' } }
        if (answer.taken) {
          taken += 1
          deps.log.info('works', 'A work went to the cloud', { work: logId(row.id) })
          continue
        }
        // Not taken: back to waiting (only if still this hold; it goes to the end of the line by its new time).
        // Only at the version the offer made: a runner that claimed meanwhile (its `cloudMayContinue` moved the version) keeps
        // it — an answer that came late never lets a PC take a work the cloud runs (Codex on the dispatch's wiring, #1).
        // Why, kept on the work as a stable code (never the answer itself): the member's one-liner says it and what to do.
        // A 「not connected」 answer to an offer made before the member connected is stale: nothing is kept, so the next sweep asks.
        const wait = workCloudWaitOf(answer.code)
        const stale = wait === 'NOT_CONNECTED' && (connectedSince.get(memberKey(companyId, row.userId)) ?? -Infinity) >= offeredAtMs
        const now = works.byId(companyId, row.id)
        if (now && now.state === 'running' && now.runner === 'cloud' && now.leaseId === leaseId && now.version === row.version + 1) {
          works.move(companyId, row.id, now.version, ['running'], { state: 'waiting', runner: null, leaseUntil: row.leaseUntil, leaseId: null, cloudWait: stale ? null : wait }, clock.now())
        }
        deps.log.info('works', 'The cloud did not take a work', { work: logId(row.id), code: logCode(answer.code) })
      }
      return taken
    },

    /**
     * The member's own subscription is connected now (their settings read the runner's status, cloud-runner-connection.ts): their
     * works refused for not being connected before now are asked again at the next sweep rather than after
     * `WORK_NOT_CONNECTED_RETRY_MS`, and no longer say so. Only a mark in this process — no work is moved (an 「自動」 work's wait
     * for the PC is not started again); after a restart the retry interval alone applies.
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
      if (!row || !mayGoToCloud(row)) return false
      return works.move(companyId, row.id, row.version, ['running'], { leaseUntil: later(WORK_CLOUD_LEASE_MS) }, clock.now())
    },

    /**
     * Whether the cloud still holds this work under this hold id (read only, nothing renewed): what the dispatch's settle
     * and start ask (クラウド実行, cloud-dispatch.ts `workHeld`).
     */
    cloudHolds(companyId: string, workId: string, leaseId: string): boolean {
      const row = cloudHeld(companyId, workId, leaseId)
      return !!row && mayGoToCloud(row)
    },

    /**
     * What the member's cloud runner is to do for this work (its claim, cloud-runs.ts): the work's own words and the folders it
     * may read, and what was saved so far — only while the cloud holds it under this hold id (else null). The folders are
     * those the work names; the runner reads them with the member's rights only (nothing more is handed here).
     */
    cloudTurn(companyId: string, workId: string, leaseId: string): { workId: string; title: string; goal: string; doneWhen: string; due: string | null; inputs: string[]; progress: { done: number; total: number | null; unit: string | null; step: string | null } | null } | null {
      const row = cloudHeld(companyId, workId, leaseId)
      if (!row || !mayGoToCloud(row)) return null
      // The folders as the requester reads them now (a private folder they lost is never named to the runner): one they no
      // longer read means the work cannot be done as asked — no turn (Codex on the dispatch's wiring, #3).
      const member = deps.memberOf?.(companyId, row.userId) ?? null
      if (member === null) return null
      const seen = view(row, member)
      if (seen.inputsHidden > 0) return null
      // Its checker (if another) is to read what the run makes: one who left or does not read every folder now would never
      // see it, and the runner reads only what they read too — no turn either (Codex on this PR).
      if (row.checkerId !== row.userId) {
        const checker = deps.memberOf?.(companyId, row.checkerId) ?? null
        if (checker === null) return null
        const checkerReads = readerOf(checker)
        if (!row.inputs.every(p => checkerReads.file(p))) return null
      }
      const progress = row.progressDone === null ? null : { done: row.progressDone, total: row.progressTotal, unit: row.progressUnit, step: row.progressStep }
      return { workId: row.id, title: row.title, goal: row.goal, doneWhen: row.doneWhen, due: row.due, inputs: [...seen.inputs], progress }
    },

    /**
     * Who will read what the cloud makes of this work — its requester, then its checker if another — while the cloud holds it
     * under this hold id (else null). The runner reads only what all of them read now (cloud-runs.ts `workFiles`).
     */
    cloudReaders(companyId: string, workId: string, leaseId: string): string[] | null {
      const row = cloudHeld(companyId, workId, leaseId)
      if (!row) return null
      return row.checkerId === row.userId ? [row.userId] : [row.userId, row.checkerId]
    },

    /** The cloud finished (the work waits for its checker) or gave it back (it waits again with what is saved). */
    cloudReturned(companyId: string, workId: string, leaseId: string, outcome: 'finished' | 'gave_back', progress?: unknown, result?: unknown): boolean {
      const row = cloudHeld(companyId, workId, leaseId)
      if (!row) return false
      // A result is taken only while the cloud may still hold it (stopped, left, disconnected: no result); giving back always.
      if (outcome === 'finished' && !mayGoToCloud(row)) return false
      // What the cloud made, kept on the work (never in the repository); a finish without one is not a finish.
      const made = result === undefined ? null : parseWorkResult(result)
      if (outcome === 'finished' && made === null) return false
      const p = progress === undefined ? null : parseWorkProgress(progress)
      const saved = p ? { progressDone: p.done, progressTotal: p.total, progressUnit: p.unit, progressStep: p.step } : {}
      const at = clock.now()
      const moved = works.move(companyId, row.id, row.version, ['running'], outcome === 'finished'
        ? { state: 'check', runner: null, leaseUntil: null, leaseId: null, result: made, ...saved }
        : { state: 'waiting', runner: null, leaseUntil: at, leaseId: null, ...saved }, at)
      if (moved) deps.log.info('works', 'The cloud returned a work', { work: logId(row.id), outcome: logCode(outcome) })
      return moved
    },

    /** ［止める］: from any unfinished state, whatever version a runner wrote meanwhile (a stop always wins). */
    stop(member: Member, workId: string): Outcome<WorkView> {
      const r = moveOwn(member, workId, 'stop', null)
      // Not moved: it finished (or was stopped) between the read and the update.
      return !r.ok && r.body.code === 'WORK_CHANGED' ? NOT_NOW('stop') : r
    },
  }
}

export type WorkService = ReturnType<typeof createWorkService>
