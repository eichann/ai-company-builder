import { appCardKind } from './app-card'
import type { OkWaiverAskView, OkWaiverList } from '../../shared/types/ok-waivers'
import type { OkRange } from '../../shared/core/ok-waivers'
import type { ApprovalView, SameAsResult } from '../../shared/types/approvals'

/**
 * The chat's approval card (承認のお願い, milestone 4 G6, `.claude/rules/approvals.md`).
 * The card is drawn by the app itself — never by a plugin or by the AI's
 * text: the message stores only a reference (`data-approval`, kept with the
 * message as `approvals`), and the card fetches the request by id with the
 * member's session (IPC `approvals:get`) every time it is shown, so its state,
 * the fixed content's hash and whether the viewer may approve come from the
 * server. 「承認」 sends back the hash the card shows.
 */
export const APPROVAL_PART_TYPE = 'data-approval'

export interface ApprovalCardRef {
  /** The card's own id (one per tool call). */
  id: string
  companyId: string
  conversationId: string | null
  approvalId: string
  /** Why the card is in this conversation: the request was made here, or the member asked to see it. */
  origin: 'requested' | 'shown'
  at: string
}

const APPROVAL_ID_RE = /^approval-[0-9a-z]{6,32}$/
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

/** A stored / streamed reference, validated (undefined when malformed). */
export function readApprovalCardRef(data: unknown): ApprovalCardRef | undefined {
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  if (!str(d.id, 200) || !str(d.companyId, 200) || !str(d.approvalId, 80) || !APPROVAL_ID_RE.test(d.approvalId) || !str(d.at, 40)) return undefined
  return {
    id: d.id, companyId: d.companyId, conversationId: typeof d.conversationId === 'string' && d.conversationId.length <= 200 ? d.conversationId : null,
    approvalId: d.approvalId, origin: d.origin === 'shown' ? 'shown' : 'requested', at: d.at,
  }
}

export const APPROVALS_OFFLINE_TEXT = 'サーバーに接続できないため、いまは承認のお願いを開けません（オフラインの可能性があります）。'

/** The answer of the card's IPC calls (`approvals:*`), made with the member's session in main. */
export type ApprovalResult =
  | { success: true; approval: ApprovalView; names: Record<string, string>; meeting?: SameAsResult['meeting']; okWaiver?: OkWaiverAskView }
  | { success: false; offline: boolean; code: string | null; error: string; approval?: ApprovalView; names?: Record<string, string> }

/** A member by name (from the app's member list), else a neutral word — never an id on screen. */
export const nameOf = (names: Record<string, string>, userId: string | null | undefined) =>
  (userId && names[userId]) || 'メンバー'

/** 「+25%」「-12.5%」 */
export function percentText(p: number | null): string | null {
  if (p === null) return null
  return `${p > 0 ? '+' : ''}${p}%`
}

/** The card's status line for each state (names from the app's member list). */
export function stateLine(v: ApprovalView, names: Record<string, string>): string {
  const first = v.changes[0]
  if (v.skill) return skillStateLine(v, names)
  switch (v.state) {
    case 'pending': return `${nameOf(names, v.approver)}さんの承認待ち`
    case 'approved': return first
      ? `承認されました。${v.systemLabel} の${first.label}も ${first.afterShown} になりました`
      : `承認されました。${v.systemLabel} に反映しました`
    case 'sent_back': return `差し戻されました：${v.outcome?.note ?? ''}`
    case 'stale': return `${v.systemLabel} 側で変わっています。もう一度お願いし直してください`
    case 'withdrawn': return '取り下げられました'
    case 'failed': return `${v.systemLabel} に書けたか確かめられませんでした。${v.systemLabel} の画面で確かめてください（自動で送り直すことはしません）`
  }
}

/** 「管理する人に頼む」's state line (approvals.md "Skills asked to be shared"): no outside system is named. */
function skillStateLine(v: ApprovalView, names: Record<string, string>): string {
  switch (v.state) {
    case 'pending': return `${nameOf(names, v.approver)}さんが確かめるのを待っています`
    case 'approved':
      if (v.skill?.placed) return '承認して置きました。次の同期でみんなに届きます'
      if (v.skill?.superseded) return '承認されましたが、あとから頼まれた別の中身が承認されたため、これは置きません'
      return '承認されました。まだ置いていません（確かめた人の PC から置くと、次の同期でみんなに届きます）'
    case 'sent_back': return `断られました：${v.outcome?.note ?? ''}`
    case 'stale': return 'Skill が直されて頼み直されたため、このお願いは古くなりました'
    case 'withdrawn': return '取り下げられました'
    case 'failed': return 'うまく置けませんでした'
  }
}

/** Who decided: 「Aさん」, or as a delegate 「Aさん（代わりに承認・本来は Bさん）」. */
export function outcomeByText(outcome: Pick<NonNullable<ApprovalView['outcome']>, 'by' | 'onBehalfOf'>, names: Record<string, string>): string {
  const by = `${nameOf(names, outcome.by)}さん`
  return outcome.onBehalfOf ? `${by}（代わりに承認・本来は ${nameOf(names, outcome.onBehalfOf)}さん）` : by
}

/** The ids a view names (for the names lookup). */
export function namedMembers(v: ApprovalView): string[] {
  return [...new Set([v.requestedBy, v.approver, v.outcome?.by, v.outcome?.onBehalfOf, ...(v.similar?.items.map(x => x.assignee) ?? [])]
    .filter((x): x is string => typeof x === 'string' && x.length > 0))]
}

/** What the AI is told when its request became an approval request (it must not claim the change happened). */
export function approvalSummaryForAi(v: ApprovalView, existing: boolean, note: string | null = null): Record<string, unknown> {
  return {
    outcome: 'approval-requested',
    // Someone else's request on the same source answered (approvals.md "One pending create per source"): say so.
    ...(note ? { note } : {}),
    instruction: (note ? 'Someone else already asked for the same thing from the same source; their request is the one waiting, and nothing new was made. Tell the member who asked (the note). ' : existing ? 'The same request was already waiting; nothing new was made. ' : '') +

      'NOT written yet: a person must approve it first. Tell the member it is waiting for approval (the card in the chat shows to whom). ' +
      'You cannot approve, send back or withdraw it. Do not say it was updated.',
    approvalId: v.id, recordTitle: v.recordTitle, state: v.state,
    changes: v.changes.map(c => ({ label: c.label, beforeShown: c.beforeShown, afterShown: c.afterShown, changePercent: c.changePercent })),
  }
}

/** An approval request made or shown. The app's card kind (app-card.ts). */
/**
 * Mirrorable (とまり's 「頼んだこと」, stage 2c): the card reads the request with the member's session (once per window; a
 * window's cards of one request share what they know, and a press's refusal reads it again), and approve / send back /
 * withdraw are serialised on the server and compare-and-set on the request's version with the
 * hash of the content shown (approvals.md "Used once"; server/tests/integration/approvals.test.ts 「used once: two
 * approvals at the same moment…」, 「…changed since the request: stale…」); an answer that did not come says so
 * (`useUnknownResult`). The inbox already draws the same card outside its consultation.
 */
export const APPROVAL_CARD = appCardKind({ partType: APPROVAL_PART_TYPE, idPrefix: 'approval', field: 'approvals', read: readApprovalCardRef, mirrorable: true })

// 「OK を省く」 (design 「承認から自動へ」 12/23): the card after an OK and the list 「OK を省いている決まり」, with the session.
/** The list, with the names of the members it mentions (never an id on screen). */
export type OkWaiverListResult =
  | { success: true; list: OkWaiverList; names: Record<string, string> }
  | { success: false; offline: boolean; error: string }
/** A press on the card or the list. */
export type OkWaiverActResult = { success: true } | { success: false; offline: boolean; code: string | null; error: string }
/** ［次から OK を省く］ (`card`) or a range narrowed in the list (`list`). */
export interface OkWaiverGrantInput { type: string; rule: string; range: OkRange; perDay: number; how: 'card' | 'list' }
