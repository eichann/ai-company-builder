/**
 * The cloud runner's contract with ACB (クラウド実行 Level 1, owner decisions 2026-12-19/20): a runner runs ONE
 * member's occurrences on that member's own Claude Code / Codex subscription. One runner per member, one occurrence
 * at a time; ACB never sees the member's login (it records only `RunnerConnection`).
 *
 * PROVISIONAL: the server side (dispatch, the runner's own routes) is written separately. Until it lands, the runner
 * speaks the PC's run contract that the mock runner of PR #1311 proved (`/me/agent-policy`, `/job-run-claims`,
 * `/ai-runs/:runId/renew|finish`, `GET /ai-runs/:runId`) behind one adapter (runner/src/acb-http.ts); what is here
 * is what the Worker and ACB's dispatch must agree on whatever the routes become.
 *
 * Tokens (`RunnerTokenClaims`): ACB signs them (Ed25519) and the runner verifies them with ACB's public key — never a
 * shared password. Their rules live in shared/core/cloud-runs.ts.
 */

import type { RunnerTokenClaims, RunnerTokenPurpose } from '../core/cloud-runs'
export type { RunnerTokenClaims, RunnerTokenPurpose }

/** Which CLI a member's subscription runs (the runner's names; the core never names a vendor). */
export type RunnerCli = 'claude' | 'codex'

/**
 * All ACB may record about a member's runner: whether each subscription is connected and until when (estimated: the
 * long-lived Claude token lasts a year; Codex renews itself), the last run, and whether it is waiting for the
 * subscription's limit. Never the login itself.
 */
export interface RunnerConnection {
  runner: string
  logins: Record<RunnerCli, { connected: boolean; connectedAt: string | null; expiresAt: string | null }>
  /** Set while the subscription's limit is used up: the runner refuses starts until then. */
  quotaWaitUntil: string | null
  lastRunAt: string | null
  /** A revoked runner holds no login and refuses everything but `status`. */
  revoked: boolean
}

/**
 * The runner's answer to `start`. `accepted`: the occurrence is the runner's now (its result comes through the run).
 * Otherwise a code, never a reason in words: BUSY (one at a time), QUOTA_WAIT (until `quotaWaitUntil`), NOT_CONNECTED,
 * DAILY_LIMIT, CAPACITY (the account-wide cap), REVOKED, TOKEN_* (the token).
 */
export interface RunnerStartAnswer {
  accepted: boolean
  code: string | null
  quotaWaitUntil?: string | null
}

/**
 * How a run ended on the runner (its log). `finished` and `nothing-found` handed a result back; `handed-to-person`,
 * `temporary-failure` and `quota-wait` finished the run as a failure; every other end finished nothing (old results
 * are never reported).
 */
export type RunnerEnd =
  | 'finished'
  | 'nothing-found'
  | 'handed-to-person'
  /** A temporary failure finished (the CLI failed or timed out, the sandbox could not start): ACB tries again later. */
  | 'temporary-failure'
  | 'quota-wait'
  | 'stopped'
  | 'refused'
  | 'lease-lost'
  | 'out-of-time'
  /** The sandbox lost the work (it slept or was replaced): nothing finished; the lease runs out and ACB decides. */
  | 'work-lost'
  /** The finish's answer was lost and the lookup could not settle it: a person looks. */
  | 'unknown'
