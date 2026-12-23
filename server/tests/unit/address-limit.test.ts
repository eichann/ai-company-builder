/**
 * The per-client-address limit (`src/lib/address-limit.ts`, webhooks.md "The address limit").
 *
 * Guards (each mutation-checked):
 * - `X-Forwarded-For` is read only when the socket peer is a trusted proxy, and then its right-most hop that is not a
 *   trusted proxy (a client's own prepended entries never become its key);
 * - IPv6 counts per /64, IPv4-mapped IPv6 as its IPv4;
 * - at most `maxKeys` addresses are remembered (the least recently seen goes);
 * - refused requests answer 429 + Retry-After and empty, before the next handler; failures are counted more strictly
 *   than deliveries (2xx gives the failure token back);
 * - the refusal log line comes at most once a minute and names no address.
 */
import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import { AddressBuckets, addressKey, addressLimit, clientAddress, trustedProxyList } from '../../src/lib/address-limit'
import { webhookAddressLimits } from '../../src/lib/config'
import { collectLines } from '../helpers/log-output'

const loopback = trustedProxyList(['127.0.0.1', '::1']).list

describe('clientAddress', () => {
  it('ignores X-Forwarded-For when the peer is not a trusted proxy', () => {
    expect(clientAddress('203.0.113.9', '198.51.100.1', loopback)).toBe('203.0.113.9')
    expect(clientAddress('10.0.0.5', '198.51.100.1', loopback)).toBe('10.0.0.5')
  })

  it('reads the right-most untrusted hop when the peer is the proxy', () => {
    expect(clientAddress('127.0.0.1', '198.51.100.1', loopback)).toBe('198.51.100.1')
    // A client prepends a spoofed entry; the proxy appends the real one: the real one counts.
    expect(clientAddress('127.0.0.1', '1.1.1.1, 198.51.100.1', loopback)).toBe('198.51.100.1')
    // A dual-stack socket shows loopback as IPv4-mapped IPv6.
    expect(clientAddress('::ffff:127.0.0.1', '198.51.100.1', loopback)).toBe('198.51.100.1')
    expect(clientAddress('::1', '2001:db8:1:2:3:4:5:6', loopback)).toBe('2001:db8:1:2:3:4:5:6')
  })

  it('skips trusted hops (a chain of proxies) and stops at garbage', () => {
    const chain = trustedProxyList(['127.0.0.1', '172.16.0.0/12']).list
    expect(clientAddress('172.18.0.1', '198.51.100.1, 127.0.0.1', chain)).toBe('198.51.100.1')
    // An entry that is no IP stops the walk: the hop to its right is the key (garbage makes no fresh key).
    expect(clientAddress('127.0.0.1', 'evil-1, 172.18.0.7', chain)).toBe('172.18.0.7')
    expect(clientAddress('127.0.0.1', '198.51.100.5, junk, 172.18.0.7', chain)).toBe('172.18.0.7')
    expect(clientAddress('127.0.0.1', 'not-an-ip', loopback)).toBe('127.0.0.1')
    // Only trusted hops: the left-most of them.
    expect(clientAddress('127.0.0.1', '172.18.0.7', chain)).toBe('172.18.0.7')
    expect(clientAddress('127.0.0.1', undefined, loopback)).toBe('127.0.0.1')
  })

  it('is null without a peer', () => {
    expect(clientAddress(undefined, '198.51.100.1', loopback)).toBeNull()
  })

  it('ignores trusted-proxy entries that are not an IP or CIDR', () => {
    const { list, ignored } = trustedProxyList(['127.0.0.1', 'proxy.local', '10.0.0.0/33', '10.0.0.0/', '', '0.0.0.0/0', '::/0'])
    expect(ignored).toEqual(['proxy.local', '10.0.0.0/33', '10.0.0.0/', '', '0.0.0.0/0', '::/0'])
    // "Trust everyone" is refused: a direct client's header is never read.
    expect(clientAddress('203.0.113.9', '198.51.100.1', list)).toBe('203.0.113.9')
    expect(clientAddress('10.0.0.1', '198.51.100.1', list)).toBe('10.0.0.1')
  })
})

describe('addressKey', () => {
  it('groups IPv6 by /64 and keeps IPv4 whole', () => {
    expect(addressKey('2001:db8:1:2:aaaa::1')).toBe(addressKey('2001:db8:1:2:bbbb:cccc:dddd:eeee'))
    expect(addressKey('2001:db8:1:2::1')).not.toBe(addressKey('2001:db8:1:3::1'))
    expect(addressKey('2001:DB8:1:2::1')).toBe('2001:db8:1:2::/64')
    expect(addressKey('198.51.100.1')).not.toBe(addressKey('198.51.100.2'))
    expect(addressKey('::ffff:198.51.100.1')).toBe('198.51.100.1')
  })
})

describe('AddressBuckets', () => {
  it('remembers at most maxKeys addresses, dropping the least recently seen', () => {
    const b = new AddressBuckets({ failuresPerMinute: 1, requestsPerMinute: 10, maxKeys: 100 })
    for (let i = 0; i < 1000; i++) b.take(`k${i}`, 0, `k${i} wh_${i}`)
    expect(b.size).toBe(100)
    expect(b.failureKeys).toBe(100)
    expect(b.has('k999')).toBe(true)
    expect(b.has('k0')).toBe(false)
    // Seen again → kept over the others.
    const c = new AddressBuckets({ failuresPerMinute: 1, requestsPerMinute: 10, maxKeys: 2 })
    c.take('a', 0); c.take('b', 0); c.take('a', 0); c.take('c', 0)
    expect([c.has('a'), c.has('b'), c.has('c')]).toEqual([true, false, true])
  })

  it('refills over time and says when to come back', () => {
    const b = new AddressBuckets({ failuresPerMinute: 2, requestsPerMinute: 100, maxKeys: 10 })
    expect(b.take('k', 0).ok).toBe(true)
    expect(b.take('k', 0).ok).toBe(true)
    const refused = b.take('k', 0)
    expect(refused).toEqual({ ok: false, retryAfterSeconds: 30 })
    expect(b.take('k', 30_000).ok).toBe(true)
  })

  it('a failure token given back lets deliveries pass the failure limit', () => {
    const b = new AddressBuckets({ failuresPerMinute: 1, requestsPerMinute: 3, maxKeys: 10 })
    for (let i = 0; i < 3; i++) {
      expect(b.take('k', 0).ok).toBe(true)
      b.giveBackFailure('k')
    }
    // The request limit still holds.
    expect(b.take('k', 0).ok).toBe(false)
  })
})

describe('addressLimit (middleware)', () => {
  function world(over: Partial<Parameters<typeof addressLimit>[0]> = {}, status = 401) {
    let t = 0
    const lines: string[] = []
    let reached = 0
    const app = new Hono()
    app.use('*', addressLimit({ failuresPerMinute: 2, requestsPerMinute: 5, maxAddresses: 100, trustedProxies: ['127.0.0.1', '::1'], now: () => t, log: collectLines(lines), ...over }))
    app.post('/x', c => { reached++; return c.body(null, status as 200) })
    const send = (peer: string, xff?: string) =>
      app.request('/x', { method: 'POST', headers: xff ? { 'X-Forwarded-For': xff } : {} }, { incoming: { socket: { remoteAddress: peer } } })
    return { send, lines, reached: () => reached, advance: (ms: number) => { t += ms } }
  }

  it('answers 429 empty with Retry-After before the handler once failures are used up', async () => {
    const w = world()
    expect((await w.send('203.0.113.9')).status).toBe(401)
    expect((await w.send('203.0.113.9')).status).toBe(401)
    const res = await w.send('203.0.113.9')
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('30')
    expect(await res.text()).toBe('')
    expect(w.reached()).toBe(2)
    // Another address is not affected.
    expect((await w.send('203.0.113.10')).status).toBe(401)
  })

  for (const status of [200, 202, 429, 503]) {
    it(`counts an answer ${status} against the request limit only`, async () => {
      const w = world({}, status)
      for (let i = 0; i < 5; i++) expect((await w.send('203.0.113.9')).status).toBe(status)
      expect(w.reached()).toBe(5)
      expect((await w.send('203.0.113.9')).status).toBe(429)
      expect(w.reached()).toBe(5)
    })
  }

  for (const status of [400, 401, 404, 413, 500]) {
    it(`counts an answer ${status} as a failure`, async () => {
      const w = world({}, status)
      for (let i = 0; i < 2; i++) await w.send('203.0.113.9')
      expect((await w.send('203.0.113.9')).status).toBe(429)
    })
  }

  it('a request still running holds its failure token', async () => {
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    const app = new Hono()
    app.use('*', addressLimit({ failuresPerMinute: 2, requestsPerMinute: 100, maxAddresses: 100, trustedProxies: [], now: () => 0, log: () => {} }))
    app.post('/x', async c => { await gate; return c.body(null, 200) })
    const send = () => app.request('/x', { method: 'POST' }, { incoming: { socket: { remoteAddress: '203.0.113.9' } } })
    const running = [send(), send()]
    expect((await send()).status).toBe(429)
    release()
    for (const r of await Promise.all(running)) expect(r.status).toBe(200)
    expect((await send()).status).toBe(200)
  })

  it('failures count per address and failure scope; all requests per address', async () => {
    const app = new Hono()
    app.use('*', addressLimit({ failuresPerMinute: 2, requestsPerMinute: 5, maxAddresses: 100, trustedProxies: [], now: () => 0, log: () => {},
      failureScope: path => path.slice(1) }))
    app.post('/:id', c => c.body(null, 401))
    const send = (id: string) => app.request(`/${id}`, { method: 'POST' }, { incoming: { socket: { remoteAddress: '203.0.113.9' } } })
    await send('a'); await send('a')
    expect((await send('a')).status).toBe(429)
    // Another endpoint behind the same sender's address still gets its own failures.
    expect((await send('b')).status).toBe(401)
    expect((await send('b')).status).toBe(401)
    // The address's request limit (5; a refused request takes none) holds across endpoints.
    expect((await send('c')).status).toBe(401)
    expect((await send('d')).status).toBe(429)
  })

  it('warns once, without an address, when a private untrusted peer sends X-Forwarded-For', async () => {
    const w = world({ trustedProxies: ['127.0.0.1'] })
    await w.send('172.18.0.1', '198.51.100.1')
    await w.send('172.18.0.1', '198.51.100.2')
    await w.send('93.184.216.34', '198.51.100.1')
    expect(w.lines).toHaveLength(1)
    expect(w.lines[0]).toContain('TRUSTED_PROXIES')
    expect(w.lines[0]).not.toMatch(/172\.18|198\.51/)
    const quiet = world({ trustedProxies: ['127.0.0.1'] })
    await quiet.send('172.18.0.1')
    await quiet.send('127.0.0.1', '198.51.100.1')
    await quiet.send('93.184.216.34', '198.51.100.1') // a public peer: its header is a client's own
    expect(quiet.lines).toHaveLength(0)
  })

  it('a spoofed X-Forwarded-For from an untrusted peer does not escape the limit', async () => {
    const w = world()
    for (let i = 0; i < 2; i++) await w.send('203.0.113.9', `198.51.100.${i}`)
    expect((await w.send('203.0.113.9', '198.51.100.77')).status).toBe(429)
  })

  it('behind the proxy, each client has its own budget; one /64 shares one', async () => {
    const w = world()
    for (let i = 0; i < 2; i++) await w.send('127.0.0.1', '198.51.100.1')
    expect((await w.send('127.0.0.1', '198.51.100.1')).status).toBe(429)
    expect((await w.send('127.0.0.1', '198.51.100.2')).status).toBe(401)
    await w.send('::1', '2001:db8:1:2::1')
    await w.send('::1', '2001:db8:1:2::2')
    expect((await w.send('::1', '2001:db8:1:2:ffff::3')).status).toBe(429)
    expect((await w.send('::1', '2001:db8:1:3::1')).status).toBe(401)
  })

  it('logs at most one line a minute, with counts and no address', async () => {
    const w = world({ failuresPerMinute: 1 })
    await w.send('203.0.113.9')
    for (let i = 0; i < 5; i++) await w.send('203.0.113.9')
    expect(w.lines).toHaveLength(1)
    w.advance(30_000)
    await w.send('203.0.113.9') // refilled half a token: still refused
    expect(w.lines).toHaveLength(1)
    w.advance(30_000)
    await w.send('203.0.113.9') // passes (a full token)
    await w.send('203.0.113.9') // refused, a minute after the first line
    expect(w.lines).toHaveLength(2)
    expect(w.lines[1]).toContain('refused=6')
    for (const l of w.lines) expect(l).not.toMatch(/203\.0\.113/)
  })
})

describe('webhookAddressLimits', () => {
  it('defaults, bounds and the trusted proxies', () => {
    expect(webhookAddressLimits({})).toEqual({ failuresPerMinute: 60, requestsPerMinute: 600, maxAddresses: 10_000, trustedProxies: ['127.0.0.1', '::1'] })
    expect(webhookAddressLimits({ ACB_WEBHOOK_FAILURES_PER_MINUTE: '0', ACB_WEBHOOK_LIMIT_ADDRESSES: '5', ACB_WEBHOOK_REQUESTS_PER_MINUTE: 'x' }))
      .toMatchObject({ failuresPerMinute: 60, requestsPerMinute: 600, maxAddresses: 10_000 })
    expect(webhookAddressLimits({ TRUSTED_PROXIES: ' 127.0.0.1 , 172.16.0.0/12 ' }).trustedProxies).toEqual(['127.0.0.1', '172.16.0.0/12'])
  })
})
