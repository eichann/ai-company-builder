/**
 * 「仕事の説明」 is off for every company until it names the one person who receives them (owner decision 2026-12-27).
 * A company that never did sees today's records and nothing else.
 *
 * Guards (through the services as composition.ts wires them, on a company as every company is now):
 * - the kinds of record the app's screens and the AI's tools are given (`GET /records/types`, from which both take their
 *   lists) are exactly today's, for the owner, an administrator and a member alike, and so are the answer's other parts.
 *
 * A new core type that every company should have is added to `TODAY` in the same change; 「仕事の説明」 is not one of them.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { createServices } from '../../src/composition'
import { ensureCoreTypes } from '../../src/services/record-index'
import type { RecordService } from '../../src/services/records'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockResolvedValue(new Map()),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

const TS = '2026-12-27T00:00:00.000Z'
const ROLES = ['owner', 'admin', 'member'] as const
const TODAY = ['approval', 'decision', 'interaction', 'meeting', 'outbound_message', 'project', 'reply_request', 'task']

let records: RecordService

beforeEach(() => {
  const conn = new Database(':memory:')
  initDatabase(conn)
  records = createServices(conn, { enabled: false, reason: 'missing', detail: '' } as never).records
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'u-owner', TS, TS)
  for (const role of ROLES) conn.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${role}`, `u-${role}`, 'a', role, TS, TS)
  const handle = sqliteCompanyData(conn).forCompany('a').records
  handle.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(handle, TS)
})

describe('a company that receives no 「仕事の説明」', () => {
  it.each(ROLES)('gives the %s today’s kinds of record and nothing else', role => {
    const answer = records.types({ companyId: 'a', userId: `u-${role}`, role })
    if (!answer.ok) throw new Error(JSON.stringify(answer))
    expect(answer.value.types.map(t => t.definition.name)).toEqual(TODAY)
    expect(Object.keys(answer.value).sort()).toEqual(['features', 'meetingFindings', 'types'])
  })
})
