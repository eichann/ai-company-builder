/**
 * The operator's type migration (型の移行 段C 順6, `services/type-migration.ts`, `cli/type-migration.ts`; records.md
 * "Moving records to new types"), on 「みらい学舎」's sixty old 受講生 seeded through the real engine, with a test
 * conversion driven by the fixture's answer key (the real one is stage C step 5's).
 *
 * Guards (each mutation-checked):
 * - 試す reads only: the database file is byte for byte the same; the package and the operator's lines hold no title
 *   or address; a viewer's report holds only the old records that member reads, never a group's size they cannot
 *   see all of, and always the closing line;
 * - 切り替える writes only the approved package: a title-only or a link-only change of one old record, a changed
 *   answer → nothing written; only an owner approves; the old records (rows, state, ledger) never change; every new
 *   record is read by exactly the readers of its old records; nobody is told;
 * - stopped at any write and run again, it resumes and makes nothing twice; another package cannot start while one
 *   switches; the same package after done does nothing;
 * - 照合する: every old id × role has a destination, every new record within its old ones;
 * - 戻す: unchanged → 戻した (old type open, new types withdrawn), nothing deleted; a new record changed → refused,
 *   that record named, nothing done; only the latest run;
 * - moving again after a rollback reuses every record of the earlier run (created 0); a plan that would not → stops;
 * - the command never opens a server: none of its imports reaches composition, the server clock or db/index.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { copyFileSync, readFileSync, writeFileSync } from 'fs'
import { createHash } from 'crypto'
import { dirname, join, relative, resolve } from 'path'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import type { Transactions } from '../../src/ports/transactions'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createExternalRecordWriter, createRecordEngine } from '../../src/services/record-engine'
import { recordReaders } from '../../src/services/record-access'
import { createTypeRetirement } from '../../src/services/type-retirement'
import {
  createTypeMigration, type MigrationConversion, type MigrationPackage, type MigrationPlan, type MigrationPlannedRecord, type TypeMigration,
} from '../../src/services/type-migration'
import { runTypeMigrationCommand } from '../../src/cli/type-migration'
import { canonicalTypeJson, parseTypeFile } from '../../../shared/core/record-types'
import { EDU_NEW_TYPES, EDU_OLD_TYPES } from '../fixtures/edu-company/types'
import { EDU_DEPARTMENTS, EDU_EXPECTED, EDU_PEOPLE, EDU_STUDENTS, type EduExpected } from '../fixtures/edu-company/students'
import { seedEduStudents } from '../fixtures/edu-company/seed'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const CO = 'mirai'
const TS = '2026-12-12T00:00:00.000Z'
const NEW = ['edu_person', 'edu_contract', 'edu_enrollment']
const people = Object.values(EDU_PEOPLE)
const roleOf = (co: string, u: string) => (co === CO ? people.find(p => p.id === u)?.role ?? null : null)
const OWNER = EDU_PEOPLE.owner.id
const migrated = EDU_EXPECTED.filter(e => e.result === 'migrated')
/** What the answer key makes: distinct people, contracts, one 在籍 per migrated row. */
const EXPECT = (() => {
  const person = new Set(migrated.map(e => e.person)).size
  const contract = new Set(migrated.map(e => e.contract)).size
  return { person, contract, enrollment: migrated.length, all: person + contract + migrated.length }
})()

let dir: string
let template: string
/** Old record id by the answer key's row key, and the answers (old id → where it must go). */
let idOf: Map<string, string>
let answerKey: Record<string, EduExpected>

let file: string
let conn: Database.Database
let source: CompanyDataSource
let migration: TypeMigration

/** A conversion that follows the answers it is given (stage C step 5's real one is written elsewhere). */
const conversion: MigrationConversion = {
  id: 'test-edu@1', oldType: 'edu_student', newTypes: NEW,
  convert({ records, answers }): MigrationPlan {
    const a = answers as Record<string, EduExpected & { title?: string }>
    const plan: MigrationPlan = { roles: ['person', 'contract', 'enrollment'], records: [], left: [], notes: [] }
    const groups = new Map<string, MigrationPlannedRecord>()
    const group = (key: string, make: () => MigrationPlannedRecord, oldId: string) => {
      const g = groups.get(key) ?? make()
      if (!groups.has(key)) { groups.set(key, g); plan.records.push(g) }
      if (!g.oldIds.includes(oldId)) g.oldIds.push(oldId)
      return g
    }
    for (const r of records) {
      const e = a[r.id]
      if (!e) { for (const role of plan.roles) plan.left.push({ oldId: r.id, role, result: 'excluded', reason: '答えがない' }); continue }
      for (const t of e.unconfirmed) plan.notes.push({ oldId: r.id, kind: 'unconfirmed', text: t })
      for (const t of e.notCarried) plan.notes.push({ oldId: r.id, kind: 'not_carried', text: t })
      if (e.result === 'needs_review') {
        for (const role of plan.roles) plan.left.push({ oldId: r.id, role, result: 'needs_review', reason: e.reviewReason as string })
        continue
      }
      const person = e.person as string
      const contract = e.contract as string
      group(`person|${person}`, () => ({ role: 'person', groupKey: person, type: 'edu_person', oldIds: [], title: e.title ?? r.title, state: null, fields: { email: r.fields.email }, links: {} }), r.id)
      const c = group(`contract|${contract}`, () => ({
        role: 'contract', groupKey: contract, type: 'edu_contract', oldIds: [], title: `${String(r.fields.course)}の契約`, state: 'active',
        fields: { course: r.fields.course, party_kind: e.party?.kind ?? 'self', ...(e.party?.kind === 'corporate' ? { corporate_name: e.party.name } : {}) },
        links: { learners: [] },
      }), r.id)
      if (!c.links.learners.some(l => l.groupKey === person)) c.links.learners.push({ role: 'person', groupKey: person })
      group(`enrollment|E-${e.key}`, () => ({
        role: 'enrollment', groupKey: `E-${e.key}`, type: 'edu_enrollment', oldIds: [], title: r.title, state: r.state,
        fields: { course: r.fields.course, started_on: r.fields.started_on, coach: r.fields.coach },
        links: { person: [{ role: 'person', groupKey: person }], contract: [{ role: 'contract', groupKey: contract }] },
      }), r.id)
    }
    return plan
  },
}

function insertTypes(records: ReturnType<CompanyDataSource['forCompany']>['records'], texts: Record<string, string>) {
  for (const [name, text] of Object.entries(texts)) {
    const p = parseTypeFile(name, text)
    if (!p.ok) throw new Error(p.errors.join())
    records.insertTypeVersion({ name, version: 1, definition: canonicalTypeJson(p.definition), source: 'file', commitSha: null, createdAt: TS })
  }
}

function engineOn(c: Database.Database) {
  let tick = 0
  return createRecordEngine({
    companyData: sqliteCompanyData(c), transactions: sqliteTransactions(c),
    clock: { now: () => `2026-12-12T01:${String(Math.floor(tick / 60) % 60).padStart(2, '0')}:${String(tick++ % 60).padStart(2, '0')}.000Z`, nowMs: () => 0 },
    ids: { newId: () => crypto.randomUUID(), newToken: () => createHash('sha256').update(crypto.randomUUID()).digest('hex') },
    files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
    managedFolders: () => [], isMember: (co, u) => roleOf(co, u) !== null, roleOf, notify: () => {},
  })
}

beforeAll(async () => {
  dir = makeTempDir('acb-type-migration-')
  template = join(dir, 'template.sqlite')
  const c = new Database(template)
  initDatabase(c)
  c.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, 'みらい学舎', CO, OWNER, TS, TS)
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
  records.setEnabled(true, OWNER, TS)
  ensureCoreTypes(records, TS)
  insertTypes(records, { ...EDU_OLD_TYPES, ...EDU_NEW_TYPES })
  const engine = engineOn(c)
  const member = (userId: string) => ({ companyId: CO, userId, role: roleOf(CO, userId) as string })
  idOf = await seedEduStudents({
    async create(userId, body) {
      const r = await engine.create(member(userId), { kind: 'human' }, body)
      if (!r.ok) throw new Error(JSON.stringify(r.body))
      return r.value.record.id
    },
    async act(userId, recordId, action, body) {
      const r = await engine.act(member(userId), { kind: 'human' }, recordId, action, body)
      if (!r.ok) throw new Error(JSON.stringify(r.body))
    },
  })
  answerKey = Object.fromEntries(EDU_EXPECTED.map(e => [idOf.get(e.key) as string, e]))
  c.pragma('journal_mode = DELETE')
  c.close()
})

afterAll(() => { conn?.close() })

let token = 0
function open(transactions?: (real: Transactions) => Transactions) {
  conn = new Database(file)
  source = sqliteCompanyData(conn)
  const real = sqliteTransactions(conn)
  migration = createTypeMigration({
    companyData: source, transactions: transactions ? transactions(real) : real,
    clock: { now: () => new Date(Date.parse('2026-12-12T02:00:00.000Z') + token++).toISOString(), nowMs: () => 0 },
    ids: { newId: () => crypto.randomUUID(), newToken: () => createHash('sha256').update(`t${token++}`).digest('hex') },
    memberships: sqliteMembershipRepository(conn),
  })
}

let fileN = 0
beforeEach(() => {
  conn?.close()
  file = join(dir, `db-${fileN++}.sqlite`)
  copyFileSync(template, file)
  open()
})

const recs = () => source.forCompany(CO).records
const book = () => source.forCompany(CO).recordMigrations
const count = (table: string, where = '') => (conn.prepare(`SELECT count(*) AS n FROM ${table} WHERE company_id = ?${where}`).get(CO) as { n: number }).n
const oldIds = () => [...idOf.values()]
/** Everything stored about these records (rows, state, ledger, lists, links). */
const stored = (ids: string[]) => ['records', 'record_state', 'record_ledger', 'record_viewers', 'record_links'].map(t => conn.prepare(
  `SELECT * FROM ${t} WHERE company_id = ? AND ${t === 'records' ? 'id' : t === 'record_links' ? 'source_id' : 'record_id'} IN (SELECT value FROM json_each(?)) ORDER BY 1, 2, 3`).all(CO, JSON.stringify(ids)))
function trialPackage(answers: unknown = answerKey): MigrationPackage {
  const r = migration.trial(CO, conversion, answers)
  if (!r.ok) throw new Error(`${r.reason} ${JSON.stringify(r.check?.problems)}`)
  return JSON.parse(JSON.stringify(r.package)) as MigrationPackage
}
function applied(pkg: unknown, by = OWNER) {
  const r = migration.apply(CO, conversion, pkg, by)
  if (!r.ok) throw new Error(`${r.reason} ${JSON.stringify(r.detail)}`)
  return r
}
/**
 * The seeded company with the answer key's package applied, as a fresh copy: the move (about 180 records, each its own
 * transaction) is made once and copied for each test that only needs it done. Made in every test, it was most of a
 * test's time, and on a loaded CI runner past the 5 s limit (2026-12-19).
 */
let appliedTemplate: { file: string; runId: string } | null = null
function appliedCopy(): { runId: string } {
  if (!appliedTemplate) {
    const r = applied(trialPackage())
    conn.close()
    appliedTemplate = { file: join(dir, 'applied.sqlite'), runId: r.runId }
    copyFileSync(file, appliedTemplate.file)
    open()
    return { runId: r.runId }
  }
  conn.close()
  file = join(dir, `db-${fileN++}.sqlite`)
  copyFileSync(appliedTemplate.file, file)
  open()
  return { runId: appliedTemplate.runId }
}
const reason = (r: { ok: boolean; reason?: string }) => (r.ok ? 'ok' : r.reason)
const members = () => people.map(p => ({ userId: p.id, role: p.role }))
const readers = (id: string) => recordReaders(CO, recs().byIds([id])[0], members(), source.forCompany(CO).scopes.listWithRules()).sort()
const retirements = () => createTypeRetirement({ runsOf: co => sqliteCompanyData(conn).forCompany(co).recordMigrations.runs() }).retirements(CO)

describe('試す', () => {
  it('reads only, and its package and lines hold no title or address', () => {
    conn.close()
    const before = readFileSync(file)
    const lines: string[] = []
    const answers = join(dir, `answers-${fileN}.json`)
    writeFileSync(answers, JSON.stringify(answerKey))
    const out = join(dir, `package-${fileN}.json`)
    expect(runTypeMigrationCommand(['trial', CO, 'edu_student', '--answers', answers, '--package', out], { dbPath: file, conversions: { edu_student: conversion }, out: l => lines.push(l) })).toBe(0)
    expect(readFileSync(file).equals(before)).toBe(true)
    const text = `${lines.join('\n')}\n${readFileSync(out, 'utf8').replace(readFileSync(answers, 'utf8'), '')}`
    for (const s of EDU_STUDENTS) {
      expect(text.includes(s.name), s.key).toBe(false)
      expect(text.includes(s.email), s.key).toBe(false)
    }
    expect(lines.join('\n')).toContain(`person: make ${EXPECT.person}, reuse 0`)
    expect(lines.join('\n')).toContain(`needs_review ${EDU_EXPECTED.filter(e => e.result === 'needs_review').length}`)
    open()
  })

  it('a viewer\'s report: only the records they read, no size of a group they cannot read whole, and the closing line', () => {
    // A contract of a members-only record and an open one, placed from the members-only one (within both).
    const listed = EDU_STUDENTS.find(r => 'members' in r.place && answerKey[idOf.get(r.key) as string].exception === null)!
    const listedOn = (listed.place as { members: Array<keyof typeof EDU_PEOPLE> }).members
    const insider = EDU_PEOPLE[listedOn.find(k => EDU_PEOPLE[k].role === 'member')!].id
    const outsider = EDU_PEOPLE[(['kou', 'otsu', 'hei', 'tei'] as const).find(k => !listedOn.includes(k))!].id
    const open1 = EDU_STUDENTS.find(r => 'folder' in r.place && answerKey[idOf.get(r.key) as string].exception === null)!
    const answers = structuredClone(answerKey)
    answers[idOf.get(open1.key) as string].contract = answers[idOf.get(listed.key) as string].contract
    // Placed from the narrower one: otherwise it would be wider than the members-only record.
    const narrowed: MigrationConversion = { ...conversion, convert: x => {
      const p = conversion.convert(x)
      for (const g of p.records) if (g.role === 'contract' && g.oldIds.includes(idOf.get(listed.key) as string)) g.placeFrom = idOf.get(listed.key) as string
      return p
    } }
    const r = migration.trial(CO, narrowed, answers)
    if (!r.ok) throw new Error(JSON.stringify(r))
    const report = (u: string) => migration.viewerReport(CO, u, narrowed, answers, r.plan) as string[]
    const otsu = report(outsider)
    const kou = report(insider)
    for (const [u, lines] of [[outsider, otsu], [insider, kou]] as const) {
      const rows = lines.filter(l => /^\| edu_student-/.test(l))
      const readable = oldIds().filter(id => readers(id).includes(u))
      expect(rows.map(l => l.split(' | ')[0].slice(2)).sort()).toEqual(readable.sort())
      expect(lines.at(-1)).toBe('あなたが見られない記録があれば、見られる人に別の表を渡します。')
      expect(lines.join('\n')).not.toMatch(/\d+ ?件中|合計|total/)
    }
    expect(otsu.some(l => l.includes(idOf.get(listed.key) as string))).toBe(false)
    const openRow = (lines: string[]) => lines.find(l => l.includes(idOf.get(open1.key) as string)) as string
    expect(openRow(kou)).toMatch(/contract:[0-9a-f]{6}（旧記録2件から）/)
    expect(openRow(otsu)).toMatch(/contract:[0-9a-f]{6} /)
    expect(openRow(otsu)).not.toMatch(/件から/)
    // Handles are not the group keys (P01, C02…), nor in order.
    expect(kou.join('\n')).not.toMatch(/\b[PC]\d{2}\b/)
  })

  it('a question shared with a record the viewer does not read: its words are one fixed line (Codex review 2026-12-13)', () => {
    const listed = EDU_STUDENTS.find(r => 'members' in r.place)!
    const listedOn = (listed.place as { members: Array<keyof typeof EDU_PEOPLE> }).members
    const insider = EDU_PEOPLE[listedOn.find(k => EDU_PEOPLE[k].role === 'member')!].id
    const outsider = EDU_PEOPLE[(['kou', 'otsu', 'hei', 'tei'] as const).find(k => !listedOn.includes(k))!].id
    const hiddenId = idOf.get(listed.key) as string
    const waiting = EDU_STUDENTS.find(r => 'folder' in r.place && answerKey[idOf.get(r.key) as string].result === 'needs_review')!
    const waitingId = idOf.get(waiting.key) as string
    const asking: MigrationConversion = { ...conversion, convert: x => {
      const p = conversion.convert(x)
      p.notes.push({ oldId: waitingId, kind: 'unconfirmed', text: '別の記録の法人名は架空物流C' })
      p.questions = [{ id: 'corporate:x', kind: 'corporate', oldIds: [waitingId, hiddenId], choices: ['a', 'b'], blocking: true, answered: false }]
      return p
    } }
    const r = migration.trial(CO, asking, answerKey)
    if (!r.ok) throw new Error(JSON.stringify(r))
    const line = (u: string) => (migration.viewerReport(CO, u, asking, answerKey, r.plan) as string[]).find(l => l.includes(waitingId)) as string
    const reasonWords = answerKey[waitingId].reviewReason as string
    expect(line(insider)).toContain(reasonWords)
    expect(line(insider)).toContain('架空物流C')
    expect(line(outsider)).not.toContain(reasonWords)
    expect(line(outsider)).not.toContain('架空物流C')
    expect(line(outsider)).toContain('ほかの記録とあわせて確かめることがあります')
    expect(line(outsider)).not.toMatch(/\d+ ?件/)
  })

  it('a plan that misses an old record, or would be read more widely, is not packaged', () => {
    const answers = structuredClone(answerKey)
    const listed = EDU_STUDENTS.find(r => 'members' in r.place && answers[idOf.get(r.key) as string].result === 'migrated')!
    const open1 = EDU_STUDENTS.find(r => 'folder' in r.place && answers[idOf.get(r.key) as string].result === 'migrated')!
    answers[idOf.get(listed.key) as string].person = answers[idOf.get(open1.key) as string].person
    const wide = migration.trial(CO, { ...conversion, convert: x => { const p = conversion.convert(x); for (const g of p.records) if (g.oldIds.includes(idOf.get(listed.key) as string) && g.role === 'person') g.placeFrom = idOf.get(open1.key) as string; return p } }, answers)
    expect(wide.ok).toBe(false)
    expect(!wide.ok && wide.check?.problems.some(p => p.includes('does not read every old record'))).toBe(true)
    const missing = migration.trial(CO, { ...conversion, convert: x => { const p = conversion.convert(x); p.left = p.left.slice(1); return p } }, answerKey)
    expect(!missing.ok && missing.check?.problems.some(p => p.endsWith('no destination'))).toBe(true)
  })
})

describe('切り替える', () => {
  it('moves every old record as the package says; the old ones unchanged; readers the same; nobody told', () => {
    const before = stored(oldIds())
    const r = applied(trialPackage())
    expect(r.made).toEqual({ person: { created: EXPECT.person, reused: 0 }, contract: { created: EXPECT.contract, reused: 0 }, enrollment: { created: EXPECT.enrollment, reused: 0 } })
    expect(stored(oldIds())).toEqual(before)
    expect(book().run(r.runId)?.state).toBe('done')
    expect(retirements()).toEqual({ edu_student: 'retired' })
    for (const id of oldIds()) {
      for (const d of NEW.map((_, i) => book().destination('edu_student', id, ['person', 'contract', 'enrollment'][i])!)) {
        if (d.result !== 'migrated') continue
        const made = book().made('edu_student', d.role, d.groupKey as string)!
        expect(readers(made.recordId), `${id} ${d.role}`).toEqual(readers(id))
      }
    }
    // 一人二講座: one person, two contracts.
    const two = EDU_EXPECTED.filter(e => e.exception === 'two_courses').map(e => idOf.get(e.key) as string)
    const dest = (id: string, role: string) => book().made('edu_student', role, book().destination('edu_student', id, role)!.groupKey as string)!.recordId
    expect(new Set(two.map(id => dest(id, 'person'))).size).toBe(1)
    expect(new Set(two.map(id => dest(id, 'contract'))).size).toBe(2)
    expect(count('notifications')).toBe(0)
    expect(migration.verify(CO, trialPackageOfRun())).toMatchObject({ ok: true, oldRecords: 60, destinations: 180, newRecords: EXPECT.all })
  })

  it('a title-only change, a link-only change or another answer after the approval: nothing written', () => {
    const pkg = trialPackage()
    const [a, b] = oldIds()
    conn.prepare('UPDATE records SET title = ? WHERE company_id = ? AND id = ?').run('別の題名', CO, a)
    let r = migration.apply(CO, conversion, pkg, OWNER)
    expect(r).toMatchObject({ ok: false, reason: 'package-stale' })
    expect(!r.ok && r.detail?.filter(d => d.startsWith('edu_student-'))).toEqual([a])
    beforeEachAgain()
    recs().replaceLinks(b, [{ sourceId: b, name: 'x', position: 0, targetId: oldIds()[2], targetPath: null }])
    r = migration.apply(CO, conversion, pkg, OWNER)
    expect(r).toMatchObject({ ok: false, reason: 'package-stale' })
    expect(!r.ok && r.detail?.filter(d => d.startsWith('edu_student-'))).toEqual([b])
    beforeEachAgain()
    const other = structuredClone(answerKey)
    other[a].unconfirmed = ['別の答え']
    r = migration.apply(CO, conversion, { ...pkg, answers: other }, OWNER)
    expect(reason(r)).toBe('package-damaged')
    expect(count('record_migration_runs')).toBe(0)
    expect(count('records', " AND type IN ('edu_person', 'edu_contract', 'edu_enrollment')")).toBe(0)
  })

  it('a change slipping in after the check: the run starts first and the check reads after it — refused, nothing started (Codex review 2026-12-13)', () => {
    const pkg = trialPackage()
    const [a] = oldIds()
    conn.close()
    let n = 0
    // A live server's write committed just before apply's first transaction (after any read outside it).
    open(real => ({ run: fn => { if (++n === 1) conn.prepare('UPDATE records SET title = ? WHERE company_id = ? AND id = ?').run('別の題名', CO, a); return real.run(fn) } }))
    const r = migration.apply(CO, conversion, pkg, OWNER)
    expect(r).toMatchObject({ ok: false, reason: 'package-stale' })
    expect(count('record_migration_runs')).toBe(0)
    expect(retirements()).toEqual({})
    expect(count('records', " AND type IN ('edu_person', 'edu_contract', 'edu_enrollment')")).toBe(0)
  })

  it('a rollback committed between a make\'s checks and its write: nothing lands in the withdrawn type (Codex review 2026-12-13)', () => {
    const pkg = trialPackage()
    conn.close()
    let n = 0
    // Write 1 starts the run; write 2 is the first make: another process rolls the run back just before it.
    open(real => ({ run: fn => {
      if (++n === 2) conn.prepare("UPDATE record_migration_runs SET state = 'rolled_back' WHERE company_id = ?").run(CO)
      return real.run(fn)
    } }))
    const r = migration.apply(CO, conversion, pkg, OWNER)
    expect(r.ok).toBe(false)
    expect(count('records', " AND type IN ('edu_person', 'edu_contract', 'edu_enrollment')")).toBe(0)
  })

  it('a rollback committed before a leave\'s write: the leave writes nothing (Codex review 2026-12-13)', () => {
    const pkg = trialPackage()
    conn.close()
    let n = 0
    // Write 1 starts the run, then one write per new record; the next is the first leave.
    open(real => ({ run: fn => {
      if (++n === EXPECT.all + 2) conn.prepare("UPDATE record_migration_runs SET state = 'rolled_back' WHERE company_id = ?").run(CO)
      return real.run(fn)
    } }))
    const r = migration.apply(CO, conversion, pkg, OWNER)
    expect(r).toMatchObject({ ok: false, reason: 'run-not-switching' })
    expect(count('record_migration_destinations', " AND result != 'migrated'")).toBe(0)
  })

  it('only an owner approves', () => {
    expect(reason(migration.apply(CO, conversion, trialPackage(), EDU_PEOPLE.admin.id))).toBe('approver-not-owner')
    expect(count('record_migration_runs')).toBe(0)
  })

  it('an old record gone after its records were made: not 済み, the run stays switching', () => {
    const pkg = trialPackage()
    const gone = oldIds().find(id => answerKey[id].result === 'migrated')!
    conn.close()
    let n = 0
    // Write 1 starts the run, then one write per new record: write EXPECT.all + 2 is the first leave, after every make.
    // (EXPECT.all + 1 was the last make: when `gone` was one of its old records — record ids are random — that make
    // refused 'old-record-missing' before the verify step was reached.)
    open(real => ({ run: fn => { if (++n === EXPECT.all + 2) sqliteCompanyData(conn).forCompany(CO).records.markRemoved(gone, TS); return real.run(fn) } }))
    const r = migration.apply(CO, conversion, pkg, OWNER)
    expect(r).toMatchObject({ ok: false, reason: 'not-verified' })
    expect(!r.ok && r.detail).toContain(`${gone}: the old record is gone`)
    expect(book().runs().map(x => x.state)).toEqual(['switching'])
  })

  // Write 1 is the start itself (the run and its check in one transaction): stopped there, nothing started.
  it.each([2, 30, 120, 170])('stopped at write %i and run again: resumes, nothing made twice', k => {
    const pkg = trialPackage()
    const clean = (() => { applied(pkg); return ['records', 'record_ledger', 'record_migration_made', 'record_migration_destinations', 'record_links'].map(t => count(t)) })()
    beforeEachAgain()
    conn.close()
    let n = 0
    open(real => ({ run: fn => { if (++n === k) throw new Error('stopped'); return real.run(fn) } }))
    expect(() => migration.apply(CO, conversion, pkg, OWNER)).toThrow('stopped')
    expect(book().runs().map(r => r.state)).toEqual(['switching'])
    // Another package cannot start while this one switches.
    expect(reason(migration.apply(CO, conversion, trialPackage({ ...answerKey, extra: 1 }), OWNER))).toBe('another-run-switching')
    conn.close()
    open()
    const r = applied(pkg)
    expect(r.resumed).toBe(true)
    expect(['records', 'record_ledger', 'record_migration_made', 'record_migration_destinations', 'record_links'].map(t => count(t))).toEqual(clean)
    expect(applied(pkg).alreadyDone).toBe(true)
  }, 30_000) // a whole apply and a resumed one of sixty records: slow on a busy machine (the whole suite)
})

// Each case first applies the whole move to a copy (appliedCopy), which alone can pass 5s on a busy CI runner
// (timed out three times on 12/20-21 in unrelated PRs). The cases are unchanged; only their time limit is.
describe('戻す', { timeout: 30_000 }, () => {
  it('unchanged: the old type opens, the new types are view only, nothing deleted; moving again reuses every record', () => {
    const before = stored(oldIds())
    const pkg = trialPackage()
    const first = applied(pkg)
    const rows = count('records')
    expect(migration.rollback(CO, first.runId)).toMatchObject({ ok: true, newRecords: EXPECT.all })
    expect(retirements()).toEqual({ edu_contract: 'withdrawn', edu_enrollment: 'withdrawn', edu_person: 'withdrawn' })
    expect(count('records')).toBe(rows)
    expect(stored(oldIds())).toEqual(before)
    expect(reason(migration.rollback(CO, first.runId))).toBe('run-not-open')
    const again = applied(pkg)
    expect(again.runId).not.toBe(first.runId)
    expect(Object.values(again.made).map(m => m.created)).toEqual([0, 0, 0])
    expect(count('records')).toBe(rows)
    expect(retirements()).toEqual({ edu_student: 'retired' })
  })

  it('a plan after a rollback that would not reuse what the earlier run made: stops before writing', () => {
    const first = applied(trialPackage())
    value(migration.rollback(CO, first.runId))
    const answers = structuredClone(answerKey)
    const one = Object.keys(answers).find(id => answers[id].exception === null)!
    ;(answers[one] as EduExpected & { title?: string }).title = '別の名前'
    const r = migration.apply(CO, conversion, trialPackageLoose(answers), OWNER)
    expect(reason(r)).toBe('plan-problems')
    expect(!r.ok && r.detail?.some(d => d.includes('with other contents'))).toBe(true)
    expect(book().runs().map(x => x.state)).toEqual(['rolled_back'])
  })

  it('a new record changed after done: not rolled back, and that record is named', async () => {
    const r = appliedCopy()
    const enrolled = conn.prepare("SELECT s.record_id AS id FROM record_state s JOIN records r ON r.company_id = s.company_id AND r.id = s.record_id WHERE s.company_id = ? AND r.type = 'edu_enrollment' AND s.state = 'enrolled' AND r.folder IS NOT NULL LIMIT 1").get(CO) as { id: string }
    const acted = await engineOn(conn).act({ companyId: CO, userId: OWNER, role: 'owner' }, { kind: 'human' }, enrolled.id, 'take_leave', { expectedVersion: 1 })
    expect(acted.ok).toBe(true)
    expect(migration.rollback(CO, r.runId)).toEqual({ ok: false, reason: 'changed', changed: [{ id: enrolled.id, what: ['state', 'ledger'] }] })
    expect(book().run(r.runId)?.state).toBe('done')
  })

  it('a record of a new type the move did not make: not rolled back, and it is named (Codex review 2026-12-13)', async () => {
    const r = appliedCopy()
    const made = await engineOn(conn).create({ companyId: CO, userId: OWNER, role: 'owner' }, { kind: 'human' }, { type: 'edu_person', title: '新しく来た人', folder: EDU_DEPARTMENTS[0] })
    if (!made.ok) throw new Error(JSON.stringify(made.body))
    expect(migration.rollback(CO, r.runId)).toEqual({ ok: false, reason: 'changed', changed: [{ id: made.value.record.id, what: ['not-made-by-the-move'] }] })
    expect(book().run(r.runId)?.state).toBe('done')
  })

  it('a made record\'s own links changed without an entry (an import): not rolled back (Codex review 2026-12-13)', () => {
    const r = appliedCopy()
    const contract = conn.prepare("SELECT r.id FROM records r WHERE r.company_id = ? AND r.type = 'edu_contract' AND (SELECT count(*) FROM record_links l WHERE l.company_id = r.company_id AND l.source_id = r.id AND l.name = 'learners') > 1 LIMIT 1").get(CO) as { id: string }
    const learners = recs().linksFrom([contract.id]).filter(l => l.name === 'learners').map(l => l.targetId as string)
    const writer = createExternalRecordWriter({
      companyData: source, transactions: sqliteTransactions(conn), clock: { now: () => TS, nowMs: () => 0 },
      ids: { newId: () => crypto.randomUUID(), newToken: () => crypto.randomUUID().replace(/-/g, '') },
      isMember: (co, u) => roleOf(co, u) !== null, roleOf, notify: () => {},
    })
    const imported = writer.apply(CO, {
      recordId: contract.id, type: 'edu_contract', folder: null, audience: null, title: null, fields: {}, links: { learners: learners.slice(0, 1) },
      action: 'p.import', source: 'p', receipt: { system: 'p', objectId: '1', at: TS } as never,
    })
    expect(imported).toMatchObject({ ok: true, changed: false })
    // The import wrote no entry and no version: only the comparison with what the move wrote sees it.
    expect(recs().ledger(contract.id)).toHaveLength(1)
    expect(migration.rollback(CO, r.runId)).toEqual({ ok: false, reason: 'changed', changed: [{ id: contract.id, what: ['links-or-audience'] }] })
    expect(book().run(r.runId)?.state).toBe('done')
  })

  it('a made record given another audience without an entry: not rolled back (Codex review 2026-12-13)', () => {
    const r = appliedCopy()
    const person = book().madeFor('edu_student').find(m => m.role === 'person')!.recordId
    recs().createAudience('aud-1', [{ type: 'user', id: OWNER }], TS, OWNER)
    recs().giveAudience(person, 'aud-1', null)
    expect(recs().ledger(person)).toHaveLength(1)
    expect(migration.rollback(CO, r.runId)).toEqual({ ok: false, reason: 'changed', changed: [{ id: person, what: ['links-or-audience'] }] })
  })

  it('a link from another record onto a new one: not rolled back', () => {
    const r = appliedCopy()
    const person = book().madeFor('edu_student').find(m => m.role === 'person')!.recordId
    const task = conn.prepare("SELECT id FROM records WHERE company_id = ? AND type = 'edu_student' LIMIT 1").get(CO) as { id: string }
    recs().replaceLinks(task.id, [{ sourceId: task.id, name: 'related', position: 0, targetId: person, targetPath: null }])
    expect(migration.rollback(CO, r.runId)).toEqual({ ok: false, reason: 'changed', changed: [{ id: person, what: ['linked'] }] })
  })

  it('only the latest run of the old type', () => {
    const first = applied(trialPackage())
    value(migration.rollback(CO, first.runId))
    applied(trialPackage())
    conn.prepare("UPDATE record_migration_runs SET state = 'done' WHERE company_id = ? AND id = ?").run(CO, first.runId)
    expect(reason(migration.rollback(CO, first.runId))).toBe('not-latest-run')
  })
})

describe('the command', () => {
  it('never reaches the server: no import of composition, the server clock or db/index', () => {
    const SRC = resolve(__dirname, '../../src')
    const seen = new Set<string>()
    const walk = (f: string) => {
      if (seen.has(f)) return
      seen.add(f)
      const text = readFileSync(f, 'utf8')
      for (const m of text.matchAll(/^(?:import|export)[^'"]*from '(\.[^']+)'/gm)) {
        const base = resolve(dirname(f), m[1])
        for (const c of [`${base}.ts`, join(base, 'index.ts')]) { try { readFileSync(c); walk(c); break } catch { /* next */ } }
      }
    }
    walk(join(SRC, 'cli', 'type-migration.ts'))
    const reached = [...seen].map(f => relative(SRC, f))
    expect(reached).toContain('services/type-migration.ts')
    for (const banned of ['composition.ts', 'index.ts', 'app.ts', 'db/index.ts', 'services/server-clock.ts']) expect(reached, banned).not.toContain(banned)
  })

  it('stops on a database this version has not migrated, and migrates nothing', () => {
    const bare = join(dir, `bare-${fileN}.sqlite`)
    const c = new Database(bare)
    c.exec('CREATE TABLE companies (id TEXT)')
    c.close()
    const lines: string[] = []
    expect(runTypeMigrationCommand(['rollback', CO, 'mig.x'], { dbPath: bare, conversions: {}, out: l => lines.push(l) })).toBe(1)
    expect(lines[0]).toMatch(/start this version of the server once/)
    const after = new Database(bare, { readonly: true })
    expect(after.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'").get()).toEqual({ n: 1 })
    after.close()
  })
})

function value<T extends { ok: boolean }>(r: T): T {
  if (!r.ok) throw new Error(JSON.stringify(r))
  return r
}
/** A fresh copy of the seeded company (inside one test). */
function beforeEachAgain() {
  conn.close()
  file = join(dir, `db-${fileN++}.sqlite`)
  copyFileSync(template, file)
  open()
}
/** The package of the live data even when a group would be reused with other contents (what an operator holds). */
function trialPackageLoose(answers: unknown): MigrationPackage {
  const live = migration.trial(CO, { ...conversion, id: conversion.id }, answers)
  if (live.ok) return JSON.parse(JSON.stringify(live.package)) as MigrationPackage
  // The trial refuses to package it; build the package the operator would have from a database before the first run.
  const c = new Database(template, { readonly: true })
  const before = createTypeMigration({ companyData: sqliteCompanyData(c), transactions: sqliteTransactions(c), clock: { now: () => TS, nowMs: () => 0 }, ids: { newId: () => 'x', newToken: () => 'x' }, memberships: sqliteMembershipRepository(c) })
  const r = before.trial(CO, conversion, answers)
  c.close()
  if (!r.ok) throw new Error(r.reason)
  return JSON.parse(JSON.stringify(r.package)) as MigrationPackage
}
/** The package of the run just applied (the same live data). */
function trialPackageOfRun(): MigrationPackage {
  return trialPackageLoose(answerKey)
}
