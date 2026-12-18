/**
 * Counts, caps and "more" are decided by what the caller reads (records.md "No leaks"): candidates are read in the
 * answer's order within the per-company scan budget (`SCAN_CAP`), the read check comes before every cut, and when the
 * budget runs out the answer says 「続きあり」 (`more`) instead of a count that would look complete.
 *
 * Guards (each fails when its cut goes back before the read check, or the budget's end goes unsaid):
 * - the query (`POST /records/query`) and its count: `more` once the budget is spent;
 * - 探す (`POST /records/find`): the same;
 * - 「あなたの番」 and 「AI の番」: the same;
 * - the detail's links from other records (逆リンク) and `linkedTo`;
 * - no answer reads more candidates than the budget (the per-company performance budget).
 */
import { beforeAll, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createRecordService, MAX_CANDIDATES, SCAN_CAP, type RecordService } from '../../src/services/records'
import { createRecordFind, type RecordFind } from '../../src/services/record-find'
import type { Member } from '../../src/services/access'

const TS = '2026-12-13T00:00:00.000Z'
const NEWER = '2026-12-13T05:00:00.000Z'
const m = (userId: string): Member => ({ companyId: 'a', userId, role: 'member' })
let source: CompanyDataSource
let service: RecordService
let find: RecordFind
/** The most candidate rows one call asked for, and read. */
const scanned = { asked: 0, read: 0, hydrated: 0 }
const SHOWN = 'task-zzzzzz9'
const TARGET = 'task-zzzzzz0'
/** Linked from every one of bob's records: more than the scan budget. */
const WIDE = 'task-zzzzzz1'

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
    records.upsert(row(WIDE, '共通の資料', null, TS))
    records.replaceLinks(SHOWN, [{ sourceId: SHOWN, name: 'related', position: 0, targetId: TARGET, targetPath: null }])
    // More of bob's own records than any cap, newer, matching the same words, linking the same target.
    for (let i = 0; i < MAX_CANDIDATES + 1; i++) {
      const id = `task-a${String(i).padStart(6, '0')}`
      records.upsert(row(id, `ボブの見積 ${i}`, 'u-bob', NEWER))
      records.replaceLinks(id, [
        ...(i <= 2000 ? [{ sourceId: id, name: 'related', position: 0, targetId: TARGET, targetPath: null }] : []),
        { sourceId: id, name: 'related', position: 1, targetId: WIDE, targetPath: null },
      ])
      // Each waits for alice, who cannot read it.
      records.writeState({ recordId: id, state: 'todo', fields: JSON.stringify({ assignee: 'u-alice', next_actor: 'u-alice' }), version: 1, updatedAt: NEWER }, 0)
    }
    records.writeState({ recordId: SHOWN, state: 'todo', fields: JSON.stringify({ assignee: 'u-alice', next_actor: 'u-alice' }), version: 1, updatedAt: TS }, 0)
  })
  // Counts how many candidates each call reads (the scan budget).
  const counted: CompanyDataSource = {
    ...source,
    forCompany: (id: string) => {
      const h = source.forCompany(id)
      const recs = h.records
      // Empty targets: the handle and its repositories are frozen.
      return new Proxy({} as typeof h, {
        get: (_t, k) => k !== 'records' ? Reflect.get(h, k) : new Proxy({} as typeof recs, {
          get: (_rt, rk) => rk === 'byIds' ? (ids: string[]) => { scanned.hydrated += ids.length; return recs.byIds(ids) }
            : rk !== 'candidates' ? Reflect.get(recs, rk) : (f: Parameters<typeof recs.candidates>[0], limit: number) => {
            const rows = recs.candidates(f, limit)
            scanned.asked = Math.max(scanned.asked, limit)
            scanned.read = Math.max(scanned.read, rows.length)
            return rows
          },
        }),
      })
    },
  }
  service = createRecordService({ companyData: counted, clock: { now: () => TS, nowMs: () => 0 }, indexer: { schedule: async () => {} } })
  find = createRecordFind({ companyData: counted })
}, 120_000)

describe('records the caller cannot read never take a readable one\'s place, and a spent budget says so', () => {
  it('the query and its count', () => {
    const q = ok(service.query(m('u-alice'), { type: 'task', text: '見積の確認' }))
    expect(q).toMatchObject({ total: 1 })
    expect(q.more).toBeUndefined()
    expect(q.records.map(r => r.id)).toEqual([SHOWN])
    // More candidates than the budget, the newest all bob's: 「続きあり」, never a count that looks complete.
    const c = ok(service.query(m('u-alice'), { type: 'task', countOnly: true }))
    expect(c.more).toBe(true)
    expect(ok(service.query(m('u-alice'), { type: 'task' })).more).toBe(true)
  })

  it('探す', () => {
    const r = ok(find.find(m('u-alice'), { text: '見積', today: '2026-12-13' }))
    expect(r.more).toBe(true)
    expect(r.hits.every(h => h.record.id === SHOWN || h.record.id === TARGET)).toBe(true)
  })

  it('「あなたの番」 and 「AI の番」', () => {
    const t = ok(service.myTurn(m('u-alice')))
    expect(t.more).toBe(true)
    expect(t.records.every(r => r.id === SHOWN)).toBe(true)
    expect(ok(service.myTurn(m('u-bob'))).more).toBeUndefined()
  })

  it('the detail\'s links from other records, and linkedTo', async () => {
    const d = ok(await service.get(m('u-alice'), TARGET))
    expect(d.links.map(l => l.record?.id)).toEqual([SHOWN])
    expect(ok(service.query(m('u-alice'), { linkedTo: { id: TARGET, hops: 1 } })).records.map(r => r.id)).toEqual([SHOWN])
  })

  it('links beyond the scan budget: 「続きあり」, and never more read than the budget', async () => {
    scanned.hydrated = 0
    const d = ok(await service.get(m('u-alice'), WIDE))
    expect(d.linksMore).toBe(true)
    expect(scanned.hydrated).toBeLessThanOrEqual(SCAN_CAP + 10)
    expect(ok(service.query(m('u-alice'), { linkedTo: { id: WIDE, hops: 1 } })).more).toBe(true)
    expect(ok(await service.get(m('u-alice'), TARGET)).linksMore).toBeUndefined()
  })

  it('no answer reads more candidates than the budget', () => {
    expect(SCAN_CAP).toBe(MAX_CANDIDATES)
    expect(scanned.asked).toBeGreaterThan(0)
    expect(scanned.asked).toBeLessThanOrEqual(SCAN_CAP + 1)
    expect(scanned.read).toBeLessThanOrEqual(SCAN_CAP + 1)
  })
})
