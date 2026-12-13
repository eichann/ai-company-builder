/**
 * The interfaces' new names (design 2026-12-13 §9: request → work, counterpart → actor, prepared → artifact).
 *
 * Guards (each mutation-checked):
 * - one alias table, read by its accessors: old and new names answer alike, the new one back to its old;
 * - `withLegacyInterfaceNames` writes each new name as its old one (implements, an interface link) for an
 *   app that does not read them, and leaves a definition with old names, and a type link, as it is;
 * - the display label of a work's `requested_by` is 「始めた人」 where it still says 「依頼した人」 — nothing stored;
 * - stored old names and a file's new names are one meaning: never breaking, both ways, a company extension of a
 *   plugin type written the other way included; an unchanged reinstall compares equal;
 * - a plugin package writing a new name (a type's implements, an interface link, ui.peek) needs `min_app_build`
 *   at or after the apps that read it, and none at all is accepted while no such app exists; old names never.
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'
import {
  compareTypeDefinitions, fieldLabel, INTERFACE_ALIASES, isNewInterfaceName, legacyInterfaceName, canonicalInterface,
  parseTypeFile, STARTED_BY_LABEL, withLegacyInterfaceNames, writesNewInterfaceName, type TypeDefinition,
  interfaceNamesToWrite, newInterfaceNamesRefusal,
} from '../../../shared/core/record-types'
import { coreTypeDefinitions } from '../../../shared/core/core-types'
import { companyExtensionConflicts } from '../../../shared/core/plugin-type-upgrade'
import { validatePluginPackage } from '../../../shared/core/plugins'
import { builtSince, INTERFACE_ALIASES_APP_COMMIT_DATE } from '../../../shared/core/client-version'
import { knowsInterfaceAliases } from '../../src/lib/client-version'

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

describe('the alias table and its accessors', () => {
  it('old and new names answer alike; a new one back to its old', () => {
    expect(INTERFACE_ALIASES).toEqual({ request: 'work', counterpart: 'actor', prepared: 'artifact' })
    for (const [old, now] of Object.entries(INTERFACE_ALIASES)) {
      expect(canonicalInterface(old)).toBe(now)
      expect(legacyInterfaceName(now)).toBe(old)
      expect(isNewInterfaceName(now)).toBe(true)
      expect(isNewInterfaceName(old)).toBe(false)
    }
    expect(legacyInterfaceName('bundle')).toBe('bundle')
    expect(isNewInterfaceName('bundle')).toBe(false)
  })

  it('a definition for an older app: new names written old, an old-name definition and a type link untouched', () => {
    const fresh = guest('actor, outside_event', 'work')
    expect(writesNewInterfaceName(fresh)).toBe(true)
    const old = withLegacyInterfaceNames(fresh)
    expect(old.implements).toEqual(['counterpart', 'outside_event'])
    expect(old.links.visit).toMatchObject({ target: 'request', targetIsInterface: true })
    // A link to a type named like an interface is a type, never renamed.
    expect(old.links.note.target).toBe('work')
    expect(fresh.implements).toEqual(['actor', 'outside_event'])
    const written = guest('counterpart', 'request')
    expect(writesNewInterfaceName(written)).toBe(false)
    expect(withLegacyInterfaceNames(written)).toBe(written)
    for (const t of coreTypeDefinitions()) expect(withLegacyInterfaceNames(t), t.name).toBe(t)
  })

  it('which app reads them: by commit date, unknown or no cutoff = no', () => {
    expect(INTERFACE_ALIASES_APP_COMMIT_DATE).toBeNull()
    // The wire asks what the app says it reads, never its date.
    expect(knowsInterfaceAliases(undefined)).toBe(false)
    expect(knowsInterfaceAliases('0.0.1+abc1234.20991231000000')).toBe(false)
    expect(knowsInterfaceAliases('interface-aliases')).toBe(true)
    expect(knowsInterfaceAliases('x,interface-aliases')).toBe(true)
    expect(knowsInterfaceAliases('interface-aliases-v2')).toBe(false)
    const cutoff = '20261214000000'
    expect(builtSince('0.0.1+abc1234.20261214000000', cutoff)).toBe(true)
    expect(builtSince('0.0.1+abc1234.20261213235959', cutoff)).toBe(false)
    for (const v of [undefined, null, '', 'nonsense', '0.0.1', '0.0.1+nogit.00000000000000']) expect(builtSince(v, cutoff), String(v)).toBe(false)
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
    // The rename alone, without saying it, would stop matching: that one thing is breaking.
    expect(compareTypeDefinitions(stored, guest('actor', 'work', 2)).breaking).toEqual([expect.stringContaining('auto_match')])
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

describe('what a writer is told agrees with what is refused (agy review 12-14)', () => {
  it('while no app reads the new names, the hint lists the old ones, the same the refusal asks for', () => {
    expect(INTERFACE_ALIASES_APP_COMMIT_DATE).toBeNull()
    const hint = parseTypeFile('guest', GUEST_TEXT('counterpart', 'nothing_like_it'))
    expect(hint.ok).toBe(false)
    const said = hint.ok ? '' : hint.errors.join()
    for (const name of interfaceNamesToWrite()) expect(said).toContain(name)
    for (const name of ['work', 'actor', 'artifact']) expect(said).not.toContain(` ${name}`)
    const refusal = newInterfaceNamesRefusal('型「guest」', null) ?? ''
    for (const old of Object.keys(INTERFACE_ALIASES)) {
      expect(refusal).toContain(old)
      expect(interfaceNamesToWrite()).toContain(old)
    }
    // Once apps read them: the new names, and nothing refused.
    expect(interfaceNamesToWrite('20261214000000')).toEqual(expect.arrayContaining(Object.values(INTERFACE_ALIASES)))
    expect(newInterfaceNamesRefusal('型「guest」', '20261214000000')).toBeNull()
  })
})

describe('a plugin package writing a new name says the oldest app it works with (min_app_build)', () => {
  const FLOW = readPackage('sample-flow')
  const CUTOFF = '20261214000000'
  const peekNew = FLOW.manifest.replace('peek: { implements: request,', 'peek: { implements: work,')
  const typeNew = { ...FLOW.types, customer: FLOW.types.customer.replace('implements: [counterpart]', 'implements: [actor]') }
  const withMin = (m: string, v: string) => m.replace(/^(id: .*)$/m, `$1\nmin_app_build: ${v}`)
  const check = (files: Partial<typeof FLOW>, from: string | null) => validatePluginPackage({ ...FLOW, ...files, appsReadNewInterfaceNamesFrom: from })
  const problems = (r: ReturnType<typeof check>) => (r.ok ? [] : r.errors)

  it('the old names need nothing, whatever the apps (the package as released)', () => {
    expect(peekNew).not.toBe(FLOW.manifest)
    expect(typeNew.customer).not.toBe(FLOW.types.customer)
    for (const from of [null, CUTOFF]) expect(check({}, from).ok).toBe(true)
    expect(validatePluginPackage(FLOW).ok).toBe(true)
  })

  it('while no app reads the new names: refused, min_app_build or not', () => {
    for (const files of [{ manifest: peekNew }, { types: typeNew }, { manifest: withMin(peekNew, '"20991231000000"'), types: typeNew }]) {
      expect(problems(check(files, null)).join()).toContain('まだ配られていません')
    }
    // The constant in force says no app yet.
    expect(validatePluginPackage({ ...FLOW, manifest: peekNew }).ok).toBe(false)
  })

  it('once apps read them: only with min_app_build at or after that build', () => {
    expect(problems(check({ manifest: peekNew }, CUTOFF)).join()).toContain('min_app_build')
    expect(problems(check({ types: typeNew }, CUTOFF)).join()).toContain('型「customer」')
    expect(problems(check({ manifest: withMin(peekNew, '"20261213000000"') }, CUTOFF)).join()).toContain('min_app_build')
    for (const v of ['"20261214000000"', '20261215000000']) {
      const r = check({ manifest: withMin(peekNew, v), types: typeNew }, CUTOFF)
      expect(r.ok, problems(r).join('\n')).toBe(true)
      if (r.ok) expect(r.value.manifest.minAppBuild).toBe(v.replace(/"/g, ''))
    }
  })

  it('a link to an interface under its new name alone needs it too', () => {
    const linkOld = { ...FLOW.types, deal: FLOW.types.deal.replace('links:\n', 'links:\n  maker: { label: 作った人, interface: counterpart, cardinality: one }\n') }
    const linkNew = { ...FLOW.types, deal: linkOld.deal.replace('interface: counterpart', 'interface: actor') }
    expect(linkNew.deal).toContain('interface: actor')
    expect(check({ types: linkOld }, CUTOFF).ok).toBe(true)
    expect(problems(check({ types: linkNew }, null)).join()).toContain('型「deal」')
    expect(problems(check({ types: linkNew }, CUTOFF)).join()).toContain('min_app_build')
    expect(check({ manifest: withMin(FLOW.manifest, '"20261214000000"'), types: linkNew }, CUTOFF).ok).toBe(true)
  })

  it('min_app_build is a 14-digit commit date or the package is not used', () => {
    for (const v of ['"2026-12-14"', 'yes', '"202612140000"', '[1]']) {
      expect(problems(check({ manifest: withMin(FLOW.manifest, v) }, CUTOFF)).join(), v).toContain('min_app_build')
    }
  })
})
