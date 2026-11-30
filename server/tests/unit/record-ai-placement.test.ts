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
 * - a department asked for (`personal: false`) → the consultation's
 *   department (`defaultFolder`), the member assigned; the 全社 tab said on purpose
 *   (`defaultPlace: 'company'`) → the whole company; a released app's 全社 tab (no default at all) → the
 *   whole company only until every active member's app says 全社 (`placeRequired`), then refused;
 * - nothing given and nobody else named (any type the member may keep for themself) → owner-only, and the
 *   answer says so; otherwise (a plugin's type) as released apps send it until the gate,
 *   then refused (`PLACE_REQUIRED`, naming nothing);
 * - `place: 'company'` said by the AI → the whole company; never with another place;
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
import { canonicalTypeJson, parseTypeFile } from '../../../shared/core/record-types'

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

  it('from the 全社 tab said on purpose (`defaultPlace: company`) → the whole company', () => {
    const made = ok(engine.createByAi(m('u-alice'), AI, { type: 'task', title: '原稿を見る', personal: false, defaultPlace: 'company' }))
    expect(made.placed).toEqual({ personal: false, folder: null })
    expect(ids('u-mallory')).toContain(made.record.id)
  })

  it('a released app’s 全社 tab (no default at all) → the whole company until the gate, then refused', () => {
    const body = { type: 'task', title: '原稿を見る', personal: false }
    const made = ok(engine.createByAi(m('u-alice'), AI, body))
    expect(made.placed).toEqual({ personal: false, folder: null })
    expect(ids('u-mallory')).toContain(made.record.id)
    const gated = withDeps({ placeRequired: () => true })
    expect(gated.createByAi(m('u-alice'), AI, body)).toMatchObject({ ok: false, body: { code: 'PLACE_REQUIRED' } })
    expect(ids('u-mallory')).toEqual([made.record.id])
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

describe('全社 is a choice: the AI giving no place (records.md "全社 is a choice")', () => {
  it('a project with no department of the member’s and no screen → owner-only, said in the answer', () => {
    const made = ok(engine.createByAi(m('u-owner'), AI, { type: 'project', title: '新しい取り組み' }))
    expect(made.placed).toEqual({ personal: true, folder: null })
    for (const who of ['u-alice', 'u-admin']) expect(ok(service.query(m(who), { type: 'project' })).records).toEqual([])
  })

  it('the same on the 全社 tab said on purpose → the whole company, as the screen says', () => {
    const made = ok(engine.createByAi(m('u-owner'), AI, { type: 'project', title: '全社の取り組み', defaultPlace: 'company' }))
    expect(made.placed).toEqual({ personal: false, folder: null })
    expect(ok(service.query(m('u-mallory'), { type: 'project' })).records.map(r => r.id)).toEqual([made.record.id])
  })

  it('`place: company` said by the AI → the whole company; with another place → refused', () => {
    const made = ok(engine.createByAi(m('u-alice'), AI, { type: 'task', title: '全員へ', place: 'company', defaultFolder: 'コンテンツ' }))
    expect(made.placed).toEqual({ personal: false, folder: null })
    expect(ids('u-mallory')).toContain(made.record.id)
    // As the app sends it (with personal: false, for older servers): the same.
    expect(ok(engine.createByAi(m('u-alice'), AI, { type: 'task', title: '全員へ2', place: 'company', personal: false })).placed).toEqual({ personal: false, folder: null })
    expect(engine.createByAi(m('u-alice'), AI, { type: 'task', title: 'x', place: 'company', folder: 'コンテンツ' })).toMatchObject({ ok: false, body: { code: 'PLACE_CONFLICT' } })
    expect(engine.createByAi(m('u-alice'), AI, { type: 'task', title: 'x', place: 'company', personal: true })).toMatchObject({ ok: false, body: { code: 'PLACE_CONFLICT' } })
    expect(engine.createByAi(m('u-alice'), AI, { type: 'task', title: 'x', place: 'everyone' })).toMatchObject({ ok: false, body: { code: 'BAD_PLACE' } })
  })

  it('any other kind of record about the member alone → owner-only; naming someone else → refused (U4), whatever its type', () => {
    const mine = ok(engine.createByAi(m('u-alice'), AI, { type: 'memo', title: '覚え書き', defaultFolder: 'コンテンツ' }))
    expect(mine.placed).toEqual({ personal: true, folder: null })
    expect(ok(service.query(m('u-owner'), { type: 'memo' })).records).toEqual([])
    const other = { type: 'memo', title: 'x', fields: { writer: 'u-bob' }, defaultFolder: 'コンテンツ' }
    expect(engine.createByAi(m('u-alice'), AI, other)).toMatchObject({ ok: false, body: { code: 'AI_ASKS_BY_CARD' } })
    expect(ok(service.query(m('u-bob'), { type: 'memo' })).records).toEqual([])
  })

  it('a business plugin’s type (never owner-only) with no place: as released apps send it until the gate, then refused', () => {
    const gated = withDeps({ placeRequired: () => true })
    // Released apps send `defaultFolder` on a department tab and nothing on 全社, and their tool cannot say `place`.
    for (const hint of [{ defaultFolder: 'コンテンツ' }, {}, { defaultPlace: 'company' }]) {
      expect(ok(engine.createByAi(m('u-alice'), AI, { type: 'deal', title: 'x', ...hint })).placed).toEqual({ personal: false, folder: null })
      expect(gated.createByAi(m('u-alice'), AI, { type: 'deal', title: 'x', ...hint })).toMatchObject({ ok: false, body: { code: 'PLACE_REQUIRED' } })
    }
    // Said: a folder or 全社 on purpose, also after the gate.
    expect(ok(gated.createByAi(m('u-alice'), AI, { type: 'deal', title: 'x', folder: 'コンテンツ' })).placed).toEqual({ personal: false, folder: 'コンテンツ' })
    expect(ok(gated.createByAi(m('u-alice'), AI, { type: 'deal', title: 'y', place: 'company' })).placed).toEqual({ personal: false, folder: null })
  })

  it('the refusal names no place or title', () => {
    const r = withDeps({ placeRequired: () => true }).createByAi(m('u-alice'), AI, { type: 'deal', title: '秘密の案件', defaultFolder: 'コンテンツ' })
    expect(r).toMatchObject({ ok: false, body: { code: 'PLACE_REQUIRED' } })
    const text = JSON.stringify(r)
    expect(text).not.toContain('秘密の案件')
    expect(text).not.toContain('コンテンツ')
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
