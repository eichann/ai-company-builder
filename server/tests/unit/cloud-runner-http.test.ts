/**
 * ACB's side of the member runners' Worker (adapters/cloud-runner-http.ts): what a start, a connection link and a status
 * send and how their answers are read — checked against the runner's own verifier (runner/src/token.ts), so a token ACB
 * signs is one the runner accepts, and nothing but the signed claims, the delivery's pass and its id leaves.
 */
import { describe, expect, it } from 'vitest'
import { generateKeyPairSync } from 'node:crypto'
import { httpCloudRunner } from '../../src/adapters/cloud-runner-http'
import { importAcbPublicKey, verifyRunnerToken } from '../../../runner/src/token'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const signingKey = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
const publicRaw = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64')
const ACB = 'https://acb.example.com'
const URL_ = 'https://acb-runner.example.workers.dev'

function fakeWorker(answer: Record<string, unknown>) {
  const sent: Array<{ url: string; body: Record<string, unknown> }> = []
  const fetchFn = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) })
    return new Response(JSON.stringify(answer), { status: 200 })
  }) as unknown as typeof fetch
  return { sent, fetchFn }
}
const RUNNER = 'm-runner-of-u-1'
/** u-1 has a runner; anyone else has none until they connect. */
const numbers = { of: (_c: string, u: string) => (u === 'u-1' ? RUNNER : null), make: (_c: string, u: string) => (u === 'u-1' ? RUNNER : `m-made-for-${u}`) }
const once = () => { const seen = new Set<string>(); return { consume: async (jti: string) => (seen.has(jti) ? false : (seen.add(jti), true)) } }

describe('ACB からクラウドの実行係へ：署名した印と、配る予約の1回きりの合言葉だけを送る', () => {
  it('起動の印は実行係の確かめ方で通り、その人の実行係・回・ACB の場所を名乗る。合言葉と予約の id を添える', async () => {
    const w = fakeWorker({ accepted: true, code: null })
    const runner = httpCloudRunner({ url: URL_, signingKey, acbOrigin: ACB }, numbers, w.fetchFn)
    const answer = await runner.start({ deliveryId: 'cdl.1', companyId: 'co-1', userId: 'u-1', occurrenceId: 'occ.abc', attempt: 1, deadlineAt: '2026-12-21T00:00:00Z', pass: 'p'.repeat(43) })
    expect(answer).toEqual({ accepted: true, runnerId: RUNNER, externalStartId: 'cdl.1' })
    expect(w.sent[0].url).toBe(`${URL_}/start`)
    expect(Object.keys(w.sent[0].body).sort()).toEqual(['delivery', 'pass', 'token'])
    expect(w.sent[0].body).toMatchObject({ pass: 'p'.repeat(43), delivery: 'cdl.1' })
    const key = await importAcbPublicKey(publicRaw)
    if (!key) throw new Error('no key')
    const checked = await verifyRunnerToken(w.sent[0].body.token, { purpose: 'start', acbOrigin: ACB, runner: RUNNER, nowS: Math.floor(Date.now() / 1000) }, key, once())
    expect(checked).toMatchObject({ ok: true, claims: { company: 'co-1', member: 'u-1', occurrence: 'occ.abc', purpose: 'start' } })
  })

  it('断られたら短い符号だけを読み、使える量の待ちはその時刻を持ち帰る。言葉は受け取らない', async () => {
    const w = fakeWorker({ accepted: false, code: 'QUOTA_WAIT', quotaWaitUntil: '2026-12-21T09:00:00Z' })
    const runner = httpCloudRunner({ url: URL_, signingKey, acbOrigin: ACB }, numbers, w.fetchFn)
    expect(await runner.start({ deliveryId: 'cdl.2', companyId: 'co-1', userId: 'u-1', occurrenceId: 'occ.abc', attempt: 1, deadlineAt: '2026-12-21T00:00:00Z', pass: 'p'.repeat(43) }))
      .toEqual({ accepted: false, code: 'QUOTA_WAIT', quotaWaitUntil: '2026-12-21T09:00:00Z' })
    const odd = httpCloudRunner({ url: URL_, signingKey, acbOrigin: ACB }, numbers, fakeWorker({ accepted: false, code: 'お客様の名前' }).fetchFn)
    expect(await odd.start({ deliveryId: 'cdl.3', companyId: 'co-1', userId: 'u-1', occurrenceId: 'occ.abc', attempt: 1, deadlineAt: 'x', pass: 'p'.repeat(43) })).toEqual({ accepted: false, code: 'START_REFUSED' })
  })

  it('つなぐページの印は URL の # の後ろ（サーバーのログに残らない）で、その人の名前を添える', async () => {
    const runner = httpCloudRunner({ url: URL_, signingKey, acbOrigin: ACB }, numbers, fakeWorker({}).fetchFn)
    const link = await runner.connectLink('co-1', 'u-1', '阿部')
    expect(link.startsWith(`${URL_}/connect#t=acbrt1.`)).toBe(true)
    const key = await importAcbPublicKey(publicRaw)
    if (!key) throw new Error('no key')
    const checked = await verifyRunnerToken(link.split('#t=')[1], { purpose: 'connect', acbOrigin: ACB, nowS: Math.floor(Date.now() / 1000) }, key, once())
    expect(checked).toMatchObject({ ok: true, claims: { label: '阿部', member: 'u-1' } })
  })

  it('まだつないだことのない人は「つながっていない」で、実行係には何も送らない。つなぐときに番号ができる', async () => {
    const w = fakeWorker({ accepted: true, code: null })
    const runner = httpCloudRunner({ url: URL_, signingKey, acbOrigin: ACB }, numbers, w.fetchFn)
    expect(await runner.start({ deliveryId: 'cdl.6', companyId: 'co-1', userId: 'u-2', occurrenceId: 'occ.abc', attempt: 1, deadlineAt: 'x', pass: 'p'.repeat(43) })).toEqual({ accepted: false, code: 'NOT_CONNECTED' })
    expect(await runner.status('co-1', 'u-2')).toMatchObject({ connected: false })
    expect(w.sent).toEqual([])
    const claims = JSON.parse(Buffer.from((await runner.connectLink('co-1', 'u-2', '佐藤')).split('#t=')[1].split('.')[1], 'base64url').toString()) as { runner: string }
    expect(claims.runner).toBe('m-made-for-u-2')
  })

  it('記録を消す頼みは実行係の確かめ方で通り、会社も人も書かない。「消した」と言われたときだけ済み', async () => {
    const w = fakeWorker({ ok: true })
    const setup = { url: URL_, signingKey, acbOrigin: ACB }
    expect(await httpCloudRunner(setup, numbers, w.fetchFn).remove(RUNNER)).toBe(true)
    expect(w.sent[0].url).toBe(`${URL_}/revoke`)
    expect(Object.keys(w.sent[0].body)).toEqual(['token'])
    const key = await importAcbPublicKey(publicRaw)
    if (!key) throw new Error('no key')
    const checked = await verifyRunnerToken(w.sent[0].body.token, { purpose: 'revoke', acbOrigin: ACB, runner: RUNNER, nowS: Math.floor(Date.now() / 1000) }, key, once())
    expect(checked).toMatchObject({ ok: true, claims: { company: 'gone', member: 'gone' } })
    expect(await httpCloudRunner(setup, numbers, fakeWorker({ ok: false, code: 'TOKEN_USED' }).fetchFn).remove(RUNNER)).toBe(false)
    const down = (async () => { throw new Error('unreachable') }) as unknown as typeof fetch
    expect(await httpCloudRunner(setup, numbers, down).remove(RUNNER)).toBe(false)
  })

  it('続けられるかは、会話の番号だけで本人の実行係に尋ねる。答えなかったり、尋ね方を知らない実行係なら「わからない」', async () => {
    const setup = { url: URL_, signingKey, acbOrigin: ACB }
    const w = fakeWorker({ ok: true, logins: {}, conversationKept: true })
    expect(await httpCloudRunner(setup, numbers, w.fetchFn).conversationKept!('co-1', 'u-1', 'wk_1', 'conv-1')).toBe(true)
    expect(w.sent[0].url).toBe(`${URL_}/status`)
    expect(w.sent[0].body).toEqual({ token: expect.any(String), conversation: { work: 'wk_1', id: 'conv-1' } })
    const answers = async (body: Record<string, unknown>, user = 'u-1') => httpCloudRunner(setup, numbers, fakeWorker(body).fetchFn).conversationKept!('co-1', user, 'wk_1', 'conv-1')
    expect(await answers({ ok: true, conversationKept: false })).toBe(false)
    expect(await answers({ ok: true, logins: {} })).toBeNull()
    expect(await answers({}, 'u-2')).toBe(false)
    const down = (async () => { throw new Error('unreachable') }) as unknown as typeof fetch
    expect(await httpCloudRunner(setup, numbers, down).conversationKept!('co-1', 'u-1', 'wk_1', 'conv-1')).toBeNull()
  })

  it('Ed25519 でない鍵や、実行係が受けない ACB の場所では作らない', () => {
    const { privateKey: rsa } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    expect(() => httpCloudRunner({ url: URL_, signingKey: rsa.export({ format: 'der', type: 'pkcs8' }).toString('base64'), acbOrigin: ACB }, numbers)).toThrow()
    expect(() => httpCloudRunner({ url: URL_, signingKey, acbOrigin: 'http://acb.example.com' }, numbers)).toThrow()
  })
})

describe('実行係の Worker が壊れたとき', () => {
  it('5xx や、受けたかどうかを言わない答えは「答えなし」（断りとして予約を閉じない）', async () => {
    const failing = httpCloudRunner({ url: URL_, signingKey, acbOrigin: ACB }, numbers, (async () => new Response(JSON.stringify({ ok: false, code: 'RUNNER_ERROR' }), { status: 500 })) as unknown as typeof fetch)
    await expect(failing.start({ deliveryId: 'cdl.4', companyId: 'co-1', userId: 'u-1', occurrenceId: 'occ.abc', attempt: 1, deadlineAt: 'x', pass: 'p'.repeat(43) })).rejects.toThrow()
    const silent = httpCloudRunner({ url: URL_, signingKey, acbOrigin: ACB }, numbers, fakeWorker({ ok: true }).fetchFn)
    await expect(silent.start({ deliveryId: 'cdl.5', companyId: 'co-1', userId: 'u-1', occurrenceId: 'occ.abc', attempt: 1, deadlineAt: 'x', pass: 'p'.repeat(43) })).rejects.toThrow()
  })
})
