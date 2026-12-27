/**
 * The fake bridge's frame end: a message the app would refuse is refused with the app's code, an answer
 * reaches the frame in the app's shape, and every call is logged for the screen tests.
 */
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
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

    // Opened again, the screen still learns that it waits, for whom, and for which action.
    const standing = async () => ((await call('approvals.status', { recordId: 'deal-000001' })) as { data: { approvals: Array<{ id: string; operation: string; state: string; waitingFor: string[]; outdated?: true; byName?: string; at?: string }> } }).data.approvals
    const [waits] = await standing()
    assert.deepEqual([waits.id, waits.operation, waits.state, waits.outdated], [approval.id, 'set_confidence', 'pending', undefined])
    assert.equal(waits.waitingFor.length > 0, true)

    assert.ok((await b.approveOk(approval.id)).ok)
    // Who gave it and when, as the app tells the screen (approvals.ts `onRecord`).
    const [given] = await standing()
    assert.deepEqual([given.state, given.waitingFor, given.byName, typeof given.at], ['approved', [], waits.waitingFor[0], 'string'])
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
    assert.equal((await standing()).find(l => l.id === lateId)?.outdated, true)
    assert.equal((await b.approveOk(lateId)).ok, false)
    assert.equal((await deal()).fields.confidence, 'c')
    assert.deepEqual((await call('records.ok_status', { approvalId: lateId }) as { data: unknown }).data, { state: 'stale' })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('頼んだ本人は OK を出せない決まり（other:）は、下見でも本体と同じ: 本人は選ばれず、押しても断られ、ほかの人なら書かれる', async () => {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-other-'))
  try {
    const at = join(root, 'sample-corporate-sales@0.1.0')
    cpSync(SAMPLE_DIR, at, { recursive: true })
    const type = join(at, 'types', 'deal.md')
    writeFileSync(type, readFileSync(type, 'utf8').replace('actions:\n', 'rules:\n  a_needs_ok: { when: { confidence: a }, ok_by: other:role:sales_manager, say: 頼んだ本人のほかの責任者の OK が要ります }\nactions:\n'))
    const { check, data, world } = loadPlugin(at, SAMPLE_DATA)
    const manifest = { ...check.manifest!, ui: { ...check.manifest!.ui!, bridge: 4 } } as typeof check.manifest & object
    const assignee = world.record('deal-000001')!.fields!.assignee as string
    const [admin, second] = [data.people.find(p => p.role === 'owner' || p.role === 'admin')!.id, data.people.find(p => p.role === 'member' && p.id !== assignee)!.id]
    const ask = async (managers: string[]) => {
      const w = createWorld({ manifest, data: { ...data, roles: { ...data.roles, sales_manager: managers } }, types: world.types })
      const b = createFakeBridge(w)
      b.viewAs(assignee)
      const r = await b.onFrameMessage({ id: 1, op: 'records.request_ok', args: { recordId: 'deal-000001', action: 'set_confidence', input: { expectedVersion: 1, args: { confidence: 'a' } } } })
      assert.ok(r && r.ok, JSON.stringify(r))
      const [line] = ((await b.onFrameMessage({ id: 2, op: 'approvals.status', args: { recordId: 'deal-000001' } })) as { data: { approvals: Array<{ id: string; waitingFor: string[] }> } }).data.approvals
      return { b, w, line }
    }
    const name = (id: string) => data.people.find(p => p.id === id)!.name
    const { b, w, line } = await ask([assignee, second])
    assert.deepEqual(line.waitingFor, [name(second)])
    const own = await b.approveOk(line.id, assignee)
    assert.ok(!own.ok && own.body.code === 'NOT_APPROVER' && own.body.error === `自分の分には OK を出せません。${name(second)}さんに頼んでください。`, JSON.stringify(own))
    assert.notEqual(w.record('deal-000001')!.fields!.confidence, 'a')
    assert.ok((await b.approveOk(line.id, second)).ok)
    assert.equal(w.record('deal-000001')!.fields!.confidence, 'a')
    // The only holder is the asker: an owner / admin is asked.
    assert.deepEqual((await ask([assignee])).line.waitingFor, [name(admin)])
    // Without `other:`, the only one who may is the asker, and the kit's own press is theirs.
    writeFileSync(type, readFileSync(type, 'utf8').replace('ok_by: other:role:sales_manager', 'ok_by: role:sales_manager'))
    const plain = loadPlugin(at, SAMPLE_DATA)
    const alone = createFakeBridge(createWorld({ manifest, data: { ...data, people: data.people.filter(p => p.id === assignee || p.role === 'member'), roles: { ...data.roles, sales_manager: [assignee] } }, types: plain.world.types }))
    alone.viewAs(assignee)
    assert.ok((await alone.onFrameMessage({ id: 1, op: 'records.request_ok', args: { recordId: 'deal-000001', action: 'set_confidence', input: { expectedVersion: 1, args: { confidence: 'a' } } } }))?.ok)
    assert.ok((await alone.approveOk()).ok)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('頼んだ本人（other:）には、今の状態にした人も入る。あとで別の人が書いた値を元に戻しても、本体と同じで、戻した人には替わらない', async () => {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-other-undo-'))
  try {
    const at = join(root, 'sample-corporate-sales@0.1.0')
    cpSync(SAMPLE_DIR, at, { recursive: true })
    const type = join(at, 'types', 'deal.md')
    writeFileSync(type, readFileSync(type, 'utf8')
      .replace('actions:\n', 'rules:\n  a_needs_ok: { when: { confidence: a }, ok_by: other:role:sales_manager, say: 頼んだ本人のほかの責任者の OK が要ります }\nactions:\n')
      .replace('who: [assignee, role:sales_manager], decision: true,', 'who: [assignee, role:sales_manager], decision: true, args: { confidence: choice },'))
    const { check, data, world } = loadPlugin(at, SAMPLE_DATA)
    const manifest = { ...check.manifest!, ui: { ...check.manifest!.ui!, bridge: 4 } } as typeof check.manifest & object
    const w = createWorld({ manifest, data: { ...data, roles: { ...data.roles, sales_manager: ['u-tamura', 'u-ogawa'] } }, types: world.types })
    const [mover, undoer, assignee] = ['u-tamura', 'u-ogawa', 'u-mori'].map(id => w.memberOf(id)!)
    // u-tamura brings it back to 進めている; its assignee writes a value, which u-ogawa takes back.
    const reopened = await w.act(mover, { kind: 'human' }, 'deal-000003', 'reopen', { expectedVersion: 1, args: {}, note: '先方の都合' })
    assert.ok(reopened.ok, JSON.stringify(reopened))
    const wrote = await w.runUpdate(assignee, { kind: 'human' }, manifest.id, 'deal-000003', 'update_deal', { expectedVersion: 2, fields: { next_step: '条件を聞く' } })
    assert.ok(wrote.ok, JSON.stringify(wrote))
    const back = await w.undoLast(undoer, manifest.id, 'op-00000001', { recordId: 'deal-000003', call: { from: 'plugin', by: 'person' }, handed: () => true })
    assert.ok(back.ok, JSON.stringify(back))
    const b = createFakeBridge(w)
    b.viewAs(assignee.userId)
    const asked = await b.onFrameMessage({ id: 1, op: 'records.request_ok', args: { recordId: 'deal-000003', action: 'win', input: { expectedVersion: 4, args: { confidence: 'a' } } } })
    assert.ok(asked && asked.ok, JSON.stringify(asked))
    const [line] = ((await b.onFrameMessage({ id: 2, op: 'approvals.status', args: { recordId: 'deal-000003' } })) as { data: { approvals: Array<{ id: string; waitingFor: string[] }> } }).data.approvals
    assert.deepEqual(line.waitingFor, [data.people.find(p => p.id === undoer.userId)!.name])
    const own = await b.approveOk(line.id, mover.userId)
    assert.ok(!own.ok && own.body.code === 'NOT_APPROVER', JSON.stringify(own))
    const ok = await b.approveOk(line.id, undoer.userId)
    assert.ok(ok.ok, JSON.stringify(ok))
    assert.equal(w.record('deal-000003')!.state, 'won')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('records.history tells each write the screen made, newest first, in the server\'s shape: a screen reading another shape sees nothing', async () => {
  // The answer is built to shared/types/plugin-bridge-answers.ts (the one copy the server answers with): before → after
  // live in `changes`, the reason in `note`, the sources in `from` — a screen reading `e.before` or `e.sourceId` gets
  // nothing here, as in the app (corporate-sales 0.8.0's ops.js did, and its tests on the old empty answer passed).
  const { world } = loadPlugin(SAMPLE_DIR, SAMPLE_DATA)
  world.manifest.ui!.bridge = 4
  const b = createFakeBridge(world, { outsideLabel: '練習の CRM' })
  const history = async () => {
    const r = await b.call('records.history', { recordId: 'deal-000001' })
    assert.ok(r.ok)
    return r.value.value as { entries: Array<Record<string, unknown>>; sheets: unknown[] }
  }
  assert.deepEqual(await history(), { entries: [], sheets: [] })
  assert.ok((await b.call('records.correct', { recordId: 'deal-000001', operation: 'update_deal', expectedVersion: 1, fields: { next_step: 'デモの日を決める' } })).ok)
  assert.ok((await b.call('records.correct', { recordId: 'deal-000001', operation: 'update_deal', expectedVersion: 2, fields: { confidence: 'a' } })).ok)
  assert.ok((await b.call('records.undo', { recordId: 'deal-000001', operationId: 'op-00000002' })).ok)
  const { entries, sheets } = await history()
  assert.deepEqual(sheets, [])
  const me = world.names(world.memberOf('u-tamura')!, ['u-tamura'])['u-tamura']
  const done = [{ place: 'outside', label: '練習の CRM', result: 'done' }, { place: 'acb', result: 'done' }]
  assert.deepEqual(entries.map(({ at, ...e }) => { assert.equal(typeof at, 'string'); return e }), [
    { id: 'op-00000003', operation: 'undo', by: 'person', byName: me, fields: ['confidence'], changes: [{ field: 'confidence', before: 'a', after: 'b' }], note: '変更前の値を書き戻す（op-00000002）', from: [], targets: done, undoable: false, undoableFields: [] },
    { id: 'op-00000002', operation: 'update_deal', by: 'person', byName: me, fields: ['confidence'], changes: [{ field: 'confidence', before: 'b', after: 'a' }], note: '', from: [], targets: done, undoable: false, undoableFields: [] },
    { id: 'op-00000001', operation: 'update_deal', by: 'person', byName: me, fields: ['next_step'], changes: [{ field: 'next_step', before: '見積もりを送る', after: 'デモの日を決める' }], note: '', from: [], targets: done, undoable: true, undoableFields: ['next_step'] },
  ])
  // What 0.8.0 read at the entry's top level is not there.
  for (const e of entries) for (const k of ['before', 'after', 'reason', 'quote', 'sourceId']) assert.equal(k in e, false, k)
})

test('records.correct: a field an AI may only ask for (ai_prior) is still corrected in place by the person', async () => {
  const { world } = loadPlugin(SAMPLE_DIR, SAMPLE_DATA)
  world.manifest.ui!.bridge = 4
  world.manifest.fieldPolicyDefaults.next_step = 'ai_prior'
  assert.ok((await createFakeBridge(world).call('records.correct', { recordId: 'deal-000001', operation: 'update_deal', expectedVersion: 1, fields: { next_step: '電話する' } })).ok)
})

test('records.history: a field the plugin does not hand its screen is neither named nor shown, and a write of only such fields is left out', async () => {
  const { world } = loadPlugin(SAMPLE_DIR, SAMPLE_DATA)
  world.manifest.ui!.bridge = 4
  const b = createFakeBridge(world)
  assert.ok((await b.call('records.correct', { recordId: 'deal-000001', operation: 'update_deal', expectedVersion: 1, fields: { confidence: 'a' } })).ok)
  assert.ok((await b.call('records.correct', { recordId: 'deal-000001', operation: 'update_deal', expectedVersion: 2, fields: { next_step: 'x' } })).ok)
  // The same company, read by a screen of a version that hands only some of the deal's fields.
  world.manifest.hands = { bridge: { deal: { fields: ['next_step', 'assignee', 'amount'], create: null } } }
  const r = await createFakeBridge(world).call('records.history', { recordId: 'deal-000001' })
  assert.ok(r.ok)
  const entries = (r.value.value as { entries: Array<{ id: string; fields: string[]; targets: Array<{ label?: string }> }> }).entries
  assert.deepEqual(entries.map(e => [e.id, e.fields]), [['op-00000002', ['next_step']]])
  // No connector named in the practice company: the server's own fallback word.
  assert.equal(entries[0].targets[0].label, 'つなぎ先')
})

test('records.history names a step\'s AI write as the AI\'s (by: ai), the way a screen tells the AI\'s changes from a person\'s', async () => {
  const { world } = loadPlugin(SAMPLE_DIR, SAMPLE_DATA)
  world.manifest.ui!.bridge = 4
  const b = createFakeBridge(world)
  // What the screen test fixture's kit.aiWrote does: the operation run as the person's AI.
  assert.ok((await world.runUpdate(world.memberOf('u-tamura')!, { kind: 'ai' }, world.manifest.id, 'deal-000001', 'update_deal', { expectedVersion: 1, fields: { next_step: 'AI が書いた' } })).ok)
  const r = await b.call('records.history', { recordId: 'deal-000001' })
  assert.ok(r.ok)
  const [e] = (r.value.value as { entries: Array<{ by: string; changes: unknown[] }> }).entries
  assert.equal(e.by, 'ai')
  assert.deepEqual(e.changes, [{ field: 'next_step', before: '見積もりを送る', after: 'AI が書いた' }])
})

// What a step made on the person's PC (records.made_files + documents.read, 係 C3), as the app answers it.
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
const MADE = '.personal/提案書/2027-01-12_たたき台.md'
const DOC = '# 提案書\n\n先方の状況と課題\n\n\n進め方の日程\r\n\r\n先方の状況と課題\n'

test('records.made_files lists only the viewer\'s own made files of a record they read; documents.read answers in the app\'s own split', async () => {
  const { world } = loadPlugin(SAMPLE_DIR, SAMPLE_DATA)
  world.manifest.ui!.bridge = 4
  const b = createFakeBridge(world, { sha256 })
  b.madeFile('deal-000001', MADE, DOC)
  b.madeFile('deal-000001', '.personal/提案書/森さんの.md', '森さんの', 'u-mori')
  const listed = await b.call('records.made_files', { recordId: 'deal-000001' })
  assert.ok(listed.ok)
  assert.deepEqual(listed.value.value, { files: [{ path: MADE }] })
  assert.equal((await b.call('records.made_files', { recordId: 'deal-zzzzzz' })).ok, false)
  const read = await b.onFrameMessage({ id: 1, op: 'documents.read', args: { recordId: 'deal-000001', path: MADE } })
  // The app's own answer for the same text (client/electron/features/plugins/documents.ts): ids, paragraphs and version.
  const { paragraphsOf, documentVersion } = await import('../../client/electron/features/plugins/documents')
  assert.deepEqual(read, { id: 1, ok: true, data: { path: MADE, version: documentVersion(DOC), paragraphs: paragraphsOf(DOC) } })
  assert.equal((read as { data: { paragraphs: Array<{ id: string }> } }).data.paragraphs.length, 4)
})

test('documents.read refuses, in the app\'s one answer, a path not listed for the record, another person\'s file, and any read with no hash (the page\'s demo)', async () => {
  const { world } = loadPlugin(SAMPLE_DIR, SAMPLE_DATA)
  world.manifest.ui!.bridge = 4
  const b = createFakeBridge(world, { sha256 })
  b.madeFile('deal-000001', '.personal/森さんの.md', '森さんの', 'u-mori')
  const notRead = (id: number) => ({ id, ok: false, error: { code: 'NOT_AVAILABLE', message: 'この文書は、いまは読めません。' } })
  assert.deepEqual(await b.onFrameMessage({ id: 1, op: 'documents.read', args: { recordId: 'deal-000001', path: '.personal/森さんの.md' } }), notRead(1))
  b.madeFile('deal-000001', MADE, DOC)
  assert.deepEqual(await b.onFrameMessage({ id: 2, op: 'documents.read', args: { recordId: 'deal-000002', path: MADE } }), notRead(2))
  const demo = createFakeBridge(world)
  demo.madeFile('deal-000001', MADE, DOC)
  assert.deepEqual(await demo.onFrameMessage({ id: 3, op: 'documents.read', args: { recordId: 'deal-000001', path: MADE } }), notRead(3))
  // A made file outside `.personal/`, or not a text kind, is the test's mistake.
  assert.throws(() => b.madeFile('deal-000001', '営業部/提案書.md', 'x'), /\.personal/)
  assert.throws(() => b.madeFile('deal-000001', '.personal/提案書.pdf', 'x'), /\.personal/)
})

test('consult.open quotes the paragraph as it is now, only for the version the screen read; a rewritten file is DOCUMENT_CHANGED', async () => {
  const { world } = loadPlugin(SAMPLE_DIR, SAMPLE_DATA)
  world.manifest.ui!.bridge = 4
  const b = createFakeBridge(world, { sha256 })
  b.madeFile('deal-000001', MADE, DOC)
  const read = await b.onFrameMessage({ id: 1, op: 'documents.read', args: { recordId: 'deal-000001', path: MADE } }) as { data: { version: string; paragraphs: Array<{ id: string; text: string }> } }
  const p = read.data.paragraphs[1]
  const open = (id: number) => b.onFrameMessage({ id, op: 'consult.open', args: { recordId: 'deal-000001', path: MADE, version: read.data.version, paragraphId: p.id } })
  assert.deepEqual(await open(2), { id: 2, ok: true, data: null })
  assert.deepEqual(b.log.at(-1)?.opened, { target: 'consultation', recordId: 'deal-000001', quote: { source: '2027-01-12_たたき台.md', text: '先方の状況と課題' } })
  // The consultation rewrote the file: the screen's version is not the file's any more.
  b.madeFile('deal-000001', MADE, DOC.replace('進め方の日程', '進め方の日程（2月から）'))
  assert.equal((await open(3) as { error?: { code: string } }).error?.code, 'DOCUMENT_CHANGED')
})

test('ui.app 3 の画面は、記録を変える呼び出し・開く呼び出しを、人が押したときだけ通す（サーバーとアプリと同じ）。読むのはいつでも通る', async () => {
  const { check, data, world } = loadPlugin(SAMPLE_DIR, SAMPLE_DATA)
  const at = (app: number) => createFakeBridge(createWorld({ manifest: { ...check.manifest!, ui: { ...check.manifest!.ui!, app } } as typeof check.manifest & object, data, types: world.types }))
  const act = { id: 1, op: 'records.act', args: { recordId: 'deal-000001', action: 'set_next', expectedVersion: 1, args: { next_step: '電話する' } } }
  const open = { id: 2, op: 'ui.open', args: { target: 'record', recordId: 'deal-000001' } }
  const read = { id: 3, op: 'records.get', args: { recordId: 'deal-000001' } }
  const code = (r: { ok: boolean; error?: { code: string } } | null) => (r && !r.ok ? r.error!.code : 'ok')

  const b = at(3)
  assert.equal(code(await b.onFrameMessage(act)), 'NOT_PRESSED')
  assert.equal(code(await b.onFrameMessage(open)), 'NOT_PRESSED')
  assert.equal(code(await b.onFrameMessage(read)), 'ok')
  assert.equal(code(await b.serverCall('records.act', act.args)), 'NOT_PRESSED')
  // Refused before anything was written: the record is as it was.
  assert.equal(((await b.onFrameMessage(read)) as { data: { record: { version: number } } }).data.record.version, 1)
  assert.equal(code(await b.onFrameMessage(act, true)), 'ok')
  assert.equal(code(await b.onFrameMessage(open, true)), 'ok')
  // A screen written for an older app goes on as it did.
  assert.equal(code(await at(2).onFrameMessage(act)), 'ok')
})
