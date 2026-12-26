/**
 * The fake bridge against the real one: the server's gate (server/src/services/operations/door.ts) and the kit's
 * answer the same table of calls the same way, over two copies of the same sample company. If the server's gate
 * changes what it lets through or how it refuses, this fails until the kit's fake follows. The shelf reader
 * (server/src/adapters/plugin-shelf.ts) also reads the kit's sample the way the kit does.
 *
 * Excluded from the kit's tsc (it reaches into server/src, whose types pull the server's dependencies); tsx runs it.
 */
import { strict as assert } from 'node:assert'
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createOperationsDoor } from '../../server/src/services/operations'
import { diskPluginShelf } from '../../server/src/adapters/plugin-shelf'
import { createTextSealer } from '../../server/src/adapters/sealed-text'
import { createFakeBridge } from '../src/fake-bridge'
import { packageFunctions, quickJsEngine } from '../src/compute-engine'
import { inspectCompany } from '../src/inspect'
import { loadPlugin } from '../src/load'
import { readPackageFolder } from '../src/package-files'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { PLUGIN_BRIDGE_V2_OPS, PLUGIN_BRIDGE_VERSION, type PluginBridgeOp, type PluginCompute, type PluginHands } from '../src/contract'

/** The function files of the compute declared below (the sample has none of its own). */
const FUNCTIONS: Record<string, string> = {
  'functions/ranking.js': 'function compute(input, rows) {\n  return { order: rows.deal.map(r => ({ deal: r.id })).sort((a, b) => (a.deal < b.deal ? 1 : -1)) }\n}\n',
  'functions/broken.js': 'function compute() { return { order: [{ deal: "deal-999999" }] } }\n',
}

/** Two documents of a deal: every place filled, and one with a field the sample's deal has not filled in. */
const PAGES: Record<string, string> = {
  'ui/memo.html': '<!doctype html><html><head></head><body><p data-acb-value="field.next_step"></p><p data-acb-value="field.amount"></p><b data-acb-value="answer.approver"></b></body></html>',
  'ui/gap.html': '<!doctype html><html><head></head><body><p data-acb-value="field.close_date"></p></body></html>',
}
const DOCUMENTS = Object.fromEntries(['memo', 'gap'].map(n => [n, { label: '確認書', type: 'deal', template: `ui/${n}.html`, compute: 'discount_approval', input: { discount_rate: 'amount', amount: 'amount' } }]))

/** One clock for both sides: the two worlds are made a moment apart. */
const NOW = () => '2026-12-21T00:00:00.000Z'

function realGate(hands?: PluginHands, bridge?: number, compute?: Record<string, PluginCompute>, documents?: typeof DOCUMENTS) {
  const { world, check } = loadPlugin(SAMPLE_DIR, SAMPLE_DATA, NOW)
  if (hands) world.manifest.hands = hands
  if (compute) world.manifest.compute = compute
  if (documents) world.manifest.documents = documents
  if (bridge !== undefined && world.manifest.ui) world.manifest.ui.bridge = bridge
  const m = world.manifest
  const fingerprint = check.fingerprint ?? ''
  const gate = createOperationsDoor({
    listed: async () => [{ id: m.id, version: m.version, fingerprint, use: 'current' }],
    listedNow: () => true,
    shelf: { find: (_c: string, id: string, v: string) => (id === m.id && v === m.version ? { pkg: { manifest: m, types: check.types, functions: FUNCTIONS, templates: PAGES } } : null) } as never,
    records: { query: (mem, body) => world.query(mem, body), get: (mem, id) => world.get(mem, id) as never, all: (mem, body) => world.all(mem, body), changesAfter: (mem, t, after, want) => world.changesAfter(mem, t, after, want), typeOf: (mem, t) => world.typeOf(mem, t) },
    cursors: createTextSealer('the-contract-test-secret-0123456789', 'changes.since cursor'),
    names: (mem, ids) => world.names(mem, ids),
    // The sample's records come from no connection: the core finds no page for any (plugin-pages.ts).
    listOutside: () => null,
    outsidePage: async () => null,
    holdsRole: (companyId, pluginId, role, userId) => world.holdsRole(companyId, pluginId, role, userId),
    roleHolders: (_c, _p, role) => [...(world.data.roles?.[role] ?? [])],
    checkPlace: async () => ({ ok: true, value: null }),
    create: (mem, actor, body, chosen) => world.create(mem, actor as never, body, chosen),
    memberNow: (_c, userId) => world.memberOf(userId) as never,
    act: (mem, actor, id, action, body) => world.act(mem, actor as never, id, action, body),
    requestApproval: (mem, actor, pluginId, id, op, body) => world.requestApproval(mem, actor as never, pluginId, id, op, body),
    approvalCard: (mem, id) => world.approvalCard(mem, id),
    approvalsOn: (mem, pluginId, ops, id) => world.approvalsOn(mem, pluginId, ops, id),
    runUpdate: (mem, actor, pluginId, id, op, body) => world.runUpdate(mem, actor as never, pluginId, id, op, body) as never,
    undoLast: (mem, pluginId, opId, last) => world.undoLast(mem, pluginId, opId, last) as never,
    compute: { run: quickJsEngine },
    confirmations: { keep: () => {} },
    now: NOW,
  })
  const asked = world.memberOf(world.data.viewer)!
  return (op: PluginBridgeOp, args: Record<string, unknown>) => gate.bridge(asked as never, { pluginId: m.id, version: m.version, op, args })
}

function kitGate(hands?: PluginHands, bridgeVersion?: number, compute?: Record<string, PluginCompute>, documents?: typeof DOCUMENTS) {
  const { world } = loadPlugin(SAMPLE_DIR, SAMPLE_DATA, NOW)
  if (hands) world.manifest.hands = hands
  if (compute) world.manifest.compute = compute
  if (documents) world.manifest.documents = documents
  if (bridgeVersion !== undefined && world.manifest.ui) world.manifest.ui.bridge = bridgeVersion
  const bridge = createFakeBridge(world, { runFunction: packageFunctions(FUNCTIONS), pages: PAGES })
  return (op: PluginBridgeOp, args: Record<string, unknown>) => bridge.call(op, args)
}

/** Calls a screen might make: allowed ones, and each way the gate or the engine refuses. In order (they change the world). */
const CALLS: Array<[PluginBridgeOp, Record<string, unknown>]> = [
  ['records.query', { type: 'deal' }],
  ['records.query', { type: 'deal', state: ['open'], countOnly: true }],
  ['records.query', { type: 'meeting' }],
  ['records.query', { type: 'deal', implements: 'bundle' }],
  ['records.get', { recordId: 'deal-000001' }],
  ['records.get', { recordId: 'deal-000001', extra: 1 }],
  ['records.get', { recordId: 'deal-999999' }],
  ['records.act', { recordId: 'deal-000001', action: 'reopen', expectedVersion: 1 }],
  ['records.act', { recordId: 'deal-000001', action: 'no_such_action', expectedVersion: 1 }],
  ['records.act', { recordId: 'deal-000001', action: 'set_next', expectedVersion: 1, files: [] }],
  ['records.act', { recordId: 'deal-000001', action: 'win', expectedVersion: 1, args: { nope: 1 } }],
  ['records.act', { recordId: 'deal-000001', action: 'lose', expectedVersion: 1 }],
  ['records.act', { recordId: 'deal-000003', action: 'meeting_held', expectedVersion: 1 }],
  ['records.act', { recordId: 'deal-000001', action: 'set_next', expectedVersion: 6, args: { next_step: 'x' } }],
  ['records.act', { recordId: 'deal-000001', action: 'set_next', expectedVersion: 1, args: { next_step: '見積もりを送る' } }],
  ['approvals.request', { recordId: 'deal-000001', operation: 'refresh_deal', input: {} }],
  ['approvals.request', { recordId: 'deal-000001', operation: 'nope', input: {} }],
  ['approvals.request', { recordId: 'customer-999999', operation: 'update_deal', input: {} }],
  ['approvals.request', { recordId: 'deal-000001', operation: 'update_deal', input: 'x' }],
  ['approvals.request', { recordId: 'deal-000001', operation: 'update_deal', input: { expectedVersion: 2, fields: { amount: 1 } } }],
]

/** What matters to the screen: allowed or not, the status, the refusal's code; for an allowed call, its value. */
const shape = (r: Awaited<ReturnType<ReturnType<typeof realGate>>>) =>
  r.ok ? { ok: true, status: r.value.status, value: r.value.value } : { ok: false, kind: r.kind, code: r.body.code ?? null, error: r.body.error }

test('the kit fake answers each call as the server gate does', async () => {
  const real = realGate()
  const kit = kitGate()
  for (const [op, args] of CALLS) {
    assert.deepEqual(shape(await kit(op, args)), shape(await real(op, args)), `${op} ${JSON.stringify(args)}`)
  }
})

/** The sample handing its screen only some fields of `deal` and not `customer` (`hands`). */
const HANDS: PluginHands = { bridge: { deal: { fields: ['next_step', 'assignee', 'close_date'], create: null } } }
// (Set directly on the loaded declaration: its package check — the actions using `confidence` — is the shelf's, tested in the server.)
const HANDED_CALLS: Array<[PluginBridgeOp, Record<string, unknown>]> = [
  ['records.query', { type: 'deal' }],
  ['records.query', { type: 'deal', sort: { field: 'close_date' } }],
  ['records.query', { type: 'deal', fields: { confidence: 'a' } }],
  ['records.query', { type: 'deal', sort: { field: 'amount' } }],
  ['records.query', { type: 'customer' }],
  ['records.get', { recordId: 'deal-000001' }],
  ['records.query', { type: 'deal', linkedTo: { id: 'deal-000001' } }],
  ['records.query', { type: 'deal', linkedTo: { id: 'customer-000001' } }],
  ['records.query', { type: 'deal', linkedTo: { id: 'deal-000001', hops: 2 } }],
  ['approvals.request', { recordId: 'deal-000001', operation: 'update_deal', input: { expectedVersion: 2, fields: { amount: 1 } } }],
  ['records.act', { recordId: 'deal-000001', action: 'set_confidence', expectedVersion: 1, args: { confidence: 'a' } }],
  ['records.act', { recordId: 'deal-000001', action: 'set_next', expectedVersion: 2, args: { next_step: '提案書を送る' } }],
]

test('the kit fake hands the screen only what the plugin hands it, as the server gate does', async () => {
  const real = realGate(HANDS)
  const kit = kitGate(HANDS)
  for (const [op, args] of HANDED_CALLS) {
    assert.deepEqual(shape(await kit(op, args)), shape(await real(op, args)), `${op} ${JSON.stringify(args)}`)
  }
  // The last call changed the record: its answer has the handed line (not an unchanged correction's empty entry).
  const acted = await kit('records.act', { recordId: 'deal-000001', action: 'set_next', expectedVersion: 3, args: { next_step: '契約書を送る' } })
  assert.ok(acted.ok)
  assert.deepEqual((acted.value.value as { entry: { changes: Array<{ field: string }> } }).entry.changes.map(c => c.field), ['next_step'])
  // An approval request's answer names the request only (its card is the core's to show); its field handed this time.
  const withAmount = realGate({ bridge: { deal: { fields: [...(HANDS.bridge!.deal!.fields ?? []), 'amount'], create: null } } })
  const seen = await withAmount('records.get', { recordId: 'deal-000001' })
  assert.ok(seen.ok, JSON.stringify(seen))
  const version = (seen.value.value as { record: { version: number } }).record.version
  const asked = await withAmount('approvals.request', { recordId: 'deal-000001', operation: 'update_deal', input: { expectedVersion: version, fields: { amount: 2 } } })
  assert.ok(asked.ok, JSON.stringify(asked))
  assert.deepEqual(Object.keys((asked.value.value as { approval: object }).approval), ['id'])
  const got = await kit('records.get', { recordId: 'deal-000001' })
  assert.ok(got.ok)
  assert.deepEqual(Object.keys((got.value.value as { record: { fields: object } }).record.fields).every(f => ['next_step', 'assignee', 'close_date'].includes(f)), true)
})

const V2_ARGS: Record<(typeof PLUGIN_BRIDGE_V2_OPS)[number], Record<string, unknown>> = {
  'records.count': { type: 'deal' }, 'records.sum': { type: 'deal', field: 'amount' }, 'people.names': { ids: ['u-tamura'] }, 'me.roles': {},
  // No create is declared without hands: it is the one refusal on either version; the declared create is below.
  'records.create': { type: 'deal', title: '作らない', requestId: 'req-00000001' },
}

/** The sample at bridge 2, handing `deal` with some fields and a create. */
const HANDS_V2: PluginHands = { bridge: { deal: { fields: ['next_step', 'assignee', 'amount', 'close_date', 'confidence'], create: { fields: ['next_step', 'assignee', 'confidence'], links: [], state: null, place: 'company' } } } }
const V2_CALLS: Array<[PluginBridgeOp, Record<string, unknown>]> = [
  ['records.count', { type: 'deal' }],
  ['records.count', { type: 'deal', by: 'assignee' }],
  ['records.count', { type: 'deal', by: 'confidence', state: ['open', 'won'] }],
  ['records.count', { type: 'deal', by: 'owner' }],
  ['records.count', { type: 'customer' }],
  ['records.sum', { type: 'deal', field: 'amount' }],
  ['records.sum', { type: 'deal', field: 'amount', by: 'assignee' }],
  ['records.sum', { type: 'deal', field: 'next_step' }],
  ['records.sum', { type: 'deal', field: 'amount', fields: { purpose: 'x' } }],
  ['people.names', { ids: ['u-tamura', 'u-mori', 'u-ogawa', 'u-nobody'] }],
  ['me.roles', {}],
  ['records.create', { type: 'deal', title: '画面から作った案件', requestId: 'req-00000001', fields: { next_step: '連絡する', assignee: 'u-tamura' } }],
  ['records.create', { type: 'deal', title: '画面から作った案件', requestId: 'req-00000001', fields: { next_step: '連絡する', assignee: 'u-tamura' } }],
  ['records.create', { type: 'deal', title: '欄が多い', requestId: 'req-00000002', fields: { purpose: 'x' } }],
  ['records.create', { type: 'deal', title: '場所つき', requestId: 'req-00000003', folder: '営業部' }],
  ['records.create', { type: 'customer', title: '顧客', requestId: 'req-00000004' }],
  ['records.count', { type: 'deal' }],
]

test('bridge 2: counts, sums, names, roles and the declared create answer as the server gate does', async () => {
  const real = realGate(HANDS_V2, 2)
  const kit = kitGate(HANDS_V2, 2)
  for (const [op, args] of V2_CALLS) {
    const k = shape(await kit(op, args))
    const r = shape(await real(op, args))
    // The made record's id: the server's comes from the request id, the kit's from its own table.
    const strip = (x: typeof k) => JSON.parse(JSON.stringify(x).replace(/"deal-[0-9a-z]{6,32}"/g, (m: string) => (/deal-00000\d/.test(m) ? m : '"deal-made"')))
    assert.deepEqual(strip(k), strip(r), `${op} ${JSON.stringify(args)}`)
  }
  const sum = await real('records.sum', { type: 'deal', field: 'amount' })
  assert.ok(sum.ok)
  assert.deepEqual(sum.value.value, { total: 2_000_000, count: 3 })
  const names = await real('people.names', { ids: ['u-tamura', 'u-ogawa'] })
  assert.ok(names.ok)
  // 小川 holds no person field of a deal: no name, though a member.
  assert.deepEqual(names.value.value, { people: { 'u-tamura': '田村（営業）' } })
})

test('a screen of bridge 2 is let through as one of bridge 1; an op newer than the screen\'s bridge is refused (server and kit alike)', async () => {
  const atBridge = (version: number) => (gate: (h?: PluginHands, b?: number) => ReturnType<typeof realGate>) => gate(undefined, version)
  for (const make of [realGate, kitGate]) {
    const two = atBridge(2)(make)
    const one = atBridge(1)(make)
    assert.equal((await two('records.query', { type: 'deal' })).ok, true, make.name)
    assert.equal((await one('records.query', { type: 'deal' })).ok, true, make.name)
    const later = atBridge(PLUGIN_BRIDGE_VERSION + 1)(make)
    assert.equal((await later('records.query', { type: 'deal' })).ok, false, `${make.name}: a version the server does not speak`)
    // Bridge 4's op is not a bridge-3 screen's (係 C3: what a step made).
    const r4 = await atBridge(3)(make)('records.made_files', { recordId: 'deal-0000000000000001' })
    assert.equal(r4.ok ? null : r4.body.code, 'PLUGIN_BRIDGE_REFUSED', `${make.name} records.made_files at bridge 3`)
    // Each with arguments a bridge-2 screen may send (the same call passes there).
    for (const op of PLUGIN_BRIDGE_V2_OPS) {
      const args = V2_ARGS[op]
      const r = await one(op, args)
      assert.equal(r.ok ? null : r.body.code, 'PLUGIN_BRIDGE_REFUSED', `${make.name} ${op}`)
      if (op !== 'records.create') assert.equal((await atBridge(2)(make)(op, args)).ok, true, `${make.name} ${op} on bridge 2`)
    }
  }
})

/** Bridge 4's reads around a record, with every field handed and with `hands` written (records-tools.ts). */
const V4_CALLS: Array<[PluginBridgeOp, Record<string, unknown>]> = [
  ['me.person', {}],
  ['records.linked', { recordId: 'deal-000001' }],
  ['records.linked', { recordId: 'customer-000001' }],
  ['records.linked', { recordId: 'deal-999999' }],
  ['approvals.status', { recordId: 'deal-000001' }],
  ['approvals.request', { recordId: 'deal-000001', operation: 'update_deal', input: { expectedVersion: 1, fields: { amount: 7 } } }],
  ['approvals.status', { recordId: 'deal-000001' }],
  ['approvals.status', { recordId: 'deal-000002' }],
  ['approvals.status', { recordId: 'customer-000001' }],
]

test('bridge 4: what is linked, who is looking and how a record\'s requests stand answer as the server gate does', async () => {
  for (const hands of [undefined, { bridge: { deal: { fields: ['next_step', 'assignee', 'amount'], create: null } } } satisfies PluginHands]) {
    const real = realGate(hands, 4)
    const kit = kitGate(hands, 4)
    for (const [op, args] of V4_CALLS) assert.deepEqual(shape(await kit(op, args)), shape(await real(op, args)), `${hands ? 'hands' : 'every field'} ${op} ${JSON.stringify(args)}`)
  }
  const real = realGate(undefined, 4)
  const linked = await real('records.linked', { recordId: 'deal-000001' })
  assert.ok(linked.ok)
  assert.deepEqual((linked.value.value as { items: Array<{ id: string }> }).items.map(i => i.id), ['customer-000001'])
  await real('approvals.request', { recordId: 'deal-000001', operation: 'update_deal', input: { expectedVersion: 1, fields: { amount: 7 } } })
  const status = await real('approvals.status', { recordId: 'deal-000001' })
  assert.ok(status.ok)
  assert.deepEqual((status.value.value as { approvals: Array<{ state: string; input: unknown }> }).approvals.map(a => [a.state, a.input]), [['pending', { fields: { amount: 7 } }]])
  // Only to the request's people: the department manager asked sees it, a colleague who reads the deal does not.
  const { world } = loadPlugin(SAMPLE_DIR, SAMPLE_DATA, NOW)
  await world.requestApproval(world.memberOf('u-tamura')!, { kind: 'human' } as never, world.manifest.id, 'deal-000001', 'update_deal', { expectedVersion: 1, fields: { amount: 7 } })
  assert.equal(world.approvalsOn(world.memberOf('u-ogawa')!, world.manifest.id, ['update_deal'], 'deal-000001').length, 1)
  assert.deepEqual(world.approvalsOn(world.memberOf('u-mori')!, world.manifest.id, ['update_deal'], 'deal-000001'), [])
  assert.equal((await realGate(undefined, 3)('me.person', {})).ok, false, 'not to a screen of bridge 3')
})

const CORRECT_CALLS: Array<[PluginBridgeOp, Record<string, unknown>]> = [
  ['records.correct', { recordId: 'deal-000001', operation: 'update_deal', expectedVersion: 1, fields: { next_step: '12/24 デモ' } }],
  ['records.correct', { recordId: 'deal-000001', operation: 'update_deal', expectedVersion: 2, fields: { amount: 7 } }],
  ['records.correct', { recordId: 'deal-000001', operation: 'update_deal', expectedVersion: 1, fields: { confidence: 'a' } }],
  ['records.correct', { recordId: 'deal-000001', operation: 'update_deal', expectedVersion: 2, fields: { confidence: 'a' } }],
  ['records.correct', { recordId: 'deal-000001', operation: 'refresh_deal', expectedVersion: 3, fields: { next_step: 'x' } }],
  ['records.correct', { recordId: 'deal-999999', operation: 'update_deal', expectedVersion: 1, fields: { next_step: 'x' } }],
  ['records.undo', { recordId: 'deal-000001', operationId: 'op-00000001' }],
  ['records.undo', { recordId: 'deal-000001', operationId: 'op-00000002' }],
  ['records.undo', { recordId: 'customer-000001', operationId: 'op-00000002' }],
  ['records.undo', { recordId: 'deal-000001', operationId: 'op-00000002' }],
  ['records.undo', { recordId: 'deal-000001', operationId: 'op-00000001', fields: ['confidence'] }],
  ['records.undo', { recordId: 'deal-000001', operationId: 'op-00000001', fields: [] }],
]

test('bridge 4: 「その場で直す」 and ［元に戻す］ answer as the server gate does', async () => {
  for (const hands of [undefined, { bridge: { deal: { fields: ['next_step', 'assignee', 'amount'], create: null } } } satisfies PluginHands]) {
    const real = realGate(hands, 4)
    const kit = kitGate(hands, 4)
    for (const [op, args] of CORRECT_CALLS) assert.deepEqual(shape(await kit(op, args)), shape(await real(op, args)), `${hands ? 'hands' : 'every field'} ${op} ${JSON.stringify(args)}`)
  }
  const kit = kitGate(undefined, 4)
  const made = await kit('records.correct', { recordId: 'deal-000001', operation: 'update_deal', expectedVersion: 1, fields: { next_step: '直した' } })
  assert.deepEqual(made, { ok: true, value: { status: 200, value: { operation: { id: 'op-00000001', state: 'applied', undoable: true }, record: { id: 'deal-000001', version: 2 } } } })
  assert.equal(((await kit('records.correct', { recordId: 'deal-000001', operation: 'update_deal', expectedVersion: 2, fields: { amount: 7 } })) as { body: { code: string } }).body.code, 'APPROVAL_REQUIRED')
  await kit('records.correct', { recordId: 'deal-000001', operation: 'update_deal', expectedVersion: 2, fields: { confidence: 'a' } })
  await kit('records.correct', { recordId: 'deal-000001', operation: 'update_deal', expectedVersion: 3, fields: { next_step: 'もう一度' } })
  // Its own field changed since: refused. Only another field changed since (next_step after confidence): written back.
  assert.equal(((await kit('records.undo', { recordId: 'deal-000001', operationId: 'op-00000001' })) as { body: { code: string } }).body.code, 'CHANGED_SINCE')
  assert.equal((await kit('records.undo', { recordId: 'deal-000001', operationId: 'op-00000002' })).ok, true)
  // One field of a change of two (plugin-operation-undo.ts with `fields`): the other corrected since stays; each by itself.
  const two = await kit('records.correct', { recordId: 'deal-000002', operation: 'update_deal', expectedVersion: 1, fields: { next_step: '二つ', confidence: 'a' } })
  assert.ok(two.ok)
  const twoId = (two.value.value as { operation: { id: string } }).operation.id
  await kit('records.correct', { recordId: 'deal-000002', operation: 'update_deal', expectedVersion: 2, fields: { next_step: '人が直した' } })
  assert.equal(((await kit('records.undo', { recordId: 'deal-000002', operationId: twoId })) as { body: { code: string } }).body.code, 'CHANGED_SINCE')
  assert.equal((await kit('records.undo', { recordId: 'deal-000002', operationId: twoId, fields: ['confidence'] })).ok, true)
  assert.equal(((await kit('records.undo', { recordId: 'deal-000002', operationId: twoId, fields: ['confidence'] })) as { body: { code: string } }).body.code, 'CHANGED_SINCE')
  // The 経緯 names them as the engine does (plugin-operations.ts `<plugin>.<operation>`, plugin-operation-undo.ts
  // `<plugin>.undo` with UNDO_LABEL and the operation's id): a screen that tells 戻した by its action works on both.
  const told = await kit('records.trail', { recordId: 'deal-000001' })
  assert.ok(told.ok)
  const id = loadPlugin(SAMPLE_DIR, SAMPLE_DATA, NOW).world.manifest.id
  assert.deepEqual((told.value.value as { entries: Array<{ action: string; note: string | null }> }).entries.map(e => [e.action, e.note]), [
    [`${id}.undo`, '変更前の値を書き戻す（op-00000002）'], [`${id}.update_deal`, ''], [`${id}.update_deal`, ''], [`${id}.update_deal`, ''],
  ])
})

/** A table and a function, as `compute` in plugin.yaml declares them (shared/core/plugin-compute-declaration.ts). */
const COMPUTE: Record<string, PluginCompute> = {
  discount_approval: {
    label: '値引きの承認の要否', reads: [],
    input: { discount_rate: { kind: 'number', label: null }, amount: { kind: 'number', label: null } },
    output: { needs_approval: { kind: 'boolean' }, approver: { kind: 'text' } },
    rule: {
      kind: 'table',
      rows: [
        { when: [{ input: 'discount_rate', op: 'gt', value: 15 }], then: { needs_approval: true, approver: '部長' } },
        { when: [{ input: 'discount_rate', op: 'gt', value: 10 }, { input: 'amount', op: 'gte', value: 1_000_000 }], then: { needs_approval: true, approver: '課長' } },
      ],
      otherwise: { needs_approval: false, approver: '' },
    },
  },
  ranking: { label: '順番', reads: ['deal'], input: {}, output: { order: { kind: 'list', of: { deal: 'record' } } }, rule: { kind: 'function', file: 'functions/ranking.js' } },
  broken: { label: '壊れた順番', reads: ['deal'], input: {}, output: { order: { kind: 'list', of: { deal: 'record' } } }, rule: { kind: 'function', file: 'functions/broken.js' } },
  customers: { label: '顧客', reads: ['customer'], input: {}, output: { order: { kind: 'list', of: { deal: 'record' } } }, rule: { kind: 'function', file: 'functions/ranking.js' } },
}
const COMPUTE_CALLS: Array<Record<string, unknown>> = [
  { name: 'discount_approval', input: { discount_rate: 16 } },
  { name: 'discount_approval', input: { discount_rate: 12, amount: 1_000_000 } },
  { name: 'discount_approval', input: { discount_rate: 12, amount: 999_999 } },
  { name: 'discount_approval' },
  { name: 'discount_approval', input: { discount_rate: '16' } },
  { name: 'discount_approval', input: { secret: 1 } },
  { name: 'discount_approval', input: [16] },
  { name: 'discount_approval', recordId: 'deal-000001' },
  { name: 'nothing_here' },
  { name: 'hasOwnProperty' },
  { name: 'ranking' },
  { name: 'broken' },
]

test('bridge 3: an answer confirmed on an action, a create or a request is computed again; a different one stops it', async () => {
  const hands: PluginHands = { bridge: { deal: { fields: null, create: { fields: ['next_step'], links: [], state: null, place: 'company' } } } }
  const real = realGate(hands, 3, COMPUTE)
  const kit = kitGate(hands, 3, COMPUTE)
  const yes = { name: 'discount_approval', input: { discount_rate: 16 }, answer: { needs_approval: true, approver: '部長' } }
  const no = { ...yes, answer: { needs_approval: false, approver: '' } }
  const calls: Array<[PluginBridgeOp, Record<string, unknown>]> = [
    ['records.act', { recordId: 'deal-000001', action: 'set_next', expectedVersion: 1, args: { next_step: 'x' }, computed: no }],
    ['records.act', { recordId: 'deal-000001', action: 'set_next', expectedVersion: 1, args: { next_step: '値引きを相談する' }, computed: yes }],
    ['records.act', { recordId: 'deal-000001', action: 'set_next', expectedVersion: 2, args: { next_step: 'y' }, computed: { ...yes, extra: 1 } }],
    ['records.act', { recordId: 'deal-000001', action: 'set_next', expectedVersion: 2, args: { next_step: 'y' }, computed: { name: 'ranking', answer: { order: [] } } }],
    ['records.create', { type: 'deal', title: '確かめて作る', requestId: 'req-compute-1', fields: { next_step: 'z' }, computed: no }],
    ['records.create', { type: 'deal', title: '確かめて作る', requestId: 'req-compute-1', fields: { next_step: 'z' }, computed: yes }],
    ['approvals.request', { recordId: 'deal-000001', operation: 'update_deal', input: { expectedVersion: 2, fields: { amount: 1 } }, computed: no }],
    ['approvals.request', { recordId: 'deal-000001', operation: 'update_deal', input: { expectedVersion: 2, fields: { amount: 1 } }, computed: yes }],
  ]
  const strip = (x: unknown) => JSON.parse(JSON.stringify(x).replace(/"deal-[0-9a-z]{6,32}"/g, (m: string) => (/deal-00000\d/.test(m) ? m : '"deal-made"')))
  for (const [op, args] of calls) assert.deepEqual(strip(shape(await kit(op, args))), strip(shape(await real(op, args))), `${op} ${JSON.stringify(args)}`)
  // The right answer went through (not refused alike on both for another reason): the action's step is there.
  const now = await real('records.get', { recordId: 'deal-000001' })
  assert.equal(now.ok && (now.value.value as { record: { fields: Record<string, unknown> } }).record.fields.next_step, '値引きを相談する')
  const stopped = await real('records.act', { recordId: 'deal-000001', action: 'set_next', expectedVersion: 2, args: { next_step: 'w' }, computed: no })
  assert.equal(stopped.ok ? null : stopped.body.code, 'COMPUTE_CHANGED')
})

test('bridge 3: a 業務の関数 answers as the server gate does, and not to a screen of bridge 2', async () => {
  const real = realGate(undefined, 3, COMPUTE)
  const kit = kitGate(undefined, 3, COMPUTE)
  for (const args of COMPUTE_CALLS) assert.deepEqual(shape(await kit('compute.run', args)), shape(await real('compute.run', args)), JSON.stringify(args))
  const r = await real('compute.run', COMPUTE_CALLS[0])
  assert.ok(r.ok)
  assert.deepEqual(r.value.value, { answer: { needs_approval: true, approver: '部長' } })
  for (const make of [realGate, kitGate]) {
    const two = await make(undefined, 2, COMPUTE)('compute.run', COMPUTE_CALLS[0])
    assert.equal(two.ok ? null : two.body.code, 'PLUGIN_BRIDGE_REFUSED', make.name)
  }
})

test('bridge 4: a document of a record is the same page, and the same refusals, as the server gate gives', async () => {
  const gates = [realGate, kitGate].map(make => make(undefined, 4, COMPUTE, DOCUMENTS))
  for (const args of [
    { recordId: 'deal-000001', document: 'memo' }, { recordId: 'deal-000001', document: 'other' }, { recordId: 'customer-000001', document: 'memo' },
    { recordId: 'deal-999999', document: 'memo' }, { recordId: 'deal-000001', document: 'memo', total: 1 }, { recordId: 'deal-000001', document: 'gap' },
  ]) {
    const [real, kit] = await Promise.all(gates.map(g => g('compute.document', args)))
    assert.deepEqual(shape(kit), shape(real), JSON.stringify(args))
  }
  const [made, gap] = await Promise.all(['memo', 'gap'].map(document => gates[0]('compute.document', { recordId: 'deal-000001', document })))
  assert.match(made.ok ? (made.value.value as { html: string }).html : '', /<b>部長<\/b>/)
  assert.equal(gap.ok ? null : gap.body.code, 'DOCUMENT_EMPTY')
})

test('inspect reads a package with documents as the shelf does: its template is found', async () => {
  const yaml = '\ndocuments:\n  memo: { label: 確認書, type: deal, template: ui/memo.html, compute: discount_approval, input: { discount_rate: amount, amount: amount } }\n'
  const files = [...readPackageFolder(SAMPLE_DIR).files, { path: 'ui/memo.html', bytes: Buffer.from(PAGES['ui/memo.html']) }].map(f => ({
    path: f.path, base64: Buffer.from(f.path === 'plugin.yaml' ? Buffer.from(f.bytes).toString('utf8').replace('  bridge: 3\n', '  bridge: 4\n') + yaml : f.bytes).toString('base64'),
  }))
  const report = await inspectCompany((async (_method: string, path: string) => {
    if (path.endsWith('/agent-policy')) return { status: 200, data: { plugins: [{ id: 'sample-corporate-sales', version: '0.1.0', fingerprint: 'x', use: 'current' }] } }
    if (path.includes('/package/')) return { status: 200, data: { files } }
    return { status: path === '/api/companies/c1' ? 200 : 403, data: {} }
  }) as never, 'c1')
  assert.deepEqual(report.plugins.map(p => [p.id, p.problems]), [['sample-corporate-sales', undefined]])
})

test('documents.make in the preview: on a press, the screen is told the file\'s name and the page is kept to look at', async () => {
  const { world } = loadPlugin(SAMPLE_DIR, SAMPLE_DATA, NOW)
  Object.assign(world.manifest, { compute: COMPUTE, documents: DOCUMENTS })
  world.manifest.ui!.bridge = 4
  const bridge = createFakeBridge(world, { runFunction: packageFunctions(FUNCTIONS), pages: PAGES })
  const message = { id: 1, op: 'documents.make', args: { recordId: 'deal-000001', document: 'memo' } }
  const unpressed = await bridge.onFrameMessage(message)
  assert.deepEqual([unpressed!.ok ? null : unpressed!.error.code, bridge.madePage], ['NOT_PRESSED', null])
  assert.deepEqual(await bridge.onFrameMessage(message, true), { id: 1, ok: true, data: { name: '確認書_みほん商事 新規導入.html' } })
  assert.match(bridge.madePage ?? '', /1,200,000/)
})

test('bridge 4: outside.page is refused for the sample\'s records, as the server gate refuses a record with no page', async () => {
  const real = realGate(undefined, 4)
  const kit = kitGate(undefined, 4)
  for (const args of [{ recordId: 'deal-000001' }, { recordId: 'deal-999999' }, { recordId: 'deal-000001', extra: 1 }]) {
    const r = shape(await real('outside.page', args))
    assert.deepEqual(shape(await kit('outside.page', args)), r, JSON.stringify(args))
    assert.equal(r.ok, false)
  }
})

test('bridge 4: changes.since starts, tells and refuses as the server gate does', async () => {
  const real = realGate(undefined, 4)
  const kit = kitGate(undefined, 4)
  // Each side's cursor is its own (the server's sealed): the answers are compared without it.
  const told = (r: Awaited<ReturnType<typeof real>>) => {
    const x = shape(r)
    return x.ok ? { ...x, value: { ...(x.value as object), cursor: typeof (x.value as { cursor?: unknown }).cursor } } : x
  }
  const cursorOf = (r: Awaited<ReturnType<typeof real>>) => (r.ok ? (r.value.value as { cursor: string }).cursor : '')
  const realStart = await real('changes.since', { type: 'deal' })
  const kitStart = await kit('changes.since', { type: 'deal' })
  assert.deepEqual(told(kitStart), told(realStart))
  for (const make of [real, kit]) {
    const r = await make('records.act', { recordId: 'deal-000001', action: 'set_next', expectedVersion: 1, args: { next_step: '変わったことを知らせる' } })
    assert.ok(r.ok, JSON.stringify(r))
  }
  const realNext = await real('changes.since', { type: 'deal', cursor: cursorOf(realStart) })
  const kitNext = await kit('changes.since', { type: 'deal', cursor: cursorOf(kitStart) })
  assert.deepEqual(told(kitNext), told(realNext))
  assert.deepEqual((realNext.ok && (realNext.value.value as { changed: Array<{ id: string }> }).changed.map(x => x.id)), ['deal-000001'])
  const refusals: Array<[Record<string, unknown>, Record<string, unknown>]> = [
    [{ type: 'deal', cursor: '0' }, { type: 'deal', cursor: '0' }],
    [{ type: 'customer', cursor: cursorOf(kitStart) }, { type: 'customer', cursor: cursorOf(realStart) }],
    [{ type: 'meeting' }, { type: 'meeting' }],
    [{ type: 'deal', extra: 1 }, { type: 'deal', extra: 1 }],
  ]
  for (const [k, r] of refusals) assert.deepEqual(shape(await kit('changes.since', k)), shape(await real('changes.since', r)), JSON.stringify(k))
  assert.equal(shape(await real('changes.since', { type: 'deal', cursor: '0' })).ok, false)
})

test('the server shelf reads the kit sample as the kit does', async () => {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-shelf-'))
  try {
    cpSync(SAMPLE_DIR, join(root, 'sample-corporate-sales@0.1.0'), { recursive: true })
    const scanned = await diskPluginShelf(root).scan()
    const { check } = loadPlugin(SAMPLE_DIR, SAMPLE_DATA)
    assert.deepEqual(scanned.problems, [])
    assert.equal(scanned.packages.length, 1)
    const p = scanned.packages[0]
    assert.equal(p.dir, check.pkg.folderName)
    assert.equal(p.fingerprintV2, check.fingerprint)
    assert.deepEqual(Object.keys(p.types).sort(), Object.keys(check.pkg.types).sort())
    assert.deepEqual([...p.ui].sort(), check.pkg.files.filter(f => f.path.startsWith('ui/')).map(f => f.path).sort())
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('テスト会社に入れるキットのつなぎ先は、サーバーの試験の sample-hub と1バイトも違わない（写しがずれない）', () => {
  const kit = join(SAMPLE_DIR, '..', 'connectors', 'sample-hub@0.1.0', 'plugin.yaml')
  const server = join(SAMPLE_DIR, '..', '..', '..', 'server', 'tests', 'fixtures', 'plugins', 'sample-hub', 'plugin.yaml')
  assert.equal(readFileSync(kit, 'utf8'), readFileSync(server, 'utf8'))
})
