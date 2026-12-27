/**
 * Approval requests and drafts (records read by their people) in a readable record's 経緯 and in a cut query
 * (security review 2026-12-13 #1, with records.md "Links in 経緯 and versions" and "No leaks").
 *
 * Guards too: a record detail repeats a send-back reason only from the ledger entries this reader is shown —
 * when that judgement carries no reason, the detail carries none either.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { applyRecordChanges, ensureCoreTypes } from '../../src/services/record-index'
import { createRecordEngine, type ActorInput, type RecordEngine } from '../../src/services/record-engine'
import type { Member } from '../../src/services/access'
import { createRecordService } from '../../src/services/records'
import { concernedOver } from '../helpers/concerned'

const TS = '2026-12-13T00:00:00.000Z'
const PEOPLE = ['u-owner', 'u-alice', 'u-mallory']
let conn: Database.Database
let source: CompanyDataSource
let engine: RecordEngine
let tick = 0
const at = () => `2026-12-13T00:00:${String(tick++ % 60).padStart(2, '0')}.000Z`
const m = (userId: string): Member => ({ companyId: 'a', userId, role: userId === 'u-owner' ? 'owner' : 'member' })
const HUMAN: ActorInput = { kind: 'human' }

function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}

const EFFORT = `---
label: プロジェクト
version: 1
storage: server
implements: [bundle]
fields:
  owner:   { label: 責任者, kind: person, source: server }
  purpose: { label: 目的, kind: text, source: server }
states: [active, done]
final: [done]
---
`

const version = (id: string) => source.forCompany('a').records.ledger(id).at(-1)!.version
const historyText = (who: string, id: string) => JSON.stringify(ok(engine.history(m(who), id)).entries)

beforeEach(() => {
  tick = 0
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  engine = createRecordEngine({
    companyData: source, transactions: sqliteTransactions(conn), clock: { now: at, nowMs: () => 0 },
    ids: { newId: () => crypto.randomUUID(), newToken: () => Math.random().toString(16).slice(2).padEnd(16, '0') },
    files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
    managedFolders: () => [],
    isMember: (_c, userId) => PEOPLE.includes(userId),
    roleOf: (_c, userId) => (userId === 'u-owner' ? 'owner' : PEOPLE.includes(userId) ? 'member' : null),
    notify: () => {},
    concerned: concernedOver(source),
  })
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('a-root', 'a', '', 'company', ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a-root-r', 'a-root', 'everyone', NULL, 1, 1, ?)").run(TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('a-sales', 'a', '営業', 'folder', ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a-sales-e', 'a-sales', 'everyone', NULL, 1, 1, ?)").run(TS)
  const records = source.forCompany('a').records
  records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records, TS)
  sqliteTransactions(conn).run(() => applyRecordChanges(records, {
    repoKey: 'company', scopeId: null, prefix: '', full: false, tip: 'a'.repeat(40), at: at(), scopes: source.forCompany('a').scopes.listWithRules(),
    changes: [{ path: '.acb/types/effort.md', text: EFFORT }],
  }))
})




let seq = 0
function raw(type: string, folder: string | null, state: string, fields: Record<string, unknown>, at = TS): string {
  const id = `${type}-${String(++seq).padStart(16, '0')}`
  conn.prepare('INSERT INTO records (company_id, id, type, scope_id, path, folder, personal_owner, title, created_at, updated_at) VALUES (?, ?, ?, NULL, NULL, ?, NULL, ?, ?, ?)').run('a', id, type, folder, `秘密の件 ${id}`, at, at)
  conn.prepare('INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES (?, ?, ?, ?, 1, ?)').run('a', id, state, JSON.stringify(fields), at)
  return id
}

describe('records read by their people, in 経緯 and in a cut query', () => {
  it('history of a readable task names no approval / draft its reader does not read', async () => {
    const t = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '見積を出す', state: 'preparing', fields: { assignee: 'u-mallory' } })).record
    const draft = raw('outbound_message', null, 'draft', { requested_by: 'u-alice' })
    const approval = raw('approval', null, 'pending', { requested_by: 'u-alice', assignee: 'u-owner', operation: 'x.y', approver_rule: 'admin' })
    ok(await engine.act(m('u-alice'), { kind: 'ai', source: 'claude-code', conversationId: 'c' }, t.id, 'finish_prep', { args: { prep_summary: '用意しました' }, links: { prepared: [draft, approval] }, expectedVersion: version(t.id) }))
    const mallory = historyText('u-mallory', t.id)
    expect(mallory).not.toContain(draft)
    expect(mallory).not.toContain(approval)
    const alice = historyText('u-alice', t.id)
    expect(alice).toContain(draft)
    expect(alice).toContain(approval)
    const detail = JSON.stringify(ok(engine.history(m('u-mallory'), t.id)))
    expect(detail).not.toContain('秘密の件')
  })

  it('the query cuts after the approval rule: hidden newer requests never push a readable one out nor count', () => {
    const mine = raw('approval', null, 'pending', { requested_by: 'u-mallory', assignee: 'u-owner', operation: 'x.y', approver_rule: 'admin' }, '2026-12-01T00:00:00.000Z')
    for (let i = 0; i < 30; i++) raw('approval', null, 'pending', { requested_by: 'u-alice', assignee: 'u-owner', operation: 'x.y', approver_rule: 'admin' }, '2026-12-10T00:00:00.000Z')
    const service = createRecordService({ companyData: source, concerned: concernedOver(source), clock: { now: () => TS, nowMs: () => 0 }, indexer: { schedule: async () => {} } })
    const q = ok(service.query(m('u-mallory'), { type: 'approval', limit: 5 }))
    expect(q.total).toBe(1)
    expect(q.records.map(r => r.id)).toEqual([mine])
    expect(ok(service.query(m('u-mallory'), { type: 'approval', countOnly: true })).total).toBe(1)
    expect(ok(service.query(m('u-alice'), { type: 'approval', countOnly: true })).total).toBe(30)
  })

  it('a detail repeats a send-back reason only as the shown ledger carries it, and only for one record opened', async () => {
    const approval = raw('approval', null, 'sent_back', { requested_by: 'u-alice', assignee: 'u-owner', operation: 'x.y', approver_rule: 'admin' })
    let note = ''
    let ledgerReads = 0
    const service = createRecordService({
      companyData: source, concerned: concernedOver(source), clock: { now: () => TS, nowMs: () => 0 }, indexer: { schedule: async () => {} },
      shownHistory: () => { ledgerReads++; return { ok: true, value: { entries: [{ action: 'send_back', toState: 'sent_back', actorId: 'u-owner', at: TS, note }] } } },
    })
    const read = async () => ok(await service.get(m('u-alice'), approval))
    expect((await read()).sentBack).toBeUndefined()
    note = '金額の根拠が足りません'
    expect((await read()).sentBack).toEqual({ by: 'u-owner', at: TS, reason: note })
    ledgerReads = 0
    expect(ok(service.detailNow(m('u-alice'), approval)).sentBack).toBeUndefined()
    expect(ledgerReads).toBe(0)
  })
})
