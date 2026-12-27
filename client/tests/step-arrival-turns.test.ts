// A business plugin's step started by what arrives from outside (server step-arrivals.ts), the app's part: it is listed
// beside the steps a record waits at, claimed through its own door, held to its own record, and done once its AI ended its
// reply — no state says so. An older server's answer has none of it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAiTurnClaims } from '../electron/features/ai-turns/claims'
import { createRecordsApi } from '../electron/records/api'
import { createRunRegistry } from '../electron/records/runs'
import type { ExtraRecordTools, RecordToolProvider } from '../electron/records/tools'
import { pluginTurnCandidate } from '../shared/ai-turn-steps/plugin'
import { ARRIVAL_READ_TOOL, REPLY_WORDS, SETTLED_WORDS, parseStepArrivals } from '../shared/ai-turn-steps/step-arrival'

const PARCEL = 'parcel-0a1b2c3d4e5f'
const WAITING = 'parcel-111111111111'
const CONV = 'conv-arrival-0001'
const BASE = '/api/companies/acme'
const arrival = (arrivalId: string, recordId = PARCEL) => ({ arrivalId, recordId, pluginId: 'sample-shipping', step: 'prepare_parcel', label: '発送の準備', occurredAt: '2026-12-01T00:00:00.000Z' })
const STEP = { pluginId: 'sample-shipping', step: 'prepare_parcel', label: '発送の準備', start: 'ai_turn', procedure: 'steps/prepare_parcel.md', tools: ['records'], connectorRoles: [], actions: ['parcel.note_contents'], creates: ['task'] }

function world(answer: Record<string, unknown>, claimStatus = 201, given: Record<string, unknown> = {}) {
  const sent: Array<{ at: string; body: unknown }> = []
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetchIt = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const at = `${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`
    sent.push({ at, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null })
    if (at === `GET ${BASE}/me/plugin-step-turns`) return json(200, { data: answer })
    if (at === `GET ${BASE}/records/item/${PARCEL}`) return json(200, { data: { record: { id: PARCEL, type: 'parcel', state: 'packing', version: 4, title: '荷物' } } })
    if (at === `POST ${BASE}/step-arrival-claims`) {
      return claimStatus >= 400 ? json(claimStatus, { code: 'ARRIVAL_NOT_FOUND' }) : json(claimStatus, { data: { created: true, recordId: PARCEL, step: STEP, ...given,
        run: { id: 'run-a1', generation: 1, procedure: { pin: { source: 'plugin', pluginId: 'sample-shipping', version: '1.0.0', fingerprint: 'a'.repeat(64) } } } } })
    }
    if (at === `POST ${BASE}/ai-runs/run-a1/question`) return json(201, { data: { id: 'q-1' } })
    return at.endsWith('/finish') ? json(200, { data: {} }) : json(404, { code: 'NOT_FOUND' })
  }) as typeof fetch
  const runs = createRunRegistry()
  const stopped: string[] = []
  const base = { baseUrl: () => 'https://acb.example', cookies: () => ['s=1'] }
  const claims = createAiTurnClaims({
    ...base, records: createRecordsApi({ ...base, fetch: fetchIt, runOf: runs.runOf }), runs, deviceId: 'device-arrival-1', renewEveryMs: 3_600_000, fetch: fetchIt,
    agent: () => 'claude-code', windowOpen: () => true, aiAllowed: () => true, stopPolicyConfirmed: async () => true, log: { warn: () => {} }, readProcedure: async () => '# 発送の準備の手順',
    jobs: { stopTurn: (_c: string, why: string) => { stopped.push(why) } } as unknown as NonNullable<Parameters<typeof createAiTurnClaims>[0]['jobs']>,
  })
  return { claims, sent, stopped, finished: () => sent.filter(s => s.at.endsWith('/finish')).map(s => s.body) }
}

test('listed after the steps records wait at, one turn of a record at a time; a malformed one and an older server give none', async () => {
  const waiting = { recordId: WAITING, version: 2, pluginId: 'sample-shipping', step: 'pack', label: '詰める', start: 'ai_turn' }
  const w = world({ turns: [waiting], arrivals: [arrival('a-1'), arrival('a-2'), arrival('a-3', WAITING), { ...arrival('a/4'), recordId: 'parcel-222222222222' }] })
  const turns = await w.claims.pluginTurns('acme')
  assert.deepEqual(turns.map(t => [t.recordId, t.arrivalId]), [[WAITING, undefined], [PARCEL, 'a-1']])
  // Each arrival is a turn of its own, though its record did not change.
  assert.notEqual(pluginTurnCandidate(turns[1]).attemptKey, pluginTurnCandidate({ ...turns[1], arrivalId: 'a-2' }).attemptKey)
  assert.deepEqual(parseStepArrivals({ turns: [] }), [])
})

test('claimed through its own door; its AI reads what arrived and the records the server lets it, with what the step declares', async () => {
  const w = world({ turns: [], arrivals: [arrival('a-1')] })
  await w.claims.pluginTurns('acme')
  const claimed = await w.claims.claim('acme', PARCEL, 1, CONV)
  assert.ok(claimed.claimed && claimed.message?.includes('# 発送の準備の手順') && claimed.message.includes(ARRIVAL_READ_TOOL), JSON.stringify(claimed))
  assert.deepEqual(w.sent.filter(s => s.at.startsWith('POST')).map(s => [s.at, s.body]), [[`POST ${BASE}/step-arrival-claims`, { arrivalId: 'a-1', deviceId: 'device-arrival-1', conversationId: CONV }]])
  const may = w.claims.pluginStepTools(CONV, 'sample-shipping__prepare_parcel')
  assert.deepEqual([ARRIVAL_READ_TOOL, 'records_get', 'parcel__note_contents', 'records_create', 'records_query', 'parcel__send', 'mail_draft_create', 'ask_person'].map(n => may?.allowsRecordTool(n)),
    [true, true, true, true, true, false, false, false])
  assert.deepEqual(may?.builtinTools, [])

  const asked: string[] = []
  const provider = w.claims.runTools(CONV)[0] as RecordToolProvider
  const tools = await provider({ call: async (method: string, path: string) => { asked.push(`${method} ${path}`); return { event: 'order_placed' } } } as never)
  assert.equal(await tools?.execute(ARRIVAL_READ_TOOL, {}), '{"event":"order_placed"}')
  assert.deepEqual(asked, ['GET /arrival'])
  assert.deepEqual(w.claims.runTools('conv-other-0001'), [])
})

test('done once its AI ended its reply by itself, the record where it was; stopped before that, it is tried again', async () => {
  for (const [said, outcome, finish] of [
    ['用意しました', 'done', { generation: 1, outcome: 'done' }],
    [null, 'put-back', { generation: 1, outcome: 'failed', failure: { class: 'temporary', code: 'UNFINISHED' } }],
  ] as const) {
    const w = world({ turns: [], arrivals: [arrival('a-1')] })
    await w.claims.pluginTurns('acme')
    await w.claims.claim('acme', PARCEL, 1, CONV)
    w.claims.turnEnded(CONV, said)
    assert.equal((await w.claims.settle('acme', PARCEL)).outcome, outcome)
    assert.deepEqual(w.finished(), [finish])
    assert.deepEqual(w.claims.runTools(CONV), [])
  }
})

test('taken by another PC, or no longer its member\'s: no AI starts', async () => {
  const w = world({ turns: [], arrivals: [arrival('a-1')] }, 404)
  await w.claims.pluginTurns('acme')
  assert.deepEqual(await w.claims.claim('acme', PARCEL, 1, CONV), { claimed: false, reason: 'taken' })
  assert.equal(w.claims.pluginStepTools(CONV, 'sample-shipping__prepare_parcel'), null)
})

test('all that belongs to the record is over: under a key of its own, its AI told so, and nothing of what arrives from outside', async () => {
  const w = world({ turns: [], arrivals: [arrival('a-1', WAITING)], settled: [arrival('s-1')] })
  assert.deepEqual((await w.claims.pluginTurns('acme')).map(t => [t.recordId, t.arrivalId, t.startedBy]), [[WAITING, 'a-1', 'arrivals'], [PARCEL, 's-1', 'settled']])
  const claimed = await w.claims.claim('acme', PARCEL, 1, CONV)
  assert.ok(claimed.claimed && claimed.message?.includes(SETTLED_WORDS) && !claimed.message.includes(ARRIVAL_READ_TOOL), JSON.stringify(claimed))
  assert.deepEqual(w.sent.filter(s => s.at.startsWith('POST')).map(s => s.body), [{ arrivalId: 's-1', deviceId: 'device-arrival-1', conversationId: CONV }])
  assert.equal(w.claims.pluginStepTools(CONV, 'sample-shipping__prepare_parcel')?.allowsRecordTool(ARRIVAL_READ_TOOL), false)
})

test('an answer to a mail: under a key of its own, its AI told so, and it may read that answer', async () => {
  const w = world({ turns: [], arrivals: [arrival('a-1', WAITING)], replies: [arrival('r-1')] })
  assert.deepEqual((await w.claims.pluginTurns('acme')).map(t => [t.recordId, t.arrivalId, t.startedBy]), [[WAITING, 'a-1', 'arrivals'], [PARCEL, 'r-1', 'replies']])
  const claimed = await w.claims.claim('acme', PARCEL, 1, CONV)
  assert.ok(claimed.claimed && claimed.message?.includes(REPLY_WORDS), JSON.stringify(claimed))
  assert.equal(w.claims.pluginStepTools(CONV, 'sample-shipping__prepare_parcel')?.allowsRecordTool(ARRIVAL_READ_TOOL), true)
})

test('where the server says it can hand an answer on: its AI may ask, beside what arrived, and goes on with the answer; an older server\'s neither', async () => {
  const answered = { soFar: '箱を選んだ', answers: [{ question: '壊れ物ですか？', answer: 'はい', by: 'u-2', byName: '見本 二郎', heardFrom: null, heardFromName: null, at: '2026-12-02T00:00:00.000Z' }], withheld: 0 }
  for (const [key, own] of [['arrivals', true], ['replies', true], ['settled', false]] as const) {
    const w = world({ turns: [], arrivals: [], [key]: [{ ...arrival('g-1'), goesOnFrom: 'wait-1' }] }, 200, { questionsLeft: 2, continues: answered })
    const [turn] = await w.claims.pluginTurns('acme')
    // Another turn than the one that asked, though its record did not change.
    assert.notEqual(pluginTurnCandidate(turn).attemptKey, pluginTurnCandidate({ ...turn, goesOnFrom: undefined }).attemptKey)
    const claimed = await w.claims.claim('acme', PARCEL, 1, CONV)
    assert.ok(claimed.claimed && claimed.message?.includes('箱を選んだ') && claimed.message.includes('はい'), JSON.stringify(claimed))
    assert.deepEqual(w.sent.filter(s => s.at.startsWith('POST')).map(s => s.body), [{ arrivalId: 'g-1', deviceId: 'device-arrival-1', conversationId: CONV, continues: true }])
    const may = w.claims.pluginStepTools(CONV, 'sample-shipping__prepare_parcel')
    assert.deepEqual([may?.allowsRecordTool('ask_person'), may?.allowsRecordTool(ARRIVAL_READ_TOOL)], [true, own])
    const names = (await Promise.all(w.claims.runTools(CONV).map(async t => typeof t === 'function' ? await t({ call: async () => ({}) } as never) : t))).flatMap(t => t?.specs.map(s => s.name) ?? [])
    assert.deepEqual(names, [ARRIVAL_READ_TOOL, 'ask_person'])
    const asking = w.claims.runTools(CONV).find(t => typeof t !== 'function') as ExtraRecordTools
    await asking.execute('ask_person', { to: null, question: '急ぎですか？', looked: '注文', done: '箱' })
    await asking.execute('ask_person', { to: null, question: '急ぎですか？', looked: '注文', done: '箱' })
    assert.equal(w.sent.some(s => s.at.endsWith('/question')), true)
    assert.deepEqual(w.stopped, ['asked-person'])
  }
  const old = world({ turns: [], arrivals: [arrival('a-1')] })
  assert.equal((await old.claims.pluginTurns('acme'))[0].asksPeople, undefined)
  await old.claims.claim('acme', PARCEL, 1, CONV)
  assert.equal(old.claims.pluginStepTools(CONV, 'sample-shipping__prepare_parcel')?.allowsRecordTool('ask_person'), false)
})
