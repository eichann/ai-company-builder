/**
 * 探す (`POST /records/find`, `/records/find-home`; services/record-find.ts, records.md "探す").
 *
 * Guards:
 * - a hit carries its department, whether the caller is in it and its readable 案件;
 * - nothing the caller cannot read is found, counted in `total`, named as a hit's 案件 or
 *   counted in a summary (owner-only records, a private folder's records and files);
 * - a summary counts open やること, meetings, decisions and files of a 案件, and its next meeting;
 * - the empty tab lists only the caller's unfinished 案件 and their meetings of the window;
 * - a 相手's summary spans the other 相手 records of its identity (名寄せ) — only those the caller reads, so
 *   nothing is reached through one they cannot (design 2026-12-13 §9-5).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createRecordEngine, type RecordEngine } from '../../src/services/record-engine'
import { createRecordFind, departmentOf, type RecordFind } from '../../src/services/record-find'
import { createIdentityService } from '../../src/services/identities'
import { concernedOver } from '../helpers/concerned'
import type { Member } from '../../src/services/access'
import { canonicalTypeJson, parseTypeFile } from '../../../shared/core/record-types'

const TS = '2026-11-01T00:00:00.000Z'
const TODAY = '2026-11-03'
const PEOPLE = ['u-owner', 'u-alice', 'u-bob', 'u-carol']
let conn: Database.Database
let source: CompanyDataSource
let engine: RecordEngine
let find: RecordFind
const m = (userId: string): Member => ({ companyId: 'a', userId, role: userId === 'u-owner' ? 'owner' : 'member' })
const HUMAN = { kind: 'human' } as const

function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
const create = (who: string, body: Record<string, unknown>) => ok(engine.create(m(who), HUMAN, body)).record

/** A meeting as the minutes service would leave it (service-owned: written straight into the map). */
function meeting(id: string, title: string, at: string, fields: Record<string, unknown>, opts: { bundle?: string; scopeId?: string; path?: string } = {}) {
  conn.prepare('INSERT INTO records (company_id, id, type, type_version, scope_id, path, folder, title, summary, created_at, updated_at) VALUES (?, ?, ?, 4, ?, ?, ?, ?, ?, ?, ?)')
    .run('a', id, 'meeting', opts.scopeId ?? null, opts.path ?? null, opts.path ? null : '営業部', title, '', TS, TS)
  conn.prepare("INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES ('a', ?, 'read', ?, 1, ?)").run(id, JSON.stringify({ meeting_at: at, ...fields }), TS)
  if (opts.bundle) conn.prepare("INSERT INTO record_links (company_id, source_id, name, position, target_id, target_path) VALUES ('a', ?, 'bundle', 0, ?, NULL)").run(id, opts.bundle)
}

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  const clock = { now: () => TS, nowMs: () => 0 }
  engine = createRecordEngine({
    companyData: source, transactions: sqliteTransactions(conn), clock,
    ids: { newId: () => 'x', newToken: () => Math.random().toString(16).slice(2).padEnd(16, '0') },
    files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
    managedFolders: () => [],
    isMember: (_c, userId) => PEOPLE.includes(userId),
    roleOf: (_c, userId) => (userId === 'u-owner' ? 'owner' : PEOPLE.includes(userId) ? 'member' : null),
    notify: () => {},
  })
  find = createRecordFind({ companyData: source })
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('a-root', 'a', '', 'company', ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a-root-r', 'a-root', 'everyone', NULL, 1, 1, ?)").run(TS)
  // 営業部/評価: a private folder only u-carol reads.
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES ('a-priv', 'a', '営業部/評価', 'folder', 'a-repo', ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a-priv-e', 'a-priv', 'everyone', NULL, 0, 0, ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a-priv-c', 'a-priv', 'user', 'u-carol', 1, 1, ?)").run(TS)
  source.forCompany('a').records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(source.forCompany('a').records, TS)
})

describe('探す: records found by words', () => {
  it('carries the department, whether the caller is in it, and its 案件', () => {
    const p = create('u-alice', { type: 'project', title: 'サンプル社 研修導入', folder: '営業部', fields: { owner: 'u-alice' } })
    const t = create('u-alice', { type: 'task', title: '見積を直す', folder: '営業部/顧客', fields: { assignee: 'u-bob' }, links: { bundle: p.id } })
    create('u-alice', { type: 'task', title: '全社の見積ルール', fields: { assignee: 'u-alice' } })
    const r = ok(find.find(m('u-bob'), { text: '見積', today: TODAY }))
    expect(r.total).toBe(2)
    const hit = r.hits.find(h => h.record.id === t.id)!
    expect(hit).toMatchObject({ department: '営業部', mine: true, bundle: { id: p.id, title: 'サンプル社 研修導入' } })
    expect(r.hits.find(h => h.record.id !== t.id)).toMatchObject({ department: null, mine: false })
    expect(r.hits.every(h => !('bundle' in h) || h.record.id === t.id)).toBe(true)
  })

  it('never finds, counts or names what the caller cannot read', () => {
    create('u-alice', { type: 'task', title: '歯医者の見積', personal: true, fields: { assignee: 'u-alice' } })
    const pub = create('u-alice', { type: 'task', title: '見積を出す', fields: { assignee: 'u-alice' } })
    expect(ok(find.find(m('u-alice'), { text: '見積', today: TODAY })).total).toBe(2)
    // Owners included: an owner-only record is its owner's alone.
    for (const who of ['u-bob', 'u-owner']) {
      const r = ok(find.find(m(who), { text: '見積', today: TODAY }))
      expect(r.total).toBe(1)
      expect(r.hits.map(h => h.record.id)).toEqual([pub.id])
    }
  })

  it('a 案件 whose name holds the words gets a summary of what the caller reads', async () => {
    const p = create('u-alice', { type: 'project', title: 'サンプル社 研修導入', folder: '営業部', fields: { owner: 'u-alice' }, links: { files: ['営業部/見積.md'] } })
    // A link into the private folder (stored by an older app): a file u-bob cannot read.
    conn.prepare("INSERT INTO record_links (company_id, source_id, name, position, target_id, target_path) VALUES ('a', ?, 'files', 1, NULL, '営業部/評価/山田.md')").run(p.id)
    create('u-alice', { type: 'task', title: '見積を直す', fields: { assignee: 'u-bob' }, links: { bundle: p.id } })
    const done = create('u-alice', { type: 'task', title: 'お礼を送る', fields: { assignee: 'u-alice' }, links: { bundle: p.id } })
    ok(await engine.act(m('u-alice'), HUMAN, done.id, 'complete', { expectedVersion: done.version }))
    meeting('meeting-000001', '定例 1回目', '2026-10-30T10:00', {}, { bundle: p.id })
    meeting('meeting-000002', '定例 2回目', '2026-11-06T15:00', {}, { bundle: p.id })
    // Inside the private folder: never counted for someone outside it (and a public 案件 never reaches it anyway).
    meeting('meeting-000003', '評価の話', '2026-11-04T09:00', {}, { bundle: p.id, scopeId: 'a-priv', path: '営業部/評価/m.md' })
    const r = ok(find.find(m('u-bob'), { text: 'サンプル', today: TODAY }))
    expect(r.hubs).toHaveLength(1)
    const hub = r.hubs[0]
    expect(hub.counts).toEqual({ bundles: 0, openTasks: 1, meetings: 2, decisions: 0, files: 1 })
    expect(hub.nextMeetingAt).toBe('2026-11-06T15:00')
    expect(hub.memberIds).toHaveLength(2)
    // Words only in a task's name: no summary card.
    expect(ok(find.find(m('u-bob'), { text: '見積', today: TODAY })).hubs).toEqual([])
  })

  it('次の会議：今日の朝9時前（日本）の会議も今日の会議（UTC の前の日として落とさない、#766）', () => {
    const p = create('u-alice', { type: 'project', title: 'サンプル社 朝会', folder: '営業部', fields: { owner: 'u-alice' } })
    // 08:30 in Japan on TODAY = 23:30 UTC the day before.
    const early = new Date(Date.parse(`${TODAY}T08:30:00+09:00`)).toISOString()
    meeting('meeting-000011', '朝会', early, {}, { bundle: p.id })
    const hub = ok(find.find(m('u-alice'), { text: 'サンプル社 朝会', today: TODAY })).hubs[0]
    expect(hub?.nextMeetingAt).toBe(early)
  })

  it('refuses words that are missing or too long, and a missing day', () => {
    expect(find.find(m('u-bob'), { text: '', today: TODAY })).toMatchObject({ ok: false, kind: 'bad-request' })
    expect(find.find(m('u-bob'), { text: 'あ'.repeat(101), today: TODAY })).toMatchObject({ ok: false, kind: 'bad-request' })
    expect(find.find(m('u-bob'), { text: '見積' })).toMatchObject({ ok: false, kind: 'bad-request' })
  })
})

describe('探す with nothing typed', () => {
  it('lists the caller’s unfinished 案件 and their meetings of the window', async () => {
    const mine = create('u-bob', { type: 'project', title: '自分の案件', folder: '営業部', fields: { owner: 'u-bob' } })
    create('u-alice', { type: 'project', title: 'ほかの人の案件', folder: '営業部', fields: { owner: 'u-alice' } })
    const over = create('u-bob', { type: 'project', title: '終わった案件', folder: '営業部', fields: { owner: 'u-bob' } })
    ok(await engine.act(m('u-bob'), HUMAN, over.id, 'finish', { expectedVersion: over.version }))
    meeting('meeting-000011', 'あしたの会議', '2026-11-04T10:00', { attendees: '["u-bob"]' })
    meeting('meeting-000012', 'きのうの会議', '2026-11-02T10:00', { assignee: 'u-bob' })
    meeting('meeting-000013', '来月の会議', '2026-12-04T10:00', { assignee: 'u-bob' })
    meeting('meeting-000014', 'ほかの人の会議', '2026-11-04T11:00', { assignee: 'u-alice' })
    meeting('meeting-000015', '評価の会議', '2026-11-04T12:00', { attendees: '["u-bob"]' }, { scopeId: 'a-priv', path: '営業部/評価/m2.md' })
    const home = ok(find.home(m('u-bob'), { today: TODAY, from: '2026-11-02', to: '2026-11-10' }))
    expect(home.bundles.map(b => b.record.id)).toEqual([mine.id])
    expect(home.meetings.map(h => h.record.title)).toEqual(['きのうの会議', 'あしたの会議'])
  })
})

describe('a 相手 across its identity (名寄せ, design 2026-12-13 §9-5)', () => {
  const CUSTOMER = '---\nlabel: 顧客\nversion: 1\nstorage: server\nimplements: [actor]\nfields:\n  counterpart_kind: { label: 会社か人か, kind: choice, options: [company, person], source: server }\n  domain: { label: ドメイン, kind: text, source: server }\n  email: { label: メール, kind: text, source: server }\nstates: [active]\n---\n'
  function customer(id: string, title: string, opts: { owner?: string; domain?: string; email?: string } = {}) {
    const records = source.forCompany('a').records
    records.upsert({ id, type: 'customer', typeVersion: 1, scopeId: null, path: null, folder: null, personalOwner: opts.owner ?? null, title, summary: '', createdAt: TS, updatedAt: TS, removedAt: null })
    const fields = { counterpart_kind: 'company', domain: opts.domain ?? 'a-corp.example', ...(opts.email ? { email: opts.email } : {}) }
    records.writeState({ recordId: id, state: 'active', fields: JSON.stringify(fields), version: 1, updatedAt: TS }, 0)
  }
  function useIdentities() {
    const identities = createIdentityService({
      companyData: source, transactions: sqliteTransactions(conn), clock: { now: () => TS, nowMs: () => 0 },
      ids: { newId: (() => { let n = 0; return () => `ident-${++n}` })(), newToken: () => 'x' }, concerned: concernedOver(source),
    })
    find = createRecordFind({ companyData: source, sameActor: (member, ids, leaveOut) => identities.sameActor(member, ids, leaveOut) })
  }
  function defineCustomer() {
    const t = parseTypeFile('customer', CUSTOMER)
    if (!t.ok) throw new Error(t.errors.join())
    source.forCompany('a').records.insertTypeVersion({ name: 'customer', version: 1, definition: canonicalTypeJson(t.definition), source: 'file', commitSha: null, createdAt: TS })
  }

  it('counts what the other 相手 records of its identity hold — never through one the caller cannot read', () => {
    defineCustomer()
    useIdentities()
    customer('customer-000001', '株式会社エー')
    customer('customer-000002', '株式会社エー（請求）')
    // u-alice's own record of the same company: nobody else reads it.
    customer('customer-000003', 'エー社（自分用）', { owner: 'u-alice' })
    customer('customer-000004', 'ほかの会社 エー商店', { domain: 'b-corp.example' })
    create('u-alice', { type: 'task', title: '見積を出す', fields: { assignee: 'u-alice' }, links: { counterpart: 'customer-000001' } })
    create('u-alice', { type: 'task', title: '請求を直す', fields: { assignee: 'u-alice' }, links: { counterpart: 'customer-000002' } })
    // Readable by everyone, but linked only to u-alice's own record: reached only through it.
    create('u-alice', { type: 'task', title: '下調べ', fields: { assignee: 'u-alice' }, links: { counterpart: 'customer-000003' } })
    create('u-alice', { type: 'task', title: '別の会社の件', fields: { assignee: 'u-alice' }, links: { counterpart: 'customer-000004' } })
    const hubOf = (who: string) => ok(find.find(m(who), { text: '株式会社エー', today: TODAY })).hubs.find(h => h.id === 'customer-000001')!
    expect(hubOf('u-bob').counts.openTasks).toBe(2)
    expect(hubOf('u-alice').counts.openTasks).toBe(3)
    // Another company's work never shows, and a 相手 alone in its identity is as before.
    expect(ok(find.find(m('u-bob'), { text: 'エー商店', today: TODAY })).hubs[0].counts.openTasks).toBe(1)
  })

  it('never puts together two records the caller reads only through one they cannot (agy 2026-12-14)', () => {
    defineCustomer()
    useIdentities()
    // u-alice's own record ties the two others: its domain is 000002's, its address is 000003's (joined first: oldest id).
    customer('customer-000001', 'エー社（自分用）', { owner: 'u-alice', email: 'keiri@a-corp.example' })
    customer('customer-000002', '株式会社エー')
    customer('customer-000003', '株式会社エー経理', { domain: 'a-corp-keiri.example', email: 'keiri@a-corp.example' })
    create('u-alice', { type: 'task', title: '見積を出す', fields: { assignee: 'u-alice' }, links: { counterpart: 'customer-000002' } })
    create('u-alice', { type: 'task', title: '請求を直す', fields: { assignee: 'u-alice' }, links: { counterpart: 'customer-000003' } })
    const hubOf = (who: string) => ok(find.find(m(who), { text: '株式会社エー', today: TODAY })).hubs.find(h => h.id === 'customer-000002')!
    expect(hubOf('u-alice').counts.openTasks).toBe(2)
    expect(hubOf('u-bob').counts.openTasks).toBe(1)
  })

  it('never goes on from a 相手 left behind by an old connection (agy 2026-12-14)', () => {
    defineCustomer()
    useIdentities()
    customer('customer-000001', '株式会社エー')
    customer('customer-000002', 'エー社（前の接続）')
    create('u-alice', { type: 'task', title: '見積を出す', fields: { assignee: 'u-alice' }, links: { counterpart: 'customer-000001' } })
    create('u-alice', { type: 'task', title: '前の接続の件', fields: { assignee: 'u-alice' }, links: { counterpart: 'customer-000002' } })
    const hub = () => ok(find.find(m('u-alice'), { text: '株式会社エー', today: TODAY })).hubs.find(h => h.id === 'customer-000001')!
    expect(hub().counts.openTasks).toBe(2)
    // customer-000002 came from a connection the company no longer has.
    conn.prepare("INSERT INTO plugin_external_links (company_id, plugin_id, connection_id, account_id, object, external_id, record_id, seen_at) VALUES ('a', 'p', 'gone', 'acc', 'company', 'x1', 'customer-000002', ?)").run(TS)
    expect(hub().counts.openTasks).toBe(1)
  })

  it('an old connection\'s 相手 ties no two others either (Codex 2026-12-14)', () => {
    defineCustomer()
    useIdentities()
    // The old connection's record joins first: its domain is 000002's, its address 000003's.
    customer('customer-000001', 'エー社（前の接続）', { email: 'keiri@a-corp.example' })
    customer('customer-000002', '株式会社エー')
    customer('customer-000003', '株式会社エー経理', { domain: 'a-corp-keiri.example', email: 'keiri@a-corp.example' })
    conn.prepare("INSERT INTO plugin_external_links (company_id, plugin_id, connection_id, account_id, object, external_id, record_id, seen_at) VALUES ('a', 'p', 'gone', 'acc', 'company', 'x1', 'customer-000001', ?)").run(TS)
    create('u-alice', { type: 'task', title: '見積を出す', fields: { assignee: 'u-alice' }, links: { counterpart: 'customer-000002' } })
    create('u-alice', { type: 'task', title: '請求を直す', fields: { assignee: 'u-alice' }, links: { counterpart: 'customer-000003' } })
    const hub = ok(find.find(m('u-alice'), { text: '株式会社エー', today: TODAY })).hubs.find(h => h.id === 'customer-000002')!
    expect(hub.counts.openTasks).toBe(1)
  })
})

describe('departmentOf', () => {
  it('reads the first folder of a path or a server-only folder', () => {
    expect(departmentOf({ path: '営業部/顧客/a.md', folder: null })).toBe('営業部')
    expect(departmentOf({ path: 'README.md', folder: null })).toBeNull()
    expect(departmentOf({ path: null, folder: '営業部/顧客' })).toBe('営業部')
    expect(departmentOf({ path: null, folder: '' })).toBeNull()
    expect(departmentOf({ path: null, folder: null })).toBeNull()
  })
})
