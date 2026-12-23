/**
 * 「まとめて使えるようにする」 (POST /browser-devices-enable, design memo 12-23 §4 PR 11): the PCs the admin's screen listed are made
 * usable with one press — all of them or none.
 *
 * Guards (each mutation-checked):
 * - owners / admins only; each PC gets its own `enable` in the history, as one press per PC would leave;
 * - a PC withdrawn (or stopped, or already usable) after the list was read: nothing changes at all, and the screen is told to
 *   read again — never a PC made usable from a list read before;
 * - the same id twice, too many, or anything but a list of ids is refused before anything is read.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'

const currentUser = vi.hoisted(() => ({ id: 'bb-owner' as string | null }))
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
import { BROWSER_DEVICE_LIMITS } from '../../../shared/core/browser-device'

const app = new Hono()
app.route('/api/companies/:companyId', browserDevicesRoute)
const CO = 'bb-co'
const BASE = `/api/companies/${CO}`
const ts = () => new Date().toISOString()
const newKey = () => `v1.${randomBytes(32).toString('base64url')}`

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
async function call(user: string, method: string, path: string, body?: unknown, key?: string) {
  currentUser.id = user
  const res = await app.request(`${BASE}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(key ? { 'X-ACB-Browser-Device': key } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: (await res.json().catch(() => null)) as Json }
}
const register = async (user: string, key = newKey()) => {
  const r = await call(user, 'POST', '/browser-devices', { label: `${user} の Mac` }, key)
  expect(r.status, JSON.stringify(r.json)).toBeLessThan(300)
  return { id: r.json.data.id as string, key }
}
const states = (ids: string[]) => ids.map(id => (db.prepare('SELECT state FROM browser_devices WHERE company_id = ? AND id = ?').get(CO, id) as Json).state)
const enables = () => (db.prepare("SELECT count(*) AS n FROM browser_device_history WHERE company_id = ? AND action = 'enable'").get(CO) as Json).n as number

beforeAll(() => {
  initDatabase()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'bb-owner', ts(), ts())
  for (const [u, r] of Object.entries({ 'bb-owner': 'owner', 'bb-sato': 'member', 'bb-suzuki': 'member', 'bb-takahashi': 'member' })) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts(), ts())
  }
})

describe('まとめて使えるようにする', () => {
  it('a PC withdrawn after the list was read: nothing changes, and the screen reads again', async () => {
    const a = await register('bb-sato')
    const b = await register('bb-suzuki')
    expect((await call('bb-suzuki', 'DELETE', '/browser-devices-me', undefined, b.key)).status).toBe(200)
    const before = enables()
    const r = await call('bb-owner', 'POST', '/browser-devices-enable', { deviceIds: [a.id, b.id] })
    expect([r.status, r.json.code]).toEqual([409, 'BROWSER_DEVICE_STATE_CHANGED'])
    expect(states([a.id, b.id])).toEqual(['pending', 'revoked'])
    expect(enables()).toBe(before)
  })

  it('every listed PC still waiting: all made usable with one press, each with its own history line; a member may not', async () => {
    const pcs = [await register('bb-sato'), await register('bb-suzuki'), await register('bb-takahashi')].map(p => p.id)
    expect((await call('bb-sato', 'POST', '/browser-devices-enable', { deviceIds: pcs })).status).toBe(403)
    const before = enables()
    const r = await call('bb-owner', 'POST', '/browser-devices-enable', { deviceIds: pcs })
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    expect(r.json.data.devices.map((d: Json) => d.state)).toEqual(['enabled', 'enabled', 'enabled'])
    expect(states(pcs)).toEqual(['enabled', 'enabled', 'enabled'])
    expect(enables()).toBe(before + 3)
    // Pressed again (a second tab): already usable is "changed", nothing written twice.
    expect((await call('bb-owner', 'POST', '/browser-devices-enable', { deviceIds: pcs })).status).toBe(409)
    expect(enables()).toBe(before + 3)
  })

  it('the same id twice, too many, none, or not a list of ids: refused before anything is read', async () => {
    const one = (await register('bb-owner')).id
    const tooMany = Array.from({ length: BROWSER_DEVICE_LIMITS.enableAtOnce + 1 }, (_, i) => `bd_${i.toString(16).padStart(32, '0')}`)
    for (const body of [{ deviceIds: [one, one] }, { deviceIds: tooMany }, { deviceIds: [] }, { deviceIds: 'x' }, { deviceIds: [one], extra: 1 }, { deviceIds: ['nope'] }]) {
      const r = await call('bb-owner', 'POST', '/browser-devices-enable', body)
      expect([r.status, r.json.code]).toEqual([400, 'BROWSER_DEVICE_BAD_BATCH'])
    }
    expect(states([one])).toEqual(['pending'])
  })
})
