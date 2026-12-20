import type { MemberRunner } from './member-runner'
import type { RunnerCaps } from './caps'

/** The Worker's settings (wrangler.jsonc `vars`, and the one secret). */
export interface RunnerEnv {
  MEMBER_RUNNER: DurableObjectNamespace<MemberRunner>
  CAPS: DurableObjectNamespace<RunnerCaps>
  /** ACB's API origin: every token must name it, and the runner calls only it. */
  ACB_ORIGIN: string
  /** ACB's Ed25519 public key (raw, base64). Public: it only checks ACB's signatures. */
  ACB_PUBLIC_KEY: string
  /** SECRET. The deployment's runner key (`X-ACB-Runner-Key`, the same as ACB's `CLOUD_RUNNER_KEY`): never in a sandbox. */
  CLOUD_RUNNER_KEY?: string
  /** SECRET. The root the members' login keys are derived from (≥ 32 bytes, base64). ACB never holds it. */
  RUNNER_CREDENTIAL_ROOT?: string
  /** Members' runners working at once, account-wide. */
  RUNNER_MAX_ACTIVE?: string
  /** Runs per member per day (UTC). */
  RUNNER_DAILY_RUNS?: string
  /** The AI's minutes per member per day (UTC). */
  RUNNER_DAILY_MINUTES?: string
  /** How long a member's runner refuses starts after their subscription's limit was reached. */
  RUNNER_QUOTA_WAIT_MINUTES?: string
}

export const intVar = (v: string | undefined, fallback: number): number => {
  const n = Number.parseInt(v ?? '', 10)
  return Number.isInteger(n) && n > 0 ? n : fallback
}
