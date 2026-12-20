/**
 * 承認のお願いの始まり (PR #1333 "Decisions for the owner": a company's own `approval` type file could change
 * `initial`, and the service made requests in that state — `initial: approved` made an approved request nobody
 * approved).
 *
 * Guards:
 * - a request the approvals service records starts 承認待ち (`pending`), whatever the company's definition says:
 *   the core decides where the approval machine starts;
 * - a definition of `approval` that starts anywhere else, may be created in another state, or adds a move into one
 *   of the machine's states (承認済み among them: only the approval screen moves those) is refused on every way a
 *   definition comes in, with a plain Japanese reason.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { applyRecordChanges, ensureCoreTypes, currentTypes } from '../../src/services/record-index'
import { createServiceRecordWriter, type ServiceRecordWriter } from '../../src/services/record-engine'
import { CORE_TYPE_FILES } from '../../../shared/core/core-types'

const TS = '2026-12-20T00:00:00.000Z'
let conn: Database.Database
let source: CompanyDataSource
let writer: ServiceRecordWriter
const PEOPLE = ['u-owner', 'u-alice', 'u-bob']

/** The core's approval file as a company would copy and extend it: version up, one line changed. */
function companyApproval(change: (text: string) => string): string {
  return change(CORE_TYPE_FILES.approval.replace(/^version: \d+$/m, 'version: 99'))
}

function sync(co: string, changes: Record<string, string>) {
  const handle = source.forCompany(co)
  sqliteTransactions(conn).run(() => applyRecordChanges(handle.records, {
    repoKey: 'company', scopeId: null, prefix: '', full: false, tip: 'a'.repeat(40), at: TS,
    changes: Object.entries(changes).map(([path, text]) => ({ path, text })),
    scopes: handle.scopes.listWithRules(),
  }))
}

function askApproval(co: string) {
  return writer.create(co, {
    type: 'approval', title: '金額の変更', folder: null,
    fields: { requested_by: 'u-alice', assignee: 'u-bob', operation: 'deals.update', payload_hash: 'sha256:aa', payload_version: 1 },
    actor: { id: 'u-alice', kind: 'human', source: null },
  })
}

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('a-root', 'a', '', 'company', ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a-root-r', 'a-root', 'everyone', NULL, 1, 1, ?)").run(TS)
  const records = source.forCompany('a').records
  records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records, TS)
  writer = createServiceRecordWriter({
    companyData: source, transactions: sqliteTransactions(conn),
    clock: { now: () => TS, nowMs: () => 0 },
    ids: { newId: () => 'x', newToken: () => Math.random().toString(16).slice(2).padEnd(16, '0') },
    isMember: (_c: string, userId: string) => PEOPLE.includes(userId),
    roleOf: (_c: string, userId: string) => (userId === 'u-owner' ? 'owner' : PEOPLE.includes(userId) ? 'member' : null),
    notify: () => {},
  })
})

describe('承認のお願いの始まり', () => {
  it('承認のお願いは、承認されていない状態からしか始まらない（会社の型ファイルが最初の状態を「承認済み」にしても）', () => {
    sync('a', { '.acb/types/approval.md': companyApproval(t => t.replace('initial: pending', 'initial: approved')) })
    const made = askApproval('a')
    // Recorded 承認待ち, or not recorded at all — never 承認済み without anyone approving.
    if (made.ok) expect(source.forCompany('a').records.states([made.record.id])[0]?.state).toBe('pending')
    expect(currentTypes(source.forCompany('a').records).get('approval')?.definition.initial).toBe('pending')
  })
})
