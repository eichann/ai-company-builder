/**
 * Security Test: sign-in's per-address limit counts the client the server sees (audit #10, server.md "Sign-in").
 *
 * - Better Auth reads only the server's own answer (`x-acb-client-address`, lib/address-limit.ts withClientAddress):
 *   the socket's peer, or behind a trusted proxy (TRUSTED_PROXIES) the right-most forwarded hop that is not one.
 * - So a client reaching the server without the proxy cannot name a fresh address per attempt, a value it sends in
 *   that header is dropped, and behind a chain of proxies (an edge in front of Caddy) each person has their own
 *   bucket — before, a chain of two hops put everyone in one, so ten wrong passwords locked every sign-in out.
 * - app.ts hands Better Auth exactly that request (the route's wiring).
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { SIGN_IN_RATE_LIMIT } from '../../src/lib/auth-settings'
import { CLIENT_ADDRESS_HEADER, trustedProxyList, withClientAddress } from '../../src/lib/address-limit'

const PUBLIC = 'https://acb.example.com'

const attempt = (xff: string | undefined, extra: Record<string, string> = {}) => new Request('http://127.0.0.1:3001/api/auth/sign-in/email', {
  method: 'POST',
  headers: { origin: 'app://', 'content-type': 'application/json', ...(xff ? { 'x-forwarded-for': xff } : {}), ...extra },
  body: JSON.stringify({ email: 'nobody@example.com', password: 'wrong-password' }),
})

describe('withClientAddress', () => {
  const trusted = trustedProxyList(['127.0.0.1', '198.51.100.0/24']).list
  it('names the peer, or behind trusted proxies the right-most hop that is not one; a value the client sent is dropped', () => {
    expect(withClientAddress(attempt('192.0.2.1', { [CLIENT_ADDRESS_HEADER]: '192.0.2.9' }), '203.0.113.50', trusted).headers.get(CLIENT_ADDRESS_HEADER)).toBe('203.0.113.50')
    expect(withClientAddress(attempt('192.0.2.1, 203.0.113.7, 198.51.100.1'), '127.0.0.1', trusted).headers.get(CLIENT_ADDRESS_HEADER)).toBe('203.0.113.7')
    expect(withClientAddress(attempt(undefined, { [CLIENT_ADDRESS_HEADER]: '192.0.2.9' }), undefined, trusted).headers.get(CLIENT_ADDRESS_HEADER)).toBeNull()
  })
})

describe('Better Auth with the production settings, through withClientAddress', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  async function productionAuth() {
    vi.resetModules()
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('PUBLIC_URL', PUBLIC)
    vi.stubEnv('AUTH_SECRET', 'test-secret-for-auth-origins-0123456789abcdef')
    const { auth } = await import('../../src/lib/auth')
    return auth
  }
  const trusted = trustedProxyList(['127.0.0.1', '198.51.100.0/24']).list

  it('behind a chain of proxies each person has their own bucket', async () => {
    const auth = await productionAuth()
    const signIn = (client: string) => auth.handler(withClientAddress(attempt(`${client}, 198.51.100.1`), '127.0.0.1', trusted))
    for (let i = 0; i < SIGN_IN_RATE_LIMIT.max; i++) expect((await signIn(`203.0.113.${i + 1}`)).status).not.toBe(429)
    expect((await signIn('203.0.113.200')).status).not.toBe(429)
    for (let i = 0; i < SIGN_IN_RATE_LIMIT.max; i++) await signIn('203.0.113.201')
    expect((await signIn('203.0.113.201')).status).toBe(429)
  })

  it('a client reaching the server directly cannot name a fresh address per attempt, in either header', async () => {
    const auth = await productionAuth()
    const statuses: number[] = []
    for (let i = 0; i < SIGN_IN_RATE_LIMIT.max + 2; i++) {
      const res = await auth.handler(withClientAddress(attempt(`192.0.2.${i + 1}`, { [CLIENT_ADDRESS_HEADER]: `192.0.2.${i + 101}` }), '203.0.113.50', trusted))
      statuses.push(res.status)
    }
    expect(statuses.at(-1)).toBe(429)
  })
})

describe("app.ts hands Better Auth the server's own answer", () => {
  afterEach(() => {
    vi.doUnmock('../../src/lib/auth')
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('the sign-in route passes the peer, never the headers the client sent', async () => {
    vi.resetModules()
    vi.stubEnv('AUTH_SECRET', 'test-secret-for-auth-origins-0123456789abcdef')
    const seen: Array<string | null> = []
    vi.doMock('../../src/lib/auth', async (original) => {
      const real = await original<typeof import('../../src/lib/auth')>()
      return {
        ...real,
        auth: { ...real.auth, handler: async (req: Request) => { seen.push(req.headers.get(CLIENT_ADDRESS_HEADER)); return new Response('{}', { status: 401 }) } },
      }
    })
    const { app } = await import('../../src/app')
    const env = { incoming: { socket: { remoteAddress: '203.0.113.50' } } }
    await app.request(attempt('192.0.2.1', { [CLIENT_ADDRESS_HEADER]: '192.0.2.9' }), undefined, env)
    await app.request(new Request('http://127.0.0.1:3001/api/auth/get-session', { headers: { 'x-forwarded-for': '192.0.2.1' } }), undefined, env)
    expect(seen).toEqual(['203.0.113.50', '203.0.113.50'])
  })

  it("Slack's public event receiver is behind a per-address limit too, counted before its body is read", async () => {
    vi.resetModules()
    vi.stubEnv('AUTH_SECRET', 'test-secret-for-auth-origins-0123456789abcdef')
    const { app } = await import('../../src/app')
    const env = { incoming: { socket: { remoteAddress: '203.0.113.60' } } }
    const statuses: number[] = []
    for (let i = 0; i < 61; i++) {
      const res = await app.request(new Request('http://127.0.0.1:3001/api/slack/events/co-none', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }), undefined, env)
      statuses.push(res.status)
    }
    expect(statuses.slice(0, 60).every(s => s !== 429)).toBe(true)
    expect(statuses.at(-1)).toBe(429)
    // Refused before its body is read.
    const { endlessBody } = await import('../helpers/endless-body')
    const { body, pulled } = endlessBody(4 * 1024 * 1024)
    const refused = await app.request(new Request('http://127.0.0.1:3001/api/slack/events/co-none', { method: 'POST', body, duplex: 'half' } as RequestInit), undefined, env)
    expect(refused.status).toBe(429)
    expect(pulled()).toBeLessThan(1024 * 1024)
    // Another company's events from the same (Slack's) address are not held back by this one's failures.
    expect((await app.request(new Request('http://127.0.0.1:3001/api/slack/events/co-other', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }), undefined, env)).status).not.toBe(429)
  })
})
