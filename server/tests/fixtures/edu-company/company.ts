/**
 * 「みらい学舎」 as a database file: the company, its people, two departments everyone reads, the
 * old 受講生 type and the three new ones, and the sixty old records seeded through the real
 * engine (`seed.ts`). For the tests that run the operator's commands on a file, as on a server's
 * machine. `typeSource` says whose types they are: the company's (`file`, `.acb/types/`) or a
 * business plugin's (`plugin`) — the commands move either by the type's name. A plugin type's record cannot be
 * owner-only or members-only (its 見られる人 decide), so a plugin company takes the department rows only (`rows`).
 */
import Database from 'better-sqlite3'
import { createHash } from 'crypto'
import { initDatabase } from '../../../src/db'
import { sqliteCompanyData } from '../../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../../src/adapters/sqlite/transactions'
import { ensureCoreTypes } from '../../../src/services/record-index'
import { createRecordEngine } from '../../../src/services/record-engine'
import { canonicalTypeJson, parseTypeFile } from '../../../../shared/core/record-types'
import { EDU_NEW_TYPES, EDU_OLD_TYPES } from './types'
import { EDU_DEPARTMENTS, EDU_PEOPLE, EDU_STUDENTS, type EduStudentRow } from './students'
import { seedEduStudents } from './seed'

export const EDU_COMPANY_ID = 'mirai'
const TS = '2026-12-12T00:00:00.000Z'
const people = Object.values(EDU_PEOPLE)
export const eduRoleOf = (co: string, u: string): string | null => (co === EDU_COMPANY_ID ? people.find(p => p.id === u)?.role ?? null : null)

/** Make the company in a new database file; the old record id of each row key (`S01`…). */
export async function buildEduCompanyFile(file: string, typeSource: 'file' | 'plugin' = 'file', rows: readonly EduStudentRow[] = EDU_STUDENTS): Promise<Map<string, string>> {
  const CO = EDU_COMPANY_ID
  const c = new Database(file)
  try {
    initDatabase(c)
    c.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, 'みらい学舎', CO, EDU_PEOPLE.owner.id, TS, TS)
    for (const p of people) c.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${p.id}`, p.id, CO, p.role, TS, TS)
    const rule = (id: string, scope: string) => c.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'everyone', NULL, 1, 1, ?)").run(id, scope, TS)
    c.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('root', ?, '', 'company', ?)").run(CO, TS)
    rule('root-r', 'root')
    EDU_DEPARTMENTS.forEach((d, i) => {
      c.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, ?, 'folder', ?)").run(`d${i}`, CO, d, TS)
      rule(`d${i}-r`, `d${i}`)
      c.prepare('INSERT INTO departments (id, company_id, name, folder, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(`dep${i}`, CO, d, d, i, TS, TS)
    })
    const records = sqliteCompanyData(c).forCompany(CO).records
    records.setEnabled(true, EDU_PEOPLE.owner.id, TS)
    ensureCoreTypes(records, TS)
    for (const [name, text] of Object.entries({ ...EDU_OLD_TYPES, ...EDU_NEW_TYPES })) {
      const p = parseTypeFile(name, text)
      if (!p.ok) throw new Error(p.errors.join())
      records.insertTypeVersion({ name, version: 1, definition: canonicalTypeJson(p.definition), source: typeSource, commitSha: null, createdAt: TS })
    }
    let tick = 0
    const engine = createRecordEngine({
      companyData: sqliteCompanyData(c), transactions: sqliteTransactions(c),
      clock: { now: () => `2026-12-12T01:${String(Math.floor(tick / 60) % 60).padStart(2, '0')}:${String(tick++ % 60).padStart(2, '0')}.000Z`, nowMs: () => 0 },
      ids: { newId: () => crypto.randomUUID(), newToken: () => createHash('sha256').update(crypto.randomUUID()).digest('hex') },
      files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
      managedFolders: () => [], isMember: (co, u) => eduRoleOf(co, u) !== null, roleOf: eduRoleOf, notify: () => {},
    })
    const member = (userId: string) => ({ companyId: CO, userId, role: eduRoleOf(CO, userId) as string })
    return await seedEduStudents({
      async create(userId, body) {
        const r = await engine.create(member(userId), { kind: 'human' }, body)
        if (!r.ok) throw new Error(JSON.stringify(r.body))
        return r.value.record.id
      },
      async act(userId, recordId, action, body) {
        const r = await engine.act(member(userId), { kind: 'human' }, recordId, action, body)
        if (!r.ok) throw new Error(JSON.stringify(r.body))
      },
    }, rows)
  } finally {
    c.close()
  }
}
