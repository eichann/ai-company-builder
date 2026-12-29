/**
 * 「ブラウザ操作」's kept read sends on the real routes and database (services/browser-read-sends.ts): a member keeps their
 * own, from a PC allowed to use it, for a site they may use; never to a registered site or a site's login address; the
 * policy hands each member only theirs; owners and admins see and delete everyone's; leaving the company, removing a site
 * or giving it another limit takes the rows along, and setting things back brings none back. Fictional hosts.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { vi } from 'vitest'
import { createHash } from 'crypto'

const currentUser = vi.hoisted(() => ({ id: null as string | null }))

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
import { browserReadSendsRoute } from '../../src/routes/browser-read-sends'
import type { Member } from '../../src/services/access'
import { BROWSER_DEVICE_HEADER } from '../../../shared/core/browser-device'
import { learnBrowserReadSend, BROWSER_READ_SEND_LIMITS } from '../../../shared/core/browser-read-send'

const app = new Hono()
app.route('/api/companies/:companyId', browserReadSendsRoute)

const SITE = 'members.example.com'
const DESK = 'desk.example.com'
const DATA = 'data.example.com'
const KEY = (c: string) => `v1.${c.repeat(42)}A`
const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const rule = (path = '/lines', host = DATA, kind = 'list') => {
  const shown = (page: number) => ({ url: `https://${host}${path}`, body: JSON.stringify({ kind, page }), contentType: 'application/json', headers: [] })
  return learnBrowserReadSend(shown(1), shown(2), digest)!
}

let n = 0
let CO: string
let owner: Member, admin: Member, hana: Member, ken: Member
const value = <T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T => { if (!r.ok) throw new Error(JSON.stringify(r.body)); return r.value }
const setting = (sites: Array<{ host: string; within?: string[] }>, mode: 'on' | 'off' = 'on') =>
  value(services.agentBrowser.update(owner, { mode, sites: sites.map(s => ({ ...s, level: 'write', assetHosts: [] })) }))
function join(userId: string, role: Member['role']): Member {
  const at = new Date(Date.now() - 3_600_000).toISOString()
  db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${CO}-${userId}-${++n}`, userId, CO, role, at, at)
  return { companyId: CO, userId, role }
}
/** A PC of the member's allowed to use 「ブラウザ操作」. */
function pc(member: Member, key: string) {
  const device = value(services.browserDevices.register(member, key, { label: 'ノート PC' })).device
  if (device.state === 'pending') value(services.browserDevices.enable(owner, device.id))
}

beforeEach(() => {
  initDatabase()
  CO = `rs-co-${++n}`
  const past = new Date(Date.now() - 7_200_000).toISOString()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'rs-owner', past, past)
  owner = join('rs-owner', 'owner'); admin = join('rs-admin', 'admin'); hana = join('rs-hana', 'member'); ken = join('rs-ken', 'member')
  setting([{ host: SITE }, { host: DESK }])
  pc(hana, KEY('a')); pc(ken, KEY('b'))
})

async function call(member: Member, method: string, path: string, body?: unknown, key = member === ken ? KEY('b') : KEY('a')) {
  currentUser.id = member.userId
  const res = await app.request(`/api/companies/${CO}/${path}`, { method, headers: { 'Content-Type': 'application/json', [BROWSER_DEVICE_HEADER]: key }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, json: await res.json().catch(() => null) as any } // eslint-disable-line @typescript-eslint/no-explicit-any
}
const keep = (member: Member, r = rule(), site = SITE, key?: string) => call(member, 'POST', 'agent-browser/read-sends', { site, rule: r }, key)
const listed = async (member: Member) => (await call(member, 'GET', 'agent-browser/read-sends')).json.data.items as Array<{ id: string; host: string; names: string[]; userName?: string }>
const handed = async (member: Member) => (await services.agentPolicy.policyFor(member)).browserReadSends ?? []
const rows = () => (db.prepare('SELECT COUNT(*) AS n FROM browser_read_sends WHERE company_id = ?').get(CO) as { n: number }).n

describe('keeping', () => {
  it('a member keeps their own and is handed it; nobody else is', async () => {
    const before = (await services.agentPolicy.policyFor(hana)).version
    expect((await keep(hana)).status).toBe(201)
    expect((await keep(hana)).status).toBe(201)
    expect(rows()).toBe(1)
    expect(await handed(hana)).toEqual([{ site: SITE, rule: rule() }])
    expect((await services.agentPolicy.policyFor(hana)).version).not.toBe(before)
    for (const other of [ken, admin, owner]) expect(await handed(other)).toEqual([])
  })

  it('keeps one row per shape of one address', async () => {
    await keep(hana, rule('/lines', DATA, 'list'))
    await keep(hana, rule('/lines', DATA, 'detail'))
    expect(rows()).toBe(2)
  })

  it('refuses a PC that may not use it, a site the member may not, and a shape that is not one', async () => {
    expect((await keep(hana, rule(), SITE, KEY('z'))).status).not.toBe(201)
    value(services.browserSiteGrants.set(owner, hana.userId, { host: SITE, level: 'none' }))
    expect((await keep(hana)).status).toBe(403)
    expect((await keep(ken, rule(), 'nowhere.example.com')).status).toBe(403)
    expect((await call(ken, 'POST', 'agent-browser/read-sends', { site: SITE, rule: { ...rule(), extra: 1 } })).status).toBe(400)
    expect(rows()).toBe(0)
  })

  it('never keeps a send to a registered site or to a site\'s login address', async () => {
    expect((await keep(hana, rule('/lines', SITE))).status).toBe(400)
    expect((await keep(hana, rule('/lines', DESK))).status).toBe(400)
    value(services.agentBrowser.setSiteParts(owner, { host: DESK, assetHosts: ['parts.example.net'], scriptHosts: [], loginHelpers: [{ host: 'check.example.net', pathPrefix: '/a/b/', frame: true, post: true }] }))
    for (const host of ['parts.example.net', 'check.example.net']) expect((await keep(hana, rule('/lines', host))).status).toBe(400)
    value(services.agentBrowser.update(owner, { mode: 'on', sites: [{ host: SITE, level: 'write', assetHosts: ['pictures.example.net'] }, { host: DESK, level: 'write', assetHosts: [] }] }))
    expect((await keep(hana, rule('/lines', 'pictures.example.net'))).status).toBe(400)
    expect(rows()).toBe(0)
  })

  it(`keeps at most ${BROWSER_READ_SEND_LIMITS.perSite} of a member's on a site`, async () => {
    for (let i = 0; i < BROWSER_READ_SEND_LIMITS.perSite; i++) expect((await keep(hana, rule(`/lines${i}`))).status).toBe(201)
    expect((await keep(hana, rule('/one-more'))).status).toBe(409)
    expect((await keep(ken, rule('/one-more'))).status).toBe(201)
  })
})

describe('seeing and deleting', () => {
  it('a member sees and deletes their own only; an owner or admin everyone\'s', async () => {
    await keep(hana); await keep(ken)
    const [mine] = await listed(hana)
    expect([(await listed(hana)).length, mine!.userName, mine!.names]).toEqual([1, undefined, ['kind', 'page']])
    expect((await listed(admin)).map(i => i.userName).sort()).toEqual(['Name rs-hana', 'Name rs-ken'])
    expect((await call(ken, 'DELETE', `agent-browser/read-sends/${mine!.id}`)).status).toBe(404)
    expect(rows()).toBe(2)
    expect((await call(hana, 'DELETE', `agent-browser/read-sends/${mine!.id}`)).status).toBe(200)
    const [theirs] = await listed(admin)
    expect((await call(admin, 'DELETE', `agent-browser/read-sends/${theirs!.id}`)).status).toBe(200)
    expect(rows()).toBe(0)
  })
})

describe('what takes them along', () => {
  it('leaving the company: joining again brings none back', async () => {
    await keep(hana)
    db.prepare('DELETE FROM memberships WHERE company_id = ? AND user_id = ?').run(CO, hana.userId)
    expect(rows()).toBe(0)
  })

  it('a site removed and registered again', async () => {
    await keep(hana)
    setting([{ host: DESK }])
    setting([{ host: SITE }, { host: DESK }])
    expect([rows(), (await handed(hana)).length]).toEqual([0, 0])
  })

  it('a site given another limit', async () => {
    await keep(hana)
    setting([{ host: SITE, within: ['/shop/'] }, { host: DESK }])
    expect(rows()).toBe(0)
  })

  it('its address registered as a site', async () => {
    await keep(hana)
    setting([{ host: SITE }, { host: DESK }, { host: DATA }])
    setting([{ host: SITE }, { host: DESK }])
    expect(rows()).toBe(0)
  })

  it('a row of another limit, or a site the member may no longer use, is not handed out', async () => {
    await keep(hana)
    db.prepare(`UPDATE browser_read_sends SET within_key = '["/old/"]' WHERE company_id = ?`).run(CO)
    expect(await handed(hana)).toEqual([])
    db.prepare(`UPDATE browser_read_sends SET within_key = '[]' WHERE company_id = ?`).run(CO)
    expect(await handed(hana)).toHaveLength(1)
    value(services.browserSiteGrants.set(owner, hana.userId, { host: SITE, level: 'none' }))
    expect(await handed(hana)).toEqual([])
  })

  it('the person\'s own use of the site taken away: giving it back brings none back', async () => {
    await keep(hana); await keep(ken); await keep(hana, rule(), DESK)
    value(services.browserSiteGrants.set(owner, hana.userId, { host: SITE, level: 'none' }))
    value(services.browserSiteGrants.set(owner, hana.userId, { host: SITE, level: 'read' }))
    expect((await handed(hana)).map(g => g.site)).toEqual([DESK])
    expect(await handed(ken)).toHaveLength(1)
  })

  it('a part switched off hands out nothing and keeps the rows', async () => {
    await keep(hana)
    setting([{ host: SITE }, { host: DESK }], 'off')
    expect([(await handed(hana)).length, rows()]).toEqual([0, 1])
  })
})
