/**
 * A Google answer whose body stops coming (services/google-client.ts `readAnswer`): the call ends in time, whatever asked —
 * the mail list and a sent copy alike — so neither a member's mail nor the clock behind it waits for good.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ANSWER_TIMEOUT_MS, createGoogleClient, type GoogleClientDeps, type GoogleRequest } from '../../src/services/google-client'
import { googleMailInboxSource, createGoogleMail } from '../../src/services/google-mail'
import { GOOGLE_SCOPE } from '../../../shared/core/google'
import { secretNotYetSealed } from '../../src/ports/opened-secret'
import type { CompanyDataSource } from '../../src/ports/company-data'
import type { UpstreamRequest } from '../../src/ports/upstream'

const text = (s: string) => new TextEncoder().encode(s)
/** The paths whose answers begin and then say nothing more, even once the connection is closed. */
let silent: RegExp
let asked: UpstreamRequest[] = []
const slow = async function* () { yield text('{"a":'); await new Promise<never>(() => {}) }
const whole = async function* (s: string) { yield text(s) }

function client() {
  const connectors = {
    client: () => ({ clientId: 'c', enabled: true, features: { minutes: true, mail: true, relay: true }, featuresOff: [] }), clientSecret: () => ({}),
    grant: () => ({ grantId: 'g', status: 'active', scopes: Object.values(GOOGLE_SCOPE), featuresOff: [] }),
    refreshToken: () => ({ grantId: 'g', sealed: {} }), touchGrant: () => {},
  }
  return createGoogleClient({
    companyData: { forCompany: () => ({ connectors }) },
    brokerVault: { status: () => ({ enabled: true }), openConnector: async () => secretNotYetSealed('s') },
    upstream: {
      async send(r: UpstreamRequest) {
        asked.push(r)
        const body = silent.test(r.path) ? slow() : whole(r.path === '/token' ? '{"access_token":"t","expires_in":3600}' : '{"messages":[{"id":"m1"}]}')
        return { ok: true, response: { status: 200, headers: [], body, viaPrivateAddress: false } }
      },
    },
    clock: { now: () => new Date().toISOString(), nowMs: () => Date.now() },
    isMember: () => true, operatorStopped: async () => false, record: () => {}, practiceGoogle: false, authorizeOrigin: '', sleep: async () => {},
    readIncoming: { allowed: () => true, on: () => true },
  } as unknown as GoogleClientDeps)
}
/** What a call answers once the limit has passed; it has none before. */
async function after<T>(call: Promise<T>): Promise<T | 'still waiting'> {
  let got: T | 'still waiting' = 'still waiting'
  void call.then(v => { got = v })
  await vi.advanceTimersByTimeAsync(ANSWER_TIMEOUT_MS - 1000)
  expect(got).toBe('still waiting')
  await vi.advanceTimersByTimeAsync(2000)
  return got
}

describe('an answer that stops coming', () => {
  beforeEach(() => { vi.useFakeTimers(); asked = [] })
  afterEach(() => { vi.useRealTimers() })

  it('a read ends as not available, once, and its connection is closed', async () => {
    silent = /messages/
    const get: GoogleRequest = { api: 'gmail', method: 'GET', path: '/gmail/v1/users/me/messages', scope: GOOGLE_SCOPE.gmailReadonly, operation: 'gmail.messages.list' }
    expect(await after(client().request('co', 'u', get))).toEqual({ ok: false, kind: 'server-error', reason: 'timeout', status: 200 })
    expect(asked.map(r => [r.path, r.signal.aborted])).toEqual([['/token', false], ['/gmail/v1/users/me/messages', true]])
  })

  it('a member\'s mail list, stopped in one message: not read now, and the look goes on', async () => {
    silent = /messages\/m1/
    const source = googleMailInboxSource(createGoogleMail({ request: client().request, companyData: {} as CompanyDataSource }), () => Date.now())
    expect(await after(source.listSince('co', 'u', new Date().toISOString()))).toBe('not-connected')
  })

  it('the token\'s own answer too', async () => {
    silent = /token/
    const get: GoogleRequest = { api: 'gmail', method: 'GET', path: '/gmail/v1/users/me/messages', scope: GOOGLE_SCOPE.gmailReadonly, operation: 'gmail.messages.list' }
    expect(await after(client().request('co', 'u', get))).toEqual({ ok: false, kind: 'not-sent', reason: 'timeout' })
  })

  it('a write whose answer stopped is not known to have been done: never sent again by itself', async () => {
    silent = /send/
    const send: GoogleRequest = { api: 'gmail', method: 'POST', path: '/gmail/v1/users/me/messages/send', scope: GOOGLE_SCOPE.gmailSend, operation: 'gmail.messages.send', body: { raw: 'eA' } }
    expect(await after(client().request('co', 'u', send))).toEqual({ ok: false, kind: 'unknown', reason: 'timeout', status: 200 })
    expect(asked.filter(r => r.path.endsWith('/send'))).toHaveLength(1)
  })
})
