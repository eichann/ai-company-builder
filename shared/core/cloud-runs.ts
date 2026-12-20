/**
 * The cloud runner's tokens (shared/types/cloud-runs.ts): the one copy of what a token signed by ACB must say for a
 * member's runner to act on it. ACB's dispatch makes them, the runner (runner/, on Cloudflare) checks them. The
 * signature is checked by the caller (WebCrypto, Ed25519) before these rules; these rules decide the rest.
 *
 * Pure: imports nothing.
 */

/** What a token lets its bearer ask of one member's runner. */
export type RunnerTokenPurpose =
  /** Run one occurrence now (ACB's dispatch). One-time. */
  | 'start'
  /** The member connects their subscription to their runner (from ACB's screen, 10 minutes). One-time per connection. */
  | 'connect'
  /** Stop the member's runner for good: forget their login, end the sandbox (leaving, moving, stopped). One-time. */
  | 'revoke'
  /** Read the runner's `RunnerConnection` (ACB's screen). */
  | 'status'

export interface RunnerTokenClaims {
  v: 1
  purpose: RunnerTokenPurpose
  /** The member's runner (one per member; ACB keeps which member it is). */
  runner: string
  company: string
  member: string
  /** `start` only: the occurrence the dispatch reserved for this runner (the one-time reservation). */
  occurrence?: string
  /** ACB's API origin the runner calls back (it must equal the origin the runner was set up with). */
  acb: string
  /** Seconds since the epoch. */
  iat: number
  exp: number
  /** The token's own id: a one-time token is refused the second time. */
  jti: string
  /**
   * `connect` only: who the runner belongs to, as ACB names them on screen. The connection page shows it before anyone
   * pastes a login, so a link someone else forwarded cannot take another member's login.
   */
  label?: string
}

/** The token's text: `acbrt1.<claims, base64url JSON>.<Ed25519 signature of "acbrt1.<claims>", base64url>`. */
export const RUNNER_TOKEN_PREFIX = 'acbrt1'

/** How long a token may live, by purpose (seconds from `iat` to `exp`). A start is used at once; a connection waits for a person. */
export const RUNNER_TOKEN_MAX_LIFE_S: Readonly<Record<RunnerTokenPurpose, number>> = {
  start: 5 * 60,
  connect: 15 * 60,
  revoke: 5 * 60,
  status: 5 * 60,
}

/** The tokens that are refused the second time (their `jti` is remembered until `exp`). */
export const RUNNER_ONE_TIME_PURPOSES: readonly RunnerTokenPurpose[] = ['start', 'connect', 'revoke']

/** Clocks may disagree this much. */
export const RUNNER_TOKEN_SKEW_S = 60

/** A runner's id: also its sandbox's name and the device id of its claims (`DEVICE_ID_RE` allows it). */
export const RUNNER_ID_RE = /^[A-Za-z0-9_-]{8,64}$/
/** A connection token's `label`, at most this many characters. */
export const RUNNER_LABEL_MAX = 80
const JTI_RE = /^[A-Za-z0-9_-]{16,64}$/
const PLAIN_ID_RE = /^[A-Za-z0-9_.:-]{1,100}$/

export type RunnerTokenRefusal =
  | 'TOKEN_SHAPE'
  | 'TOKEN_PURPOSE'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_NOT_YET'
  | 'TOKEN_TOO_LONG_LIVED'
  | 'TOKEN_OTHER_ACB'
  | 'TOKEN_OTHER_RUNNER'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The origin a token names, as the runner compares it: https only, except a local ACB the runner was set up with. */
export function acbOriginOf(url: string): string | null {
  const m = /^(https?):\/\/([A-Za-z0-9.-]+)(:\d{1,5})?\/?$/.exec(url)
  if (!m) return null
  const local = m[2] === 'localhost' || m[2] === '127.0.0.1'
  if (m[1] === 'http' && !local) return null
  return `${m[1]}://${m[2].toLowerCase()}${m[3] ?? ''}`
}

/**
 * The claims of a token whose signature already checked, for `expected` purpose, at `nowS`, by the runner set up for
 * `acbOrigin` (and, when it knows it, its own `runner` id). A refusal is a code, never the token's content.
 */
export function checkRunnerClaims(
  raw: unknown,
  expected: { purpose: RunnerTokenPurpose; acbOrigin: string; runner?: string; nowS: number },
): { ok: true; claims: RunnerTokenClaims } | { ok: false; code: RunnerTokenRefusal } {
  if (!isObj(raw) || raw.v !== 1) return { ok: false, code: 'TOKEN_SHAPE' }
  const { purpose, runner, company, member, occurrence, acb, iat, exp, jti, label } = raw
  if (typeof purpose !== 'string' || !(purpose in RUNNER_TOKEN_MAX_LIFE_S)) return { ok: false, code: 'TOKEN_SHAPE' }
  if (typeof runner !== 'string' || !RUNNER_ID_RE.test(runner)) return { ok: false, code: 'TOKEN_SHAPE' }
  if (typeof company !== 'string' || !PLAIN_ID_RE.test(company)) return { ok: false, code: 'TOKEN_SHAPE' }
  if (typeof member !== 'string' || !PLAIN_ID_RE.test(member)) return { ok: false, code: 'TOKEN_SHAPE' }
  if (typeof acb !== 'string' || typeof jti !== 'string' || !JTI_RE.test(jti)) return { ok: false, code: 'TOKEN_SHAPE' }
  if (!Number.isInteger(iat) || !Number.isInteger(exp)) return { ok: false, code: 'TOKEN_SHAPE' }
  if (purpose === 'start' ? typeof occurrence !== 'string' || !PLAIN_ID_RE.test(occurrence) : occurrence !== undefined) {
    return { ok: false, code: 'TOKEN_SHAPE' }
  }
  if (purpose === 'connect' ? typeof label !== 'string' || label.length === 0 || label.length > RUNNER_LABEL_MAX : label !== undefined) {
    return { ok: false, code: 'TOKEN_SHAPE' }
  }
  if (purpose !== expected.purpose) return { ok: false, code: 'TOKEN_PURPOSE' }
  const life = (exp as number) - (iat as number)
  if (life <= 0 || life > RUNNER_TOKEN_MAX_LIFE_S[purpose as RunnerTokenPurpose]) return { ok: false, code: 'TOKEN_TOO_LONG_LIVED' }
  if ((iat as number) > expected.nowS + RUNNER_TOKEN_SKEW_S) return { ok: false, code: 'TOKEN_NOT_YET' }
  if (expected.nowS >= (exp as number) + RUNNER_TOKEN_SKEW_S) return { ok: false, code: 'TOKEN_EXPIRED' }
  const origin = acbOriginOf(acb)
  if (origin === null || origin !== acbOriginOf(expected.acbOrigin)) return { ok: false, code: 'TOKEN_OTHER_ACB' }
  if (expected.runner !== undefined && runner !== expected.runner) return { ok: false, code: 'TOKEN_OTHER_RUNNER' }
  return {
    ok: true,
    claims: {
      v: 1, purpose: purpose as RunnerTokenPurpose, runner, company, member, acb: origin, iat: iat as number, exp: exp as number, jti,
      ...(purpose === 'start' ? { occurrence: occurrence as string } : {}),
      ...(purpose === 'connect' ? { label: label as string } : {}),
    },
  }
}
