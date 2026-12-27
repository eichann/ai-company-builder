/**
 * `on_sent` of a step (shared/core/plugin-flow-declaration.ts, plugin-package.ts): only an action the person could press
 * right then with nothing to fill in, on a step whose AI cannot move the record itself. Refused when the version is loaded.
 */
import { describe, expect, it } from 'vitest'
import { validatePluginPackage } from '../../../shared/core/plugins'

const plugin = (step: string) => `id: sample-thanks
label: お礼（見本）
version: 0.1.0
kind: official
contract: 2
types: [visit]
steps:
  thank:
    label: お礼を書く
${step}`
const STEP = `    for: { type: visit, state: to_thank }
    start: ai_turn
    procedure: { default: steps/thank.md }
    tools: [records, outbound_draft]
    actions: []
    sends: [{ slot: thanks, kind: mail }]
    on_sent: thanked
`
const VISIT = `---
label: 訪問
version: 1
storage: server
fields:
  title: { label: 件名, kind: text, source: file }
  assignee: { label: 担当, kind: person, source: server }
  memo: { label: メモ, kind: text, source: server }
states: [to_thank, thanked]
initial: to_thank
final: []
actions:
  thanked: { label: お礼を送った, from: [to_thank], to: thanked, who: [assignee, ai] }
  note: { label: メモする, who: [assignee, ai], args: { memo: text } }
---
# 訪問
`
const THANKED = 'thanked: { label: お礼を送った, from: [to_thank], to: thanked, who: [assignee, ai] }'
function errors(change: { step?: [string, string]; action?: string } = {}): string {
  const step = change.step ? STEP.replace(...change.step) : STEP
  const type = change.action ? VISIT.replace(THANKED, change.action) : VISIT
  expect(change.step ? step : type).not.toBe(change.step ? STEP : change.action ? VISIT : '')
  const r = validatePluginPackage({ manifest: plugin(step), types: { visit: type }, steps: { 'steps/thank.md': '# お礼\n' }, mapping: null, ui: [] })
  return r.ok ? '' : r.errors.join('\n')
}

describe('on_sent', () => {
  it('is read as the step\'s, when the action is one the person could press then', () => {
    expect(errors()).toBe('')
  })
  it('only beside one mail that is not optional, on a step the AI starts from a state', () => {
    expect(errors({ step: ['[{ slot: thanks, kind: mail }]', '[{ slot: thanks, kind: mail, optional: true }]'] })).toMatch(/省けないメール1つだけ/)
    expect(errors({ step: ['    sends: [{ slot: thanks, kind: mail }]\n', ''] })).toMatch(/省けないメール1つだけ/)
    expect(errors({ step: ['start: ai_turn', 'start: person'] })).toMatch(/on_sent は、for と start: ai_turn/)
  })
  it('never of a core type: the core finishes its own やること', () => {
    expect(errors({ step: ['{ type: visit, state: to_thank }', '{ type: task, state: todo }'] })).toMatch(/型「task」は、このプラグインの types の型ではありません/)
  })
  it.each([
    ['another name', 'done: { label: お礼を送った, from: [to_thank], to: thanked, who: [assignee] }', /にない操作です/],
    ['another state', 'thanked: { label: お礼を送った, from: [thanked], to: to_thank, who: [assignee] }', /「to_thank」から押せる操作ではありません/],
    ['moves nothing', 'thanked: { label: お礼を送った, from: [to_thank], who: [assignee], args: { memo: text } }', /次の状態へ動かす操作/],
    ['no person may', 'thanked: { label: お礼を送った, from: [to_thank], to: thanked, who: [ai] }', /人が押せる操作ではありません/],
    ['not on the record\'s screen', 'thanked: { label: お礼を送った, from: [to_thank], to: thanked, who: [assignee], via: [plugin] }', /記録の画面から押せない/],
    ['asks a note', 'thanked: { label: お礼を送った, from: [to_thank], to: thanked, who: [assignee], note: required }', /メモや値が要る/],
    ['asks a value', 'thanked: { label: お礼を送った, from: [to_thank], to: thanked, who: [assignee], args: { memo: text } }', /メモや値が要る/],
    ['asks an approval', 'thanked: { label: お礼を送った, from: [to_thank], to: thanked, who: [assignee], approval: prior }', /承認が要る操作/],
    ['is a person\'s decision', 'thanked: { label: お礼を送った, from: [to_thank], to: thanked, who: [assignee], decision: true }', /人が決めた事として残る操作/],
  ])('refuses an action that is not that press: %s', (_what, action, said) => {
    expect(errors({ action })).toMatch(said)
  })
  it('refuses a step whose AI could move the record before anything went: named, or by not saying `actions`', () => {
    expect(errors({ step: ['actions: []', 'actions: [visit.thanked]'] })).toMatch(/AI が、送る前に自分で記録を動かせます（thanked）/)
    expect(errors({ step: ['    actions: []\n', ''] })).toMatch(/AI が、送る前に自分で記録を動かせます（thanked）/)
    expect(errors({ step: ['actions: []', 'actions: [visit.note]'] })).toBe('')
  })
})
