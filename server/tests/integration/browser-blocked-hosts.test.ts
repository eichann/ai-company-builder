/**
 * Integration Test: 「外部の読み込み先」 a registered domain's pages tried to load and a member's window refused, on the real
 * routes and database: only a member who may use the domain reports, and only hosts in the core's spelling that are no
 * registered domain; nothing is ever allowed by a report; a domain's waiting list is capped; owners and admins alone list
 * and decide; ［追加する］ goes through the domain's own 「詳しい設定」 save (a program's host also as a script host) and
 * ［追加しない］ is never asked again; a picture host later seen loading a program waits for its own yes; the admins'
 * notice is built when read and gone once nothing waits; another company never sees or decides these. Fictional hosts.
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { vi } from 'vitest'

const currentUser = vi.hoisted(() => ({ id: 'bb-owner' as string | null }))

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
import { services } from '../../src/composition'
import { agentBrowserRoute } from '../../src/routes/agent-browser'
import { agentSandboxRoute } from '../../src/routes/agent-sandbox'
import { browserBlockedHostsRoute } from '../../src/routes/browser-blocked-hosts'
import { browserLinesRoute } from '../../src/routes/browser-lines'
import { BROWSER_SITE_PARTS_LIMITS } from '../../../shared/core/browser-site-parts'
import { BROWSER_BLOCKED_LIMITS } from '../../../shared/core/browser-blocked-hosts'

const app = new Hono()
app.route('/api/companies/:companyId', agentSandboxRoute)
app.route('/api/companies/:companyId', agentBrowserRoute)
app.route('/api/companies/:companyId', browserBlockedHostsRoute)
app.route('/api/companies/:companyId', browserLinesRoute)

const CO = 'bb-co'
const OTHER = 'bb-other'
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

const SHOP = 'shop.example.com'
const DESK = 'desk.example.com'
const QUIET = 'quiet.example.com'
const setting = (sites: string[]) => ({ mode: 'on', sites: sites.map(host => ({ host, level: 'write', assetHosts: [] })) })
const report = (user: string, site: string, found: Array<{ host: string; kind: string }>, base = BASE) =>
  call(user, 'POST', `${base}/agent-browser/blocked-hosts`, { site, found })
const waiting = async (user = 'bb-admin', base = BASE) => (await call(user, 'GET', `${base}/agent-browser/blocked-hosts`))
const kindOf = async (site: string, host: string) => ((await waiting()).json.data.items as Json[]).find(i => i.site === site && i.host === host)?.kind ?? 'part'
const decide = async (user: string, site: string, host: string, add: boolean, base = BASE, kind?: string) =>
  call(user, 'POST', `${base}/agent-browser/blocked-hosts/decide`, { site, host, kind: kind ?? await kindOf(site, host), add })
const partsOf = async (site: string) =>
  ((await call('bb-owner', 'GET', `${BASE}/agent-browser`)).json.data.siteParts as Json[]).find(p => p.host === site) ?? null
const noticeKeys = (userId: string) =>
  (db.prepare('SELECT dedupe_key AS k FROM notifications WHERE company_id = ? AND user_id = ?').all(CO, userId) as Array<{ k: string }>).map(r => r.k)
const member = (userId: string, role: 'owner' | 'admin' | 'member') => ({ companyId: CO, userId, role })

beforeAll(async () => {
  initDatabase()
  for (const [id, owner] of [[CO, 'bb-owner'], [OTHER, 'bb-other-owner']]) {
    db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, id, owner, ts(), ts())
  }
  const members: Array<[string, string, string]> = [
    ['bb-owner', CO, 'owner'], ['bb-admin', CO, 'admin'], ['bb-member', CO, 'member'], ['bb-barred', CO, 'member'],
    ['bb-other-owner', OTHER, 'owner'], ['bb-other-member', OTHER, 'member'],
  ]
  for (const [u, c, r] of members) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, c, r, ts(), ts())
  }
  expect((await call('bb-owner', 'PUT', `${BASE}/agent-browser`, setting([SHOP, DESK, QUIET]))).status).toBe(200)
  expect((await call('bb-other-owner', 'PUT', `${OTHER_BASE}/agent-browser`, setting([SHOP]))).status).toBe(200)
  // One member may not use SHOP at all (使わない).
  expect((await call('bb-owner', 'PUT', `${BASE}/browser-site-grants/bb-barred`, { host: SHOP, level: 'none' })).status).toBe(200)
})

describe('reporting refused loads', () => {
  it('a member who may use the domain reports; the hosts wait for an admin and nothing is allowed by it', async () => {
    const r = await report('bb-member', SHOP, [{ host: 'cdn.example.net', kind: 'script' }, { host: 'img.example.net', kind: 'part' }])
    expect(r.status).toBe(200)
    expect(r.json.data.waiting).toBe(2)
    const list = (await waiting()).json.data.items as Json[]
    expect(list.every(i => i.firstSetting === true)).toBe(true)
    expect(list.map(i => [i.site, i.host, i.kind, i.foundBy])).toEqual([
      [SHOP, 'cdn.example.net', 'script', 'Name bb-member'],
      [SHOP, 'img.example.net', 'part', 'Name bb-member'],
    ])
    expect(await partsOf(SHOP)).toBeNull()
    // The same hosts again: counted, not asked again.
    expect((await report('bb-admin', SHOP, [{ host: 'img.example.net', kind: 'part' }])).json.data.waiting).toBe(0)
    expect(((await waiting()).json.data.items as Json[]).find(i => i.host === 'img.example.net').count).toBe(2)
  })

  it('refuses a stranger, a member who may not use the domain, an unregistered domain, a registered domain as a part, and odd spellings', async () => {
    const found = [{ host: 'x.example.net', kind: 'part' }]
    expect((await report('bb-other-member', SHOP, found)).status).toBe(404)
    expect((await call(null, 'POST', `${BASE}/agent-browser/blocked-hosts`, { site: SHOP, found })).status).toBe(401)
    expect((await report('bb-barred', SHOP, found)).status).toBe(403)
    expect((await report('bb-member', 'unknown.example.com', found)).status).toBe(403)
    expect((await report('bb-member', SHOP, [{ host: DESK, kind: 'part' }])).status).toBe(400)
    for (const host of ['*.example.net', 'CDN.example.net', '127.0.0.1', 'localhost', 'cdn.example.net/path', 'cdn.example.net.']) {
      expect((await report('bb-member', SHOP, [{ host, kind: 'part' }])).status, host).toBe(400)
    }
    expect((await report('bb-member', SHOP, [{ host: 'a.example.net', kind: 'frame' }])).status).toBe(400)
    expect((await call('bb-member', 'POST', `${BASE}/agent-browser/blocked-hosts`, { site: SHOP, found, path: '/x' })).status).toBe(400)
    const many = Array.from({ length: BROWSER_BLOCKED_LIMITS.perReport + 1 }, (_, i) => ({ host: `h${i}.example.net`, kind: 'part' }))
    expect((await report('bb-member', SHOP, many)).status).toBe(400)
    expect(((await waiting()).json.data.items as Json[]).some(i => i.host === 'x.example.net' || i.host === 'a.example.net')).toBe(false)
  })

  it('keeps at most the cap waiting per domain; the rest is dropped', async () => {
    const total = BROWSER_BLOCKED_LIMITS.undecidedPerSite + 5
    for (let start = 0; start < total; start += BROWSER_BLOCKED_LIMITS.perReport) {
      const found = Array.from({ length: Math.min(BROWSER_BLOCKED_LIMITS.perReport, total - start) }, (_, i) => ({ host: `q${start + i}.example.net`, kind: 'part' }))
      expect((await report('bb-member', QUIET, found)).status).toBe(200)
    }
    expect(((await waiting()).json.data.items as Json[]).filter(i => i.site === QUIET)).toHaveLength(BROWSER_BLOCKED_LIMITS.undecidedPerSite)
  })
})

describe('deciding', () => {
  it('only owners and admins list and decide; another company sees none of it', async () => {
    expect((await waiting('bb-member')).status).toBe(403)
    expect((await decide('bb-member', SHOP, 'img.example.net', true)).status).toBe(403)
    expect((await waiting('bb-other-owner', OTHER_BASE)).json.data.items).toEqual([])
    expect((await decide('bb-other-owner', SHOP, 'img.example.net', true, OTHER_BASE)).status).toBe(409)
    expect(await partsOf(SHOP)).toBeNull()
  })

  it('［追加する］ puts a picture host into the domain\'s 「詳しい設定」, a program\'s host also as a script host, recorded in its history', async () => {
    expect((await decide('bb-admin', SHOP, 'img.example.net', true)).status).toBe(200)
    expect(await partsOf(SHOP)).toEqual({ host: SHOP, assetHosts: ['img.example.net'], scriptHosts: [], loginHelpers: [] })
    expect((await decide('bb-admin', SHOP, 'cdn.example.net', true)).status).toBe(200)
    expect(await partsOf(SHOP)).toEqual({ host: SHOP, assetHosts: ['img.example.net', 'cdn.example.net'], scriptHosts: ['cdn.example.net'], loginHelpers: [] })
    const history = (await call('bb-owner', 'GET', `${BASE}/agent-browser`)).json.data.history as Json[]
    expect(history.filter(h => JSON.stringify(h).includes('site-parts')).length).toBeGreaterThanOrEqual(2)
    expect(((await waiting()).json.data.items as Json[]).filter(i => i.site === SHOP)).toEqual([])
    // Decided once: a second press is refused, nothing changes.
    expect((await decide('bb-admin', SHOP, 'cdn.example.net', true)).status).toBe(409)
  })

  it('a press on a row that became a program meanwhile is refused: nothing is added before its warning is seen', async () => {
    expect((await report('bb-member', DESK, [{ host: 'swap.example.net', kind: 'part' }])).json.data.waiting).toBe(1)
    expect((await report('bb-member', DESK, [{ host: 'swap.example.net', kind: 'script' }])).json.data.waiting).toBe(0)
    expect((await decide('bb-admin', DESK, 'swap.example.net', true, BASE, 'part')).status).toBe(409)
    expect(await partsOf(DESK)).toBeNull()
    expect((await decide('bb-admin', DESK, 'swap.example.net', false, BASE, 'script')).status).toBe(200)
    expect((await call('bb-member', 'POST', `${BASE}/agent-browser/blocked-hosts/decide`, { site: DESK, host: 'x.example.net', add: true })).status).toBe(403)
    expect((await call('bb-admin', 'POST', `${BASE}/agent-browser/blocked-hosts/decide`, { site: DESK, host: 'x.example.net', add: true })).status).toBe(400)
  })

  it('a host already allowed is not reported again; a picture host seen loading a program waits for its own yes', async () => {
    expect((await report('bb-member', SHOP, [{ host: 'img.example.net', kind: 'part' }, { host: 'cdn.example.net', kind: 'script' }])).json.data.waiting).toBe(0)
    expect((await report('bb-member', SHOP, [{ host: 'img.example.net', kind: 'script' }])).json.data.waiting).toBe(1)
    const row = ((await waiting()).json.data.items as Json[]).find(i => i.host === 'img.example.net')
    expect(row.kind).toBe('script')
    expect((await partsOf(SHOP)).scriptHosts).not.toContain('img.example.net')
  })

  it('a host the form already put into the domain\'s 「詳しい設定」 is not kept as waiting', async () => {
    expect((await call('bb-owner', 'PUT', `${BASE}/agent-browser/site-parts`, { host: DESK, assetHosts: ['form.example.net'], scriptHosts: [], loginHelpers: [] })).status).toBe(200)
    expect((await report('bb-member', DESK, [{ host: 'form.example.net', kind: 'part' }])).json.data.waiting).toBe(0)
    expect(db.prepare('SELECT COUNT(*) AS n FROM browser_blocked_hosts WHERE company_id = ? AND host = ?').get(CO, 'form.example.net')).toEqual({ n: 0 })
    // As a program it is not allowed yet: that waits.
    expect((await report('bb-member', DESK, [{ host: 'form.example.net', kind: 'script' }])).json.data.waiting).toBe(1)
    expect((await decide('bb-owner', DESK, 'form.example.net', false)).status).toBe(200)
    expect((await call('bb-owner', 'PUT', `${BASE}/agent-browser/site-parts`, { host: DESK, useAppDefault: true })).status).toBe(200)
  })

  it('［追加しない］ keeps it out and it is never asked again', async () => {
    expect((await report('bb-member', DESK, [{ host: 'track.example.net', kind: 'script' }])).json.data.waiting).toBe(1)
    expect((await decide('bb-owner', DESK, 'track.example.net', false)).status).toBe(200)
    expect(await partsOf(DESK)).toBeNull()
    expect((await report('bb-member', DESK, [{ host: 'track.example.net', kind: 'script' }])).json.data.waiting).toBe(0)
    expect(((await waiting()).json.data.items as Json[]).some(i => i.host === 'track.example.net')).toBe(false)
  })

  it('a waiting host the form allowed meanwhile no longer takes a place in the cap', async () => {
    const quiet = () => ((db.prepare("SELECT COUNT(*) AS n FROM browser_blocked_hosts WHERE company_id = ? AND site = ? AND decision IS NULL").get(CO, QUIET)) as { n: number }).n
    expect(quiet()).toBe(BROWSER_BLOCKED_LIMITS.undecidedPerSite)
    expect((await call('bb-owner', 'PUT', `${BASE}/agent-browser/site-parts`, { host: QUIET, assetHosts: ['q1.example.net'], scriptHosts: [], loginHelpers: [] })).status).toBe(200)
    expect((await report('bb-member', QUIET, [{ host: 'late.example.net', kind: 'part' }])).json.data.waiting).toBe(1)
    expect(quiet()).toBe(BROWSER_BLOCKED_LIMITS.undecidedPerSite)
    expect(((await waiting()).json.data.items as Json[]).some(i => i.host === 'late.example.net')).toBe(true)
    expect((await call('bb-owner', 'PUT', `${BASE}/agent-browser/site-parts`, { host: QUIET, useAppDefault: true })).status).toBe(200)
  })

  it('a full 「詳しい設定」 refuses the addition, and the row stays waiting', async () => {
    const full = Array.from({ length: BROWSER_SITE_PARTS_LIMITS.assetHosts }, (_, i) => `f${i}.example.org`)
    expect((await call('bb-owner', 'PUT', `${BASE}/agent-browser/site-parts`, { host: QUIET, assetHosts: full, scriptHosts: [], loginHelpers: [] })).status).toBe(200)
    const r = await decide('bb-admin', QUIET, 'q0.example.net', true)
    expect(r.status).toBe(400)
    expect(((await waiting()).json.data.items as Json[]).some(i => i.host === 'q0.example.net')).toBe(true)
  })
})

describe('the admins\' notice', () => {
  it('goes to owners and admins (not the member who found it), its text built when read and gone once nothing waits', async () => {
    const shopKey = noticeKeys('bb-admin').find(k => k.startsWith(`browser_parts:${SHOP}:`))
    expect(shopKey).toBeTruthy()
    expect(noticeKeys('bb-member').some(k => k.startsWith('browser_parts:'))).toBe(false)
    const text = services.browserBlockedHosts.noticeText(member('bb-admin', 'admin'), shopKey!)
    expect(text).toContain(SHOP)
    expect(text).toContain('外部プログラム 1 件')
    expect(services.browserBlockedHosts.noticeText(member('bb-member', 'member'), shopKey!)).toBeNull()
    expect((await decide('bb-admin', SHOP, 'img.example.net', false)).status).toBe(200)
    expect(services.browserBlockedHosts.noticeText(member('bb-admin', 'admin'), shopKey!)).toBeNull()
  })
})
