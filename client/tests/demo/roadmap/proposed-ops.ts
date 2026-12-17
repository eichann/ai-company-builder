/**
 * DEMO ONLY — PROPOSED BRIDGE OPS (「ACBでできること・これから」プラグインの見本, 2026-12-17).
 *
 * The bridge today (`bridge: 1`, plugin-frame.md) has records.query / records.get / records.act /
 * approvals.request plus ui.open. This screen needs a little more; each op below is a PROPOSAL,
 * answered only on this demo's path (`demo-bridge.ts` intercepts it before the real host; the real
 * app still refuses it as UNKNOWN_OP). The owner-facing list (Japanese) is the inbox note
 * 「ACB_できることとこれから_デモ_12-17.md」; keep the two in step.
 */

export interface ProposedOp {
  op: string
  /** read = reads only; core = the core does it in the person's name after checks. */
  kind: 'read' | 'core'
  why: string
}

export const PROPOSED_OPS: readonly ProposedOp[] = [
  { op: 'records.create', kind: 'core', why: 'post a リクエスト (wish) in plain words from the screen; the type says who may create it (anyone who uses ACB), the AI step tidies it after' },
  { op: 'viewer.get', kind: 'read', why: 'who is looking and which of the plugin\'s roles they hold, so the screen shows 「決める」 only to the decider (the server still checks)' },
  { op: 'changes.next', kind: 'read', why: 'the screen updates when a wish is tidied, decided or a plan item moves' },
]

export const PROPOSED_OP_NAMES: ReadonlySet<string> = new Set(PROPOSED_OPS.map(p => p.op))
