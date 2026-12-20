/**
 * クラウド実行 Level 1: who may ask a member's runner anything (ACB's Ed25519-signed tokens, never a shared password)
 * and how the member's login is kept (sealed per runner with a key ACB never holds). Each test names the decision.
 */
import { describe, it, expect } from 'vitest'
import { webcrypto } from 'crypto'
import { signRunnerToken, verifyRunnerToken, importAcbPublicKey, type OneTimeStore } from '../../../runner/src/token'
import { openLogin, sealLogin } from '../../../runner/src/credentials'
import { toBase64, toBase64Url, utf8 } from '../../../runner/src/bytes'
import { checkRunnerClaims, type RunnerTokenClaims } from '../../../shared/core/cloud-runs'

const subtle = webcrypto.subtle as unknown as SubtleCrypto
const NOW = 1_800_000_000
const ACB = 'https://acb.example'

async function keys() {
  const pair = await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as CryptoKeyPair
  const raw = new Uint8Array(await subtle.exportKey('raw', pair.publicKey))
  return { privateKey: pair.privateKey, publicKey: (await importAcbPublicKey(toBase64(raw)))! }
}
const memory = (): OneTimeStore & { seen: Set<string> } => {
  const seen = new Set<string>()
  return { seen, async consume(jti) { if (seen.has(jti)) return false; seen.add(jti); return true } }
}
const claims = (over: Partial<RunnerTokenClaims> = {}): RunnerTokenClaims => ({
  v: 1, purpose: 'start', runner: 'runner-alice-01', company: 'co-1', member: 'alice', occurrence: 'occ-1',
  acb: ACB, iat: NOW, exp: NOW + 120, jti: 'jti-0123456789abcdef', ...over,
})
const expect_ = (purpose: RunnerTokenClaims['purpose'] = 'start') => ({ purpose, acbOrigin: ACB, runner: 'runner-alice-01', nowS: NOW + 10 })

describe('runner tokens', () => {
  it('a token ACB signed is accepted once; the second use of a one-time token is refused', async () => {
    const k = await keys()
    const token = await signRunnerToken(claims(), k.privateKey)
    const once = memory()
    expect(await verifyRunnerToken(token, expect_(), k.publicKey, once)).toMatchObject({ ok: true, claims: { occurrence: 'occ-1' } })
    expect(await verifyRunnerToken(token, expect_(), k.publicKey, once)).toEqual({ ok: false, code: 'TOKEN_USED' })
  })

  it('a token signed by any other key, or changed after signing, is refused (and does not burn the real one)', async () => {
    const k = await keys()
    const other = await keys()
    const once = memory()
    expect(await verifyRunnerToken(await signRunnerToken(claims(), other.privateKey), expect_(), k.publicKey, once)).toEqual({ ok: false, code: 'TOKEN_SIGNATURE' })
    const real = await signRunnerToken(claims(), k.privateKey)
    const [p, , sig] = real.split('.')
    const forged = `${p}.${toBase64Url(utf8(JSON.stringify(claims({ occurrence: 'occ-of-someone-else' }))))}.${sig}`
    expect(await verifyRunnerToken(forged, expect_(), k.publicKey, once)).toEqual({ ok: false, code: 'TOKEN_SIGNATURE' })
    expect(once.seen.size).toBe(0)
    expect(await verifyRunnerToken(real, expect_(), k.publicKey, once)).toMatchObject({ ok: true })
  })

  it('a token for another purpose, another runner, another ACB, expired or living too long is refused', async () => {
    const k = await keys()
    const check = async (c: RunnerTokenClaims, e = expect_()) => verifyRunnerToken(await signRunnerToken(c, k.privateKey), e, k.publicKey, memory())
    expect(await check(claims({ purpose: 'status', occurrence: undefined }))).toEqual({ ok: false, code: 'TOKEN_PURPOSE' })
    expect(await check(claims({ runner: 'runner-bob-0001' }))).toEqual({ ok: false, code: 'TOKEN_OTHER_RUNNER' })
    expect(await check(claims({ acb: 'https://evil.example' }))).toEqual({ ok: false, code: 'TOKEN_OTHER_ACB' })
    expect(await check(claims({ acb: 'http://acb.example' }))).toEqual({ ok: false, code: 'TOKEN_OTHER_ACB' })
    expect(await check(claims({ iat: NOW - 600, exp: NOW - 300 }))).toEqual({ ok: false, code: 'TOKEN_EXPIRED' })
    expect(await check(claims({ exp: NOW + 3600 }))).toEqual({ ok: false, code: 'TOKEN_TOO_LONG_LIVED' })
    expect(await check(claims({ occurrence: undefined }))).toEqual({ ok: false, code: 'TOKEN_SHAPE' })
  })

  it('the claims rules: a start names its occurrence and a connection whose runner it is, nothing else does; a local ACB may be http', () => {
    const connect = { purpose: 'connect' as const, exp: NOW + 600, occurrence: undefined, label: '山田 太郎（架空商事）' }
    expect(checkRunnerClaims(claims({ ...connect, occurrence: 'occ-1' }), expect_('connect'))).toEqual({ ok: false, code: 'TOKEN_SHAPE' })
    expect(checkRunnerClaims(claims({ ...connect, label: undefined }), expect_('connect'))).toEqual({ ok: false, code: 'TOKEN_SHAPE' })
    expect(checkRunnerClaims(claims({ label: '山田' }), expect_())).toEqual({ ok: false, code: 'TOKEN_SHAPE' })
    expect(checkRunnerClaims(claims(connect), expect_('connect'))).toMatchObject({ ok: true, claims: { label: '山田 太郎（架空商事）' } })
    expect(checkRunnerClaims(claims({ acb: 'http://localhost:8787' }), { ...expect_(), acbOrigin: 'http://localhost:8787/' })).toMatchObject({ ok: true })
  })
})

describe("the member's login at rest", () => {
  const root = toBase64(webcrypto.getRandomValues(new Uint8Array(32)))
  const secret = 'sk-ant-oat01-the-members-own-token-0123456789'

  it('opens only for the same runner and the same kind, with the same root', async () => {
    const sealed = await sealLogin(root, 'runner-alice-01', 'claude', secret, Date.UTC(2026, 11, 20), '2027-12-20T00:00:00.000Z')
    expect(JSON.stringify(sealed)).not.toContain(secret)
    expect(await openLogin(root, 'runner-alice-01', 'claude', sealed)).toBe(secret)
    expect(await openLogin(root, 'runner-bob-0001', 'claude', sealed)).toBeNull()
    expect(await openLogin(root, 'runner-alice-01', 'codex', sealed)).toBeNull()
    expect(await openLogin(toBase64(webcrypto.getRandomValues(new Uint8Array(32))), 'runner-alice-01', 'claude', sealed)).toBeNull()
  })

  it('refuses a root shorter than 32 bytes', async () => {
    await expect(sealLogin(toBase64(new Uint8Array(16)), 'runner-alice-01', 'claude', secret, 0, null)).rejects.toThrow(/32 bytes/)
  })
})
