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

test('ケースの中で作った記録は {record:名前} で書く。同じ名前の題を、その記録の id とは取り違えない', async () => {
  const made = 'c0a8012e-7b1d-4f7e-9a35-0d2f6f1f7a10'
  const text = (wanted: string) => `name: 計算\nkind: example\nsteps:\n  - { as: u-sato, act: go, record: deal-000001, save: 月の行 }\n  - { as: u-sato, compute: f, expect: { answer: { row: "${wanted}" } } }\n`
  const passes = async (row: string, wanted: string) => {
    const parsed = parseCase('c.yaml', text(wanted))
    assert.ok(parsed.ok, JSON.stringify(parsed))
    const w = companyAnswering({ row })
    const answers = w.as('u-sato')
    const req = async (method: string, path: string, body?: unknown) => (path.endsWith('/actions/go') ? { status: 200, body: { success: true, data: {} }, data: { record: { id: made } } } : answers(method as 'GET', path, body))
    return (await runCase({ ...w, as: () => req } as unknown as RealWorld, parsed.value, '0.1.0')).pass
  }
  assert.equal(await passes(made, '{record:月の行}'), true)
  assert.equal(await passes('月の行', '{record:月の行}'), false)
})
