/**
 * Integration Test: the minimum app version (server.md "The minimum app version").
 *
 * With `MIN_APP_VERSION` set, a request that carries `X-ACB-Client-Version` (every request of the desktop app: its
 * API calls, its AI's record-token calls, its git) and is older than the minimum — or whose version does not parse —
 * is refused at the entrance (`routes/app-version-gate.ts`) with 426 `APP_UPDATE_REQUIRED` and
 * 「アプリを新しくしてください」, before any route runs. A request without the header (the admin console in a browser,
 * an outside service's webhook or OAuth callback, a Skill's tool on the key broker's relay) is never judged.
 *
 * Inventory: routes are read from the real application (src/app.ts). Every route under /api is gated except those
 * listed in NOT_GATED with their reason; a route outside /api is listed in NOT_APP. A new route is covered the day it
 * is added, and a listed route that no longer exists fails until removed.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/auth', async () => {
  const Database = (await import('better-sqlite3')).default
  const { join } = await import('path')
  return {
    authDb: new Database(join(process.env.DATA_DIR!, 'auth.sqlite')),
    getUserFromRequest: vi.fn().mockResolvedValue(null),
    getUsersByIds: vi.fn().mockReturnValue(new Map()),
    auth: {
      handler: vi.fn().mockImplementation(async () => new Response('{}', { status: 200 })),
      api: { getSession: vi.fn().mockResolvedValue(null) },
    },
  }
})

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

/** `<METHOD> <route>` under /api that an app older than the minimum still reaches → why. */
const NOT_GATED: Record<string, string> = {
  'GET /api/config': 'the app checks the server address with it; it answers no member data',
  'GET /api/me': 'keeps an old app signed in, so it reaches its company list, which shows the refusal\'s words',
  'GET /api/auth/**': 'sign-in and sign-out: an old app can sign in (and then sees the refusal) or sign out',
  'POST /api/auth/**': 'sign-in and sign-out: an old app can sign in (and then sees the refusal) or sign out',
  'GET /api/companies/:companyId/me/events': 'the push channel: a running old app must still hear an emergency stop',
  'GET /api/companies/:companyId/me/agent-policy': 'the AI policy an emergency stop changes: an old app still applies it',
}

/** `<METHOD> <route>` outside /api → why the gate is not there. */
const NOT_APP: Record<string, string> = {
  'GET /': 'the health check (no member data, no app call)',
  'GET /manual': 'the user manual: pages read in a browser or the app\'s document view, the same for every version',
  'GET /manual/*': 'the user manual: pages read in a browser or the app\'s document view, the same for every version',
  'GET /manual-admin': 'the administrator guide: read in a browser',
  'GET /manual-admin/*': 'the administrator guide: read in a browser',
}

const OLD = '0.7.6+95346af.20261203000000'
const NEW = '0.8.0+95346af.20261212000000'

let app: typeof import('../../src/app').app

beforeAll(async () => {
  (await import('../../src/db')).initDatabase()
  app = (await import('../../src/app')).app
  process.env.MIN_APP_VERSION = '0.8.0'
})

afterAll(() => {
  delete process.env.MIN_APP_VERSION
})

function routes(): string[] {
  const keys = new Set<string>()
  for (const r of app.routes as Array<{ method: string; path: string }>) {
    if (r.method !== 'ALL') keys.add(`${r.method} ${r.path}`)
  }
  return [...keys].sort()
}

/** A concrete URL for a route pattern: every parameter and wildcard filled. */
function urlOf(path: string): string {
  return path
    .replace(/:[A-Za-z0-9_]+(\{[^}]*\})?\??/g, 'x')
    .replace(/\*\*/g, 'x/y')
    .replace(/\*/g, 'x')
}

async function call(route: string, version?: string): Promise<Response> {
  const [method, path] = route.split(' ')
  const headers: Record<string, string> = {}
  if (version !== undefined) headers['X-ACB-Client-Version'] = version
  return app.request(urlOf(path), { method, headers })
}

describe('the minimum app version at the entrance', () => {
  it('every route is either gated, listed as not gated, or outside /api', () => {
    const all = routes()
    expect(all.length).toBeGreaterThan(90)
    const stale = [...Object.keys(NOT_GATED), ...Object.keys(NOT_APP)].filter(k => !all.includes(k))
    expect(stale, 'listed routes that no longer exist').toEqual([])
    const outside = all.filter(k => !k.split(' ')[1].startsWith('/api/') && !(k in NOT_APP))
    expect(outside, 'routes outside /api not in NOT_APP').toEqual([])
  })

  it('an app older than the minimum is refused on every app-facing route, before the route runs', async () => {
    const wrong: string[] = []
    for (const route of routes()) {
      if (route in NOT_GATED || route in NOT_APP) continue
      const res = await call(route, OLD)
      if (res.status !== 426) { wrong.push(`${route} → ${res.status}`); continue }
      if (route.split(' ')[1].startsWith('/api/git-http/')) {
        // git prints a text/plain error body as "remote: …".
        expect(res.headers.get('content-type'), route).toMatch(/^text\/plain/)
        expect(await res.text(), route).toContain('アプリを新しくしてください')
      } else {
        const body = await res.json() as { success: boolean; code: string; error: string; minVersion: string }
        if (body.code !== 'APP_UPDATE_REQUIRED' || body.success !== false || body.minVersion !== '0.8.0' || !body.error.includes('アプリを新しくしてください')) {
          wrong.push(`${route} → ${JSON.stringify(body)}`)
        }
      }
    }
    expect(wrong).toEqual([])
  })

  it('the routes listed as not gated answer an old app exactly as they answer anyone', async () => {
    for (const route of Object.keys(NOT_GATED)) {
      const plain = await call(route)
      const old = await call(route, OLD)
      expect(old.status, route).toBe(plain.status)
      expect(await old.text(), route).toBe(await plain.text())
    }
    // The emergency stop's delivery reaches its own sign-in check (not a 404 or a 500).
    expect((await call('GET /api/companies/:companyId/me/events', OLD)).status).toBe(401)
    expect((await call('GET /api/companies/:companyId/me/agent-policy', OLD)).status).toBe(401)
  })

  it('an unparsable version is refused like an old one', async () => {
    for (const v of ['', 'garbage', '0.8']) {
      const res = await call('GET /api/companies', v)
      expect(res.status, v).toBe(426)
    }
  })

  it('the minimum or a newer app, and a request without the header, reach the route', async () => {
    expect((await call('GET /api/companies', NEW)).status).toBe(401)
    expect((await call('GET /api/companies', '0.8.0-dev+95346af.20261212000000')).status).toBe(401)
    expect((await call('GET /api/companies')).status).toBe(401)
    expect((await call('POST /api/records-ai/query')).status).not.toBe(426)
  })

  it('no minimum set: nothing is refused', async () => {
    delete process.env.MIN_APP_VERSION
    try {
      expect((await call('GET /api/companies', OLD)).status).toBe(401)
      expect((await call('GET /api/companies', 'garbage')).status).toBe(401)
    } finally {
      process.env.MIN_APP_VERSION = '0.8.0'
    }
  })

  it('the refusal carries where to get the app when the server knows it', async () => {
    process.env.APP_DOWNLOAD_URL = 'https://example.com/ACB.dmg'
    try {
      const body = await (await call('GET /api/companies', OLD)).json() as { appDownloadUrl: string | null }
      expect(body.appDownloadUrl).toBe('https://example.com/ACB.dmg')
    } finally {
      delete process.env.APP_DOWNLOAD_URL
    }
  })
})
