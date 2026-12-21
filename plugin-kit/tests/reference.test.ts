/**
 * `acb-kit reference`: the list of what may be written follows the checks, and every key says what it means. The first
 * trial build had to open the core's source for the keys, the kinds and the tools of a step's AI.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pluginStepToolAccess } from '../../client/shared/ai-turn-steps/plugin'
import { ACTION_ACTORS, PLUGIN_STEP_TOOLS } from '../src/contract'
import { EXPECT_KEYS, STEP_ACTIONS } from '../src/real/cases'
import { CHECKS, PARTS, PLACES, keysAt, reference, renderReference, type Part } from '../src/reference'
import { REFERENCE_MEANINGS, STEP_TOOL_MEANINGS, WHO_MEANINGS } from '../src/reference-meanings'

const sorted = (l: Iterable<string>) => [...l].sort()

test('本体の check が許す項目には、どれも意味が1行ある（消えた項目の説明も残らない）', () => {
  for (const p of PLACES) assert.deepEqual(sorted(keysAt(p)), sorted(Object.keys(REFERENCE_MEANINGS[p.id])), p.title)
  assert.deepEqual(sorted(STEP_ACTIONS), sorted(Object.keys(REFERENCE_MEANINGS.case_step)))
  assert.deepEqual(sorted(EXPECT_KEYS), sorted(Object.keys(REFERENCE_MEANINGS.case_expect)))
  for (const w of ACTION_ACTORS) assert.ok(w in WHO_MEANINGS, w)
})

test('一覧の元の見本は、許される項目を全部使い、check に通る', () => {
  for (const [name, c] of Object.entries(CHECKS)) assert.deepEqual(c.run(c.example), [], name)
  for (const p of PLACES) {
    const used = p.at.flatMap(at => Object.keys(at.reduce<any>((d, k) => d[k], CHECKS[p.file].example)))
    // One entrance and one comparison stand for their siblings.
    if (p.id !== 'hands' && p.id !== 'compute_when') assert.deepEqual(keysAt(p).filter(k => !used.includes(k)), [], p.title)
  }
})

test('手順の道具の説明は、アプリが手順の AI に渡す道具と同じ', () => {
  assert.deepEqual(sorted(PLUGIN_STEP_TOOLS), sorted(Object.keys(STEP_TOOL_MEANINGS)))
  const named = Object.values(STEP_TOOL_MEANINGS).flatMap(t => t.tools)
  for (const [name, { tools }] of Object.entries(STEP_TOOL_MEANINGS)) {
    const access = pluginStepToolAccess({ pluginId: 'example-shop', tools: [name] }, 'order')
    const builtin = named.filter(t => access.builtinTools.includes(t))
    assert.deepEqual(sorted(new Set([...named.filter(t => access.allowsRecordTool(t)), ...builtin])), sorted(tools), name)
    assert.deepEqual(access.builtinTools.filter(t => !tools.includes(t)), [], name)
    assert.equal(access.allowsRecordTool('order__finish'), name === 'records', `${name}: 自分の型の操作`)
    assert.equal(access.allowsRecordTool('invoice__finish'), false, `${name}: ほかの型の操作`)
    assert.equal(access.allowsRecordTool('example-shop__create_deal'), name === 'plugin_operations', `${name}: つなぎ先の操作`)
  }
})

test('一覧は check の言葉で書き方を言い、要る項目に印をつける', () => {
  const key = (place: string, k: string) => reference().find(p => p.id === place)!.keys.find(x => x.key === k)!
  assert.match(key('field', 'kind').rule ?? '', /long_text \/ number/)
  assert.match(key('action', 'note').rule ?? '', /none \/ optional \/ required/)
  assert.equal(key('type', 'label').required, true)
  assert.equal(key('field', 'label').required, true)
  assert.equal(key('plugin', 'types').required, true)
  assert.equal(key('type', 'state_labels').required, false)
  for (const part of Object.keys(PARTS) as Part[]) assert.doesNotMatch(renderReference(part), /acb_probe|object Object|undefined|説明がまだありません/, part)
})
