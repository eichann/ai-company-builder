/**
 * A company's additions to a core type (shared/core/core-type-extension.ts, services/record-index.ts, owner decision
 * 2026-12-21).
 *
 * Guards:
 * - the core's part in force is the core's, whatever the company's file says of it, for every core type;
 * - what the company added and what the core added are both in force whichever version number is higher, after the
 *   index and the startup move alike, run twice, and on a server put back to an older build;
 * - a company adds `x_` fields and links and actions that write only those; no state; anything else is refused whole;
 * - an action the company added never accepts a task for its assignee, changes whose turn it is nor tells them;
 * - no undo puts a record into a state no longer used;
 * - a name a core update took away is not one the company retired; one the company took away is;
 * - a new long core field goes to the content store although a company's file took the core's number;
 * - the operator's command counts what is not in force without writing, and moves the records of an added state.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import { join } from 'path'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { migrateCompanyTaskVersion } from '../../src/adapters/sqlite/records'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { runTypeExtensionsCommand } from '../../src/cli/type-extensions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import type { Member } from '../../src/services/access'
import { createRecordEngine, type RecordEngine } from '../../src/services/record-engine'
import { applyRecordChanges, currentTypes, ensureCoreTypes } from '../../src/services/record-index'
import { createRecordService, type RecordService } from '../../src/services/records'
import { CORE_TYPE_FILES, coreTypeDefinitions, MIGRATION_ACTOR, TASK_VERSION } from '../../../shared/core/core-types'
import { COMPANY_NAME_PREFIX, composeCoreType, coreTypeOf } from '../../../shared/core/core-type-extension'
import { canonicalTypeJson, parseTypeFile, type TypeDefinition } from '../../../shared/core/record-types'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { concernedOver } from '../helpers/concerned'

const TS = '2026-12-20T00:00:00.000Z'
const FILE = '.acb/types/task.md'
const core = coreTypeOf('task') as TypeDefinition
let conn: Database.Database
let source: CompanyDataSource
let engine: RecordEngine
let service: RecordService
let told: string[] = []
const PEOPLE = ['u-owner', 'u-alice', 'u-bob']
const m = (userId: string): Member => ({ companyId: 'a', userId, role: userId === 'u-owner' ? 'owner' : 'member' })
const records = () => source.forCompany('a').records
const inForce = (type = 'task') => currentTypes(records()).get(type)!
const problems = () => records().problems(50).map(p => ({ kind: p.kind, detail: p.detail }))

/** The core's task file at `version` with lines added under `fields:`, `links:` and `actions:`. */
const file = (version: number, add: { fields?: string; links?: string; actions?: string; states?: string } = {}, type = 'task') => {
  let text = CORE_TYPE_FILES[type].replace(/^version: \d+$/m, `version: ${version}`)
  for (const part of ['fields', 'links', 'actions'] as const) if (add[part]) text = text.replace(new RegExp(`^${part}:\n`, 'm'), `${part}:\n${add[part]}`)
  return add.states ? text.replace(/^states: \[/m, `states: [${add.states}, `) : text
}
const MEMO = '  x_memo: { label: 会社のメモ, kind: text, source: server }\n'
const SET_MEMO = '  x_set_memo: { label: メモを書く, who: [anyone], args: { x_memo: text } }\n'
const push = (text: string | null, path = FILE) => sqliteTransactions(conn).run(() => applyRecordChanges(records(), {
  repoKey: 'company', scopeId: null, prefix: '', full: false, tip: 'a'.repeat(40), at: TS, changes: [{ path, text }], scopes: source.forCompany('a').scopes.listWithRules(),
}))
const parsed = (name: string, text: string): TypeDefinition => {
  const r = parseTypeFile(name, text)
  if (!r.ok) throw new Error(r.errors.join(' / '))
  return r.definition
}
/** A row as an earlier build stored it: the file's text as it was, the core's part included. */
const storedFile = (def: TypeDefinition, at = TS) => records().insertTypeVersion({ name: def.name, version: def.version, definition: canonicalTypeJson(def), source: 'file', commitSha: null, createdAt: at })
/** What a newer build of the server stored: the core's task with one more field. */
const newerCore = (version: number): TypeDefinition => ({ ...core, version, fields: { ...core.fields, core_new: { label: '新しい欄', kind: 'long_text', source: 'server' } } })
function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
const corePart = (d: TypeDefinition) => {
  const only = (part: 'fields' | 'links' | 'actions') => Object.fromEntries(Object.entries(d[part]).filter(([n]) => n in coreTypeOf(d.name)![part]))
  return canonicalTypeJson({ ...d, fields: only('fields'), links: only('links'), actions: only('actions') } as TypeDefinition)
}

function database(path = ':memory:') {
  conn = new Database(path)
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  for (const id of ['a', 'b']) {
    conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, id, 'u-owner', TS, TS)
    conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '', 'company', ?)").run(`${id}-root`, id, TS)
    conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'everyone', NULL, 1, 1, ?)").run(`${id}-root-r`, `${id}-root`, TS)
    source.forCompany(id).records.setEnabled(true, 'u-owner', TS)
    ensureCoreTypes(source.forCompany(id).records, TS)
  }
  const clock = { now: () => TS, nowMs: () => 0 }
  engine = createRecordEngine({
    companyData: source, transactions: sqliteTransactions(conn), clock,
    ids: { newId: () => 'x', newToken: () => Math.random().toString(16).slice(2).padEnd(16, '0') },
    isMember: (_c, userId) => PEOPLE.includes(userId), roleOf: (_c, userId) => (userId === 'u-owner' ? 'owner' : 'member'), notify: (_c, userIds) => { told.push(...userIds) },
    concerned: concernedOver(source), files: { appendHistoryLine: async () => true, fileAtCommit: async () => true }, managedFolders: () => [],
    // Nobody accepts by a setting: a task asked of someone else waits for them.
    autoAccepts: () => false,
  })
  service = createRecordService({ companyData: source, concerned: concernedOver(source), clock, indexer: { schedule: async () => {} } })
}
beforeEach(() => database())

describe('the core’s part is the core’s', () => {
  it('for every core type: a file that says otherwise of who, via, money, states, options or names changes none of it', () => {
    for (const def of coreTypeDefinitions()) {
      const loose: TypeDefinition = {
        ...def, label: '別の名前', version: 999, implements: [], storage: 'either', initial: def.states[1] ?? null, final: [], placeFollows: undefined, createStates: undefined,
        fields: { ...Object.fromEntries(Object.entries(def.fields).map(([n, f]) => [n, { ...f, label: '別', money: undefined, ...(f.options ? { options: [...f.options, 'more'] } : {}) }])), x_memo: { label: 'メモ', kind: 'text', source: 'server' } },
        actions: Object.fromEntries(Object.entries(def.actions).map(([n, a]) => [n, { ...a, who: ['anyone', 'ai'], via: ['plugin'], approval: 'none', whoUnless: undefined, note: 'none' }])),
      }
      const now = composeCoreType(coreTypeOf(def.name)!, loose)
      expect(now.definition.fields.x_memo, def.name).toBeDefined()
      expect(corePart(now.definition), def.name).toBe(canonicalTypeJson(def))
    }
  })

  it('through the index: a differing copy of the core’s part is not used nor stored, and the file’s place says so', () => {
    const text = file(TASK_VERSION + 1, { fields: MEMO }).replace('label: 完了にする', 'label: 終わりにする')
    push(text)
    expect(inForce().definition.fields.x_memo).toBeDefined()
    expect(corePart(inForce().definition)).toBe(canonicalTypeJson(core))
    const row = records().typeVersions().find(r => r.name === 'task' && r.source === 'file')!
    expect((JSON.parse(row.definition) as TypeDefinition).actions.complete).toEqual(core.actions.complete)
    expect(problems()).toEqual([{ kind: 'core_part_ignored', detail: expect.stringContaining('操作「complete」') }])
  })

  it('one company’s addition is not another’s, and no reader can change the core’s copy', () => {
    push(file(TASK_VERSION + 1, { fields: MEMO }))
    expect(currentTypes(source.forCompany('b').records).get('task')!.definition.fields.x_memo).toBeUndefined()
    expect(() => { coreTypeOf('task')!.actions.complete.who.push('anyone') }).toThrow()
  })

  it('no core name begins with the companies’ prefix', () => {
    for (const d of coreTypeDefinitions()) for (const n of [...Object.keys(d.fields), ...Object.keys(d.links), ...Object.keys(d.actions), ...d.states]) expect(n.startsWith(COMPANY_NAME_PREFIX), `${d.name}.${n}`).toBe(false)
  })
})

describe('both parts stay in force', () => {
  it.each([['lower', TASK_VERSION - 1], ['equal', TASK_VERSION], ['higher', 100]] as const)('a company’s file of a %s number: its field and the core’s newest, after the index and the startup move, twice', (_w, version) => {
    conn.prepare("DELETE FROM record_types WHERE company_id = 'a' AND name = 'task'").run()
    // Written over an older core: it lacks 目的を直す, and has the company's memo.
    const actions = Object.fromEntries(Object.entries(core.actions).filter(([n]) => n !== 'set_purpose'))
    storedFile({ ...core, version, actions, fields: { ...core.fields, x_memo: { label: 'メモ', kind: 'text', source: 'server' } } })
    for (let i = 0; i < 2; i++) {
      ensureCoreTypes(records(), TS)
      migrateCompanyTaskVersion(conn, 'a', TS)
      expect(inForce()).toMatchObject({ version: TASK_VERSION, source: 'file' })
      expect(inForce().definition.fields.x_memo).toBeDefined()
      expect(inForce().definition.actions.set_purpose).toEqual(core.actions.set_purpose)
    }
    expect(records().typeVersions().filter(r => r.name === 'task' && r.version === version)).toHaveLength(1)
    const made = ok(engine.create(m('u-alice'), { kind: 'human' }, { type: 'task', title: '見本', fields: { assignee: 'u-alice', x_memo: '大事' } })).record
    expect(made).toMatchObject({ typeVersion: TASK_VERSION, fields: { x_memo: '大事' } })
  })

  it('a server put back to an older build keeps the newer core it stored, with the company’s part', () => {
    push(file(TASK_VERSION + 1, { fields: MEMO }))
    records().keepCoreType(newerCore(TASK_VERSION + 2), TS)
    expect(inForce().version).toBe(TASK_VERSION + 2)
    expect(Object.keys(inForce().definition.fields)).toEqual(expect.arrayContaining(['core_new', 'x_memo']))
  })

  it('there, the company still edits its file, and an action only the newer core has is the core’s (it accepts)', async () => {
    const newer = newerCore(TASK_VERSION + 1)
    newer.actions = { ...newer.actions, core_go: { ...core.actions.accept } }
    records().keepCoreType(newer, TS)
    push(file(TASK_VERSION + 2, { fields: MEMO }))
    push(file(TASK_VERSION + 3, { fields: `${MEMO}  x_more: { label: もう一つ, kind: text, source: server }\n` }))
    expect(problems().map(p => p.kind)).toEqual(['core_part_ignored'])
    expect(Object.keys(inForce().definition.fields)).toEqual(expect.arrayContaining(['core_new', 'x_memo', 'x_more']))
    const t = ok(engine.create(m('u-alice'), { kind: 'human' }, { type: 'task', title: '見本', fields: { assignee: 'u-bob' } })).record
    ok(await engine.act(m('u-bob'), { kind: 'human' }, t.id, 'core_go', { expectedVersion: 1 }))
    expect(JSON.parse(records().states([t.id])[0].fields)).toMatchObject({ accepted_by: 'u-bob' })
  })

  it('a type with no row of its own is still not the company’s', () => {
    conn.prepare("DELETE FROM record_types WHERE company_id = 'a' AND name = 'meeting'").run()
    expect(currentTypes(records()).has('meeting')).toBe(false)
  })

  it('a long field of the core goes to the content store although a company’s file took the core’s number', () => {
    conn.prepare("DELETE FROM record_types WHERE company_id = 'a' AND name = 'task'").run()
    const fields = Object.fromEntries(Object.entries(core.fields).filter(([n]) => n !== 'basis'))
    storedFile({ ...core, version: TASK_VERSION, fields })
    ensureCoreTypes(records(), TS)
    const text = '議事録のとても長い引用'
    const made = ok(engine.create(m('u-alice'), { kind: 'human' }, { type: 'task', title: '見本', fields: { assignee: 'u-alice', basis: text } })).record
    expect(records().states([made.id])[0].fields).toContain(text)
    expect((conn.prepare('SELECT fields FROM record_state WHERE record_id = ?').get(made.id) as { fields: string }).fields).not.toContain(text)
  })
})

describe('what a company may add', () => {
  const REFUSED: Array<[string, Parameters<typeof file>[1], RegExp]> = [
    ['a name without the prefix', { fields: '  memo: { label: メモ, kind: text, source: server }\n' }, /x_memo/],
    ['an action without the prefix', { fields: MEMO, actions: SET_MEMO.replace('x_set_memo', 'set_memo') }, /x_set_memo/],
    ['a field not given at creation', { fields: MEMO.replace('source: server', 'source: server, on_create: refuse') }, /on_create/],
    ['a state', { states: 'x_hold' }, /状態「x_hold」/],
    ['an action that moves the state', { actions: '  x_end: { label: 終える, to: done, who: [anyone] }\n' }, /to/],
    ['an action that writes a core field', { actions: '  x_take: { label: 取る, who: [anyone], args: { assignee: person } }\n' }, /assignee/],
    ['an action that renames the record', { actions: '  x_name: { label: 件名, who: [anyone], args: { title: text } }\n' }, /title/],
    ['an action that sets a core link', { actions: '  x_put: { label: 入れる, who: [anyone], links: [bundle] }\n' }, /bundle/],
    ...([['hand_to', 'hand_to: assignee'], ['notify', 'notify: assignee'], ['attach', 'attach: [files]'], ['decision', 'decision: true'], ['history_line', 'history_line: true'],
      ['approval', 'approval: undoable'], ['ok_from', 'ok_from: [assignee]']] as const)
      .map(([word, said]): [string, Parameters<typeof file>[1], RegExp] => [`an action with ${word}`, { fields: MEMO, actions: SET_MEMO.replace('who: [anyone]', `who: [anyone], ${said}`) }, new RegExp(word)]),
    ['an action with ai_on_request', { fields: MEMO, actions: SET_MEMO.replace('who: [anyone]', 'who: [assignee], ai_on_request: [assignee]') }, /ai_on_request/],
    ['an action with who_fallback', { fields: MEMO, actions: SET_MEMO.replace('who: [anyone]', 'who: [assignee], who_fallback: [admin]') }, /who_fallback/],
  ]
  it.each(REFUSED)('%s is refused, and nothing of the file is used', (_what, add, words) => {
    push(file(TASK_VERSION + 1, add))
    expect(inForce()).toMatchObject({ version: TASK_VERSION, source: 'core' })
    expect(problems()).toEqual([{ kind: 'invalid_type', detail: expect.stringMatching(words) }])
  })

  it('fields, links and the actions that write them are used; the same file read again changes nothing', () => {
    const add = { fields: MEMO, links: '  x_store: { label: 店, target: store, cardinality: one }\n', actions: `${SET_MEMO}  x_set_store: { label: 店を決める, from: [todo], who: [assignee, ai], links: [x_store], note: optional }\n` }
    for (let i = 0; i < 2; i++) push(file(TASK_VERSION + 1, add))
    expect(problems()).toEqual([])
    expect(Object.keys(inForce().definition.actions)).toEqual(expect.arrayContaining(['x_set_memo', 'x_set_store', 'complete']))
    expect(records().typeVersions().filter(r => r.name === 'task' && r.source === 'file')).toHaveLength(1)
  })

  it('a changed part needs a number above every stored one; a removed one is refused', () => {
    push(file(TASK_VERSION + 1, { fields: MEMO }))
    records().keepCoreType(newerCore(TASK_VERSION + 3), TS)
    const more = { fields: `${MEMO}  x_more: { label: もう一つ, kind: text, source: server }\n` }
    push(file(TASK_VERSION + 2, more))
    expect(problems()).toEqual([{ kind: 'type_version', detail: expect.stringContaining(`${TASK_VERSION + 3} より大きく`) }])
    push(file(TASK_VERSION + 4, more))
    // The copy lacks what the newer core has: said, and used all the same.
    expect(problems().map(p => p.kind)).toEqual(['core_part_ignored'])
    expect(inForce().definition.fields.x_more).toBeDefined()
    push(file(TASK_VERSION + 5))
    expect(problems()[0]).toMatchObject({ kind: 'breaking_type_change', detail: expect.stringContaining('x_memo') })
    expect(inForce().definition.fields.x_memo).toBeDefined()
  })

  it('a name an earlier build’s core update pushed out is not retired: the company edits its file under the same name', () => {
    storedFile(parsed('task', file(TASK_VERSION + 1, { fields: MEMO })))
    records().keepCoreType(newerCore(TASK_VERSION + 2), TS)
    push(file(TASK_VERSION + 3, { fields: `${MEMO}  x_more: { label: もう一つ, kind: text, source: server }\n` }))
    expect(problems().filter(p => p.kind !== 'core_part_ignored')).toEqual([])
    expect(Object.keys(inForce().definition.fields)).toEqual(expect.arrayContaining(['x_memo', 'x_more', 'core_new']))
  })

  it('a name the company itself took away does not come back', () => {
    storedFile(parsed('task', file(TASK_VERSION + 1, { fields: MEMO })))
    storedFile(parsed('task', file(TASK_VERSION + 2, { fields: '  x_more: { label: もう一つ, kind: text, source: server }\n' })))
    push(file(TASK_VERSION + 3, { fields: `${MEMO}  x_more: { label: もう一つ, kind: text, source: server }\n` }))
    expect(problems()).toEqual([{ kind: 'retired_name_reused', detail: expect.stringContaining('x_memo') }])
  })
})

describe('an action the company added', () => {
  it('run by the assignee of a task they have not accepted: the state, the turn and the acceptance stay', async () => {
    push(file(TASK_VERSION + 1, { fields: `${MEMO}  x_count: { label: 数, kind: number, source: server }\n`, actions: '  x_set_count: { label: 数を書く, who: [anyone], args: { x_count: number } }\n' }))
    const t = ok(engine.create(m('u-alice'), { kind: 'human' }, { type: 'task', title: '見本', fields: { assignee: 'u-bob' } })).record
    expect(t.state).toBe('awaiting_acceptance')
    const before = JSON.parse(records().states([t.id])[0].fields) as Record<string, unknown>
    told = []
    // Someone else's press tells the person whose turn it is nothing either.
    ok(await engine.act(m('u-owner'), { kind: 'human' }, t.id, 'x_set_count', { expectedVersion: 1, args: { x_count: 2 } }))
    expect(told).toEqual([])
    const r = ok(await engine.act(m('u-bob'), { kind: 'human' }, t.id, 'x_set_count', { expectedVersion: 2, args: { x_count: 3 } }))
    expect(r.record.state).toBe('awaiting_acceptance')
    expect(JSON.parse(records().states([t.id])[0].fields)).toEqual({ ...before, x_count: 3 })
    // The core's own action by the same person does accept.
    expect(ok(await engine.act(m('u-bob'), { kind: 'human' }, t.id, 'accept', { expectedVersion: 3 })).record.state).toBe('todo')
  })
})

describe('what an earlier build let in', () => {
  const LEGACY = file(TASK_VERSION + 1, {
    fields: '  memo: { label: 前からの欄, kind: text, source: server }\n', states: 'on_hold',
    actions: '  hold: { label: 止める, from: [todo], to: on_hold, who: [anyone] }\n  set_memo: { label: メモを書く, who: [anyone], args: { memo: text } }\n',
  })

  it('a field without the prefix stays in force; a state and the action into it do not, and the admins see why', () => {
    storedFile(parsed('task', LEGACY))
    const now = inForce().definition
    expect(now.fields.memo).toBeDefined()
    expect(now.actions.set_memo).toBeDefined()
    expect(now.actions.hold).toBeUndefined()
    expect(now.states).toEqual(core.states)
    const seen = ok(service.problems(m('u-owner'))).problems
    expect(seen.map(p => [p.path, p.kind])).toEqual([[FILE, 'type_part_unused'], [FILE, 'type_part_unused']])
    expect(seen.map(p => p.detail).join()).toMatch(/on_hold.*hold/)
    expect(service.problems(m('u-alice')).ok).toBe(false)
  })

  it('they are listed until the company’s file no longer says them', () => {
    storedFile(parsed('task', LEGACY))
    push(file(TASK_VERSION + 2, { fields: '  memo: { label: 前からの欄, kind: text, source: server }\n', actions: '  set_memo: { label: メモを書く, who: [anyone], args: { memo: text } }\n' }))
    expect(ok(service.problems(m('u-owner'))).problems).toEqual([])
    expect(inForce().definition.actions.set_memo).toBeDefined()
  })

  it('an option added to a core field, and a name the core took since, are listed too', () => {
    storedFile({ ...core, version: TASK_VERSION + 1, fields: { ...core.fields, task_kind: { ...core.fields.task_kind, options: [...core.fields.task_kind.options!, 'visit'] }, core_new: { label: '会社の欄', kind: 'text', source: 'server' } } })
    records().keepCoreType(newerCore(TASK_VERSION + 2), '2026-12-21T00:00:00.000Z')
    expect(inForce().definition.fields.core_new.kind).toBe('long_text')
    expect(ok(service.problems(m('u-owner'))).problems.map(p => p.detail)).toEqual([expect.stringMatching(/task_kind.*visit/), expect.stringContaining('core_new')])
  })

  it('an undo does not put a record back into a state that is no longer used', async () => {
    const t = ok(engine.create(m('u-alice'), { kind: 'human' }, { type: 'task', title: '見本', fields: { assignee: 'u-alice' } })).record
    records().writeState({ recordId: t.id, state: 'todo', fields: records().states([t.id])[0].fields, version: 2, updatedAt: TS }, 1)
    records().appendLedger({ ...records().ledger(t.id)[0], version: 2, action: 'resume', fromState: 'on_hold', toState: 'todo', changes: [{ field: 'state', before: 'on_hold', after: 'todo' }] })
    expect(engine.undo(m('u-alice'), { kind: 'human' }, t.id, { version: 2, expectedVersion: 2 })).toMatchObject({ ok: false, body: { code: 'NOT_UNDOABLE' } })
    expect(records().states([t.id])[0].state).toBe('todo')
  })

  it('the operator’s command leaves the records of a newer core’s state alone on a server put back', () => {
    const path = join(makeTempDir('acb-type-ext-'), 'app.sqlite')
    database(path)
    records().keepCoreType({ ...core, version: TASK_VERSION + 1, states: [...core.states, 'newer_state'] }, TS)
    conn.close()
    const out: string[] = []
    expect(runTypeExtensionsCommand(['--move', 'a', 'task', 'newer_state', 'todo'], { dbPath: path, out: l => out.push(l) })).toBe(1)
  })

  it('the operator’s command: counts without writing, then moves the stuck records so their own actions work again', async () => {
    const path = join(makeTempDir('acb-type-ext-'), 'app.sqlite')
    database(path)
    storedFile(parsed('task', LEGACY))
    const t = ok(engine.create(m('u-alice'), { kind: 'human' }, { type: 'task', title: '極秘の件名', fields: { assignee: 'u-alice', memo: '値' } })).record
    conn.prepare("UPDATE record_state SET state = 'on_hold' WHERE record_id = ?").run(t.id)
    expect((await engine.act(m('u-alice'), { kind: 'human' }, t.id, 'complete', { expectedVersion: 1 })).ok).toBe(false)
    conn.pragma('journal_mode = DELETE')
    conn.close()
    const run = (...argv: string[]) => {
      const out: string[] = []
      return { code: runTypeExtensionsCommand(argv, { dbPath: path, out: l => out.push(l), now: () => TS }), out }
    }
    const digest = () => createHash('sha256').update(readFileSync(path)).digest('hex')
    const before = digest()
    const report = run()
    expect(report.out).toEqual(expect.arrayContaining(['  task adds field memo records 1', '  task adds action set_memo', '  task unused state on_hold records 1', '  task unused action hold']))
    expect(report.out.join('\n')).toMatch(/--move a task on_hold <todo\|/)
    expect(report.out.join('\n')).not.toMatch(/[ぁ-んァ-ヶ一-龠]/)
    for (const argv of [['--move', 'a', 'task', 'todo', 'in_progress'], ['--move', 'a', 'task', 'on_hold', 'done'], ['--move', 'a', 'approval', 'on_hold', 'approved'], ['--move', 'a', 'memo', 'on_hold', 'todo'], ['--move', 'nobody', 'task', 'on_hold', 'todo']]) {
      expect(run(...argv).code, argv.join(' ')).toBe(1)
    }
    expect(run('--move', 'a').code).toBe(2)
    expect(digest()).toBe(before)
    expect(run('--move', 'a', 'task', 'on_hold', 'todo').out).toEqual(['company a: 1 task records on_hold → todo'])
    expect(run('--move', 'a', 'task', 'on_hold', 'todo').out).toEqual(['company a: 0 task records on_hold → todo'])

    conn = new Database(path)
    source = sqliteCompanyData(conn)
    const last = records().ledger(t.id).at(-1)!
    expect(last).toMatchObject({ fromState: 'on_hold', toState: 'todo', version: 2, actorId: MIGRATION_ACTOR.id, changes: [{ field: 'state', before: 'on_hold', after: 'todo' }] })
    expect(JSON.parse(records().states([t.id])[0].fields)).toMatchObject({ memo: '値', assignee: 'u-alice' })
    const now = createRecordEngine({
      companyData: source, transactions: sqliteTransactions(conn), clock: { now: () => TS, nowMs: () => 0 }, ids: { newId: () => 'x', newToken: () => 'y'.repeat(16) },
      isMember: () => true, roleOf: () => 'member', notify: () => {}, concerned: concernedOver(source), files: { appendHistoryLine: async () => true, fileAtCommit: async () => true }, managedFolders: () => [],
    })
    expect(ok(await now.act(m('u-alice'), { kind: 'human' }, t.id, 'complete', { expectedVersion: 2 })).record.state).toBe('done')
    conn.close()
  })
})
