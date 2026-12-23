/**
 * 「まとめて整える」's sites (design memo 12-23 PR 11, `agentBrowser.addSites`, a caller inside the server only). Guards (each
 * mutation-checked):
 * - owners / admins only; all the given sites in one transaction, or nothing;
 * - added, or raised to the level asked — never lowered, never removed, another site and the company's mode untouched;
 * - the setting changed since the caller read it (`settingsFingerprint`) → refused, nothing written;
 * - a new host another site's 「詳しい設定」 names → refused (registering it would take it out of that site's setting);
 * - one history line naming the run; nothing to do → no line.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'

const currentUser = vi.hoisted(() => ({ id: 'as-owner' as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: `Name ${id}` }]))),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

import { Hono } from 'hono'
import { db, initDatabase } from '../../src/db'
import { agentBrowserRoute } from '../../src/routes/agent-browser'
import { services } from '../../src/composition'

const app = new Hono()
app.route('/api/companies/:companyId', agentBrowserRoute)
const CO = 'as-co'
const BASE = `/api/companies/${CO}`
const ts = () => new Date().toISOString()
const owner = { companyId: CO, userId: 'as-owner', role: 'owner' as const }
const member = { companyId: CO, userId: 'as-member', role: 'member' as const }
const SHOP = 'shop.example.com'
const DESK = 'desk.example.com'
const NEW = 'apply.example.org'
const HELPER = 'check.example.org'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
async function call(method: string, path: string, body?: unknown) {
  currentUser.id = owner.userId
  const res = await app.request(`${BASE}${path}`, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, json: (await res.json().catch(() => null)) as Json }
}
const settings = async () => (await call('GET', '/agent-browser')).json.data
const fp = () => services.agentBrowser.settingsFingerprint(CO)
const code = (r: Json) => (r.ok ? 'ok' : r.body.code ?? r.kind)

beforeAll(async () => {
  initDatabase()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, owner.userId, ts(), ts())
  for (const [u, r] of [[owner.userId, 'owner'], [member.userId, 'member']]) db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts(), ts())
  expect((await call('PUT', '/agent-browser', { mode: 'off', sites: [{ host: SHOP, level: 'delete', assetHosts: ['img.example.net'] }, { host: DESK, level: 'read', assetHosts: [] }] })).status).toBe(200)
  expect((await call('PUT', '/agent-browser/site-parts', { host: SHOP, assetHosts: [], scriptHosts: [], loginHelpers: [{ host: HELPER, pathPrefix: '/challenge/api/', frame: true, post: true }] })).status).toBe(200)
})

describe('agentBrowser.addSites', () => {
  it('adds and raises in one change named by its run; never lowers, never touches another site or the mode', async () => {
    expect(code(services.agentBrowser.addSites(member, { sites: [{ host: NEW, level: 'write' }], expected: fp() }))).toBe('forbidden')
    const r = services.agentBrowser.addSites(owner, { sites: [{ host: NEW, level: 'write' }, { host: DESK, level: 'write' }, { host: SHOP, level: 'read' }], expected: fp(), run: 'run-1' })
    expect(r).toMatchObject({ ok: true, value: { changed: true } })
    const s = await settings()
    expect(s.settings).toEqual({ mode: 'off', sites: [
      { host: SHOP, level: 'delete', assetHosts: ['img.example.net'] }, { host: DESK, level: 'write', assetHosts: [] }, { host: NEW, level: 'write', assetHosts: [] },
    ] })
    expect(s.history[0].change).toMatchObject({ target: 'company', run: 'run-1' })
    const lines = s.history.length
    // Nothing to do: no change, no line.
    expect(services.agentBrowser.addSites(owner, { sites: [{ host: NEW, level: 'read' }], expected: fp() })).toMatchObject({ ok: true, value: { changed: false } })
    expect((await settings()).history).toHaveLength(lines)
  })

  it('a setting changed since it was read, or a new host another site\'s 「詳しい設定」 names: refused, nothing written', async () => {
    const read = fp()
    expect((await call('PUT', '/agent-browser', { ...(await settings()).settings, mode: 'on' })).status).toBe(200)
    const before = (await settings()).settings
    expect(code(services.agentBrowser.addSites(owner, { sites: [{ host: 'other.example.org', level: 'read' }], expected: read }))).toBe('AGENT_BROWSER_CHANGED')
    expect(code(services.agentBrowser.addSites(owner, { sites: [{ host: 'other.example.org', level: 'read' }, { host: HELPER, level: 'read' }], expected: fp() }))).toBe('AGENT_BROWSER_SITE_LENT')
    expect((await settings()).settings).toEqual(before)
  })

  it('a removed site\'s kept 「詳しい設定」 lends nothing, but comes back with it only by the admin\'s own hand', async () => {
    const now = (await settings()).settings
    expect((await call('PUT', '/agent-browser', { ...now, sites: now.sites.filter((s: Json) => s.host !== SHOP) })).status).toBe(200)
    // Re-adding the removed site would revive its old login helpers unseen: refused.
    expect(code(services.agentBrowser.addSites(owner, { sites: [{ host: SHOP, level: 'read' }], expected: fp() }))).toBe('AGENT_BROWSER_SITE_HAS_OLD_SETTING')
    expect(services.agentBrowser.addSites(owner, { sites: [{ host: HELPER, level: 'read' }], expected: fp() })).toMatchObject({ ok: true, value: { changed: true } })
  })

  it('never above 変えてよい, never a host spelled otherwise than stored, never a site\'s own parts host: refused, nothing written', async () => {
    const now = (await settings()).settings
    expect((await call('PUT', '/agent-browser', { ...now, sites: now.sites.map((s: Json) => (s.host === DESK ? { ...s, assetHosts: ['cdn.example.net'] } : s)) })).status).toBe(200)
    const before = (await settings()).settings
    for (const sites of [[{ host: 'x.example.org', level: 'delete' as const }], [{ host: 'Apply2.Example.org', level: 'read' as const }], [{ host: 'apply2.example.org.', level: 'read' as const }]]) {
      expect(code(services.agentBrowser.addSites(owner, { sites, expected: fp() })), JSON.stringify(sites)).toBe('bad-request')
    }
    expect(code(services.agentBrowser.addSites(owner, { sites: [{ host: DESK, level: 'delete' }], expected: fp() }))).toBe('bad-request')
    expect(code(services.agentBrowser.addSites(owner, { sites: [{ host: 'cdn.example.net', level: 'read' }], expected: fp() }))).toBe('AGENT_BROWSER_SITE_LENT')
    expect((await settings()).settings).toEqual(before)
  })
})
