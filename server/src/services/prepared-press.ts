/**
 * 「確かめて1回押す」 (design memo C, the owner's 12/23 rules 1–6): the one press that sends what an AI run prepared while
 * nobody was there, slot by slot in the order its step's `sends:` declares.
 *
 * **What the run prepared is already recorded.** Every write of a run goes through its key (ai-runs.ts `keyed`), which
 * keeps what the answer named: an approval request (`approval`) or a mail draft (`outbound`), a reused one too. Each fills
 * the one slot of its kind (and operation): the order is the declaration's, never the order the AI called things in.
 * No second list is kept that could drift from them.
 *
 * **The press** is not a new approval or a new send. It calls `approvals.approve` (with the request's shown hash and
 * the fixed reason of D1) and `outboundMail.send` (with the draft's shown hash): their checks run as the presser (role,
 * reading, the AI stop, …), and their own records are the truth of what happened (a request's state and its operation,
 * a mail's send row). A slot goes only when what it rests on went (shared/core/prepared-press.ts `slotGate`).
 *
 * Invariants and their guards:
 * - Only the run's own person presses, with their session: `runs.get` (the one rule of who reaches a run) answers
 *   first; the route is a session route (an AI's token reaches none).
 * - What can be known to stop a slot is looked at before anything starts, for every mail the press would send (its marks,
 *   whom it names, its files — `fileRefusal`, the mail's own check): never a write that went beside a mail refused for it.
 * - One hash for the whole set (the plugin as installed, the step, each slot's kind, what fills it and its own content
 *   hash, in order): a press carrying any other starts nothing (`changed`), before and again after the claim.
 * - A slot the presser cannot read stops the whole press, and is never named (`PREPARED_UNREADABLE`).
 * - 分からない is never sent again: a mail sent or of unknown outcome is refused by its own send row; a request decided,
 *   or with a write still open, by the request's lock and its one use. Its slot reads back as recorded.
 * - One press of a run at a time: `claimPress`, one conditional UPDATE of the run's `press_state`. Its lease only frees
 *   a claim a crash left behind; what was sent before the crash is read back from each slot's own record.
 */
import { pressOutcome, PRESSED_REASON, restsOnOf, slotGate, type SlotState } from '../../shared/core/prepared-press'
import { claimedAt } from '../../shared/core/ai-run-machine'
import { canonicalJson } from '../../shared/core/fixed-content'
import { mayWithdraw } from '../../shared/core/approval-machine'
import { changedLines, CORRECTION_NOTHING_LINE, correctionLeftLines, OTHERS_REQUEST_LINE, SET_CORRECTED, type PressLine } from '../../shared/core/run-correction'
import { unfilledLeftText } from '../../shared/core/unfilled-marks'
import { CHAT_NOT_SHOWN_TEXT, earlierNotShownText, namesWhomShown, whomShown } from '../../shared/core/outbound-words'
import { RECORD_ID_RE } from '../../shared/core/records'
import { MAX_STEP_SENDS } from '../../shared/core/plugin-flow-declaration'
import { PLUGIN_RUN_STEP_SEPARATOR } from '../../shared/core/plugin-run-step-name'
import type { PluginStepSend } from '../../shared/core/plugin-declaration'
import { storedWriteOutcome, type SendState } from '../../shared/core/send-outcome'
import type { ApprovalView } from '../../shared/types/approvals'
import type { AiRunView } from '../../shared/types/ai-runs'
import type { DecideSetRef } from '../../shared/types/decide-list'
import type { MailSendAnswer, OutboundMailView } from '../../shared/types/outbound-mail'
import type { PluginOperationRecordView, PluginStepOnRecord } from '../../shared/types/plugins'
import type { PreparedChange, PreparedCorrection, PreparedProposalView, PreparedSetView, PreparedSlotView, PressAnswer, PressOvertaken, PressProposalResult, PressSlotResult } from '../../shared/types/prepared-press'
import type { AiRunOperationRow, AiRunRow } from '../ports/ai-runs'
import type { CompanyData, CompanyDataSource } from '../ports/company-data'
import type { PluginOperationRow } from '../ports/plugins'
import type { RecordRow } from '../ports/records'
import type { LedgerEntry } from '../../shared/core/record-ledger'
import { proposalOf } from '../../shared/core/core-types'
import { hashCanonical } from '../lib/content-hash'
import type { Member } from './access'
import { ok, refuse, type Outcome, type Refusal } from './outcome'

/** What the press needs of the runs (services/ai-runs.ts): who reaches a run, and its state. */
export interface PressRuns {
  get(member: Member, runId: string): Outcome<{ run: AiRunView }>
  claimCorrection(member: Member, runId: string, body: unknown, leaving: () => Refusal | null, appBuild?: string | null): Promise<Outcome<{ run: AiRunView; created: boolean }>>
}

/** What a set reads of a request: what its press is decided by (a card's `ApprovalView` has it, and so has `glance`). */
export type PressRequest = Pick<ApprovalView, 'id' | 'state' | 'pluginId' | 'operation' | 'hash' | 'viewerMayApprove' | 'approver'> &
  { outcome: { by: string; resultOperationId?: string | null } | null }

/** What the press needs of the approvals (services/approvals.ts). */
export interface PressApprovals {
  get(member: Member, id: string): Promise<Outcome<{ approval: ApprovalView }>>
  /** The same request's few facts without its card (no look outside, nothing written); null where `get` finds none. */
  glance(member: Member, id: string): PressRequest | null
  approve(member: Member, id: string, body: unknown, route?: { showsOkReasons?: boolean }): Promise<Outcome<{ approval: ApprovalView; operation?: PluginOperationRecordView }>>
}

/** What is to be settled before a message: the record with its set, and — when it only waits for others — who (the first of them named; null: a role, no one person). */
export interface OpenBefore { recordId: string; approver?: string | null }

/** What the press needs of the outgoing mail (services/mail/outbound-mail.ts). */
export interface PressMail {
  get(member: Member, messageId: unknown): Outcome<{ draft: OutboundMailView }>
  /** Why the draft may not go with its files as they are now (its send's own check), or null. */
  filesRefusal(member: Member, messageId: string): Promise<Refusal | null>
  /** What the member's own mail says now, or said at `asOf`, line by line (a correction's 前 and 後). */
  lines(member: Member, messageId: string, asOf: string | null): PressLine[]
  send(member: Member, messageId: unknown, body: unknown): Promise<Outcome<MailSendAnswer>>
}

/** The installed plugin a run's step belongs to, as the press reads its declaration (null: not installed or off). */
export type PressPlugin = (companyId: string, pluginId: string) => Promise<{ version: string; fingerprint: string; sends: (step: string) => PluginStepSend[] | undefined } | null>

/** What a correction asks (`createRunCorrections`). */
export interface PressCorrections {
  /** The run, then each run it corrects. */
  chainOf(companyId: string, runId: string): string[]
  /** Everything the run's set may hold, with what the runs it corrects made. */
  heldBy(companyId: string, runId: string): SetItem[]
  /** What stays where it is until this open correction ends (`sendRefusal`). */
  heldBack(companyId: string, runId: string): SetItem[]
  /** The records a correction wrote besides its set, by title (null: not the member's to read). */
  otherWrites(member: Member, runId: string): Array<{ title: string | null }>
}

/**
 * What the press needs of the records (services/record-engine): which actions the member may press on a record now (null:
 * a record they do not read), and pressing one as themselves. The 案 offered beside a set are added with the type's own
 * action, so every rule of adding one by hand (who, the assignee, who reads it) is the one that decides here.
 */
export interface PressRecords {
  whoMay(member: Member, recordId: string, actions: readonly string[]): { may: Record<string, boolean> } | null
  act(member: Member, actor: { kind: 'human' }, recordId: string, action: string, body: unknown): Promise<Outcome<unknown>>
}

export interface PreparedPressDeps {
  corrections: PressCorrections
  companyData: CompanyDataSource
  runs: PressRuns
  approvals: PressApprovals
  mail: PressMail
  plugin: PressPlugin
  /** What a correction runs (services/plugins/plugin-steps.ts): the app cannot ask for it by the record's state, which went on. */
  stepToCorrect?: (member: Member, recordId: string, runStep: string) => PluginStepOnRecord | null
  /** Absent: no 案 are offered beside a set (`proposals` is never answered). */
  records?: PressRecords
  now?: () => Date
  newClaim: () => string
}

export const PREPARED_UNREADABLE = { error: 'この中に、あなたが見られないものが入っています。管理者に相談してください', code: 'PREPARED_UNREADABLE' } as const
export const PREPARED_NOTHING = { error: 'この回で準備したものはありません', code: 'PREPARED_NOTHING' } as const
/**
 * Refusals of an approve that leave a write possibly gone (never said to be not sent) — a value changed outside only when
 * the request may have been what changed it (`provenUnstarted`).
 */
const MAY_HAVE_GONE = new Set(['WRITE_UNSETTLED', 'CHANGED_OUTSIDE'])
/** How many of a record's newest writes are looked through for what a request became; more since it was made: not known. */
const WRITES_LOOKED = 200
/** Requests closed before anything of them was sent. */
const CLOSED_UNSENT = new Set<ApprovalView['state']>(['withdrawn', 'sent_back', 'stale'])

export const PRESS_IN_PROGRESS = { error: 'いま送っています。送れたものは一覧に出ます。終わらないまま時間が過ぎたら、もう一度押せます', code: 'PRESS_IN_PROGRESS' } as const
const NOT_READY = {
  preparing: { error: 'AI がまだ準備しています。終わってから押してください', code: 'PREPARE_NOT_DONE' },
  stopped: { error: '準備が途中で止まりました。止まった理由を見てから、もう一度頼んでください', code: 'PREPARE_STOPPED' },
  incomplete: { error: '準備したものが、この手順で送るものとそろっていません。AI にもう一度準備してもらってください', code: 'PREPARE_INCOMPLETE' },
} as const
const CORRECTION_NOT_SHOWN = { error: 'お使いのアプリでは、直した所を表示できません。アプリを新しくして、確かめてから送ってください。何も送っていません', code: 'CORRECTION_NOT_SHOWN' } as const
const NOTHING_TO_CORRECT = { error: 'もう送ったか決まったものだけなので、ここでは直せません', code: 'NOTHING_TO_CORRECT' } as const
const NOT_NEWEST_SET = { error: 'この案件には、もっと新しい準備があります。新しい方を開いてください', code: 'NOT_NEWEST_SET' } as const
/** How many of a record's newest runs `ofRecord` looks through for the member's own set. */
const NEWEST_RUNS = 200
/**
 * How long after its run began a set still being prepared keeps its requests out of 決めること (`preparing`): a run at work
 * longer than this shows them as rows of their own, so none waits unseen behind a slow run.
 */
export const PREPARING_HIDDEN_MS = 15 * 60_000
/** An approval request's record id (records.md: the type before the dash). */
const APPROVAL_ID_PREFIX = 'approval-'
/** The 案 a set offers come from a meeting of the run's record: the meeting's link to its まとまり. */
const MEETING_TYPE = 'meeting'
const MEETING_BUNDLE_LINK = 'bundle'
/** The core task type's 「足す」 (an 案 → a やること) and 「要らない」 states (core-types.ts, task). */
const ADOPT_ACTION = 'adopt'
const DISMISSED = 'dismissed'
const PROPOSAL_GONE = 'この案は、もう足せない状態になっていました。やることの一覧で確かめてください'
const PROPOSAL_NOT_HERE = 'この案は、ここからは足せません。議事録の確認から足してください'
/** At most this many 案 are pressed in one press. */
const MAX_ADOPT = 50
/** How long a press holds its claim: past it, a press left by a crash no longer stops the next one. */
export const PRESS_LEASE_MS = 10 * 60_000

/** The writes of a run that may prepare something to press (ai-runs.ts RUN_WRITE_LEAVES). */
const PREPARING = new Set(['plugin-operation', 'plugin-create', 'mail-draft', 'mail-draft-version'])
const STILL_WORKING = new Set(['running', 'open', 'retry_later'])

/** What a person reads of a change they overtook (an app that does not draw `overtaken`). */
const overtakenWords = (o: PressOvertaken): string => (o.left.length === 0
  ? o.mine.length > 0 ? 'あなたが先に変えた内容のままにしました' : 'もう同じ内容になっています'
  : `${o.mine.join('・')}は、あなたが先に変えた内容のままです。${o.left.join('・')}は変えていません。要るときは、もう一度頼んでください`)

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const parsed = (text: string | undefined): Record<string, unknown> | null => {
  try { const v: unknown = JSON.parse(text ?? ''); return isObj(v) ? v : null } catch { return null }
}

export interface SetItem { kind: 'approval' | 'mail'; id: string }

/**
 * What a run made that may fill a slot, from its own operations, each once (the slots, not this order, say the order). `incomplete` when a preparing write's result is not known by what it made (a person said it was done, but
 * its answer named nothing, or it is still unsettled).
 */
export function setOfOperations(ops: readonly AiRunOperationRow[]): { items: SetItem[]; incomplete: boolean } {
  const approvals: SetItem[] = []
  const mails: SetItem[] = []
  const seen = new Set<string>()
  let incomplete = false
  for (const o of ops) {
    if (o.refKind === 'approval' || o.refKind === 'outbound') {
      if (o.refId === null) continue
      const item: SetItem = { kind: o.refKind === 'approval' ? 'approval' : 'mail', id: o.refId }
      if (seen.has(`${item.kind}:${item.id}`)) continue
      seen.add(`${item.kind}:${item.id}`)
      if (item.kind === 'approval') approvals.push(item)
      else mails.push(item)
      continue
    }
    if (!PREPARING.has(o.kind)) continue
    if (o.state === 'in_progress' || o.state === 'unknown') incomplete = true
    else if (o.state === 'done' && o.refId === null && o.reconciledBy !== null) incomplete = true
  }
  return { items: [...approvals, ...mails], incomplete }
}

/**
 * A set still to press (`pendingSets`): its run, the record it was prepared on, its items ready to press now, and when the run
 * last moved. `correcting`: not to press yet — its correction is open, at work or left halfway, and the set's card is where it goes on.
 */
export interface PendingSet { runId: string; recordId: string; itemIds: string[]; at: string; correcting?: NonNullable<DecideSetRef['correcting']> }
/** How far back 決めること looks for sets still to press, and how many runs at most. */
export const PENDING_SET_DAYS = 14
export const PENDING_SET_RUNS = 30

/** The state a request was in then: its latest entry by that time that moved it. */
const stateAt = (entries: readonly LedgerEntry[], asOf: string): ApprovalView['state'] | null =>
  (entries.filter(e => e.at <= asOf && e.toState !== null).at(-1)?.toState ?? null) as ApprovalView['state'] | null

/**
 * What a request asks for, line by line. A change is compared by its value (two people may have one name); a create by its
 * shown words, as its card carries no person's id.
 */
export function requestLines(v: Pick<ApprovalView, 'create' | 'changes' | 'proposedReason'>): PressLine[] {
  const made = v.create ? [{ label: '名前', text: v.create.title, same: v.create.title }, ...v.create.fields.map(f => ({ label: f.label, text: f.shown, same: f.shown }))] : []
  const reason = v.proposedReason ? [{ label: '理由', text: v.proposedReason, same: v.proposedReason }] : []
  return [...made, ...v.changes.map(c => ({ label: c.label, text: c.afterShown, same: JSON.stringify(c.after) })), ...reason]
}

const BEING_CORRECTED = { error: 'AI がこの内容を直しています。終わってから、直した内容を確かめて送ってください。何も送っていません', code: 'BEING_CORRECTED' } as const
/** The same refusal once nobody is at it: said to whoever presses, the person who asked for the correction or their approver. */
const CORRECTION_HALTED = { error: 'AI の直しが途中で止まっているので、まだ送れません。直しを頼んだ人が、元の記録のカードで［続きを直してもらう］か［直すのをやめる］を押すと、先へ進めます。何も送っていません', code: BEING_CORRECTED.code } as const
const ALREADY_DECIDED = {
  error: 'この件はもう決まったか、送ったあとなので、この直しでは変えられません。何も作っていません。直っていない所として本人に伝えてください。 / Already decided or sent: this correction cannot change it. Nothing was made; report it as not corrected.',
  code: 'CORRECTION_TOO_LATE',
} as const
/** How many corrections, one of another, are followed back (each is a person's press). */
const CHAIN_MAX = 50
/** The run, then the run it corrects, and so on. */
export function chainOf(handle: Pick<CompanyData, 'aiRuns'>, runId: string): string[] {
  const ids: string[] = []
  for (let id: string | null | undefined = runId; id && ids.length < CHAIN_MAX; id = handle.aiRuns.byId(id)?.revises) ids.push(id)
  return ids
}

/** What the approval's machine may still withdraw: the request a correction's own takes the place of. */
export interface ReplacedRequest { id: string; state: 'pending' | 'sent_back'; version: number }

/**
 * 「直す」 of a set an AI run prepared (shared/core/run-correction.ts): what every door of a prepared thing asks of it. Made by
 * the approvals, handed to the outgoing mail and the press.
 *
 * - While a correction is open, nothing of the sets it corrects leaves: not by the set's press, nor by an item's own card
 *   (`sendRefusal`, asked beside each door's own checks).
 * - What went, may have gone, or was decided is not prepared again (`replacing`): the correction's request takes the place of
 *   the pending one, in the same write; one already decided refuses the new one.
 *
 * A run holds what it made and, through `revises`, what the runs before it made (`heldBy`, its own first).
 */
export function createRunCorrections(deps: { companyData: CompanyDataSource; reads: (member: Member, row: RecordRow) => boolean; nowMs: () => number }) {
  /** Everything the run's set may hold: what it made, then what each run it corrects made; each once. */
  function heldBy(handle: CompanyData, runId: string): SetItem[] {
    const items = chainOf(handle, runId).flatMap(id => setOfOperations(handle.aiRuns.operations(id)).items)
    return items.filter((x, i) => items.findIndex(y => y.kind === x.kind && y.id === x.id) === i)
  }

  /** Whose a prepared thing is: a request's asker, a mail's author. A run may hold another's request (one pending create per source): it stays theirs. */
  function personOf(handle: CompanyData, kind: SetItem['kind'], id: string): string | null {
    if (kind === 'mail') return handle.outbound.mail(id)?.authorId ?? null
    const fields = handle.records.states([id])[0]?.fields
    const by = fields ? (JSON.parse(fields) as Record<string, unknown>).requested_by : null
    return typeof by === 'string' ? by : null
  }
  /** The newest correction of a run, or the run itself; null: no such run. */
  function newestOf(aiRuns: CompanyData['aiRuns'], runId: string): AiRunRow | null {
    let newest = aiRuns.byId(runId)
    for (let next = aiRuns.correctionOf(runId), i = 0; next && i < CHAIN_MAX; i++) [newest, next] = [next, aiRuns.correctionOf(next.id)]
    return newest
  }

  return {
    chainOf: (companyId: string, runId: string): string[] => chainOf(deps.companyData.forCompany(companyId), runId),
    heldBy: (companyId: string, runId: string): SetItem[] => heldBy(deps.companyData.forCompany(companyId), runId),

    /** What an open correction keeps from leaving (`sendRefusal`, seen from the run): its own person's things of the sets it corrects. */
    heldBack(companyId: string, runId: string): SetItem[] {
      const handle = deps.companyData.forCompany(companyId)
      const run = handle.aiRuns.byId(runId)
      return run?.revises && run.closedAt === null ? heldBy(handle, runId).filter(i => personOf(handle, i.kind, i.id) === run.userId) : []
    },

    /** The records a correction wrote besides its set, by title: null where the member reads the record no more. */
    otherWrites(member: Member, runId: string): Array<{ title: string | null }> {
      const handle = deps.companyData.forCompany(member.companyId)
      const inSet = new Set(heldBy(handle, runId).map(x => x.id))
      return handle.records.byIds(handle.records.writtenByRun(runId).filter(id => !inSet.has(id)))
        .map(row => ({ title: row.removedAt === null && deps.reads(member, row) ? row.title : null }))
    },

    /** Whether something prepared may leave now: refused while its own person's correction of its set is open. */
    sendRefusal(companyId: string, kind: SetItem['kind'], id: string): Refusal | null {
      const handle = deps.companyData.forCompany(companyId)
      const { aiRuns } = handle
      const person = personOf(handle, kind, id)
      for (const made of aiRuns.runsThatMade(kind === 'mail' ? 'outbound' : 'approval', id)) {
        const newest = newestOf(aiRuns, made)
        if (!newest?.revises || newest.closedAt !== null || newest.userId !== person) continue
        const { error, code } = claimedAt(newest, deps.nowMs()) ? BEING_CORRECTED : CORRECTION_HALTED
        return refuse('conflict', error, { code })
      }
      return null
    },

    /** The request that stands for this one now: itself, or — withdrawn by a correction — the one asked in its place, if any. */
    standsFor(companyId: string, approvalId: string): string {
      const { aiRuns, records } = deps.companyData.forCompany(companyId)
      const by = records.ledger(approvalId).filter(e => e.toState !== null).at(-1)
      const newest = by?.toState === 'withdrawn' && by.runId && aiRuns.byId(by.runId)?.revises ? newestOf(aiRuns, by.runId) : null
      if (!newest) return approvalId
      const read = (id: string) => { const s = records.states([id])[0]; return { state: s?.state ?? null, operation: s ? (JSON.parse(s.fields) as Record<string, unknown>).operation : undefined } }
      const { operation } = read(approvalId)
      return heldBy(deps.companyData.forCompany(companyId), newest.id)
        .find(i => i.kind === 'approval' && read(i.id).operation === operation && !CLOSED_UNSENT.has(read(i.id).state as ApprovalView['state']))?.id ?? approvalId
    },

    /**
     * What a request a correction makes for `operation` takes the place of: the set's requests for it still open that the
     * run's person asked for (`mayWithdraw`; another's stays as it is). Refused when one of them was decided already. Any other run (or none): nothing.
     */
    replacing(companyId: string, runId: string | null | undefined, operation: string): ReplacedRequest[] | Refusal {
      const handle = deps.companyData.forCompany(companyId)
      const run = runId ? handle.aiRuns.byId(runId) : null
      if (!run?.revises) return []
      const ids = heldBy(handle, run.id).filter(i => i.kind === 'approval').map(i => i.id)
      const out: ReplacedRequest[] = []
      for (const s of handle.records.states(ids)) {
        const fields = typeof s.fields === 'string' ? JSON.parse(s.fields) as Record<string, unknown> : {}
        if (fields.operation !== operation) continue
        // Used, and the outside surely refused it: nothing of it went, so it may be asked anew.
        const used = typeof fields.result_operation_id === 'string' ? handle.plugins.operation(fields.result_operation_id) : null
        if (s.state === 'failed' && used && storedWriteOutcome('plugin-write', used.state).state === 'not-sent') continue
        if (s.state === 'approved' || s.state === 'failed') return refuse('conflict', ALREADY_DECIDED.error, { code: ALREADY_DECIDED.code })
        if ((s.state === 'pending' || s.state === 'sent_back') && mayWithdraw(run.userId, fields.requested_by)) out.push({ id: s.recordId, state: s.state, version: s.version })
      }
      return out
    },
  }
}

export function createPreparedPress(deps: PreparedPressDeps) {
  const { runs, approvals, mail } = deps
  const now = () => (deps.now ? deps.now() : new Date())

  type Filled = { slot: PluginStepSend; approval?: PressRequest; draft?: OutboundMailView; corrected?: true }
  type Step = { pluginId: string; slots: PluginStepSend[] }
  /** What fills each slot of a run, whether something the run itself made fits no slot, and whether anything has no known result (its own or an earlier run's). */
  type Fill = { filled: Filled[]; incomplete: boolean; unknown: boolean }
  type SetRead = { step: string; readiness: PreparedSetView['readiness']; hash: string; filled: Filled[] }

  /**
   * What fills each slot of the run's step: what the run made itself, then — a correction (`revises`) — what the set it
   * corrects holds where it made nothing. A slot filled twice, or a thing no slot takes, makes it `incomplete` — of the run
   * that made it: a correction of that set leaves the odd one out (it stays its person's draft or request, on its own card),
   * or no correction could ever put the set right. What has no known result stays with every later one. `asOf`: the
   * set as it stood then (a correction's 「前」): a request the correction has taken the place of since still fills it.
   */
  async function fillOf(member: Member, run: AiRunRow, step: Step, glance: boolean, asOf: string | null = null): Promise<Outcome<Fill>> {
    const handle = deps.companyData.forCompany(member.companyId)
    const { slots, pluginId } = step
    const own = setOfOperations(handle.aiRuns.operations(run.id))
    const filled: Filled[] = slots.map(slot => ({ slot }))
    let incomplete = false
    for (const item of own.items) {
      let at: number
      if (item.kind === 'approval') {
        // A list (`glance`) reads no card: no look outside for similar records, nothing written.
        const v = glance ? approvals.glance(member, item.id) : await approvals.get(member, item.id).then(a => (a.ok ? a.value.approval : null))
        if (!v) return refuse('forbidden', PREPARED_UNREADABLE.error, { code: PREPARED_UNREADABLE.code })
        // A request withdrawn, sent back or gone stale fills no slot (nothing of it went; the AI may ask again).
        if (CLOSED_UNSENT.has(asOf === null ? v.state : stateAt(handle.records.ledger(item.id), asOf) ?? v.state)) continue
        at = v.pluginId === pluginId ? slots.findIndex(s => s.kind === 'operation' && s.operation === v.operation) : -1
        if (at >= 0 && !filled[at].approval) { filled[at].approval = v; continue }
      } else {
        const d = mail.get(member, item.id)
        if (!d.ok) return refuse('forbidden', PREPARED_UNREADABLE.error, { code: PREPARED_UNREADABLE.code })
        // A draft the run (or its person) threw away fills no slot.
        if (d.value.draft.state === 'discarded') continue
        at = slots.findIndex(s => s.kind === 'mail')
        if (at >= 0 && !filled[at].draft) { filled[at].draft = d.value.draft; continue }
      }
      incomplete = true
    }
    const corrected = run.revises ? handle.aiRuns.byId(run.revises) : null
    if (!corrected) return ok({ filled, incomplete, unknown: own.incomplete || !!run.revises })
    const before = await fillOf(member, corrected, step, glance, asOf)
    if (!before.ok) return before
    return ok({
      filled: filled.map((f, i) => {
        const was = before.value.filled[i]
        if (!f.approval && !f.draft) return was
        // Asked anew by this correction for its person; the same request answered again, or another member's, is as it was.
        return f.approval && f.approval.id !== was.approval?.id && (f.approval as ApprovalView).viewerIsRequester ? { ...f, corrected: true as const } : { ...f, ...(was.corrected ? { corrected: true as const } : {}) }
      }),
      incomplete, unknown: own.incomplete || before.value.unknown,
    })
  }

  /** The run, if it is the member's, with its step's slots as the plugin is installed now. */
  async function stepOf(member: Member, runId: string): Promise<Outcome<Step & { run: AiRunRow; plugin: { version: string; fingerprint: string } }>> {
    const got = runs.get(member, runId)
    if (!got.ok) return got
    const run = deps.companyData.forCompany(member.companyId).aiRuns.byId(runId)
    if (!run) return refuse('not-found', PREPARED_NOTHING.error, { code: PREPARED_NOTHING.code })
    const sep = run.step.indexOf(PLUGIN_RUN_STEP_SEPARATOR)
    const pluginId = sep > 0 ? run.step.slice(0, sep) : null
    const stepName = sep > 0 ? run.step.slice(sep + PLUGIN_RUN_STEP_SEPARATOR.length) : null
    const plugin = pluginId ? await deps.plugin(member.companyId, pluginId) : null
    const slots = plugin && stepName ? plugin.sends(stepName) : undefined
    if (!plugin || !pluginId || !slots) return refuse('not-found', PREPARED_NOTHING.error, { code: PREPARED_NOTHING.code })
    return ok({ run, pluginId, plugin, slots })
  }

  /** The run's set read for the member now. A required slot left empty makes it `incomplete` too. */
  async function readSet(member: Member, runId: string, glance = false): Promise<Outcome<SetRead>> {
    const step = await stepOf(member, runId)
    if (!step.ok) return step
    const { run, plugin, pluginId } = step.value
    const fill = await fillOf(member, run, step.value, glance)
    if (!fill.ok) return fill
    const { filled } = fill.value
    const empty = filled.some(f => !f.slot.optional && !f.approval && !f.draft)
    const readiness: PreparedSetView['readiness'] = STILL_WORKING.has(run.state) ? 'preparing'
      : run.state !== 'done' ? 'stopped'
      : fill.value.incomplete || fill.value.unknown || empty ? 'incomplete' : 'ready'
    const hash = hashCanonical(canonicalJson({
      plugin: { id: pluginId, version: plugin.version, fingerprint: plugin.fingerprint }, step: run.step,
      slots: filled.map(f => ({ ...f.slot, id: idOf(f), hash: f.approval?.hash ?? f.draft?.hash ?? null })),
      // A correction's press is of what it is said not to have corrected too.
      ...(run.revises ? { corrects: run.revises, left: leftOf(member, run.id) } : {}),
    }))
    return ok({ step: run.step, readiness, hash, filled })
  }

  const leftOf = (member: Member, runId: string): string[] => correctionLeftLines(deps.companyData.forCompany(member.companyId).aiRuns.correctionLeft(runId))

  /** Everything a correction changed, compared here from the set as it stood when the correction began and as it is now. */
  async function correctionOf(member: Member, runId: string, filled: Filled[]): Promise<Outcome<PreparedCorrection | null>> {
    const step = await stepOf(member, runId)
    if (!step.ok) return step
    const { run } = step.value
    const handle = deps.companyData.forCompany(member.companyId)
    const corrected = run.revises ? handle.aiRuns.byId(run.revises) : null
    if (!corrected) return ok(null)
    const then = await fillOf(member, corrected, step.value, false, run.createdAt)
    if (!then.ok) return then
    const changes: PreparedChange[] = []
    for (const [i, f] of filled.entries()) {
      const old = then.value.filled[i]
      const [before, after] = [linesOf(member, old, run.createdAt), linesOf(member, f, null)]
      for (const c of changedLines(before, after)) changes.push({ slot: f.slot.slot, kind: f.slot.kind, ...c })
    }
    const others = deps.corrections.otherWrites(member, runId)
    const left = leftOf(member, runId)
    // Asked again, and answered with another member's request: why nothing changed there, and whose it is to change.
    const asked = new Set(setOfOperations(handle.aiRuns.operations(run.id)).items.map(i => i.id))
    if (run.closedAt !== null && filled.some(f => f.approval?.state === 'pending' && asked.has(f.approval.id) && !(f.approval as ApprovalView).viewerIsRequester)) left.push(OTHERS_REQUEST_LINE)
    // Ended, and nothing to show for it, whatever the reason (the AI asked the same again, a change this comparison does
    // not know): said, never a set that looks corrected.
    if (run.closedAt !== null && changes.length === 0 && others.length === 0 && left.length === 0) left.push(CORRECTION_NOTHING_LINE)
    return ok({ of: corrected.id, working: claimedAt(run, now().getTime()), changes, others, left })
  }

  /** What a slot's content says, line by line (label → words): a request's fields after it, a mail's words, recipients and files. */
  function linesOf(member: Member, f: Filled, asOf: string | null): PressLine[] {
    if (f.approval) return requestLines(f.approval as ApprovalView)
    if (f.draft) return mail.lines(member, f.draft.id, asOf)
    return []
  }

  /** Whether a prepared thing is still the member's to press, or to send: read as a list does. */
  function stillOpen(member: Member, i: SetItem): boolean {
    if (i.kind === 'approval') { const v = approvals.glance(member, i.id); return v?.state === 'pending' && v.viewerMayApprove }
    const d = mail.get(member, i.id)
    return d.ok && d.value.draft.state === 'draft'
  }

  const idOf = (f: Filled): string | null => f.approval?.id ?? f.draft?.id ?? null
  /** The content hash of what fills a slot (its card's), or null for an empty optional slot. */
  const itemHash = (f: Filled): string | null => f.approval?.hash ?? f.draft?.hash ?? null

  /** One slot tried: its state, the refusal's code, and — only when it did not go — the refusal's own words for the member. */
  type SlotTry = { state: SlotState; code: string | null; error?: string | null; overtaken?: PressOvertaken }
  const wordsOf = (body: Record<string, unknown>): string | null => (typeof body.error === 'string' ? body.error : null)

  /** A request the presser approves themselves: pending and theirs, or decided by them. Else it waits for someone else. */
  function mine(member: Member, v: PressRequest): boolean {
    if (v.state === 'pending') return v.viewerMayApprove
    if (v.state === 'approved' || v.state === 'failed') return v.outcome?.by === member.userId
    return true
  }

  /** What a decided request recorded (a second press, after a crash, or after a refusal), read back. */
  function decided(member: Member, v: PressRequest): SlotState {
    if (v.state === 'approved') return storedWriteOutcome('plugin-write', 'applied').state
    // Used, and the write did not end well: what its own write recorded — 送れていない only when the outside refused it for
    // sure (`failed`); a write that may have landed, or none found, stays 分からない (never made twice from here).
    if (v.state === 'failed') {
      const id = v.outcome?.resultOperationId ?? null
      const op = id ? deps.companyData.forCompany(member.companyId).plugins.operation(id) : null
      return op ? storedWriteOutcome('plugin-write', op.state).state : 'unknown'
    }
    // Stale, sent back, withdrawn: nothing written by it.
    return 'not-sent'
  }

  /** What a slot is now, before this press tries it (null: open, and the presser's to try). */
  function readBack(member: Member, f: Filled): SlotState | null {
    if (!f.approval && !f.draft) return 'absent'
    if (f.approval) {
      if (f.approval.state === 'pending') return mine(member, f.approval) ? null : 'waiting'
      return decided(member, f.approval)
    }
    const st = f.draft!.state
    if (st === 'draft') return null
    return st === 'sent' ? 'sent' : st === 'unknown' ? 'unknown' : 'not-sent'
  }

  /*
   * Each slot is single-use by its item's own guard, taken before any outside request — so a second press beside a slow
   * first one (its lease run out, or a wrong clock) can start, but never send an item twice:
   * - a request: `approvals.approve` runs under the request's lock (`serialised`, approvals.ts) and is used once
   *   (`approvalNext` → NOT_PENDING); its write takes the open-operation row (`insertOpenOperation`, a unique open write
   *   per outside object, plugin-operation-approvals.ts) before `sendAndSettle`;
   * - a mail: `outbound.startSend` (outbound-mail.ts, in the same transaction as the busy check) inserts the send row
   *   before the provider is called; a second gets SEND_IN_PROGRESS.
   */
  async function pressRequest(member: Member, v: PressRequest, seen: string, showsOkReasons: boolean): Promise<SlotTry> {
    // The hash the person saw on this slot; an OK (`ok_by`) only when the press says its reasons were shown.
    const answer = await approvals.approve(member, v.id, { hash: seen, reason: PRESSED_REASON }, { showsOkReasons })
    if (answer.ok) {
      const op = answer.value.operation ?? null
      const state = answer.value.approval.state === 'approved'
        ? storedWriteOutcome('plugin-write', op?.state ?? 'applied').state
        : storedWriteOutcome('plugin-write', op?.state ?? null).state
      return { state, code: null }
    }
    const code = typeof answer.body.code === 'string' ? answer.body.code : null
    const op = isObj(answer.body.operation) ? answer.body.operation : null
    // A write was started (refused by the service, or still open from an earlier press): what it recorded.
    if (op) {
      const state = storedWriteOutcome('plugin-write', op.state as string).state
      return { state, code, error: state === 'not-sent' ? wordsOf(answer.body) : null }
    }
    // A write that may have gone but is not settled (an earlier one still open, the outside holding another value after
    // our own write): never said to be not sent.
    if (code !== null && MAY_HAVE_GONE.has(code) && code !== 'CHANGED_OUTSIDE') return { state: 'unknown', code }
    // Any other refusal (NOT_PENDING after another press, CONTENT_CHANGED…): the request as it is now.
    const again = await approvals.get(member, v.id)
    if (!again.ok) return { state: 'unknown', code }
    const now = again.value.approval
    const writes = code === 'CHANGED_OUTSIDE' ? writesSince(member, now) : null
    if (code === 'CHANGED_OUTSIDE' && !(writes && provenUnstarted(member, now, writes))) return { state: 'unknown', code }
    const state = now.state === 'pending' ? 'not-sent' : decided(member, now)
    if (state !== 'not-sent') return { state, code, error: null }
    const overtaken = writes && overtakenOf(member, now, writes, answer.body.notHeld)
    return overtaken ? { state, code, error: overtakenWords(overtaken), overtaken } : { state, code, error: wordsOf(answer.body) }
  }

  /** The writes started on a request's record since it was made, newest first; null when they cannot all be seen. */
  function writesSince(member: Member, v: ApprovalView): PluginOperationRow[] | null {
    if (!v.recordId) return null
    const rows = deps.companyData.forCompany(member.companyId).plugins.operationsOn(v.pluginId, v.recordId, WRITES_LOOKED)
    const since = rows.filter(o => o.createdAt >= v.createdAt)
    return since.length === WRITES_LOOKED ? null : since
  }

  /**
   * Whether the value that is not what the request was made on is surely not the request's own doing: no write was ever
   * started for it — not by its id, nor an approved one that does not say for which request (a row from before they did).
   */
  function provenUnstarted(member: Member, v: ApprovalView, writes: readonly PluginOperationRow[]): boolean {
    return deps.companyData.forCompany(member.companyId).plugins.startedOperationOf(v.id) === null
      && !writes.some(o => o.state !== 'failed' && !!o.approvedBy && !o.approvalId)
  }

  /**
   * The fields of a request overtaken since: the presser changed the record themselves (their own write, or one they gave
   * the OK to) and it holds that, or it holds what the request would write. Null when neither explains the refusal (someone
   * else's change), or the request's content is not read. `notHeld`: the fields whose value outside the record does not hold
   * (`executeApproved`): the record says nothing of them, so they are always left. Not told of: nothing is known.
   */
  function overtakenOf(member: Member, v: ApprovalView, writes: readonly PluginOperationRow[], notHeld: unknown): PressOvertaken | null {
    if (!Array.isArray(notHeld)) return null
    const text = v.recordId ? deps.companyData.forCompany(member.companyId).records.states([v.recordId])[0]?.fields : undefined
    const now = parsed(text)
    if (now === null || v.changes.length === 0) return null
    const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
    const own = (field: string) => {
      const last = writes.find(o => o.state !== 'failed' && Object.prototype.hasOwnProperty.call(parsed(o.fields) ?? {}, field))
      return !!last && last.state === 'applied' && ((last.actorKind === 'human' && last.actorId === member.userId) || last.approvedBy === member.userId)
        && same(parsed(last.fields)![field], now[field])
    }
    const mine = v.changes.filter(c => !notHeld.includes(c.field) && own(c.field))
    const rest = v.changes.filter(c => !mine.includes(c))
    const left = rest.filter(c => notHeld.includes(c.field) || !same(now[c.field], c.after))
    if (mine.length === 0 && left.length > 0) return null
    const labels = (list: typeof rest) => list.map(c => c.label)
    return { mine: labels(mine), same: labels(rest.filter(c => !left.includes(c))), left: labels(left) }
  }

  async function pressMail(member: Member, v: OutboundMailView, seen: string, given: Record<string, unknown>): Promise<SlotTry> {
    const body: Record<string, unknown> = { hash: seen }
    if (given.attachmentsShown !== undefined) body.attachmentsShown = given.attachmentsShown
    if (given.awaitReply !== undefined) body.awaitReply = given.awaitReply
    if (given.recipientsShown !== undefined) body.recipientsShown = given.recipientsShown
    if (given.earlierShown !== undefined) body.earlierShown = given.earlierShown
    const sent = await mail.send(member, v.id, body)
    if (sent.ok) return { state: sent.value.outcome === 'sent' ? 'sent' : 'unknown', code: null }
    const code = typeof sent.body.code === 'string' ? sent.body.code : null
    // Refused: what the draft says now (a send live elsewhere, or one that went meanwhile, is never 送れていない).
    const again = mail.get(member, v.id)
    const st = again.ok ? again.value.draft.state : null
    const state: SendState = st === 'sent' ? 'sent' : (st === 'draft' && code !== 'SEND_IN_PROGRESS') || st === 'discarded' ? 'not-sent' : 'unknown'
    return { state, code, error: state === 'not-sent' ? wordsOf(sent.body) : null }
  }

  /**
   * Each slot as a press now would meet it: what its item recorded, else whether what it rests on lets it go
   * (`slotGate`, as the press itself judges) — a slot that would wait or be held never reads as ready to press. A slot
   * still to go before it counts as going (the press tries it first).
   */
  const slotViews = (member: Member, filled: Filled[]): PreparedSlotView[] => {
    const slots = filled.map(f => f.slot)
    const before: SlotState[] = []
    return filled.map((f, i) => {
      const back = readBack(member, f)
      const gate = back === null ? slotGate(slots, i, before) : null
      const state: SlotState | 'ready' = back ?? (gate === 'hold' ? 'held' : gate === 'wait' ? 'waiting' : 'ready')
      before.push(state === 'ready' ? 'sent' : state)
      return { slot: f.slot.slot, kind: f.slot.kind, id: idOf(f), hash: itemHash(f), state, ...(f.corrected ? { corrected: true as const } : {}) }
    })
  }

  /** The first slot this press would send whose mail may not go with its files as they are now (its send would refuse it); null: none. */
  async function fileRefusal(member: Member, filled: Filled[], views: PreparedSlotView[]): Promise<{ at: number; refusal: Refusal } | null> {
    for (const [at, f] of filled.entries()) {
      const refusal = f.draft && views[at].state === 'ready' ? await mail.filesRefusal(member, f.draft.id) : null
      if (refusal) return { at, refusal }
    }
    return null
  }

  /**
   * A press under way now (its lease not run out), and when the set may be pressed again if it never finishes (a press
   * that stopped between a send and its end leaves `pressing` until then; the slots' own records say what went).
   */
  function pressingNow(member: Member, runId: string): PreparedSetView['pressing'] {
    const p = deps.companyData.forCompany(member.companyId).aiRuns.press(runId)
    return p && p.state === 'pressing' && p.leaseUntil !== null && Date.parse(p.leaseUntil) > now().getTime() ? { pressAgainAt: p.leaseUntil } : null
  }

  /**
   * The 案 offered beside a set (owner decision 2026-12-24, 片付け ア): those still to add of the meeting the run's record
   * came from — the newest meeting of that まとまり the member reads, held before the run began — that the member may add
   * now by hand. Never another meeting's, never one they could not add on its own card. Oldest first.
   */
  function openProposals(member: Member, runId: string): Array<PreparedProposalView & { type: string }> {
    const records = deps.records
    if (!records) return []
    const handle = deps.companyData.forCompany(member.companyId)
    const run = handle.aiRuns.byId(runId)
    if (!run || run.subject.kind !== 'record') return []
    // A correction is about the meeting its first run was: one held since brings its own set.
    const first = deps.corrections.chainOf(member.companyId, runId).at(-1)
    const began = Date.parse((first ? handle.aiRuns.byId(first) : null)?.createdAt ?? run.createdAt)
    const fieldsOf = (id: string) => {
      const st = handle.records.states([id])[0]
      try { return { state: st?.state ?? null, version: st?.version ?? 0, fields: st ? JSON.parse(st.fields) as Record<string, unknown> : {} } } catch { return { state: null, version: 0, fields: {} } }
    }
    const meetingIds = handle.records.linksTo([run.subject.id]).filter(l => l.name === MEETING_BUNDLE_LINK).map(l => l.sourceId)
    const meeting = handle.records.byIds(meetingIds)
      .filter(r => r.type === MEETING_TYPE && r.removedAt === null && records.whoMay(member, r.id, []) !== null)
      .map(r => ({ id: r.id, at: String(fieldsOf(r.id).fields.meeting_at ?? '') }))
      .filter(m => m.at !== '' && Date.parse(m.at) <= began)
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))[0]
    if (!meeting) return []
    const out: Array<PreparedProposalView & { type: string; created: string }> = []
    const links = handle.records.linksTo([meeting.id])
    for (const row of handle.records.byIds([...new Set(links.map(l => l.sourceId))])) {
      const rule = proposalOf(row.type)
      if (!rule || row.removedAt !== null || !links.some(l => l.sourceId === row.id && l.name === rule.origin)) continue
      const now = fieldsOf(row.id)
      if (now.state !== rule.state || records.whoMay(member, row.id, [ADOPT_ACTION])?.may[ADOPT_ACTION] !== true) continue
      const text = (k: string) => (typeof now.fields[k] === 'string' && now.fields[k] !== '' ? now.fields[k] as string : null)
      out.push({ id: row.id, type: row.type, version: now.version, title: row.title, assignee: text('assignee'), due: text('due'), created: row.createdAt })
    }
    return out.sort((a, b) => (a.created < b.created ? -1 : a.created > b.created ? 1 : a.id < b.id ? -1 : 1)).map(p => ({ id: p.id, type: p.type, version: p.version, title: p.title, assignee: p.assignee, due: p.due }))
  }

  /**
   * The 案 the person kept ticked, added after the slots whatever they did (a mail that did not go never stops the やること
   * being added, and an 案 not added never stops a send). Only those offered now; each at the version shown. One already
   * added (pressed again, or by someone else) is `already`, never a second やること: adding is the 案's own one-way move.
   */
  async function adoptAll(member: Member, runId: string, asked: Array<{ id: string; version: number }>): Promise<PressProposalResult[]> {
    const records = deps.records
    if (!records || asked.length === 0) return []
    const offered = new Map(openProposals(member, runId).map(p => [p.id, p]))
    const handle = deps.companyData.forCompany(member.companyId)
    const results: PressProposalResult[] = []
    for (const a of asked) {
      const p = offered.get(a.id)
      const stateNow = () => handle.records.states([a.id])[0]?.state ?? null
      if (!p) {
        // Not offered now: added already (by this press before, or someone), else nothing of it is said.
        const rule = handle.records.byIds([a.id]).map(r => proposalOf(r.type))[0]
        const st = stateNow()
        const readable = records.whoMay(member, a.id, []) !== null
        results.push(rule && readable && st !== null && st !== rule.state && st !== DISMISSED ? { id: a.id, state: 'already' }
          : { id: a.id, state: 'not-added', error: rule && readable && st === rule.state ? PROPOSAL_NOT_HERE : PROPOSAL_GONE })
        continue
      }
      let answer: Outcome<unknown>
      try { answer = await records.act(member, { kind: 'human' }, a.id, ADOPT_ACTION, { expectedVersion: a.version }) } catch { answer = refuse('conflict', PROPOSAL_GONE) }
      if (answer.ok) { results.push({ id: a.id, state: 'added' }); continue }
      const st = stateNow()
      const rule = proposalOf(p.type)
      if (rule && st !== null && st !== rule.state && st !== DISMISSED) results.push({ id: a.id, state: 'already' })
      else results.push({ id: a.id, state: 'not-added', error: typeof answer.body.error === 'string' ? answer.body.error : PROPOSAL_GONE })
    }
    return results
  }

  const service = {
    /**
     * GET /prepared-sets?record=<id>: the member's own latest run on this record whose step declares `sends:` (newest
     * first), or null. Only the id: what it holds is read by `view`, with its own checks. Another person's run is never
     * named, nor whether there is one.
     */
    async ofRecord(member: Member, recordId: string): Promise<Outcome<{ runId: string | null }>> {
      if (!RECORD_ID_RE.test(recordId)) return refuse('bad-request', '記録を示してください', { code: 'BAD_INPUT' })
      // An approval request opened on its own (the inbox's row): the set of the run that made it, on the record it is
      // about — read as the member (one they cannot read finds nothing, and says nothing of it).
      let on = recordId
      let made: string | null = null
      if (recordId.startsWith(APPROVAL_ID_PREFIX)) {
        const a = await approvals.get(member, recordId)
        if (!a.ok || !a.value.approval.recordId) return ok({ runId: null })
        on = a.value.approval.recordId
        made = recordId
      }
      const r = deps.companyData.forCompany(member.companyId).aiRuns
      // Newest first: a record used for long has more than `runsOf`'s oldest 100, and its latest set must be the one found.
      for (const run of r.newestRunsOf({ kind: 'record', id: on }, NEWEST_RUNS)) {
        if (run.userId !== member.userId) continue
        const sep = run.step.indexOf(PLUGIN_RUN_STEP_SEPARATOR)
        if (sep <= 0) continue
        const plugin = await deps.plugin(member.companyId, run.step.slice(0, sep))
        if (!plugin?.sends(run.step.slice(sep + PLUGIN_RUN_STEP_SEPARATOR.length))) continue
        // A correction's set holds what it did not touch too.
        if (made !== null && !deps.corrections.heldBy(member.companyId, run.id).some(i => i.id === made)) continue
        return ok({ runId: run.id })
      }
      return ok({ runId: null })
    },

    /**
     * 「確かめて送る」 of 決めること (one job, one row): the member's own sets still to press, each the newest set of its record
     * (the one the record's card shows, `ofRecord`), with the items of it that are ready to press now. Read as the member
     * (`readSet`: a set holding anything they cannot read is left out whole, nothing of it named). Runs closed in the last
     * `PENDING_SET_DAYS` days only, at most `PENDING_SET_RUNS` of them: an older set's items stay rows of their own.
     * And the member's corrections still open (`correcting`), with what they hold back: pressed alone each would only be refused.
     */
    async pendingSets(member: Member): Promise<PendingSet[]> {
      const r = deps.companyData.forCompany(member.companyId).aiRuns
      const since = new Date(now().getTime() - PENDING_SET_DAYS * 86_400_000).toISOString()
      const out: PendingSet[] = []
      const looked = new Set<string>()
      for (const run of r.openOf(member.userId)) {
        if (!run.revises || run.subject.kind !== 'record') continue
        // The record's card shows its newest set: one that is no longer this correction leads nowhere from there.
        const newest = await service.ofRecord(member, run.subject.id)
        if (!newest.ok || newest.value.runId !== run.id) continue
        const itemIds = deps.corrections.heldBack(member.companyId, run.id).filter(i => stillOpen(member, i)).map(i => i.id)
        if (itemIds.length > 0) out.push({ runId: run.id, recordId: run.subject.id, itemIds, at: run.updatedAt, correcting: claimedAt(run, now().getTime()) ? 'working' : 'stopped' })
      }
      for (const run of r.closedOnRecordsSince(member.userId, since, PENDING_SET_RUNS)) {
        const recordId = run.subject.id
        if (looked.has(recordId)) continue
        looked.add(recordId)
        // The record's set is the one its card shows (its newest), whichever of the member's runs closed last there.
        const newest = await service.ofRecord(member, recordId)
        const runId = newest.ok ? newest.value.runId : null
        if (runId === null) continue
        const set = await readSet(member, runId, true)
        if (!set.ok || set.value.readiness !== 'ready') continue
        const views = slotViews(member, set.value.filled)
        const itemIds = set.value.filled.flatMap((f, i) => (views[i]?.state === 'ready' && idOf(f) ? [idOf(f)!] : []))
        if (itemIds.length > 0) out.push({ runId, recordId, itemIds, at: r.byId(runId)?.updatedAt ?? run.updatedAt })
      }
      return out
    },

    /**
     * The record whose set has something to be looked at before this message (null: nothing): while that set — the one the
     * record's card shows — can be pressed and something the message rests on there is still open, pressable now or waiting
     * for someone's OK (`restsOnOf`, the press's own order). One decided the other way, or not known to have gone, holds
     * nothing here: the set never sends what rests on it, so the message's own card is the person's way on. The set's own
     * press comes through here too, with what is before the message recorded as gone.
     */
    async openBefore(member: Member, messageId: string): Promise<OpenBefore | null> {
      const r = deps.companyData.forCompany(member.companyId).aiRuns
      const about = r.runsThatMade('outbound', messageId).map(id => r.byId(id))
        .flatMap(run => (run?.userId === member.userId && run.subject.kind === 'record' ? [run.subject.id] : []))
      for (const recordId of new Set(about)) {
        const newest = await service.ofRecord(member, recordId)
        if (!newest.ok || newest.value.runId === null) continue
        const set = await readSet(member, newest.value.runId, true)
        if (!set.ok || set.value.readiness !== 'ready') continue
        const { filled } = set.value
        const at = filled.findIndex(f => f.draft?.id === messageId)
        if (at < 0) continue
        const views = slotViews(member, filled)
        const open = restsOnOf(filled.map(f => f.slot), at).filter(j => views[j].state === 'ready' || views[j].state === 'waiting')
        if (open.length === 0) continue
        // Nothing left for the member to settle, only others' OK: whose, as the request's own card tells them (`glance`).
        const others = open.every(j => views[j].state === 'waiting')
        return { recordId, ...(others ? { approver: open.map(j => filled[j].approval?.approver).find(x => !!x) ?? null } : {}) }
      }
      return null
    },

    /**
     * The requests of 決めること that will be part of a set in a moment (one job, one row): pressed now, each would be decided
     * apart from the rest of its set. Only what the member's own run made itself (a request it was only given back — asked by
     * the person, or by another run — is not its own) for a slot its step declares, and only while that run is really at
     * work: its claim held (`AI_RUN_CLAIM_TTL_MS` after an app closed or slept it no longer is) and begun less than
     * `PREPARING_HIDDEN_MS` ago. A run that ended, failed, waits or is taken over by nobody hides nothing.
     */
    async preparing(member: Member): Promise<Set<string>> {
      const handle = deps.companyData.forCompany(member.companyId)
      const out = new Set<string>()
      const at = now().getTime()
      for (const run of handle.aiRuns.openOf(member.userId)) {
        if (run.subject.kind !== 'record' || !claimedAt(run, at) || at - Date.parse(run.createdAt) >= PREPARING_HIDDEN_MS) continue
        const sep = run.step.indexOf(PLUGIN_RUN_STEP_SEPARATOR)
        if (sep <= 0) continue
        const pluginId = run.step.slice(0, sep)
        const slots = (await deps.plugin(member.companyId, pluginId))?.sends(run.step.slice(sep + PLUGIN_RUN_STEP_SEPARATOR.length))
        if (!slots) continue
        // A correction at work: what it holds of the set before it cannot be pressed either.
        const by = new Set(deps.corrections.chainOf(member.companyId, run.id))
        for (const { kind, id } of deps.corrections.heldBy(member.companyId, run.id)) {
          if (kind !== 'approval' || !by.has(handle.records.ledger(id)[0]?.runId ?? '')) continue
          const v = approvals.glance(member, id)
          if (v && v.pluginId === pluginId && slots.some(s => s.kind === 'operation' && s.operation === v.operation)) out.add(id)
        }
      }
      return out
    },

    /** GET /ai-runs/:runId/prepared: the set as the run's person may press it now. */
    async view(member: Member, runId: string): Promise<Outcome<{ prepared: PreparedSetView }>> {
      const set = await readSet(member, runId)
      if (!set.ok) return set
      const proposals = openProposals(member, runId).map(p => ({ id: p.id, version: p.version, title: p.title, assignee: p.assignee, due: p.due }))
      const correction = await correctionOf(member, runId, set.value.filled)
      if (!correction.ok) return correction
      const correctedBy = deps.companyData.forCompany(member.companyId).aiRuns.correctionOf(runId)?.id
      const slots = slotViews(member, set.value.filled)
      const stopping = set.value.readiness === 'ready' && !correctedBy ? await fileRefusal(member, set.value.filled, slots) : null
      if (stopping) slots[stopping.at].blocked = { code: String(stopping.refusal.body.code), error: wordsOf(stopping.refusal.body) ?? '' }
      return ok({ prepared: { ...(correction.value ? { correction: correction.value } : {}), ...(correctedBy ? { correctedBy } : {}), runId, step: set.value.step, readiness: set.value.readiness, hash: set.value.hash, slots, pressing: pressingNow(member, runId), ...(deps.records ? { proposals } : {}) } })
    },

    /**
     * POST /ai-runs/:runId/correct `{ deviceId, conversationId }` — 「直す」: a new run of the same step that corrects this set
     * (or goes on with the correction already open). From then on this set is never pressed, whatever becomes of the
     * correction. Only the record's newest set, with something in it still open; nothing of it may be on its way outside.
     */
    async startCorrection(member: Member, runId: string, body: unknown, appBuild?: string | null): Promise<Outcome<{ run: AiRunView; created: boolean; step: PluginStepOnRecord | null }>> {
      const set = await readSet(member, runId)
      if (!set.ok) return set
      const handle = deps.companyData.forCompany(member.companyId)
      const there = handle.aiRuns.correctionOf(runId)
      if (!there) {
        const run = handle.aiRuns.byId(runId)
        const newest = await service.ofRecord(member, run?.subject.id ?? '')
        if (!newest.ok || newest.value.runId !== runId) return refuse('conflict', NOT_NEWEST_SET.error, { code: NOT_NEWEST_SET.code })
        if (!set.value.filled.some(f => f.approval?.state === 'pending' || f.draft?.state === 'draft' || (!f.slot.optional && idOf(f) === null))) {
          return refuse('conflict', NOTHING_TO_CORRECT.error, { code: NOTHING_TO_CORRECT.code })
        }
      }
      const leaving = (): Refusal | null => (deps.corrections.heldBy(member.companyId, runId).some(i => (i.kind === 'approval'
        ? handle.records.states([i.id])[0]?.state === 'pending' && handle.plugins.startedOperationOf(i.id) !== null
        : handle.outbound.lastSend(i.id)?.outcome === 'sending'))
        ? refuse('conflict', PRESS_IN_PROGRESS.error, { code: PRESS_IN_PROGRESS.code }) : null)
      const claimed = await runs.claimCorrection(member, runId, body, leaving, appBuild)
      return claimed.ok ? ok({ ...claimed.value, step: deps.stepToCorrect?.(member, claimed.value.run.recordId, claimed.value.run.step) ?? null }) : claimed
    },

    /**
     * POST /ai-runs/:runId/prepared/press `{ hash, attachmentsShown?, awaitReply?, recipientsShown?, earlierShown? }`: each slot in the declared order,
     * as far as what it rests on went. Answers the one result and each slot's.
     */
    async press(member: Member, runId: string, body: unknown, route: { showsOkReasons?: boolean } = {}): Promise<Outcome<{ press: PressAnswer }>> {
      const b = isObj(body) ? body : {}
      if (typeof b.hash !== 'string' || b.hash.length === 0 || b.hash.length > 200) return refuse('bad-request', '押す内容を示してください', { code: 'BAD_INPUT' })
      // Each slot's hash as the person saw it, in the declared order: what is pressed is what was shown, slot by slot.
      const seen = Array.isArray(b.slots) && b.slots.length <= MAX_STEP_SENDS
        ? b.slots.map(x => (isObj(x) && typeof x.slot === 'string' && (typeof x.hash === 'string' || x.hash === null) ? { slot: x.slot, hash: x.hash as string | null } : null))
        : null
      if (seen === null || seen.some(x => x === null)) return refuse('bad-request', '押す内容を示してください', { code: 'BAD_INPUT' })
      // The 案 kept ticked (absent: an older app, none).
      const adopt = b.adopt === undefined ? [] : Array.isArray(b.adopt) && b.adopt.length <= MAX_ADOPT
        ? b.adopt.map(x => (isObj(x) && typeof x.id === 'string' && RECORD_ID_RE.test(x.id) && Number.isInteger(x.version) ? { id: x.id, version: x.version as number } : null))
        : null
      if (adopt === null || adopt.some(x => x === null)) return refuse('bad-request', '押す内容を示してください', { code: 'BAD_INPUT' })
      const sameAsSeen = (set: SetRead) => set.filled.length === seen.length && set.filled.every((f, i) => f.slot.slot === seen[i]!.slot && itemHash(f) === seen[i]!.hash)
      const changed = (set: SetRead): Outcome<{ press: PressAnswer }> => ok({ press: {
        outcome: 'changed', slots: set.filled.map(f => ({ slot: f.slot.slot, kind: f.slot.kind, id: idOf(f), state: readBack(member, f) ?? 'held', code: null })),
      } })
      const first = await readSet(member, runId)
      if (!first.ok) return first
      const r = deps.companyData.forCompany(member.companyId).aiRuns
      // Corrected, or being corrected: this set is never pressed again (`claimPress` holds it too, whatever happens between).
      if (r.correctionOf(runId)) return refuse('conflict', SET_CORRECTED.error, { code: SET_CORRECTED.code })
      if (r.byId(runId)?.revises && b.correctionShown !== true) return refuse('conflict', CORRECTION_NOT_SHOWN.error, { code: CORRECTION_NOT_SHOWN.code })
      if (first.value.readiness !== 'ready') {
        const words = NOT_READY[first.value.readiness]
        return refuse('conflict', words.error, { code: words.code })
      }
      // What was shown is not what is there: nothing starts, and no claim is taken.
      if (first.value.hash !== b.hash || !sameAsSeen(first.value)) return changed(first.value)
      // A mail still marked 「要確認」 would be refused at its own send, maybe after a write went: the whole set is refused
      // before anything starts (the content is the one hashed above, so the marks read here are the ones that would go).
      // So is a first Slack message the press does not name the colleague of: a card that does not show them.
      // Only a message this press would send: one that waits its turn asks for nothing yet (its own send asks it then).
      const views = slotViews(member, first.value.filled)
      for (const [i, f] of first.value.filled.entries()) {
        if (!f.draft || views[i].state !== 'ready') continue
        const left = unfilledLeftText(f.draft.subject, f.draft.body ?? '')
        if (left !== null) return refuse('conflict', left, { code: 'UNFILLED_LEFT' })
        const whom = whomShown(f.draft)
        if (whom !== undefined && !(whom && namesWhomShown(b.recipientsShown, whom[0]))) return refuse('conflict', CHAT_NOT_SHOWN_TEXT, { code: 'RECIPIENT_NOT_SHOWN' })
        // …or whose earlier message to them it does not show (asked again at the message's own send).
        const unseen = earlierNotShownText(f.draft.earlierToSame, b.earlierShown)
        if (unseen !== null) return refuse('conflict', unseen, { code: 'EARLIER_SEND_NOT_SHOWN' })
      }
      // …or one its own send would refuse for its files (a copy gone, another document now).
      const stopping = await fileRefusal(member, first.value.filled, views)
      if (stopping) return stopping.refusal
      const claim = deps.newClaim()
      const at = now()
      if (!r.claimPress(runId, { hash: b.hash, claim, by: member.userId, at: at.toISOString(), leaseUntil: new Date(at.getTime() + PRESS_LEASE_MS).toISOString() }, at.toISOString())) {
        if (r.correctionOf(runId)) return refuse('conflict', SET_CORRECTED.error, { code: SET_CORRECTED.code })
        // What already went (each item's own record) and when it may be pressed again: never an endless wait.
        return refuse('conflict', PRESS_IN_PROGRESS.error, {
          code: PRESS_IN_PROGRESS.code, pressing: pressingNow(member, runId), slots: slotViews(member, first.value.filled),
        })
      }
      let ending: 'pressed' | 'waiting' | 'released' = 'released'
      try {
        // Read again under the claim: anything changed while it was taken starts nothing.
        const set = await readSet(member, runId)
        if (!set.ok) return set
        if (set.value.readiness !== 'ready' || set.value.hash !== b.hash || !sameAsSeen(set.value)) return changed(set.value)
        const slots = set.value.filled.map(f => f.slot)
        const states: SlotState[] = []
        const settled: boolean[] = []
        const results: PressSlotResult[] = []
        for (const [i, f] of set.value.filled.entries()) {
          let state = readBack(member, f)
          let code: string | null = null
          let error: string | null | undefined = null
          let overtaken: PressOvertaken | undefined
          if (state === null) {
            const gate = slotGate(slots, i, states)
            if (gate === 'hold') state = 'held'
            else if (gate === 'wait') state = 'waiting'
            else {
              // A slot that throws is that slot's unknown (it may have gone); the answer still lists the others.
              try {
                ({ state, code, error, overtaken } = f.approval ? await pressRequest(member, f.approval, itemHash(f)!, route.showsOkReasons === true) : await pressMail(member, f.draft!, itemHash(f)!, b))
              } catch { state = 'unknown'; code = null }
            }
          }
          states.push(state)
          settled.push(overtaken?.left.length === 0)
          results.push({ slot: f.slot.slot, kind: f.slot.kind, id: idOf(f), state, code, ...(error ? { error } : {}), ...(overtaken ? { overtaken } : {}) })
        }
        const outcome = pressOutcome(states, settled)
        ending = outcome === 'waiting' ? 'waiting' : 'pressed'
        const adopted = await adoptAll(member, runId, [...new Map(adopt.map(x => [x!.id, x!])).values()])
        return ok({ press: { outcome, slots: results, ...(adopt.length > 0 ? { adopted } : {}) } })
      } finally {
        r.finishPress(runId, claim, ending)
      }
    },
  }
  return service
}

export type PreparedPressService = ReturnType<typeof createPreparedPress>
