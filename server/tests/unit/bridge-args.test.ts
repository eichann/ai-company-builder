/**
 * What the door tells a plugin screen of its own call (server/src/services/operations/door.ts, one copy of the shapes in
 * shared/types/plugin-bridge-args.ts): every op × every argument of another shape, missing, unknown or too large is
 * refused before the company, the member or a record is asked — so nothing is written or requested. An op without its
 * row here does not compile; an argument without a bad value here fails.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createOperationsDoor } from '../../src/services/operations/door'
import { PLUGIN_BRIDGE_OPS, type PluginBridgeOp } from '../../shared/types/plugin-bridge'
import { bridgeArgKeys, MAX_BRIDGE_ARGS_CHARS } from '../../shared/types/plugin-bridge-args'

const ID = 'deal-000001'
const NOT_NAMES = [1, '', 'A', 'x y', '__proto__', null]
const NOT_IDS = [1, '', 'deal', 'deal-1', '../x']
const NOT_MAPS = ['x', [], 1]
const NOT_FILTERS = [...NOT_MAPS, { 'A b': 1 }, null]
const NOT_COMPUTED = [...NOT_MAPS, null, {}, { name: 'f' }, { name: 'f', answer: {}, by: 'u' }, { name: 'f', answer: {}, input: { a: [1] } }]
const NOT_VALUES = [...NOT_MAPS, null, { a: [1] }, { a: { b: 1 } }, { 'A b': 1 }]
const NOT_LINKS = [...NOT_MAPS, null, { task: 'x' }, { task: ['x'] }, { task: 1 }]
const NOT_STATES = ['open', [1], ['A b'], Array(51).fill('open'), null]

const TABLE: Record<PluginBridgeOp, { required: string[]; good: Record<string, unknown>; bad: Record<string, unknown[]> }> = {
  'records.query': {
    required: ['type'], good: { type: 'deal', state: ['open'], fields: { stage: { in: ['a'] } }, linkedTo: { id: ID, hops: 2 }, link: { name: 'task', id: ID }, sort: { field: 'stage', order: 'asc' }, text: 'x', limit: 200, offset: 0, countOnly: true },
    bad: {
      type: NOT_NAMES, state: NOT_STATES, fields: NOT_FILTERS, linkedTo: [ID, { id: 'x' }, { id: ID, hops: 3 }, { id: ID, as: 'u' }], link: [ID, { id: ID }, { name: 'task', id: 'x' }, { name: 'task', id: ID, x: 1 }],
      sort: ['stage', { field: 'A' }, { field: 'stage', order: 'up' }, { field: 'stage', by: 'x' }], text: [1, '', 'x'.repeat(201)], limit: [0, 201, 1.5, '10'], offset: [-1, 10_001, '0'], countOnly: ['yes', 1, null],
    },
  },
  'records.get': { required: ['recordId'], good: { recordId: ID }, bad: { recordId: [...NOT_IDS, null] } },
  'records.act': {
    required: ['recordId', 'action', 'expectedVersion'], good: { recordId: ID, action: 'go', expectedVersion: 0, note: 'x', args: { a: 1, b: null }, links: { task: [ID], deal: null }, decision: {}, computed: { name: 'f', answer: {} } },
    bad: { recordId: [...NOT_IDS, null], action: NOT_NAMES, expectedVersion: [-1, 1.5, '1', null], note: [1, '', 'x'.repeat(2001)], args: NOT_VALUES, links: NOT_LINKS, decision: [...NOT_MAPS, null], computed: NOT_COMPUTED },
  },
  'approvals.request': {
    required: ['recordId', 'operation', 'input'], good: { recordId: null, operation: 'update_deal', input: {}, computed: { name: 'f', input: { a: 1 }, answer: {} } },
    bad: { recordId: NOT_IDS, operation: NOT_NAMES, input: [...NOT_MAPS, null], computed: NOT_COMPUTED },
  },
  'records.count': { required: ['type'], good: { type: 'deal', by: 'stage', state: ['open'], fields: {} }, bad: { type: NOT_NAMES, by: NOT_NAMES, state: NOT_STATES, fields: NOT_FILTERS } },
  'records.sum': { required: ['type', 'field'], good: { type: 'deal', field: 'amount', by: 'stage', state: [], fields: {} }, bad: { type: NOT_NAMES, field: NOT_NAMES, by: NOT_NAMES, state: NOT_STATES, fields: NOT_FILTERS } },
  'people.names': { required: ['ids'], good: { ids: ['u-1'] }, bad: { ids: ['u-1', [], [1], ['a b'], Array(201).fill('u'), null] } },
  'me.roles': { required: [], good: {}, bad: {} },
  'records.create': {
    required: ['type', 'title', 'requestId'], good: { type: 'deal', title: 'x', requestId: 'req-00001', fields: { a: 1, tags: ['x'] }, links: {}, folder: '営業部', computed: { name: 'f', answer: {} } },
    bad: {
      type: NOT_NAMES, title: [1, '', ' ', 'x'.repeat(201), 'a\nb'], requestId: [1, 'short', 'a b c d e'], fields: [...NOT_MAPS, null, { a: { b: 1 } }, { a: [1] }], links: NOT_LINKS,
      folder: [1, '', '/x', '../x', 'a//b', 'a\\b'], computed: NOT_COMPUTED,
    },
  },
  'records.made_files': { required: ['recordId'], good: { recordId: ID }, bad: { recordId: [...NOT_IDS, null] } },
  'compute.run': { required: ['name'], good: { name: 'f', input: { a: 1 } }, bad: { name: NOT_NAMES, input: NOT_VALUES } },
  'compute.document': { required: ['recordId', 'document'], good: { recordId: ID, document: 'quote' }, bad: { recordId: [...NOT_IDS, null], document: NOT_NAMES } },
  'runs.start': { required: ['recordId', 'step', 'requestId'], good: { recordId: ID, step: 'write_proposal', requestId: 'req-00001' }, bad: { recordId: [...NOT_IDS, null], step: NOT_NAMES, requestId: [1, 'short', 'a b c d e'] } },
  'outside.page': { required: ['recordId'], good: { recordId: ID }, bad: { recordId: [...NOT_IDS, null] } },
  'runs.list': { required: ['recordId'], good: { recordId: ID }, bad: { recordId: [...NOT_IDS, null] } },
  'records.linked': { required: ['recordId'], good: { recordId: ID }, bad: { recordId: [...NOT_IDS, null] } },
  'me.person': { required: [], good: {}, bad: {} },
  'approvals.status': { required: ['recordId'], good: { recordId: ID }, bad: { recordId: [...NOT_IDS, null] } },
  'records.correct': {
    required: ['recordId', 'operation', 'expectedVersion', 'fields'], good: { recordId: ID, operation: 'update_deal', expectedVersion: 0, fields: { amount: 1, stage: null } },
    bad: { recordId: [...NOT_IDS, null], operation: NOT_NAMES, expectedVersion: [-1, 1.5, '1', null], fields: [...NOT_MAPS, null, {}, { a: { b: 1 } }, { a: [1] }, { 'A b': 1 }, Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`f${i}`, 1]))] },
  },
  'records.undo': { required: ['recordId', 'operationId'], good: { recordId: ID, operationId: 'op-12345678', fields: ['confidence'] }, bad: { recordId: [...NOT_IDS, null], operationId: [1, 'short', 'a b c d e', null], fields: [[], ['confidence', 'confidence'], ['a b'], 'confidence', Array.from({ length: 51 }, (_, i) => `f${i}`), null] } },
  'records.history': { required: ['recordId'], good: { recordId: ID }, bad: { recordId: [...NOT_IDS, null] } },
  'records.trail': { required: ['recordId'], good: { recordId: ID }, bad: { recordId: [...NOT_IDS, null] } },
  'changes.since': { required: ['type'], good: { type: 'deal', cursor: 'Jr0y7aK2c9Xq0V1mLwqvE3tWw8bS_uYzQd1-nA8e' }, bad: { type: NOT_NAMES, cursor: [1, 'x'.repeat(101)] } },
  'records.ok_needed': { required: ['recordId', 'action', 'input'], good: { recordId: ID, action: 'set_discount', input: { args: { discount: 20 } } }, bad: { recordId: [...NOT_IDS, null], action: NOT_NAMES, input: [null, 'x', []] } },
  'records.request_ok': { required: ['recordId', 'action', 'input'], good: { recordId: ID, action: 'set_discount', input: { expectedVersion: 1 } }, bad: { recordId: [...NOT_IDS, null], action: NOT_NAMES, input: [null, 'x', []] } },
  'records.ok_status': { required: ['approvalId'], good: { approvalId: ID }, bad: { approvalId: [...NOT_IDS, null] } },
  'records.mails': { required: ['recordId'], good: { recordId: ID }, bad: { recordId: [...NOT_IDS, null] } },
}

function untouched() {
  const touched: string[] = []
  const deps = new Proxy({}, { get: (_, k) => { touched.push(String(k)); return () => { throw new Error(`asked ${String(k)}`) } } })
  const door = createOperationsDoor(deps as Parameters<typeof createOperationsDoor>[0])
  const member = { companyId: 'c', userId: 'u', role: 'owner' } as Parameters<typeof door.bridge>[0]
  return { touched, call: (op: string, args: unknown) => door.bridge(member, { pluginId: 'p', version: '1.0.0', op, args: args as Record<string, unknown> }) }
}
const noGrant = (op: string, args: unknown) => createOperationsDoor({ listed: async () => [] } as unknown as Parameters<typeof createOperationsDoor>[0])
  .bridge({ companyId: 'c', userId: 'u', role: 'owner' } as never, { pluginId: 'p', version: '1.0.0', op, args })
const badRequest = (error: string) => ({ ok: false, kind: 'bad-request', body: { error, code: 'BAD_REQUEST' } })

/**
 * Names the bridge has required since it was released while the operation's input (and so operations-contract.json)
 * says optional: the operation also takes them absent from another entrance, or its zod is looser than the screen's
 * check. The bridge's check is what a released screen meets. Only shrinks.
 */
const BRIDGE_REQUIRES_BEYOND_CONTRACT: Record<string, readonly string[]> = {
  'records.act': ['expectedVersion'],
  'approvals.request': ['input', 'recordId'],
}

describe('画面の呼び出しの形の違いは、会社も記録も見る前に、引数の名前だけで断る', () => {
  it.each(PLUGIN_BRIDGE_OPS)('%s', async op => {
    const { required, good, bad } = TABLE[op]
    const { keys } = bridgeArgKeys(op)
    expect(Object.keys(bad).sort(), 'a bad value for every argument').toEqual([...keys].sort())
    expect(Object.keys(good).sort(), 'a good value for every argument').toEqual([...keys].sort())
    const { call, touched } = untouched()
    for (const key of keys) {
      for (const value of bad[key]) expect(await call(op, { ...good, [key]: value }), `${key}: ${JSON.stringify(value)}`).toEqual(badRequest(key))
    }
    for (const key of required) {
      const rest = Object.fromEntries(Object.entries(good).filter(([k]) => k !== key))
      expect(await call(op, rest), `without ${key}`).toEqual(badRequest(key))
    }
    // What the call gave is never answered back, not even its key.
    for (const extra of ['actor', 'via', 'secret_name']) expect(await call(op, { ...good, [extra]: 'u' })).toEqual(badRequest('unknown keys'))
    for (const args of [null, [], 'x']) expect(await call(op, args)).toEqual(badRequest('args must be an object'))
    expect(await call(op, { ...good, big: 'x'.repeat(MAX_BRIDGE_ARGS_CHARS) })).toEqual({ ...badRequest('args too large'), kind: 'too-large' })
    expect(touched).toEqual([])
    // Well formed: the grant decides (here the company lists no plugin), with every argument and with the required ones only.
    for (const args of [good, Object.fromEntries(required.map(k => [k, good[k]]))]) expect(await noGrant(op, args)).toMatchObject({ ok: false, kind: 'forbidden', body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
  })

  it('橋に無い操作は、名前が無いとだけ言う（スマホの操作・アプリの中の操作も同じ）', async () => {
    const { call, touched } = untouched()
    for (const op of ['records.delete', 'works.list', 'ui.open', 'toString', '__proto__']) expect(await call(op, {}), op).toEqual({ ok: false, kind: 'bad-request', body: { error: 'unknown op', code: 'UNKNOWN_OP' } })
    expect(touched).toEqual([])
  })

  it('引数の名前は、公開した約束（operations-contract.json）と同じで、約束で必須の物はここでも必須', () => {
    const contract = JSON.parse(readFileSync(join(__dirname, '../../../shared/types/operations-contract.json'), 'utf8')) as {
      operations: Array<{ name: string; surfaces: string[]; input: { properties?: Record<string, unknown>; required?: string[] } }>
    }
    const ops = contract.operations.filter(o => o.surfaces.includes('bridge'))
    expect(ops.map(o => o.name).sort()).toEqual([...PLUGIN_BRIDGE_OPS].sort())
    for (const o of ops) {
      const { keys, required } = bridgeArgKeys(o.name as PluginBridgeOp)
      expect([...keys].sort(), o.name).toEqual(Object.keys(o.input.properties ?? {}).sort())
      // Exactly the contract's required ones (4原則の点検 2回目 #9): a name the bridge starts to require that the contract
      // does not would refuse a released screen's call with no contract check failing. The ones the bridge has always
      // required while the operation's input says optional are listed, and the list only shrinks.
      const extra = [...required].filter(k => !(o.input.required ?? []).includes(k)).sort()
      expect([...(o.input.required ?? [])].filter(k => !required.includes(k)), o.name).toEqual([])
      expect(extra, o.name).toEqual(BRIDGE_REQUIRES_BEYOND_CONTRACT[o.name] ?? [])
    }
    for (const [name, keys] of Object.entries(BRIDGE_REQUIRES_BEYOND_CONTRACT)) {
      const o = ops.find(x => x.name === name)
      expect(o, name).toBeDefined()
      expect(keys.every(k => !(o!.input.required ?? []).includes(k)), `${name}: listed but the contract requires it now — remove it from the list`).toBe(true)
    }
  })
})
