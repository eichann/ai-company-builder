/**
 * What a screen may call is three lists, each from its contract (design 「FDE の流れ全体」 2-2): the server's (the
 * operation contract's ops of the `bridge` surface), the app's own (`BRIDGE_LOCAL_OPS`) and the run's (`RUN_OPS`).
 * The fake bridge writes none of them by hand: an op the contract gains and the fake does not answer fails here, and
 * an op on none of the lists is refused as the app and the server refuse it.
 */
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { BRIDGE_LOCAL_OPS, PLUGIN_BRIDGE_OPS, RUN_OPS } from '../src/contract'
import { createFakeBridge, opListOf } from '../src/fake-bridge'
import { createConsultChannel } from '../src/demo-consult'
import { createRunPlayer } from '../src/run-player'
import { loadPlugin } from '../src/load'

const KIT = resolve(import.meta.dirname, '..')
const CONTRACT = JSON.parse(readFileSync(join(KIT, '..', 'shared', 'types', 'operations-contract.json'), 'utf8')) as { operations: Array<{ name: string; surfaces: string[] }> }
const DIR = join(KIT, 'sample-show', 'sample-show-making@0.1.0')
const DATA = join(KIT, 'sample-show', 'sample-show-making.sample.json')

test('偽の橋が答えるサーバーの操作は、口の約束で画面（bridge）から呼べる操作とちょうど同じ（電話だけ・AI だけの操作は入れない）', () => {
  const fromContract = CONTRACT.operations.filter(o => o.surfaces.includes('bridge')).map(o => o.name).sort()
  assert.deepEqual([...PLUGIN_BRIDGE_OPS].sort(), fromContract)
  for (const o of CONTRACT.operations.filter(op => !op.surfaces.includes('bridge'))) assert.equal(opListOf(o.name), null, `${o.name} is not a screen's`)
})

test('どの操作も、どの一覧の物か1つに決まる（サーバー・アプリ・回。ACB に入った回の操作は、持ち主の一覧の物）', () => {
  for (const op of PLUGIN_BRIDGE_OPS) assert.equal(opListOf(op), 'server', op)
  for (const op of BRIDGE_LOCAL_OPS) assert.equal(opListOf(op), 'app', op)
  for (const op of Object.keys(RUN_OPS)) assert.ok(opListOf(op) !== null, op)
  // A run op ACB already has is on its owner's list too: the server's for `where: server`, the app's for `where: core`.
  for (const [op, o] of Object.entries(RUN_OPS)) {
    if ((PLUGIN_BRIDGE_OPS as readonly string[]).includes(op)) assert.equal(o.where, 'server', op)
    if ((BRIDGE_LOCAL_OPS as readonly string[]).includes(op)) assert.equal(o.where, 'core', op)
  }
  assert.equal(opListOf('records.forget'), null)
})

function bridgeWith(attached: boolean) {
  const { world } = loadPlugin(DIR, DATA)
  const runs = createRunPlayer([], { now: () => Date.now(), act: async () => null })
  const consult = createConsultChannel({ now: () => Date.now() })
  const bridge = createFakeBridge(world, attached ? { runs, consult } : {})
  let id = 0
  return async (op: string, args: Record<string, unknown> = {}) => (await bridge.onFrameMessage({ id: ++id, op, args }))!
}

test('一覧に無い操作は、実行のときにも「知らない操作」で断る（デモの中だけで演じる操作は無い）', async () => {
  const call = await bridgeWith(true)
  for (const op of ['records.forget', 'records.linked.more', 'outside.open', 'ui.later']) {
    const r = await call(op, { recordId: 'episode-000001' })
    assert.equal(r.ok ? 'ok' : r.error.code, 'UNKNOWN_OP', op)
  }
})

test('回の操作は、再生の道具（回の再生・相談）が付いた時だけ答え、無ければアプリと同じく「知らない操作」', async () => {
  const bare = await bridgeWith(false)
  const withPlayer = await bridgeWith(true)
  const args: Record<string, Record<string, unknown>> = {
    'runs.start': { recordId: 'episode-000001', step: 'topic_pick', requestId: 'req-00000001' },
    'runs.list': { recordId: 'episode-000001' },
    'runs.events': { runId: 'run-0001', after: 0, version: 1 },
    'runs.answer': { runId: 'run-0001', waitId: 'wait-0001', text: 'はい' },
    'runs.stop': { runId: 'run-0001' },
    'ui.confirm': { runId: 'run-0001', waitId: 'wait-0001' },
    'runs.open': { runId: 'run-0001' },
    'consult.events': { after: 0, version: 2 },
    'screen.context': { recordId: 'episode-000001' },
  }
  for (const op of Object.keys(RUN_OPS)) {
    assert.ok(args[op], `a case for ${op}: a new run op needs its answer in the fake bridge and a line here`)
    const r = await bare(op, args[op])
    assert.equal(r.ok ? 'ok' : r.error.code, 'UNKNOWN_OP', `${op} without a player`)
    const s = await withPlayer(op, args[op])
    assert.notEqual(s.ok ? 'ok' : s.error.code, 'UNKNOWN_OP', `${op} with a player`)
  }
})
