/**
 * DEMO ONLY — PROPOSED BRIDGE OPS (法人営業の画面の見本, 2026-12-17).
 *
 * The bridge today (`bridge: 1`, plugin-frame.md) has records.query / records.get / records.act /
 * approvals.request plus ui.open. The corporate-sales screen needs more; each op below is a
 * PROPOSAL, answered only on this demo's path (`demo-bridge.ts` intercepts it before the real host;
 * the real app still refuses it as UNKNOWN_OP). None approves, sends, reaches keys or the network,
 * or another plugin. The owner-facing list (Japanese) is the inbox note
 * 「ACB_法人営業の画面の見本_橋に足す操作_12-17.md」; keep the two in step.
 */

export interface ProposedOp {
  op: string
  /** read = reads only; screen = opens a core screen the person then uses (like ui.open). */
  kind: 'read' | 'screen'
  /** Answered by the core screen itself, never sent to the server (like ui.open). */
  local?: true
  why: string
}

export const PROPOSED_OPS: readonly ProposedOp[] = [
  { op: 'records.linked', kind: 'read', why: 'the deal card lists the meetings, mails, やること and decisions linked to the deal (records.get answers links to the plugin\'s own types only)' },
  { op: 'records.aggregate', kind: 'read', why: 'the pipeline shows count AND amount per stage without reading every deal' },
  { op: 'activity.list', kind: 'read', why: 'what the AI did on this deal and why, with what it wrote (CRM and 係数表) before → after' },
  { op: 'approvals.status', kind: 'read', why: 'the approval state of each gated write on this deal (pending / approved / sent back, and by whom)' },
  { op: 'files.read', kind: 'read', why: 'show the proposal draft the step made (only a deliverable linked to this deal)' },
  { op: 'connector.read', kind: 'read', why: 're-read the deal from the CRM (`refresh_deal`, an operation declared for viewers); read-only operations only' },
  { op: 'changes.next', kind: 'read', why: 'the screen updates when the AI writes or an approval is decided (waits for the next change of the plugin\'s records)' },
  { op: 'consult.open', kind: 'screen', local: true, why: 'open 「AIへの相談」 about the deal with a request already typed; the person reads and sends it' },
]

export const PROPOSED_OP_NAMES: ReadonlySet<string> = new Set(PROPOSED_OPS.map(p => p.op))
export const isLocalProposedOp = (op: string) => PROPOSED_OPS.some(p => p.op === op && p.local)
