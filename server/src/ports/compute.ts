/**
 * The compute sandbox (業務の関数): runs one script with no host functions under the given limits and answers its
 * last value as text (shared/core/plugin-compute-run.ts `ComputeEngine`). Adapter: adapters/compute-sandbox.ts
 * (QuickJS in WebAssembly); swappable (a Cloudflare Worker per call) without touching the operations door.
 */
import type { ComputeEngine } from '../../shared/core/plugin-compute-run'

export interface ComputeSandbox {
  run: ComputeEngine
}

/**
 * A confirmed answer, kept with what it was confirmed for (the action's record, the record made, the approval
 * request): which plugin version's function, on whose call. Append-only. The answer is kept as data only — never logged.
 */
export interface ComputeConfirmation {
  companyId: string
  pluginId: string
  pluginVersion: string
  name: string
  /** The values it was computed on, and the answer, as canonical JSON. */
  input: string
  answer: string
  userId: string
  /** What it was confirmed for — an action on a record, a record made, an approval request — and that record or request. */
  op: 'act' | 'create' | 'approval'
  target: string
  /** The record's version this write made (null: an approval request). */
  targetVersion: number | null
  at: string
}
export interface ComputeConfirmations {
  keep(row: ComputeConfirmation): void
}
