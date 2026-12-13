/**
 * What leans on each interface and what a proposed change of them breaks (`shared/core/interface-usage.ts`,
 * design 「型の型の影響一覧」 §4 1–3; records.md "Interface inventory").
 */
import { describe, expect, it } from 'vitest'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import { interfaceImpact, interfaceUsage } from '../../shared/core/interface-usage'
import { compareTypeDefinitions, implementsInterface, INTERFACE_ALIASES, interfaceDef, INTERFACES, interfaceProblems, isInterfaceName, parseTypeFile, type InterfaceDef, type TypeDefinition } from '../../shared/core/record-types'

const core = coreTypeDefinitions()
const parse = (name: string, text: string): TypeDefinition => {
  const r = parseTypeFile(name, text)
  if (!r.ok) throw new Error(r.errors.join(' / '))
  return r.definition
}
// A business plugin's 案件: claims bundle; and a 顧客 claiming counterpart.
const deal = parse('deal', `---
label: 案件
version: 1
storage: server
implements: [bundle]
fields:
  owner: { label: x, kind: person, source: server }
  purpose: { label: x, kind: text, source: server }
states: [open, won, lost]
initial: open
final: [won, lost]
actions: {}
---
`)
const customer = parse('customer', `---
label: 顧客
version: 1
storage: server
implements: [counterpart]
fields:
  counterpart_kind: { label: x, kind: choice, source: server, options: [company, person, school] }
  domain: { label: x, kind: text, source: server }
  email: { label: x, kind: text, source: server }
states: [active]
initial: active
final: []
actions: {}
---
`)
const types = [...core, deal, customer]
const proposed = (change: (i: Record<string, InterfaceDef>) => void): Record<string, InterfaceDef> => {
  const copy = JSON.parse(JSON.stringify(INTERFACES)) as Record<string, InterfaceDef>
  change(copy)
  return copy
}

describe('interfaceUsage', () => {
  it('lists claiming types, interface links and who-entries — also of a type that claims nothing', () => {
    const u = interfaceUsage(types)
    expect(u.bundle.claimedBy).toEqual(['deal', 'project'])
    expect(u.counterpart.claimedBy).toEqual(['customer'])
    expect(u.request.claimedBy).toEqual(['approval', 'interaction', 'reply_request', 'task'])
    expect(u.bundle.links).toContainEqual({ type: 'task', link: 'bundle' })
    expect(u.counterpart.links).toContainEqual({ type: 'meeting', link: 'counterpart' })
    expect(u.prepared.links).toContainEqual({ type: 'task', link: 'prepared' })
    // core decision claims no interface; its actions lean on bundle.owner all the same
    expect(core.find(t => t.name === 'decision')!.implements).toEqual([])
    expect(u.bundle.who).toContainEqual({ type: 'decision', action: 'confirm', link: 'bundle', field: 'owner' })
    expect(Object.keys(u).sort()).toEqual(Object.keys(INTERFACES).sort())
  })

  it('names an interface a stored definition still claims after it went away', () => {
    const old = { ...deal, name: 'old_deal', implements: ['gone'] }
    expect(interfaceUsage([old]).gone.claimedBy).toEqual(['old_deal'])
  })
})

describe('interfaceImpact', () => {
  it('nothing breaks when nothing changes', () => {
    expect(interfaceImpact(types, INTERFACES)).toEqual({ broken: [], links: [], who: [], peeks: [] })
  })

  it('a field added breaks exactly the claiming types without it, with the reason', () => {
    const r = interfaceImpact(types, proposed(i => { i.bundle.fields.due = 'date' }))
    // project has `due`, deal has not
    expect(r.broken.map(b => [b.type, b.interface])).toEqual([['deal', 'bundle']])
    expect(r.broken[0].problems.join()).toContain('due')
  })

  it('a field whose kind changes, an option asked for, and final states asked for', () => {
    expect(interfaceImpact(types, proposed(i => { i.counterpart.fields.email = 'long_text' })).broken.map(b => b.type)).toEqual(['customer'])
    const option = interfaceImpact(types, proposed(i => { i.counterpart.options = { counterpart_kind: ['company', 'person', 'school', 'family'] } }))
    expect(option.broken.map(b => b.type)).toEqual(['customer'])
    expect(interfaceImpact(types, proposed(i => { i.counterpart.options = { counterpart_kind: ['company', 'school'] } })).broken).toEqual([])
    const finishes = interfaceImpact(types, proposed(i => { i.counterpart.finishes = true }))
    expect(finishes.broken.map(b => b.type)).toEqual(['customer'])
  })

  it('a field dropped breaks no claiming type but the actions naming it (bundle.owner → decision)', () => {
    const r = interfaceImpact(types, proposed(i => { delete i.bundle.fields.owner }))
    expect(r.broken).toEqual([])
    expect(r.who.map(w => `${w.type}.${w.action}`)).toEqual(['decision.confirm', 'decision.reject', 'decision.retract', 'decision.set_exception'])
  })

  it('an interface dropped: its claiming types, the links targeting it and installed peeks', () => {
    const peeks = [{ plugin: 'program', version: '0.2.0', interface: 'request' }, { plugin: 'program', version: '0.2.0', interface: 'bundle' }]
    const r = interfaceImpact(types, proposed(i => { delete i.request }), peeks)
    expect(r.broken.map(b => b.type)).toEqual(['approval', 'interaction', 'reply_request', 'task'])
    expect(r.links).toEqual([])
    expect(r.peeks).toEqual([{ plugin: 'program', version: '0.2.0', interface: 'request' }])
    const bundleGone = interfaceImpact(types, proposed(i => { delete i.bundle }))
    expect(bundleGone.links).toContainEqual({ type: 'task', link: 'bundle', interface: 'bundle' })
    expect(bundleGone.links.every(l => l.interface === 'bundle')).toBe(true)
  })

  it('interfaceProblems checks against the set given, INTERFACES by default', () => {
    expect(interfaceProblems('bundle', deal)).toEqual([])
    expect(interfaceProblems('bundle', deal, proposed(i => { i.bundle.fields.due = 'date' }))).toHaveLength(1)
  })
})

describe('an alias (an old interface name read as a new one, design 2026-12-13)', () => {
  it('legacy claims, interface links and link:<link>.<field> who-entries validate and answer under the new name', () => {
    const before = { ...INTERFACES }
    try {
      // request → work, bundle → group: the table keyed by the new names, the old ones only as aliases.
      INTERFACES.work = INTERFACES.request; delete INTERFACES.request
      INTERFACES.group = INTERFACES.bundle; delete INTERFACES.bundle
      INTERFACE_ALIASES.request = 'work'
      INTERFACE_ALIASES.bundle = 'group'
      // The core types still say implements: [request], interface: bundle, who: link:bundle.owner, hand_to.
      const parsed = coreTypeDefinitions()
      const task = parsed.find(t => t.name === 'task')!
      const decision = parsed.find(t => t.name === 'decision')!
      expect(implementsInterface(task, 'work')).toBe(true)
      expect(implementsInterface(task, 'request')).toBe(true)
      expect(isInterfaceName('bundle') && isInterfaceName('group')).toBe(true)
      expect(interfaceDef('bundle')).toBe(INTERFACES.group)
      expect(interfaceProblems('request', task)).toEqual([])
      // A stored link to `bundle` compared with a new version saying `group` is not breaking.
      const next = { ...task, version: task.version + 1, implements: task.implements.map(i => (i === 'request' ? 'work' : i)), links: { ...task.links, bundle: { ...task.links.bundle, target: 'group' } } }
      expect(compareTypeDefinitions(task, next).breaking).toEqual([])
      const u = interfaceUsage(parsed)
      expect(u.work.claimedBy).toContain('task')
      expect(u.group.links).toContainEqual({ type: 'task', link: 'bundle' })
      expect(u.group.who).toContainEqual({ type: 'decision', action: 'confirm', link: 'bundle', field: 'owner' })
      expect(Object.keys(u)).not.toContain('request')
      expect(decision.implements).toEqual([])
    } finally {
      for (const k of Object.keys(INTERFACES)) delete INTERFACES[k]
      Object.assign(INTERFACES, before)
      for (const k of Object.keys(INTERFACE_ALIASES)) delete INTERFACE_ALIASES[k]
    }
    expect(isInterfaceName('work')).toBe(false)
  })
})
