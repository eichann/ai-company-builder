/**
 * Integration Test: a registered domain's sign-in providers (「ログインの時に移る先」, shared/core/browser-sign-ins.ts) on
 * the real routes and database: only owners / admins set them; a domain not registered, a registered domain, one of the
 * domain's parts hosts or login helpers, or a host not in its exact spelling is refused; they reach the members' apps as
 * a field of their own (`browserSignIns`), never inside `browserParts` (whose shape released apps validate strictly);
 * a save of the parts never erases them; another company's never reach this company. Fictional hosts only.
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { vi } from 'vitest'

const currentUser = vi.hoisted(() => ({ id: 'si-owner' as string | null }))

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id
      ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true }
      : null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) =>
    new Map(ids.map(id => [id, { email: `${id}@example.com`, name: `Name ${id}` }]))),
  auth: {
    handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })),
    api: { getSession: vi.fn().mockResolvedValue(null) },
  },
}))

import { Hono } from 'hono'
import { db, initDatabase } from '../../src/db'
import { agentBrowserRoute } from '../../src/routes/agent-browser'
import { agentSandboxRoute } from '../../src/routes/agent-sandbox'

const app = new Hono()
app.route('/api/companies/:companyId', agentSandboxRoute)
app.route('/api/companies/:companyId', agentBrowserRoute)

const CO = 'si-co'
const OTHER = 'si-other'
const BASE = `/api/companies/${CO}`
const OTHER_BASE = `/api/companies/${OTHER}`
const ts = () => new Date().toISOString()

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
async function call(user: string | null, method: string, path: string, body?: unknown) {
  currentUser.id = user
  const res = await app.request(path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const json: Json = await res.json().catch(() => null)
  return { status: res.status, json }
}
const policyOf = async (user: string, base = BASE) => (await call(user, 'GET', `${base}/me/agent-policy`)).json.data

const SHOP = 'shop.example.com'
const DESK = 'desk.example.com'
const setting = (sites: string[], mode = 'on') => ({ mode, sites: sites.map(host => ({ host, level: 'write', assetHosts: [] })) })
const parts = () => ({ host: SHOP, assetHosts: ['img.example.net'], scriptHosts: [], loginHelpers: [{ host: 'check.example.org', pathPrefix: '/c/', frame: true, post: false }] })
const idp = (over: Record<string, unknown> = {}) => ({ host: SHOP, providers: [{ host: 'login.idp.example', pathPrefixes: ['/'] }, { host: 'mfa.idp.example', pathPrefixes: ['/verify/', '/push/'] }], ...over })
const put = (user: string, body: unknown, base = BASE) => call(user, 'PUT', `${base}/agent-browser/sign-ins`, body)

beforeAll(async () => {
  initDatabase()
  for (const [id, owner] of [[CO, 'si-owner'], [OTHER, 'si-other-owner']]) {
    db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, id, owner, ts(), ts())
  }
  const members: Array<[string, string, string]> = [
    ['si-owner', CO, 'owner'], ['si-admin', CO, 'admin'], ['si-member', CO, 'member'],
    ['si-other-owner', OTHER, 'owner'], ['si-other-member', OTHER, 'member'],
  ]
  for (const [u, c, r] of members) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, c, r, ts(), ts())
  }
  expect((await call('si-owner', 'PUT', `${BASE}/agent-browser`, setting([SHOP, DESK]))).status).toBe(200)
  expect((await call('si-other-owner', 'PUT', `${OTHER_BASE}/agent-browser`, setting([DESK]))).status).toBe(200)
  expect((await call('si-owner', 'PUT', `${BASE}/agent-browser/site-parts`, parts())).status).toBe(200)
})

describe('a registered domain\'s sign-in providers', () => {
  it('only owners and admins set them; a member\'s or a stranger\'s attempt saves nothing', async () => {
    expect((await put('si-member', idp())).status).toBe(403)
    expect((await call(null, 'PUT', `${BASE}/agent-browser/sign-ins`, idp())).status).toBe(401)
    expect((await put('si-other-owner', idp())).status).toBe(404)
    expect((await policyOf('si-member')).browserSignIns).toBeUndefined()
    expect((await call('si-owner', 'GET', `${BASE}/agent-browser`)).json.data.signIns).toEqual([])
  })

  it('refuses a domain not registered, a registered domain, the domain\'s parts hosts and login helpers, and bad hosts or paths', async () => {
    expect((await put('si-admin', idp({ host: 'unknown.example.com' }))).status).toBe(404)
    const one = (host: string, pathPrefixes: unknown = ['/']) => idp({ providers: [{ host, pathPrefixes }] })
    // A registered domain has its own rule (the site's); one host, one rule: never a parts host or a login helper too.
    for (const host of [DESK, SHOP, 'img.example.net', 'check.example.org']) expect((await put('si-admin', one(host))).status, host).toBe(400)
    for (const bad of ['*.idp.example', 'LOGIN.idp.example', 'https://login.idp.example', 'localhost', '10.0.0.1', 'login.idp.example/x']) {
      expect((await put('si-admin', one(bad))).status, bad).toBe(400)
    }
    for (const path of [[], ['login/'], ['/login'], ['/../x/'], ['/a%2f/'], ['/a?b/'], ['/a/', '/a/'], ['/a/', '/b/', '/c/', '/d/', '/e/']]) {
      expect((await put('si-admin', one('login.idp.example', path))).status, JSON.stringify(path)).toBe(400)
    }
    expect((await put('si-admin', idp({ providers: [{ host: 'a.idp.example', pathPrefixes: ['/'] }, { host: 'a.idp.example', pathPrefixes: ['/x/'] }] }))).status).toBe(400)
    const five = ['a', 'b', 'c', 'd', 'e'].map(x => ({ host: `${x}.idp.example`, pathPrefixes: ['/'] }))
    expect((await put('si-admin', idp({ providers: five }))).status).toBe(400)
    expect((await put('si-admin', { ...idp(), extra: true })).status).toBe(400)
    expect((await put('si-admin', idp({ providers: [{ host: 'login.idp.example', pathPrefix: '/' }] }))).status).toBe(400)
    expect((await policyOf('si-member')).browserSignIns).toBeUndefined()
  })

  it('saved, they reach the members as a field of their own; the parts released apps validate keep their shape', async () => {
    const before = await policyOf('si-member')
    const saved = await put('si-admin', idp())
    expect(saved.status).toBe(200)
    expect(saved.json.data.signIns).toEqual([idp()])
    expect(saved.json.data.history[0].change).toEqual({ target: 'sign-ins', host: SHOP, before: null, after: idp() })
    const after = await policyOf('si-member')
    expect(after.browserSignIns).toEqual([idp()])
    expect(after.browserParts).toEqual(before.browserParts)
    expect(Object.keys(after.browserParts[0]).sort()).toEqual(['assetHosts', 'host', 'loginHelpers', 'scriptHosts'])
    expect(after.browser).toEqual(before.browser)
    expect(after.version).not.toBe(before.version)
    // Saving the same again records nothing.
    const again = await put('si-owner', idp())
    expect(again.json.data.history[0].id).toBe(saved.json.data.history[0].id)
  })

  it('a save of the parts (as an older console makes it) never erases them', async () => {
    expect((await call('si-owner', 'PUT', `${BASE}/agent-browser/site-parts`, { ...parts(), assetHosts: ['img2.example.net'] })).status).toBe(200)
    expect((await call('si-owner', 'PUT', `${BASE}/agent-browser/site-parts`, { host: SHOP, useAppDefault: true })).status).toBe(200)
    expect((await policyOf('si-member')).browserSignIns).toEqual([idp()])
    expect((await call('si-owner', 'PUT', `${BASE}/agent-browser/site-parts`, parts())).status).toBe(200)
  })

  it('a provider host that became a registered domain or one of the domain\'s parts is taken out; the rest stays', async () => {
    expect((await call('si-owner', 'PUT', `${BASE}/agent-browser/site-parts`, { ...parts(), assetHosts: ['img.example.net', 'mfa.idp.example'] })).status).toBe(200)
    expect((await policyOf('si-member')).browserSignIns).toEqual([idp({ providers: [idp().providers[0]] })])
    expect((await call('si-owner', 'PUT', `${BASE}/agent-browser/site-parts`, parts())).status).toBe(200)
    expect((await call('si-owner', 'PUT', `${BASE}/agent-browser`, setting([SHOP, DESK, 'login.idp.example']))).status).toBe(200)
    expect((await policyOf('si-member')).browserSignIns).toEqual([idp({ providers: [idp().providers[1]] })])
    expect((await call('si-owner', 'PUT', `${BASE}/agent-browser`, setting([SHOP, DESK]))).status).toBe(200)
    expect((await policyOf('si-member')).browserSignIns).toEqual([idp()])
  })

  it('a save of what applies replaces what was stored: a provider taken out never comes back on its own', async () => {
    // mfa is taken out (now a parts host); the admin saves what they see (login only).
    expect((await call('si-owner', 'PUT', `${BASE}/agent-browser/site-parts`, { ...parts(), assetHosts: ['img.example.net', 'mfa.idp.example'] })).status).toBe(200)
    const onlyLogin = idp({ providers: [idp().providers[0]] })
    const saved = await put('si-owner', onlyLogin)
    expect(saved.status).toBe(200)
    // The parts change back: mfa does not return.
    expect((await call('si-owner', 'PUT', `${BASE}/agent-browser/site-parts`, parts())).status).toBe(200)
    expect((await policyOf('si-member')).browserSignIns).toEqual([onlyLogin])
    // Everything taken out, then saved with none: the stored row goes too, and the change is recorded.
    expect((await call('si-owner', 'PUT', `${BASE}/agent-browser`, setting([SHOP, DESK, 'login.idp.example']))).status).toBe(200)
    expect((await policyOf('si-member')).browserSignIns).toBeUndefined()
    const cleared = await put('si-owner', idp({ providers: [] }))
    expect(cleared.status).toBe(200)
    expect(cleared.json.data.history[0].change).toEqual({ target: 'sign-ins', host: SHOP, before: null, after: null })
    expect((await call('si-owner', 'PUT', `${BASE}/agent-browser`, setting([SHOP, DESK]))).status).toBe(200)
    expect((await policyOf('si-member')).browserSignIns).toBeUndefined()
    expect((await put('si-owner', idp())).status).toBe(200)
  })

  it('only while the member\'s browser part is on; another company\'s never reach this company', async () => {
    expect((await call('si-owner', 'PUT', `${BASE}/agent-browser/overrides/si-member`, { mode: 'off' })).status).toBe(200)
    expect((await policyOf('si-member')).browserSignIns).toBeUndefined()
    expect((await call('si-owner', 'PUT', `${BASE}/agent-browser/overrides/si-member`, { mode: null })).status).toBe(200)
    const theirs = { host: DESK, providers: [{ host: 'other.idp.example', pathPrefixes: ['/'] }] }
    expect((await put('si-other-owner', theirs, OTHER_BASE)).status).toBe(200)
    expect((await policyOf('si-member')).browserSignIns).toEqual([idp()])
    expect((await policyOf('si-other-member', OTHER_BASE)).browserSignIns).toEqual([theirs])
  })

  it('saved with none, they are removed and recorded', async () => {
    const removed = await put('si-owner', idp({ providers: [] }))
    expect(removed.status).toBe(200)
    expect(removed.json.data.signIns).toEqual([])
    expect(removed.json.data.history[0].change).toEqual({ target: 'sign-ins', host: SHOP, before: idp(), after: null })
    expect((await policyOf('si-member')).browserSignIns).toBeUndefined()
  })
})
