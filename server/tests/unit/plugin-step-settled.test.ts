/**
 * How a step that starts once all that belongs to a record is over is declared (`when: { all_settled: { of, by, about, state } }`)
 * and what it is ended by at once (services/plugins/step-settled.ts). Guards (each mutation-checked):
 * - what could never start, or would write or read elsewhere than its record and what belongs to it, is refused where it is written;
 * - the field that says which record each belongs to is not changed once made;
 * - the entry to a state is found through a change taken back, and one a type's change made is none.
 */
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { isArrivalStep, isSettledStep, isStateStep, isTriggeredStep, validatePluginPackage } from '../../../shared/core/plugins'
import { MIGRATION_ACTOR } from '../../../shared/core/core-types'
import { doneByHand, type LedgerEntry } from '../../../shared/core/record-ledger'
import { enteredAt } from '../../src/services/plugins/step-settled'

const DIR = join(__dirname, '../fixtures/plugins-settled/settled-quotes')
const read = (...p: string[]) => readFileSync(join(DIR, ...p), 'utf8')
type Edit = [file: 'plugin' | 'request' | 'quote', from: string, to: string]
function check(...edits: Edit[]) {
  const files = { plugin: read('plugin.yaml'), request: read('types', 'request.md'), quote: read('types', 'quote.md') }
  for (const [file, from, to] of edits) {
    if (!files[file].includes(from)) throw new Error(`not in ${file}: ${from}`)
    files[file] = files[file].replaceAll(from, to)
  }
  return validatePluginPackage({
    manifest: files.plugin, types: { request: files.request, quote: files.quote }, mapping: null, ui: [],
    steps: Object.fromEntries(readdirSync(join(DIR, 'steps')).map(f => [`steps/${f}`, read('steps', f)])),
  })
}
const errors = (...edits: Edit[]) => { const r = check(...edits); return r.ok ? '' : r.errors.join('\n') }

describe('as declared', () => {
  it('is a step of its record\'s assignee: no job, no turn of a state', () => {
    const r = check()
    if (!r.ok) throw new Error(r.errors.join('\n'))
    const step = r.value.manifest.steps.compare
    expect(step.when).toEqual({ kind: 'all_settled', of: 'quote', by: 'request', about: 'request', state: 'collecting' })
    expect([isSettledStep(step), isArrivalStep(step), isTriggeredStep(step), isStateStep(step)]).toEqual([true, true, false, false])
  })

  const WHEN = '{ all_settled: { of: quote, by: request, about: request, state: collecting } }'
  for (const [what, edit, said] of [
    ['another shape', ['plugin', WHEN, '{ all_settled: quote }'], 'の形で書いてください'],
    ['a word it does not know', ['plugin', 'state: collecting }', 'state: collecting, after: 3d }'], 'after'],
    ['the record and its state beside it', ['plugin', WHEN, '{ all_settled: { of: quote, by: request }, about: request, state: collecting }'], '知らない項目「about」'],
    ['a type that is not the plugin\'s', ['plugin', 'of: quote,', 'of: task,'], 'of（数える記録の型）'],
    ['`missed`', ['plugin', '    start: ai_turn', '    missed: skip\n    start: ai_turn'], 'missed は、全部そろったら始まる手順には書けません'],
    ['a field that does not point at the record', ['plugin', 'by: request,', 'by: amount,'], '親を指す欄「amount」'],
    ['a field an action changes later', ['quote', 'to: received, who: [anyone] }', 'to: received, who: [anyone], args: { request: record } }'], '作る時にだけ決めてください'],
    ['nothing that ends', ['quote', 'final: [received, declined, given_up]', 'final: []'], 'いつまでも「全部済んだ」になりません'],
    ['a state there is not', ['plugin', 'state: collecting }', 'state: gathering }'], '状態「gathering」'],
    ['a state that is the end', ['plugin', 'state: collecting }', 'state: done }'], '終わりの状態です'],
    ['nobody\'s record', ['request', 'assignee', 'keeper'], 'だれの AI の番にもなりません'],
    ['nothing written', ['plugin', 'actions: [request.write_comparison]', 'actions: []'], 'まとめた結果を親の記録に残す操作'],
    ['a write elsewhere', ['plugin', 'actions: [request.write_comparison]', 'actions: [request.write_comparison, quote.reopen]'], '書けるのは親の記録（request）だけです'],
    ['something made', ['plugin', 'creates: []', 'creates: [quote]'], '新しい記録を作れません'],
    ['a draft to send', ['plugin', 'tools: [records]', 'tools: [records, outbound_draft]'], 'tools は records だけです'],
  ] as Array<[string, Edit, string]>) it(`${what}: refused`, () => expect(errors(edit)).toContain(said))
})

describe('the entry to a state', () => {
  const entry = (version: number, fromState: string | null, toState: string, more: Partial<LedgerEntry> = {}) => ({ version, fromState, toState, at: `t${version}`, actorId: 'u', reversesVersion: null, ...more }) as LedgerEntry
  const moved = [entry(1, null, 'preparing'), entry(2, 'preparing', 'collecting'), entry(3, 'collecting', 'collecting')]
  it('the last time an action moved it there, whatever was changed since', () => {
    expect([enteredAt(moved, 'collecting'), enteredAt(moved, 'preparing'), enteredAt([], 'collecting')]).toEqual([{ version: 2, at: 't2' }, null, null])
    expect(enteredAt([...moved, entry(4, 'collecting', 'preparing'), entry(5, 'preparing', 'collecting')], 'collecting')?.version).toBe(5)
  })
  it('a change taken back leads to the time before it, also twice over', () => {
    const back = [...moved, entry(4, 'collecting', 'preparing'), entry(5, 'preparing', 'collecting', { reversesVersion: 4 })]
    expect(enteredAt(back, 'collecting')?.version).toBe(2)
    expect(enteredAt([...back, entry(6, 'collecting', 'choosing'), entry(7, 'choosing', 'collecting', { reversesVersion: 6 })], 'collecting')?.version).toBe(2)
  })
  it('made there by a change of its type: none', () => {
    expect(enteredAt([entry(1, null, 'collecting', { actorId: MIGRATION_ACTOR.id })], 'collecting')).toBeNull()
    expect(enteredAt([entry(1, null, 'collecting')], 'collecting')?.version).toBe(1)
  })
})

describe('done by a person since it came to wait', () => {
  const by = (version: number, more: Partial<LedgerEntry> = {}) => ({ version, action: 'write_comparison', actorKind: 'human', reversesVersion: null, ...more }) as LedgerEntry
  for (const [what, ledger, is] of [
    ['one of the step\'s actions, after it', [by(3)], true],
    ['before it came to wait', [by(2)], false],
    ['another action', [by(3, { action: 'rename' })], false],
    ['taken back', [by(3), by(4, { action: 'undo', reversesVersion: 3 })], false],
    ['taken back, and done again', [by(3), by(4, { action: 'undo', reversesVersion: 3 }), by(5)], true],
    ['by the step\'s own run', [by(3, { actorKind: 'ai', runId: 'run-1' })], false],
    ['by their AI, asked in a consultation', [by(3, { actorKind: 'ai', askedBy: 'u' })], true],
  ] as Array<[string, LedgerEntry[], boolean]>) it(`${what}: ${is}`, () => expect(doneByHand(ledger, 2, ['request.write_comparison'])).toBe(is))
})
