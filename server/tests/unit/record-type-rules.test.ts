/**
 * A type's `rules` in the record engine: whoever writes and by whichever way (made, acted on, several at once, undone),
 * a write that breaks one changes nothing and is told everything missing at once, by name, with what can be given in
 * the same call (the gate `server/src/services/record-engine/type-rules.ts`). Copies of the outside pass (the outside already holds them). A company's file cannot take the rules
 * away. Which places write at all: record-write-doors.test.ts.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { applyRecordChanges, currentTypes, ensureCoreTypes } from '../../src/services/record-index'
import { createExternalRecordWriter, createRecordEngine, type RecordEngine } from '../../src/services/record-engine'
import { writerOk } from '../../src/services/record-engine/type-rules'
import type { Member } from '../../src/services/access'
import { storeBusinessTypes, businessTypePlan } from '../../src/services/plugins/plugin-service-common'
import { parseTypeFile, type TypeDefinition } from '../../../shared/core/record-types'

const TS = '2026-12-22T00:00:00.000Z'
const CO = 'a'
const TYPE = (version: number, rules: string) => `---
label: 案件
version: ${version}
storage: server
fields:
  probability:  { label: 確度, kind: choice, options: [p30, p70, p80], source: server }
  budget_known: { label: 予算を聞いた, kind: boolean, source: server }
  next_step:    { label: 次の一歩, kind: text, source: server }
  memo:         { label: メモ, kind: text, source: server }
states: [open]
initial: open
actions:
  move:  { label: 確度を変える, who: [anyone, ai], via: [screen, plugin], args: { probability: choice, next_step: text }, optional: [probability, next_step] }
  ask:   { label: 予算を聞いた, who: [anyone], args: { budget_known: boolean } }
  write: { label: メモを書く, who: [anyone], args: { memo: text } }
${rules}
---
`
const RULES = `rules:
  high_first:
    when: { probability: { in: [p70, p80] } }
    need: { budget_known: true, next_step: { filled: true } }
    say: 70%以上にするには、予算と次の一歩を確かめてください`
const typeOf = (version: number, rules = RULES): TypeDefinition => {
  const r = parseTypeFile('deal', TYPE(version, rules), { rules: true })
  if (!r.ok) throw new Error(r.errors.join('\n'))
  return r.definition
}

let conn: Database.Database
let source: CompanyDataSource
let engine: RecordEngine
let deps: Parameters<typeof createRecordEngine>[0]
const alice: Member = { companyId: CO, userId: 'u-alice', role: 'member' }
const PERSON = { kind: 'human' as const }
const AI = { kind: 'ai' as const, source: 'claude' }
const records = () => source.forCompany(CO).records
const store = (def: TypeDefinition) => storeBusinessTypes(source, CO, 'plugin-test', { deal: def }, TS)
const now = (id: string) => { const s = records().states([id])[0]; return { version: s.version, fields: JSON.parse(s.fields) as Record<string, unknown> } }
const entries = (id: string) => records().ledger(id).length
const make = (fields: Record<string, unknown>) => engine.create(alice, PERSON, { type: 'deal', title: '見本の案件', fields })
const made = (fields: Record<string, unknown> = {}): string => {
  const r = make(fields)
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value.record.id
}
const act = (id: string, action: string, args: Record<string, unknown>, by: typeof PERSON | typeof AI = PERSON) =>
  engine.act(alice, by, id, action, { expectedVersion: now(id).version, args })
const file = (text: string) => sqliteTransactions(conn).run(() => applyRecordChanges(records(), {
  repoKey: 'company', scopeId: null, prefix: '', full: false, tip: 'a'.repeat(40), at: TS,
  scopes: source.forCompany(CO).scopes.listWithRules(), changes: [{ path: '.acb/types/deal.md', text }],
}))

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('root', ?, '', 'company', ?)").run(CO, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('root-r', 'root', 'everyone', NULL, 1, 1, ?)").run(TS)
  let n = 0
  deps = {
    companyData: source, transactions: sqliteTransactions(conn), clock: { now: () => TS, nowMs: () => 0 },
    ids: { newId: () => 'x', newToken: () => String(++n).padStart(16, '0') },
    files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
    managedFolders: () => [], isMember: () => true, roleOf: () => 'member', notify: () => {}, timeZoneOf: () => 'Asia/Tokyo',
  }
  engine = createRecordEngine(deps)
  records().setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records(), TS)
  expect(store(typeOf(1))).toEqual([])
})

const MISSING = [
  { field: 'budget_known', label: '予算を聞いた', kind: 'boolean', here: false, actions: ['ask'] },
  { field: 'next_step', label: '次の一歩', kind: 'text', here: true, actions: ['move'] },
]

describe('a write that breaks a rule of its type', () => {
  it('an action: nothing changes, and everything missing is said at once, by name, with what this call can carry', async () => {
    const id = made()
    const r = await act(id, 'move', { probability: 'p70' })
    expect(r).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'RULE_NOT_MET', unmet: [{ rule: 'high_first', missing: MISSING }] } })
    expect((r as { body: { error: string } }).body.error).toBe('70%以上にするには、予算と次の一歩を確かめてください（足りない欄: 予算を聞いた・次の一歩）')
    expect([now(id), entries(id)]).toEqual([{ version: 1, fields: {} }, 1])
    // Given what the answer named, the same call goes through.
    expect((await act(id, 'ask', { budget_known: true })).ok).toBe(true)
    expect((await act(id, 'move', { probability: 'p70', next_step: '見積もり' })).ok).toBe(true)
  })

  it('an AI is held the same, and told to ask rather than guess', async () => {
    const id = made()
    const r = await act(id, 'move', { probability: 'p70' }, AI)
    expect(r).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
    expect((r as { body: { error: string } }).body.error).toContain('推測で入れず、本人に確かめて')
    expect(now(id).version).toBe(1)
  })

  it('making a record: none is made, and every missing field can be given there', () => {
    expect(make({ probability: 'p80' })).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'RULE_NOT_MET', unmet: [{ missing: MISSING.map(m => ({ ...m, here: true })) }] } })
    expect(conn.prepare("SELECT COUNT(*) AS n FROM records WHERE type = 'deal'").get()).toEqual({ n: 0 })
    expect(make({ probability: 'p80', budget_known: true, next_step: '見積もり' }).ok).toBe(true)
  })

  it('several at once: one that breaks a rule stops all of them', async () => {
    const [a, b] = [made(), made()]
    const step = (recordId: string, action: string, args: Record<string, unknown>) => ({ recordId, action, body: { expectedVersion: 1, args } })
    expect(await engine.actTogether(alice, PERSON, [step(a, 'write', { memo: '見本' }), step(b, 'move', { probability: 'p70' })])).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET', step: 1 } })
    expect([now(a).version, now(b).version]).toEqual([1, 1])
  })

  it('an undo that would leave what the rule asks for missing, alone or with others', async () => {
    const id = made()
    await act(id, 'ask', { budget_known: true })
    expect((await act(id, 'move', { probability: 'p70', next_step: '見積もり' })).ok).toBe(true)
    // The newest entry can go back; the one under it (the budget) cannot while the probability stands on it.
    expect(engine.undo(alice, PERSON, id, { version: 2, expectedVersion: 3 })).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET', unmet: [{ missing: [{ field: 'budget_known', here: false }] }] } })
    expect(engine.undoTogether(alice, PERSON, [{ recordId: id, body: { version: 2, expectedVersion: 3 } }])).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
    expect(now(id).version).toBe(3)
    expect(engine.undo(alice, PERSON, id, { version: 3, expectedVersion: 3 }).ok).toBe(true)
  })

  it('a record already not meeting a rule put in later can still be changed elsewhere', async () => {
    expect(store(typeOf(2, ''))).toEqual([])
    const id = made({ probability: 'p70' })
    store(typeOf(3))
    expect((await act(id, 'write', { memo: '見本' })).ok).toBe(true)
    expect(await act(id, 'move', { probability: 'p80' })).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
  })

  it('what the outside system holds is copied as it is', () => {
    const writer = createExternalRecordWriter(deps)
    const copy = (recordId: string | null, fields: Record<string, string>) => writer.apply(CO, {
      recordId, type: 'deal', folder: null, title: '見本の取引', audience: null, fields, links: {}, action: 'import', source: 'sample', receipt: null,
    } as unknown as Parameters<typeof writer.apply>[1])
    const first = copy(null, { probability: 'p70' })
    expect(first).toMatchObject({ ok: true, changed: true })
    expect(copy((first as { recordId: string }).recordId, { probability: 'p80' })).toMatchObject({ ok: true, changed: true })
  })
})

describe('the rules in force are the plugin\'s', () => {
  it('a company\'s file for the type is not taken over them, and says why', async () => {
    file(TYPE(2, ''))
    expect(currentTypes(records()).get('deal')?.definition).toMatchObject({ version: 1, rules: { high_first: {} } })
    expect(records().problems(10).map(p => p.kind)).toEqual(['type_has_rules'])
    // Nor may a file bring its own.
    file(TYPE(2, RULES))
    expect(currentTypes(records()).get('deal')?.source).toBe('plugin')
    expect(await act(made(), 'move', { probability: 'p70' })).toMatchObject({ ok: false })
  })

  it('a version bringing rules is a conflict where the company already made the type its own', () => {
    expect(store(typeOf(2, ''))).toEqual([])
    file(TYPE(3, '').replace('  memo: ', '  extra:        { label: 会社の欄, kind: text, source: server }\n  memo: '))
    expect(currentTypes(records()).get('deal')?.source).toBe('file')
    expect(businessTypePlan(source, CO, { deal: typeOf(2, '') }).conflicts).toEqual([])
    expect(businessTypePlan(source, CO, { deal: typeOf(2) }).conflicts.join()).toContain('決まり（rules）')
  })
})

describe('a write that needs someone\'s OK (ok_by)', () => {
  const OK = `rules:
  high_needs_ok:
    when: { probability: p80 }
    ok_by: role:sales_manager
    say: 確度80%には、営業の責任者の OK が要ります`
  beforeEach(() => {
    expect(store(typeOf(2, OK))).toEqual([])
    engine.useRoles({ holdsOnRecord: () => false, labelOnType: (_c, type, role) => (type === 'deal' && role === 'sales_manager' ? '営業の責任者' : null) })
  })

  it('an action into `when` is refused naming who must say OK, by every entrance alike; nothing is written', async () => {
    const id = made({ probability: 'p30' })
    const before = now(id)
    for (const by of [PERSON, AI]) {
      expect(await act(id, 'move', { probability: 'p80' }, by)).toMatchObject({ ok: false, body: {
        code: 'RULE_NOT_MET', unmet: [{ rule: 'high_needs_ok', missing: [], ok: { by: 'role:sales_manager', label: '営業の責任者' } }],
        error: expect.stringContaining('営業の責任者の OK が要ります'),
      } })
    }
    expect(now(id)).toEqual(before)
    expect(make({ probability: 'p80' })).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
    const outside = createExternalRecordWriter(deps)
    expect(outside.unmetRules(CO, { type: 'deal', recordId: id, fields: { probability: 'p80' }, by: PERSON, gives: () => true })).toMatchObject({ body: { code: 'RULE_NOT_MET' } })
    // A write sent outside is judged as the engine's: the label of who must say OK, and the writer's own OK, as given.
    expect(outside.unmetRules(CO, { type: 'deal', recordId: id, fields: { probability: 'p80' }, by: PERSON, gives: () => true, roleLabel: () => '営業の責任者' }))
      .toMatchObject({ body: { error: expect.stringContaining('営業の責任者の OK が要ります') } })
    expect(outside.unmetRules(CO, { type: 'deal', recordId: id, fields: { probability: 'p80' }, by: PERSON, gives: () => true, writerOks: by => by === 'role:sales_manager' })).toBeNull()
  })

  it('the one ok_by names makes the change themselves: their own write is their OK, never their AI\'s nor someone else\'s', async () => {
    const id = made({ probability: 'p30' })
    engine.useRoles({ holdsOnRecord: (_c, _t, _r, role, userId) => role === 'sales_manager' && userId === 'u-alice', labelOnType: () => '営業の責任者' })
    expect(await act(id, 'move', { probability: 'p80' }, AI)).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
    // The same person through a business plugin's screen: the screen may write without their press, so it is not their OK.
    const onScreen = { kind: 'human' as const, via: { plugin: 'sample-sales', version: '0.1.0' } }
    expect(await engine.act(alice, onScreen, id, 'move', { expectedVersion: now(id).version, args: { probability: 'p80' } })).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
    expect((await act(id, 'move', { probability: 'p80' })).ok).toBe(true)
    engine.useRoles({ holdsOnRecord: () => false, labelOnType: () => '営業の責任者' })
    expect((await act(id, 'move', { probability: 'p30' })).ok).toBe(true)
    expect(await act(id, 'move', { probability: 'p80' })).toMatchObject({ ok: false, body: { error: expect.stringContaining('いまはこの画面から頼めないので、営業の責任者の人に直してもらってください') } })
    const owner: Member = { companyId: CO, userId: 'u-owner', role: 'owner' }
    expect((await engine.act(owner, PERSON, id, 'move', { expectedVersion: now(id).version, args: { probability: 'p80' } })).ok).toBe(true)
  })

  it('a record already there may have its other fields changed, and leave `when`', async () => {
    const id = made({ probability: 'p30' })
    conn.prepare('UPDATE record_state SET fields = ? WHERE record_id = ?').run(JSON.stringify({ probability: 'p80' }), id)
    expect((await act(id, 'write', { memo: '見本のメモ' })).ok).toBe(true)
    expect((await act(id, 'move', { probability: 'p30' })).ok).toBe(true)
  })
})

describe('who gives their OK by writing it themselves (writerOk)', () => {
  const ctx = (manages: string[], holds: boolean) => ({
    deps: { managedFolders: () => manages } as never,
    roles: () => ({ holdsOnRecord: () => holds, labelOnType: () => null }),
  })
  const bob = { companyId: CO, userId: 'u-bob', role: 'member' }
  const row = { type: 'deal', id: 'deal-0000000000000001', place: '営業部/案件', askers: () => new Set(['u-bob']) }
  it('a manager of the record\'s department for dept_manager, a holder for the role, an owner or admin for any; a person as themselves only', () => {
    expect(writerOk(ctx(['営業部'], false), bob, PERSON, null, row)('dept_manager')).toBe(true)
    expect(writerOk(ctx(['総務部'], false), bob, PERSON, null, row)('dept_manager')).toBe(false)
    expect(writerOk(ctx([], true), bob, PERSON, null, row)('role:sales_manager')).toBe(true)
    expect(writerOk(ctx([], true), bob, PERSON, null, { ...row, id: null })('role:sales_manager')).toBe(false)
    expect(writerOk(ctx([], false), bob, PERSON, null, row)('admin')).toBe(false)
    expect(writerOk(ctx([], false), { ...bob, role: 'admin' }, PERSON, null, row)('role:sales_manager')).toBe(true)
    expect(writerOk(ctx(['営業部'], true), { ...bob, role: 'owner' }, AI, null, row)('dept_manager')).toBe(false)
    expect(writerOk(ctx(['営業部'], true), bob, PERSON, 'u-absent', row)('role:sales_manager')).toBe(false)
    expect(writerOk(ctx(['営業部'], true), { ...bob, role: 'owner' }, { kind: 'human', via: { plugin: 'sample-sales', version: '0.1.0' } }, null, row)('dept_manager')).toBe(false)
  })
})
