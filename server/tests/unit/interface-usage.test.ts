/**
 * What leans on each interface and what a proposed change of them breaks (`shared/core/interface-usage.ts`,
 * design 「型の型の影響一覧」 §4 1–3; records.md "Interface inventory").
 */
import { describe, expect, it } from 'vitest'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import { interfaceImpact, interfaceUsage } from '../../shared/core/interface-usage'
import { compareTypeDefinitions, implementsInterface, interfaceDef, INTERFACES, interfaceProblems, isInterfaceName, parseTypeFile, type InterfaceDef, type TypeDefinition } from '../../shared/core/record-types'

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
    expect(u.actor.claimedBy).toEqual(['customer'])
    expect(u.work.claimedBy).toEqual(['approval', 'interaction', 'reply_request', 'task'])
    expect(u.bundle.links).toContainEqual({ type: 'task', link: 'bundle' })
    expect(u.actor.links).toContainEqual({ type: 'meeting', link: 'counterpart' })
    expect(u.artifact.links).toContainEqual({ type: 'task', link: 'prepared' })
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
    expect(interfaceImpact(types, proposed(i => { i.actor.fields.email = 'long_text' })).broken.map(b => b.type)).toEqual(['customer'])
    const option = interfaceImpact(types, proposed(i => { i.actor.options = { counterpart_kind: ['company', 'person', 'school', 'family'] } }))
    expect(option.broken.map(b => b.type)).toEqual(['customer'])
    expect(interfaceImpact(types, proposed(i => { i.actor.options = { counterpart_kind: ['company', 'school'] } })).broken).toEqual([])
    const finishes = interfaceImpact(types, proposed(i => { i.actor.finishes = true }))
    expect(finishes.broken.map(b => b.type)).toEqual(['customer'])
  })

  it('a field dropped breaks no claiming type but the actions naming it (bundle.owner → decision)', () => {
    const r = interfaceImpact(types, proposed(i => { delete i.bundle.fields.owner }))
    expect(r.broken).toEqual([])
    expect(r.who.map(w => `${w.type}.${w.action}`)).toEqual(['decision.confirm', 'decision.reject', 'decision.retract', 'decision.set_exception'])
  })

  it('an interface dropped: its claiming types, the links targeting it and installed peeks', () => {
    const peeks = [{ plugin: 'program', version: '0.2.0', interface: 'request' }, { plugin: 'program', version: '0.2.0', interface: 'bundle' }]
    const r = interfaceImpact(types, proposed(i => { delete i.work }), peeks)
    expect(r.broken.map(b => b.type)).toEqual(['approval', 'interaction', 'reply_request', 'task'])
    expect(r.links).toEqual([])
    expect(r.peeks).toEqual([{ plugin: 'program', version: '0.2.0', interface: 'work' }])
    const bundleGone = interfaceImpact(types, proposed(i => { delete i.bundle }))
    expect(bundleGone.links).toContainEqual({ type: 'task', link: 'bundle', interface: 'bundle' })
    expect(bundleGone.links.every(l => l.interface === 'bundle')).toBe(true)
  })

  it('interfaceProblems checks against the set given, INTERFACES by default', () => {
    expect(interfaceProblems('bundle', deal)).toEqual([])
    expect(interfaceProblems('bundle', deal, proposed(i => { i.bundle.fields.due = 'date' }))).toHaveLength(1)
  })
})

describe('the old names (design 2026-12-13: request → work, counterpart → actor, prepared → artifact)', () => {
  it('legacy claims, interface links and link:<link>.<field> who-entries validate and answer under the new name', () => {
    // The core types still say implements: [request], interface: counterpart / prepared, hand_to (never rewritten).
    const task = core.find(t => t.name === 'task')!
    expect(task.implements).toContain('request')
    expect(implementsInterface(task, 'work') && implementsInterface(task, 'request')).toBe(true)
    for (const n of ['work', 'request', 'actor', 'counterpart', 'artifact', 'prepared']) expect(isInterfaceName(n), n).toBe(true)
    expect(interfaceDef('counterpart')).toBe(INTERFACES.actor)
    expect(interfaceProblems('request', task)).toEqual([])
    // A stored link to `counterpart` compared with a new version saying `actor` is not breaking — both ways.
    const next = { ...task, version: task.version + 1, implements: task.implements.map(i => (i === 'request' ? 'work' : i)), links: { ...task.links, counterpart: { ...task.links.counterpart, target: 'actor' } } }
    expect(compareTypeDefinitions(task, next).breaking).toEqual([])
    expect(compareTypeDefinitions(next, { ...task, version: next.version + 1 }).breaking).toEqual([])
    const u = interfaceUsage(core)
    expect(u.work.claimedBy).toContain('task')
    expect(u.actor.links).toContainEqual({ type: 'task', link: 'counterpart' })
    expect(Object.keys(u)).not.toContain('request')
  })

  it('a type written with the new names parses and is read the same as one with the old', () => {
    const newCustomer = parse('customer', `---
label: 顧客
version: 1
storage: server
implements: [actor]
auto_match: true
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
    expect(newCustomer.implements).toEqual(['actor'])
    expect(implementsInterface(newCustomer, 'counterpart')).toBe(true)
    expect(interfaceUsage([customer, newCustomer]).actor.claimedBy).toEqual(['customer', 'customer'])
    // The new name changes what is written: not breaking, but a change (a higher version). It says whether its
    // records are matched automatically, which the old name read as yes (design 2026-12-13 §9-5).
    const change = compareTypeDefinitions(customer, newCustomer)
    expect(change.breaking).toEqual([])
    expect(change.versionProblem).not.toBeNull()
  })
})
