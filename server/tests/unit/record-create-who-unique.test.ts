/**
 * A plugin type's `create_who` (who may make one) and `unique` (no two records alike in these fields), held by the
 * server on every way a record is made or changed (shared/core/type-create.ts; the keys:
 * adapters/sqlite/record-unique-keys.ts). The first business: a forecast row per deal and month, made by its manager.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { applyRecordChanges, currentTypes, ensureCoreTypes } from '../../src/services/record-index'
import { createExternalRecordWriter, createRecordEngine, type RecordEngine } from '../../src/services/record-engine'
import type { Member } from '../../src/services/access'
import { businessTypePlan, refusingUniqueOverlap, storeBusinessTypes, TypeUniqueOverlap } from '../../src/services/plugins/plugin-service-common'
import { reportUniqueOverlaps } from '../../src/lib/unique-key-overlaps'
import { parseTypeFile, type TypeDefinition } from '../../../shared/core/record-types'
import { shownUniqueOnly, UNIQUE_NOT_SHOWN } from '../../../shared/core/type-create'

const TS = '2026-12-22T00:00:00.000Z'
const CO = 'a'
const TYPE = (version: number, extra: string) => `---
label: 見込み
version: ${version}
storage: server
fields:
  deal:   { label: 案件, kind: text, source: server }
  month:  { label: 月, kind: text, source: server }
  amount: { label: 金額, kind: number, source: server }
states: [open]
initial: open
actions:
  edit: { label: 直す, who: [anyone, ai], args: { deal: text, month: text, amount: number }, optional: [deal, month, amount] }
${extra}
---
`
const UNIQUE = `unique:
  deal_month: { fields: [deal, month], say: この案件のこの月の行は、もうあります }`
const typeOf = (version: number, extra: string): TypeDefinition => {
  const r = parseTypeFile('forecast', TYPE(version, extra), { rules: true })
  if (!r.ok) throw new Error(r.errors.join('\n'))
  return r.definition
}

let conn: Database.Database
let source: CompanyDataSource
let engine: RecordEngine
let deps: Parameters<typeof createRecordEngine>[0]
let manages: string[]
const alice: Member = { companyId: CO, userId: 'u-alice', role: 'member' }
const admin: Member = { companyId: CO, userId: 'u-admin', role: 'admin' }
const PERSON = { kind: 'human' as const }
const AI = { kind: 'ai' as const, source: 'claude' }
const records = () => source.forCompany(CO).records
const store = (def: TypeDefinition) => storeBusinessTypes(source, CO, 'plugin-test', { forecast: def }, TS)
const make = (fields: Record<string, unknown>, who: Member = alice, by: typeof PERSON | typeof AI = PERSON) =>
  engine.create(who, by, { type: 'forecast', title: '見本の見込み', fields, ...(by.kind === 'ai' ? { folder: '営業部' } : {}) })
const made = (fields: Record<string, unknown>): string => {
  const r = make(fields)
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value.record.id
}
const version = (id: string) => records().states([id])[0].version
const edit = (id: string, args: Record<string, unknown>) => engine.act(alice, PERSON, id, 'edit', { expectedVersion: version(id), args })
const count = () => (conn.prepare("SELECT COUNT(*) AS n FROM records WHERE type = 'forecast' AND removed_at IS NULL").get() as { n: number }).n

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('root', ?, '', 'company', ?)").run(CO, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('root-r', 'root', 'everyone', NULL, 1, 1, ?)").run(TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('sales', ?, '営業部', 'department', ?)").run(CO, TS)
  let n = 0
  manages = []
  deps = {
    companyData: source, transactions: sqliteTransactions(conn), clock: { now: () => TS, nowMs: () => 0 },
    ids: { newId: () => 'x', newToken: () => String(++n).padStart(16, '0') },
    files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
    managedFolders: () => manages, isMember: () => true, roleOf: () => 'member', notify: () => {}, timeZoneOf: () => 'Asia/Tokyo',
  }
  engine = createRecordEngine(deps)
  records().setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records(), TS)
})

describe('create_who: who may make a record of the type', () => {
  it('absent: whoever may make one now, as before', () => {
    expect(store(typeOf(1, ''))).toEqual([])
    expect(make({ deal: 'A' }).ok).toBe(true)
    expect(make({ deal: 'A' }, alice, AI).ok).toBe(true)
  })

  it('a role: only who holds it (on the まとまり, else the company\'s); an admin as `admin` says', () => {
    store(typeOf(1, 'create_who: [role:sales_manager, admin]'))
    expect(make({ deal: 'A' })).toMatchObject({ ok: false, kind: 'forbidden', body: { code: 'CREATE_NOT_ALLOWED' } })
    expect(count()).toBe(0)
    expect(make({ deal: 'A' }, admin).ok).toBe(true)
    engine.useRoles({ holdsOnRecord: (_c, _t, _r, role, userId) => role === 'sales_manager' && userId === 'u-alice', labelOnType: () => null })
    expect(make({ deal: 'B' }).ok).toBe(true)
  })

  it('the AI only when `ai` is listed, and then as the person it works for', () => {
    store(typeOf(1, 'create_who: [anyone]'))
    expect(make({ deal: 'A' }, alice, AI)).toMatchObject({ ok: false, body: { code: 'CREATE_NOT_ALLOWED', error: expect.stringContaining('AI') } })
    store(typeOf(2, 'create_who: [admin, ai]'))
    expect(make({ deal: 'A' }, alice, AI)).toMatchObject({ ok: false, body: { code: 'CREATE_NOT_ALLOWED' } })
    expect(make({ deal: 'A' }, admin, AI).ok).toBe(true)
  })

  it('dept_manager: a manager of the folder it is put in', () => {
    store(typeOf(1, 'create_who: [dept_manager]'))
    const inSales = () => engine.create(alice, PERSON, { type: 'forecast', title: '見本', folder: '営業部', fields: {} })
    expect(inSales()).toMatchObject({ ok: false, body: { code: 'CREATE_NOT_ALLOWED' } })
    manages = ['総務部']
    expect(inSales()).toMatchObject({ ok: false, body: { code: 'CREATE_NOT_ALLOWED' } })
    manages = ['営業部']
    expect(inSales()).toMatchObject({ ok: true })
  })

  it('words that mean nothing before the record exists are refused when the type is read', () => {
    expect(parseTypeFile('forecast', TYPE(1, 'create_who: [assignee]'), { rules: true }).ok).toBe(false)
    expect(parseTypeFile('forecast', TYPE(1, 'create_who: [link:deal]'), { rules: true }).ok).toBe(false)
    // A reader that does not hold them takes no type that has them (a company's own file).
    expect(parseTypeFile('forecast', TYPE(1, 'create_who: [admin]')).ok).toBe(false)
  })
})

describe('unique: one record per deal and month', () => {
  beforeEach(() => { store(typeOf(1, UNIQUE)) })

  it('a second one is not made, and the refusal says the type\'s words, the key and its fields', () => {
    const first = made({ deal: 'A', month: '2027-01', amount: 100 })
    expect(make({ deal: 'A', month: '2027-01', amount: 200 })).toMatchObject({
      ok: false, kind: 'conflict', body: { code: 'DUPLICATE_RECORD', error: 'この案件のこの月の行は、もうあります', key: 'deal_month', fields: ['deal', 'month'], existing: first },
    })
    expect(count()).toBe(1)
    // Another month, or a row with the month still empty, is another thing.
    expect(make({ deal: 'A', month: '2027-02' }).ok).toBe(true)
    expect(make({ deal: 'A' }).ok).toBe(true)
    expect(make({ deal: 'A' }).ok).toBe(true)
    // Spaces around a text, or another Unicode form of it, are the same value.
    expect(make({ deal: ' A ', month: '2027-01' })).toMatchObject({ ok: false, body: { code: 'DUPLICATE_RECORD' } })
  })

  it('a change into another\'s values is refused; a change of other fields, or out of the key, is not', async () => {
    made({ deal: 'A', month: '2027-01' })
    const b = made({ deal: 'A', month: '2027-02' })
    expect(await edit(b, { month: '2027-01' })).toMatchObject({ ok: false, body: { code: 'DUPLICATE_RECORD' } })
    expect((await edit(b, { amount: 5 })).ok).toBe(true)
    expect((await edit(b, { month: '2027-03' })).ok).toBe(true)
    // Its old values are free again.
    expect(make({ deal: 'A', month: '2027-02' }).ok).toBe(true)
  })

  it('a removed record leaves its values free', () => {
    const first = made({ deal: 'A', month: '2027-01' })
    records().markRemoved(first, TS)
    expect(make({ deal: 'A', month: '2027-01' }).ok).toBe(true)
  })

  it('the one already there is named only to who reads it', () => {
    const owners = made({ deal: 'A', month: '2027-01' })
    conn.prepare('UPDATE records SET personal_owner = ? WHERE id = ?').run('u-admin', owners)
    const r = make({ deal: 'A', month: '2027-01' })
    expect(r).toMatchObject({ ok: false, body: { code: 'DUPLICATE_RECORD' } })
    expect((r as { body: Record<string, unknown> }).body).not.toHaveProperty('existing')
  })

  it('what comes from outside: the duplicate is not copied (an import skips that one)', () => {
    made({ deal: 'A', month: '2027-01' })
    const writer = createExternalRecordWriter(deps)
    const copy = (fields: Record<string, string>) => writer.apply(CO, {
      recordId: null, type: 'forecast', folder: null, title: '取り込み', audience: null, fields, links: {}, action: 'import', source: 'sample', receipt: null,
    } as unknown as Parameters<typeof writer.apply>[1])
    expect(copy({ deal: 'A', month: '2027-01' })).toEqual({ ok: false, reason: 'duplicate' })
    expect(copy({ deal: 'A', month: '2027-02' })).toMatchObject({ ok: true })
    expect(count()).toBe(2)
    // Asked before anything is sent outside too.
    expect(writer.unmetRules(CO, { type: 'forecast', recordId: null, fields: { deal: 'A', month: '2027-01' }, by: PERSON, gives: () => true })).toMatchObject({ body: { code: 'DUPLICATE_RECORD' } })
  })

  it('the database holds it even where no door asked: the whole write is undone', () => {
    made({ deal: 'A', month: '2027-01' })
    const id = made({ deal: 'A', month: '2027-02' })
    const at = version(id)
    expect(() => sqliteTransactions(conn).run(() => records().writeState({ recordId: id, state: 'open', fields: JSON.stringify({ deal: 'A', month: '2027-01' }), version: at + 1, updatedAt: TS }, at))).toThrow()
    expect(records().states([id])[0].version).toBe(at)
  })
})

describe('unique is never on a field shown only to who reads where it came from (as a rule is not)', () => {
  it('basis, similar_to and source_key are refused when the type is read', () => {
    for (const [field, kind] of [['basis', 'text'], ['similar_to', 'text'], ['source_key', 'text']]) {
      const text = TYPE(1, `unique:\n  by_source: { fields: [deal, ${field}] }`).replace('  amount:', `  ${field}: { label: 元, kind: ${kind}, source: server }\n  amount:`)
      const r = parseTypeFile('forecast', text, { rules: true })
      expect(r.ok, field).toBe(false)
      expect(r.ok ? [] : r.errors.join('\n'), field).toContain('元の記録を読める人にだけ見せる欄です')
    }
  })
})

describe('a version that adds `unique`', () => {
  it('is not taken while records share the values; nothing of it is stored', () => {
    store(typeOf(1, ''))
    made({ deal: 'A', month: '2027-01' })
    made({ deal: 'A', month: '2027-01' })
    const r = refusingUniqueOverlap(() => sqliteTransactions(conn).run(() => store(typeOf(2, UNIQUE))))
    expect(r).toMatchObject({ ok: false, body: { code: 'TYPE_UNIQUE_OVERLAP', overlaps: [{ type: 'forecast', key: 'deal_month', count: 2 }] } })
    expect(records().typeVersions().filter(t => t.name === 'forecast').map(t => t.version)).toEqual([1])
    expect(() => store(typeOf(2, UNIQUE))).toThrow(TypeUniqueOverlap)
  })

  it('an overlap left on a key it already had (an older server ran) does not stop a version that keeps or rewords it', () => {
    store(typeOf(1, UNIQUE))
    const a = made({ deal: 'A', month: '2027-01' })
    conn.prepare('UPDATE record_state SET fields = ? WHERE record_id = ?').run(JSON.stringify({ deal: 'A', month: '2027-01' }), made({ deal: 'A', month: '2027-02' }))
    void a
    const reworded = UNIQUE.replace('say: この案件のこの月の行は、もうあります', 'say: 同じ月の行があります') + '\n  by_amount: { fields: [amount] }'
    expect(sqliteTransactions(conn).run(() => store(typeOf(2, reworded)))).toEqual([])
  })

  it('is taken when none share them, and holds from then on for the records already there', () => {
    store(typeOf(1, ''))
    made({ deal: 'A', month: '2027-01' })
    expect(sqliteTransactions(conn).run(() => store(typeOf(2, UNIQUE)))).toEqual([])
    expect(make({ deal: 'A', month: '2027-01' })).toMatchObject({ ok: false, body: { code: 'DUPLICATE_RECORD' } })
  })
})

describe('after an older server ran (it keeps no keys)', () => {
  it('the start makes the keys again without stopping: both readable and changeable, no third one, ids and counts said', async () => {
    store(typeOf(1, UNIQUE))
    const older = made({ deal: 'A', month: '2027-01' })
    const newer = made({ deal: 'A', month: '2027-02' })
    // What an older server does: writes the values, never the keys.
    conn.prepare("UPDATE record_state SET fields = ? WHERE record_id = ?").run(JSON.stringify({ deal: 'A', month: '2027-01' }), newer)
    conn.prepare('DELETE FROM record_unique_keys').run()
    const overlaps = sqliteTransactions(conn).run(() => records().rebuildUniqueKeys())
    expect(overlaps).toEqual([{ type: 'forecast', key: 'deal_month', recordIds: [older, newer] }])
    expect(JSON.stringify(overlaps)).not.toContain('2027')
    // Both hold it; both stay readable and changeable (a change that keeps the shared values too).
    expect(records().states([older, newer]).length).toBe(2)
    expect((await edit(newer, { amount: 1 })).ok).toBe(true)
    expect((await edit(older, { amount: 2 })).ok).toBe(true)
    // A third is still refused; once the newer moves away it is free of the key, and cannot come back.
    expect(make({ deal: 'A', month: '2027-01' })).toMatchObject({ ok: false, body: { code: 'DUPLICATE_RECORD', existing: older } })
    // While either still holds the values, no third takes them: the older one moving away or removed leaves the newer.
    expect((await edit(older, { month: '2027-04' })).ok).toBe(true)
    expect(make({ deal: 'A', month: '2027-01' })).toMatchObject({ ok: false, body: { code: 'DUPLICATE_RECORD', existing: newer } })
    records().markRemoved(newer, TS)
    expect(make({ deal: 'A', month: '2027-01' }).ok).toBe(true)
    expect(await edit(older, { month: '2027-01' })).toMatchObject({ ok: false, body: { code: 'DUPLICATE_RECORD' } })
    // Made again with nothing shared: nothing said.
    expect(sqliteTransactions(conn).run(() => records().rebuildUniqueKeys())).toEqual([])
  })

  it('the operator is told the type, the key, the count and the ids, never a value', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    reportUniqueOverlaps(CO, [{ type: 'forecast', key: 'deal_month', recordIds: ['forecast-0001', 'forecast-0002'] }])
    expect(warn.mock.calls.map(c => String(c[0]))).toEqual([expect.stringMatching(/type=forecast.*key=deal_month.*count=2.*records=forecast-0001\+forecast-0002/)])
    warn.mockRestore()
  })
})

describe('a business screen hears a duplicate only of the fields it is handed', () => {
  const body = { error: 'この案件のこの月の行は、もうあります', code: 'DUPLICATE_RECORD', key: 'deal_month', fields: ['deal', 'month'], existing: 'forecast-1' }
  it('all of them handed: the words and the key, never the one already there', () => {
    expect(shownUniqueOnly(body, () => true)).toEqual({ error: body.error, code: body.code, key: body.key, fields: body.fields })
  })
  it('one not handed: one fixed line, nothing of the key', () => {
    expect(shownUniqueOnly(body, f => f === 'deal')).toEqual({ error: UNIQUE_NOT_SHOWN, code: 'DUPLICATE_RECORD' })
  })
  it('a screen handed every field: the words and the key, never the one already there', () => {
    expect(shownUniqueOnly(body, null)).toEqual({ error: body.error, code: body.code, key: body.key, fields: body.fields })
  })
})

describe('a company\'s own file of the type', () => {
  const file = (text: string) => sqliteTransactions(conn).run(() => applyRecordChanges(records(), {
    repoKey: 'company', scopeId: null, prefix: '', full: false, tip: 'a'.repeat(40), at: TS,
    scopes: source.forCompany(CO).scopes.listWithRules(), changes: [{ path: '.acb/types/forecast.md', text }],
  }))
  it('is not taken over who may make one or what is only one, and says why', () => {
    for (const extra of ['create_who: [admin]', UNIQUE]) {
      conn.prepare("DELETE FROM record_types WHERE name = 'forecast'").run()
      conn.prepare('DELETE FROM record_index_problems').run()
      store(typeOf(1, extra))
      file(TYPE(2, ''))
      expect(currentTypes(records()).get('forecast')?.source).toBe('plugin')
      expect(records().problems(10).map(p => p.kind)).toEqual(['type_has_rules'])
    }
  })
  it('a version bringing them is a conflict where the company already made the type its own', () => {
    store(typeOf(1, ''))
    file(TYPE(2, ''))
    expect(currentTypes(records()).get('forecast')?.source).toBe('file')
    expect(businessTypePlan(source, CO, { forecast: typeOf(1, '') }).conflicts).toEqual([])
    expect(businessTypePlan(source, CO, { forecast: typeOf(1, UNIQUE) }).conflicts.join()).toContain('unique')
    expect(businessTypePlan(source, CO, { forecast: typeOf(1, 'create_who: [admin]') }).conflicts.join()).toContain('create_who')
  })
})

describe('a business plugin\'s record is never made in a private folder (owner decision 2026-12-22)', () => {
  const SECRET = '営業部/内緒'
  const bundled = () => {
    const r = parseTypeFile('forecast', TYPE(1, 'implements: [bundle]').replace('states: [open]', 'states: [open, done]\nfinal: [done]').replace('fields:\n', 'fields:\n  owner:  { label: 担当, kind: person, source: server }\n  purpose: { label: 目的, kind: text, source: server }\n'), { rules: true })
    if (!r.ok) throw new Error(r.errors.join('\n'))
    store(r.definition)
  }
  beforeEach(() => {
    conn.prepare("INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES ('p', ?, ?, 'folder', 'a-repo', ?)").run(CO, SECRET, TS)
    conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('p-r', 'p', 'user', 'u-alice', 1, 1, ?)").run(TS)
  })

  it('made there by an admin of the folder (a まとまり in its own private folder): refused, nothing made; an ordinary folder works', () => {
    bundled()
    expect(engine.create(admin, PERSON, { type: 'forecast', title: '見本', folder: SECRET, fields: { deal: 'A' } }))
      .toMatchObject({ ok: false, body: { code: 'PRIVATE_NOT_FOR_TYPE' } })
    expect(count()).toBe(0)
    expect(engine.create(admin, PERSON, { type: 'forecast', title: '見本', folder: '営業部', fields: { deal: 'A' } }).ok).toBe(true)
  })

  it('one already there (made before) stays readable and editable by who reads the folder', async () => {
    bundled()
    const r = engine.create(admin, PERSON, { type: 'forecast', title: '見本', folder: '営業部', fields: { deal: 'A' } })
    if (!r.ok) throw new Error(JSON.stringify(r.body))
    const id = (r.value as { record: { id: string } }).record.id
    conn.prepare('UPDATE records SET folder = ? WHERE id = ?').run(SECRET, id)
    const acted = await engine.act(alice, PERSON, id, 'edit', { expectedVersion: version(id), args: { amount: 5 } })
    expect(acted.ok).toBe(true)
    expect(JSON.parse(records().states([id])[0].fields)).toMatchObject({ amount: 5 })
  })
})
