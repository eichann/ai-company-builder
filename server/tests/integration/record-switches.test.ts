/**
 * Integration test: 「使う記録」 and 頼まれごと over the real application (`src/app.ts`), as an app calls them.
 *
 * - a member's switch is saved and read back as theirs; the company's 最初の値 is the owners' and admins' to set;
 * - switched off, 「やること」 changes nothing on the server: the records stay readable;
 * - `GET /me/decide` gives 頼まれごと only for `?include=handed`; any other query answers what no query does.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/auth', async () => {
  const Database = (await import('better-sqlite3')).default
  const { join } = await import('path')
  return {
    authDb: new Database(join(process.env.DATA_DIR!, 'auth.sqlite')),
    getUserFromRequest: vi.fn().mockImplementation(async (req: Request) => {
      const id = req.headers.get('x-user')
      return id ? { id, email: `${id}@example.com`, name: id, image: null, emailVerified: true } : null
    }),
    getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id }]))),
    auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
  }
})

import { db, initDatabase } from '../../src/db'
import { app } from '../../src/app'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'

const CO = 'rs-co'
const BASE = `/api/companies/${CO}`
const TS = '2026-12-11T00:00:00.000Z'
const ROLE: Record<string, string> = { 'rs-owner': 'owner', 'rs-alice': 'member', 'rs-bob': 'member' }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(user: string, method: string, path: string, body?: unknown): Promise<{ status: number; data: any }> {
  const res = await app.request(`${BASE}${path}`, {
    method, headers: { 'x-user': user, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const json = await res.json().catch(() => null) as { data?: unknown } | null
  return { status: res.status, data: json?.data }
}

beforeAll(() => {
  initDatabase()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'rs-owner', TS, TS)
  for (const [u, r] of Object.entries(ROLE)) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, TS, TS)
  }
  db.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('rs-root', ?, '', 'company', ?)").run(CO, TS)
  db.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'rs-root-r', 'rs-root', 'everyone', NULL, 1, 1, ?)").run(CO, TS)
  const records = sqliteCompanyData(db).forCompany(CO).records
  records.setEnabled(true, 'rs-owner', TS)
  ensureCoreTypes(records, TS)
})

describe('「使う記録」', () => {
  it('a member sets their own; the company\'s value is the owners\' and admins\' and reaches who never chose', async () => {
    expect((await call('rs-alice', 'PUT', '/me/record-switches', { switch: 'tasks', value: 'on' })).status).toBe(200)
    expect((await call('rs-alice', 'PUT', '/record-switch-defaults', { switch: 'tasks', value: 'off' })).status).toBe(403)
    expect((await call('rs-owner', 'PUT', '/record-switch-defaults', { switch: 'tasks', value: 'off' })).data).toMatchObject({ defaults: { tasks: 'off', meetings: 'on' }, updatedBy: 'rs-owner' })
    expect((await call('rs-alice', 'GET', '/me/record-switches')).data.switches.tasks).toEqual({ value: 'on', show: true, runs: true, chosen: 'on', companyDefault: 'off' })
    expect((await call('rs-bob', 'GET', '/me/record-switches')).data.switches.tasks).toEqual({ value: 'off', show: false, runs: false, chosen: null, companyDefault: 'off' })
    expect((await call('rs-bob', 'GET', '/record-switch-defaults')).data).toMatchObject({ defaults: { tasks: 'off' }, canEdit: false })
  })
})

describe('頼まれごと', () => {
  it('a request to someone with やること off comes with ?include=handed, with its due; any other query answers as before', async () => {
    await call('rs-bob', 'PUT', '/me/record-switches', { switch: 'tasks', value: 'off' })
    const made = await call('rs-alice', 'POST', '/records/item', { type: 'task', title: '見積を送る', fields: { assignee: 'rs-bob', due: '2026-12-20' } })
    expect(made.status, JSON.stringify(made)).toBeLessThan(300)
    const id = (db.prepare("SELECT id FROM records WHERE company_id = ? AND type = 'task'").get(CO) as { id: string }).id
    // As the company's setting accepts it by itself: an ordinary to-do of Bob's.
    db.prepare("UPDATE record_state SET state = 'todo' WHERE company_id = ? AND record_id = ?").run(CO, id)

    const plain = (await call('rs-bob', 'GET', '/me/decide')).data
    expect(plain.items).toEqual([])
    expect(Object.keys(plain).sort()).toEqual(['available', 'checkedAt', 'coverage', 'items', 'total'])
    const other = (await call('rs-bob', 'GET', '/me/decide?include=something&handed=1')).data
    expect({ ...other, checkedAt: '' }).toEqual({ ...plain, checkedAt: '' })

    const asked = (await call('rs-bob', 'GET', '/me/decide?include=handed')).data
    expect(asked.items).toMatchObject([{ recordId: id, kind: 'asked', detail: 'handed', title: '見積を送る', due: '2026-12-20' }])
    expect(asked.handed).toEqual({ total: 1 })
    expect((await call('rs-alice', 'GET', '/me/decide?include=handed')).data.items).toEqual([])
    expect((await call('rs-bob', 'GET', `/records/item/${id}`)).status).toBe(200)
  })
})
