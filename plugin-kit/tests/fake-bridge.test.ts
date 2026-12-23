/**
 * The fake bridge's frame end: a message the app would refuse is refused with the app's code, an answer
 * reaches the frame in the app's shape, and every call is logged for the screen tests.
 */
import { strict as assert } from 'node:assert'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createFakeBridge, frameAnswer } from '../src/fake-bridge'
import { loadPlugin } from '../src/load'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { createWorld } from '../src/world'
import { UNIQUE_NOT_SHOWN } from '../../shared/core/type-create'
import { RULES_NOT_SHOWN } from '../../shared/core/type-rules'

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

test('決まりに当たらない、は画面に渡した欄だけで読める決まりの分だけ言う（ほかは「出ていない欄にも決まりがあります」。サーバーと同じ）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-rules-'))
  try {
    cpSync(SAMPLE_DIR, join(root, 'sample-corporate-sales@0.1.0'), { recursive: true })
    const type = join(root, 'sample-corporate-sales@0.1.0', 'types', 'deal.md')
    writeFileSync(type, readFileSync(type, 'utf8').replace('actions:\n', 'rules:\n  sure_needs_date: { when: { confidence: a }, need: { close_date: { filled: true } }, say: 確度を A にするには、受注予定日を入れてください }\nactions:\n'))
    const { check, data, world } = loadPlugin(join(root, 'sample-corporate-sales@0.1.0'), SAMPLE_DATA)
    const bridgeWith = (fields: string[]) => createFakeBridge(createWorld({ manifest: { ...check.manifest!, hands: { bridge: { deal: { fields, create: null } } } } as typeof check.manifest & object, data, types: world.types }))
    const ask = (b: ReturnType<typeof createFakeBridge>) => b.onFrameMessage({ id: 1, op: 'records.act', args: { recordId: 'deal-000001', action: 'set_confidence', expectedVersion: 1, args: { confidence: 'a' } } })
    const shown = await ask(bridgeWith(['confidence', 'close_date', 'assignee']))
    assert.ok(shown && !shown.ok && shown.error.code === 'RULE_NOT_MET', JSON.stringify(shown))
    assert.match(shown.error.message, /受注予定日を入れてください/)
    const hidden = await ask(bridgeWith(['confidence', 'assignee']))
    assert.ok(hidden && !hidden.ok && hidden.error.code === 'RULE_NOT_MET', JSON.stringify(hidden))
    assert.equal(hidden.error.message, RULES_NOT_SHOWN)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('決まりが OK を求める変更は、画面からお願いでき（#1511）、名指しの人が OK を押した時に1回だけ書かれる。先に変わったお願いは何も書かない', async () => {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-ok-'))
  try {
    cpSync(SAMPLE_DIR, join(root, 'sample-corporate-sales@0.1.0'), { recursive: true })
    const type = join(root, 'sample-corporate-sales@0.1.0', 'types', 'deal.md')
    writeFileSync(type, readFileSync(type, 'utf8').replace('actions:\n', 'rules:\n  a_needs_ok: { when: { confidence: a }, ok_by: role:sales_manager, say: 確度を A にするには、営業の責任者の OK が要ります }\nactions:\n'))
    const { check, data, world } = loadPlugin(join(root, 'sample-corporate-sales@0.1.0'), SAMPLE_DATA)
    const manifest = { ...check.manifest!, ui: { ...check.manifest!.ui!, bridge: 4 } } as typeof check.manifest & object
    const w = createWorld({ manifest, data, types: world.types })
    const b = createFakeBridge(w)
    const call = (op: string, args: Record<string, unknown>) => b.onFrameMessage({ id: 1, op, args })
    const deal = async () => ((await call('records.get', { recordId: 'deal-000001' })) as { data: { record: { fields: { confidence: string }; version: number } } }).data.record
    const input = { expectedVersion: 1, args: { confidence: 'a' } }

    const refused = await call('records.act', { recordId: 'deal-000001', action: 'set_confidence', ...input })
    assert.ok(refused && !refused.ok && refused.error.code === 'RULE_NOT_MET', JSON.stringify(refused))
    // ok_needed plans on the record as it is now: the screen's version is not needed, and nothing changing needs no OK.
    const needed = await call('records.ok_needed', { recordId: 'deal-000001', action: 'set_confidence', input: { args: { confidence: 'a' } } })
    assert.deepEqual((await call('records.ok_needed', { recordId: 'deal-000001', action: 'set_confidence', input: { args: { confidence: 'b' } } }) as { data: unknown }).data, { oks: [], more: false })
    assert.deepEqual(needed && needed.ok && needed.data, { oks: [{ rule: 'a_needs_ok', label: check.manifest!.roles.sales_manager.label, say: '確度を A にするには、営業の責任者の OK が要ります' }], more: false })
    const asked = await call('records.request_ok', { recordId: 'deal-000001', action: 'set_confidence', input })
    assert.ok(asked && asked.ok, JSON.stringify(asked))
    const { approval, existing } = asked.data as { approval: { id: string }; existing: boolean }
    assert.equal(existing, false)
    const again = await call('records.request_ok', { recordId: 'deal-000001', action: 'set_confidence', input })
    assert.deepEqual(again && again.ok && again.data, { outcome: 'approval-requested', approval, existing: true })
    assert.equal((await deal()).fields.confidence, 'b') // asking writes nothing
    assert.deepEqual((await call('records.ok_status', { approvalId: approval.id }))?.ok && (await call('records.ok_status', { approvalId: approval.id }) as { data: unknown }).data, { state: 'pending' })

    assert.ok((await b.approveOk(approval.id)).ok)
    assert.equal((await deal()).fields.confidence, 'a')
    assert.deepEqual((await call('records.ok_status', { approvalId: approval.id }) as { data: unknown }).data, { state: 'approved' })
    assert.equal((await b.approveOk(approval.id)).ok, false) // one request, one write

    // A change with no OK to ask is refused as a request; a request the record moved past is stale and writes nothing.
    const none = await call('records.request_ok', { recordId: 'deal-000001', action: 'set_confidence', input: { expectedVersion: (await deal()).version, args: { confidence: 'c' } } })
    assert.equal(none && !none.ok && none.error.code, 'OK_NOT_NEEDED')
    await call('records.act', { recordId: 'deal-000001', action: 'set_confidence', expectedVersion: (await deal()).version, args: { confidence: 'b' } })
    const late = await call('records.request_ok', { recordId: 'deal-000001', action: 'set_confidence', input: { expectedVersion: (await deal()).version, args: { confidence: 'a' } } })
    const lateId = ((late as { data: { approval: { id: string } } }).data).approval.id
    await call('records.act', { recordId: 'deal-000001', action: 'set_confidence', expectedVersion: (await deal()).version, args: { confidence: 'c' } })
    assert.equal((await b.approveOk(lateId)).ok, false)
    assert.equal((await deal()).fields.confidence, 'c')
    assert.deepEqual((await call('records.ok_status', { approvalId: lateId }) as { data: unknown }).data, { state: 'stale' })
  } finally { rmSync(root, { recursive: true, force: true }) }
})
