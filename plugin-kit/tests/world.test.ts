/**
 * The sample company against the record engine's own rules (server/src/services/record-engine/act.ts,
 * services/records.ts, services/approvals.ts): the cases the bridge contract test cannot see, because both of its
 * sides read this world. Each expectation is the engine's answer, written down here.
 */
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { loadPlugin } from '../src/load'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import type { Actor } from '../src/world'

const fresh = () => loadPlugin(SAMPLE_DIR, SAMPLE_DATA).world
const screen: Actor = { kind: 'human', via: { plugin: 'sample-corporate-sales', version: '0.1.0' } }
const code = (r: { ok: true } | { ok: false; body: { code?: string } }) => (r.ok ? 'ok' : r.body.code ?? 'no-code')

test('a choice argument outside its options is BAD_VALUE', async () => {
  const w = fresh()
  const r = await w.act(w.memberOf('u-tamura')!, screen, 'deal-000001', 'set_confidence', { expectedVersion: 0, args: { confidence: 'd' } })
  assert.equal(code(r), 'BAD_VALUE')
})

test('a correction that changes nothing writes no entry and keeps the version', async () => {
  const w = fresh()
  const r = await w.act(w.memberOf('u-tamura')!, screen, 'deal-000001', 'set_next', { expectedVersion: 0, args: { next_step: '見積もりを送る' } })
  assert.ok(r.ok)
  assert.equal((r.value as { entry: unknown }).entry, null)
  const again = await w.act(w.memberOf('u-tamura')!, screen, 'deal-000001', 'set_next', { expectedVersion: 0, args: { next_step: '電話する' } })
  assert.ok(again.ok)
})

test('a query of an unknown state, or ordered by a choice field, is refused', () => {
  const w = fresh()
  const m = w.memberOf('u-tamura')!
  assert.equal(w.query(m, { type: 'deal', state: ['archived'] }).ok, false)
  assert.equal(w.query(m, { type: 'deal', sort: { field: 'confidence' } }).ok, false)
  assert.equal(w.query(m, { type: 'deal', sort: { field: 'amount', order: 'desc' } }).ok, true)
})

test('linkedTo follows links both ways, two hops when asked, without the start', () => {
  const w = fresh()
  const m = w.memberOf('u-tamura')!
  const ids = (hops: number) => {
    const r = w.query(m, { type: 'deal', linkedTo: { id: 'deal-000001', hops } })
    return r.ok ? r.value.records.map(x => x.id).sort() : 'refused'
  }
  assert.deepEqual(ids(1), [])
  assert.deepEqual(ids(2), ['deal-000003'])
})

test('asking the same approval twice answers the first request, pending', async () => {
  const w = fresh()
  const m = w.memberOf('u-tamura')!
  const input = { expectedVersion: 0, fields: { amount: 1 } }
  const a = await w.requestApproval(m, screen, 'sample-corporate-sales', 'deal-000001', 'update_deal', input)
  const b = await w.requestApproval(m, screen, 'sample-corporate-sales', 'deal-000001', 'update_deal', input)
  assert.ok(a.ok && b.ok)
  const first = a.value as { approval: { id: string; state: string } }
  const second = b.value as { approval: { id: string }; existing: boolean }
  assert.equal(first.approval.state, 'pending')
  assert.equal(second.approval.id, first.approval.id)
  assert.equal(second.existing, true)
})
