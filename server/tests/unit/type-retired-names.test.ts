/**
 * Retired internal names are never used again (records.md "Kinds of type change", type migration
 * stage B): `shared/core/record-type-retired.ts` asked by the type index (`applyRecordChanges`) and
 * by a business plugin's type store (`businessTypePlan`).
 *
 * Guards:
 * - a company's type file that brings back a field, link, state or action name an earlier stored
 *   version had and the version in force dropped leaves the definition in force (problem
 *   `retired_name_reused`); the same history without the name coming back is accepted;
 * - only removals stored since the check exists (`RETIRED_NAMES_SINCE`) count: a name dropped
 *   before stays usable — the core task's `customer` link of task v4 may still be added;
 * - a retired type's file takes no new definition (problem `retired_type`), even an additive one;
 * - a plugin's newer version that brings back a retired name, or any version of a retired type,
 *   is not stored and reported as a conflict.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { applyRecordChanges, currentTypes } from '../../src/services/record-index'
import { businessTypePlan } from '../../src/services/plugins/plugin-service-common'
import { canonicalTypeJson, parseTypeFile, type TypeDefinition } from '../../../shared/core/record-types'
import { RETIRED_NAMES_SINCE, reusedRetiredNames } from '../../../shared/core/record-type-retired'
import { coreTypeDefinitions } from '../../../shared/core/core-types'
import { TASK_V4_TEXT } from '../helpers/task-v4'

const TS = '2026-12-12T00:00:00.000Z'
/** Stored once the check exists / before it. */
const AFTER = '2026-12-20T00:00:00.000Z'
const BEFORE = '2026-11-20T00:00:00.000Z'
let conn: Database.Database
let source: CompanyDataSource

/** A 受講生-like type; `extra` lines go under `fields:`, `states` and `actions` replace the defaults. */
const STUDENT = (version: number, o: { extra?: string; links?: string; states?: string; actions?: string } = {}) => `---
label: 受講生
version: ${version}
storage: server
fields:
  email: { label: メール, kind: text, source: server }
${o.extra ?? ''}links:
${o.links ?? '  coach_of: { label: 担当, target: student, cardinality: many }\n'}states: ${o.states ?? '[enrolled, completed]'}
initial: enrolled
actions:
${o.actions ?? '  complete: { label: 修了にする, from: [enrolled], to: completed, who: [admin] }\n'}---
`

function def(name: string, text: string): TypeDefinition {
  const p = parseTypeFile(name, text)
  if (!p.ok) throw new Error(p.errors.join())
  return p.definition
}

/** Store a version as if an earlier build had accepted it (the history a migration leaves). */
function stored(name: string, text: string, source_: 'file' | 'plugin' = 'file', createdAt = AFTER) {
  const d = def(name, text)
  source.forCompany('a').records.insertTypeVersion({ name, version: d.version, definition: canonicalTypeJson(d), source: source_, commitSha: null, createdAt })
}

function push(changes: Record<string, string>, retired?: (type: string) => boolean) {
  const handle = source.forCompany('a')
  sqliteTransactions(conn).run(() => applyRecordChanges(handle.records, {
    repoKey: 'company', scopeId: null, prefix: '', full: false, tip: 'a'.repeat(40), at: TS,
    changes: Object.entries(changes).map(([path, text]) => ({ path, text })), scopes: handle.scopes.listWithRules(),
    ...(retired ? { retiredType: retired } : {}),
  }))
}

const inForce = (name: string) => currentTypes(source.forCompany('a').records).get(name)?.version
const problems = () => source.forCompany('a').records.problems(50).map(p => ({ kind: p.kind, detail: p.detail }))

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('a-root', 'a', '', 'company', ?)").run(TS)
  source.forCompany('a').records.setEnabled(true, 'u-owner', TS)
  // Version 1 had a payment field, a paused state, a pause action and a contract link;
  // version 2 (in force) no longer has them — what a migration leaves behind.
  stored('student', STUDENT(1, {
    extra: '  payment: { label: 支払い, kind: text, source: server }\n',
    links: '  coach_of: { label: 担当, target: student, cardinality: many }\n  contract: { label: 契約, target: student, cardinality: one }\n',
    states: '[enrolled, paused, completed]',
    actions: '  complete: { label: 修了にする, from: [enrolled], to: completed, who: [admin] }\n  pause: { label: 休む, from: [enrolled], to: paused, who: [admin] }\n',
  }), 'file', BEFORE)
  stored('student', STUDENT(2))
})

describe('the type index', () => {
  it.each([
    ['a field', { extra: '  payment: { label: 支払い（新）, kind: choice, source: server, options: [a, b] }\n' }, '欄「payment」'],
    ['a link', { links: '  coach_of: { label: 担当, target: student, cardinality: many }\n  contract: { label: 契約, target: student, cardinality: many }\n' }, 'つながり「contract」'],
    ['a state', { states: '[enrolled, completed, paused]' }, '状態「paused」'],
    ['an action', { actions: '  complete: { label: 修了にする, from: [enrolled], to: completed, who: [admin] }\n  pause: { label: 止める, from: [enrolled], to: completed, who: [admin] }\n' }, '操作「pause」'],
  ] as const)('a retired %s name coming back leaves the definition in force', (_what, o, word) => {
    push({ '.acb/types/student.md': STUDENT(3, o) })
    expect(inForce('student')).toBe(2)
    const p = problems().find(x => x.kind === 'retired_name_reused')
    expect(p?.detail).toContain(word)
  })

  it('a name removed before the check existed may come back (nothing newly refused)', () => {
    stored('older', STUDENT(1, { states: '[enrolled, paused, completed]' }), 'file', BEFORE)
    stored('older', STUDENT(2), 'file', BEFORE)
    push({ '.acb/types/older.md': STUDENT(3, { states: '[enrolled, completed, paused]' }) })
    expect(inForce('older')).toBe(3)
    expect(problems()).toEqual([])
  })

  it('a new name with the same history is an ordinary additive version', () => {
    push({ '.acb/types/student.md': STUDENT(3, { extra: '  memo: { label: メモ, kind: long_text, source: server }\n' }) })
    expect(inForce('student')).toBe(3)
    expect(problems()).toEqual([])
  })

  it('a retired type takes no new definition, even an additive one; other types are unaffected', () => {
    const retired = (t: string) => t === 'student'
    push({
      '.acb/types/student.md': STUDENT(3, { extra: '  memo: { label: メモ, kind: long_text, source: server }\n' }),
      '.acb/types/person.md': '---\nlabel: 人物\nversion: 1\nstorage: server\nstates: []\n---\n',
    }, retired)
    expect(inForce('student')).toBe(2)
    expect(inForce('person')).toBe(1)
    expect(problems().map(p => p.kind)).toEqual(['retired_type'])
  })
})

describe('the core task’s old customer link', () => {
  const task = coreTypeDefinitions().find(d => d.name === 'task')!
  const v4 = def('task', TASK_V4_TEXT)
  const extended: TypeDefinition = { ...task, version: task.version + 1, links: { ...task.links, customer: v4.links.customer } }

  it('a company extending task with customer is still accepted: the core dropped it before the check', () => {
    expect(BEFORE < RETIRED_NAMES_SINCE).toBe(true)
    expect(reusedRetiredNames([{ definition: v4, createdAt: '2026-11-01T00:00:00.000Z' }, { definition: task, createdAt: BEFORE }], extended)).toEqual([])
  })

  it('the same removal stored after the check exists would retire it', () => {
    expect(reusedRetiredNames([{ definition: v4, createdAt: BEFORE }, { definition: task, createdAt: AFTER }], extended).join()).toContain('つながり「customer」')
  })
})

describe('a business plugin’s types', () => {
  beforeEach(() => {
    stored('course', STUDENT(1, { states: '[enrolled, paused, completed]', actions: '  complete: { label: 修了にする, from: [enrolled], to: completed, who: [admin] }\n' }), 'plugin')
    stored('course', STUDENT(2), 'plugin')
  })

  it('a newer version bringing back a retired name is not stored', () => {
    const plan = businessTypePlan(source, 'a', { course: def('course', STUDENT(3, { states: '[enrolled, completed, paused]' })) })
    expect(plan.store).toEqual([])
    expect(plan.breakingUpgrade).toBe(true)
    expect(plan.conflicts.join()).toContain('状態「paused」')
  })

  it('an additive newer version is stored; a retired type is not', () => {
    const next = def('course', STUDENT(3, { extra: '  memo: { label: メモ, kind: long_text, source: server }\n' }))
    expect(businessTypePlan(source, 'a', { course: next }).store.map(d => d.version)).toEqual([3])
    const plan = businessTypePlan(source, 'a', { course: next }, t => t === 'course')
    expect(plan.store).toEqual([])
    expect(plan.conflicts.join()).toContain('引退')
  })
})
