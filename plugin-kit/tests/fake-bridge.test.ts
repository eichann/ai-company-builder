/**
 * The fake bridge's frame end: a message the app would refuse is refused with the app's code, an answer
 * reaches the frame in the app's shape, and every call is logged for the screen tests.
 */
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { createFakeBridge, frameAnswer } from '../src/fake-bridge'
import { loadPlugin } from '../src/load'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { createWorld } from '../src/world'
import { UNIQUE_NOT_SHOWN } from '../../shared/core/type-create'

const fresh = () => createFakeBridge(loadPlugin(SAMPLE_DIR, SAMPLE_DATA).world)

test('an op the bridge does not have comes back as UNKNOWN_OP', async () => {
  const b = fresh()
  const r = await b.onFrameMessage({ id: 1, op: 'records.delete', args: {} })
  assert.equal(r?.ok, false)
  assert.equal(r && !r.ok && r.error.code, 'UNKNOWN_OP')
  assert.equal(b.log[0].code, 'UNKNOWN_OP')
})

test('a malformed call (missing expectedVersion) is refused by the app before the gate', async () => {
  const r = await fresh().onFrameMessage({ id: 2, op: 'records.act', args: { recordId: 'deal-000001', action: 'set_next' } })
  assert.equal(r && !r.ok && r.error.code, 'BAD_REQUEST')
})

test('a type outside the plugin is the bridge\'s one refusal', async () => {
  const r = await fresh().onFrameMessage({ id: 3, op: 'records.query', args: { type: 'meeting' } })
  assert.equal(r && !r.ok && r.error.code, 'PLUGIN_BRIDGE_REFUSED')
})

test('a read reaches the frame as { ok, data } with the caller id', async () => {
  const r = await fresh().onFrameMessage({ id: 'q', op: 'records.get', args: { recordId: 'deal-000001' } })
  assert.equal(r?.id, 'q')
  assert.ok(r?.ok)
  assert.equal((r.data as { record: { id: string } }).record.id, 'deal-000001')
})

test('a business refusal keeps the engine code (not a contract error)', async () => {
  const b = fresh()
  b.viewAs('u-mori') // not the assignee, not a sales manager
  const r = await b.onFrameMessage({ id: 4, op: 'records.act', args: { recordId: 'deal-000001', action: 'win', expectedVersion: 1 } })
  assert.equal(r && !r.ok && r.error.code, 'NOT_ALLOWED')
})

test('a refusal without a code maps like the app: 404 → NOT_AVAILABLE, else HTTP_<status>', () => {
  assert.deepEqual(frameAnswer({ ok: false, kind: 'not-found', body: { error: 'x' } }), { ok: false, error: { code: 'NOT_AVAILABLE', message: 'x' } })
  assert.deepEqual(frameAnswer({ ok: false, kind: 'conflict', body: { error: 'y' } }), { ok: false, error: { code: 'HTTP_409', message: 'y' } })
})

test('同じ物がもうある、は画面に渡した欄の分だけ言い、もうある記録の番号は言わない（サーバーと同じ）', async () => {
  const { check, data, world } = loadPlugin(SAMPLE_DIR, SAMPLE_DATA)
  const deal = world.types.get('deal')!
  const unique = { one_purpose: { fields: ['purpose', 'next_step'], say: '同じ目的と次の一歩の案件は、もうあります' } }
  const bridgeWith = (fields: string[] | null) => {
    const manifest = { ...check.manifest!, hands: fields === null ? undefined : { bridge: { deal: { fields, create: null } } } }
    const records = data.records.map(r => (r.id === 'deal-000002' ? { ...r, fields: { ...r.fields, purpose: '受発注の手作業を減らす', next_step: '電話する' } } : r))
    const w = createWorld({ manifest: manifest as typeof check.manifest & object, data: { ...data, records }, types: new Map([...world.types, ['deal', { ...deal, unique }]]) })
    return createFakeBridge(w)
  }
  const ask = (b: ReturnType<typeof createFakeBridge>) => b.onFrameMessage({ id: 1, op: 'records.act', args: { recordId: 'deal-000001', action: 'set_next', expectedVersion: 1, args: { next_step: '電話する' } } })
  // deal-000002 holds deal-000001's purpose and the next step deal-000001 is about to take.
  for (const [fields, says] of [[null, '同じ目的と次の一歩の案件は、もうあります'], [['next_step', 'purpose', 'assignee'], '同じ目的と次の一歩の案件は、もうあります'], [['next_step', 'assignee'], UNIQUE_NOT_SHOWN]] as const) {
    const b = bridgeWith(fields === null ? null : [...fields])
    const r = await ask(b)
    assert.ok(r && !r.ok, JSON.stringify(r))
    assert.equal(r.error.code, 'DUPLICATE_RECORD')
    assert.equal(r.error.message, says)
  }
})
