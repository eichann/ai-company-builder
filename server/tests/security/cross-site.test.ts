/**
 * Security Test: a change sent with the sign-in cookie from a page sign-in does not trust is refused
 * before any route (audit 2026-12-05 中2, server.md "Requests from another page").
 *
 * The session cookie is SameSite=Lax, so a page on another subdomain of the same site gets it sent with
 * a form post, and a `text/plain` form body reaches a route as JSON. Browsers name the page (`Origin`).
 * - Refused (403, the route never runs): POST / PUT / PATCH / DELETE with a cookie and an Origin outside
 *   the trusted list, `null` (a sandboxed frame) included.
 * - Let through: reads; no cookie (the relay's token, webhooks' signatures); no Origin (the desktop app's
 *   main process, git, Slack); a trusted Origin (the admin console, the app).
 */
import { describe, it, expect, vi, beforeAll } from 'vitest'

const seen = vi.hoisted(() => ({ routeCalls: 0 }))

vi.mock('../../src/lib/auth', async () => {
  const Database = (await import('better-sqlite3')).default
  const { join } = await import('path')
  return {
    authDb: new Database(join(process.env.DATA_DIR!, 'auth.sqlite')),
    getUserFromRequest: vi.fn().mockImplementation(async (req: Request) => {
      seen.routeCalls++
      return req.headers.get('cookie') ? { id: 'cs-user', email: 'cs-user@example.com', name: 'cs', image: null, emailVerified: true } : null
    }),
    getUsersByIds: vi.fn().mockImplementation(() => new Map()),
    auth: {
      handler: vi.fn().mockImplementation(async () => new Response('{}', { status: 200 })),
      api: { getSession: vi.fn().mockResolvedValue(null) },
    },
  }
})

import { crossSiteRefused } from '../../src/lib/auth-settings'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let trusted: any

beforeAll(async () => {
  const { initDatabase } = await import('../../src/db')
  initDatabase()
  app = (await import('../../src/app')).app
  trusted = (await import('../../src/lib/auth-settings')).serverAuthSettings().trustedOrigins
})

const COOKIE = 'better-auth.session_token=fake'

async function send(method: string, headers: Record<string, string>) {
  seen.routeCalls = 0
  // A company that does not exist: the route's guard asks for the session (counted), then answers 404.
  const path = method === 'GET' ? '/api/companies/cs-none/departments' : '/api/companies/cs-none/departments/reorder'
  const res: Response = await app.request(`http://acb.test${path}`, {
    method,
    headers: { 'content-type': 'text/plain', ...headers },
    ...(method === 'GET' ? {} : { body: JSON.stringify({ items: [] }) }),
  })
  return { status: res.status, body: await res.json().catch(() => null), reachedRoute: seen.routeCalls > 0 }
}

describe('a change from another page', () => {
  it('is refused before the route with a cookie and an untrusted Origin (also null), for every changing method', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      for (const origin of ['https://evil.example.com', 'null', 'https://sub.acb.example.com']) {
        const r = await send(method, { cookie: COOKIE, origin })
        expect({ method, origin, status: r.status, code: r.body?.code, reachedRoute: r.reachedRoute })
          .toEqual({ method, origin, status: 403, code: 'CROSS_SITE_REFUSED', reachedRoute: false })
      }
    }
  })

  it('reaches the route from a trusted page, without an Origin, without a cookie, and for reads', async () => {
    expect(trusted).toContain('app://')
    for (const headers of [
      { cookie: COOKIE, origin: 'app://' },
      { cookie: COOKIE, origin: trusted.find((o: string) => o.startsWith('http')) },
      { cookie: COOKIE },
      { origin: 'https://evil.example.com' },
    ]) {
      const r = await send('POST', headers)
      expect(r.body?.code, JSON.stringify(headers)).not.toBe('CROSS_SITE_REFUSED')
      expect(r.reachedRoute, JSON.stringify(headers)).toBe(true)
    }
    const read = await send('GET', { cookie: COOKIE, origin: 'https://evil.example.com' })
    expect(read.reachedRoute).toBe(true)
  })
})

describe('crossSiteRefused', () => {
  const list = ['https://acb.example.com', 'app://']
  it('decides by method, cookie and Origin only', () => {
    expect(crossSiteRefused({ method: 'post', origin: 'https://evil.example', cookie: 'a=b' }, list)).toBe(true)
    expect(crossSiteRefused({ method: 'POST', origin: 'https://acb.example.com', cookie: 'a=b' }, list)).toBe(false)
    expect(crossSiteRefused({ method: 'HEAD', origin: 'https://evil.example', cookie: 'a=b' }, list)).toBe(false)
    expect(crossSiteRefused({ method: 'OPTIONS', origin: 'https://evil.example', cookie: 'a=b' }, list)).toBe(false)
    expect(crossSiteRefused({ method: 'POST', origin: 'https://evil.example', cookie: '' }, list)).toBe(false)
    expect(crossSiteRefused({ method: 'POST', origin: undefined, cookie: 'a=b' }, list)).toBe(false)
    // an origin that only starts like a trusted one is not it
    expect(crossSiteRefused({ method: 'POST', origin: 'https://acb.example.com.evil.example', cookie: 'a=b' }, list)).toBe(true)
  })
})
