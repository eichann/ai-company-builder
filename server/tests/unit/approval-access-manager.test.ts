/**
 * A department manager's standing on an approval request (services/approval-access.ts) never reaches into a private
 * folder of their department they do not read (owner decision 2026-12-13; private-folders.md "Names never leak"):
 * there the request is the owners' / admins' and its requester's. Fails when `isHiddenFrom` is left out of
 * `managesFolder`.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { createApprovalAccess, type ApprovalFacts } from '../../src/services/approval-access'
import { createFixedPayloads } from '../../src/services/fixed-payloads'
import type { Member } from '../../src/services/access'

const CO = 'co'
const TS = '2026-12-13T00:00:00.000Z'
const m = (userId: string, role = 'member'): Member => ({ companyId: CO, userId, role })
let access: ReturnType<typeof createApprovalAccess>
let absent: string[]

const facts = (folder: string): ApprovalFacts => ({ folder, fields: { requested_by: 'u-req', assignee: 'u-owner' }, rule: 'dept_manager', requestedBy: 'u-req', pluginId: 'p', bundle: null })

beforeEach(() => {
  const conn = new Database(':memory:')
  initDatabase(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('s-root', ?, '', 'company', ?)").run(CO, TS)
  conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'r-root', 's-root', 'everyone', NULL, 1, 1, ?)").run(CO, TS)
  // 営業部/人事評価: a private folder only u-reader reads (its department's manager u-boss does not).
  conn.prepare('INSERT INTO scope_repos (id, company_id, scope_id, created_at) VALUES (?, ?, ?, ?)').run('repo-p', CO, 's-priv', TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES ('s-priv', ?, '営業部/人事評価', 'folder', 'repo-p', ?)").run(CO, TS)
  conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'r-p-all', 's-priv', 'everyone', NULL, 0, 0, ?)").run(CO, TS)
  conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'r-p-reader', 's-priv', 'user', 'u-reader', 1, 1, ?)").run(CO, TS)
  const companyData = sqliteCompanyData(conn)
  absent = []
  access = createApprovalAccess({
    companyData,
    fixed: createFixedPayloads({ companyData, clock: { now: () => TS, nowMs: () => 0 } }),
    managedFolders: (_c, userId) => (userId === 'u-boss' ? ['営業部'] : []),
    actsFor: () => absent,
  })
})

describe('a department manager and a private folder of their department', () => {
  it('qualifies in the department, not inside a private folder they do not read — as themselves or as a delegate', () => {
    expect(access.standing(m('u-boss'), facts('営業部')).ok).toBe(true)
    expect(access.standing(m('u-boss'), facts('営業部/人事評価')).ok).toBe(false)
    expect(access.standing(m('u-boss'), facts('営業部/人事評価/2026')).ok).toBe(false)
    // Standing in for the absent manager: the same rule.
    absent = ['u-boss']
    expect(access.standing(m('u-other'), facts('営業部')).ok).toBe(true)
    expect(access.standing(m('u-other'), facts('営業部/人事評価')).ok).toBe(false)
    // Owners / admins are never hidden from.
    expect(access.standing(m('u-owner', 'owner'), facts('営業部/人事評価')).ok).toBe(true)
  })
})
