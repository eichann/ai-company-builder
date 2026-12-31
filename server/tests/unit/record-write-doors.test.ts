/**
 * Every way a record's values are written (and every way they are sent outside), listed: each asks the type's `rules`
 * (services/record-engine/type-rules.ts), or says here why it need not. A new writing place, or one gone, fails until
 * it is listed. That each listed place does ask is tested by what it refuses: record-type-rules.test.ts (the engine)
 * and integration/plugin-operations.test.ts (what goes outside).
 */
import { readFileSync, readdirSync } from 'fs'
import { join, relative } from 'path'
import { describe, expect, it } from 'vitest'
import { coreTypeDefinitions, SERVICE_MADE_TYPES, SERVICE_OWNED_TYPES, SERVICE_RECEIPT_TYPES, SERVICE_TRANSITIONS } from '../../../shared/core/core-types'

const SRC = join(__dirname, '../../src')
const ENGINE = 'services/record-engine'
const PLUGINS = 'services/plugins'

/** The names a value is written or sent by, however they are reached (a call, or one handed on). */
const WRITES: Record<string, RegExp> = {
  writeState: /\.writeState\b/g,
  'writer.apply': /\b[Ww]riter\.apply\b/g,
  sendAndSettle: /\bsendAndSettle\(/g,
  sendNewRecord: /\bsendNewRecord\(/g,
  sql: /(?:UPDATE|INTO)\s+record_state\b/gi,
}
/** File, what it writes by → how many places, and whether they ask the rules (`asks`) or why not. */
const DOORS: Record<string, { places: number; asks: true | string }> = {
  [`${ENGINE}/act.ts writeState`]: { places: 1, asks: true },
  [`${ENGINE}/create.ts writeState`]: { places: 1, asks: true },
  [`${ENGINE}/chase.ts writeState`]: { places: 1, asks: 'core task only, and a core type has no rules (below): the row is made through create, which asks, and this adds chase_* alone' },
  [`${ENGINE}/undo.ts writeState`]: { places: 1, asks: true },
  [`${PLUGINS}/plugin-operations.ts sendAndSettle`]: { places: 1, asks: true },
  [`${PLUGINS}/plugin-operations.ts sendNewRecord`]: { places: 1, asks: 'sendNewRecord asks itself' },
  [`${PLUGINS}/plugin-operation-approvals.ts sendAndSettle`]: { places: 1, asks: true },
  [`${PLUGINS}/plugin-operation-approvals.ts sendNewRecord`]: { places: 1, asks: 'sendNewRecord asks itself' },
  [`${PLUGINS}/plugin-operation-undo.ts sendAndSettle`]: { places: 1, asks: true },
  [`${PLUGINS}/plugin-operation-sending.ts sendNewRecord`]: { places: 1, asks: true },
  [`${PLUGINS}/plugin-operation-sending.ts sendAndSettle`]: { places: 1, asks: 'the sending itself: each of its callers asked before' },
  [`${PLUGINS}/plugin-operation-sending.ts writer.apply`]: { places: 3, asks: 'the copy of a write the outside system already took: refusing it would leave the two apart' },
  [`${PLUGINS}/plugin-operation-undo.ts writer.apply`]: { places: 1, asks: 'the entry that a made thing was archived outside: no value changes' },
  [`${PLUGINS}/plugin-import.ts writer.apply`]: { places: 1, asks: 'a copy of what the outside system holds' },
  [`${ENGINE}/external-writer.ts writeState`]: { places: 2, asks: 'the copy itself, of what the outside system holds' },
  [`${ENGINE}/service-writer.ts writeState`]: { places: 2, asks: 'core types only, and a core type has no rules (below)' },
  [`${ENGINE}/migration-writer.ts writeState`]: { places: 1, asks: 'the operator moving records from an older type: what they hold is carried over, and a refusal would stop the move halfway' },
  [`${ENGINE}/file-links.ts writeState`]: { places: 1, asks: 'a link: the values stay' },
  [`${ENGINE}/record-links.ts writeState`]: { places: 1, asks: 'a link: the values stay' },
  [`${ENGINE}/make-private.ts writeState`]: { places: 2, asks: 'who sees it: the values stay' },
  [`${ENGINE}/share.ts writeState`]: { places: 3, asks: 'who sees it: the values stay' },
  'services/closed-type-gate.ts writeState': { places: 1, asks: 'the gate the calls above pass through' },
  'adapters/sqlite/records.ts sql': { places: 6, asks: 'the storage behind writeState, and the startup moves of core types' },
  'adapters/sqlite/record-contents.ts sql': { places: 1, asks: 'the same values stored in another form' },
}

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
  .flatMap(e => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []))
const code = (file: string) => readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

function found(): Record<string, number> {
  const out: Record<string, number> = {}
  for (const file of files(SRC)) {
    const text = code(file)
    for (const [name, re] of Object.entries(WRITES)) {
      const n = (text.match(re) ?? []).length
      if (n > 0) out[`${relative(SRC, file)} ${name}`] = n
    }
  }
  return out
}

describe('every way a record\'s values are written', () => {
  it('is listed, with whether it asks the type\'s rules and why not', () => {
    expect(found()).toEqual(Object.fromEntries(Object.entries(DOORS).map(([k, d]) => [k, d.places])))
  })

  it('asks in the file it is in, when it is listed as asking', () => {
    const asking = [...new Set(Object.entries(DOORS).filter(([, d]) => d.asks === true).map(([k]) => k.split(' ')[0]))]
    expect(asking.filter(f => !/\b(?:rulesRefusal|unmetRules)\(/.test(code(join(SRC, f))))).toEqual([])
  })

  it('a service writes core types only, and none of them has rules', () => {
    const core = coreTypeDefinitions()
    const written = [...SERVICE_OWNED_TYPES, ...SERVICE_RECEIPT_TYPES, ...SERVICE_MADE_TYPES, ...Object.keys(SERVICE_TRANSITIONS)]
    expect(written.filter(t => !core.some(c => c.name === t))).toEqual([])
    expect(core.filter(c => c.rules).map(c => c.name)).toEqual([])
  })
})
