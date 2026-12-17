/**
 * DEMO ONLY — PROPOSED BRIDGE OPS (「ACB開発の地図」プラグインの見本, 2026-12-17).
 *
 * The bridge today (`bridge: 1`, plugin-frame.md) has records.query / records.get / records.act /
 * approvals.request plus ui.open. This screen needs a little more; each op below is a PROPOSAL,
 * answered only on this demo's path (`../roadmap/demo-bridge.ts` intercepts it before the real host;
 * the real app still refuses it as UNKNOWN_OP). The owner-facing list (Japanese) is the inbox note
 * 「ACB_開発の地図_デモ_12-17.md」; keep the two in step.
 */
import type { ProposedOp } from '../roadmap/proposed-ops'

export const DEVMAP_PROPOSED_OPS: readonly ProposedOp[] = [
  { op: 'records.create', kind: 'core', why: 'add an アイデア from the screen; the type says who may create it (anyone who uses ACB)' },
  { op: 'records.search', kind: 'read', why: 'one search across the plugin\'s types (features, decisions, history, plans, ideas, work) with the core\'s word matching' },
  { op: 'viewer.get', kind: 'read', why: 'who is looking, their roles (only the decider answers 決めること) and when they last looked (最近変わったこと)' },
  { op: 'changes.next', kind: 'read', why: 'the screen updates when a decision lands, a PR merges or the AI drafts an entry' },
  { op: 'code.open', kind: 'read', why: 'open a rule document or a test of the product repository, read-only, beside the screen (today ui.open reaches the company folder only)' },
]

export const DEVMAP_PROPOSED_OP_NAMES: ReadonlySet<string> = new Set(DEVMAP_PROPOSED_OPS.map(p => p.op))
