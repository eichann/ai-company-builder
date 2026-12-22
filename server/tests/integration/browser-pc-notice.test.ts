/**
 * Integration Test: a member's PC registration for 「ブラウザ操作」 tells the company's owners and admins in their inbox
 * (UX check 12-23: the member used to be told 「管理者に伝えて」 and nobody else was), and the notice is gone once someone
 * enabled or stopped that PC — an admin never acts on a request already handled. Through the routes and the real
 * composition.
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

beforeAll(() => {
  initDatabase()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'pn-owner', ts(), ts())
  // The inbox lists record-free notices like this one only where the company uses records (as every company does).
  db.prepare('INSERT OR REPLACE INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'pn-owner')
  for (const [u, r] of Object.entries({ 'pn-owner': 'owner', 'pn-admin': 'admin', 'pn-alice': 'member', 'pn-bob': 'member' })) {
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
  })

  it('an admin registering their own PC tells the others, not themself; a stop also clears it', async () => {
    const asked = await call('pn-admin', 'POST', `${BASE}/browser-devices`, { label: '管理用 PC' }, newKey())
    expect(asked.status).toBe(201)
    expect(await pcNotices('pn-admin')).toEqual([])
    expect((await pcNotices('pn-owner')).length).toBe(1)
    expect((await call('pn-owner', 'POST', `${BASE}/browser-devices/${asked.json.data.id}/revoke`)).status).toBe(200)
    expect(await pcNotices('pn-owner')).toEqual([])
  })
})
