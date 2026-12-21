/** An option or a state added in a newer version that a 業務の関数 leaves out (src/left-out-choices.ts): what is said for certain, what is asked, and what is not said. */
import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkFolder } from '../src/checker'
import { SAMPLE_DIR } from '../src/create'
import type { PluginCompute, TypeDefinition } from '../src/contract'
import { leftOutChoices, versionBefore } from '../src/left-out-choices'

const sample = checkFolder(SAMPLE_DIR)
const deal = sample.types.deal
/** The sample's deal (確度 a・b・c; open, after_meeting, won, lost) with more options or states. */
const dealWith = (o: { options?: string[]; states?: string[] }): Record<string, TypeDefinition> => ({
  deal: { ...deal, states: [...deal.states, ...(o.states ?? [])], fields: { ...deal.fields, confidence: { ...deal.fields.confidence, options: [...deal.fields.confidence.options!, ...(o.options ?? [])] } } },
})
type When = Extract<PluginCompute['rule'], { kind: 'table' }>['rows'][number]['when']
const table = (rows: When[], input = 'confidence'): Record<string, PluginCompute> => ({
  weight: { label: '見込みの割合', input: { [input]: { kind: 'text', label: null }, amount: { kind: 'number', label: null } }, reads: [], output: { percent: { kind: 'number' } }, rule: { kind: 'table', rows: rows.map(when => ({ when, then: { percent: 50 } })), otherwise: { percent: 0 } } },
})
const eq = (value: string, input = 'confidence') => [{ input, op: 'eq' as const, value }]
const said = (compute: Record<string, PluginCompute>, after: Record<string, TypeDefinition>, functions: Record<string, string> = {}, before = dealWith({})) =>
  leftOutChoices({ types: before }, { manifest: { ...sample.manifest!, compute }, types: after, functions })
const fn = (code: string, after = dealWith({ options: ['d'], states: ['on_hold'] })) =>
  said({ sum: { label: '合計', input: {}, reads: ['deal'], output: { total: { kind: 'number' } }, rule: { kind: 'function', file: 'functions/sum.js' } } }, after, { 'functions/sum.js': code })

test('前からの選択肢に全部行がある表に、足した選択肢の行がなければ、漏れていると言い切る', () => {
  const found = said(table([eq('a'), eq('b'), [{ input: 'confidence', op: 'in', value: ['c'] }]]), dealWith({ options: ['d'] }))
  assert.deepEqual(found.map(f => [f.certain, f.where]), [[true, 'plugin.yaml: compute.weight']])
  assert.match(found[0].message, /「確度」（confidence）の選択肢 「d」 の行がありません/)
})

test('言い切れない表は「確かめてください」と分ける: 前から otherwise に任せた物がある・その欄を見ない行がある・同じ名前の欄がほかの型にもある', () => {
  const after = dealWith({ options: ['d'] })
  const other = { note: { ...deal, name: 'note', fields: { confidence: deal.fields.confidence } } }
  for (const found of [
    said(table([eq('a'), eq('b')]), after),
    said(table([eq('a'), eq('b'), eq('c'), [{ input: 'amount', op: 'gt', value: 10 }]]), after),
    said(table([eq('a'), eq('b'), eq('c')]), { ...after, ...other }, {}, { ...dealWith({}), ...other }),
  ]) assert.deepEqual(found.map(f => [f.certain, f.message.startsWith('確かめてください')]), [[false, true]])
})

test('表について言わない: 足した物に行がある・何も足していない・名前の違う入力・別の値と比べる入力', () => {
  const all = [eq('a'), eq('b'), eq('c')]
  assert.deepEqual(said(table([...all, eq('d')]), dealWith({ options: ['d'] })), [])
  assert.deepEqual(said(table([eq('a'), eq('b'), [{ input: 'confidence', op: 'ne', value: 'a' }]]), dealWith({ options: ['d'] })), [])
  assert.deepEqual(said(table([eq('a')]), dealWith({})), [])
  assert.deepEqual(said(table(all.map(w => [{ ...w[0], input: 'rank' }]), 'rank'), dealWith({ options: ['d'] })), [])
  assert.deepEqual(said(table([eq('high'), eq('low')]), dealWith({ options: ['d'] })), [])
})

test('関数の中身は言い切らず、1つのファイルに1行で確かめてもらう', () => {
  const found = fn("const PERCENT = { a: 80, b: 50 }\nfunction compute(i, rows) { return rows.deal.filter(d => d.state !== 'lost').map(d => PERCENT[d.fields.confidence]) }")
  assert.deepEqual(found.map(f => [f.certain, f.where]), [[false, 'functions/sum.js']])
  assert.match(found[0].message, /^確かめてください: .*「d」、.*状態 「on_hold」 は出てきません/)
})

test('関数について言わない: 足した物の名前がある・前からの物も名指ししていない・注の中だけ・呼び出しの名前が状態と同じ・渡されていない型', () => {
  assert.deepEqual(fn("const P = { a: 80, b: 50 }\nP.d = 90\nconst sum = r => r.state !== 'lost' && r.state !== 'on_hold' && P[r.fields.confidence]"), [])
  assert.deepEqual(fn('const sum = r => [r.state, r.fields.confidence]'), [])
  assert.deepEqual(fn("// r.state === 'lost' は数えない\nconst sum = r => r.state"), [])
  const plan = { deal: { ...deal, states: ['set'] } }
  const file = { 'functions/sum.js': 'const sum = r => { map.set(r.id, r.state) }' }
  const compute = (reads: string[]): Record<string, PluginCompute> => ({ sum: { label: '合計', input: {}, reads, output: { total: { kind: 'number' } }, rule: { kind: 'function', file: 'functions/sum.js' } } })
  assert.deepEqual(said(compute(['deal']), { deal: { ...deal, states: ['set', 'closed'] } }, file, plan), [])
  assert.deepEqual(said(compute(['customer']), dealWith({ states: ['on_hold'] }), { 'functions/sum.js': "const sum = r => r.state === 'lost'" }), [])
})

test('前の版は、隣のフォルダのうち、同じ id で番号がすぐ下の物', () => {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-before-'))
  try {
    for (const d of ['sales@0.2.0', 'sales@0.9.0', 'sales@0.10.0', 'sales@0.11.0', 'other@0.9.9', 'notes']) mkdirSync(join(root, d))
    assert.equal(versionBefore(join(root, 'sales@0.10.0')), join(root, 'sales@0.9.0'))
    assert.equal(versionBefore(join(root, 'sales@0.2.0')), null)
    assert.equal(versionBefore(join(root, 'notes')), null)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
