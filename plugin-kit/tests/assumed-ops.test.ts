/** The demo-only operations (src/demo/assumed-ops.ts): refused wherever a demo did not bring them, and kept to the same gate. */
import { strict as assert } from 'node:assert'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { createBridgeHost } from '../../client/src/features/plugins/bridge-host'
import { BRIDGE_OPS, PLUGIN_BRIDGE_OPS, RUN_OPS } from '../src/contract'
import { ASSUMED_OPS, createAssumedOps } from '../src/demo/assumed-ops'
import { demoWorldFor } from '../src/demo/runs-for'
import { createFakeBridge } from '../src/fake-bridge'
import { loadPlugin } from '../src/load'

const KIT = resolve(import.meta.dirname, '..')
const DIR = join(KIT, 'sample-sales-desk', 'sample-sales-desk@0.1.0')
const DATA = join(KIT, 'sample-sales-desk', 'sample-sales-desk.sample.json')
const DEAL = 'deal-000001'

function desk() {
  const loaded = loadPlugin(DIR, DATA)
  const later: Array<() => void> = []
  const assumed = createAssumedOps(loaded.world, demoWorldFor(DIR, loaded)!, { now: () => '2026-12-21T06:21:00.000Z', later: fn => { later.push(fn) } })
  const bridge = createFakeBridge(loaded.world, { assumed })
  const call = async (op: string, args: unknown) => (await bridge.onFrameMessage({ id: 1, op, args })) as { ok: boolean; data?: Record<string, any>; error?: { code: string } }
  const version = async () => (await call('records.get', { recordId: DEAL })).data!.record.version as number
  return { loaded, assumed, call, version, land: () => { for (const f of later.splice(0)) f() } }
}

test('本物のアプリは、デモだけの操作をどれも断り、本体へ渡さない。約束にも入っていない', async () => {
  for (const op of Object.keys(ASSUMED_OPS)) {
    assert.ok(![...PLUGIN_BRIDGE_OPS, ...BRIDGE_OPS, ...Object.keys(RUN_OPS)].includes(op), op)
    let port: MessagePort | null = null
    const reached: string[] = []
    const host = createBridgeHost({ call: async o => { reached.push(o); return { ok: true, data: null } }, open: async () => ({ ok: true, data: null }) })
    host.handOver({ postMessage: (_m: unknown, _o: string, transfer: Transferable[]) => { port = transfer[0] as MessagePort } } as never)
    const answer = await new Promise<{ error?: { code: string } }>(done => { port!.onmessage = e => done(e.data); port!.postMessage({ id: 1, op, args: { recordId: DEAL } }) })
    assert.equal(answer.error?.code, 'UNKNOWN_OP', op)
    assert.deepEqual(reached, [])
    port!.close(); host.close()
    // Nor the kit's own bridge, without a demo that brings them.
    const plain = await createFakeBridge(loadPlugin(DIR, DATA).world).onFrameMessage({ id: 1, op, args: { recordId: DEAL } }) as { error?: { code: string } }
    assert.equal(plain.error?.code, 'UNKNOWN_OP', op)
  }
})

test('画面で直せるのは「自動でよい」欄だけ。読めない記録・渡していない欄は断る', async () => {
  const { call, version } = desk()
  assert.equal((await call('records.correct', { recordId: DEAL, field: 'budget', value: 'x', expectedVersion: await version() })).error?.code, 'NEEDS_APPROVAL')
  assert.equal((await call('records.correct', { recordId: 'deal-999999', field: 'amount', value: 1, expectedVersion: 0 })).error?.code, 'PLUGIN_BRIDGE_REFUSED')
  assert.equal((await call('records.history', { recordId: 'meeting-000001' })).error?.code, 'PLUGIN_BRIDGE_REFUSED')
  assert.equal((await call('records.correct', { recordId: DEAL, field: 'amount', value: 1_500_000, expectedVersion: 99 })).error?.code, 'VERSION_CONFLICT')
})

test('直した値は少し遅れて外に届き、戻せるのは最後の変更だけ', async () => {
  const { call, version, land, assumed } = desk()
  const held = () => assumed.outsideOf('deal')[0].rows.find(r => r.id === DEAL)!.fields.amount
  const ai = (await call('records.history', { recordId: DEAL })).data!.changes.find((c: any) => c.field === 'amount')
  assert.ok((await call('records.correct', { recordId: DEAL, field: 'amount', value: 1_500_000, expectedVersion: await version() })).ok)
  assert.deepEqual([held().value, held().writing], [1_800_000, true])
  land()
  assert.deepEqual([held().value, held().writing], [1_500_000, false])
  assert.equal((await call('records.undo', { changeId: ai.id })).error?.code, 'CHANGED_SINCE')
})

test('承認は画面の操作では決まらない: 状態だけが分かり、決めるとお願いした中身が書かれて「変わった」と伝わる', async () => {
  const { call, version, assumed } = desk()
  const from = (await call('changes.since', {})).data!.seq
  await call('approvals.request', { recordId: DEAL, operation: 'update_deal', input: { expectedVersion: await version(), fields: { amount: 1_230_000 } } })
  const waiting = (await call('approvals.status', { recordId: DEAL })).data!.approvals[0]
  assert.deepEqual([waiting.state, waiting.waitingFor], ['pending', ['高橋']])
  assert.ok(assumed.decide(waiting.id, 'approved'))
  assert.deepEqual((await call('changes.since', { after: from })).data!.recordIds, [DEAL])
  assert.equal((await call('approvals.status', { recordId: DEAL })).data!.approvals[0].state, 'approved')
  assert.equal((await call('records.get', { recordId: DEAL })).data!.record.fields.amount, 1_230_000)
})

test('つながった物は見出しだけ、文書は短い方の文を渡さない', async () => {
  const { call, assumed } = desk()
  assumed.make('proposal_together', DEAL)
  const linked = JSON.stringify((await call('records.linked', { recordId: DEAL })).data)
  assert.ok(linked.includes('みなと商事 2回目の商談') && !linked.includes('専務の森田'))
  assert.ok(!JSON.stringify((await call('documents.read', { recordId: DEAL })).data).includes('"short"'))
})
