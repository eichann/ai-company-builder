/**
 * The interfaces' new names (design 2026-12-13 §9: request → work, counterpart → actor, prepared → artifact).
 *
 * Guards (each mutation-checked):
 * - one alias table, read by its accessor: old and new names answer alike;
 * - the display label of a work's `requested_by` is 「始めた人」 where it still says 「依頼した人」 — nothing stored;
 * - stored old names and a file's new names are one meaning: never breaking, both ways, a company extension of a
 *   plugin type written the other way included; an unchanged reinstall compares equal;
 * - both names are taken everywhere: a type file's hint lists the current names, and a plugin package writing a new
 *   one (a type's implements, an interface link, ui.peek) is accepted as the old one is — no app split, no cutoff
 *   (an app older than the alias table is refused by the server's minimum app version instead).
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'
import {
  compareTypeDefinitions, fieldLabel, INTERFACE_ALIASES, canonicalInterface, interfaceNames,
  parseTypeFile, STARTED_BY_LABEL, type TypeDefinition,
} from '../../../shared/core/record-types'
import { coreTypeDefinitions } from '../../../shared/core/core-types'
import { companyExtensionConflicts } from '../../../shared/core/plugin-type-upgrade'
import { validatePluginPackage } from '../../../shared/core/plugins'

function parse(name: string, text: string): TypeDefinition {
  const r = parseTypeFile(name, text)
  if (!r.ok) throw new Error(r.errors.join('\n'))
  return r.definition
}
const GUEST_TEXT = (implementsList: string, linkTarget = 'work', version = 1, mark?: boolean) => `---
label: ゲスト
version: ${version}
storage: server
implements: [${implementsList}]${mark === undefined ? '' : `\nauto_match: ${mark}`}
fields:
  counterpart_kind: { label: 種類, kind: choice, source: server, options: [company, person] }
  domain: { label: ドメイン, kind: text, source: server }
  email: { label: メール, kind: text, source: server }
  requested_by: { label: 依頼した人, kind: person, source: server }
  occurred_at: { label: 出来事の時刻, kind: datetime, source: server }
links:
  visit: { label: 来た件, interface: ${linkTarget}, cardinality: one }
  note: { label: メモ, target: work, cardinality: one }
states: [active]
initial: active
final: []
actions: {}
---
`
const guest = (implementsList: string, linkTarget: string, version = 1, mark?: boolean) => parse('guest', GUEST_TEXT(implementsList, linkTarget, version, mark))

describe('the alias table and its accessor', () => {
  it('old and new names answer alike', () => {
    expect(INTERFACE_ALIASES).toEqual({ request: 'work', counterpart: 'actor', prepared: 'artifact' })
    for (const [old, now] of Object.entries(INTERFACE_ALIASES)) {
      expect(canonicalInterface(old)).toBe(now)
      expect(canonicalInterface(now)).toBe(now)
    }
    expect(canonicalInterface('bundle')).toBe('bundle')
  })
})

describe('one interface under two names', () => {
  it('a type claiming it both ways is refused; each way alone is fine', () => {
    expect(parseTypeFile('guest', GUEST_TEXT('actor, counterpart')).ok).toBe(false)
    expect(parseTypeFile('guest', GUEST_TEXT('counterpart, actor')).ok).toBe(false)
    for (const one of ['actor', 'counterpart']) expect(parseTypeFile('guest', GUEST_TEXT(one)).ok, one).toBe(true)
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
    // Not a work: the label as written.
    expect(fieldLabel(guest('actor', 'work'), 'requested_by')).toBe('依頼した人')
    expect(fieldLabel(undefined, 'requested_by')).toBe('requested_by')
  })
})

describe('old and new names are one meaning', () => {
  it('stored old, file new (and back): never breaking; a change needs a version, an unchanged reinstall none', () => {
    const stored = guest('counterpart', 'request')
    // The new name says whether its records are matched automatically (the old one read as yes: design 2026-12-13 §9-5).
    const file = guest('actor', 'work', 1, true)
    for (const [a, b] of [[stored, file], [file, stored]]) {
      const same = compareTypeDefinitions(a, b)
      expect(same.breaking).toEqual([])
      expect(same.versionProblem).not.toBeNull()
      expect(compareTypeDefinitions(a, { ...b, version: 2 })).toMatchObject({ breaking: [], versionProblem: null })
    }
    const again = compareTypeDefinitions(stored, guest('counterpart', 'request'))
    expect(again).toEqual({ changed: false, breaking: [], versionProblem: null })
    // Dropping the interface is still breaking, whichever spelling.
    expect(compareTypeDefinitions(file, guest('outside_event', 'work', 2)).breaking).toContainEqual(expect.stringContaining('actor'))
    expect(compareTypeDefinitions(stored, guest('outside_event', 'request', 2)).breaking).toContainEqual(expect.stringContaining('counterpart'))
    // The rename alone keeps matching on (owner 2026-12-14): an ordinary change.
    expect(compareTypeDefinitions(stored, guest('actor', 'work', 2)).breaking).toEqual([])
  })

  it('a company extension written one way of a plugin type written the other: no conflict', () => {
    const plugin = guest('counterpart', 'request', 3)
    const company = guest('actor', 'work', 4, true)
    expect(companyExtensionConflicts(company, plugin)).toEqual([])
    expect(companyExtensionConflicts(guest('counterpart', 'request', 4), guest('actor', 'work', 3, true))).toEqual([])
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

describe('both names are taken everywhere (no split by app)', () => {
  const FLOW = readPackage('sample-flow')
  const peekNew = FLOW.manifest.replace('peek: { implements: request,', 'peek: { implements: work,')
  const typeNew = { ...FLOW.types, customer: FLOW.types.customer.replace('implements: [counterpart]', 'implements: [actor]') }
  const linkNew = { ...FLOW.types, deal: FLOW.types.deal.replace('links:\n', 'links:\n  maker: { label: 作った人, interface: actor, cardinality: one }\n') }
  const problems = (r: ReturnType<typeof validatePluginPackage>) => (r.ok ? [] : r.errors)

  it('a type file\'s hint lists the current names', () => {
    const hint = parseTypeFile('guest', GUEST_TEXT('counterpart', 'nothing_like_it'))
    expect(hint.ok).toBe(false)
    const said = hint.ok ? '' : hint.errors.join()
    for (const name of interfaceNames()) expect(said).toContain(name)
  })

  it('a plugin package writing a new name — ui.peek, a type\'s implements, an interface link — is accepted as the old one', () => {
    expect(peekNew).not.toBe(FLOW.manifest)
    expect(typeNew.customer).not.toBe(FLOW.types.customer)
    expect(linkNew.deal).toContain('interface: actor')
    for (const files of [{}, { manifest: peekNew }, { types: typeNew }, { types: linkNew }, { manifest: peekNew, types: typeNew }]) {
      const r = validatePluginPackage({ ...FLOW, ...files })
      expect(r.ok, problems(r).join('\n')).toBe(true)
    }
  })
})
