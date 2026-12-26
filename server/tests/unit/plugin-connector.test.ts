/**
 * The connector's calls (services/plugins/plugin-connector.ts, `.claude/rules/plugins.md`
 * "The connector"): only declared calls with a plain outside id; reads retried
 * with a capped backoff (Retry-After honoured), writes never re-sent — a lost
 * answer to a write is `unknown`, never "failed" or "done"; the precheck runs
 * before every attempt, also after a wait; the key goes only in the
 * credential header and never into a result.
 */
import { describe, expect, it } from 'vitest'
import { parsePluginManifest } from '../../shared/core/plugins'
import { readFileSync } from 'fs'
import { join } from 'path'
import { withNow, createPluginConnector } from '../../src/services/plugins/plugin-connector'
import type { UpstreamClient, UpstreamRequest } from '../../src/ports/upstream'
import type { ActivePlugin } from '../../src/services/plugins/plugins'
import { testSecret } from '../helpers/opened-secret'
import { KekUnavailableError } from '../../src/ports/secret-cipher'

const KEY = 'pat-fake-NOT-REAL-connector-0123'
const manifest = (() => {
  const m = parsePluginManifest(readFileSync(join(__dirname, '../fixtures/plugins/sample-hub/plugin.yaml'), 'utf8'))
  if (!m.ok) throw new Error(m.errors.join())
  return m.value
})()
const plugin: ActivePlugin = {
  pluginId: 'sample-sales', version: '0.1.0', connectorId: 'sample-hub', connectorVersion: '0.1.0', manifest, types: {}, mapping: { objects: {}, people: {}, policy: {} }, mappingVersion: 1,
  keyId: 'k1', fingerprint: 'f', businessFingerprint: 'f', connectionId: 'c1', accountId: '1',
}

type Scripted = { status: number; headers?: Array<[string, string]>; body?: string } | { fail: 'timeout' | 'connect' | 'dns' }

function world(script: Scripted[]) {
  const sent: UpstreamRequest[] = []
  const waits: number[] = []
  const ofKey: Array<[string, boolean]> = []
  let clock = 1_000_000
  const upstream: UpstreamClient = {
    async send(req) {
      sent.push(req)
      const next = script.shift() ?? { status: 200, body: '{}' }
      if ('fail' in next) return { ok: false, reason: next.fail }
      const bytes = new TextEncoder().encode(next.body ?? '{}')
      return { ok: true, response: { status: next.status, headers: next.headers ?? [], body: (async function* () { yield bytes })(), viaPrivateAddress: false } }
    },
  }
  const connector = createPluginConnector({
    upstream,
    reveal: async () => testSecret(KEY),
    credential: () => ({ header: 'authorization', format: 'Bearer {key}' }),
    sleep: async ms => { waits.push(ms); clock += ms },
    nowMs: () => clock,
    keyStamp: () => 'k1.v1', keyAnswered: (_c, connectorId, stamp, accepted) => { ofKey.push([`${connectorId}/${stamp}`, accepted]) },
  })
  return { connector, sent, waits, ofKey }
}

const go = async () => null
const NO_KEY_NEWS = { keyStamp: () => null, keyAnswered: () => {} }

describe('the connector', () => {
  it('sends only declared calls with a plain id, to the declared host, the key only in its header', async () => {
    const { connector, sent } = world([{ status: 200, body: '{"id":"1","properties":{}}' }])
    const r = await connector.call('co', plugin, { endpoint: 'get', object: 'deal', id: '1000000001', query: { properties: ['dealname'] } }, go)
    expect(r).toMatchObject({ ok: true, status: 200 })
    expect(sent[0]).toMatchObject({ host: 'api.hubapi.com', method: 'GET', path: '/crm/objects/2026-03/deals/1000000001?properties=dealname' })
    expect(sent[0].headers.authorization).toBe(`Bearer ${KEY}`)
    for (const bad of [
      { endpoint: 'get' as const, object: 'deal', id: '../owners' },
      { endpoint: 'get' as const, object: 'deal', id: '1/2' },
      { endpoint: 'update' as const, object: 'company', id: '1' },
      { endpoint: 'search' as const, object: 'note' },
      { endpoint: 'get' as const, object: 'ticket', id: '1' },
    ]) {
      expect(await connector.call('co', plugin, bad, go)).toEqual({ ok: false, kind: 'not-sent', reason: 'undeclared-call' })
    }
    expect(sent).toHaveLength(1)
  })

  it('the vault cannot open the key now: not sent, a write too; a send that fails is never told that way', async () => {
    const sent: UpstreamRequest[] = []
    let down = true
    const connector = createPluginConnector({
      upstream: { async send(req) { sent.push(req); throw new KekUnavailableError('KEK_UNREACHABLE') } },
      reveal: async () => { if (down) throw new KekUnavailableError('KEK_UNREACHABLE'); return testSecret(KEY) },
      credential: () => ({ header: 'authorization', format: 'Bearer {key}' }), sleep: async () => {}, nowMs: () => 1, ...NO_KEY_NEWS,
    })
    const write = () => connector.call('co', plugin, { endpoint: 'update', object: 'deal', id: '1000000001', body: { properties: { amount: '1' } } }, go)
    expect(await write()).toEqual({ ok: false, kind: 'not-sent', reason: 'vault-unavailable' })
    expect(sent).toHaveLength(0)
    // The boundary: once handed to the outside, the same failure must not read as "not sent".
    down = false
    const after = await write().catch(() => 'threw')
    expect(sent).toHaveLength(1)
    expect(after).not.toMatchObject({ kind: 'not-sent' })
  })

  it('the caller\'s check is the last await before the send: access taken away while the key is read stops it (Codex round 1)', async () => {
    const sent: UpstreamRequest[] = []
    let allowed = true
    const connector = createPluginConnector({
      upstream: { async send(req) { sent.push(req); return { ok: false, reason: 'refused' } } },
      reveal: async () => { await Promise.resolve(); allowed = false; return testSecret(KEY) },
      credential: () => ({ header: 'authorization', format: 'Bearer {key}' }),
      sleep: async () => {}, nowMs: () => 1, ...NO_KEY_NEWS,
    })
    const r = await connector.call('co', plugin, { endpoint: 'get', object: 'deal', id: '1000000001', query: {} }, async () => (allowed ? null : 'not-allowed'))
    expect(r).toEqual({ ok: false, kind: 'not-sent', reason: 'not-allowed' })
    expect(sent).toHaveLength(0)
  })

  it('a typed write: access taken away while the host is looked up stops it (the precheck\'s synchronous part asked after DNS)', async () => {
    const reached: UpstreamRequest[] = []
    let allowed = true
    const connector = createPluginConnector({
      upstream: {
        async send(req) {
          await Promise.resolve() // the host lookup
          allowed = false
          if (req.beforeRequest?.() ?? null) return { ok: false, reason: 'stopped' }
          reached.push(req)
          return { ok: true, response: { status: 200, headers: [], body: (async function* () { yield new TextEncoder().encode('{}') })(), viaPrivateAddress: false } }
        },
      },
      reveal: async () => testSecret(KEY),
      credential: () => ({ header: 'authorization', format: 'Bearer {key}' }),
      sleep: async () => {}, nowMs: () => 1, ...NO_KEY_NEWS,
    })
    const r = await connector.call('co', plugin, { endpoint: 'update', object: 'deal', id: '1000000001', body: { properties: {} } }, withNow(async () => null, () => (allowed ? null : 'not-allowed')))
    expect(r.ok).toBe(false)
    expect(reached).toHaveLength(0)
  })

  it('reads: a 429 waits (Retry-After, capped) and retries; 5xx retried; at most 3 retries', async () => {
    const { connector, sent, waits } = world([{ status: 429, headers: [['retry-after', '2']] }, { status: 503 }, { status: 200, body: '{"results":[]}' }])
    expect(await connector.call('co', plugin, { endpoint: 'search', object: 'deal', body: {} }, go)).toMatchObject({ ok: true })
    expect(sent).toHaveLength(3)
    expect(waits).toEqual([2000, 2000])
    const many = world([{ status: 429, headers: [['retry-after', '600']] }, { status: 429 }, { status: 429 }, { status: 429 }, { status: 429 }])
    expect(await many.connector.call('co', plugin, { endpoint: 'get', object: 'deal', id: '1' }, go)).toMatchObject({ ok: false, kind: 'rate-limited' })
    expect(many.waits[0]).toBe(10_000) // a long Retry-After is capped
    expect(many.sent.length).toBeLessThanOrEqual(4)
    // Without Retry-After: 1 s, 2 s, 4 s, then give up (the first try + 3 retries).
    const plain = world(Array.from({ length: 8 }, () => ({ status: 429 })))
    expect(await plain.connector.call('co', plugin, { endpoint: 'get', object: 'deal', id: '1' }, go)).toMatchObject({ ok: false, kind: 'rate-limited' })
    expect(plain.waits).toEqual([1000, 2000, 4000])
    expect(plain.sent).toHaveLength(4)
  })

  it('writes are never re-sent: 429 / 5xx returned as is, a lost answer is unknown', async () => {
    for (const [answer, kind] of [[{ status: 429 }, 'rate-limited'], [{ status: 500 }, 'server-error'], [{ fail: 'timeout' }, 'unknown'], [{ fail: 'connect' }, 'unknown']] as const) {
      for (const call of [
        { endpoint: 'update' as const, object: 'deal', id: '1', body: { properties: {} } },
        { endpoint: 'create' as const, object: 'note', body: { properties: {} } },
      ]) {
        const { connector, sent } = world([answer as Scripted, { status: 200 }])
        const r = await connector.call('co', plugin, call, go)
        expect([call.endpoint, r]).toMatchObject([call.endpoint, { ok: false, kind }])
        expect(sent).toHaveLength(1)
      }
    }
    // Nothing left ACB (the name did not resolve): not sent, and still not retried.
    const dns = world([{ fail: 'dns' }])
    expect(await dns.connector.call('co', plugin, { endpoint: 'update', object: 'deal', id: '1', body: {} }, go)).toMatchObject({ ok: false, kind: 'not-sent' })
    expect(dns.sent).toHaveLength(1)
  })

  it('the precheck runs before every attempt, also after a wait: a stop during the wait sends nothing more', async () => {
    const { connector, sent } = world([{ status: 429 }, { status: 200 }])
    let calls = 0
    const precheck = async () => (++calls > 1 ? 'stopped' : null)
    expect(await connector.call('co', plugin, { endpoint: 'get', object: 'deal', id: '1' }, precheck)).toEqual({ ok: false, kind: 'not-sent', reason: 'stopped' })
    expect(sent).toHaveLength(1)
  })

  it('a declared read\'s last check goes right before the send and into the way out (after its host lookup); its stop is final', async () => {
    const m = parsePluginManifest(readFileSync(join(__dirname, '../fixtures/plugins/sample-inbox/plugin.yaml'), 'utf8'))
    if (!m.ok) throw new Error(m.errors.join())
    const inbox: ActivePlugin = { ...plugin, connectorId: 'sample-inbox', manifest: m.value }
    let moved = false
    const sent: UpstreamRequest[] = []
    // The way out asks the hook after its own await (the host lookup), as the HTTPS adapter does.
    const upstream: UpstreamClient = {
      async send(req) {
        moved = true
        if (req.beforeRequest?.()) return { ok: false, reason: 'stopped' }
        sent.push(req)
        return { ok: true, response: { status: 200, headers: [], body: (async function* () { yield new TextEncoder().encode('{}') })(), viaPrivateAddress: false } }
      },
    }
    const connector = createPluginConnector({ upstream, reveal: async () => testSecret(KEY), credential: () => null, sleep: async () => {}, nowMs: () => 1, ...NO_KEY_NEWS })
    const call = { method: 'GET' as const, path: '/threads/{id}', id: 'T-1', actor: { member: 'acb_member_u1', email: null } }
    expect(await connector.callDeclared('co', inbox, { ...call, lastCheck: () => (moved ? 'work-moved' : null) }, go)).toEqual({ ok: false, kind: 'not-sent', reason: 'stopped' })
    expect(sent).toHaveLength(0)
    // Stopped before the way out (after the key): nothing reaches it.
    moved = false
    let asked = 0
    expect(await connector.callDeclared('co', inbox, { ...call, lastCheck: () => { asked++; return 'work-moved' } }, go)).toEqual({ ok: false, kind: 'not-sent', reason: 'work-moved' })
    expect(moved).toBe(false)
    expect(asked).toBe(1)
  })

  it('only a 401 says the key is refused, only a 2xx that it is accepted; busy, broken, forbidden or lost says nothing of it', async () => {
    const said = async (script: Scripted[]) => {
      const { connector, ofKey } = world(script)
      await connector.call('co', plugin, { endpoint: 'get', object: 'deal', id: '1', query: {} }, go)
      return ofKey
    }
    expect(await said([{ status: 401 }])).toEqual([['sample-hub/k1.v1', false]])
    expect(await said([{ status: 200, body: '{}' }])).toEqual([['sample-hub/k1.v1', true]])
    for (const other of [{ status: 429 }, { status: 503 }, { status: 403 }, { status: 400 }, { fail: 'timeout' as const }]) {
      expect(await said([other, other, other, other, other]), JSON.stringify(other)).toEqual([])
    }
  })

  it('an error answer never carries the outside body or the key into the result', async () => {
    const { connector } = world([{ status: 400, body: `{"message":"bad ${KEY}"}` }])
    const r = await connector.call('co', plugin, { endpoint: 'update', object: 'deal', id: '1', body: {} }, go)
    expect(r).toEqual({ ok: false, kind: 'refused', status: 400, reason: 'refused' })
  })
})
