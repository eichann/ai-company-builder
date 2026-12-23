/**
 * Integration Test: a member's PC registration for 「ブラウザ操作」 tells the company's owners and admins in their inbox
 * (UX check 12-23: the member used to be told 「管理者に伝えて」 and nobody else was), and the notice is gone once someone
 * enabled or stopped that PC — an admin never acts on a request already handled. An owner / admin's own PC is usable as
 * soon as they register it (their role at that request), and a member whose PC someone else made usable is told once.
 * Through the routes and the real composition.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'

const currentUser = vi.hoisted(() => ({ id: 'pn-owner' as string | null }))

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: `Name ${id}` }]))),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

import { Hono } from 'hono'
import { randomBytes } from 'crypto'
import { db, initDatabase } from '../../src/db'
import { browserDevicesRoute } from '../../src/routes/browser-devices'
import { notificationsRoute } from '../../src/routes/notifications'

const app = new Hono()
for (const r of [browserDevicesRoute, notificationsRoute]) app.route('/api/companies/:companyId', r)

const CO = 'pn-co'
const BASE = `/api/companies/${CO}`
const ts = (ms = Date.now()) => new Date(ms).toISOString()
const newKey = () => `v1.${randomBytes(32).toString('base64url')}`

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
async function call(user: string, method: string, path: string, body?: unknown, key?: string) {
  currentUser.id = user
  const res = await app.request(path, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(key ? { 'X-ACB-Browser-Device': key } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: (await res.json().catch(() => null)) as Json }
}

/** The PC notices' texts in a member's inbox. */
async function pcNotices(user: string): Promise<string[]> {
  const r = await call(user, 'GET', `${BASE}/me/notifications`)
  expect(r.status, JSON.stringify(r.json)).toBe(200)
  return JSON.stringify(r.json).match(/ブラウザ操作：[^"]*PC「[^"]*」をブラウザ操作に使う PC として登録しました[^"]*/g) ?? []
}

/** 「PC「…」を、管理者がブラウザ操作に使えるようにしました」 notices' texts in a member's inbox. */
async function readyNotices(user: string): Promise<string[]> {
  const r = await call(user, 'GET', `${BASE}/me/notifications`)
  expect(r.status, JSON.stringify(r.json)).toBe(200)
  return (r.json.data.items as Json[]).filter(n => n.kind === 'browser_pc_ready').map(n => n.text)
}

beforeAll(() => {
  initDatabase()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'pn-owner', ts(), ts())
  // The inbox lists record-free notices like this one only where the company uses records (as every company does).
  db.prepare('INSERT OR REPLACE INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'pn-owner')
  for (const [u, r] of Object.entries({ 'pn-owner': 'owner', 'pn-admin': 'admin', 'pn-carol': 'admin', 'pn-dave': 'admin', 'pn-alice': 'member', 'pn-bob': 'member' })) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts(Date.now() - 60_000), ts(Date.now() - 60_000))
  }
})

describe('a PC registered for 「ブラウザ操作」 tells owners and admins', () => {
  it('owners and admins read who and which PC; members do not; gone once enabled', async () => {
    const asked = await call('pn-alice', 'POST', `${BASE}/browser-devices`, { label: 'alice の Mac' }, newKey())
    expect(asked.status, JSON.stringify(asked.json)).toBe(201)
    for (const admin of ['pn-owner', 'pn-admin']) {
      expect(await pcNotices(admin)).toEqual(['ブラウザ操作：Name pn-aliceさんが、PC「alice の Mac」をブラウザ操作に使う PC として登録しました。管理画面の「ブラウザ操作に使う PC」で確かめて、使えるようにしてください'])
    }
    expect(await pcNotices('pn-alice')).toEqual([])
    expect(await pcNotices('pn-bob')).toEqual([])

    expect((await call('pn-admin', 'POST', `${BASE}/browser-devices/${asked.json.data.id}/enable`)).status).toBe(200)
    expect(await pcNotices('pn-owner')).toEqual([])
    expect(await pcNotices('pn-admin')).toEqual([])
    expect(await readyNotices('pn-alice')).toEqual(['ブラウザ操作：PC「alice の Mac」を、管理者がブラウザ操作に使えるようにしました'])
  })

  it('an owner or admin registering their own PC: usable at once, nobody is told, nothing waits on the PCs page', async () => {
    for (const who of ['pn-admin', 'pn-owner']) {
      const asked = await call(who, 'POST', `${BASE}/browser-devices`, { label: `${who} の PC` }, newKey())
      expect(asked.status).toBe(201)
      expect(asked.json.data).toMatchObject({ state: 'enabled', enabledBy: who })
      expect(await pcNotices('pn-owner')).toEqual([])
      expect(await pcNotices('pn-admin')).toEqual([])
      expect(await readyNotices(who)).toEqual([])
    }
  })

  it('an admin\'s PC an owner stopped, registered again: it waits, and the owners are told as for a member', async () => {
    const key = newKey()
    const first = await call('pn-admin', 'POST', `${BASE}/browser-devices`, { label: 'なくした PC' }, key)
    expect(first.json.data.state).toBe('enabled')
    expect((await call('pn-owner', 'POST', `${BASE}/browser-devices/${first.json.data.id}/revoke`)).status).toBe(200)
    const again = await call('pn-admin', 'POST', `${BASE}/browser-devices`, { label: 'なくした PC' }, key)
    expect([again.status, again.json.data.state]).toEqual([201, 'pending'])
    expect(await pcNotices('pn-owner')).toEqual(['ブラウザ操作：Name pn-adminさんが、PC「なくした PC」をブラウザ操作に使う PC として登録しました。管理画面の「ブラウザ操作に使う PC」で確かめて、使えるようにしてください'])
    expect((await call('pn-owner', 'POST', `${BASE}/browser-devices/${again.json.data.id}/revoke`)).status).toBe(200)
  })

  it('the role at the request decides: an admin lowered to member registers pending, and owners are told', async () => {
    db.prepare("UPDATE memberships SET role = 'member' WHERE company_id = ? AND user_id = 'pn-carol'").run(CO)
    const asked = await call('pn-carol', 'POST', `${BASE}/browser-devices`, { label: 'carol の PC' }, newKey())
    expect(asked.status).toBe(201)
    expect(asked.json.data).toMatchObject({ state: 'pending', enabledBy: null })
    expect((await pcNotices('pn-owner')).length).toBe(1)
    expect((await call('pn-owner', 'POST', `${BASE}/browser-devices/${asked.json.data.id}/revoke`)).status).toBe(200)
    expect(await pcNotices('pn-owner')).toEqual([])
  })
})

describe('a member whose PC an owner or admin made usable is told once', () => {
  it('one press or the batch: that member alone reads it, with the PC\'s name; gone once the PC is stopped', async () => {
    const one = await call('pn-alice', 'POST', `${BASE}/browser-devices`, { label: 'alice の 2 台目' }, newKey())
    const two = await call('pn-bob', 'POST', `${BASE}/browser-devices`, { label: 'bob の Mac' }, newKey())
    const earlier = await readyNotices('pn-alice')
    expect(earlier.some(t => t.includes('2 台目'))).toBe(false)
    expect((await call('pn-admin', 'POST', `${BASE}/browser-devices/${one.json.data.id}/enable`)).status).toBe(200)
    // A second press finds it usable already: still one notice for it.
    expect((await call('pn-owner', 'POST', `${BASE}/browser-devices/${one.json.data.id}/enable`)).status).toBe(409)
    expect((await readyNotices('pn-alice')).filter(t => t.includes('2 台目'))).toEqual(['ブラウザ操作：PC「alice の 2 台目」を、管理者がブラウザ操作に使えるようにしました'])
    expect(await readyNotices('pn-bob')).toEqual([])
    expect(await readyNotices('pn-admin')).toEqual([])

    expect((await call('pn-owner', 'POST', `${BASE}/browser-devices-enable`, { deviceIds: [two.json.data.id] })).status).toBe(200)
    expect(await readyNotices('pn-bob')).toEqual(['ブラウザ操作：PC「bob の Mac」を、管理者がブラウザ操作に使えるようにしました'])

    expect((await call('pn-owner', 'POST', `${BASE}/browser-devices/${one.json.data.id}/revoke`)).status).toBe(200)
    expect(await readyNotices('pn-alice')).toEqual(earlier)
  })

  it('an admin enabling a PC of their own registered while a member is not told about it', async () => {
    db.prepare("UPDATE memberships SET role = 'member' WHERE company_id = ? AND user_id = 'pn-dave'").run(CO)
    const asked = await call('pn-dave', 'POST', `${BASE}/browser-devices`, { label: 'dave の PC' }, newKey())
    expect(asked.json.data.state).toBe('pending')
    db.prepare("UPDATE memberships SET role = 'admin' WHERE company_id = ? AND user_id = 'pn-dave'").run(CO)
    expect((await call('pn-dave', 'POST', `${BASE}/browser-devices/${asked.json.data.id}/enable`)).status).toBe(200)
    expect(await readyNotices('pn-dave')).toEqual([])
  })
})
