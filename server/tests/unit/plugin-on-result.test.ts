/**
 * `on_result` of a step (shared/core/plugin-flow-declaration.ts, plugin-package.ts): only results that say for sure what
 * happened, each with an action the person could press right then; all but `done` lead to where a person looks next.
 * Refused when the version is loaded.
 */
import { describe, expect, it } from 'vitest'
import { BROWSER_RESULTS } from '../../../shared/core/browser-result'
import { validatePluginPackage } from '../../../shared/core/plugins'

const STEP = `    for: { type: entry, state: to_register }
    start: person
    procedure: { default: steps/register.md }
    tools: [records]
    browser_skills: [course-entry]
    on_result: { done: registered, absent: look }
`
const plugin = (step: string) => `id: sample-courses
label: 講座の申し込み（見本）
version: 0.1.0
kind: official
contract: 2
types: [entry]
steps:
  tell:
    label: 知らせを書く
    for: { type: entry, state: registered }
    start: ai_turn
    procedure: { default: steps/register.md }
    tools: [records]
  register:
    label: サイトに申し込む
${step}`
const ENTRY = `---
label: 申し込み
version: 1
storage: server
fields:
  title: { label: 件名, kind: text, source: file }
  assignee: { label: 担当, kind: person, source: server }
  memo: { label: 受付番号, kind: text, source: server }
states: [to_register, registered, to_look, closed]
initial: to_register
final: [closed]
actions:
  registered: { label: 登録した, from: [to_register], to: registered, who: [assignee] }
  look: { label: 確かめに回す, from: [to_register], to: to_look, who: [assignee] }
  close: { label: 終わる, from: [to_register], to: closed, who: [assignee] }
---
# 申し込み
`
const RESULTS = 'on_result: { done: registered, absent: look }'
function errors(change: { step?: [string, string]; type?: [string, string]; also?: string } = {}): string {
  const step = change.step ? STEP.replace(...change.step) : STEP
  const type = change.type ? ENTRY.replace(...change.type) : ENTRY
  if (change.step) expect(step).not.toBe(STEP)
  if (change.type) expect(type).not.toBe(ENTRY)
  const r = validatePluginPackage({ manifest: `${plugin(step)}${change.also ?? ''}`, types: { entry: type }, steps: { 'steps/register.md': '# 申し込む\n' }, mapping: null, ui: [] })
  return r.ok ? '' : r.errors.join('\n')
}

describe('on_result', () => {
  it('is read as the step\'s, when each action is one the person could press then', () => {
    expect(errors()).toBe('')
  })
  it('only the results that say for sure what happened; the rest is the person\'s turn where the record stands', () => {
    const taken = BROWSER_RESULTS.filter(r => errors({ step: [RESULTS, `on_result: { ${r}: look }`] }) === '')
    expect([...taken].sort()).toEqual(['absent', 'done', 'partial', 'refused'])
    expect(errors({ step: [RESULTS, 'on_result: { unknown: look }'] })).toMatch(/「unknown」（分からない）は書けません/)
    expect(errors({ step: [RESULTS, 'on_result: { ok: look }'] })).toMatch(/「ok」という結果はありません/)
    expect(errors({ step: [RESULTS, 'on_result: registered'] })).toMatch(/「結果: 操作の名前」の形/)
  })
  it('only on a step a person starts from a state, with one site procedure', () => {
    expect(errors({ step: ['    browser_skills: [course-entry]\n', ''] })).toMatch(/browser_skills が1つだけ/)
    expect(errors({ step: ['[course-entry]', '[course-entry, course-look]'] })).toMatch(/browser_skills が1つだけ/)
    expect(errors({ step: ['start: person', 'start: ai_turn'] })).toMatch(/on_result は、for と start: person/)
  })
  it.each([
    ['another name', 'done: { label: 登録した, from: [to_register], to: registered, who: [assignee] }', /にない操作です/],
    ['asks a value', 'registered: { label: 登録した, from: [to_register], to: registered, who: [assignee], args: { memo: text } }', /メモや値が要る/],
    ['asks an approval', 'registered: { label: 登録した, from: [to_register], to: registered, who: [assignee], approval: prior }', /承認が要る操作/],
    ['is a person\'s decision', 'registered: { label: 登録した, from: [to_register], to: registered, who: [assignee], decision: true }', /人が決めた事として残る操作/],
    ['no person may', 'registered: { label: 登録した, from: [to_register], to: registered, who: [ai] }', /人が押せる操作ではありません/],
  ])('refuses an action that is not that press: %s', (_what, action, said) => {
    expect(errors({ type: ['registered: { label: 登録した, from: [to_register], to: registered, who: [assignee] }', action] })).toMatch(said)
  })
  it.each(['absent', 'partial', 'refused'])('%s leads to where a person looks: never to an AI\'s step, never to an end; done may', result => {
    expect(errors({ step: [RESULTS, `on_result: { ${result}: registered }`] })).toMatch(/AI の手順「tell」が自動で始まります/)
    expect(errors({ step: [RESULTS, `on_result: { ${result}: close }`] })).toMatch(/終わりの状態「closed」へは進められません/)
    expect(errors({ step: [RESULTS, 'on_result: { done: close }'] })).toBe('')
  })
  it.each(['absent', 'partial', 'refused'])('%s never leads to where an AI begins once all is settled either; done may, and another state may', result => {
    const type: [string, string] = ['  memo:', '  goes_with: { label: 一緒の申し込み, kind: record, target: entry, source: server }\n  memo:']
    const sums = (state: string) => ({ type, also: `  sum:
    label: まとめる
    when: { all_settled: { of: entry, by: goes_with, about: entry, state: ${state} } }
    start: ai_turn
    procedure: { default: steps/register.md }
    tools: [records]
    actions: [entry.look]
    creates: []
` })
    const lead = (r: string): [string, string] => [RESULTS, `on_result: { ${r}: look }`]
    expect(errors({ ...sums('to_look'), step: lead(result) })).toMatch(/AI の手順「sum」が自動で始まります/)
    expect(errors({ ...sums('to_look'), step: lead('done') })).toBe('')
    expect(errors({ ...sums('registered'), step: lead(result) })).toBe('')
  })
})
