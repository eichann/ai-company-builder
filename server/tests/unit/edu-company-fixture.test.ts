/**
 * 「みらい学舎」's data for the type migration (stage C step 2: tests/fixtures/edu-company/). The
 * conversion (step 5) and the migration's tools (steps 4 and 6) are tested on it, so what they rely
 * on is held here:
 *
 * - the old type and the three target types parse, and every row seeds through the real engine
 *   (create, then the old type's actions) and ends where its answer says (state, coach, place:
 *   both departments, owner-only and members-only);
 * - the ledger holds the history the exceptions are about (休学・復学, 担当を替える);
 * - the answer key covers each of the eight exceptions of design §1-2, and every row has exactly
 *   one destination; its groups mean what they say (a person key is one name and address, a
 *   shared contract one company); the shared address and the same person in another place are
 *   never one person; nothing carries the payment over;
 * - the data is the same on every build (a fixed seed), and nothing in it is a real address.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createRecordEngine, type RecordEngine } from '../../src/services/record-engine'
import { canonicalTypeJson, parseTypeFile } from '../../../shared/core/record-types'
import { EDU_NEW_TYPES, EDU_OLD_TYPES } from '../fixtures/edu-company/types'
import {
  buildEduStudents, EDU_DEPARTMENTS, EDU_EXCEPTIONS, EDU_EXPECTED, EDU_PEOPLE, EDU_STUDENTS, type EduExpected,
} from '../fixtures/edu-company/students'
import { seedEduStudents } from '../fixtures/edu-company/seed'

const CO = 'mirai'
const TS = '2026-12-12T00:00:00.000Z'
let conn: Database.Database
let source: CompanyDataSource
let engine: RecordEngine

const people = Object.values(EDU_PEOPLE)
const roleOf = (co: string, u: string) => (co === CO ? people.find(p => p.id === u)?.role ?? null : null)
const isMember = (co: string, u: string) => roleOf(co, u) !== null
const byKey = new Map(EDU_EXPECTED.map(e => [e.key, e]))
const rowsOf = (exception: string) => EDU_STUDENTS.filter(r => byKey.get(r.key)!.exception === exception)

function company() {
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, 'みらい学舎', CO, EDU_PEOPLE.owner.id, TS, TS)
  for (const p of people) {
    conn.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${p.id}`, p.id, CO, p.role, TS, TS)
  }
  const rule = (id: string, scope: string, type: 'everyone' | 'user', subject: string | null, read: 0 | 1) =>
    conn.prepare('INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, scope, type, subject, read, read, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('root', ?, '', 'company', ?)").run(CO, TS)
  rule('root-r', 'root', 'everyone', null, 1)
  EDU_DEPARTMENTS.forEach((d, i) => {
    conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, ?, 'folder', ?)").run(`d${i}`, CO, d, TS)
    rule(`d${i}-r`, `d${i}`, 'everyone', null, 1)
    conn.prepare('INSERT INTO departments (id, company_id, name, folder, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(`dep${i}`, CO, d, d, i, TS, TS)
  })
  const records = source.forCompany(CO).records
  records.setEnabled(true, EDU_PEOPLE.owner.id, TS)
  ensureCoreTypes(records, TS)
  for (const [name, text] of Object.entries(EDU_OLD_TYPES)) {
    const p = parseTypeFile(name, text)
    if (!p.ok) throw new Error(p.errors.join())
    records.insertTypeVersion({ name, version: 1, definition: canonicalTypeJson(p.definition), source: 'file', commitSha: null, createdAt: TS })
  }
}

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  let tick = 0
  let n = 0
  engine = createRecordEngine({
    companyData: source,
    transactions: sqliteTransactions(conn),
    clock: { now: () => `2026-12-12T01:${String(Math.floor(tick / 60) % 60).padStart(2, '0')}:${String(tick++ % 60).padStart(2, '0')}.000Z`, nowMs: () => 0 },
    ids: { newId: () => `id-${++n}`, newToken: () => Math.random().toString(16).slice(2).padEnd(16, '0') },
    files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
    managedFolders: () => [],
    isMember,
    roleOf,
    notify: () => {},
  })
  company()
})

async function seed() {
  const member = (userId: string) => ({ companyId: CO, userId, role: roleOf(CO, userId) as string })
  const human = { kind: 'human' as const }
  return seedEduStudents({
    async create(userId, body) {
      const r = await engine.create(member(userId), human, body)
      if (!r.ok) throw new Error(`create: ${JSON.stringify(r.body)} ${JSON.stringify(body)}`)
      return r.value.record.id
    },
    async act(userId, recordId, action, body) {
      const r = await engine.act(member(userId), human, recordId, action, body)
      if (!r.ok) throw new Error(`${action}: ${JSON.stringify(r.body)}`)
    },
  })
}

describe('the types', () => {
  it.each(Object.entries({ ...EDU_OLD_TYPES, ...EDU_NEW_TYPES }))('%s parses, stored on the server, no money field', (name, text) => {
    const p = parseTypeFile(name, text)
    if (!p.ok) throw new Error(p.errors.join())
    expect(p.definition.storage).toBe('server')
    expect(Object.values(p.definition.fields).some(f => f.money)).toBe(false)
  })
})

describe('seeding through the engine', () => {
  it('every row ends where its answer says, in its place, with its history in the ledger', async () => {
    const ids = await seed()
    expect(ids.size).toBe(60)
    const records = source.forCompany(CO).records
    const rows = new Map(records.byIds([...ids.values()]).map(r => [r.id, r]))
    const states = new Map(records.states([...ids.values()]).map(s => [s.recordId, s]))
    for (const row of EDU_STUDENTS) {
      const id = ids.get(row.key)!
      const exp = byKey.get(row.key)!
      const st = states.get(id)!
      const fields = JSON.parse(st.fields) as Record<string, unknown>
      const after = row.steps.reduce((s, x) => (x.action === 'take_leave' ? 'on_leave' : x.action === 'return_from_leave' ? 'enrolled' : x.action === 'complete' ? 'completed' : s), 'enrolled')
      expect(st.state, row.key).toBe(exp.enrollment?.state ?? after)
      if (exp.enrollment) expect(fields.coach, row.key).toBe(EDU_PEOPLE[exp.enrollment.coach].id)
      expect(fields.payment).toBe(row.payment)
      const rec = rows.get(id)!
      if ('folder' in row.place) expect(rec.folder).toBe(row.place.folder)
      else if ('personal' in row.place) expect(rec.personalOwner).toBe(EDU_PEOPLE[row.by].id)
      else expect(rec.members).not.toBeNull()
      expect(records.ledger(id).map(e => e.action)).toEqual(['create', ...row.steps.map(s => s.action)])
    }
    const leave = rowsOf('leave_and_return')[0]
    expect(records.ledger(ids.get(leave.key)!).map(e => e.action)).toEqual(['create', 'take_leave', 'return_from_leave'])
    const changed = rowsOf('coach_changed')[0]
    expect(records.ledger(ids.get(changed.key)!).map(e => e.action)).toEqual(['create', 'change_coach'])
  })

  it('the places cover both departments, owner-only and members-only', () => {
    const kinds = new Set(EDU_STUDENTS.map(r => ('folder' in r.place ? r.place.folder : 'personal' in r.place ? 'owner-only' : 'members-only')))
    expect([...kinds].sort()).toEqual([...EDU_DEPARTMENTS, 'members-only', 'owner-only'].sort())
  })
})

describe('the answer key', () => {
  it('has sixty rows, one destination each, and every exception of the design', () => {
    expect(EDU_STUDENTS).toHaveLength(60)
    expect(EDU_EXPECTED.map(e => e.key)).toEqual(EDU_STUDENTS.map(r => r.key))
    expect(new Set(EDU_EXPECTED.map(e => e.key)).size).toBe(60)
    for (const x of EDU_EXCEPTIONS) expect(rowsOf(x).length, x).toBeGreaterThan(0)
    for (const e of EDU_EXPECTED) {
      if (e.result === 'migrated') expect(e.person && e.contract && e.enrollment && e.party, e.key).toBeTruthy()
      else expect([e.person, e.contract, e.enrollment, e.reviewReason !== null]).toEqual([null, null, null, true])
      expect(e.notCarried[0], e.key).toMatch(/^支払い：/)
    }
  })

  it('a person key is one name and address; a shared contract is one company in one place', () => {
    const groups = (pick: (e: EduExpected) => string | null) => {
      const out = new Map<string, typeof EDU_STUDENTS[number][]>()
      for (const r of EDU_STUDENTS) {
        const k = pick(byKey.get(r.key)!)
        if (k) out.set(k, [...(out.get(k) ?? []), r])
      }
      return out
    }
    for (const rows of groups(e => e.person).values()) {
      expect(new Set(rows.map(r => `${r.name}|${r.email}|${JSON.stringify(r.place)}`)).size).toBe(1)
    }
    for (const rows of groups(e => e.contract).values()) {
      if (rows.length === 1) continue
      expect(new Set(rows.map(r => `${r.corporateName}|${JSON.stringify(r.place)}|${r.course}`)).size).toBe(1)
      expect(rows[0].corporateName).not.toBeNull()
    }
  })

  it('the exceptions go where design §1-2 says', () => {
    const exp = (x: string) => rowsOf(x).map(r => byKey.get(r.key)!)
    const distinct = (list: EduExpected[], k: 'person' | 'contract') => new Set(list.map(e => e[k])).size
    // 一人二講座 and 再受講: one person, two contracts, two 在籍.
    for (const x of ['two_courses', 'retake_after_completion']) {
      expect([distinct(exp(x), 'person'), distinct(exp(x), 'contract'), exp(x).length], x).toEqual([1, 2, 2])
    }
    expect(exp('retake_after_completion').map(e => e.enrollment!.state)).toEqual(['completed', 'enrolled'])
    // 法人一括: five people, one contract with the company.
    expect([distinct(exp('corporate_bulk'), 'person'), distinct(exp('corporate_bulk'), 'contract')]).toEqual([5, 1])
    expect(exp('corporate_bulk')[0].party).toEqual({ kind: 'corporate', name: '架空商事B' })
    // 範囲違いの法人一括: not bundled, waiting for a person.
    expect(exp('corporate_split_place').map(e => e.result)).toEqual(['needs_review', 'needs_review', 'needs_review'])
    expect(new Set(rowsOf('corporate_split_place').map(r => JSON.stringify(r.place))).size).toBe(2)
    // 共有メール and the same person in another place: two people, never one.
    for (const x of ['shared_email', 'same_person_other_place']) {
      expect(new Set(rowsOf(x).map(r => r.email)).size, x).toBe(1)
      expect(distinct(exp(x), 'person'), x).toBe(2)
    }
    expect(new Set(rowsOf('same_person_other_place').map(r => r.name)).size).toBe(1)
    // 休学・復学: one 在籍, 在籍中 again; 担当変更: the coach now; the dates 未確認 in both.
    expect(exp('leave_and_return')[0].enrollment!.state).toBe('enrolled')
    expect(exp('coach_changed')[0].enrollment!.coach).toBe('otsu')
    for (const x of ['leave_and_return', 'coach_changed']) expect(exp(x)[0].unconfirmed, x).toHaveLength(1)
  })

  it('is the same on every build, and its addresses are not real', () => {
    expect(buildEduStudents()).toEqual({ rows: EDU_STUDENTS, expected: EDU_EXPECTED })
    for (const r of EDU_STUDENTS) expect(r.email).toMatch(/@example\.invalid$/)
  })
})
