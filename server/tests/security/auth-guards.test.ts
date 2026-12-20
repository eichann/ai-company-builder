/**
 * Security Test: no endpoint answers a request that carries no sign-in.
 *
 * Every handler of every route file in src/routes is called without a session
 * (and without git Basic credentials); each must answer 401. Route files and
 * handlers are discovered at run time, so a new endpoint is covered the day it
 * is added, whichever helper it uses to check the session (getUserFromRequest,
 * a route's own authenticateMember, git-http's Basic auth, …).
 *
 * The only endpoints meant to be reachable without a session are listed in
 * PUBLIC_ENDPOINTS with their reason.
 *
 * Every endpoint also names one of src/routes/guards.ts's guards as its first
 * handler (companyMember, signedIn, fullAccessSomewhereElse, publicRoute, …), so a forgotten check cannot
 * be written (server.md "Route guards").
 */
import { describe, it, expect, vi, beforeAll } from 'vitest'
import { readdirSync } from 'fs'
import { join } from 'path'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: {
    handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })),
    api: { getSession: vi.fn().mockResolvedValue(null) },
  },
}))

import { Hono } from 'hono'
import { guardKind } from '../../src/routes/guards'

const ROUTES_DIR = join(__dirname, '../../src/routes')

/** `<file> <METHOD> <path>` → why it needs no session. */
const PUBLIC_ENDPOINTS: Record<string, string> = {
  'invitations.ts GET /invitations/:token': 'the sign-up page validates an invitation link before an account exists',
  'google-drive.ts GET /': 'the static Google Picker page (google-drive.md): it holds no secret; the pick ticket reaches it only in the URL fragment',
  'google-drive.ts POST /config': 'the Google Picker page in the member\'s browser (google-drive.md): the one-time pick ticket the member\'s app asked for with its session is the proof',
  'google-drive.ts POST /result': 'the Google Picker page in the member\'s browser (google-drive.md): the one-time pick ticket is the proof; only Drive ids, checked for the ticket\'s member',
  'slack-connection.ts POST /events/:companyId': 'Slack sends a company\'s events without an ACB session; the company\'s own signing secret (HMAC of the exact body, 5 minutes) is the proof — anything unsigned answers an empty 401 (slack-connector.md)',
  'webhooks.ts POST /:endpointId': 'an outside service sends its events without an ACB session; the intake\'s own secret (HMAC of the timestamp and the exact body, within the declared window) is the proof — anything unsigned answers an empty 401 (webhooks.md)',
  'oauth.ts GET /:provider/callback': 'the provider (Google, Slack) sends the member\'s browser back without an ACB session; the state (single use, 10 min, found only inside its own company and for that provider) is the proof',
}

/**
 * Endpoints whose guard is `ownCredential`: they check a credential of their own, not an ACB session or a record token,
 * so the answer gate (routes/guards.ts `answerGate`) does not run on them. `<file>` covers every endpoint of the file.
 */
const OWN_CREDENTIAL_NOT_GATED: Record<string, string> = {
  'git-http.ts': 'git over HTTP: the session token in Basic auth, read by the route; a push is judged by the push checker against the rules at its own time, and a fetch streams git\'s own answer',
  'broker-relay.ts': 'the key broker\'s relay token (key-broker.md); the outside answer is relayed as a stream',
  'browser-plans.ts POST /browser-executions/report': 'a browser execution\'s one secret, consumed by the report itself',
  'browser-lines.ts POST /browser-line-executions/report': 'an opened line\'s execution secret, consumed by the report itself',
  'cloud-runner.ts': 'the cloud runner (クラウド実行 Level 1): the deployment\'s runner key, the runner\'s id and a delivery\'s or a run\'s own pass (services/jobs/cloud-runs.ts); no member session is read, and each answer is the run core\'s own for that one run',
}

/** Guards that ask the caller's standing again after their handler (`answerGate`). */
const GATED: ReadonlyArray<string> = ['company', 'signed-in', 'full-access-somewhere', 'record-token']

interface Endpoint { file: string; exported: string; method: string; path: string; app: Hono; guard: ReturnType<typeof guardKind> }

const endpoints: Endpoint[] = []

beforeAll(async () => {
  (await import('../../src/db')).initDatabase()
  for (const file of readdirSync(ROUTES_DIR).filter(f => f.endsWith('.ts')).sort()) {
    const mod = await import(join(ROUTES_DIR, file)) as Record<string, unknown>
    for (const [exported, value] of Object.entries(mod)) {
      if (!(value instanceof Hono)) continue
      const app = new Hono().route('/', value)
      const seen = new Set<string>()
      for (const r of value.routes) {
        if (r.method === 'ALL') continue // middleware
        // `get(path, guard, …, handler)` lists one entry per handler: the first is the guard.
        const key = `${r.method} ${r.path}`
        if (seen.has(key)) continue
        seen.add(key)
        endpoints.push({ file, exported, method: r.method, path: r.path, app, guard: guardKind(r.handler) })
      }
    }
  }
})

/**
 * A concrete URL for a route pattern: each parameter becomes a harmless value.
 * git's advertisement always carries ?service= (a request without it is refused
 * before anything is read, so it would not reach the sign-in check).
 */
function concrete(path: string): string {
  const url = path.replace(/:([A-Za-z_]+)(\{[^}]*\})?/g, (_, name: string) => (name === 'repo' ? 'company-x.git' : `${name}-x`))
  return url.endsWith('/info/refs') ? `${url}?service=git-upload-pack` : url
}

describe('Authentication guards', () => {
  it('finds the endpoints of every route file', () => {
    expect(endpoints.length).toBeGreaterThan(50)
    const files = new Set(endpoints.map(e => e.file))
    for (const file of ['companies.ts', 'departments.ts', 'permissions.ts', 'permission-rules.ts', 'private-folders.ts', 'git-http.ts', 'agent-events.ts']) {
      expect(files, file).toContain(file)
    }
  })

  it('every endpoint answers 401 to a request without a session (except the listed public ones)', async () => {
    const violations: string[] = []
    const publicSeen = new Set<string>()
    for (const e of endpoints) {
      const key = `${e.file} ${e.method} ${e.path}`
      const init: RequestInit = { method: e.method }
      if (e.method !== 'GET' && e.method !== 'HEAD') {
        init.body = '{}'
        init.headers = { 'Content-Type': 'application/json' }
      }
      const res = await e.app.request(concrete(e.path), init)
      if (key in PUBLIC_ENDPOINTS) {
        publicSeen.add(key)
        continue
      }
      if (res.status !== 401) violations.push(`${key} → ${res.status}`)
    }
    expect(violations, `These endpoints answer without a session:\n${violations.join('\n')}`).toEqual([])
    expect([...publicSeen].sort(), 'a listed public endpoint no longer exists: remove it from PUBLIC_ENDPOINTS')
      .toEqual(Object.keys(PUBLIC_ENDPOINTS).sort())
  })

  it('every endpoint starts with a route guard (companyMember, signedIn, publicRoute)', () => {
    const missing: string[] = []
    const wrongPublic: string[] = []
    for (const e of endpoints) {
      const key = `${e.file} ${e.method} ${e.path}`
      if (e.guard === null) missing.push(key)
      else if ((e.guard === 'public') !== (key in PUBLIC_ENDPOINTS)) wrongPublic.push(`${key} (${e.guard})`)
    }
    expect(missing, 'Endpoints without a guard from src/routes/guards.ts as their first handler').toEqual([])
    expect(wrongPublic, 'publicRoute(...) is for exactly the PUBLIC_ENDPOINTS, and they use it').toEqual([])
  })

  it('the administrator guide asks for an owner or admin of some company, not only a session (server.md "The administrator guide")', () => {
    const guide = endpoints.filter(e => e.file === 'manual.ts' && e.exported === 'manualAdminRoute')
    expect(guide.map(e => `${e.method} ${e.path}`).sort()).toEqual(['GET /', 'GET /*'])
    for (const e of guide) expect(e.guard, `${e.method} ${e.path}`).toBe('full-access-somewhere')
  })

  it('every endpoint with a session or a record token runs the answer gate; the others are listed (routes/guards.ts answerGate)', async () => {
    const ungated = endpoints.filter(e => e.guard !== null && !GATED.includes(e.guard) && e.guard !== 'public')
      .map(e => `${e.file} ${e.method} ${e.path}`)
      .filter(key => !(key in OWN_CREDENTIAL_NOT_GATED) && !(key.split(' ')[0] in OWN_CREDENTIAL_NOT_GATED))
    expect(ungated, 'a guard of its own credential: list it with why its answer needs no gate').toEqual([])
    const listed = new Set(endpoints.flatMap(e => [`${e.file} ${e.method} ${e.path}`, e.file]))
    expect(Object.keys(OWN_CREDENTIAL_NOT_GATED).filter(k => !listed.has(k))).toEqual([])
    // Each gated guard of guards.ts asks the gate right after its handler.
    const { readFileSync } = await import('fs')
    const src = readFileSync(join(__dirname, '../../src/routes/guards.ts'), 'utf8')
    for (const kind of GATED) {
      const at = src.indexOf(`tagged('${kind}'`)
      expect(at, kind).toBeGreaterThan(0)
      const body = src.slice(at, src.indexOf('\n  }))', at))
      expect(body, kind).toMatch(/await next\(\)\n(\s*\/\/[^\n]*\n)*\s*await answerGate\(c, /)
    }
    expect([...src.matchAll(/tagged\('([\w-]+)'/g)].map(m => m[1]).sort()).toEqual([...GATED].sort())
  })
})
