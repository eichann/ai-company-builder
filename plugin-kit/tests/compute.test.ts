/**
 * The kit runs a plugin's 業務の関数 as the server will confirm it: the same QuickJS engine with nothing of the host,
 * stopped at its limits, the clock and random gone, the answer held to the declared output; the fake bridge gives a
 * function only the records its person reads, with the handed fields; the acceptance cases' compute steps are the
 * function's tests.
 */
import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { quickJsEngine, packageFunctions } from '../src/compute-engine'
import { runComputeSteps } from '../src/compute-cases'
import { createFakeBridge } from '../src/fake-bridge'
import { loadPlugin } from '../src/load'
import { SAMPLE_DATA, SAMPLE_DIR, createPlugin } from '../src/create'
import { parseCase } from '../src/real/cases'
import { runCompute, type ComputeEngine, type PluginCompute } from '../src/contract'

const LIST: PluginCompute = {
  label: '順番', reads: ['deal'], input: { skill: { kind: 'text', label: null } },
  output: { order: { kind: 'list', of: { deal: 'record', score: 'number', reason: 'text' } } },
  rule: { kind: 'function', file: 'functions/order.js' },
}
const ORDER = `function compute(input, rows) {
  const order = rows.deal.map(r => ({ deal: r.id, score: Object.keys(r.fields).length, reason: input.skill + ':' + r.title }))
  return { order: order.sort((a, b) => b.score - a.score || (a.deal < b.deal ? -1 : 1)) }
}`
const run = (source: string, c: PluginCompute = LIST, rows = { deal: [{ id: 'deal-1', title: 'A', state: 'open', fields: { x: 1 } }] }) =>
  runCompute(c, { skill: '営業' }, rows, source, quickJsEngine)

test('関数は宣言どおりの答えを、同じ値からはいつも同じに返す', async () => {
  const a = await run(ORDER)
  assert.deepEqual(a, { ok: true, answer: { order: [{ deal: 'deal-1', score: 1, reason: '営業:A' }] } })
  assert.deepEqual(await run(ORDER), a)
})

test('関数の中には外の物が何も無い（読み込み・通信・時刻・乱数・タイマー）', async () => {
  const probe = `function compute() {
    const names = ['require', 'process', 'fetch', 'Date', 'setTimeout', 'console', 'std', 'os', 'XMLHttpRequest', 'WebAssembly']
    return { order: [{ deal: 'deal-1', score: names.filter(n => typeof globalThis[n] !== 'undefined').length + (typeof Math.random === 'function' ? 100 : 0), reason: names.filter(n => typeof globalThis[n] !== 'undefined').join(',') }] }
  }`
  assert.deepEqual(await run(probe), { ok: true, answer: { order: [{ deal: 'deal-1', score: 0, reason: '' }] } })
  const usesClock = 'function compute() { return { order: [{ deal: "deal-1", score: Date.now(), reason: "" }] } }'
  const r = await run(usesClock)
  assert.equal(r.ok, false)
  assert.match((r as { message: string }).message, /^関数の中でエラーになりました: .*Date/)
})

test('終わらない関数・大きすぎる関数は止まり、何が起きたかを言う', async () => {
  const started = Date.now()
  assert.deepEqual(await run('function compute() { for (;;) {} }'), { ok: false, message: '関数が 1000 ミリ秒で終わりませんでした（繰り返しが終わらないか、計算が多すぎます）' })
  assert.ok(Date.now() - started < 15_000)
  assert.deepEqual(await run('function compute() { const f = n => f(n + 1) + 1; return f(0) }'), { ok: false, message: '関数の中でエラーになりました: Maximum call stack size exceeded' })
  // Memory on its own (a small limit, a long time): what the engine says, and how a run says it.
  assert.deepEqual(await quickJsEngine('const a = []; for (;;) a.push(new Array(1e5).fill(1))', { ms: 60_000, memoryBytes: 2 * 1024 * 1024, stackBytes: 256 * 1024 }),
    { ok: false, reason: 'memory', message: 'out of memory' })
  const full: ComputeEngine = async () => ({ ok: false, reason: 'memory', message: 'out of memory' })
  assert.deepEqual(await runCompute(LIST, {}, { deal: [] }, 'function compute() {}', full), { ok: false, message: '関数が使える大きさを超えました（並びや文字を作りすぎています）' })
})

test('答えは宣言した形だけ：渡していない記録の id・多い答え・形の違いは答えにならない', async () => {
  assert.deepEqual(await run('function compute() { return { order: [{ deal: "deal-999", score: 1, reason: "" }] } }'),
    { ok: false, message: '答えの「order」の 1 個目の「deal」は、渡された記録の id ではありません' })
  assert.deepEqual(await run('function compute() { return { order: [], secret: 1 } }'), { ok: false, message: '答えの「secret」は output にありません' })
  assert.deepEqual(await run('function compute() { return 1 }'), { ok: false, message: '答えは「名前: 値」の形で返してください' })
  assert.deepEqual(await run('function compute() { }'), { ok: false, message: '関数の答えが「名前: 値」の形ではありません（return { … } で返します）' })
  assert.deepEqual(await run('function other() { return {} }'), { ok: false, message: '関数の中でエラーになりました: function compute がありません' })
})

function withCompute(hands?: Record<string, unknown>) {
  const loaded = loadPlugin(SAMPLE_DIR, SAMPLE_DATA)
  loaded.world.manifest.compute = { order: LIST }
  if (loaded.world.manifest.ui) loaded.world.manifest.ui.bridge = 3
  if (hands) loaded.world.manifest.hands = hands as never
  loaded.check.pkg.functions['functions/order.js'] = ORDER
  return loaded
}

test('偽の橋は関数に、その人が今読める記録を、画面に渡している欄だけで渡す', async () => {
  const loaded = withCompute({ bridge: { deal: { fields: ['next_step'], create: null } } })
  const bridge = createFakeBridge(loaded.world, { runFunction: packageFunctions(loaded.check.pkg.functions) })
  const r = await bridge.call('compute.run', { name: 'order', input: { skill: '営業' } })
  assert.ok(r.ok, JSON.stringify(r))
  const order = (r.value.value as { answer: { order: Array<{ deal: string; score: number }> } }).answer.order
  const readable = loaded.world.all(loaded.world.memberOf(loaded.world.data.viewer)!, { type: 'deal' })
  assert.ok(readable.ok)
  assert.deepEqual(order.map(o => o.deal).sort(), readable.value.records.map(x => x.id).sort())
  // One handed field at most per record (next_step), whatever the record holds.
  assert.ok(order.every(o => o.score <= 1), JSON.stringify(order))
  // A type not handed to the screen is not given to a function either: the one refusal.
  const notHanded = withCompute({ bridge: { customer: {} } })
  const b2 = createFakeBridge(notHanded.world, { runFunction: packageFunctions(notHanded.check.pkg.functions) })
  const refused = await b2.call('compute.run', { name: 'order' })
  assert.equal(refused.ok ? null : refused.body.code, 'PLUGIN_BRIDGE_REFUSED')
})

test('受け入れのケースの compute の手順が、そのまま関数のテストになる（合う・合わないを言う）', async () => {
  const loaded = withCompute()
  const viewer = loaded.world.data.viewer
  const parsed = parseCase('acceptance/order.yaml', `name: 順番を出す
kind: example
steps:
  - { as: ${viewer}, compute: order, input: { skill: 営業 } }
  - { as: ${viewer}, compute: order, input: { skill: 1 }, expect: { status: 400, code: COMPUTE_INPUT } }
  - { as: ${viewer}, compute: order, expect: { answer: { order: [] } } }
`)
  assert.ok(parsed.ok, JSON.stringify(parsed))
  const results = await runComputeSteps(loaded, [parsed.value])
  assert.deepEqual(results.map(r => r.pass), [true, true, false])
  assert.match(results[2].problems[0], /^answer: \{"order":\[\]\} のはずが \{"order":\[/)
})

test('ケースの中で作る記録を使う compute の手順は、合っているとも違うとも言わず、動かしていないと言う', async () => {
  const loaded = withCompute()
  const viewer = loaded.world.data.viewer
  const parsed = parseCase('acceptance/made.yaml', `name: 作った記録で計算する
kind: example
steps:
  - { as: ${viewer}, screen: { op: records.create, args: { type: deal } }, save: 作った案件 }
  - { as: ${viewer}, compute: order, input: { skill: "{record:作った案件}" } }
  - { as: ${viewer}, compute: order, input: { skill: "{record:deal-000001}" } }
  - { as: ${viewer}, count: deal, save: 数 }
  - { as: ${viewer}, compute: order, input: { skill: "{record:数}" } }
`)
  assert.ok(parsed.ok, JSON.stringify(parsed))
  const results = await runComputeSteps(loaded, [parsed.value])
  assert.deepEqual(results.map(r => [r.step, r.pass, r.made]), [[2, false, ['作った案件']], [3, true, undefined], [5, false, undefined]])
})

test('見本から作るプラグインは、出ているアプリが読める橋の版で始まる（見本の業務の関数は見本に残る）', () => {
  const into = mkdtempSync(join(tmpdir(), 'acb-kit-create-'))
  try {
    const { dir } = createPlugin('my-sales', '試し', into)
    const yaml = readFileSync(join(dir, 'plugin.yaml'), 'utf8')
    assert.match(yaml, /^ {2}bridge: 1$/m)
    assert.doesNotMatch(yaml, /compute|discount_approval/)
    assert.match(readFileSync(join(SAMPLE_DIR, 'plugin.yaml'), 'utf8'), /discount_approval/)
  } finally {
    rmSync(into, { recursive: true, force: true })
  }
})
