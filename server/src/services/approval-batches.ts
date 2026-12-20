/**
 * 「見込みの金額はまとめて承認」 (owner decisions 2026-12-17 and 2026-12-20): the small changes of a money field waiting
 * for one approver, shown as one card per window (a company day, a week from Monday), approved all or some at once with
 * one reason, or sent back.
 *
 * A batch is not a new kind of approval. Each item stays an ordinary approval request (承認のお願い) with its own fixed
 * content, and every decision goes through `approvals.approve` / `approvals.sendBack` — the same reads, the same checks
 * of who may approve, the same hash the person was shown (an item's own), the same re-checks right before it leaves
 * and the same one use: an answer that was lost leaves the request `failed` and nothing sends it again. Nothing leaves
 * ACB before that approval: a money field's change is always a request (writeAsksFirst, shared/core/plugin-declaration.ts).
 *
 * What this adds is which requests are in a card (shared/core/money-batch.ts `batchOf`, with the company's setting as the
 * plugin is installed now: `settingOf`), asked again for every item right before it is approved — a change at or over
 * the threshold, or one whose setting was removed meanwhile, is never approved here (`not-in-batch`: approve it on its
 * own card) — and the outcome of each item, read from what the approval recorded (送れた / 送れていない / 分からない).
 */
import { batchKey, batchOf, batchTitle, batchWindowStart, parseBatchKey, type MoneyBatchSetting } from '../../shared/core/money-batch'
import { companyDayOf } from '../../shared/core/company-day'
import { sendOutcomeOf, type SendOutcome } from '../../shared/core/send-outcome'
import type { ApprovalBatchCard, ApprovalBatchItem, ApprovalBatchResult, ApprovalView } from '../../shared/types/approvals'
import type { PluginOperationRecordView } from '../../shared/types/plugins'
import type { PluginApprovalPayload } from '../../shared/core/approvals'
import type { Member } from './access'
import { STALE_CODES } from './approvals'
import { ok, refuse, type Outcome } from './outcome'

/** At most this many items are decided in one press (the card shows at most the list's 50). */
export const BATCH_MAX = 50
export const BATCH_NOT_FOUND = { error: 'まとめて承認するものはありません', code: 'BATCH_NOT_FOUND' } as const

/** What the batches need of the approvals service (services/approvals.ts). */
export interface BatchApprovals {
  list(member: Member, query: { scope?: string; state?: string; all?: boolean }): Promise<Outcome<{ approvals: Array<{ id: string }> }>>
  get(member: Member, id: string): Promise<Outcome<{ approval: ApprovalView }>>
  /** `route.batch`: asked with the fixed content right before it leaves (inside the approval's own serialised step). */
  approve(member: Member, id: string, body: unknown, route: { batch: (payload: PluginApprovalPayload) => boolean }): Promise<Outcome<{ approval: ApprovalView; operation?: PluginOperationRecordView }>>
  sendBack(member: Member, id: string, body: unknown): Promise<Outcome<{ approval: ApprovalView }>>
}

export interface ApprovalBatchDeps {
  approvals: BatchApprovals
  /** The company's batch setting of a money field as the plugin is installed now (services/plugins/plugin-money-batches.ts). */
  settingOf: (companyId: string, pluginId: string, field: string) => MoneyBatchSetting | null
  timeZoneOf: (companyId: string) => string
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** 送れた / 送れていない / 分からない of the operation an approval ran (a state not known here is 分からない). */
function outcomeOfOperation(state: string | null): SendOutcome {
  switch (state) {
    case 'applied':
    case 'external-ok': return sendOutcomeOf({ ok: true })
    // Refused by the outside system, or stopped before it left: the operation record says nothing went out.
    case 'failed': return sendOutcomeOf({ ok: false, kind: 'refused' })
    default: return sendOutcomeOf({ ok: false, kind: 'unknown' })
  }
}
const NOTHING_LEFT = sendOutcomeOf({ ok: false, kind: 'not-sent' })

export function createApprovalBatches(deps: ApprovalBatchDeps) {
  const { approvals } = deps

  /** The card an approval belongs in for this viewer now, or null (approved one by one). */
  function keyOf(member: Member, v: ApprovalView): string | null {
    if (v.state !== 'pending' || !v.viewerMayApprove || v.create !== null || v.recordId === null || v.skill) return null
    const window = batchOf(v.changes, field => deps.settingOf(member.companyId, v.pluginId, field))
    if (window === null) return null
    const day = companyDayOf(v.createdAt, deps.timeZoneOf(member.companyId))
    return day === null ? null : batchKey(window, batchWindowStart(day, window))
  }

  const itemOf = (v: ApprovalView): ApprovalBatchItem => ({
    approvalId: v.id, hash: v.hash, recordId: v.recordId, recordTitle: v.recordTitle, changes: v.changes,
    requestedBy: v.requestedBy, requestedByAi: v.requestedByAi, proposedReason: v.proposedReason, createdAt: v.createdAt,
  })

  /** The request as the viewer may see it now, when it is in card `key`; else null. */
  async function inCard(member: Member, key: string, id: unknown): Promise<ApprovalView | null> {
    if (typeof id !== 'string') return null
    const got = await approvals.get(member, id)
    return got.ok && keyOf(member, got.value.approval) === key ? got.value.approval : null
  }

  const result = (approvalId: string, r: ApprovalBatchResult['result'], send: SendOutcome, error: string | null = null): ApprovalBatchResult =>
    ({ approvalId, result: r, send: send.state, error })

  /**
   * What is known now of a request this press did not settle (or whose answer could not be built): read again.
   * Pending → nothing left. Approved → it went out. Failed → it may have (never 「送れていない」 from here). Stale, sent
   * back, withdrawn → nothing left. Unreadable now → 分からない.
   */
  async function outcomeNow(member: Member, id: string, pendingMeansNothingLeft = false): Promise<{ state: string | null; send: SendOutcome }> {
    const got = await approvals.get(member, id)
    if (!got.ok) return { state: null, send: outcomeOfOperation(null) }
    const state = got.value.approval.state
    if (state === 'approved') return { state, send: outcomeOfOperation('applied') }
    // Pending: another approval of it may be sending right now — 「送れていない」 only right after our own approve
    // refused it (it ran under that request's lock, so nothing else was sending it then).
    if (state === 'failed' || (state === 'pending' && !pendingMeansNothingLeft)) return { state, send: outcomeOfOperation(null) }
    return { state, send: NOTHING_LEFT }
  }

  /** Approve one item already checked to be in the card: through the one approve, its outcome as it recorded it. */
  async function approveOne(member: Member, key: string, id: string, hash: string, reason: string): Promise<ApprovalBatchResult> {
    const window = parseBatchKey(key)!.window
    // Asked again right before it leaves (the approval's approverNow): a threshold lowered or removed meanwhile stops it.
    const stillSmall = (p: PluginApprovalPayload) => batchOf(p.changes, field => deps.settingOf(member.companyId, p.plugin.id, field)) === window
    const r = await approvals.approve(member, id, { hash, reason }, { batch: stillSmall })
    if (r.ok) {
      const op = r.value.operation ?? null
      if (r.value.approval.state === 'approved') return result(id, 'approved', outcomeOfOperation(op?.state ?? 'applied'))
      // Used, and the send did not end well: what the operation recorded (unknown when it is not shown to the approver).
      return result(id, 'failed', outcomeOfOperation(op?.state ?? null))
    }
    const code = typeof r.body.code === 'string' ? r.body.code : ''
    const error = typeof r.body.error === 'string' ? r.body.error : null
    const op = isObj(r.body.operation) ? r.body.operation as { state?: unknown } : null
    if (op) return result(id, 'failed', outcomeOfOperation(typeof op.state === 'string' ? op.state : null), error)
    // Any other refusal is judged by the request as it is now, never by the refusal's words alone.
    const now = await outcomeNow(member, id, true)
    if (now.state === 'pending') return result(id, 'refused', now.send, error)
    if (now.state === 'stale' || (now.state !== null && STALE_CODES.has(code))) return result(id, 'stale', now.send, error)
    if (now.state === 'approved') return result(id, 'approved', now.send, error)
    return result(id, now.state === 'failed' || now.state === null ? 'failed' : 'refused', now.send, error)
  }

  return {
    /** GET /approval-batches: the viewer's cards, newest window first; items oldest first. */
    async cards(member: Member): Promise<Outcome<{ cards: ApprovalBatchCard[] }>> {
      const listed = await approvals.list(member, { scope: 'to-me', state: 'pending', all: true })
      if (!listed.ok) return listed
      const byKey = new Map<string, ApprovalBatchItem[]>()
      for (const { id } of listed.value.approvals) {
        const got = await approvals.get(member, id)
        if (!got.ok) continue
        const key = keyOf(member, got.value.approval)
        if (key === null) continue
        byKey.set(key, [...(byKey.get(key) ?? []), itemOf(got.value.approval)])
      }
      const cards: ApprovalBatchCard[] = [...byKey].map(([key, items]) => {
        const k = parseBatchKey(key)!
        items.sort((x, y) => (x.createdAt < y.createdAt ? -1 : x.createdAt > y.createdAt ? 1 : 0))
        return { key, title: batchTitle(k.window, k.start), items: items.slice(0, BATCH_MAX), total: items.length }
      })
      cards.sort((x, y) => (x.key.slice(x.key.indexOf(':')) < y.key.slice(y.key.indexOf(':')) ? 1 : -1))
      return ok({ cards })
    },

    /**
     * POST /approval-batches/:key/approve `{ items: [{ id, hash }], reason }`: approve all or some, one after another.
     * Each item is asked again first — still pending, still the viewer's to approve, still small, still this card's — and
     * then approved with ITS hash; one that is not is left as it is (`not-in-batch`). One reason for all (required, as
     * for one approval). Answers each item's result; nothing is sent twice (a lost answer leaves its request `failed`).
     */
    async approve(member: Member, key: string, body: unknown): Promise<Outcome<{ results: ApprovalBatchResult[] }>> {
      if (!parseBatchKey(key)) return refuse('not-found', BATCH_NOT_FOUND.error, { code: BATCH_NOT_FOUND.code })
      const b = isObj(body) ? body : {}
      const items = Array.isArray(b.items) ? b.items : null
      if (!items || items.length === 0 || items.length > BATCH_MAX || !items.every(i => isObj(i) && typeof i.id === 'string' && typeof i.hash === 'string')) {
        return refuse('bad-request', `承認するものを1〜${BATCH_MAX}件選んでください`, { code: 'BAD_INPUT' })
      }
      const ids = (items as Array<{ id: string; hash: string }>).map(i => i.id)
      if (new Set(ids).size !== ids.length) return refuse('bad-request', '同じものが2回選ばれています', { code: 'BAD_INPUT' })
      const results: ApprovalBatchResult[] = []
      for (const { id, hash } of items as Array<{ id: string; hash: string }>) {
        const v = await inCard(member, key, id)
        if (!v) { results.push(result(id, 'not-in-batch', (await outcomeNow(member, id)).send)); continue }
        results.push(await approveOne(member, key, id, hash, typeof b.reason === 'string' ? b.reason : ''))
      }
      return ok({ results })
    },

    /** POST /approval-batches/:key/send-back `{ ids, reason }`: send back some (each still in the card), with one reason. */
    async sendBack(member: Member, key: string, body: unknown): Promise<Outcome<{ results: ApprovalBatchResult[] }>> {
      if (!parseBatchKey(key)) return refuse('not-found', BATCH_NOT_FOUND.error, { code: BATCH_NOT_FOUND.code })
      const b = isObj(body) ? body : {}
      const ids = Array.isArray(b.ids) ? b.ids : null
      if (!ids || ids.length === 0 || ids.length > BATCH_MAX || !ids.every(i => typeof i === 'string') || new Set(ids).size !== ids.length) {
        return refuse('bad-request', `差し戻すものを1〜${BATCH_MAX}件選んでください`, { code: 'BAD_INPUT' })
      }
      const results: ApprovalBatchResult[] = []
      for (const id of ids as string[]) {
        if (!(await inCard(member, key, id))) { results.push(result(id, 'not-in-batch', (await outcomeNow(member, id)).send)); continue }
        const r = await approvals.sendBack(member, id, { reason: b.reason })
        // Refused: someone may have approved it meanwhile — its outcome as it is now.
        results.push(r.ok ? result(id, 'sent-back', NOTHING_LEFT) : result(id, 'refused', (await outcomeNow(member, id)).send, typeof r.body.error === 'string' ? r.body.error : null))
      }
      return ok({ results })
    },
  }
}

export type ApprovalBatchService = ReturnType<typeof createApprovalBatches>
