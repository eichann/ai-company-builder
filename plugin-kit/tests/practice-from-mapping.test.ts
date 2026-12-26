// The practice outside service has the properties, choices and pipelines the plugin's own mapping names, so no mapping is
// written for practice alone; and it stays as strict as the company's own: what is not named there is refused.
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { createFakeHubSpot } from '../../server/tests/fakes/hubspot/fake-hubspot'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { checkFolder } from '../src/checker'
import type { TypeDefinition } from '../src/contract'
import { loadFixture, madeNotes, mappingOf, sinkSeed, type Fixture } from '../src/real/fixture'

const KEY = 'pat-fake-kit-practice'
interface Property { name: string; type: string; options: { value: string }[] }

function practice(seed: ReturnType<typeof sinkSeed>['seed']) {
  const fake = createFakeHubSpot({ seed, controlRoutes: true })
  fake.addKey(KEY)
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fake.app.request(path, { method, headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
    return { status: r.status, body: await r.json() as Record<string, never> }
  }
  return {
    call,
    write: async (id: string, properties: Record<string, unknown>) => (await call('PATCH', `/crm/v3/objects/deals/${id}`, { properties })).status,
    property: async (name: string) => ((await call('GET', '/crm/v3/properties/deals')).body as unknown as { results: Property[] }).results.find(p => p.name === name),
    made: async () => ((await call('GET', '/__fake/made')).body as unknown as { made: string[] }).made,
  }
}

const field = (kind: string, options?: string[]) => ({ label: kind, kind, source: 'server', ...(options ? { options } : {}) })
const type = (fields: Record<string, unknown>) => ({ fields }) as unknown as TypeDefinition
const company = (fields: Record<string, unknown>, title: string) => ({
  data: { people: [{ id: 'u-a', name: '見本 一郎' }], records: [{ id: 'rec-000001', type: 'thing', title, state: 'open', fields }], real: { outsidePeople: { staff: { 501: 'u-a' } } } },
  connectorDir: null, mappingText: null,
}) as unknown as Fixture

/** Two businesses with nothing in common but the mapping's form. */
const BUSINESSES = [
  {
    name: '採用', fixture: company({ stage: 'met', rank: 'top', start: '2027-04-01', wage: 280000 }, '見本 花子'),
    type: type({ stage: field('choice', ['met', 'offered']), rank: field('choice', ['top', 'next']), start: field('date'), wage: field('number') }),
    mapping: 'deal:\n  import:\n    pipelines: [hiring]\n  fields:\n    title: { from: dealname, write: false }\n    stage: { from: dealstage, write: true, values: { first_meeting: met, offer: offered } }\n    rank: { from: hiring_rank, write: true, values: { S: top, A: next } }\n    start: { from: start_day, write: true }\n    wage: { from: monthly_wage, write: true }\n',
    choice: ['hiring_rank', 'A', 'B'], stage: ['offer', 'appointmentscheduled'], pipeline: 'hiring', bad: [{ start_day: '来春' }, { start_day: '2027-04-01T09:00:00Z' }, { start_day: '2027-02-30' }, { monthly_wage: '28万円' }, { pipeline: 'default' }],
  },
  {
    name: '設備の修理', fixture: company({ urgency: 'today', keeper: 'u-a', paid: true }, '空調 3階'),
    type: type({ urgency: field('choice', ['today', 'later']), keeper: field('person'), paid: field('boolean') }),
    mapping: 'deal:\n  fields:\n    title: { from: dealname, write: false }\n    urgency: { from: urgency, write: true }\n    keeper: { from: repair_keeper, write: true, people: staff }\n    paid: { from: paid_already, write: true }\n    typo: { from: hs_next_stepp, write: true }\n',
    choice: ['urgency', 'later', 'soon'], stage: ['contractsent', 'first_meeting'], pipeline: 'default', bad: [{ repair_keeper: '502' }, { paid_already: 'はい' }, { hs_next_stepp: 'x' }],
  },
]

for (const b of BUSINESSES) {
  test(`練習用のつなぎ先は、読み替え表の項目・選択肢・段階を初めから持ち、書いていない値は断る（${b.name}）`, async () => {
    const { seed, outsideIds } = sinkSeed(b.fixture, b.mapping, { deal: 'thing' }, { thing: b.type })
    const p = practice(seed)
    const id = outsideIds['rec-000001']
    const [name, taken, other] = b.choice
    assert.ok(await p.property(name))
    assert.equal(await p.write(id, { [name]: taken }), 200)
    assert.equal(await p.write(id, { [name]: other }), 400)
    assert.equal(await p.write(id, { dealstage: b.stage[0] }), 200)
    assert.equal(await p.write(id, { dealstage: b.stage[1] }), 400)
    for (const bad of b.bad) assert.equal(await p.write(id, bad), 400, JSON.stringify(bad))
    const now = (await p.call('GET', `/crm/v3/objects/deals/${id}?properties=pipeline`)).body as unknown as { properties: { pipeline: string } }
    assert.equal(now.properties.pipeline, b.pipeline)
    assert.ok((await p.made()).some(m => m.startsWith(name)))
    assert.ok(madeNotes({ made: await p.made() })[0].includes(name))
  })
}

test('標準の項目だけの読み替え表では、練習用のつなぎ先は今までどおりで、何も言わない', async () => {
  const { seed } = sinkSeed(loadFixture(SAMPLE_DATA), mappingOf(SAMPLE_DIR)!, { deal: 'deal', company: 'customer' }, checkFolder(SAMPLE_DIR, SAMPLE_DATA).types)
  assert.deepEqual(await practice(seed).made(), [])
  // An older core's practice service does not answer the question.
  assert.deepEqual([...madeNotes(null), ...madeNotes({ error: 'x' })], [])
})
