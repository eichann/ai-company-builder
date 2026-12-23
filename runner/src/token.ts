/**
 * ACB's signed runner tokens (shared/core/cloud-runs.ts has their rules). The runner holds ACB's PUBLIC key only:
 * nobody who can read the runner's settings can make a token, and no shared password exists to leak.
 * `signRunnerToken` is ACB's side, here so the fake ACB of the tests and the server use one format.
 */
import { checkRunnerClaims, RUNNER_ONE_TIME_PURPOSES, RUNNER_TOKEN_PREFIX, type RunnerTokenClaims, type RunnerTokenPurpose } from '../../shared/core/cloud-runs'
import { fromBase64, fromUtf8, toBase64Url, utf8 } from './bytes'

const ED25519 = { name: 'Ed25519' } as const

export async function importAcbPublicKey(rawBase64: string): Promise<CryptoKey | null> {
  const raw = fromBase64(rawBase64.trim())
  if (!raw || raw.length !== 32) return null
  try {
    return await crypto.subtle.importKey('raw', raw, ED25519, false, ['verify'])
  } catch {
    return null
  }
}

/** ACB's side: `acbrt1.<claims>.<signature>`. */
export async function signRunnerToken(claims: RunnerTokenClaims, privateKey: CryptoKey): Promise<string> {
  const head = `${RUNNER_TOKEN_PREFIX}.${toBase64Url(utf8(JSON.stringify(claims)))}`
  const sig = new Uint8Array(await crypto.subtle.sign(ED25519, privateKey, utf8(head)))
  return `${head}.${toBase64Url(sig)}`
}

/** Remembers one-time tokens until they expire: `consume` is true the first time only. */
export interface OneTimeStore {
  consume(jti: string, expS: number): Promise<boolean>
}

export type TokenCheck = { ok: true; claims: RunnerTokenClaims } | { ok: false; code: string }

/**
 * A token, checked in this order: its shape, ACB's signature, the claims' rules, then — for a one-time purpose — that
 * it was not used before (consumed only when everything else holds, so a bad token cannot burn a good one's id).
 */
export async function verifyRunnerToken(
  token: unknown,
  expected: { purpose: RunnerTokenPurpose; acbOrigin: string; runner?: string; nowS: number },
  key: CryptoKey,
  once: OneTimeStore,
): Promise<TokenCheck> {
  if (typeof token !== 'string' || token.length > 4096) return { ok: false, code: 'TOKEN_SHAPE' }
  const parts = token.split('.')
  if (parts.length !== 3 || parts[0] !== RUNNER_TOKEN_PREFIX) return { ok: false, code: 'TOKEN_SHAPE' }
  const body = fromBase64(parts[1])
  const sig = fromBase64(parts[2])
  if (!body || !sig) return { ok: false, code: 'TOKEN_SHAPE' }
  let valid = false
  try {
    valid = await crypto.subtle.verify(ED25519, key, sig, utf8(`${parts[0]}.${parts[1]}`))
  } catch {
    valid = false
  }
  if (!valid) return { ok: false, code: 'TOKEN_SIGNATURE' }
  let raw: unknown
  try {
    raw = JSON.parse(fromUtf8(body))
  } catch {
    return { ok: false, code: 'TOKEN_SHAPE' }
  }
  const checked = checkRunnerClaims(raw, expected)
  if (!checked.ok) return checked
  if (RUNNER_ONE_TIME_PURPOSES.includes(checked.claims.purpose) && !(await once.consume(checked.claims.jti, checked.claims.exp))) {
    return { ok: false, code: 'TOKEN_USED' }
  }
  return checked
}
