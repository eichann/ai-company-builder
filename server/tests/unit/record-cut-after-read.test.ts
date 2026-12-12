/**
 * Counts, caps and "more" are decided by what the caller reads (records.md "No leaks"): records they
 * cannot read are never cut in before the read check, so they cannot push readable ones out of an
 * answer or shrink its `total` (before, the first `MAX_CANDIDATES` / `MAX_NEIGHBOURS` rows were cut
 * first).
 *
 * Guards (each fails when its cut in services/records.ts or services/record-find.ts goes back before
 * the read check):
 * - the query (`POST /records/query`) and its count;
 * - 探す (`POST /records/find`);
 * - the detail's links from other records (逆リンク) and `linkedTo`.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createRecordService, MAX_CANDIDATES, type RecordService } from '../../src/services/records'
import { createRecordFind, type RecordFind } from '../../src/services/record-find'
import type { Member } from '../../src/services/access'

const TS = '2026-12-13T00:00:00.000Z'
const NEWER = '2026-12-13T05:00:00.000Z'
const m = (userId: string): Member => ({ companyId: 'a', userId, role: 'member' })
let source: CompanyDataSource
let service: RecordService
let find: RecordFind
const SHOWN = 'task-zzzzzz9'
const TARGET = 'task-zzzzzz0'

function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}

beforeAll(() => {
  const conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('a-root', 'a', '', 'company', ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a-root-r', 'a-root', 'everyone', NULL, 1, 1, ?)").run(TS)
  const records = source.forCompany('a').records
  records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records, TS)
  const row = (id: string, title: string, owner: string | null, at: string) => ({
    id, type: 'task', typeVersion: 1, scopeId: null, path: null, folder: null, personalOwner: owner,
    title, summary: '', createdAt: at, updatedAt: at, removedAt: null,
  })
  sqliteTransactions(conn).run(() => {
    // One record alice reads, older than all the rest; a target she reads that both link to.
    records.upsert(row(SHOWN, '見積の確認', null, TS))
    records.upsert(row(TARGET, '見積の雛形', null, TS))
    records.replaceLinks(SHOWN, [{ sourceId: SHOWN, name: 'related', position: 0, targetId: TARGET, targetPath: null }])
    // More of bob's own records than any cap, newer, matching the same words, linking the same target.
    for (let i = 0; i < MAX_CANDIDATES + 1; i++) {
      const id = `task-a${String(i).padStart(6, '0')}`
      records.upsert(row(id, `ボブの見積 ${i}`, 'u-bob', NEWER))
      if (i <= 2000) records.replaceLinks(id, [{ sourceId: id, name: 'related', position: 0, targetId: TARGET, targetPath: null }])
    }
  })
  service = createRecordService({ companyData: source, clock: { now: () => TS, nowMs: () => 0 }, indexer: { schedule: async () => {} } })
  find = createRecordFind({ companyData: source })
}, 120_000)

describe('records the caller cannot read never take a readable one\'s place', () => {
  it('the query and its count', () => {
    const q = ok(service.query(m('u-alice'), { type: 'task', text: '見積の確認' }))
    expect(q.total).toBe(1)
    expect(q.records.map(r => r.id)).toEqual([SHOWN])
    expect(ok(service.query(m('u-alice'), { type: 'task', countOnly: true })).total).toBe(2)
  })

  it('探す', () => {
    const r = ok(find.find(m('u-alice'), { text: '見積', today: '2026-12-13' }))
    expect(r.total).toBe(2)
    expect(r.hits.map(h => h.record.id).sort()).toEqual([SHOWN, TARGET].sort())
  })

  it('the detail\'s links from other records, and linkedTo', async () => {
    const d = ok(await service.get(m('u-alice'), TARGET))
    expect(d.links.map(l => l.record?.id)).toEqual([SHOWN])
    expect(ok(service.query(m('u-alice'), { linkedTo: { id: TARGET, hops: 1 } })).records.map(r => r.id)).toEqual([SHOWN])
  })
})
