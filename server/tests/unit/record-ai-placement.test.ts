/**
 * Where the member's AI puts a request it makes (records.md "Where the AI puts a request",
 * owner decision 2026-11-03): `recordEngine.createByAi`, the engine behind
 * `POST /api/records-ai/item` (tool records_create).
 *
 * Guards:
 * - nothing said about anyone → owner-only, the member as assignee (their turn), and nobody
 *   else — another member, the owner, an admin — finds it;
 * - another member in any person field (担当・確かめる人・頼んだ人・責任者…) → refused, 403 `AI_ASKS_BY_CARD`, nothing
 *   written, before any other check (とまり design D7, piece U4: the 「頼む案」 card asks them); a person's own create still
 *   may; a meeting's homework (a task linking a meeting the member reads, not started in 準備中) keeps the minutes'
 *   own rules; a meeting not read, removed or of another kind, and a type without the proposal rule, count as none;
 * - a department asked for (`personal: false`) → the consultation's department (`defaultFolder`), else the
 *   member's own (所属), the member assigned; no department at all → refused;
 * - nothing given and nobody else named (any type the member may keep for themself) → owner-only, and the
 *   answer says so; otherwise (a plugin's type) → refused (`PLACE_REQUIRED`, naming nothing), unless an owner / admin
 *   chose who sees the plugin's records and the member asked for it (owner decisions 2026-12-12 and 2026-12-27);
 * - **the AI never makes what the whole company sees** (owner decision 2026-12-11), whatever is said —
 *   `place: 'company'`, a released app's 全社 tab (`defaultPlace`), nothing — and nothing is written; only a record
 *   made for a 案件 (or a meeting) a person already shows to the whole company goes there; a person still may;
 * - a folder the AI names wins over the default; the default is checked like any folder (a private
 *   one is refused, never placed company-wide instead);
 * - the answer says where it went (`placed`), for the AI to tell the member;
 * - a person's create (the list's line, a session) keeps its own rules: no defaults.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createRecordEngine, createServiceRecordWriter, type ActorInput, type RecordEngine, type ServiceCreateInput } from '../../src/services/record-engine'
import { createRecordService, type RecordService } from '../../src/services/records'
import type { Member } from '../../src/services/access'
import { canonicalTypeJson, implementsInterface, parseTypeFile } from '../../../shared/core/record-types'
import { MESSAGE_SOURCE_TYPES, SERVICE_OWNED_TYPES } from '../../../shared/core/core-types'
import { currentTypes } from '../../src/services/record-index'
import { concernedOver } from '../helpers/concerned'

const TS = '2026-11-03T00:00:00.000Z'
let conn: Database.Database
let source: CompanyDataSource
let engine: RecordEngine
let service: RecordService

const PEOPLE = ['u-owner', 'u-admin', 'u-alice', 'u-bob', 'u-mallory']
const ROLES: Record<string, string> = { 'u-owner': 'owner', 'u-admin': 'admin' }
const m = (userId: string): Member => ({ companyId: 'a', userId, role: ROLES[userId] ?? 'member' })
const AI: ActorInput = { kind: 'ai', source: 'claude-code', conversationId: 'conv-1' }
const HUMAN: ActorInput = { kind: 'human' }

function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}

function rule(id: string, scope: string, type: 'everyone' | 'user', subject: string | null, read: 0 | 1) {
  conn.prepare('INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, scope, type, subject, read, read, TS)
}

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  let tick = 0
  const clock = { now: () => `2026-11-03T01:00:${String(tick++ % 60).padStart(2, '0')}.000Z`, nowMs: () => 0 }
  engine = createRecordEngine({
    companyData: source,
    transactions: sqliteTransactions(conn),
    clock,
    ids: { newId: () => 'x', newToken: () => Math.random().toString(16).slice(2).padEnd(16, '0') },
    files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
    managedFolders: () => [],
    isMember: (_c, userId) => PEOPLE.includes(userId),
    roleOf: (_c, userId) => (PEOPLE.includes(userId) ? ROLES[userId] ?? 'member' : null),
    notify: () => {},
  })
  service = createRecordService({ companyData: source, clock, indexer: { schedule: async () => {} } })
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('root', 'a', '', 'company', ?)").run(TS)
  rule('root-r', 'root', 'everyone', null, 1)
  // コンテンツ: a department u-mallory cannot read. 経理部: a private folder only u-alice reads.
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('c', 'a', 'コンテンツ', 'folder', ?)").run(TS)
  rule('c-e', 'c', 'everyone', null, 1)
  rule('c-m', 'c', 'user', 'u-mallory', 0)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES ('p', 'a', '経理部', 'folder', 'a-repo', ?)").run(TS)
  rule('p-e', 'p', 'everyone', null, 0)
  rule('p-a', 'p', 'user', 'u-alice', 1)
  const records = source.forCompany('a').records
  records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records, TS)
  // A business plugin's type (never owner-only) and a company's own type that is neither a request nor a まとまり.
  for (const [name, text, src] of [
    ['deal', '---\nlabel: 案件\nversion: 1\nstorage: server\nfields:\n  contact: { label: 担当, kind: person, source: server }\nstates: [open]\n---\n', 'plugin'],
    ['memo', '---\nlabel: メモ\nversion: 1\nstorage: server\nfields:\n  writer: { label: 書いた人, kind: person, source: server }\nstates: [open]\n---\n', 'file'],
  ] as const) {
    const t = parseTypeFile(name, text)
    if (!t.ok) throw new Error(t.errors.join())
    records.insertTypeVersion({ name, version: 1, definition: canonicalTypeJson(t.definition), source: src, commitSha: null, createdAt: TS })
  }
})

/** The same engine with other deps (the 全社 gate). */
function withDeps(extra: Partial<Parameters<typeof createRecordEngine>[0]>): RecordEngine {
  return createRecordEngine({
    companyData: source, transactions: sqliteTransactions(conn),
    clock: { now: () => TS, nowMs: () => 0 },
    ids: { newId: () => 'x', newToken: () => Math.random().toString(16).slice(2).padEnd(16, '0') },
    files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
    managedFolders: () => [], isMember: (_c, u) => PEOPLE.includes(u), roleOf: (_c, u) => (PEOPLE.includes(u) ? ROLES[u] ?? 'member' : null), notify: () => {},
    ...extra,
  })
}

const ids = (who: string) => ok(service.query(m(who), { type: 'task' })).records.map(r => r.id)

describe('a task the member’s AI makes about the member alone', () => {
  it('is owner-only, the member’s own turn, and the answer says so', () => {
    const made = ok(engine.createByAi(m('u-alice'), AI, { type: 'task', title: 'テスト自分用', defaultFolder: 'コンテンツ' }))
    expect(made.placed).toEqual({ personal: true, folder: null })
    expect(made.record).toMatchObject({ personal: true, fields: { assignee: 'u-alice', requested_by: 'u-alice', next_actor: 'u-alice' } })
    expect(ok(service.myTurn(m('u-alice'))).records.map(r => r.id)).toEqual([made.record.id])
  })

  it('the member named as assignee is the same', () => {
    const made = ok(engine.createByAi(m('u-alice'), AI, { type: 'task', title: '自分で', fields: { assignee: 'u-alice' }, defaultFolder: 'コンテンツ' }))
    expect(made.placed).toEqual({ personal: true, folder: null })
  })

  it('nobody else finds it: another member, the owner, an admin', async () => {
    const made = ok(engine.createByAi(m('u-alice'), AI, { type: 'task', title: 'テスト自分用' }))
    expect(ids('u-alice')).toEqual([made.record.id])
    for (const who of ['u-bob', 'u-owner', 'u-admin']) {
      expect(ids(who)).toEqual([])
      expect((await service.get(m(who), made.record.id)).ok).toBe(false)
      expect(ok(service.myTurn(m(who))).records).toEqual([])
    }
  })
})

describe('another person, or a department asked for', () => {
  it('another person named → refused (U4: the 「頼む案」 card asks them); nothing written, the member’s own press still can', () => {
    for (const fields of [{ assignee: 'u-bob' }, { reviewer: 'u-bob' }, { requested_by: 'u-bob' }]) {
      const r = engine.createByAi(m('u-alice'), AI, { type: 'task', title: '原稿を見る', fields, defaultFolder: 'コンテンツ' })
      expect(r).toMatchObject({ ok: false, kind: 'forbidden', body: { code: 'AI_ASKS_BY_CARD' } })
    }
    for (const who of ['u-alice', 'u-bob', 'u-owner']) expect(ids(who)).toEqual([])
    const made = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '原稿を見る', fields: { assignee: 'u-bob' }, folder: 'コンテンツ' }))
    expect(ids('u-bob')).toEqual([made.record.id])
  })

  it('the member themself named is not someone else', () => {
    const made = ok(engine.createByAi(m('u-alice'), AI, { type: 'task', title: '自分の', fields: { assignee: 'u-alice', reviewer: 'u-alice' } }))
    expect(made.placed).toEqual({ personal: true, folder: null })
  })

  it('「部署のやることにして」 (personal: false) without an assignee → the department, the member assigned', () => {
    const made = ok(engine.createByAi(m('u-alice'), AI, { type: 'task', title: '棚卸し', personal: false, defaultFolder: 'コンテンツ' }))
    expect(made.placed).toEqual({ personal: false, folder: 'コンテンツ' })
    expect(made.record.fields).toMatchObject({ assignee: 'u-alice', next_actor: 'u-alice' })
  })

  it('no department said or on screen → the member’s own department, the first when several', () => {
    department('d-sales', '営業部', 1, ['u-alice'])
    department('d-content', 'コンテンツ', 0, ['u-alice', 'u-mallory'])
    for (const hint of [{}, { defaultPlace: 'company' }]) {
      const made = ok(engine.createByAi(m('u-alice'), AI, { type: 'task', title: '棚卸し', personal: false, ...hint }))
      expect(made.placed).toEqual({ personal: false, folder: 'コンテンツ' })
      expect(made.record.fields.assignee).toBe('u-alice')
      expect(ids('u-mallory')).toEqual([])
    }
    // Their own department when it is a folder they cannot use (u-mallory may not read コンテンツ): refused, never placed elsewhere.
    expect(engine.createByAi(m('u-mallory'), AI, { type: 'task', title: 'x', personal: false })).toMatchObject({ ok: false, body: { code: 'FOLDER_NOT_PLACEABLE' } })
  })

  it('the department on screen is never overridden by the 全社 hint', () => {
    const made = ok(engine.createByAi(m('u-alice'), AI, { type: 'task', title: 'x', personal: false, defaultFolder: 'コンテンツ', defaultPlace: 'company' }))
    expect(made.placed).toEqual({ personal: false, folder: 'コンテンツ' })
  })

  it('a folder the AI names wins over the default', () => {
    const made = ok(engine.createByAi(m('u-alice'), AI, { type: 'task', title: 'x', personal: false, folder: 'コンテンツ', defaultFolder: '営業部' }))
    expect(made.placed?.folder).toBe('コンテンツ')
  })

  it('the default is checked like any folder: a private one is refused, never placed company-wide', () => {
    const r = engine.createByAi(m('u-alice'), AI, { type: 'task', title: 'x', personal: false, defaultFolder: '経理部' })
    expect(r).toMatchObject({ ok: false, body: { code: 'FOLDER_NOT_PLACEABLE' } })
    expect(ids('u-owner')).toEqual([])
  })
})

describe('the AI never names someone else (U4, とまり design D7): the 「頼む案」 card asks them', () => {
  const writer = () => createServiceRecordWriter({
    companyData: source, transactions: sqliteTransactions(conn), clock: { now: () => TS, nowMs: () => 0 },
    ids: { newId: () => 'x', newToken: () => Math.random().toString(16).slice(2).padEnd(16, '0') },
    files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
    managedFolders: () => [], isMember: (_c, u) => PEOPLE.includes(u), roleOf: (_c, u) => (PEOPLE.includes(u) ? ROLES[u] ?? 'member' : null), notify: () => {},
  })
  function meeting(place: { folder: string | null } | { members: string[] }): string {
    const made = writer().create('a', { type: 'meeting', title: '定例', fields: {}, actor: { id: 'u-alice', kind: 'human', source: null }, ...place } as ServiceCreateInput)
    if (!made.ok) throw new Error(made.reason)
    return made.record.id
  }

  it('refused before every other check: a folder the member cannot use, a gate, a plugin’s type — always the same answer', () => {
    const gated = withDeps({ placeRequired: () => true })
    for (const [e, body] of [
      [engine, { type: 'task', title: 'x', fields: { assignee: 'u-bob' }, defaultFolder: '経理部' }],
      [engine, { type: 'task', title: 'x', fields: { assignee: 'u-mallory' }, defaultFolder: 'コンテンツ' }],
      [gated, { type: 'task', title: 'x', fields: { assignee: 'u-bob' } }],
      [engine, { type: 'deal', title: 'x', fields: { contact: 'u-bob' }, folder: 'コンテンツ' }],
    ] as const) {
      const r = e.createByAi(m('u-alice'), AI, body)
      expect(r).toMatchObject({ ok: false, kind: 'forbidden', body: { code: 'AI_ASKS_BY_CARD' } })
      // Names no one and no place.
      expect(JSON.stringify(r)).not.toMatch(/u-bob|u-mallory|経理部|コンテンツ/)
    }
  })

  it('a meeting’s output the member reads: the minutes’ own rules (homework for someone, also one who was not there)', () => {
    const shared = meeting({ folder: 'コンテンツ' })
    const listed = meeting({ members: ['u-alice', 'u-bob'] })
    expect(ok(engine.createByAi(m('u-alice'), AI, { type: 'task', title: '宿題', fields: { assignee: 'u-bob' }, links: { meeting: shared } })).record.fields.assignee).toBe('u-bob')
    expect(ok(engine.createByAi(m('u-alice'), AI, { type: 'task', title: '宿題2', fields: { assignee: 'u-admin' }, links: { meeting: listed } })).record.fields.assignee).toBe('u-admin')
  })

  it('a meeting the member does not read counts as none: the same answer as no meeting, nothing written', () => {
    const notMine = meeting({ members: ['u-bob'] })
    const asIfNone = engine.createByAi(m('u-alice'), AI, { type: 'task', title: '宿題', fields: { assignee: 'u-bob' } })
    const unread = engine.createByAi(m('u-alice'), AI, { type: 'task', title: '宿題', fields: { assignee: 'u-bob' }, links: { meeting: notMine } })
    const missing = engine.createByAi(m('u-alice'), AI, { type: 'task', title: '宿題', fields: { assignee: 'u-bob' }, links: { meeting: 'meeting-zzzzzzzzzzzz' } })
    expect(unread).toEqual(asIfNone)
    expect(missing).toEqual(asIfNone)
    expect(asIfNone).toMatchObject({ ok: false, body: { code: 'AI_ASKS_BY_CARD' } })
    expect(ids('u-bob')).toEqual([])
  })

  it('only as homework the proposal rule decides: never starting in 準備中 (the AI could hand it on itself), never a removed meeting, a non-meeting id or a type without the rule', () => {
    const shared = meeting({ folder: 'コンテンツ' })
    expect(engine.createByAi(m('u-alice'), AI, { type: 'task', title: '宿題', state: 'preparing', fields: { assignee: 'u-bob' }, links: { meeting: shared } }))
      .toMatchObject({ ok: false, body: { code: 'AI_ASKS_BY_CARD' } })
    const task = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: 'もと', folder: 'コンテンツ' })).record.id
    expect(engine.createByAi(m('u-alice'), AI, { type: 'task', title: '宿題', fields: { assignee: 'u-bob' }, links: { meeting: task } }))
      .toMatchObject({ ok: false, body: { code: 'AI_ASKS_BY_CARD' } })
    const gone = meeting({ folder: 'コンテンツ' })
    conn.prepare('UPDATE records SET removed_at = ? WHERE company_id = ? AND id = ?').run(TS, 'a', gone)
    expect(engine.createByAi(m('u-alice'), AI, { type: 'task', title: '宿題', fields: { assignee: 'u-bob' }, links: { meeting: gone } }))
      .toMatchObject({ ok: false, body: { code: 'AI_ASKS_BY_CARD' } })
    // A business plugin's type with a meeting link: no proposal rule, so no exception.
    const t = parseTypeFile('visit', '---\nlabel: 訪問\nversion: 1\nstorage: server\nfields:\n  visitor: { label: 行く人, kind: person, source: server }\nlinks:\n  meeting: { label: 会議, target: meeting, cardinality: one }\nstates: [open]\n---\n')
    if (!t.ok) throw new Error(t.errors.join())
    source.forCompany('a').records.insertTypeVersion({ name: 'visit', version: 1, definition: canonicalTypeJson(t.definition), source: 'plugin', commitSha: null, createdAt: TS })
    expect(engine.createByAi(m('u-alice'), AI, { type: 'visit', title: '訪問', folder: 'コンテンツ', fields: { visitor: 'u-bob' }, links: { meeting: shared } }))
      .toMatchObject({ ok: false, body: { code: 'AI_ASKS_BY_CARD' } })
    expect(ids('u-bob')).toEqual([task])
  })

  it('a link that is not to a meeting does not make it a meeting’s output', () => {
    const mine = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: 'もと', folder: 'コンテンツ' })).record.id
    expect(engine.createByAi(m('u-alice'), AI, { type: 'task', title: 'x', fields: { assignee: 'u-bob' }, links: { related: mine } }))
      .toMatchObject({ ok: false, body: { code: 'AI_ASKS_BY_CARD' } })
  })
})

/** A department (folder `name`, the `order`-th) with its members. */
function department(id: string, name: string, order: number, members: string[]) {
  conn.prepare('INSERT INTO departments (id, company_id, name, folder, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, 'a', name, name, order, TS, TS)
  for (const u of members) conn.prepare('INSERT INTO department_members (company_id, department_id, user_id, created_at) VALUES (?, ?, ?, ?)').run('a', id, u, TS)
}

describe('the AI giving no place (records.md "全社 is a choice", "The AI never makes it company-wide")', () => {
  it('a project with no department of the member’s and no screen → owner-only, said in the answer', () => {
    const made = ok(engine.createByAi(m('u-owner'), AI, { type: 'project', title: '新しい取り組み' }))
    expect(made.placed).toEqual({ personal: true, folder: null })
    for (const who of ['u-alice', 'u-admin']) expect(ok(service.query(m(who), { type: 'project' })).records).toEqual([])
  })

  it('the same on a released app’s 全社 tab (`defaultPlace`): a tab is not a person choosing everyone', () => {
    const made = ok(engine.createByAi(m('u-owner'), AI, { type: 'project', title: '新しい取り組み', defaultPlace: 'company' }))
    expect(made.placed).toEqual({ personal: true, folder: null })
    expect(ok(service.query(m('u-mallory'), { type: 'project' })).records).toEqual([])
  })

  it('`place: company`, or a department asked for with none of the member’s → refused in words for the member, nothing written; a person’s own still goes', () => {
    for (const type of ['task', 'project', 'memo', 'deal']) {
      for (const said of [{ place: 'company' }, { place: 'company', personal: false, defaultFolder: 'コンテンツ' }, { personal: false }, { personal: false, defaultPlace: 'company' }]) {
        const r = engine.createByAi(m('u-alice'), AI, { type, title: '秘密の題', ...said })
        expect(r, `${type} ${JSON.stringify(said)}`).toMatchObject({ ok: false, kind: 'bad-request', body: { code: 'PLACE_REQUIRED' } })
        const words = JSON.stringify(r)
        expect(words).toContain('どの部署に置くか')
        expect(words).not.toContain('秘密の題')
        expect(words).not.toContain('コンテンツ')
        // The member alone is offered only where it is possible (never a business plugin's type).
        expect(words.includes('あなただけに見える記録としてなら')).toBe(type !== 'deal')
      }
      expect(ok(service.query(m('u-alice'), { type })).records).toEqual([])
      expect(ok(engine.create(m('u-alice'), HUMAN, { type, title: '全員へ', place: 'company' })).placed).toEqual({ personal: false, folder: null })
    }
    expect(engine.createByAi(m('u-alice'), AI, { type: 'task', title: 'x', place: 'company', folder: 'コンテンツ' })).toMatchObject({ ok: false, body: { code: 'PLACE_CONFLICT' } })
    expect(engine.createByAi(m('u-alice'), AI, { type: 'task', title: 'x', place: 'everyone' })).toMatchObject({ ok: false, body: { code: 'BAD_PLACE' } })
  })

  it('for a 案件 a person already shows to everyone → there, as before; for a department’s → the department', () => {
    const wide = ok(engine.create(m('u-owner'), HUMAN, { type: 'project', title: '全社の取り組み', place: 'company' })).record.id
    for (const said of [{}, { place: 'company' }]) {
      const made = ok(engine.createByAi(m('u-alice'), AI, { type: 'task', title: '棚卸し', personal: false, links: { bundle: wide }, ...said }))
      expect(made.placed).toEqual({ personal: false, folder: null })
    }
    const dept = ok(engine.create(m('u-alice'), HUMAN, { type: 'project', title: '部署の', folder: 'コンテンツ' })).record.id
    expect(ok(engine.createByAi(m('u-alice'), AI, { type: 'task', title: '棚卸し', personal: false, links: { bundle: dept } })).placed).toEqual({ personal: false, folder: 'コンテンツ' })
    // Linked some other way, it is not made for it.
    const own = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: 'もと', place: 'company' })).record.id
    expect(engine.createByAi(m('u-alice'), AI, { type: 'task', title: 'x', place: 'company', links: { related: own } })).toMatchObject({ ok: false, body: { code: 'PLACE_REQUIRED' } })
  })

  it('any other kind of record about the member alone → owner-only; naming someone else → refused (U4), whatever its type', () => {
    const mine = ok(engine.createByAi(m('u-alice'), AI, { type: 'memo', title: '覚え書き', defaultFolder: 'コンテンツ' }))
    expect(mine.placed).toEqual({ personal: true, folder: null })
    expect(ok(service.query(m('u-owner'), { type: 'memo' })).records).toEqual([])
    const other = { type: 'memo', title: 'x', fields: { writer: 'u-bob' }, defaultFolder: 'コンテンツ' }
    expect(engine.createByAi(m('u-alice'), AI, other)).toMatchObject({ ok: false, body: { code: 'AI_ASKS_BY_CARD' } })
    expect(ok(service.query(m('u-bob'), { type: 'memo' })).records).toEqual([])
  })

  it('a business plugin’s type (never owner-only) with no place → refused, whatever the gate; with a folder → there', () => {
    for (const e of [engine, withDeps({ placeRequired: () => true })]) {
      for (const hint of [{ defaultFolder: 'コンテンツ' }, {}, { defaultPlace: 'company' }, { place: 'company' }]) {
        expect(e.createByAi(m('u-alice'), AI, { type: 'deal', title: 'x', ...hint })).toMatchObject({ ok: false, body: { code: 'PLACE_REQUIRED' } })
      }
      expect(ok(e.createByAi(m('u-alice'), AI, { type: 'deal', title: 'x', folder: 'コンテンツ' })).placed).toEqual({ personal: false, folder: 'コンテンツ' })
    }
  })
})

describe('a business plugin whose 「見られる人」 is the whole company (owner decision 2026-12-12)', () => {
  // The plugin's audience as stored (one per plugin); the engine is told it by type, as composition does.
  const audience = (subjects: { type: 'everyone' | 'department'; id: string; memberIds?: string[] }[]) => {
    conn.prepare('INSERT OR IGNORE INTO record_audiences (company_id, id, created_at, created_by) VALUES (?, ?, ?, ?)').run('a', 'aud-1', TS, 'u-owner')
    return withDeps({ typeAudience: (_c, type) => (type === 'deal' ? { id: 'aud-1', subjects } : null) })
  }

  it('set to the whole company: the AI may make it with no place; departments named (nobody having asked), or nothing chosen: refused as before', () => {
    const everyone = ok(audience([{ type: 'everyone', id: '' }]).createByAi(m('u-alice'), AI, { type: 'deal', title: '全社の案件' }))
    expect(everyone.placed).toEqual({ personal: false, folder: null })
    const dept = audience([{ type: 'department', id: 'd-1', memberIds: ['u-alice', 'u-bob'] }])
    expect(dept.createByAi(m('u-alice'), AI, { type: 'deal', title: 'x' })).toMatchObject({ ok: false, body: { code: 'PLACE_REQUIRED' } })
    expect(ok(dept.createByAi(m('u-alice'), AI, { type: 'deal', title: 'y', folder: 'コンテンツ' })).placed).toEqual({ personal: false, folder: 'コンテンツ' })
    expect(engine.createByAi(m('u-alice'), AI, { type: 'deal', title: 'z' })).toMatchObject({ ok: false, body: { code: 'PLACE_REQUIRED' } })
    // Only the plugin's own types: a task stays refused when asked for no department.
    expect(audience([{ type: 'everyone', id: '' }]).createByAi(m('u-alice'), AI, { type: 'task', title: 't', personal: false })).toMatchObject({ ok: false, body: { code: 'PLACE_REQUIRED' } })
  })

  const ASKED = { asked: true, inRun: false, unpressed: false }
  /** The member's own turn, as its token says (`memberTurn`). */
  const TURN = { ...AI, askedTurn: { tokenId: 'tk-1' } }
  const refused = { ok: false, body: { code: 'PLACE_REQUIRED' } }

  it('set to some of the company: what the member asks their AI for is made exactly as their own create from the screen, seen by nobody more', async () => {
    const e = audience([{ type: 'department', id: 'd-1', memberIds: ['u-alice', 'u-bob'] }])
    conn.prepare("INSERT INTO departments (id, company_id, name, folder, sort_order, created_at, updated_at) VALUES ('d-1', 'a', 'コンテンツ', 'コンテンツ', 0, ?, ?)").run(TS, TS)
    for (const u of ['u-alice', 'u-bob']) conn.prepare("INSERT INTO department_members (company_id, department_id, user_id, created_at) VALUES ('a', 'd-1', ?, ?)").run(u, TS)
    conn.prepare("INSERT INTO record_audience_subjects (company_id, audience_id, subject_type, subject_id, added_at, added_by) VALUES ('a', 'aud-1', 'department', 'd-1', ?, 'u-owner')").run(TS)
    const byHand = ok(e.create(m('u-alice'), HUMAN, { type: 'deal', title: '画面から', place: 'company' })).record.id
    for (const said of [{}, { place: 'company' }]) {
      const made = ok(e.createByAi(m('u-alice'), TURN, { type: 'deal', title: 'AI から', ...said }, undefined, ASKED))
      // Told as some people's, never as the whole company's.
      expect(made.placed).toEqual({ personal: false, folder: null, membersOnly: true })
      const [a, b] = source.forCompany('a').records.byIds([byHand, made.record.id].sort()).map(({ folder, personalOwner, members, audience: x, typeAudience, path, scopeId }) => ({ folder, personalOwner, members, x, typeAudience, path, scopeId }))
      expect(a).toEqual(b)
      const readers = await Promise.all(PEOPLE.map(async p => (await service.get(m(p), made.record.id)).ok))
      expect(Object.fromEntries(PEOPLE.map((p, i) => [p, readers[i]]))).toEqual({ 'u-owner': true, 'u-admin': true, 'u-alice': true, 'u-bob': true, 'u-mallory': false })
    }
  })

  it('…never outside what that person may make: someone not among those who see it, a run nobody asked for, readers stored but naming nobody, a core type', () => {
    const some = audience([{ type: 'user' as never, id: 'u-alice' }])
    const none = audience([])
    const body = { type: 'deal', title: 'x' }
    const count = () => (conn.prepare("SELECT COUNT(*) n FROM records WHERE company_id = 'a'").get() as { n: number }).n
    const before = count()
    expect(some.createByAi(m('u-bob'), TURN, body, undefined, ASKED).ok).toBe(false)
    expect(some.create(m('u-bob'), HUMAN, { ...body, place: 'company' }).ok).toBe(false)
    expect(some.createByAi(m('u-alice'), AI, body)).toMatchObject(refused)
    expect(some.createByAi(m('u-alice'), AI, body, undefined, { asked: false, inRun: true, unpressed: false })).toMatchObject(refused)
    // Asked for, but not in the member's own turn: a run their press on a button began, a token that is no turn's.
    expect(some.createByAi(m('u-alice'), TURN, body, undefined, { asked: true, inRun: true, unpressed: false })).toMatchObject(refused)
    expect(some.createByAi(m('u-alice'), AI, body, undefined, ASKED)).toMatchObject(refused)
    expect(some.createByAi(m('u-alice'), { ...TURN, runId: 'run-1' }, body, undefined, ASKED)).toMatchObject(refused)
    expect(some.createByAi(m('u-alice'), AI, body, undefined, { asked: true, inRun: true, unpressed: true })).toMatchObject(refused)
    expect(none.createByAi(m('u-owner'), TURN, body, undefined, ASKED)).toMatchObject(refused)
    expect(engine.createByAi(m('u-owner'), TURN, body, undefined, ASKED)).toMatchObject(refused)
    // A core type never counts, even where an audience were told for it.
    const every = withDeps({ typeAudience: () => ({ id: 'aud-1', subjects: [{ type: 'user' as never, id: 'u-alice' }] }) })
    expect(every.createByAi(m('u-alice'), TURN, { type: 'project', title: 'x', personal: false }, undefined, ASKED)).toMatchObject(refused)
    expect(count()).toBe(before)
  })

  it('…and never past what the type says of the AI (`create_who`), nor for what is made from a meeting or a parent', () => {
    const records = source.forCompany('a').records
    const typed = (name: string, extra: string) => {
      const t = parseTypeFile(name, `---\nlabel: 案件\nversion: 1\nstorage: server\nfields:\n  contact: { label: 担当, kind: person, source: server }\n${extra}states: [open]\n---\n`, { rules: true })
      if (!t.ok) throw new Error(t.errors.join())
      records.insertTypeVersion({ name, version: 1, definition: canonicalTypeJson(t.definition), source: 'plugin', commitSha: null, createdAt: TS })
    }
    typed('visit', 'create_who: [anyone]\n')
    typed('call', 'create_who: [anyone, ai]\n')
    typed('talk', 'links:\n  meeting: { label: 会議, target: meeting, cardinality: one }\n')
    typed('part', 'place_follows: deal\nlinks:\n  deal: { label: 案件, target: deal, cardinality: one }\n')
    conn.prepare("INSERT OR IGNORE INTO record_audiences (company_id, id, created_at, created_by) VALUES ('a', 'aud-1', ?, 'u-owner')").run(TS)
    const e = withDeps({ typeAudience: () => ({ id: 'aud-1', subjects: [{ type: 'user' as never, id: 'u-alice' }] }) })
    const make = (body: Record<string, unknown>) => e.createByAi(m('u-alice'), TURN, { title: 'x', ...body }, undefined, ASKED)
    expect(make({ type: 'visit' })).toMatchObject({ ok: false, body: { code: 'CREATE_NOT_ALLOWED' } })
    expect(make({ type: 'call' }).ok).toBe(true)
    // The member's own meeting and a department's: what is made of them keeps today's rules, however wide it is asked for.
    for (const [id, folder, owner] of [['meeting-0000000000000001', null, 'u-alice'], ['meeting-0000000000000002', 'コンテンツ', null]] as const) {
      records.upsert({ id, type: 'meeting', typeVersion: 1, scopeId: null, path: null, folder, personalOwner: owner, members: null, audience: null, typeAudience: null, title: '会議', summary: '', createdAt: TS, updatedAt: TS, removedAt: null })
      expect(make({ type: 'talk', place: 'company', links: { meeting: id } })).toMatchObject(refused)
    }
    // A type that follows a parent, the parent not named: refused as ever, however it is left out.
    for (const said of [{}, { links: { deal: [] } }, { place: 'company' }, { place: 'company', links: { deal: [] } }, { links: { deal: null } }]) expect(make({ type: 'part', ...said }).ok, JSON.stringify(said)).toBe(false)
    const parent = ok(engine.create(m('u-alice'), HUMAN, { type: 'deal', title: '親', folder: 'コンテンツ' })).record.id
    expect(make({ type: 'part', place: 'company', links: { deal: parent } }).ok).toBe(false)
    expect(ok(make({ type: 'part', links: { deal: parent } })).placed).toMatchObject({ folder: 'コンテンツ' })
  })
})

describe('a business whose records are put in a department (its mapping), its readers chosen', () => {
  const at = (typePlace: { folder: string | null } | null) => {
    conn.prepare("INSERT OR IGNORE INTO record_audiences (company_id, id, created_at, created_by) VALUES ('a', 'aud-1', ?, 'u-owner')").run(TS)
    return withDeps({ typeAudience: (_c, type) => (type === 'deal' ? { id: 'aud-1', subjects: [{ type: 'user' as never, id: 'u-alice' }] } : null), typePlace: () => typePlace })
  }
  const make = (e: RecordEngine, body: Record<string, unknown> = {}, user = 'u-alice') =>
    e.createByAi(m(user), { ...AI, askedTurn: { tokenId: 'tk-1' } }, { type: 'deal', title: 'x', ...body }, undefined, { asked: true, inRun: false, unpressed: false })

  it('the AI’s stands there too, also when told the whole company: never seen by more than the others of the business', () => {
    for (const said of [{}, { place: 'company' }]) expect(ok(make(at({ folder: 'コンテンツ' }), said)).placed).toEqual({ personal: false, folder: 'コンテンツ' })
  })

  it('a department it cannot be put in, or one that cannot be told → refused, nothing written', () => {
    const before = (conn.prepare('SELECT COUNT(*) n FROM records').get() as { n: number }).n
    for (const place of [{ folder: '経理部' }, null]) {
      const r = make(at(place), { place: 'company' })
      expect(r).toMatchObject({ ok: false, body: { code: 'PLACE_REQUIRED' } })
      expect(JSON.stringify(r)).not.toContain('経理部')
    }
    expect((conn.prepare('SELECT COUNT(*) n FROM records').get() as { n: number }).n).toBe(before)
  })
})

describe('a person’s create keeps its own rules', () => {
  it('no defaults: not owner-only, nobody assigned, a default folder ignored', () => {
    const made = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: 'x', defaultFolder: 'コンテンツ' }))
    expect(made.record.personal).toBeUndefined()
    expect(made.record.fields.assignee ?? null).toBeNull()
    expect(made.placed).toEqual({ personal: false, folder: null })
  })
})

describe('a private folder\'s name is never confirmed by the answer (audit B-M1)', () => {
  it('someone who cannot read 経理部 gets the same answer for it, inside it and for a folder that is not there; a reader too', async () => {
    // The company folder holds コンテンツ only (経理部 is a private folder: not in the company repository).
    const withRepo = createRecordEngine({
      companyData: source, transactions: sqliteTransactions(conn),
      clock: { now: () => TS, nowMs: () => 0 },
      ids: { newId: () => 'x', newToken: () => Math.random().toString(16).slice(2).padEnd(16, '0') },
      files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
      managedFolders: () => [], isMember: (_c, u) => PEOPLE.includes(u), roleOf: (_c, u) => (PEOPLE.includes(u) ? ROLES[u] ?? 'member' : null), notify: () => {},
      folderExists: async (_c, path) => path === 'コンテンツ',
    })
    const answerOf = async (who: string, folder: string, how: 'person' | 'ai') => {
      const body = { type: 'task', title: 'x', fields: { assignee: who }, personal: false, folder }
      const pre = await withRepo.checkPlace(m(who), body, how === 'ai')
      const r = pre.ok ? (how === 'ai' ? withRepo.createByAi(m(who), AI, body) : withRepo.create(m(who), HUMAN, body)) : pre
      return JSON.stringify(r.ok ? 'created' : { kind: r.kind, body: r.body })
    }
    for (const how of ['person', 'ai'] as const) {
      const missing = await answerOf('u-bob', '存在しない部', how)
      expect(missing).toContain('FOLDER_NOT_PLACEABLE')
      expect(await answerOf('u-bob', '経理部', how)).toBe(missing)
      expect(await answerOf('u-bob', '経理部/請求', how)).toBe(missing)
      // A folder the member cannot read answers the same too.
      expect(await answerOf('u-mallory', 'コンテンツ', how)).toBe(missing)
      // Its reader learns nothing more either (a server-only record is not placed in a private folder yet).
      expect(await answerOf('u-alice', '経理部', how)).toBe(missing)
      expect(await answerOf('u-bob', 'コンテンツ', how)).toBe('"created"')
    }
    expect(ids('u-owner').length).toBe(2)
  })
})

describe('来た連絡から AI が作る物は、その人だけの物（#1270 F02）— what the AI makes from a message that came in is the member’s own (F02, owner decisions #712 and 2026-12-13)', () => {
  const writer = () => createServiceRecordWriter({
    companyData: source, transactions: sqliteTransactions(conn), clock: { now: () => TS, nowMs: () => 0 },
    ids: { newId: () => 'x', newToken: () => Math.random().toString(16).slice(2).padEnd(16, '0') },
    files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
    managedFolders: () => [], isMember: (_c, u) => PEOPLE.includes(u), roleOf: (_c, u) => (PEOPLE.includes(u) ? ROLES[u] ?? 'member' : null), notify: () => {},
  })
  /** The engine as composed: a 来た連絡 is read through the concerned rule (default deny without it). */
  const eng = () => withDeps({ concerned: concernedOver(source) })
  const INBOX = { id: 'acb:inbox', kind: 'external' as const, source: null }
  function message(place: { personalOwner: string } | { folder: string }): string {
    const made = writer().create('a', { type: 'interaction', title: '見積の依頼（社外秘）', fields: { assignee: 'u-alice' }, actor: INBOX, ...place } as ServiceCreateInput)
    if (!made.ok) throw new Error(made.reason)
    return made.record.id
  }
  function replyRequest(interactionId: string): string {
    const made = writer().create('a', { type: 'reply_request', title: '見積の依頼（社外秘）', fields: { assignee: 'u-alice' }, links: { interaction: [interactionId] }, actor: INBOX, personalOwner: 'u-alice' } as ServiceCreateInput)
    if (!made.ok) throw new Error(made.reason)
    return made.record.id
  }
  /** A company's type and a business plugin's type, each with a link to a message (the list below must find them). */
  function typesLinkingMessages() {
    const records = source.forCompany('a').records
    for (const [name, text, src] of [
      ['inquiry_memo', '---\nlabel: 問い合わせメモ\nversion: 1\nstorage: server\nlinks:\n  from_mail: { label: もとのメール, target: interaction, cardinality: one }\nstates: [open]\n---\n', 'file'],
      // A company's まとまり (the AI's default for one is the member's department: not for one made from a message).
      ['inquiry_case', '---\nlabel: 問い合わせの件\nversion: 1\nstorage: server\nimplements: [bundle]\nfields:\n  owner: { label: 責任者, kind: person, source: server }\n  purpose: { label: 目的, kind: text, source: server }\nlinks:\n  from_mail: { label: もとのメール, target: interaction, cardinality: one }\nstates: [open, done]\nfinal: [done]\n---\n', 'file'],
      ['lead', '---\nlabel: 見込み\nversion: 1\nstorage: server\nlinks:\n  source: { label: もと, target: reply_request, cardinality: one }\nstates: [open]\n---\n', 'plugin'],
    ] as const) {
      const t = parseTypeFile(name, text)
      if (!t.ok) throw new Error(t.errors.join())
      records.insertTypeVersion({ name, version: 1, definition: canonicalTypeJson(t.definition), source: src, commitSha: null, createdAt: TS })
    }
  }

  it('a task for a 案件 of a department, made from her own message → hers alone, not the 案件’s place; nobody else finds it', async () => {
    const msg = message({ personalOwner: 'u-alice' })
    const dept = ok(eng().create(m('u-alice'), HUMAN, { type: 'project', title: '部署の', folder: 'コンテンツ' })).record.id
    const made = ok(eng().createByAi(m('u-alice'), AI, { type: 'task', title: '見積を作る', personal: false, links: { bundle: dept, interaction: msg } }))
    expect(made.placed).toEqual({ personal: true, folder: null })
    for (const who of ['u-bob', 'u-owner', 'u-admin']) expect((await service.get(m(who), made.record.id)).ok).toBe(false)
    // A person's own create keeps its rules (widening is her act).
    expect(ok(eng().create(m('u-alice'), HUMAN, { type: 'task', title: '手で', folder: 'コンテンツ', links: { interaction: msg } })).placed).toEqual({ personal: false, folder: 'コンテンツ' })
  })

  it('a department, a list or the whole company said by the AI → refused, nothing written; also from a department’s message and from its 返事のお願い', () => {
    const own = message({ personalOwner: 'u-alice' })
    const department = message({ folder: 'コンテンツ' })
    const before = ids('u-owner').length
    for (const link of [{ interaction: own }, { interaction: department }, { related: replyRequest(own) }]) {
      for (const place of [{ folder: 'コンテンツ' }, { personal: false, folder: 'コンテンツ' }, { members: ['u-bob'] }, { place: 'company' }]) {
        expect(eng().createByAi(m('u-alice'), AI, { type: 'task', title: 'x', links: link, ...place })).toMatchObject({ ok: false, body: { code: 'FROM_MESSAGE_OWN_ONLY' } })
      }
    }
    expect(ids('u-owner').length).toBe(before)
  })

  it('every kind of record the AI may make that can link a message (core, a company’s, a business plugin’s) is held to it', () => {
    typesLinkingMessages()
    const msg = message({ personalOwner: 'u-alice' })
    const sources: Record<string, string> = { interaction: msg, reply_request: replyRequest(msg) }
    const records = source.forCompany('a').records
    const types = currentTypes(records)
    const sourceDefs = MESSAGE_SOURCE_TYPES.map(t => types.get(t)!.definition)
    const paths: string[] = []
    for (const [name, { definition: def }] of types) {
      if (SERVICE_OWNED_TYPES.includes(name)) continue
      for (const [linkName, l] of Object.entries(def.links)) {
        const target = l.targetIsInterface ? sourceDefs.find(d => implementsInterface(d, l.target))?.name : MESSAGE_SOURCE_TYPES.find(t => t === l.target)
        if (!target) continue
        paths.push(`${name}.${linkName}`)
        const plugin = records.typeVersions().some(t => t.name === name && t.source === 'plugin')
        const body = { type: name, title: 'x', links: { [linkName]: sources[target] } }
        expect(eng().createByAi(m('u-alice'), AI, { ...body, folder: 'コンテンツ' }), `${name}.${linkName} with a folder`).toMatchObject({ ok: false, body: { code: 'FROM_MESSAGE_OWN_ONLY' } })
        // The department on screen is no reason to widen it (a まとまり's default is the member's department).
        const r = eng().createByAi(m('u-alice'), AI, { ...body, defaultFolder: 'コンテンツ' })
        if (plugin) expect(r, `${name}.${linkName}`).toMatchObject({ ok: false, body: { code: 'FROM_MESSAGE_OWN_ONLY' } })
        else expect(r.ok && r.value.placed, `${name}.${linkName}: ${JSON.stringify(r)}`).toMatchObject({ personal: true })
      }
    }
    expect(paths).toEqual(expect.arrayContaining(['task.interaction', 'inquiry_memo.from_mail', 'inquiry_case.from_mail', 'lead.source']))
    // The screen's department is no reason either: still the member's own.
    expect(eng().createByAi(m('u-alice'), AI, { type: 'task', title: 'x', defaultFolder: 'コンテンツ', links: { interaction: msg } })).toMatchObject({ ok: true, value: { placed: { personal: true } } })
  })
})
