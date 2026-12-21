/** An option or a state added in a newer version that a 業務の関数 leaves out (src/left-out-choices.ts): what is said for certain, what is asked, and what is not said. */
import { strict as assert } from 'node:assert'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { checkFolder } from '../src/checker'
import { SAMPLE_DIR } from '../src/create'
import type { PluginCompute, TypeDefinition } from '../src/contract'
import { leftOutChoices, versionBefore } from '../src/left-out-choices'
import { upgradeTest } from '../src/real/upgrade'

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

test('言い切れない表は「確かめてください」と分ける: 前から otherwise に任せた物がある・その欄を見ない行がある・前からの行もほかの入力を見る・同じ名前の欄がほかの型にもある（そちらも増えた時も）', () => {
  const after = dealWith({ options: ['d'] })
  const other = { note: { ...deal, name: 'note', fields: { confidence: deal.fields.confidence } } }
  for (const found of [
    said(table([eq('a'), eq('b')]), after),
    said(table([eq('a'), eq('b'), eq('c'), [{ input: 'amount', op: 'gt', value: 10 }]]), after),
    said(table([eq('a'), eq('b'), eq('c')]), { ...after, ...other }, {}, { ...dealWith({}), ...other }),
    // The other type grew too: still not known which one the table is for.
    said(table([eq('a'), eq('b'), eq('c')]), { ...after, note: { ...other.note, fields: { confidence: { ...deal.fields.confidence, options: ['a', 'b', 'c', 'e'] } } } }, {}, { ...dealWith({}), ...other }).filter(f => f.message.includes('型「deal」')),
    // Every earlier option's row also asks something of another input: they reach otherwise too.
    said(table(['a', 'b', 'c'].map(v => [...eq(v), { input: 'amount', op: 'gt' as const, value: 0 }])), after),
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

/** The sample beside its next version, which adds 確度 d and a table on 確度 with a row for each of a, b, c only. */
function sideBySide(): { root: string; before: string; after: string } {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-left-out-'))
  const before = join(root, basename(SAMPLE_DIR))
  const after = join(root, basename(SAMPLE_DIR).replace('@0.1.0', '@0.2.0'))
  cpSync(SAMPLE_DIR, before, { recursive: true })
  cpSync(SAMPLE_DIR, after, { recursive: true })
  const edit = (file: string, from: string, to: string) => {
    const text = readFileSync(join(after, file), 'utf8')
    assert.ok(text.includes(from), from)
    writeFileSync(join(after, file), text.replace(from, to))
  }
  edit('plugin.yaml', 'version: 0.1.0', 'version: 0.2.0')
  edit('plugin.yaml', 'compute:\n', `compute:
  weight:
    label: 見込みの割合
    input:
      confidence: { kind: text, label: 確度 }
    output:
      percent: { kind: number }
    table:
      rows:
        - when: { confidence: { eq: a } }
          then: { percent: 80 }
        - when: { confidence: { eq: b } }
          then: { percent: 50 }
        - when: { confidence: { eq: c } }
          then: { percent: 20 }
      otherwise: { percent: 0 }
`)
  edit('types/deal.md', 'options: [a, b, c]', 'options: [a, b, c, d]')
  edit('types/deal.md', 'version: 1', 'version: 2')
  return { root, before, after }
}

test('check は隣の前の版と比べ、言い切れる漏れは「確かめる」、読めない・開けない前の版はそう言う。最初の版には何も言わない', () => {
  const { root, before, after } = sideBySide()
  try {
    const of = (dir: string) => checkFolder(dir).findings.filter(f => f.rule === 'left-out-choice').map(f => `${f.severity} ${f.where}`)
    assert.deepEqual(of(after), ['warning plugin.yaml: compute.weight'])
    assert.deepEqual(of(before), [])
    writeFileSync(join(before, 'plugin.yaml'), 'id: [')
    assert.deepEqual(of(after), [`info ${basename(before)}`])
    // A folder it may not open is said the same way, not a stop of the whole check.
    chmodSync(before, 0o000)
    try { assert.deepEqual(of(after), [`info ${basename(before)}`]) } finally { chmodSync(before, 0o755) }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('upgrade-test は渡された2つの版で比べて言う（テスト会社を作る前、止まる変更があっても）', async () => {
  const { root, before, after } = sideBySide()
  try {
    // A removed action stops it before any company starts (no such fixture).
    const text = readFileSync(join(after, 'types/deal.md'), 'utf8')
    const removed = text.replace(/^ {2}set_confidence:.*\n/m, '')
    assert.notEqual(removed, text)
    writeFileSync(join(after, 'types/deal.md'), removed)
    const said: string[] = []
    assert.equal(await upgradeTest({ beforeDir: before, afterDir: after, fixturePath: '/nowhere.json', cases: [], say: (_m, t) => said.push(t) }), false)
    assert.match(said.join('\n'), /plugin\.yaml: compute\.weight: 表「見込みの割合」に、新しく足した.*選択肢 「d」 の行がありません/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
