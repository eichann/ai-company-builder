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
 * - One hash for the whole set (the plugin as installed, the step, each slot's kind, what fills it and its own content
 *   hash, in order): a press carrying any other starts nothing (`changed`), before and again after the claim.
 * - A slot the presser cannot read stops the whole press, and is never named (`PREPARED_UNREADABLE`).
 * - 分からない is never sent again: a mail sent or of unknown outcome is refused by its own send row; a request decided,
 *   or with a write still open, by the request's lock and its one use. Its slot reads back as recorded.
 * - One press of a run at a time: `claimPress`, one conditional UPDATE of the run's `press_state`. Its lease only frees
 *   a claim a crash left behind; what was sent before the crash is read back from each slot's own record.
 */
import { pressOutcome, PRESSED_REASON, slotGate, type SlotState } from '../../shared/core/prepared-press'
import { canonicalJson } from '../../shared/core/fixed-content'
import { unfilledLeftText } from '../../shared/core/unfilled-marks'
import { sendNamesWhomShown } from '../../shared/core/outbound-words'
import { RECORD_ID_RE } from '../../shared/core/records'
import { MAX_STEP_SENDS } from '../../shared/core/plugin-flow-declaration'
import { PLUGIN_RUN_STEP_SEPARATOR } from '../../shared/core/plugin-run-step-name'
import type { PluginStepSend } from '../../shared/core/plugin-declaration'
import { storedWriteOutcome, type SendState } from '../../shared/core/send-outcome'
import type { ApprovalView } from '../../shared/types/approvals'
import type { AiRunView } from '../../shared/types/ai-runs'
import type { MailSendAnswer, OutboundMailView } from '../../shared/types/outbound-mail'
import type { PluginOperationRecordView } from '../../shared/types/plugins'
import type { PreparedProposalView, PreparedSetView, PreparedSlotView, PressAnswer, PressProposalResult, PressSlotResult } from '../../shared/types/prepared-press'
import { proposalOf } from '../../shared/core/core-types'
import type { AiRunOperationRow } from '../ports/ai-runs'
import type { CompanyDataSource } from '../ports/company-data'
import { hashCanonical } from '../lib/content-hash'
import type { Member } from './access'
import { ok, refuse, type Outcome } from './outcome'

/** What the press needs of the runs (services/ai-runs.ts): who reaches a run, and its state. */
export interface PressRuns {
  get(member: Member, runId: string): Outcome<{ run: AiRunView }>
}

/** What a set reads of a request: what its press is decided by (a card's `ApprovalView` has it, and so has `glance`). */
export type PressRequest = Pick<ApprovalView, 'id' | 'state' | 'pluginId' | 'operation' | 'hash' | 'viewerMayApprove'> &
  { outcome: { by: string; resultOperationId?: string | null } | null }

/** What the press needs of the approvals (services/approvals.ts). */
export interface PressApprovals {
  get(member: Member, id: string): Promise<Outcome<{ approval: ApprovalView }>>
  /** The same request's few facts without its card (no look outside, nothing written); null where `get` finds none. */
  glance(member: Member, id: string): PressRequest | null
  approve(member: Member, id: string, body: unknown, route?: { showsOkReasons?: boolean }): Promise<Outcome<{ approval: ApprovalView; operation?: PluginOperationRecordView }>>
}

/** What the press needs of the outgoing mail (services/mail/outbound-mail.ts). */
export interface PressMail {
  get(member: Member, messageId: unknown): Outcome<{ draft: OutboundMailView }>
  send(member: Member, messageId: unknown, body: unknown): Promise<Outcome<MailSendAnswer>>
}

/** The installed plugin a run's step belongs to, as the press reads its declaration (null: not installed or off). */
export type PressPlugin = (companyId: string, pluginId: string) => Promise<{ version: string; fingerprint: string; sends: (step: string) => PluginStepSend[] | undefined } | null>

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
  companyData: CompanyDataSource
  runs: PressRuns
  approvals: PressApprovals
  mail: PressMail
  plugin: PressPlugin
  /** Absent: no 案 are offered beside a set (`proposals` is never answered). */
  records?: PressRecords
  now?: () => Date
  newClaim: () => string
}

export const PREPARED_UNREADABLE = { error: 'この中に、あなたが見られないものが入っています。管理者に相談してください', code: 'PREPARED_UNREADABLE' } as const
export const PREPARED_NOTHING = { error: 'この回で準備したものはありません', code: 'PREPARED_NOTHING' } as const
/** Refusals of an approve that leave a write possibly gone (never said to be not sent). */
const MAY_HAVE_GONE = new Set(['WRITE_UNSETTLED', 'CHANGED_OUTSIDE'])
/** Requests closed before anything of them was sent. */
const CLOSED_UNSENT = new Set<ApprovalView['state']>(['withdrawn', 'sent_back', 'stale'])

export const PRESS_IN_PROGRESS = { error: 'いま送っています。送れたものは一覧に出ます。終わらないまま時間が過ぎたら、もう一度押せます', code: 'PRESS_IN_PROGRESS' } as const
const NOT_READY = {
  preparing: { error: 'AI がまだ準備しています。終わってから押してください', code: 'PREPARE_NOT_DONE' },
  stopped: { error: '準備が途中で止まりました。止まった理由を見てから、もう一度頼んでください', code: 'PREPARE_STOPPED' },
  incomplete: { error: '準備したものが、この手順で送るものとそろっていません。AI にもう一度準備してもらってください', code: 'PREPARE_INCOMPLETE' },
} as const
/** A first Slack message is sent on its own card (whom it goes to is checked there), never inside a set's press. */
const CHAT_START_ALONE = { error: 'Slack の最初の1通は、下のカードで相手を確かめてから送ってください。何も送っていません', code: 'CHAT_START_ALONE' } as const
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

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

interface SetItem { kind: 'approval' | 'mail'; id: string }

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

/** A set still to press (`pendingSets`): its run, the record it was prepared on, its items ready to press now, and when the run last moved. */
export interface PendingSet { runId: string; recordId: string; itemIds: string[]; at: string }
/** How far back 決めること looks for sets still to press, and how many runs at most. */
export const PENDING_SET_DAYS = 14
export const PENDING_SET_RUNS = 30

export function createPreparedPress(deps: PreparedPressDeps) {
  const { runs, approvals, mail } = deps
  const now = () => (deps.now ? deps.now() : new Date())

  type Filled = { slot: PluginStepSend; approval?: PressRequest; draft?: OutboundMailView }
  type SetRead = { readiness: PreparedSetView['readiness']; hash: string; filled: Filled[] }

  /**
   * The run, if it is the member's, and its set read for the member now: each declared slot with what fills it. A slot
   * filled twice, a thing no slot takes, or a required slot left empty make it `incomplete`.
   */
  async function readSet(member: Member, runId: string, glance = false): Promise<Outcome<SetRead>> {
    const got = runs.get(member, runId)
    if (!got.ok) return got
    const run = deps.companyData.forCompany(member.companyId).aiRuns.byId(runId)
    if (!run) return refuse('not-found', PREPARED_NOTHING.error, { code: PREPARED_NOTHING.code })
    const sep = run.step.indexOf(PLUGIN_RUN_STEP_SEPARATOR)
    const pluginId = sep > 0 ? run.step.slice(0, sep) : null
    const stepName = sep > 0 ? run.step.slice(sep + PLUGIN_RUN_STEP_SEPARATOR.length) : null
    const plugin = pluginId ? await deps.plugin(member.companyId, pluginId) : null
    const slots = plugin && stepName ? plugin.sends(stepName) : undefined
    if (!plugin || !slots) return refuse('not-found', PREPARED_NOTHING.error, { code: PREPARED_NOTHING.code })
    const { items, incomplete } = setOfOperations(deps.companyData.forCompany(member.companyId).aiRuns.operations(run.id))
    const filled: Filled[] = slots.map(slot => ({ slot }))
    let unmatched = false
    for (const item of items) {
      let at: number
      if (item.kind === 'approval') {
        // A list (`glance`) reads no card: no look outside for similar records, nothing written.
        const v = glance ? approvals.glance(member, item.id) : await approvals.get(member, item.id).then(a => (a.ok ? a.value.approval : null))
        if (!v) return refuse('forbidden', PREPARED_UNREADABLE.error, { code: PREPARED_UNREADABLE.code })
        // A request withdrawn, sent back or gone stale fills no slot (nothing of it went; the AI may ask again).
        if (CLOSED_UNSENT.has(v.state)) continue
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
      unmatched = true
    }
    const empty = filled.some(f => !f.slot.optional && !f.approval && !f.draft)
    const readiness: PreparedSetView['readiness'] = STILL_WORKING.has(run.state) ? 'preparing'
      : run.state !== 'done' ? 'stopped'
      : incomplete || unmatched || empty ? 'incomplete' : 'ready'
    const hash = hashCanonical(canonicalJson({
      plugin: { id: pluginId, version: plugin.version, fingerprint: plugin.fingerprint }, step: run.step,
      slots: filled.map(f => ({ ...f.slot, id: idOf(f), hash: f.approval?.hash ?? f.draft?.hash ?? null })),
    }))
    return ok({ readiness, hash, filled })
  }

  const idOf = (f: Filled): string | null => f.approval?.id ?? f.draft?.id ?? null
  /** The content hash of what fills a slot (its card's), or null for an empty optional slot. */
  const itemHash = (f: Filled): string | null => f.approval?.hash ?? f.draft?.hash ?? null

  /** One slot tried: its state, the refusal's code, and — only when it did not go — the refusal's own words for the member. */
  type SlotTry = { state: SlotState; code: string | null; error?: string | null }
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
    if (code !== null && MAY_HAVE_GONE.has(code)) return { state: 'unknown', code }
    // Any other refusal (NOT_PENDING after another press, CONTENT_CHANGED…): the request as it is now.
    const again = await approvals.get(member, v.id)
    if (!again.ok) return { state: 'unknown', code }
    const state = again.value.approval.state === 'pending' ? 'not-sent' : decided(member, again.value.approval)
    return { state, code, error: state === 'not-sent' ? wordsOf(answer.body) : null }
  }

  async function pressMail(member: Member, v: OutboundMailView, seen: string, given: Record<string, unknown>): Promise<SlotTry> {
    const body: Record<string, unknown> = { hash: seen }
    if (given.attachmentsShown !== undefined) body.attachmentsShown = given.attachmentsShown
    if (given.awaitReply !== undefined) body.awaitReply = given.awaitReply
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
      return { slot: f.slot.slot, kind: f.slot.kind, id: idOf(f), hash: itemHash(f), state }
    })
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
    const fieldsOf = (id: string) => {
      const st = handle.records.states([id])[0]
      try { return { state: st?.state ?? null, version: st?.version ?? 0, fields: st ? JSON.parse(st.fields) as Record<string, unknown> : {} } } catch { return { state: null, version: 0, fields: {} } }
    }
    const meetingIds = handle.records.linksTo([run.subject.id]).filter(l => l.name === MEETING_BUNDLE_LINK).map(l => l.sourceId)
    const meeting = handle.records.byIds(meetingIds)
      .filter(r => r.type === MEETING_TYPE && r.removedAt === null && records.whoMay(member, r.id, []) !== null)
      .map(r => ({ id: r.id, at: String(fieldsOf(r.id).fields.meeting_at ?? '') }))
      .filter(m => m.at !== '' && Date.parse(m.at) <= Date.parse(run.createdAt))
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
        if (made !== null && !setOfOperations(r.operations(run.id)).items.some(i => i.id === made)) continue
        return ok({ runId: run.id })
      }
      return ok({ runId: null })
    },

    /**
     * 「確かめて送る」 of 決めること (one job, one row): the member's own sets still to press, each the newest set of its record
     * (the one the record's card shows, `ofRecord`), with the items of it that are ready to press now. Read as the member
     * (`readSet`: a set holding anything they cannot read is left out whole, nothing of it named). Runs closed in the last
     * `PENDING_SET_DAYS` days only, at most `PENDING_SET_RUNS` of them: an older set's items stay rows of their own.
     */
    async pendingSets(member: Member): Promise<PendingSet[]> {
      const r = deps.companyData.forCompany(member.companyId).aiRuns
      const since = new Date(now().getTime() - PENDING_SET_DAYS * 86_400_000).toISOString()
      const out: PendingSet[] = []
      const looked = new Set<string>()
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
        if (run.subject.kind !== 'record' || run.claimExpiresAt === null) continue
        if (Date.parse(run.claimExpiresAt) <= at || at - Date.parse(run.createdAt) >= PREPARING_HIDDEN_MS) continue
        const sep = run.step.indexOf(PLUGIN_RUN_STEP_SEPARATOR)
        if (sep <= 0) continue
        const pluginId = run.step.slice(0, sep)
        const slots = (await deps.plugin(member.companyId, pluginId))?.sends(run.step.slice(sep + PLUGIN_RUN_STEP_SEPARATOR.length))
        if (!slots) continue
        for (const { kind, id } of setOfOperations(handle.aiRuns.operations(run.id)).items) {
          if (kind !== 'approval' || handle.records.ledger(id)[0]?.runId !== run.id) continue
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
      return ok({ prepared: { runId, readiness: set.value.readiness, hash: set.value.hash, slots: slotViews(member, set.value.filled), pressing: pressingNow(member, runId), ...(deps.records ? { proposals } : {}) } })
    },

    /**
     * POST /ai-runs/:runId/prepared/press `{ hash, attachmentsShown?, awaitReply? }`: each slot in the declared order,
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
      if (first.value.readiness !== 'ready') {
        const words = NOT_READY[first.value.readiness]
        return refuse('conflict', words.error, { code: words.code })
      }
      // What was shown is not what is there: nothing starts, and no claim is taken.
      if (first.value.hash !== b.hash || !sameAsSeen(first.value)) return changed(first.value)
      // A mail still marked 「要確認」 would be refused at its own send, maybe after a write went: the whole set is refused
      // before anything starts (the content is the one hashed above, so the marks read here are the ones that would go).
      // So is a first Slack message to a colleague: its send must name whom it was shown to, which only its own card does.
      for (const f of first.value.filled) {
        if (!f.draft || readBack(member, f) !== null) continue
        const left = unfilledLeftText(f.draft.subject, f.draft.body ?? '')
        if (left !== null) return refuse('conflict', left, { code: 'UNFILLED_LEFT' })
        if (sendNamesWhomShown(f.draft)) return refuse('conflict', CHAT_START_ALONE.error, { code: CHAT_START_ALONE.code })
      }
      const r = deps.companyData.forCompany(member.companyId).aiRuns
      const claim = deps.newClaim()
      const at = now()
      if (!r.claimPress(runId, { hash: b.hash, claim, by: member.userId, at: at.toISOString(), leaseUntil: new Date(at.getTime() + PRESS_LEASE_MS).toISOString() }, at.toISOString())) {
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
        const results: PressSlotResult[] = []
        for (const [i, f] of set.value.filled.entries()) {
          let state = readBack(member, f)
          let code: string | null = null
          let error: string | null | undefined = null
          if (state === null) {
            const gate = slotGate(slots, i, states)
            if (gate === 'hold') state = 'held'
            else if (gate === 'wait') state = 'waiting'
            else {
              // A slot that throws is that slot's unknown (it may have gone); the answer still lists the others.
              try {
                ({ state, code, error } = f.approval ? await pressRequest(member, f.approval, itemHash(f)!, route.showsOkReasons === true) : await pressMail(member, f.draft!, itemHash(f)!, b))
              } catch { state = 'unknown'; code = null }
            }
          }
          states.push(state)
          results.push({ slot: f.slot.slot, kind: f.slot.kind, id: idOf(f), state, code, ...(error ? { error } : {}) })
        }
        const outcome = pressOutcome(states)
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
