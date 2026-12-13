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
import { INTERFACES } from '../../shared/core/record-types'
import { REPO_ROOT, scanInterfaceCode, scanRepositoryInterfaceCode } from '../helpers/interface-code-sites'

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

  it('every interface name written in code is an interface', () => {
    const unknown = scan.sites.filter(s => s.interface !== VARIABLE_INTERFACE && !Object.prototype.hasOwnProperty.call(INTERFACES, s.interface))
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

  it('finds each way of naming an interface, once per name and file', () => {
    const r = sitesOf([
      "if (implementsInterface(def, 'request')) a()",
      "if (implementsInterface(other, 'request')) b()",
      'const ok = implementsInterface(def, link.target)',
      "query({ implements: 'bundle' })",
      "note({ implements: ['counterpart'] })",
      'const words = \'records_query（implements: "prepared"）で探す\'',
    ].join('\n'))
    expect(r.bypasses).toEqual([])
    expect(r.sites.map(s => s.interface).sort()).toEqual(['*', 'bundle', 'counterpart', 'prepared', 'request'])
  })

  it('flags reading an implements list or INTERFACES directly', () => {
    const r = sitesOf([
      "def.implements.includes('request')",
      "types.get(t)?.definition.implements.some(i => i === 'bundle');",
      "(d.implements ?? []).includes('bundle')",
      "r.implements?.includes('counterpart')",
      'INTERFACES[link.target]?.label',
    ].join('\n'))
    expect(r.bypasses.map(b => b.split(' ')[0])).toEqual([
      'server/src/services/x.ts:1', 'server/src/services/x.ts:2', 'server/src/services/x.ts:3', 'server/src/services/x.ts:4', 'server/src/services/x.ts:5',
    ])
  })

  it('lets the two owners of the table read INTERFACES', () => {
    expect(sitesOf('const n = Object.keys(INTERFACES)', 'shared/core/interface-usage.ts').bypasses).toEqual([])
  })
})
