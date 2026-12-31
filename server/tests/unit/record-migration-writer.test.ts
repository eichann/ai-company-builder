/**
 * The migration writer (型の移行 段C 順4, records.md "Moving records to new types"): records of new types made from the
 * records of an old type, for the operator's move only.
 *
 * Guards (each mutation-checked):
 * - any state of the type; the first entry is the move's (`migrate_create`, `acb:migration`, origin `migration`); nobody told;
 * - every layer of who sees the old record is copied (folder, a private folder's, owner-only, members-only with a group,
 *   an audience): the new record's readers are exactly the old one's;
 * - new ⊆ old for every old record it comes from (wider → nothing written), the owner-only case included, and never wider
 *   than the parent it follows;
 * - the old records, their state and their ledger are never written (a new id that collides stops everything);
 * - a group's record is made once per company: a second old record, a repeated call, another run all find it;
 * - only while its run is switching, the old type `retired` and the new type `moving` as the run table makes them
 *   (the real judgement, services/type-retirement.ts: the writer writes a type closed to everyone else), for old ids of
 *   the approval; one switching run per old type; a destination is never changed.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import type { RecordRow } from '../../src/ports/records'
import { recordReaders } from '../../src/services/record-access'
import { createMigrationRecordWriter, MIGRATION_CREATE_ACTION, type MigrationRecordWriter } from '../../src/services/record-engine'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createTypeRetirement } from '../../src/services/type-retirement'
import type { TypeRetirementReason } from '../../../shared/core/type-retirement'
import { canonicalTypeJson, parseTypeFile } from '../../../shared/core/record-types'

const TS = '2026-12-12T00:00:00.000Z'
const CO = 'a'
const USERS = ['u-owner', 'u-admin', 'u-alice', 'u-bob', 'u-carol', 'u-erin']
const ROLES: Record<string, string> = { 'u-owner': 'owner', 'u-admin': 'admin' }

const TYPES: Record<string, string> = {
  edu_student: '---\nlabel: 受講生\nversion: 1\nstorage: server\nfields:\n  email: { label: メール, kind: text, source: server }\n  coach: { label: 担当コーチ, kind: person, source: server }\nstates: [enrolled, on_leave, completed]\nfinal: [completed]\n---\n',
  edu_person: '---\nlabel: 人物\nversion: 1\nstorage: server\nfields:\n  email: { label: メール, kind: text, source: server }\n---\n',
  edu_contract: '---\nlabel: 受講契約\nversion: 1\nstorage: server\nfields:\n  course: { label: 講座, kind: text, source: server }\nlinks:\n  learners: { label: 受ける人, target: edu_person, cardinality: many }\nstates: [active, ended]\nfinal: [ended]\n---\n',
  edu_enrollment: '---\nlabel: 在籍\nversion: 1\nstorage: server\nplace_follows: contract\nfields:\n  coach: { label: 担当コーチ, kind: person, source: server }\nlinks:\n  person: { label: 人物, target: edu_person, cardinality: one }\n  contract: { label: 契約, target: edu_contract, cardinality: one }\nstates: [enrolled, on_leave, completed, withdrawn]\nfinal: [completed, withdrawn]\n---\n',
}
const NEW_TYPES = ['edu_person', 'edu_contract', 'edu_enrollment']

let conn: Database.Database
let source: CompanyDataSource
let writer: MigrationRecordWriter
/** A judgement put over the run table's (null: the table's own). */
let judged: ((type: string) => TypeRetirementReason | null) | null
let token = 0
let tick = 0

const run = (sql: string, ...args: unknown[]) => conn.prepare(sql).run(...args)
const records = () => source.forCompany(CO).records
const book = () => source.forCompany(CO).recordMigrations
const row = (id: string): RecordRow => records().byIds([id])[0]
const roleOf = (_co: string, u: string) => (USERS.includes(u) && conn.prepare('SELECT 1 FROM memberships WHERE user_id = ? AND company_id = ?').get(u, CO) ? ROLES[u] ?? 'member' : null)
const readersOf = (id: string) => recordReaders(CO, row(id), USERS.map(u => ({ userId: u, role: ROLES[u] ?? 'member' })), source.forCompany(CO).scopes.listWithRules())
function value<T>(r: { ok: true } & T | { ok: false; reason: string }): T {
  if (!r.ok) throw new Error(r.reason)
  return r
}
const reason = (r: { ok: boolean; reason?: string }) => (r.ok ? 'ok' : r.reason)

let n = 0
/** An old 受講生 record in a place (written as the engine would: row, state, first ledger entry). */
function student(place: Partial<RecordRow> = {}, sets: Array<{ type: 'group' | 'department'; id: string }> = []): string {
  const id = `edu_student-${String(n++).padStart(8, '0')}`
  records().upsert({ id, type: 'edu_student', typeVersion: 1, scopeId: null, path: null, folder: null, personalOwner: null, members: null, audience: null, title: `受講生${n}`, summary: '', createdAt: TS, updatedAt: TS, removedAt: null, ...place })
  if (place.members) records().addMembers(id, place.members, 'u-owner', TS)
  if (sets.length > 0) records().addMemberSets(id, sets, 'u-owner', TS)
  records().writeState({ recordId: id, state: 'enrolled', fields: JSON.stringify({ email: 'x@example.com' }), version: 1, updatedAt: TS }, 0)
  records().appendLedger({ recordId: id, version: 1, action: 'create', fromState: null, toState: 'enrolled', actorId: 'u-owner', actorKind: 'human', actorSource: null, at: TS, note: '', changes: [], attachments: [], decision: null, isDecision: false, typeVersion: 1, reversesVersion: null, proposedBy: null, conversationId: null })
  return id
}
function audience(id: string, ...subjects: string[]): void {
  run('INSERT INTO record_audiences (company_id, id, created_at, created_by) VALUES (?, ?, ?, ?)', CO, id, TS, 'u-owner')
  for (const s of subjects) {
    const [type, subject = ''] = s.split(':')
    run('INSERT INTO record_audience_subjects (company_id, audience_id, subject_type, subject_id, added_at, added_by) VALUES (?, ?, ?, ?, ?, ?)', CO, id, type, subject, TS, 'u-owner')
  }
}
const start = (oldIds: string[]) => value(writer.start(CO, { oldType: 'edu_student', newTypes: NEW_TYPES, packageFingerprint: 'sha256:test', oldIds, approvedBy: 'u-owner', approvedAt: TS })).run
const person = (runId: string, oldIds: string[], groupKey: string, extra: { placeFrom?: string } = {}) =>
  writer.make(CO, runId, { oldIds, role: 'person', groupKey, type: 'edu_person', title: '田中', state: null, fields: { email: 't@example.com' }, links: {}, ...extra })
/** Everything about these records as stored (rows, state, ledger, lists). */
const stored = (ids: string[]) => ['records', 'record_state', 'record_ledger', 'record_viewers', 'record_viewer_sets'].map(t => conn.prepare(
  `SELECT * FROM ${t} WHERE company_id = ? AND ${t === 'records' ? 'id' : 'record_id'} IN (SELECT value FROM json_each(?)) ORDER BY 1, 2, 3`).all(CO, JSON.stringify(ids)))
const count = (table: string) => (conn.prepare(`SELECT count(*) AS n FROM ${table} WHERE company_id = ?`).get(CO) as { n: number }).n

beforeEach(() => {
  n = 0
  token = 0
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  judged = null
  const retirement = createTypeRetirement({ runsOf: co => source.forCompany(co).recordMigrations.runs() })
  writer = createMigrationRecordWriter({
    companyData: source, transactions: sqliteTransactions(conn),
    clock: { now: () => new Date(Date.parse(TS) + tick++).toISOString(), nowMs: () => Date.parse(TS) },
    ids: { newId: () => crypto.randomUUID(), newToken: () => `${String(token++).padStart(16, '0')}${'f'.repeat(48)}` },
    roleOf, isMember: (co, u) => roleOf(co, u) !== null,
    retirement: (co, type) => (judged ? judged(type) : retirement.reasonOf(co, type)),
  })
  run('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', CO, CO, CO, 'u-owner', TS, TS)
  for (const u of USERS) run('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', `m-${u}`, u, CO, ROLES[u] ?? 'member', TS, TS)
  run('INSERT INTO departments (id, company_id, name, folder, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)', 'd-sales', CO, '法人研修', '法人研修', TS, TS)
  run('INSERT INTO department_members (company_id, department_id, user_id, created_at) VALUES (?, ?, ?, ?)', CO, 'd-sales', 'u-alice', TS)
  source.forCompany(CO).groups.create({ id: 'g', name: 'コーチ', nameKey: 'コーチ', createdAt: TS, createdBy: 'u-owner' })
  source.forCompany(CO).groups.replaceMembers('g', ['u-bob'], 'u-owner', TS)
  const scope = (id: string, path: string, kind: string, repo: string | null = null) => run('INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, CO, path, kind, repo, TS)
  const rule = (id: string, scopeId: string, type: string, subject: string | null, r: number) => run('INSERT INTO scope_rules (id, scope_id, company_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, scopeId, CO, type, subject, r, r, TS)
  scope('s-root', '', 'company'); rule('r1', 's-root', 'everyone', null, 1)
  scope('s-corp', '法人研修', 'folder'); rule('r2', 's-corp', 'everyone', null, 0); rule('r3', 's-corp', 'department', 'd-sales', 1)
  run('INSERT INTO scope_repos (id, company_id, scope_id, created_at) VALUES (?, ?, ?, ?)', 'repo', CO, 's-acc', TS)
  scope('s-acc', '経理部', 'folder', 'repo'); rule('r4', 's-acc', 'user', 'u-erin', 1)
  records().setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records(), TS)
  for (const [name, text] of Object.entries(TYPES)) {
    const t = parseTypeFile(name, text)
    if (!t.ok) throw new Error(t.errors.join())
    records().insertTypeVersion({ name, version: 1, definition: canonicalTypeJson(t.definition), source: 'file', commitSha: null, createdAt: TS })
  }
})

describe('what a move makes', () => {
  it('a record in any state, its first entry the move\'s (migration origin), nobody told', () => {
    const old = student()
    const r = start([old])
    const contract = value(writer.make(CO, r.id, { oldIds: [old], role: 'contract', groupKey: 'c1', type: 'edu_contract', title: '講座X', state: 'ended', fields: { course: 'X' }, links: {} }))
    expect(contract.created).toBe(true)
    expect(records().states([contract.recordId])[0]).toMatchObject({ state: 'ended', version: 1 })
    const entry = conn.prepare('SELECT action, actor_id, origin, version FROM record_ledger WHERE company_id = ? AND record_id = ?').all(CO, contract.recordId)
    expect(entry).toEqual([{ action: MIGRATION_CREATE_ACTION, actor_id: 'acb:migration', origin: 'migration', version: 1 }])
    const enrollment = value(writer.make(CO, r.id, { oldIds: [old], role: 'enrollment', groupKey: 'e1', type: 'edu_enrollment', title: '在籍', state: 'on_leave', fields: { coach: 'u-bob' }, links: { contract: [contract.recordId] } }))
    expect(records().states([enrollment.recordId])[0].state).toBe('on_leave')
    expect(count('notifications')).toBe(0)
  })

  it('a value the type does not take, a state it does not have, or a link of another kind writes nothing', () => {
    const old = student()
    const r = start([old])
    const before = count('records')
    expect(reason(writer.make(CO, r.id, { oldIds: [old], role: 'contract', groupKey: 'c', type: 'edu_contract', title: 'X', state: 'nosuch', fields: {}, links: {} }))).toBe('bad-value')
    expect(reason(writer.make(CO, r.id, { oldIds: [old], role: 'contract', groupKey: 'c', type: 'edu_contract', title: 'X', state: 'active', fields: { nosuch: 'x' }, links: {} }))).toBe('bad-value')
    expect(reason(writer.make(CO, r.id, { oldIds: [old], role: 'contract', groupKey: 'c', type: 'edu_contract', title: 'X', state: 'active', fields: {}, links: { learners: [old] } }))).toBe('bad-link')
    expect(count('records')).toBe(before)
    expect(count('record_migration_made')).toBe(0)
  })
})

describe('who sees it', () => {
  it('every layer of the old record is copied: the new record is read by exactly its readers', () => {
    audience('aud', 'group:g')
    const places: Array<[Partial<RecordRow>, Array<{ type: 'group' | 'department'; id: string }>]> = [
      [{}, []], [{ folder: '法人研修' }, []], [{ folder: '経理部' }, []], [{ personalOwner: 'u-carol' }, []],
      [{ members: ['u-alice'] }, [{ type: 'group', id: 'g' }]], [{ members: [] }, []],
      [{ folder: '法人研修', audience: { id: 'aud', subjects: [] } }, []],
    ]
    const olds = places.map(([place, sets]) => student(place, sets))
    const r = start(olds)
    for (const old of olds) {
      const made = value(person(r.id, [old], `p-${old}`))
      expect(readersOf(made.recordId), JSON.stringify(row(old))).toEqual(readersOf(old))
      expect(row(made.recordId).audience?.id ?? null).toBe(row(old).audience?.id ?? null)
    }
  })

  it('never wider than every old record it comes from: nothing written', () => {
    const open = student()
    const corp = student({ folder: '法人研修' })
    const carols = student({ personalOwner: 'u-carol' })
    const r = start([open, corp, carols])
    const before = stored([open, corp, carols])
    expect(reason(person(r.id, [open, corp], 'tanaka'))).toBe('wider-than-old')
    // Owner-only is not "never wider" here: carol does not read the 法人研修 record.
    expect(reason(person(r.id, [carols, corp], 'tanaka', { placeFrom: carols }))).toBe('wider-than-old')
    expect(count('record_migration_made')).toBe(0)
    expect(count('record_migration_destinations')).toBe(0)
    expect(stored([open, corp, carols])).toEqual(before)
    // Placed from the narrower one, it is within both.
    expect(value(person(r.id, [open, corp], 'tanaka', { placeFrom: corp })).created).toBe(true)
  })

  it('never wider than the parent it follows', () => {
    const open = student()
    const listed = student({ members: ['u-alice'] })
    const r = start([open, listed])
    const contract = value(writer.make(CO, r.id, { oldIds: [listed], role: 'contract', groupKey: 'c', type: 'edu_contract', title: 'X', state: 'active', fields: {}, links: {} }))
    const enrol = (oldIds: string[]) => writer.make(CO, r.id, { oldIds, role: 'enrollment', groupKey: oldIds.join(), type: 'edu_enrollment', title: '在籍', state: 'enrolled', fields: {}, links: { contract: [contract.recordId] } })
    expect(reason(enrol([open]))).toBe('wider-than-parent')
    expect(enrol([listed]).ok).toBe(true)
  })
})

describe('a parent whose type names its readers', () => {
  /** The contract and the enrollment stored again with these audiences, by these plugins. */
  function types(contract: [string, string], enrollment: [string, string]): void {
    for (const [name, [audience, plugin]] of Object.entries({ edu_contract: contract, edu_enrollment: enrollment })) {
      const t = parseTypeFile(name, TYPES[name].replace('version: 1', 'version: 2').replace(/---\n$/, `audience: ${audience}\n---\n`), { rules: true })
      if (!t.ok) throw new Error(t.errors.join())
      records().insertTypeVersion({ name, version: 2, definition: canonicalTypeJson(t.definition), source: 'plugin', commitSha: null, createdAt: TS, pluginId: plugin })
    }
    for (const [plugin, role] of [['edu', 'desk'], ['edu', 'check'], ['other', 'desk']]) {
      run('INSERT INTO plugin_role_assignments (company_id, plugin_id, role, user_ids, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)', CO, plugin, role, '["u-bob"]', TS, 'u-owner')
    }
  }
  function moved() {
    const old = student()
    const r = start([old])
    const contract = value(writer.make(CO, r.id, { oldIds: [old], role: 'contract', groupKey: 'c', type: 'edu_contract', title: 'X', state: 'active', fields: {}, links: {} }))
    const made = writer.make(CO, r.id, { oldIds: [old], role: 'enrollment', groupKey: 'e', type: 'edu_enrollment', title: '在籍', state: 'enrolled', fields: {}, links: { contract: [contract.recordId] } })
    return { contract: contract.recordId, made }
  }

  it('the same role of the same plugin: linked, and read by the same people', () => {
    types(['[{ role: desk }]', 'edu'], ['[{ role: desk }]', 'edu'])
    const { contract, made } = moved()
    const id = value(made).recordId
    expect(readersOf(id).sort()).toEqual(['u-admin', 'u-bob', 'u-owner'])
    expect(readersOf(contract).sort()).toEqual(readersOf(id).sort())
  })

  it.each([
    ['another role', '[{ role: desk }]', '[{ role: check }]', 'edu'],
    ['another plugin', '[{ role: desk }]', '[{ role: desk }]', 'other'],
    ['another order', '[{ role: desk }, { role: check }]', '[{ role: check }, { role: desk }]', 'edu'],
  ])('%s, the same person holding it now: nothing made', (_name, parent, child, plugin) => {
    types([parent, 'edu'], [child, plugin])
    expect(reason(moved().made)).toBe('wider-than-parent')
  })

  it.each([['a holder who reads both places', '["u-alice"]'], ['no holder', '[]']])('the same role, with %s: the new record\'s place must be within the parent\'s too', (_name, holders) => {
    types(['[{ role: desk }]', 'edu'], ['[{ role: desk }]', 'edu'])
    run("UPDATE plugin_role_assignments SET user_ids = ? WHERE plugin_id = 'edu' AND role = 'desk'", holders)
    const [open, placed] = [student(), student({ folder: '法人研修' })]
    const r = start([open, placed])
    const contract = value(writer.make(CO, r.id, { oldIds: [placed], role: 'contract', groupKey: 'c', type: 'edu_contract', title: 'X', state: 'active', fields: {}, links: {} }))
    const enrol = (old: string) => reason(writer.make(CO, r.id, { oldIds: [old], role: 'enrollment', groupKey: old, type: 'edu_enrollment', title: '在籍', state: 'enrolled', fields: {}, links: { contract: [contract.recordId] } }))
    expect([enrol(open), enrol(placed)]).toEqual(['wider-than-parent', 'ok'])
  })

  it('a folder only the parent\'s readers read today does not stand in for the same roles', () => {
    types(['[{ role: desk }]', 'edu'], ['[{ role: check }]', 'edu'])
    run("UPDATE scope_rules SET subject_type = 'user', subject_id = 'u-bob' WHERE id = 'r3'")
    const old = student({ folder: '法人研修' })
    const r = start([old])
    const contract = value(writer.make(CO, r.id, { oldIds: [old], role: 'contract', groupKey: 'c', type: 'edu_contract', title: 'X', state: 'active', fields: {}, links: {} }))
    expect(reason(writer.make(CO, r.id, { oldIds: [old], role: 'enrollment', groupKey: 'e', type: 'edu_enrollment', title: '在籍', state: 'enrolled', fields: {}, links: { contract: [contract.recordId] } }))).toBe('wider-than-parent')
  })
})

describe('the old records', () => {
  it('are never written, and a new id already taken stops everything', () => {
    audience('aud', 'group:g')
    const old = student({ members: ['u-alice'], audience: { id: 'aud', subjects: [] } }, [{ type: 'group', id: 'g' }])
    const r = start([old])
    const before = stored([old])
    const p = value(person(r.id, [old], 'tanaka'))
    value(writer.make(CO, r.id, { oldIds: [old], role: 'contract', groupKey: 'c', type: 'edu_contract', title: 'X', state: 'active', fields: {}, links: { learners: [p.recordId] } }))
    value(writer.leave(CO, r.id, { oldId: old, role: 'enrollment', result: 'needs_review', reason: '休学の期間が分からない' }))
    expect(stored([old])).toEqual(before)
    // The next id the writer draws is a record that is there already.
    const taken = 'edu_person-0000000000000009'
    records().upsert({ id: taken, type: 'edu_person', typeVersion: 1, scopeId: null, path: null, folder: null, personalOwner: null, members: null, audience: null, title: '別の人', summary: '', createdAt: TS, updatedAt: TS, removedAt: null })
    records().writeState({ recordId: taken, state: null, fields: '{}', version: 1, updatedAt: TS }, 0)
    const was = stored([taken])
    token = 9
    expect(() => writer.make(CO, r.id, { oldIds: [old], role: 'sibling', groupKey: 'suzuki', type: 'edu_person', title: '鈴木', state: null, fields: {}, links: {} })).toThrow(/record id taken/)
    expect(stored([taken])).toEqual(was)
    expect(book().made('edu_student', 'sibling', 'suzuki')).toBeNull()
    expect(book().destination('edu_student', old, 'sibling')).toBeNull()
  })

  it('a removed old record, or one outside the approval, gets nothing made', () => {
    const old = student()
    const other = student()
    const r = start([old])
    expect(reason(person(r.id, [other], 'x'))).toBe('not-in-package')
    records().markRemoved(old, TS)
    expect(reason(person(r.id, [old], 'x'))).toBe('old-record-missing')
    expect(count('record_migration_made')).toBe(0)
  })
})

describe('once per group', () => {
  it('a second old record, a repeated call and another run find the same record', () => {
    const a = student({ folder: '法人研修' })
    const b = student({ folder: '法人研修' })
    const r = start([a, b])
    const first = value(person(r.id, [a], 'tanaka'))
    const again = value(person(r.id, [a], 'tanaka'))
    const second = value(person(r.id, [b], 'tanaka'))
    expect([again.created, second.created]).toEqual([false, false])
    expect(new Set([first.recordId, again.recordId, second.recordId]).size).toBe(1)
    expect(conn.prepare('SELECT count(*) AS n FROM record_ledger WHERE company_id = ? AND record_id = ?').get(CO, first.recordId)).toEqual({ n: 1 })
    expect(book().destinations('edu_student').map(d => [d.oldId, d.groupKey])).toEqual([[a, 'tanaka'], [b, 'tanaka']])
    value(writer.end(CO, r.id, 'done'))
    const next = start([a])
    expect(value(person(next.id, [a], 'tanaka')).recordId).toBe(first.recordId)
    expect((conn.prepare("SELECT count(*) AS n FROM records WHERE company_id = ? AND type = 'edu_person'").get(CO) as { n: number }).n).toBe(1)
  })

  it('a destination once written is never changed', () => {
    const a = student()
    const r = start([a])
    value(person(r.id, [a], 'tanaka'))
    expect(reason(person(r.id, [a], 'suzuki'))).toBe('destination-differs')
    expect(reason(writer.leave(CO, r.id, { oldId: a, role: 'person', result: 'needs_review', reason: '同じ人か分からない' }))).toBe('destination-differs')
    expect(value(writer.leave(CO, r.id, { oldId: a, role: 'contract', result: 'needs_review', reason: '同じ人か分からない' })).written).toBe(true)
    expect(value(writer.leave(CO, r.id, { oldId: a, role: 'contract', result: 'needs_review', reason: '同じ人か分からない' })).written).toBe(false)
    expect((conn.prepare("SELECT count(*) AS n FROM records WHERE company_id = ? AND type = 'edu_person'").get(CO) as { n: number }).n).toBe(1)
  })
})

describe('the run', () => {
  it('one switching run per old type; writes only while it switches', () => {
    const a = student()
    const r = start([a])
    expect(reason(writer.start(CO, { oldType: 'edu_student', newTypes: NEW_TYPES, packageFingerprint: 'f', oldIds: [a], approvedBy: 'u-owner', approvedAt: TS }))).toBe('already-switching')
    value(writer.end(CO, r.id, 'rolled_back'))
    expect(reason(person(r.id, [a], 'x'))).toBe('run-not-switching')
    expect(reason(writer.end(CO, r.id, 'done'))).toBe('run-not-switching')
    // A clock behind the last run of the old type: the rolled-back run would still decide, so nothing starts.
    tick -= 100
    expect(reason(writer.start(CO, { oldType: 'edu_student', newTypes: NEW_TYPES, packageFingerprint: 'f', oldIds: [a], approvedBy: 'u-owner', approvedAt: TS }))).toBe('clock-behind')
    expect(book().runs()).toHaveLength(1)
  })

  it('writes a new type while the run table keeps it moving, never an open or withdrawn one, and only types of the run', () => {
    const a = student()
    const r = start([a])
    // The run table's judgement: the old type retired, the new ones moving (closed to the engine, open to this writer).
    expect(createTypeRetirement({ runsOf: () => book().runs() }).retirements(CO)).toEqual({ edu_contract: 'moving', edu_enrollment: 'moving', edu_person: 'moving', edu_student: 'retired' })
    expect(value(person(r.id, [a], 'p')).created).toBe(true)
    judged = t => (t === 'edu_student' ? null : 'moving')
    expect(reason(person(r.id, [a], 'x'))).toBe('old-type-not-read-only')
    for (const was of [null, 'withdrawn', 'retired'] as const) {
      judged = t => (t === 'edu_student' ? 'retired' : was)
      expect(reason(person(r.id, [a], 'x')), String(was)).toBe('type-not-moving')
    }
    judged = null
    expect(reason(writer.make(CO, r.id, { oldIds: [a], role: 'task', groupKey: 'x', type: 'task', title: 'X', state: 'todo', fields: {}, links: {} }))).toBe('type-not-in-run')
    expect(reason(writer.start(CO, { oldType: 'edu_person', newTypes: ['edu_person'], packageFingerprint: 'f', oldIds: [], approvedBy: 'u-owner', approvedAt: TS }))).toBe('same-type')
    expect(count('record_migration_made')).toBe(1)
  })
})
