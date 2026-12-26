// A computation's answer names records and people. A case writes the sample's ids, as it does for `acb-kit compute`; the
// test company has ids of its own, and `acb-kit test` compares the two as the same (a case that passes in one passes in the other).
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { parseCase } from '../src/real/cases'
import { runCase } from '../src/real/run-cases'
import type { RealWorld } from '../src/real/world'

const DEAL = '0b7e5f7e-2f4c-4a53-9d0e-6a1f0a2c9d11'
const OTHER = '5c1d2e3f-9a8b-4c7d-8e6f-1a2b3c4d5e6f'
const SATO = 'a81bc81b-dead-4e5d-abff-90865d1e13b1'

/** A test company whose computation always answers `answer`. */
function companyAnswering(answer: unknown): RealWorld {
  const req = async () => ({ status: 200, body: { success: true, data: { answer } }, data: { answer } })
  return {
    base: 'http://127.0.0.1:1', companyId: 'co', pluginId: 'p', userIds: { 'u-sato': SATO }, recordIds: { 'deal-000001': DEAL, 'deal-000002': OTHER }, hasOutside: false, outsideIds: {},
    as: () => req, sink: req, refusedOutside: () => [], serial: <T>(fn: () => Promise<T>) => fn(), notes: [], home: '/nowhere',
    reset: async () => {}, moveCore: async () => {}, close: async () => {},
  } as unknown as RealWorld
}
async function run(answer: unknown, wanted: string) {
  const parsed = parseCase('c.yaml', `name: 計算\nkind: example\nsteps:\n  - { as: u-sato, compute: forecast, expect: { answer: ${wanted} } }\n`)
  assert.ok(parsed.ok, JSON.stringify(parsed))
  return runCase(companyAnswering(answer), parsed.value, '0.1.0')
}
const REAL = { people: [{ person: SATO, total: 3 }], deals: [{ id: DEAL }], note: `${DEAL} を見る` }

test('計算の答えの見本の id は、そのまま書いても {record:…}・{user:…} で書いても、テスト会社の記録と人に合う', async () => {
  for (const wanted of [
    '{ people: [{ person: u-sato, total: 3 }], deals: [{ id: deal-000001 }], note: deal-000001 を見る }',
    '{ people: [{ person: "{user:u-sato}", total: 3 }], deals: [{ id: "{record:deal-000001}" }], note: "{record:deal-000001} を見る" }',
  ]) assert.deepEqual((await run(REAL, wanted)).failure, undefined, wanted)
})

test('ほかの記録や数が違えば落ち、違いは見本の id で言う', async () => {
  const r = await run(REAL, '{ people: [{ person: u-sato, total: 3 }], deals: [{ id: deal-000002 }], note: deal-000001 を見る }')
  assert.equal(r.pass, false)
  assert.match(String(r.failure?.got.answer), /"id":"deal-000001"/)
})
