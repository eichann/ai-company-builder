/**
 * The interfaces' names (design 2026-12-13 §9: work, actor, artifact) and the retirement of the old ones
 * (owner decision 2026-12-18 「全部最新の型の型にする」: request, counterpart, prepared).
 *
 * Guards (each mutation-checked):
 * - the parser refuses an old name wherever a definition names an interface — a type's `implements`, a link's
 *   `interface`, a plugin's `ui.peek.implements` — with a sentence naming the new one; nothing reads it as the new one;
 * - the startup migration rewrites every stored definition once (core, plugin, a company's own), idempotently, leaving
 *   versions, link names, field names and type targets as they were; a rewritten core row equals the shipped one;
 * - a company's `.acb/types/` file still written with an old name is reported, and the rewritten definition stays in force;
 * - the display label of a work's `requested_by` is 「始めた人」 where it still says 「依頼した人」 — nothing stored.
 */
import { beforeEach, describe, it, expect } from 'vitest'
import Database from 'better-sqlite3'
import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'
import {
  canonicalTypeJson, fieldLabel, implementsInterface, interfaceNames, parseTypeFile, RETIRED_INTERFACE_NAMES, STARTED_BY_LABEL, type TypeDefinition,
} from '../../../shared/core/record-types'
import { coreTypeDefinitions } from '../../../shared/core/core-types'
import { validatePluginPackage } from '../../../shared/core/plugins'
import { initDatabase, migrateRetiredInterfaceNames } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { applyRecordChanges, currentTypes, ensureCoreTypes } from '../../src/services/record-index'

const GUEST_TEXT = (implementsList: string, linkTarget = 'work') => `---
label: ゲスト
version: 1
storage: server
implements: [${implementsList}]
fields:
  counterpart_kind: { label: 種類, kind: choice, source: server, options: [company, person] }
  domain: { label: ドメイン, kind: text, source: server }
  email: { label: メール, kind: text, source: server }
  requested_by: { label: 依頼した人, kind: person, source: server }
  occurred_at: { label: 出来事の時刻, kind: datetime, source: server }
links:
  visit: { label: 来た件, interface: ${linkTarget}, cardinality: one }
states: [active]
initial: active
final: []
actions: {}
---
`
const errorsOf = (text: string): string => {
  const r = parseTypeFile('guest', text)
  return r.ok ? '' : r.errors.join(' / ')
}

describe('古い共通の型の名前は断り、新しい名前を言う（オーナー決定 2026-12-18）', () => {
  it('implements に request・counterpart・prepared を書いた型は断られ、言葉は新しい名前を名指す', () => {
    expect(errorsOf(GUEST_TEXT('actor'))).toBe('')
    for (const [old, now] of Object.entries(RETIRED_INTERFACE_NAMES)) {
      const said = errorsOf(GUEST_TEXT(old))
      expect(said, old).toContain(`共通の型「${old}」は名前が「${now}」に変わりました`)
      expect(said, old).toContain(`「${now}」と書いてください`)
    }
    // An unknown name still lists the interfaces there are.
    const unknown = errorsOf(GUEST_TEXT('nothing_like_it'))
    for (const name of interfaceNames()) expect(unknown).toContain(name)
  })

  it('つながりの interface に古い名前を書いた型も断られ、新しい名前を名指す', () => {
    for (const [old, now] of Object.entries(RETIRED_INTERFACE_NAMES)) {
      expect(errorsOf(GUEST_TEXT('actor', old)), old).toContain(`「${old}」は名前が「${now}」に変わりました`)
    }
  })

  it('古い名前は新しい名前として読まれない（どの入口でも）', () => {
    expect(implementsInterface({ implements: ['counterpart'] }, 'actor')).toBe(false)
    expect(implementsInterface({ implements: ['request'] }, 'work')).toBe(false)
    expect(implementsInterface({ implements: ['prepared'] }, 'artifact')).toBe(false)
  })
})

const FIXTURES = join(__dirname, '../fixtures/plugins')
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap(n => statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)])
}
function readPackage(name: string) {
  const dir = join(FIXTURES, name)
  const types: Record<string, string> = {}
  for (const f of readdirSync(join(dir, 'types'))) types[f.replace(/\.md$/, '')] = readFileSync(join(dir, 'types', f), 'utf8')
  const steps: Record<string, string> = {}
  if (existsSync(join(dir, 'steps'))) for (const f of readdirSync(join(dir, 'steps'))) steps[`steps/${f}`] = readFileSync(join(dir, 'steps', f), 'utf8')
  const ui = existsSync(join(dir, 'ui')) ? walk(join(dir, 'ui')).map(p => relative(dir, p).split('\\').join('/')).sort() : []
  return { manifest: readFileSync(join(dir, 'plugin.yaml'), 'utf8'), types, mapping: null, steps, ui }
}

describe('古い名前のプラグインは棚に置けない（新しい名前を言う）', () => {
  const FLOW = readPackage('sample-flow')
  const problems = (r: ReturnType<typeof validatePluginPackage>) => (r.ok ? [] : r.errors).join('\n')

  it('ui.peek・型の implements・つながりの interface のどれに古い名前があっても断られる', () => {
    expect(validatePluginPackage(FLOW).ok, problems(validatePluginPackage(FLOW))).toBe(true)
    const peekOld = FLOW.manifest.replace('peek: { implements: work,', 'peek: { implements: request,')
    const typeOld = { ...FLOW.types, customer: FLOW.types.customer.replace('implements: [actor]', 'implements: [counterpart]') }
    const linkOld = { ...FLOW.types, deal: FLOW.types.deal.replace('links:\n', 'links:\n  maker: { label: 作った人, interface: counterpart, cardinality: one }\n') }
    expect(peekOld).not.toBe(FLOW.manifest)
    expect(typeOld.customer).not.toBe(FLOW.types.customer)
    expect(linkOld.deal).toContain('interface: counterpart')
    const cases: Array<[Partial<typeof FLOW>, string]> = [[{ manifest: peekOld }, 'work'], [{ types: typeOld }, 'actor'], [{ types: linkOld }, 'actor']]
    for (const [files, now] of cases) {
      const r = validatePluginPackage({ ...FLOW, ...files })
      expect(r.ok).toBe(false)
      expect(problems(r)).toContain(`「${now}」に変わりました`)
    }
  })
})

describe('「始めた人」', () => {
  it('a work’s requested_by still labelled 「依頼した人」 is shown as 「始めた人」; other labels and types keep theirs', () => {
    const task = coreTypeDefinitions().find(t => t.name === 'task')!
    expect(task.fields.requested_by.label).toBe('依頼した人')
    expect(fieldLabel(task, 'requested_by')).toBe(STARTED_BY_LABEL)
    expect(fieldLabel(task, 'assignee')).toBe(task.fields.assignee.label)
    const asked = { ...task, fields: { ...task.fields, requested_by: { ...task.fields.requested_by, label: '頼んだ人' } } }
    expect(fieldLabel(asked, 'requested_by')).toBe('頼んだ人')
    const r = parseTypeFile('guest', GUEST_TEXT('actor'))
    if (!r.ok) throw new Error(r.errors.join())
    expect(fieldLabel(r.definition, 'requested_by')).toBe('依頼した人')
    expect(fieldLabel(undefined, 'requested_by')).toBe('requested_by')
  })
})

describe('保存してある型の定義の古い名前は、起動時に一度だけ新しい名前に書き換える', () => {
  const TS = '2026-12-18T00:00:00.000Z'
  let conn: Database.Database
  const core = coreTypeDefinitions()
  const coreTask = core.find(d => d.name === 'task')!
  const coreRr = core.find(d => d.name === 'reply_request')!
  /** A definition as the server stored it before 2026-12-18 (the core still said the old names). */
  const old = (def: TypeDefinition): TypeDefinition => ({
    ...def,
    implements: def.implements.map(i => ({ work: 'request', actor: 'counterpart', artifact: 'prepared' } as Record<string, string>)[i] ?? i),
    links: Object.fromEntries(Object.entries(def.links).map(([n, l]) => [n, l.targetIsInterface ? { ...l, target: ({ actor: 'counterpart', artifact: 'prepared', work: 'request' } as Record<string, string>)[l.target] ?? l.target } : l])),
  })
  const customer = (implementsList: string[]): TypeDefinition => {
    const r = parseTypeFile('customer', GUEST_TEXT('actor'))
    if (!r.ok) throw new Error(r.errors.join())
    // A type target named like an interface (a type called `counterpart`) is not an interface: it stays.
    return { ...r.definition, name: 'customer', implements: implementsList, links: { ...r.definition.links, visit: { ...r.definition.links.visit, target: 'counterpart' }, kind: { label: '型', target: 'counterpart', cardinality: 'one' } } as TypeDefinition['links'] }
  }
  const store = (co: string, def: TypeDefinition, source: 'core' | 'plugin' | 'file', json = canonicalTypeJson(def)) =>
    conn.prepare('INSERT INTO record_types (company_id, name, version, definition, source, commit_sha, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)').run(co, def.name, def.version, json, source, TS)
  const stored = (co: string) => conn.prepare('SELECT name, version, definition, source FROM record_types WHERE company_id = ? ORDER BY name, version').all(co) as Array<{ name: string; version: number; definition: string; source: string }>

  beforeEach(() => {
    conn = new Database(':memory:')
    initDatabase(conn)
    for (const co of ['a', 'b']) conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, 'u-owner', TS, TS)
  })

  it('core・プラグイン・会社の型のどれも書き換え、版・つながりや欄の名前・型を指すつながりは変えない。2回目は何もしない', () => {
    store('a', old(coreTask), 'core')
    store('a', old(coreRr), 'core')
    // An extension of the core task stored by a company file, one version up.
    store('a', { ...old(coreTask), version: coreTask.version + 1 }, 'file')
    store('a', customer(['counterpart', 'actor', 'outside_event']), 'plugin')
    // Company b already says the new names: untouched, byte for byte — a list naming one current name twice too.
    store('b', coreTask, 'core', canonicalTypeJson(coreTask))
    store('b', { ...customer(['actor', 'actor']), name: 'twice', links: {} }, 'plugin')
    const bBefore = stored('b')

    migrateRetiredInterfaceNames(conn)
    const once = stored('a')
    migrateRetiredInterfaceNames(conn)
    expect(stored('a')).toEqual(once)
    expect(stored('b')).toEqual(bBefore)

    const byKey = new Map(once.map(r => [`${r.name}@${r.version}`, r]))
    // A rewritten core row is exactly the shipped definition (same version, current names).
    expect(byKey.get(`task@${coreTask.version}`)!.definition).toBe(canonicalTypeJson(coreTask))
    expect(byKey.get(`reply_request@${coreRr.version}`)!.definition).toBe(canonicalTypeJson(coreRr))
    const ext = JSON.parse(byKey.get(`task@${coreTask.version + 1}`)!.definition) as TypeDefinition
    expect(ext.implements).toEqual(['work'])
    expect(ext.links.counterpart.target).toBe('actor')
    expect(ext.links.prepared.target).toBe('artifact')
    expect(byKey.get(`task@${coreTask.version + 1}`)!.source).toBe('file')
    const cust = JSON.parse(byKey.get('customer@1')!.definition) as TypeDefinition
    // Claimed under both names before: once now, order kept.
    expect(cust.implements).toEqual(['actor', 'outside_event'])
    expect(cust.links.visit.target).toBe('actor')
    expect(cust.links.kind.target).toBe('counterpart')
    expect(cust.fields.counterpart_kind).toBeDefined()
    // No stored definition anywhere still says an old name as an interface.
    for (const r of [...once, ...stored('b')]) {
      const d = JSON.parse(r.definition) as TypeDefinition
      for (const i of d.implements) expect(Object.keys(RETIRED_INTERFACE_NAMES), `${r.name}@${r.version}`).not.toContain(i)
      for (const l of Object.values(d.links)) if (l.targetIsInterface) expect(Object.keys(RETIRED_INTERFACE_NAMES)).not.toContain(l.target)
    }
    // The core's own startup store finds nothing to add.
    const records = sqliteCompanyData(conn).forCompany('a').records
    const count = stored('a').length
    ensureCoreTypes(records, TS)
    expect(stored('a').filter(r => r.name === 'task' || r.name === 'reply_request')).toEqual(once.filter(r => r.name === 'task' || r.name === 'reply_request'))
    expect(stored('a').length).toBeGreaterThanOrEqual(count)
    expect(implementsInterface(currentTypes(records).get('customer')!.definition, 'actor')).toBe(true)
  })

  it('会社のフォルダの .acb/types にまだ古い名前があれば、問題として新しい名前を知らせ、書き換えた定義を使い続ける', () => {
    const source = sqliteCompanyData(conn)
    const records = source.forCompany('a').records
    records.setEnabled(true, 'u-owner', TS)
    const lead = parseTypeFile('lead', GUEST_TEXT('actor'))
    if (!lead.ok) throw new Error(lead.errors.join())
    store('a', { ...old({ ...lead.definition, name: 'lead' }) }, 'file')
    migrateRetiredInterfaceNames(conn)
    // The member's file still says counterpart (a later edit, version 2): refused, the rewritten version 1 stays.
    sqliteTransactions(conn).run(() => applyRecordChanges(records, {
      repoKey: 'company', scopeId: null, prefix: '', full: false, tip: 'a'.repeat(40), at: TS, scopes: source.forCompany('a').scopes.listWithRules(),
      changes: [{ path: '.acb/types/lead.md', text: GUEST_TEXT('counterpart').replace('version: 1', 'version: 2') }],
    }))
    const now = currentTypes(records).get('lead')!
    expect(now.version).toBe(1)
    expect(now.definition.implements).toEqual(['actor'])
    const problem = records.problems(10).find(p => p.path === '.acb/types/lead.md')
    expect(problem?.kind).toBe('invalid_type')
    expect(problem?.detail).toContain('「counterpart」は名前が「actor」に変わりました')
  })
})
