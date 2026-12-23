/**
 * The interface inventory (型の型の影響一覧, records.md "Interface inventory"): what each interface promises,
 * which core types claim it, which core links and who-entries lean on it, and which files of code name it —
 * one fact per line in `shared/core/interface-inventory.txt`. Changing a promise, claiming an interface,
 * or adding code that branches on one changes a line, so the PR shows it; the list going stale fails.
 * After an intended change, regenerate and review the diff:
 *
 *   cd server && UPDATE_INTERFACE_INVENTORY=1 npx vitest run tests/unit/interface-inventory.test.ts
 *
 * Code goes through the one accessor (`implementsInterface`, `interfaceDef`, …): reading an `implements`
 * list or `INTERFACES` elsewhere fails here, whatever the inventory says.
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import { interfaceInventoryLines, VARIABLE_INTERFACE } from '../../shared/core/interface-usage'
import { INTERFACES, isInterfaceName } from '../../shared/core/record-types'
import { IMPLEMENTS_READS, REPO_ROOT, scanInterfaceCode, scanRepositoryInterfaceCode } from '../helpers/interface-code-sites'

const GOLDEN = join(REPO_ROOT, 'shared/core/interface-inventory.txt')
/** A code line's note: what that code does with the interface (hand-written, kept by the regeneration). */
const NOTE = '\t# '
const TODO = 'TODO: say what this code does with the interface'
const factOf = (line: string) => (line.includes(NOTE) ? line.slice(0, line.indexOf(NOTE)) : line)
const isCode = (fact: string) => fact.split('\t')[1] === 'code'
/** Each recorded code fact → what the file says it does. */
const whatEachDoes = (golden: string) => new Map(golden.split('\n').filter(l => l.includes(NOTE)).map(l => [factOf(l), l.slice(l.indexOf(NOTE) + NOTE.length)]))
const REGENERATE = 'cd server && UPDATE_INTERFACE_INVENTORY=1 npx vitest run tests/unit/interface-inventory.test.ts'

describe('interface inventory', () => {
  const scan = scanRepositoryInterfaceCode()

  it('code never reads an implements list or INTERFACES around the accessor', () => {
    expect(scan.bypasses).toEqual([])
  })

  it('every reviewed copy of an implements list is still there', () => {
    const used = new Set(scan.readsAllowed)
    expect(Object.keys(IMPLEMENTS_READS).filter(k => !used.has(k))).toEqual([])
  })

  it('every interface name written in code is an interface', () => {
    const unknown = scan.sites.filter(s => s.interface !== VARIABLE_INTERFACE && !isInterfaceName(s.interface))
    expect(unknown).toEqual([])
  })

  it(`matches shared/core/interface-inventory.txt (${REGENERATE})`, () => {
    const facts = interfaceInventoryLines(INTERFACES, coreTypeDefinitions(), scan.sites)
    const golden = existsSync(GOLDEN) ? readFileSync(GOLDEN, 'utf-8') : ''
    const said = whatEachDoes(golden)
    const text = `${facts.map(f => (isCode(f) ? `${f}${NOTE}${said.get(f) ?? TODO}` : f)).join('\n')}\n`
    if (process.env.UPDATE_INTERFACE_INVENTORY) writeFileSync(GOLDEN, text)
    const recordedFacts = golden.split('\n').filter(Boolean).map(factOf)
    const now = new Set(facts)
    const recorded = new Set(recordedFacts)
    const added = facts.filter(l => !recorded.has(l)).map(l => `  + ${l}`)
    const removed = recordedFacts.filter(l => !now.has(l)).map(l => `  - ${l}`)
    if (added.length || removed.length || recordedFacts.join('\n') !== facts.join('\n')) {
      expect.fail([
        'What leans on the interfaces differs from shared/core/interface-inventory.txt.',
        ...(added.length ? ['In the code, not recorded:', ...added] : []),
        ...(removed.length ? ['Recorded, no longer in the code:', ...removed] : []),
        ...(!added.length && !removed.length ? ['(order or duplicate lines differ)'] : []),
        `If the change is intended, regenerate and review the diff: ${REGENERATE} — then say, after "${NOTE}", what each new code place does with the interface.`,
        'A change of a promise (field, option, final states) also needs the answer to "which companies\' types does it break?" in the PR (server/src/cli/interface-usage.ts).',
      ].join('\n'))
    }
    const undescribed = facts.filter(f => isCode(f) && !(said.get(f) ?? '').trim()).concat(facts.filter(f => said.get(f) === TODO))
    expect(undescribed, `Say what the code does with the interface at each place, after "${NOTE}" in shared/core/interface-inventory.txt`).toEqual([])
  })
})

describe('the code scan', () => {
  const sitesOf = (text: string, file = 'server/src/services/x.ts') => scanInterfaceCode(file, text)
  const names = (text: string) => sitesOf(text).sites.map(s => s.interface).sort()

  it('finds each way of naming an interface, once per name and place', () => {
    const r = sitesOf([
      "function a(def) { if (implementsInterface(def, 'request')) x(); if (implementsInterface(other, 'request')) y() }",
      'function b(def, link) { return implementsInterface(def, link.target) }',
      "function c() { return interfaceDef('counterpart')?.label }",
      'function d(v) { return isInterfaceName(v) }',
    ].join('\n'))
    expect(r.bypasses).toEqual([])
    expect(r.sites.map(s => `${s.interface} ${s.where}`).sort()).toEqual(['* b', '* d', 'counterpart c', 'request a'])
  })

  it('finds names declared in code: properties, conditions, links, strings quoted either way or not', () => {
    expect(names("query({ implements: 'bundle' })")).toEqual(['bundle'])
    expect(names("note({ implements: ['counterpart'] })")).toEqual(['counterpart'])
    expect(names("look({ implements: r.thing === 'x' ? ['bundle'] : undefined })")).toEqual(['bundle'])
    expect(names("const links = { owner: { interface: 'bundle', cardinality: 'one' } }")).toEqual(['bundle'])
    expect(names('const t = \'records_query（implements: "prepared"）で探す\'')).toEqual(['prepared'])
    expect(names('const t = "records_query（implements: \'prepared\'）で探す"')).toEqual(['prepared'])
    expect(names("const yaml = 'ui:\\n  peek: { implements: request, state_group: mine }'")).toEqual(['request'])
    expect(names("const yaml = 'links:\\n  x: { interface: outside_event }'")).toEqual(['outside_event'])
    // what a function inside the value compares is not a name
    expect(names("look({ implements: l.implements.filter((x): x is string => typeof x === 'string') })")).toEqual([])
  })

  it('flags every read of an implements list or the table outside the accessor and its reviewed copies', () => {
    const forms = [
      "def.implements.includes('request')",
      "types.get(t)?.definition.implements.some(i => i === 'bundle')",
      "(d.implements ?? []).includes('bundle')",
      "r.implements?.includes('counterpart')",
      "def['implements'].includes('request')",
      'const list = def.implements',
      "def.implements.filter(i => i === 'bundle').length > 0",
      'const { implements: claimed } = def',
      'INTERFACES[link.target]?.label',
      "RETIRED_INTERFACE_NAMES['request']",
    ]
    for (const form of forms) expect(sitesOf(`function f(def, d, r, types, t, link) { ${form} }`).bypasses.length, form).toBeGreaterThanOrEqual(1)
  })

  it('flags a literal interface name compared with where one is held — a retired name too', () => {
    const forms = [
      "l.target === 'counterpart'",
      "'work' !== link.target",
      "def.links.x.interface == 'prepared'",
      "switch (l.target) { case 'request': return 1 }",
      "link['target'] === 'actor'",
      "(l.target as string) === 'bundle'",
      "l.target.startsWith('artifact')",
    ]
    for (const form of forms) expect(sitesOf(`function f(def, l, link) { ${form} }`).bypasses, form).toHaveLength(1)
    // Link names, kinds and other words are not interface names held as a value.
    for (const form of ["l.name === 'counterpart'", "kind === 'counterpart'", "l.target === 'file'", "x.target === 'task'", 'implementsInterface(def, l.target)']) {
      expect(sitesOf(`function f(def, l, kind, x) { ${form} }`).bypasses, form).toEqual([])
    }
  })

  it('also through a copy of the claims, a fallback, a callback, a variable and the array side (agy review 12-14)', () => {
    // `typeImplements` (the app's copy of a type's claims) is read without the `implements` word, so it is
    // compared here; the other forms read a held name one step removed.
    const forms = [
      "item.typeImplements.includes('work')",
      "(item.typeImplements ?? []).includes('counterpart')",
      "(l.target || '') === 'request'",
      "def.links.x.interface.some(i => i === 'actor')",
      "item.typeImplements.some(i => i === 'prepared')",
      "item.typeImplements.find(function (i) { return i == 'artifact' })",
      "const t = l.target; if (t === 'counterpart') return 1",
      "const { target } = l; if (target === 'work') return 1",
      "['request', 'work'].includes(l.target)",
      "['actor'].indexOf(item.typeImplements[0]) >= 0",
      "(override ?? item.typeImplements).includes('request')",
    ]
    for (const form of forms) expect(sitesOf(`function f(def, l, item) { ${form} }`).bypasses, form).toHaveLength(1)
    for (const form of [
      "item.typeImplements.some(i => i === 'task')", "['file', 'task'].includes(l.target)", "const t = l.name; if (t === 'counterpart') return 1",
      "const t = l.target; if (other === 'work') return 1", "item.typeImplements.some(i => implementsInterface(def, i))",
    ]) {
      expect(sitesOf(`function f(def, l, item, other) { ${form} }`).bypasses, form).toEqual([])
    }
  })

  it('lets only the accessors read the table, and writing implements is no read', () => {
    expect(sitesOf('function interfaceNames() { return Object.keys(INTERFACES) }', 'shared/core/record-types.ts').bypasses).toEqual([])
    expect(sitesOf('function other() { return Object.keys(INTERFACES) }', 'shared/core/record-types.ts').bypasses).toHaveLength(1)
    expect(sitesOf('function interfaceNames() { return Object.keys(INTERFACES) }', 'shared/core/interface-usage.ts').bypasses).toHaveLength(1)
    expect(sitesOf("function f(q) { q.implements = 'bundle' }").bypasses).toEqual([])
  })
})
