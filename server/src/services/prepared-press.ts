/**
 * 「確かめて1回押す」 (design memo C, 12/23): the one press that sends what an AI run prepared while nobody was there.
 *
 * **What the run prepared is already recorded, at the moment it was prepared.** Every write of a run goes through its
 * key (ai-runs.ts `keyed`), which keeps what the answer named: an approval request (`approval`) or a mail draft
 * (`outbound`) — a reused one too (an identical pending request answers `existing: true` with its id; a draft answers
 * `reused: true`). So the set is the run's own operations; no second list is kept that could drift from them, and
 * nothing is inferred from the change history (Codex on the memo, 1). The run is the one owner of "finished": an
 * operation is added only under the run's fence while it is held, and `done` is the run's only closed state, so a
 * finished run's set never changes (the memo's 「閉じる」).
 *
 * **The press** (`press`) is not a new approval or a new send. It calls `approvals.approve` (each request with the hash
 * the card showed, the fixed reason of D1) and `outboundMail.send` (the draft's shown hash) — their checks, their one
 * use, their stored outcomes — in this order: the presser's own requests, then the mail only when every one of them was
 * taken by the service (shared/core/prepared-press.ts `mailMayGo`). A request waiting for someone else (a stronger
 * approver) does not hold the mail (D2). The answer is one of the memo's seven results (`pressOutcome`).
 *
 * Invariants and their guards:
 * - Only the run's own person presses, with their session: `runs.get` (the one rule of who reaches a run) answers
 *   first; the route is a session route (an AI's token reaches none).
 * - Nothing starts unless the press names exactly the set's items, each pending one with its newest hash (`changed`).
 * - An item the presser cannot read stops the whole press, and is never named (`PREPARED_UNREADABLE`).
 * - The mail never leaves before the presser's requests were taken; 分からない is never read as 送れていない.
 * - A second press continues: what was decided is read back from what it recorded (approved → taken; failed → may
 *   have; a mail sent or of unknown outcome is never sent again: the mail's own send row refuses it).
 * - Two presses of one set at once: serialised in this process; the approval's own lock, its one use, and the mail's
 *   send row are what make each item happen once.
 */
import { mailMayGo, pressOutcome, PRESSED_REASON, type PressedMail, type PressedRequest } from '../../shared/core/prepared-press'
import { storedWriteOutcome, type SendState } from '../../shared/core/send-outcome'
import type { ApprovalView } from '../../shared/types/approvals'
import type { AiRunView } from '../../shared/types/ai-runs'
import type { MailSendAnswer, OutboundMailView } from '../../shared/types/outbound-mail'
import type { PluginOperationRecordView } from '../../shared/types/plugins'
import type { PreparedItemView, PreparedSetView, PressAnswer, PressItemResult } from '../../shared/types/prepared-press'
import type { AiRunOperationRow } from '../ports/ai-runs'
import type { CompanyDataSource } from '../ports/company-data'
import type { Member } from './access'
import { ok, refuse, type Outcome } from './outcome'

/** What the press needs of the runs (services/ai-runs.ts): who reaches a run, and its state. */
export interface PressRuns {
  get(member: Member, runId: string): Outcome<{ run: AiRunView }>
}

/** What the press needs of the approvals (services/approvals.ts). */
export interface PressApprovals {
  get(member: Member, id: string): Promise<Outcome<{ approval: ApprovalView }>>
  approve(member: Member, id: string, body: unknown): Promise<Outcome<{ approval: ApprovalView; operation?: PluginOperationRecordView }>>
}

/** What the press needs of the outgoing mail (services/mail/outbound-mail.ts). */
export interface PressMail {
  get(member: Member, messageId: unknown): Outcome<{ draft: OutboundMailView }>
  send(member: Member, messageId: unknown, body: unknown): Promise<Outcome<MailSendAnswer>>
}

export interface PreparedPressDeps {
  companyData: CompanyDataSource
  runs: PressRuns
  approvals: PressApprovals
  mail: PressMail
}

export const PREPARED_UNREADABLE = { error: 'この中に、あなたが見られないものが入っています。管理者に相談してください', code: 'PREPARED_UNREADABLE' } as const
export const PREPARED_NOTHING = { error: 'この回で準備したものはありません', code: 'PREPARED_NOTHING' } as const
const NOT_READY = {
  preparing: { error: 'AI がまだ準備しています。終わってから押してください', code: 'PREPARE_NOT_DONE' },
  stopped: { error: '準備が途中で止まりました。止まった理由を見てから、もう一度頼んでください', code: 'PREPARE_STOPPED' },
  incomplete: { error: '準備したものの一部が分からなくなりました。AI にもう一度準備してもらってください', code: 'PREPARE_INCOMPLETE' },
} as const
/** At most this many items in one set (a run prepares a handful; the press names each). */
export const PRESS_MAX_ITEMS = 50

/** The writes of a run that may prepare something to press (ai-runs.ts RUN_WRITE_LEAVES). */
const PREPARING = new Set(['plugin-operation', 'plugin-create', 'mail-draft', 'mail-draft-version'])
const STILL_WORKING = new Set(['running', 'open', 'retry_later'])

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

interface SetItem { kind: 'approval' | 'mail'; id: string }

/**
 * The set of a run, from its own operations: the requests first, then the mails, each in the order the run made them,
 * each once. `incomplete` when a preparing write's result is not known by what it made (a person said it was done, but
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

export function createPreparedPress(deps: PreparedPressDeps) {
  const { runs, approvals, mail } = deps
  const chains = new Map<string, Promise<unknown>>()

  /** One press of a set at a time in this process (the items' own locks and one-use rules are the real guard). */
  function serialised<T>(key: string, work: () => Promise<T>): Promise<T> {
    const before = chains.get(key) ?? Promise.resolve()
    const next = before.then(work, work)
    const settled = next.catch(() => undefined)
    chains.set(key, settled)
    void settled.then(() => { if (chains.get(key) === settled) chains.delete(key) })
    return next
  }

  type Read = { item: SetItem; view: PreparedItemView; approval?: ApprovalView; draft?: OutboundMailView }

  /** The run, if it is the member's, and its set read for the member now; else the refusal. */
  async function readSet(member: Member, runId: string): Promise<Outcome<{ readiness: PreparedSetView['readiness']; reads: Read[] }>> {
    const got = runs.get(member, runId)
    if (!got.ok) return got
    const run = got.value.run
    const { items, incomplete } = setOfOperations(deps.companyData.forCompany(member.companyId).aiRuns.operations(run.id))
    if (items.length === 0) return refuse('not-found', PREPARED_NOTHING.error, { code: PREPARED_NOTHING.code })
    if (items.length > PRESS_MAX_ITEMS) return refuse('conflict', NOT_READY.incomplete.error, { code: NOT_READY.incomplete.code })
    const readiness: PreparedSetView['readiness'] = STILL_WORKING.has(run.state) ? 'preparing'
      : run.state !== 'done' ? 'stopped'
      : incomplete ? 'incomplete' : 'ready'
    const reads: Read[] = []
    for (const item of items) {
      if (item.kind === 'approval') {
        const a = await approvals.get(member, item.id)
        if (!a.ok) return refuse('forbidden', PREPARED_UNREADABLE.error, { code: PREPARED_UNREADABLE.code })
        const v = a.value.approval
        reads.push({ item, approval: v, view: { kind: 'approval', id: v.id, hash: v.hash, state: v.state, mine: mineOf(member, v) } })
      } else {
        const d = mail.get(member, item.id)
        if (!d.ok) return refuse('forbidden', PREPARED_UNREADABLE.error, { code: PREPARED_UNREADABLE.code })
        const v = d.value.draft
        reads.push({ item, draft: v, view: { kind: 'mail', id: v.id, hash: v.hash, state: v.state, mine: true } })
      }
    }
    return ok({ readiness, reads })
  }

  /**
   * Whether a request is the presser's to settle: pending and theirs to approve, or decided (approved / failed) by them.
   * Every other end — stale, sent back, withdrawn — counts as theirs too, so it holds the mail (the safe side): only a
   * request pending for someone else, or decided by someone else, is left out of the mail's gate.
   */
  function mineOf(member: Member, v: ApprovalView): boolean {
    if (v.state === 'pending') return v.viewerMayApprove
    if (v.state === 'approved' || v.state === 'failed') return v.outcome?.by === member.userId
    return true
  }

  /** What a request of the presser's own recorded, read back (a second press, or after a refusal). */
  function sendOfDecided(state: string): SendState {
    if (state === 'approved') return storedWriteOutcome('plugin-write', 'applied').state
    // Used, and the write did not end well: it may have landed (never 送れていない from here).
    if (state === 'failed') return 'unknown'
    // pending right after our own approve refused it (it ran under that request's lock), stale, sent back, withdrawn.
    return 'not-sent'
  }

  async function pressRequest(member: Member, r: Read, hash: string): Promise<{ pressed: PressedRequest; result: PressItemResult }> {
    const v = r.approval!
    const mine = mineOf(member, v)
    const res = (send: SendState | null, code: string | null = null): PressItemResult => ({ kind: 'approval', id: v.id, send, code })
    if (!mine) return { pressed: { mine: false }, result: res(null) }
    if (v.state !== 'pending') {
      const send = sendOfDecided(v.state)
      return { pressed: { mine: true, send }, result: res(send) }
    }
    const answer = await approvals.approve(member, v.id, { hash, reason: PRESSED_REASON })
    if (answer.ok) {
      const op = answer.value.operation ?? null
      const send = answer.value.approval.state === 'approved'
        ? storedWriteOutcome('plugin-write', op?.state ?? 'applied').state
        : storedWriteOutcome('plugin-write', op?.state ?? null).state
      return { pressed: { mine: true, send }, result: res(send) }
    }
    const code = typeof answer.body.code === 'string' ? answer.body.code : null
    const op = isObj(answer.body.operation) ? answer.body.operation : null
    if (op) {
      const send = storedWriteOutcome('plugin-write', op.state).state
      return { pressed: { mine: true, send }, result: res(send, code) }
    }
    // Any other refusal (NOT_PENDING after another press, CONTENT_CHANGED…) is judged by the request as it is now.
    const now = await approvals.get(member, v.id)
    const send = now.ok ? sendOfDecided(now.value.approval.state) : 'unknown'
    return { pressed: { mine: true, send }, result: res(send, code) }
  }

  async function pressMail(member: Member, r: Read, given: Record<string, unknown>, gate: ReturnType<typeof mailMayGo>): Promise<{ pressed: PressedMail; result: PressItemResult }> {
    const v = r.draft!
    const res = (send: SendState | null, code: string | null = null): PressItemResult => ({ kind: 'mail', id: v.id, send, code })
    if (v.state === 'discarded') return { pressed: { discarded: true }, result: res(null) }
    if (v.state === 'sent' || v.state === 'unknown') return { pressed: { send: v.state }, result: res(v.state) }
    if (gate !== 'go') return { pressed: { held: true }, result: res(null) }
    const body: Record<string, unknown> = { hash: given.hash }
    if (given.attachmentsShown !== undefined) body.attachmentsShown = given.attachmentsShown
    if (given.awaitReply !== undefined) body.awaitReply = given.awaitReply
    const sent = await mail.send(member, v.id, body)
    if (sent.ok) {
      const send: SendState = sent.value.outcome === 'sent' ? 'sent' : 'unknown'
      return { pressed: { send }, result: res(send) }
    }
    const code = typeof sent.body.code === 'string' ? sent.body.code : null
    // Refused: what the draft says now (a send live elsewhere, or one that went meanwhile, is never 送れていない).
    const now = mail.get(member, v.id)
    const state = now.ok ? now.value.draft.state : null
    const send: SendState = state === 'sent' ? 'sent' : state === 'draft' && code !== 'SEND_IN_PROGRESS' ? 'not-sent' : state === 'discarded' ? 'not-sent' : 'unknown'
    return { pressed: { send }, result: res(send, code) }
  }

  return {
    /** GET /ai-runs/:runId/prepared: the set as the run's person may press it now. */
    async view(member: Member, runId: string): Promise<Outcome<{ prepared: PreparedSetView }>> {
      const set = await readSet(member, runId)
      if (!set.ok) return set
      return ok({ prepared: { runId, readiness: set.value.readiness, items: set.value.reads.map(r => r.view) } })
    },

    /**
     * POST /ai-runs/:runId/prepared/press `{ items: [{ id, hash, attachmentsShown?, awaitReply? }] }`: the requests of
     * the presser's own, then the mail when they were all taken. Answers the one result and each item's.
     */
    async press(member: Member, runId: string, body: unknown): Promise<Outcome<{ press: PressAnswer }>> {
      const b = isObj(body) ? body : {}
      const given = Array.isArray(b.items) ? b.items : null
      if (!given || given.length === 0 || given.length > PRESS_MAX_ITEMS || !given.every(i => isObj(i) && typeof i.id === 'string' && typeof i.hash === 'string')) {
        return refuse('bad-request', '押すものを選んでください', { code: 'BAD_INPUT' })
      }
      const byId = new Map<string, Record<string, unknown>>()
      for (const i of given as Array<Record<string, unknown>>) {
        if (byId.has(i.id as string)) return refuse('bad-request', '同じものが2回選ばれています', { code: 'BAD_INPUT' })
        byId.set(i.id as string, i)
      }
      return serialised(`${member.companyId}|${runId}`, async () => {
        const set = await readSet(member, runId)
        if (!set.ok) return set
        if (set.value.readiness !== 'ready') {
          const words = NOT_READY[set.value.readiness]
          return refuse('conflict', words.error, { code: words.code })
        }
        const reads = set.value.reads
        // Exactly the set's items, each undecided one with its newest hash: else nothing starts.
        const changed = reads.length !== byId.size || reads.some(r => {
          const g = byId.get(r.item.id)
          if (!g) return true
          const open = r.item.kind === 'approval' ? r.view.state === 'pending' : r.view.state === 'draft'
          return open && g.hash !== r.view.hash
        })
        if (changed) {
          return ok({ press: { outcome: 'changed', items: reads.map(r => ({ kind: r.item.kind, id: r.item.id, send: null, code: null })) } })
        }
        const requests: PressedRequest[] = []
        const results: PressItemResult[] = []
        for (const r of reads.filter(x => x.item.kind === 'approval')) {
          const done = await pressRequest(member, r, byId.get(r.item.id)!.hash as string)
          requests.push(done.pressed)
          results.push(done.result)
        }
        const gate = mailMayGo(requests)
        const mails: PressedMail[] = []
        for (const r of reads.filter(x => x.item.kind === 'mail')) {
          const done = await pressMail(member, r, byId.get(r.item.id)!, gate)
          mails.push(done.pressed)
          results.push(done.result)
        }
        return ok({ press: { outcome: pressOutcome(requests, mails), items: results } })
      })
    },
  }
}

export type PreparedPressService = ReturnType<typeof createPreparedPress>
