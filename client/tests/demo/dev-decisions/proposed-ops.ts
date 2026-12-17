/**
 * DEMO ONLY — PROPOSED BRIDGE OPS (「開発の決定」プラグインの見本, 2026-12-17).
 *
 * The bridge today (`bridge: 1`, plugin-frame.md) has records.query / records.get / records.act /
 * approvals.request plus ui.open. The dev-decisions screen needs a little more; each op below is a
 * PROPOSAL, answered only on this demo's path (`demo-bridge.ts` intercepts it before the real host;
 * the real app still refuses it as UNKNOWN_OP). The owner-facing list (Japanese) is the inbox note
 * 「ACB_開発の決定プラグイン_デモ_12-17.md」; keep the two in step.
 */

export interface ProposedOp {
  op: string
  /** read = reads only; core = the core does it in the person's name after checks; screen = opens a core screen. */
  kind: 'read' | 'core' | 'screen'
  /** Answered by the core screen itself, never sent to the server (like ui.open). */
  local?: true
  why: string
}

export const PROPOSED_OPS: readonly ProposedOp[] = [
  { op: 'files.list', kind: 'read', why: 'the topic files of the one folder the plugin declares (names and versions)' },
  { op: 'files.read', kind: 'read', why: 'read a topic file (今の決まり / なぜ / これから / 捨てた案) and the latest check, inside the declared folder only' },
  { op: 'files.applyApproved', kind: 'core', why: 'apply an approved 変更届\'s diff to its topic file, only if the file is still the version the diff was made on; the core commits it in the approver\'s name' },
  { op: 'changes.next', kind: 'read', why: 'the screen updates when the AI writes a 変更届, an approval is decided or the check ends' },
  { op: 'consult.open', kind: 'screen', local: true, why: 'open 「AIへの相談」 about a finding with a request already typed; the person reads and sends it' },
]

export const PROPOSED_OP_NAMES: ReadonlySet<string> = new Set(PROPOSED_OPS.map(p => p.op))
export const isLocalProposedOp = (op: string) => PROPOSED_OPS.some(p => p.op === op && p.local)
