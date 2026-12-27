// ［AI に直してもらう］ on this PC (electron/features/ai-turns/correction-runs.ts), through the real claims: the server's correction
// run is the claim, what it runs with is read after it, and it is over only when the server took the AI's report.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createAiTurnClaims } from '../electron/features/ai-turns/claims'
import { createRecordsApi } from '../electron/records/api'
import type { ExtraRecordTools } from '../electron/records/tools'
import { createRunRegistry } from '../electron/records/runs'
import { aiTurnQueue } from '../shared/ai-turn-steps/registry'
import { nextAiTurn, logForToday } from '../src/features/chat/aiTurns'

const CO = 'acme'
const KEY = 'fix:run-a'
const CONV = 'conv-fix-0001'
const DEAL = 'deal-0a1b2c3d4e5f'
const STEP = 'sample-sales__prepare'
const PIN = { source: 'plugin', pluginId: 'sample-sales', version: '0.2.0', fingerprint: 'a'.repeat(64) }
const ASK = { words: '金額を 120 万円に直して', run: null }

function world(over: { answers?: Record<string, (body: Record<string, unknown>, nth: number) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>>; procedure?: string | null; stopPolicy?: boolean; policyAsked?: Promise<void> } = {}) {
  const calls: Array<{ call: string; body: Record<string, unknown> }> = []
  const stopped: string[] = []
  const pins: unknown[] = []
  const run = (id = 'run-b') => ({ id, generation: 1, step: STEP, recordId: DEAL, corrects: 'run-a', state: 'running', procedure: { pin: PIN } })
  const step = { pluginId: 'sample-sales', step: 'prepare', label: '送る物を用意する', start: 'person', procedure: 'steps/prepare.md', tools: ['records', 'plugin_operations', 'outbound_draft', 'web_research'], connectorRoles: [], pin: PIN }
  const answers: NonNullable<typeof over.answers> = {
    'POST /ai-runs/run-a/correct': () => ({ status: 201, body: { data: { run: run(), step } } }),
    'GET /ai-runs/run-b/prepared': () => ({ status: 200, body: { data: { prepared: { slots: [{ slot: 'thanks', kind: 'mail', id: 'out-1' }, { slot: 'deal', kind: 'operation', id: 'apr-1' }, { slot: 'x', kind: 'mail', id: null }] } } } }),
    [`GET /records/item/${DEAL}`]: () => ({ status: 200, body: { data: { record: { id: DEAL, type: 'deal', state: 'open', version: 7 } } } }),
    'POST /ai-runs/run-b/finish': body => ({ status: 200, body: { data: { run: { ...run(), state: body.outcome === 'done' ? 'done' : 'retry_wait' } } } }),
    'POST /ai-runs/run-b/stop-correcting': () => ({ status: 200, body: { data: { run: run() } } }),
    'POST /ai-runs/run-b/retry': () => ({ status: 200, body: { data: {} } }),
    ...over.answers,
  }
  const doFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname.replace(`/api/companies/${CO}`, '')
    const call = `${init?.method ?? 'GET'} ${path}`
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {}
    calls.push({ call, body })
    const a = await answers[call]?.(body, calls.filter(c => c.call === call).length) ?? { status: 404, body: { code: 'NOT_FOUND', error: '見つかりません' } }
    return new Response(JSON.stringify(a.body), { status: a.status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  const base = { baseUrl: () => 'https://acb.example', cookies: () => ['s=1'] }
  const runs = createRunRegistry()
  const claims = createAiTurnClaims({
    ...base, records: createRecordsApi({ ...base, fetch: doFetch, runOf: runs.runOf }), runs, deviceId: 'device-fix-0001', renewEveryMs: 3_600_000, fetch: doFetch,
    agent: () => 'claude-code', windowOpen: () => true, aiAllowed: () => true, stopPolicyConfirmed: async () => { await over.policyAsked; return over.stopPolicy ?? true }, log: { warn: () => {} },
    readProcedure: async (_c, pin) => { pins.push(pin); return over.procedure === undefined ? '# 用意の手順' : over.procedure },
    jobs: { stopTurn: (c: string) => { stopped.push(c) } } as unknown as NonNullable<Parameters<typeof createAiTurnClaims>[0]['jobs']>,
  })
  const claim = (conv = CONV, ask: { words: string; run: string | null } | null = ASK) => claims.claim(CO, KEY, 1, conv, null, ask)
  const reportOf = (conv = CONV) => { const [t] = claims.runTools(conv) as ExtraRecordTools[]; return t ? async (left: unknown) => JSON.parse(await t.execute('correction_report', { left }) as string) as { ok?: true; error?: string } : null }
  return { claims, claim, reportOf, calls, stopped, pins, runs, run, step, sent: (call: string) => calls.filter(c => c.call === call).map(c => c.body) }
}

test('the member asked: queued before everything else, without 「自動で進める」, and each press is a new try', () => {
  const ask = { of: 'run-a', correction: null, step: STEP, title: '架空製作所の直し', words: 'x', at: 5 }
  const queue = aiTurnQueue({ minutes: [], tasks: [], corrections: [ask, { ...ask, of: '../x' }], jobs: [], plugins: [{ recordId: DEAL, version: 1, pluginId: 'p', step: 's', runStep: 'p__s', label: 'L', auto: false, deliverableFolder: 'f' }] })
  assert.deepEqual(queue.map(c => c.id), [DEAL, KEY])
  const input = { settings: { enabled: false, dailyLimit: 1, stopAfterFailures: 3 }, agent: 'claude-code', agentReady: true, stopConfirmed: true, busy: false, queue, pass: null, now: 10 }
  const log = { ...logForToday(null, 10), runs: 99, attempts: { [`${KEY}#4`]: 9 } }
  assert.equal((nextAiTurn({ ...input, log }) as { run: { id: string } }).run.id, KEY)
  assert.equal((nextAiTurn({ ...input, log, settings: { ...input.settings, enabled: true } }) as { run: { id: string } }).run.id, KEY)
  // Even with room for the automatic ones: the member is waiting for this one.
  const room = { ...log, runs: 0 }
  assert.equal((nextAiTurn({ ...input, log: room, settings: { ...input.settings, enabled: true, dailyLimit: 9 } }) as { run: { id: string } }).run.id, KEY)
})

test('the claim is the server\'s correction; the AI gets the member\'s words, what the set holds and the procedure of that run\'s own pin', async () => {
  const w = world()
  const r = await w.claim()
  assert.ok(r.claimed)
  for (const said of [ASK.words, 'メールの下書き out-1', '承認のお願い apr-1', '用意の手順', 'version は 7', 'correction_report']) assert.ok(r.message?.includes(said), said)
  assert.deepEqual(w.pins, [PIN])
  // The words never go to the server.
  assert.deepEqual(w.sent('POST /ai-runs/run-a/correct'), [{ deviceId: 'device-fix-0001', conversationId: CONV }])
  assert.ok(!JSON.stringify(w.calls).includes('120'))
  assert.deepEqual(w.runs.runOf(CO, CONV), { id: 'run-b', generation: 1 })
})

test('its tools: the step\'s with nobody watching, and the one report — for that consultation and step only', async () => {
  const w = world()
  await w.claim()
  const tools = w.claims.pluginStepTools(CONV, STEP)
  assert.ok(tools)
  assert.deepEqual(['mail_draft_update', 'sample-sales__update_deal', 'correction_report', 'job_report'].map(n => tools.allowsRecordTool(n)), [true, true, true, false])
  assert.deepEqual(tools.builtinTools, [], 'web research reaches outside: never in a run nobody watches')
  assert.equal(w.claims.pluginStepTools(CONV, 'sample-sales__other'), null)
  assert.equal(w.claims.pluginStepTools('conv-other-001', STEP), null)
  assert.deepEqual(w.claims.runTools('conv-other-001'), [])
  assert.ok(w.claims.pluginStepWriteArea(CONV))
  assert.equal(w.claims.runsConversation(CONV), true)
})

test('nothing starts without a confirmed stop policy, or without the words', async () => {
  const off = world({ stopPolicy: false })
  assert.deepEqual(await off.claim(), { claimed: false, reason: 'not-allowed' })
  const w = world()
  assert.equal((await w.claim(CONV, null)).claimed, false)
  assert.equal((await w.claim(CONV, { words: '  ', run: null })).claimed, false)
  assert.deepEqual([off.calls, w.calls], [[], []])
})

test('done only by the report the server took: what is left goes with it, and nothing can be reported twice', async () => {
  const w = world()
  await w.claim()
  const report = w.reportOf()!
  assert.ok((await report(['a\nb'])).error, 'a line that is not one line goes back to the AI, the run goes on')
  assert.deepEqual(await report(['表紙の写真は直せませんでした']), { ok: true, note: '直しを終えました。これで終えてください。' })
  assert.deepEqual(w.sent('POST /ai-runs/run-b/finish'), [{ generation: 1, outcome: 'done', left: ['表紙の写真は直せませんでした'] }])
  assert.ok((await report([])).error)
  assert.equal(w.claims.pluginStepTools(CONV, STEP), null, 'no write after it ended')
  assert.deepEqual(await w.claims.settle(CO, KEY), { outcome: 'done' })
  assert.deepEqual(await w.claims.settle(CO, KEY), { outcome: 'unknown' })
  assert.equal(w.sent('POST /ai-runs/run-b/finish').length, 1)
})

test('a turn that only ended, and a report the server did not take, are not done', async () => {
  const ended = world()
  await ended.claim()
  assert.deepEqual(await ended.claims.settle(CO, KEY), { outcome: 'put-back' })
  assert.deepEqual(ended.sent('POST /ai-runs/run-b/finish'), [{ generation: 1, outcome: 'failed', failure: { class: 'temporary', code: 'UNFINISHED' } }])
  const refused = world({ answers: { 'POST /ai-runs/run-b/finish': () => ({ status: 409, body: { code: 'RUN_SUPERSEDED', error: 'x' } }) } })
  await refused.claim()
  assert.ok((await refused.reportOf()!([])).error)
  assert.deepEqual(await refused.claims.settle(CO, KEY), { outcome: 'unknown' })
  // Taken, but something it wrote is still to be made sure of: open on the server, so not done here.
  const unsure = world({ answers: { 'POST /ai-runs/run-b/finish': () => ({ status: 200, body: { data: { run: { id: 'run-b', state: 'waiting_reconcile' } } } }) } })
  await unsure.claim()
  assert.equal((await unsure.reportOf()!([])).ok, undefined)
  assert.notEqual((await unsure.claims.settle(CO, KEY)).outcome, 'done')
})

test('a report of an earlier consultation touches nothing of the correction that runs now', async () => {
  const w = world()
  await w.claim()
  const old = w.reportOf()!
  await w.claims.settle(CO, KEY)
  await w.claim('conv-fix-0002')
  assert.ok((await old([])).error)
  assert.equal(w.sent('POST /ai-runs/run-b/finish').length, 1)
  assert.deepEqual(await w.reportOf('conv-fix-0002')!([]), { ok: true, note: '直しを終えました。これで終えてください。' })
})

test('what cannot be read here starts nothing, gives the run back and says why', async () => {
  const cases = [world({ procedure: null }), world({ answers: { 'GET /ai-runs/run-b/prepared': () => ({ status: 500, body: {} }) } }), world({ answers: { 'POST /ai-runs/run-a/correct': () => ({ status: 201, body: { data: { run: { id: 'run-b', generation: 1, step: STEP, recordId: DEAL, procedure: { pin: PIN } }, step: null } } }) } })]
  for (const w of cases) {
    const r = await w.claim()
    assert.ok(!r.claimed && r.reason === 'taken' && r.said)
    assert.equal((w.sent('POST /ai-runs/run-b/finish')[0] as { outcome?: unknown }).outcome, 'failed')
    assert.equal(w.claims.pluginStepTools(CONV, STEP), null)
  }
})

test('the server\'s refusal is said in its own words; only no answer at all is tried again', async () => {
  const no = world({ answers: { 'POST /ai-runs/run-a/correct': () => ({ status: 409, body: { code: 'PRESS_IN_PROGRESS', error: 'いま送っているものがあります。' } }) } })
  assert.deepEqual(await no.claim(), { claimed: false, reason: 'taken', said: 'いま送っているものがあります。' })
  const down = world({ answers: { 'POST /ai-runs/run-a/correct': () => ({ status: 503, body: {} }) } })
  assert.deepEqual(await down.claim(), { claimed: false, reason: 'unavailable' })
})

test('one left halfway goes on by the member\'s press: given back to the AI first, the same correction', async () => {
  const waiting = { status: 409, body: { code: 'RUN_WAITING', error: '人の確認を待っています。' } }
  const w: ReturnType<typeof world> = world({ answers: { 'POST /ai-runs/run-a/correct': (_b, nth) => (nth === 1 ? waiting : { status: 200, body: { data: { run: w.run(), step: w.step } } }) } })
  assert.ok((await w.claim(CONV, { words: '続き', run: 'run-b' })).claimed)
  assert.equal(w.sent('POST /ai-runs/run-b/retry').length, 1)
  // Without an open correction as the card read it, nothing is given back.
  const none = world({ answers: { 'POST /ai-runs/run-a/correct': () => waiting } })
  assert.equal((await none.claim()).claimed, false)
  assert.ok(!none.calls.some(c => c.call.endsWith('/retry')))
})

test('［直すのをやめる］: the server ends it, then its AI stops; refused there, the AI goes on', async () => {
  const w = world()
  await w.claim()
  assert.deepEqual(await w.claims.stopCorrection(CO, KEY, null), { ok: true })
  assert.deepEqual(w.stopped, [CONV])
  assert.equal(w.claims.pluginStepTools(CONV, STEP), null)
  assert.equal(w.runs.runOf(CO, CONV), null)
  assert.equal(w.sent('POST /ai-runs/run-b/finish').length, 0)
  const busy = world({ answers: { 'POST /ai-runs/run-b/stop-correcting': () => ({ status: 409, body: { code: 'OPERATION_IN_PROGRESS', error: 'いま書き込んでいます。' } }) } })
  await busy.claim()
  assert.deepEqual(await busy.claims.stopCorrection(CO, KEY, 'run-b'), { ok: false, error: 'いま書き込んでいます。' })
  assert.deepEqual(busy.stopped, [])
  assert.ok(busy.claims.pluginStepTools(CONV, STEP))
  // One of another PC: only the server is asked.
  const other = world()
  assert.deepEqual(await other.claims.stopCorrection(CO, KEY, 'run-b'), { ok: true })
  assert.equal(other.sent('POST /ai-runs/run-b/stop-correcting').length, 1)
})

test('stopped while its claim is on the way: what the claim made is ended, no AI starts', async () => {
  let answer = () => {}
  const w: ReturnType<typeof world> = world({ answers: { 'POST /ai-runs/run-a/correct': async () => { await new Promise<void>(r => { answer = r }); return { status: 201, body: { data: { run: w.run(), step: w.step } } } } } })
  const claimed = w.claim()
  while (w.calls.length === 0) await new Promise(r => setTimeout(r, 1))
  const stop = w.claims.stopCorrection(CO, KEY, null)
  answer()
  assert.deepEqual(await stop, { ok: true })
  assert.equal((await claimed).claimed, false)
  assert.equal(w.sent('POST /ai-runs/run-b/stop-correcting').length, 1)
  assert.equal(w.claims.pluginStepTools(CONV, STEP), null)
})

test('stopped before the server was asked: nothing is; and a stop the server did not take is not said to have gone', async () => {
  let policy = () => {}
  const early = world({ policyAsked: new Promise<void>(r => { policy = r }) })
  const claimed = early.claim()
  const stop = early.claims.stopCorrection(CO, KEY, null)
  policy()
  assert.deepEqual([(await claimed).claimed, await stop, early.calls], [false, { ok: true }, []])

  let answer = () => {}
  const w: ReturnType<typeof world> = world({ answers: {
    'POST /ai-runs/run-a/correct': async () => { await new Promise<void>(r => { answer = r }); return { status: 201, body: { data: { run: w.run(), step: w.step } } } },
    'POST /ai-runs/run-b/stop-correcting': () => ({ status: 409, body: { code: 'RUN_NEEDS_RECONCILE', error: '確かめてから続きを進めます。' } }),
  } })
  const second = w.claim()
  while (w.calls.length === 0) await new Promise(r => setTimeout(r, 1))
  const refused = w.claims.stopCorrection(CO, KEY, null)
  answer()
  assert.deepEqual(await refused, { ok: false, error: '確かめてから続きを進めます。' })
  assert.equal((await second).claimed, false)
})
