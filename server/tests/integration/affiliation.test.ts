/**
 * Integration test: a member's affiliation (所属) in place of the department tab (tasks.md "Each member's
 * affiliation"; design memo 2026-12-11 §3, step 3), over the real application as an app calls it.
 *
 * - the home department is the first the member belongs to in the company's order, not the first they were put in;
 * - belonging nowhere answers no home — never 全社 — also for an owner;
 * - another company's department or membership never counts;
 * - the bundle kind follows the home department, else the company's own kind.
 * The rule itself (three states, unreadable never 全社) is `tests/unit/affiliation-core.test.ts`.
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

const CO = 'af-co'
const OTHER = 'af-other'
const TS = '2026-12-12T00:00:00.000Z'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function mine(user: string, company = CO): Promise<{ status: number; data: any }> {
  const res = await app.request(`/api/companies/${company}/me/affiliation`, { headers: { 'x-user': user } })
  const json = await res.json().catch(() => null) as { data?: unknown } | null
  return { status: res.status, data: json?.data }
}

const belong = (company: string, department: string, user: string) =>
  db.prepare('INSERT INTO department_members (company_id, department_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(company, department, user, TS)

beforeAll(() => {
  initDatabase()
  for (const co of [CO, OTHER]) db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, 'af-owner', TS, TS)
  for (const [u, co, r] of [['af-owner', CO, 'owner'], ['af-alice', CO, 'member'], ['af-bob', CO, 'member'], ['af-alice', OTHER, 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}-${co}`, u, co, r, TS, TS)
  }
  // 総務 is first in the company's order, 営業部 second; Alice was put in 営業部 first.
  for (const [id, co, name, order] of [['af-sales', CO, '営業部', 2], ['af-admin', CO, '総務', 1], ['af-x', OTHER, '他社の部署', 0]] as const) {
    db.prepare('INSERT INTO departments (id, company_id, name, folder, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, co, name, name, order, TS, TS)
  }
  belong(CO, 'af-sales', 'af-alice')
  belong(CO, 'af-admin', 'af-alice')
  belong(OTHER, 'af-x', 'af-bob')
  const records = sqliteCompanyData(db).forCompany(CO).records
  records.setEnabled(true, 'af-owner', TS)
  ensureCoreTypes(records, TS)
})

describe('a member\'s affiliation', () => {
  it('home is the first department in the company\'s order, with the bundle kind it makes', async () => {
    const { status, data } = await mine('af-alice')
    expect(status).toBe(200)
    expect(data.departmentIds).toEqual(['af-admin', 'af-sales'])
    expect(data.home).toEqual({ id: 'af-admin', name: '総務', folder: '総務' })
    expect(data.bundleKind).toMatchObject({ source: 'core' })
  })

  it('belonging nowhere answers no home, never 全社 — an owner too', async () => {
    for (const user of ['af-owner', 'af-bob']) {
      const { data } = await mine(user)
      expect(data).toMatchObject({ departmentIds: [], departments: [], home: null })
    }
  })

  it('another company\'s department or membership never counts', async () => {
    // Bob belongs to a department of the other company (a row he could only get through it): nothing here.
    expect((await mine('af-bob')).data.departmentIds).toEqual([])
    // Alice in the other company belongs nowhere there, whatever she is here.
    expect((await mine('af-alice', OTHER)).data).toMatchObject({ departmentIds: [], home: null })
  })

  it('taking someone out moves their home at the next read', async () => {
    db.prepare('DELETE FROM department_members WHERE department_id = ? AND user_id = ?').run('af-admin', 'af-alice')
    expect((await mine('af-alice')).data.home).toMatchObject({ id: 'af-sales' })
  })
})
