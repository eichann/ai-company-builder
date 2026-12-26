/**
 * A type's own audience (records.md "Audiences", owner decision 2026-12-23 案B): a plugin type says who reads its
 * records in the "who" vocabulary (shared/core/who-subjects.ts) — `field: sales_rep` (whom the record's field holds now)
 * and `role: legal` (the plugin's role holders now). Fictional people and data only.
 *
 * Guards (each fails without its code):
 * - outside it the record does not exist on any read path — the record, 経緯, list, count, text, 探す, 見られる人, and
 *   who is told (`recordReaders`); the people it names read it;
 * - owners and admins read it however it is declared, but never past 「この人たちだけ」; a department manager only when named;
 * - changing the 担当 moves who reads in the same write, and the change is in 経緯;
 * - a change that takes the writer out asks once (`WOULD_LOSE_SIGHT`), goes through with `loseSight: true`, and an AI
 *   is never let through;
 * - a 決めたこと or a やること made from such a record is refused (it would be read by its own place's readers);
 * - a type follows such a parent only when both are read by the same roles, in the same order, of one plugin: however it
 *   is linked, nobody reads the child who does not read the parent, also after the role's holders change;
 * - the declaration: only person fields of the server, never changed by `anyone`, not dropped or changed later, roles
 *   the plugin declares; a parser that does not know the key (an older server) refuses the type;
 * - the read gate's speed over many records.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase, migrateRecordTypeAudience } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import type { Member } from '../../src/services/access'
import { BY_PLACE, recordReader, recordReaders } from '../../src/services/record-access'
import { createRecordEngine, createServiceRecordWriter, type RecordEngine, type ServiceRecordWriter } from '../../src/services/record-engine'
import { createRecordFind, type RecordFind } from '../../src/services/record-find'
import { currentTypes, ensureCoreTypes } from '../../src/services/record-index'
import { inheritedAudience } from '../../src/services/record-engine/audience'
import { placeWithinOld } from '../../src/services/record-engine/migration-writer'
import { createRecordService, type RecordService } from '../../src/services/records'
import { createViewersService, type ViewersService } from '../../src/services/viewers'
import { storeBusinessTypes } from '../../src/services/plugins/plugin-service-common'
import { compareTypeDefinitions, parseTypeFile, type TypeDefinition } from '../../../shared/core/record-types'
import { validatePluginPackage } from '../../../shared/core/plugin-package'
import { concernedOver } from '../helpers/concerned'
import { readdirSync, readFileSync } from 'fs'
import { join, relative } from 'path'

const TS = '2026-12-23T00:00:00.000Z'
const CO = 'a'
const PLUGIN = 'contracts'
// rep1 is the 担当; rep2 another salesperson; legal holds the plugin's role; mgr manages the department of the folder.
const USERS = ['u-owner', 'u-admin', 'u-rep1', 'u-rep2', 'u-legal', 'u-mgr']
const ROLES: Record<string, string> = { 'u-owner': 'owner', 'u-admin': 'admin' }
const roleOf = (_co: string, u: string) => (USERS.includes(u) ? ROLES[u] ?? 'member' : null)
const m = (userId: string): Member => ({ companyId: CO, userId, role: ROLES[userId] ?? 'member' })
const HUMAN = { kind: 'human' as const }

const TYPE = (version: number, extra = 'audience: [{ field: sales_rep }, { role: legal }]', who = '[sales_rep, role:legal, admin]') => `---
label: 契約書
version: ${version}
storage: server
fields:
  sales_rep: { label: 担当の営業, kind: person, source: server }
  memo: { label: メモ, kind: text, source: server }
states: [open]
initial: open
actions:
  hand_over: { label: 担当を替える, who: ${who}, args: { sales_rep: person } }
${extra}
---
`
const parse = (text: string, rules = true) => parseTypeFile('contract', text, { rules })
const typeOf = (text: string): TypeDefinition => {
  const r = parse(text)
  if (!r.ok) throw new Error(r.errors.join('\n'))
  return r.definition
}

let conn: Database.Database
let source: CompanyDataSource
let engine: RecordEngine
let writer: ServiceRecordWriter
let service: RecordService
let find: RecordFind
let viewers: ViewersService
const run = (sql: string, ...args: unknown[]) => conn.prepare(sql).run(...args)
const records = () => source.forCompany(CO).records
const row = (id: string) => records().byIds([id])[0]
const scopes = () => source.forCompany(CO).scopes.listWithRules()
const version = (id: string) => records().states([id])[0].version
function made(fields: Record<string, unknown> = { sales_rep: 'u-rep1' }, by = 'u-owner', title = 'サンプル商事 基本契約'): string {
  const r = engine.create(m(by), HUMAN, { type: 'contract', title, folder: '営業部', fields })
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value.record.id
}
const readers = (id: string) => recordReaders(CO, row(id), USERS.map(u => ({ userId: u, role: (ROLES[u] ?? 'member') as never })), scopes(), BY_PLACE).sort()

async function seen(who: string, id: string) {
  const me = m(who)
  const hit = (r: { ok: boolean; value?: unknown }, pick: (v: never) => unknown) => (r.ok ? pick(r.value as never) : false)
  return {
    detail: (await service.get(me, id)).ok,
    history: engine.history(me, id).ok,
    list: hit(service.query(me, { type: 'contract' }), (v: { records: Array<{ id: string }> }) => v.records.some(r => r.id === id)),
    count: hit(service.query(me, { type: 'contract', countOnly: true }), (v: { total: number }) => v.total),
    text: hit(service.query(me, { text: 'サンプル商事' }), (v: { records: Array<{ id: string }> }) => v.records.some(r => r.id === id)),
    find: hit(find.find(me, { text: 'サンプル商事', today: '2026-12-23' }), (v: { hits: Array<{ record: { id: string } }> }) => v.hits.some(h => h.record.id === id)),
    label: hit(viewers.labels(me, { records: [id] }), (v: { records: Record<string, unknown> }) => v.records[id] ?? false),
    told: readers(id).includes(who),
  }
}
const NOTHING = { detail: false, history: false, list: false, count: 0, text: false, find: false, label: false, told: false }

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  let n = 0
  const clock = { now: () => TS, nowMs: () => Date.parse(TS) }
  const ids = { newId: () => crypto.randomUUID(), newToken: () => String(++n).padStart(16, '0') }
  const accounts = { byIds: (list: string[]) => new Map(list.map(id => [id, { email: `${id}@example.com`, name: id }])) }
  const concerned = concernedOver(source)
  const base = { companyData: source, transactions: sqliteTransactions(conn), clock, ids, roleOf, isMember: (_c: string, u: string) => USERS.includes(u), notify: () => {} }
  engine = createRecordEngine({ ...base, concerned, files: { appendHistoryLine: async () => true, fileAtCommit: async () => true }, managedFolders: () => [] })
  writer = createServiceRecordWriter(base)
  service = createRecordService({ companyData: source, concerned, clock, indexer: { schedule: async () => {} } })
  find = createRecordFind({ companyData: source, concerned })
  viewers = createViewersService({ companyData: source, concerned, memberships: sqliteMembershipRepository(conn), accounts: accounts as never, roleLabel: (_c, _t, r) => (r === 'legal' ? '法務' : null) })

  run('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', CO, CO, CO, 'u-owner', TS, TS)
  for (const u of USERS) run('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', `m-${u}`, u, CO, ROLES[u] ?? 'member', TS, TS)
  run('INSERT INTO departments (id, company_id, name, folder, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)', 'd-sales', CO, '営業部', '営業部', TS, TS)
  run('INSERT INTO department_managers (department_id, user_id, company_id, created_at) VALUES (?, ?, ?, ?)', 'd-sales', 'u-mgr', CO, TS)
  run("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('root', ?, '', 'company', ?)", CO, TS)
  run("INSERT INTO scope_rules (id, scope_id, company_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('root-r', 'root', ?, 'everyone', NULL, 1, 1, ?)", CO, TS)
  run('INSERT INTO plugin_role_assignments (company_id, plugin_id, role, user_ids, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)', CO, PLUGIN, 'legal', '["u-legal"]', TS, 'u-owner')
  records().setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records(), TS)
  expect(storeBusinessTypes(source, CO, PLUGIN, { contract: typeOf(TYPE(1)) }, TS)).toEqual([])
})

describe('who reads a record of a type with its own audience', () => {
  it('the 担当 and the role holders read it; another salesperson and a department manager see nothing on any path', async () => {
    const id = made()
    for (const who of ['u-rep1', 'u-legal']) expect(await seen(who, id)).toMatchObject({ detail: true, history: true, list: true, count: 1, text: true, find: true, told: true })
    for (const who of ['u-rep2', 'u-mgr']) expect(await seen(who, id)).toEqual(NOTHING)
    expect(readers(id)).toEqual(['u-admin', 'u-legal', 'u-owner', 'u-rep1'])
  })

  it('見られる人 says who in the type\'s words, each record its own people (never a neighbour\'s by its folder)', async () => {
    const a = made()
    const b = made({ sales_rep: 'u-rep2' }, 'u-owner', 'サンプル工業 基本契約')
    const labels = (await viewers.labels(m('u-legal'), { records: [a, b] }))
    expect(labels).toMatchObject({ ok: true, value: { records: {
      [a]: { kind: 'named', text: '担当の営業・法務が見られます', count: 4, people: expect.arrayContaining(['u-rep1', 'u-legal']) },
      [b]: { kind: 'named', count: 4, people: expect.arrayContaining(['u-rep2']) },
    } } })
    const people = (id: string) => (labels as { value: { records: Record<string, { people: string[] }> } }).value.records[id].people
    expect([people(a).includes('u-rep2'), people(b).includes('u-rep1')]).toEqual([false, false])
  })

  it('owners and admins read it, but never past 「この人たちだけ」', async () => {
    const id = made()
    for (const who of ['u-owner', 'u-admin']) expect((await seen(who, id)).detail).toBe(true)
    run("UPDATE records SET personal_owner = '@members' WHERE company_id = ? AND id = ?", CO, id)
    run('INSERT INTO record_viewers (company_id, record_id, user_id, added_at, added_by) VALUES (?, ?, ?, ?, ?)', CO, id, 'u-rep1', TS, 'u-rep1')
    expect(readers(id)).toEqual(['u-rep1'])
  })

  it('a role that nobody holds, or of a type no plugin stored, names nobody', () => {
    run('DELETE FROM plugin_role_assignments')
    const id = made()
    expect(readers(id)).toEqual(['u-admin', 'u-owner', 'u-rep1'])
    run('UPDATE record_types SET plugin_id = NULL')
    run('INSERT INTO plugin_role_assignments (company_id, plugin_id, role, user_ids, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)', CO, PLUGIN, 'legal', '["u-legal"]', TS, 'u-owner')
    expect(readers(id)).not.toContain('u-legal')
  })

  it('changing the 担当 moves who reads in the same write, kept in 経緯', async () => {
    const id = made()
    const r = await engine.act(m('u-admin'), HUMAN, id, 'hand_over', { expectedVersion: version(id), args: { sales_rep: 'u-rep2' } })
    expect(r.ok).toBe(true)
    expect(readers(id)).toEqual(['u-admin', 'u-legal', 'u-owner', 'u-rep2'])
    expect((await seen('u-rep1', id)).detail).toBe(false)
    expect(records().ledger(id).at(-1)?.changes).toEqual([{ field: 'sales_rep', before: 'u-rep1', after: 'u-rep2' }])
  })
})

describe('taking oneself out', () => {
  it('asks once; goes through when confirmed; an AI is never let through', async () => {
    const id = made()
    const hand = (body: Record<string, unknown>, actor: Parameters<RecordEngine['act']>[1] = HUMAN) =>
      engine.act(m('u-rep1'), actor, id, 'hand_over', { expectedVersion: version(id), args: { sales_rep: 'u-rep2' }, ...body })
    const asked = await hand({})
    expect(asked).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'WOULD_LOSE_SIGHT', error: '「担当の営業」を変えると、あなたはこの記録を見られなくなります。' } })
    expect(row(id) && readers(id)).toContain('u-rep1')
    expect((await hand({ loseSight: true }, { kind: 'ai', source: 'claude' } as never))).toMatchObject({ ok: false })
    expect(readers(id)).toContain('u-rep1')
    await hand({ loseSight: true })
    expect(readers(id)).not.toContain('u-rep1')
  })

  it('someone who stays anyway (an owner or admin) is not asked', async () => {
    const id = made({ sales_rep: 'u-admin' })
    const r = await engine.act(m('u-admin'), HUMAN, id, 'hand_over', { expectedVersion: version(id), args: { sales_rep: 'u-rep2' } })
    expect(r.ok).toBe(true)
  })
})

describe('what is made from such a record', () => {
  it('a 決めたこと or a やること made from it is refused (its readers would be its own place\'s); an approval is not', () => {
    const id = made()
    const types = currentTypes(records())
    const place = { folder: '営業部', personalOwner: null, members: null, audience: null }
    for (const [type, link] of [['decision', 'bundle'], ['task', 'bundle']] as const) {
      expect(inheritedAudience(records(), types.get(type)!.definition, [{ name: link, targetId: id }], place)).toBe('refused')
    }
    expect(inheritedAudience(records(), types.get('approval')!.definition, [{ name: 'target', targetId: id }], place)).not.toBe('refused')
  })
})

describe('linking an existing record to such a record later', () => {
  // A まとまり of the plugin read only by its 担当 (`owner`): what follows it later must not be read by its folder's readers.
  const DEAL = `---
label: 案件
version: 1
storage: server
implements: [bundle]
fields:
  owner: { label: 担当, kind: person, source: server }
  purpose: { label: 目的, kind: text, source: server }
states: [open, done]
initial: open
final: [done]
actions:
  finish: { label: 終える, to: done, who: [owner, admin] }
audience: [{ field: owner }]
---
`
  function deal(): string {
    const def = parseTypeFile('deal', DEAL, { rules: true })
    if (!def.ok) throw new Error(def.errors.join('\n'))
    expect(storeBusinessTypes(source, CO, PLUGIN, { contract: typeOf(TYPE(1)), deal: def.definition }, TS)).toEqual([])
    const r = engine.create(m('u-rep1'), HUMAN, { type: 'deal', title: 'サンプル商事 案件', folder: '営業部', fields: { owner: 'u-rep1', purpose: '更新' } })
    if (!r.ok) throw new Error(JSON.stringify(r.body))
    return r.value.record.id
  }
  const link = (id: string, target: string, narrow?: true) =>
    engine.recordLink(m('u-rep1'), HUMAN, id, 'link', { link: 'bundle', target, expectedVersion: version(id), ...(narrow ? { narrow } : {}) })

  it('a やること is refused, narrowed or not (narrowing gives it the folder, not the 担当)', () => {
    const d = deal()
    const t = engine.create(m('u-rep1'), HUMAN, { type: 'task', title: '見積もりを出す', folder: '営業部' })
    if (!t.ok) throw new Error(JSON.stringify(t.body))
    for (const narrow of [undefined, true] as const) expect(link(t.value.record.id, d, narrow)).toMatchObject({ ok: false })
    expect(records().linksFrom([t.value.record.id])).toEqual([])
    expect(readers(t.value.record.id)).toContain('u-rep2')
  })

  it('a 決めたこと is refused', () => {
    const d = deal()
    const r = writer.create(CO, { type: 'decision', title: '窓口を1つにする', folder: '営業部', actor: { id: 'u-rep1', kind: 'human', source: null } })
    if (!r.ok) throw new Error(r.reason)
    expect(link(r.record.id, d)).toMatchObject({ ok: false })
    expect(records().linksFrom([r.record.id])).toEqual([])
  })

  it('an owner-only やること of the 担当 may follow it (one reader, who reads the 案件)', () => {
    const d = deal()
    const t = engine.create(m('u-rep1'), HUMAN, { type: 'task', title: '自分のメモ', personal: true })
    if (!t.ok) throw new Error(JSON.stringify(t.body))
    expect(link(t.value.record.id, d)).toMatchObject({ ok: true })
  })
})

describe('a type that follows a parent whose type names its readers', () => {
  const PARENT = (audience: string) => `---
label: 注文
version: 1
storage: server
fields:
  keeper: { label: 担当, kind: person, source: server }
states: [open]
initial: open
actions:
  note: { label: 直す, who: [admin], args: { keeper: person } }
${audience}
---
`
  const CHILD = (audience: string) => `---
label: 確かめ
version: 1
storage: server
place_follows: of_order
fields:
  keeper: { label: 担当, kind: person, source: server }
links:
  of_order: { label: もとの注文, target: shop_order, cardinality: one }
states: [open]
initial: open
actions:
  note: { label: 直す, who: [admin], args: { keeper: person } }
  connect: { label: つなぐ, who: [anyone], links: [of_order] }
${audience}
---
`
  const def = (name: string, text: string) => {
    const r = parseTypeFile(name, text, { rules: true })
    if (!r.ok) throw new Error(r.errors.join('\n'))
    return r.definition
  }
  const holders = (plugin: string, role: string, ...users: string[]) =>
    run('INSERT OR REPLACE INTO plugin_role_assignments (company_id, plugin_id, role, user_ids, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)', CO, plugin, role, JSON.stringify(users), TS, 'u-owner')
  /** Both types stored, and an order of `u-legal` in 営業部, whose every member reads the folder. */
  function order(parent: string, child: string, childPlugin = PLUGIN, folder = '営業部'): string {
    const p = def('shop_order', PARENT(parent)); const c = def('order_check', CHILD(child))
    if (childPlugin === PLUGIN) expect(storeBusinessTypes(source, CO, PLUGIN, { contract: typeOf(TYPE(1)), shop_order: p, order_check: c }, TS)).toEqual([])
    else {
      expect(storeBusinessTypes(source, CO, PLUGIN, { contract: typeOf(TYPE(1)), shop_order: p }, TS)).toEqual([])
      expect(storeBusinessTypes(source, CO, childPlugin, { order_check: c }, TS)).toEqual([])
    }
    const r = engine.create(m('u-owner'), HUMAN, { type: 'shop_order', title: '見本', folder, fields: { keeper: 'u-rep1' } })
    if (!r.ok) throw new Error(JSON.stringify(r.body))
    return r.value.record.id
  }
  const alone = () => {
    const r = engine.create(m('u-owner'), HUMAN, { type: 'order_check', title: '見本の確かめ', folder: '営業部', fields: { keeper: 'u-rep1' } })
    if (!r.ok) throw new Error(JSON.stringify(r.body))
    return r.value.record.id
  }
  /** Every way a member links a child to it: the id linked, or null when refused (then nothing is linked). */
  async function everyWay(parent: string): Promise<Record<string, string | null>> {
    const made = (given: Record<string, unknown>) => {
      const r = engine.create(m('u-owner'), HUMAN, { type: 'order_check', title: '見本の確かめ', fields: { keeper: 'u-rep1' }, links: { of_order: parent }, ...given })
      return r.ok ? r.value.record.id : null
    }
    const later = async (how: (id: string) => Promise<{ ok: boolean }> | { ok: boolean }) => {
      const id = alone()
      const linked = (await how(id)).ok
      expect(records().linksFrom([id]).length > 0).toBe(linked)
      return linked ? id : null
    }
    return {
      'made, place left out': made({}),
      'made, place given': made({ folder: '営業部' }),
      'linked later': await later(id => engine.recordLink(m('u-owner'), HUMAN, id, 'link', { link: 'of_order', target: parent, expectedVersion: version(id) })),
      'linked later, narrowed': await later(id => engine.recordLink(m('u-owner'), HUMAN, id, 'link', { link: 'of_order', target: parent, expectedVersion: version(id), narrow: true })),
      'linked by an action': await later(id => engine.act(m('u-owner'), HUMAN, id, 'connect', { expectedVersion: version(id), links: { of_order: parent } })),
    }
  }
  const refused = async (parent: string) => expect(Object.entries(await everyWay(parent)).filter(([, id]) => id !== null)).toEqual([])
  beforeEach(() => holders(PLUGIN, 'checker', 'u-rep1'))

  it('the same roles: linked every way, the readers of both the same — also after the holders change', async () => {
    const both = 'audience: [{ role: legal }, { role: checker }]'
    const parent = order(both, both)
    const ways = await everyWay(parent)
    expect(Object.entries(ways).filter(([, id]) => id === null)).toEqual([])
    const children = Object.values(ways) as string[]
    for (const c of children) expect(readers(c)).toEqual(['u-admin', 'u-legal', 'u-owner', 'u-rep1'])
    expect(readers(parent)).toEqual(['u-admin', 'u-legal', 'u-owner', 'u-rep1'])
    holders(PLUGIN, 'legal', 'u-mgr')
    holders(PLUGIN, 'checker')
    for (const id of [parent, ...children]) expect(readers(id)).toEqual(['u-admin', 'u-mgr', 'u-owner'])
  })

  it.each([['a holder who reads both places', ['u-legal']], ['no holder', []]] as const)('the same roles, with %s: the child\'s place must be within the parent\'s too', async (_name, now) => {
    // 法務部 is read by two people; 営業部, where the child is, by everyone.
    run("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('s-legal', ?, '法務部', 'folder', ?)", CO, TS)
    for (const [id, type, subject, can] of [['l0', 'everyone', null, 0], ['l1', 'user', 'u-legal', 1], ['l2', 'user', 'u-rep1', 1]]) {
      run("INSERT INTO scope_rules (id, scope_id, company_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 's-legal', ?, ?, ?, ?, ?, ?)", id, CO, type, subject, can, can, TS)
    }
    holders(PLUGIN, 'legal', ...now)
    const both = 'audience: [{ role: legal }]'
    const parent = order(both, both, PLUGIN, '法務部')
    const ways = await everyWay(parent)
    expect(ways).toMatchObject({ 'made, place given': null, 'linked later': null, 'linked by an action': null })
    // The two ways that put the child in the parent's own place link it there (narrowing: when its 担当 still reads it).
    expect(ways['made, place left out']).not.toBeNull()
    const linked = Object.values(ways).filter((id): id is string => id !== null)
    expect(linked.map(id => row(id).folder)).toEqual(linked.map(() => '法務部'))
    holders(PLUGIN, 'legal', 'u-rep1', 'u-rep2')
    for (const id of [parent, ...linked]) expect(readers(id)).toEqual(['u-admin', 'u-owner', 'u-rep1'])
  })

  it('a person field in either, even of the same name and holding the same person now: refused', async () => {
    const both = 'audience: [{ role: legal }, { field: keeper }]'
    await refused(order(both, both))
  })

  it('the same roles in another order: refused, also when the same people hold them now', async () => {
    holders(PLUGIN, 'checker', 'u-legal')
    const both = 'audience: [{ role: legal }, { role: checker }]'
    await refused(order(both, 'audience: [{ role: checker }, { role: legal }]'))
  })

  it('fewer roles than the parent: refused (the rule is the same list, said the same)', async () => {
    await refused(order('audience: [{ role: legal }, { role: checker }]', 'audience: [{ role: legal }]'))
  })

  it.each(['audience: [{ role: checker }]', 'audience: [{ role: legal }, { role: checker }]', ''])('a parent of one role, a child of 「%s」: refused', async (child) => {
    holders(PLUGIN, 'checker', 'u-legal')
    await refused(order('audience: [{ role: legal }]', child))
  })

  it('a role of the same name in another plugin: refused, also when the same person holds both now', async () => {
    const both = 'audience: [{ role: legal }]'
    holders('other-shop', 'legal', 'u-legal')
    await refused(order(both, both, 'other-shop'))
  })
})

describe('moving to another type (type migration)', () => {
  it('a record read only by the type\'s people is never judged as fitting a place its folder reads', () => {
    const id = made()
    const old = row(id)
    const deps = { companyData: source, roleOf }
    expect(placeWithinOld(deps, CO, { ...old, typeAudience: null }, old)).toBe(false)
    expect(placeWithinOld(deps, CO, old, old)).toBe(true)
    // Someone only the type names (no rule, list or folder does) is asked about too.
    const other = made({ sales_rep: 'u-rep2' })
    expect(placeWithinOld(deps, CO, row(other), old)).toBe(false)
  })
})

describe('the declaration', () => {
  it('only a person field of the server; never changed by anyone; a parser without the key refuses it', () => {
    expect(parse(TYPE(1, 'audience: [{ field: memo }]')).ok).toBe(false)
    expect(parse(TYPE(1, undefined, '[anyone]'))).toMatchObject({ ok: false, errors: [expect.stringContaining('who に anyone は書けません')] })
    // An older server's parser does not know `audience` (here: the parser without the plugin keys): it refuses the type.
    expect(parse(TYPE(1), false)).toMatchObject({ ok: false, errors: [expect.stringContaining('知らない項目「audience」')] })
  })

  it('dropping or changing it later is breaking; adding it is not', () => {
    const none = typeOf(TYPE(1, ''))
    const with2 = typeOf(TYPE(2))
    expect(compareTypeDefinitions(none, with2).breaking).toEqual([])
    expect(compareTypeDefinitions(with2, typeOf(TYPE(3, ''))).breaking).toEqual(['見られる人（audience）をやめる'])
    expect(compareTypeDefinitions(with2, typeOf(TYPE(3, 'audience: [{ field: sales_rep }]'))).breaking).toEqual(['見られる人（audience）を変える'])
  })

  it('a role the plugin does not declare is refused by the package check (the kit\'s check)', () => {
    const dir = join(__dirname, '../fixtures/plugins/sample-flow')
    const types = Object.fromEntries(readdirSync(join(dir, 'types')).map(f => [f.replace(/\.md$/, ''), readFileSync(join(dir, 'types', f), 'utf8')]))
    const steps = Object.fromEntries(readdirSync(join(dir, 'steps')).map(f => [`steps/${f}`, readFileSync(join(dir, 'steps', f), 'utf8')]))
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]))
    const ui = walk(join(dir, 'ui')).map(p => relative(dir, p).split('\\').join('/')).sort()
    const pkg = (audience: string) => ({ manifest: readFileSync(join(dir, 'plugin.yaml'), 'utf8'), types: { ...types, deal: types.deal.replace(/^(---\n[\s\S]*?\n)---\n/, `$1${audience}\n---\n`) }, steps, ui, mapping: null, typeRules: true })
    expect(validatePluginPackage(pkg('audience: [{ role: sales_manager }]')).ok).toBe(true)
    expect(JSON.stringify(validatePluginPackage(pkg('audience: [{ role: legal }]')))).toContain('audience の役割「legal」')
  })

  it('the stored version carries its audience and its plugin (what the read gate reads); the migration twice is harmless', () => {
    migrateRecordTypeAudience(conn); migrateRecordTypeAudience(conn)
    const got = conn.prepare("SELECT audience, plugin_id FROM record_types WHERE name = 'contract'").get() as { audience: string; plugin_id: string }
    expect([JSON.parse(got.audience), got.plugin_id]).toEqual([[{ type: 'field', id: 'sales_rep' }, { type: 'role', id: 'legal' }], PLUGIN])
  })
})

describe('speed', () => {
  it('the read gate over many records stays fast', () => {
    const n = 5000
    // Written straight into the tables (the engine's create is not what is measured).
    const rec = conn.prepare("INSERT INTO records (company_id, id, type, type_version, folder, title, created_at, updated_at) VALUES (?, ?, 'contract', 1, '営業部', ?, ?, ?)")
    const st = conn.prepare('INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES (?, ?, ?, ?, 1, ?)')
    conn.transaction(() => {
      for (let i = 0; i < n; i++) {
        const id = `contract-${String(i).padStart(12, '0')}`
        rec.run(CO, id, `契約 ${i}`, TS, TS)
        st.run(CO, id, 'open', JSON.stringify({ sales_rep: i % 2 ? 'u-rep1' : 'u-rep2' }), TS)
      }
    })()
    const reader = recordReader(m('u-rep1'), scopes(), BY_PLACE)
    const started = performance.now()
    const rows = records().candidatePage({ types: ['contract'] } as never, null, n)
    const kept = rows.filter(r => reader.record(r))
    const ms = performance.now() - started
    console.log(`type audience: ${n} records read and checked in ${ms.toFixed(0)} ms`)
    expect(kept.length).toBe(n / 2)
    expect(ms).toBeLessThan(3000)
  })
})
