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
  'GET /m': 'the phone page (routes/phone.ts): read in a phone\'s browser, never by the app',
  'GET /m/*': 'the phone page\'s files: read in a phone\'s browser, never by the app',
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

async function call(route: string, version?: string, extra: Record<string, string> = {}): Promise<Response> {
  const [method, path] = route.split(' ')
  const headers: Record<string, string> = { ...extra }
  if (version !== undefined) headers['X-ACB-Client-Version'] = version
  return app.request(urlOf(path), { method, headers })
}

/**
 * An app from before the version header (before 15a4a52a9, 2026-10-21): its API calls are Node's fetch from the main
 * process with the session cookie, its git is git with the session token as Basic auth — and no version.
 */
const PRE_HEADER_API = { 'User-Agent': 'node', Cookie: 'better-auth.session_token=abc.def' }
const PRE_HEADER_GIT = { 'User-Agent': 'git/2.39.5', Authorization: `Basic ${Buffer.from('x:token').toString('base64')}` }
const preHeader = (route: string) => (route.split(' ')[1].startsWith('/api/git-http/') ? PRE_HEADER_GIT : PRE_HEADER_API)

/** `<METHOD> <route>` the app never calls: without a version header a request there is not judged as an app. */
const OUTSIDE_CALLERS: Record<string, string> = {
  'POST /api/webhooks/:endpointId': 'an outside service\'s event (Standard Webhooks)',
  'GET /api/oauth/:provider/callback': 'the provider sends the member\'s browser back',
}
/** Every route under this prefix is the key broker's relay: a Skill's tool, a child process with its own token. */
const RELAY_PREFIX = '/api/broker/'

/** A refusal of an app older than the minimum, whatever the route. */
async function refusedAsOld(route: string, res: Response): Promise<string | null> {
  if (res.status !== 426) return `${route} → ${res.status}`
  if (route.split(' ')[1].startsWith('/api/git-http/')) {
    if (!(res.headers.get('content-type') ?? '').startsWith('text/plain')) return `${route} → not text/plain`
    return (await res.text()).includes('アプリを新しくしてください') ? null : `${route} → no words`
  }
  const body = await res.json() as { success: boolean; code: string; error: string; minVersion: string }
  return body.code === 'APP_UPDATE_REQUIRED' && body.success === false && body.minVersion === '0.8.0' && body.error.includes('アプリを新しくしてください')
    ? null
    : `${route} → ${JSON.stringify(body)}`
}

describe('the minimum app version at the entrance', () => {
  it('every route is either gated, listed as not gated, or outside /api', () => {
    const all = routes()
    expect(all.length).toBeGreaterThan(90)
    const stale = [...Object.keys(NOT_GATED), ...Object.keys(NOT_APP), ...Object.keys(OUTSIDE_CALLERS)].filter(k => !all.includes(k))
    expect(stale, 'listed routes that no longer exist').toEqual([])
    expect(all.some(k => k.split(' ')[1].startsWith(RELAY_PREFIX)), 'the relay is still there').toBe(true)
    const outside = all.filter(k => !k.split(' ')[1].startsWith('/api/') && !(k in NOT_APP))
    expect(outside, 'routes outside /api not in NOT_APP').toEqual([])
  })

  it('an app older than the minimum is refused on every app-facing route, before the route runs', async () => {
    const wrong: string[] = []
    for (const route of routes()) {
      if (route in NOT_GATED || route in NOT_APP) continue
      const problem = await refusedAsOld(route, await call(route, OLD))
      if (problem) wrong.push(problem)
    }
    expect(wrong).toEqual([])
  })

  it('an app from before the version header is refused on every route the app calls, as an old one', async () => {
    const wrong: string[] = []
    for (const route of routes()) {
      if (route in NOT_GATED || route in NOT_APP || route in OUTSIDE_CALLERS || route.split(' ')[1].startsWith(RELAY_PREFIX)) continue
      const problem = await refusedAsOld(route, await call(route, undefined, preHeader(route)))
      if (problem) wrong.push(problem)
    }
    expect(wrong).toEqual([])
  })

  it('nothing else is taken for an app without its version: a browser, an outside service, the relay, a request without a session', async () => {
    const browser = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
    // The admin console in a browser, with its session.
    expect((await call('GET /api/companies', undefined, { 'User-Agent': browser, Cookie: PRE_HEADER_API.Cookie })).status).toBe(401)
    expect((await call('GET /api/companies', undefined, { 'User-Agent': browser, Cookie: '__Secure-better-auth.session_token=abc.def' })).status).toBe(401)
    // Node's fetch without a session (a script, an outside service), and a session from another client (curl).
    expect((await call('GET /api/companies', undefined, { 'User-Agent': 'node' })).status).toBe(401)
    expect((await call('GET /api/companies', undefined, { 'User-Agent': 'curl/8.7.1', Cookie: PRE_HEADER_API.Cookie })).status).toBe(401)
    // git without credentials (the first round of a clone asks for them).
    expect((await call('GET /api/git-http/*', undefined, { 'User-Agent': 'git/2.39.5' })).status).not.toBe(426)
    // Routes the app never calls, even in the app's shape.
    for (const route of Object.keys(OUTSIDE_CALLERS)) {
      expect((await call(route, undefined, PRE_HEADER_API)).status, route).not.toBe(426)
    }
    for (const route of routes().filter(k => k.split(' ')[1].startsWith(RELAY_PREFIX))) {
      expect((await call(route, undefined, PRE_HEADER_API)).status, route).not.toBe(426)
    }
    // The production cookie name is the app's too, and so is older Node's fetch (`undici`).
    expect((await call('GET /api/companies', undefined, { 'User-Agent': 'node', Cookie: '__Secure-better-auth.session_token=abc.def' })).status).toBe(426)
    expect((await call('GET /api/companies', undefined, { 'User-Agent': 'undici', Cookie: PRE_HEADER_API.Cookie })).status).toBe(426)
  })

  it('a current app speaks the same way and is answered by its version, never by its shape', async () => {
    expect((await call('GET /api/companies', NEW, PRE_HEADER_API)).status).toBe(401)
    expect((await call('GET /api/git-http/*', NEW, PRE_HEADER_GIT)).status).not.toBe(426)
  })

  it('the routes listed as not gated answer an old app exactly as they answer anyone', async () => {
    for (const route of Object.keys(NOT_GATED)) {
      const plain = await call(route)
      const old = await call(route, OLD)
      expect(old.status, route).toBe(plain.status)
      expect(await old.text(), route).toBe(await plain.text())
      const preHeaderAnswer = await call(route, undefined, preHeader(route))
      expect(preHeaderAnswer.status, route).not.toBe(426)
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
