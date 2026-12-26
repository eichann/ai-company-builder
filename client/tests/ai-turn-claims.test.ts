// Automatic 「AI の番」 (ai-turns.md), main's part: the claim before the AI starts and the settle
// after it. A fake company server keeps one minutes record with a version (compare-and-set like
// the record engine) and counts what reached it; it also keeps the execution run (S10b) the way the
// server does: one holder per record and step, a generation, finish with a failure class.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAiTurnClaims, type AiTurnClaimsDeps } from '../electron/features/ai-turns/claims'
import { createRecordsApi, operationKeyOf } from '../electron/records/api'
import { createRunRegistry } from '../electron/records/runs'
import { safeLogText, type LogFields } from '../electron/app-log'

const COMPANY = 'acme'
const RECORD = 'minutes-0a1b2c3d4e5f6071'
const MINUTES = RECORD
const INTERACTION = 'interaction-0a1b2c3d4e5f6071'
const REPLY_REQUEST = 'reply_request-0a1b2c3d4e5f6071'
const TASK = 'task-0a1b2c3d4e5f6071'

function fakeServer(initial: { state: string; version: number; title?: string } = { state: 'received', version: 3 }, autoRun?: unknown, RECORD = MINUTES, ownAutoRun?: boolean | 'broken') {
  const record = { ...initial }
  const calls: string[] = []
  const tokens: Array<{ conversationId: string; agent: string; scope: string; run?: { id: string; generation: number } }> = []
  const run = { id: 'run-1', generation: 0, holder: null as string | null, state: 'none', finished: [] as unknown[], keys: [] as Array<string | null>, steps: [] as string[] }
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
    calls.push(`${method} ${url.pathname}`)
    if (url.pathname === `/api/companies/${COMPANY}/me/record-tokens` && method === 'POST') {
      tokens.push(body)
      return json(201, { data: { token: `acb_rec_${tokens.length}`, tokenId: `t${tokens.length}`, scope: body.scope } })
    }
    if (url.pathname.startsWith(`/api/companies/${COMPANY}/me/record-tokens/`)) return json(200, { data: {} })
    if (url.pathname === `/api/companies/${COMPANY}/ai-run-claims` && method === 'POST') {
      if (run.state === 'waiting_person') return json(409, { code: 'RUN_WAITING' })
      if (run.state === 'running' && run.holder !== body.deviceId) return json(409, { code: 'RUN_CLAIMED' })
      run.state = 'running'
      run.steps.push(body.step)
      run.holder = body.deviceId
      run.generation += 1
      return json(run.generation === 1 ? 201 : 200, { data: { run: { id: run.id, generation: run.generation } } })
    }
    if (url.pathname === `/api/companies/${COMPANY}/ai-runs/${run.id}/finish` && method === 'POST') {
      run.finished.push(body)
      run.state = body.outcome === 'done' ? 'done' : body.failure.class === 'bad-input' ? 'waiting_person' : 'retry_later'
      // The server puts an unfinished reading back itself (the ledger names the run).
      if (body.outcome === 'failed' && record.state === 'reading') { record.state = 'received'; record.version += 1 }
      return json(200, { data: { run } })
    }
    if (url.pathname === `/api/companies/${COMPANY}/ai-runs` && method === 'GET') return json(200, { data: { runs: [{ id: run.id, recordId: RECORD }] } })
    if (url.pathname === `/api/companies/${COMPANY}/ai-runs/${run.id}/retry` && method === 'POST') {
      run.state = 'open'
      return json(200, { data: { run } })
    }
    const act = url.pathname.match(/\/api\/records-ai\/item\/([^/]+)\/actions\/([a-z_]+)$/)
    if (act && method === 'POST') {
      assert.match(String(new Headers(init?.headers).get('Authorization')), /^Bearer acb_rec_/)
      run.keys.push(new Headers(init?.headers).get('Idempotency-Key'))
      if (body.expectedVersion !== record.version) return json(409, { error: 'ほかの人が先に変えました', code: 'VERSION_CONFLICT' })
      const starts: Record<string, [string, string]> = { start_reading: ['received', 'reading'] }
      if (!starts[act[2]] || record.state !== starts[act[2]][0]) return json(409, { error: 'できません', code: 'BAD_STATE' })
      record.state = starts[act[2]][1]
      record.version += 1
      return json(200, { data: { record } })
    }
    if (url.pathname === `/api/companies/${COMPANY}/task-settings` && method === 'GET' && autoRun) {
      return json(200, { success: true, data: { settings: { autoRun }, canEdit: false, updatedAt: null, updatedBy: null, updatedByName: null } })
    }
    if (url.pathname === `/api/companies/${COMPANY}/me/work-switches` && method === 'GET' && ownAutoRun !== undefined) {
      if (ownAutoRun === 'broken') return json(500, { error: 'x' })
      return json(200, { success: true, data: { autoRun: { on: ownAutoRun, allowed: true, companyDefault: true, chosen: ownAutoRun } } })
    }
    if (url.pathname === `/api/companies/${COMPANY}/records/item/${RECORD}` && method === 'GET') return json(200, { data: { record } })
    if (url.pathname === `/api/companies/${COMPANY}/records/item/${RECORD}/actions/retry` && method === 'POST') {
      if (body.expectedVersion !== record.version || record.state !== 'reading') return json(409, { code: 'VERSION_CONFLICT' })
      record.state = 'received'
      record.version += 1
      return json(200, { data: { record } })
    }
    return json(404, { code: 'NOT_FOUND' })
  }) as typeof fetch
  return { record, calls, tokens, run, fetch }
}

let devices = 0
function claimsFor(server: ReturnType<typeof fakeServer>, over: Partial<AiTurnClaimsDeps> = {}) {
  const base = { baseUrl: () => 'https://acb.example', cookies: () => ['s=1'] }
  const runs = createRunRegistry()
  return createAiTurnClaims({
    ...base,
    records: createRecordsApi({ ...base, fetch: server.fetch, runOf: runs.runOf }),
    runs,
    deviceId: `device-${++devices}`,
    renewEveryMs: 3_600_000,
    fetch: server.fetch,
    agent: () => 'claude-code',
    windowOpen: () => true,
    aiAllowed: () => true,
    stopPolicyConfirmed: async () => true,
    log: { warn: () => {} },
    ...over,
  })
}

// `RUN_WAITING` is two things: a person is waited for, or a failure that passes by itself is waited out (a procedure not synced yet).
test('a run waiting out a failure is asked for again when its time comes; one that waits for a person is not', async () => {
  const server = fakeServer()
  const NOW = Date.parse('2026-12-26T03:00:00Z')
  const refusing = (run: unknown) => claimsFor(server, {
    wallNow: () => NOW,
    fetch: (async (url: RequestInfo | URL, init?: RequestInit) => (String(url).endsWith('/ai-run-claims')
      ? new Response(JSON.stringify({ error: 'x', code: 'RUN_WAITING', run }), { status: 409 }) : server.fetch(url, init))) as typeof fetch,
  }).claim(COMPANY, RECORD, 3, 'conversation-aaaa')
  const later = (retryAfterMs: number) => ({ claimed: false, reason: 'unavailable', retryAfterMs })
  assert.deepEqual(await refusing({ state: 'retry_later', retryAt: '2026-12-26T03:02:00Z' }), later(120_000))
  // The clocks differ, or the time cannot be read: neither every moment nor far away.
  assert.deepEqual(await refusing({ state: 'retry_later', retryAt: '2026-12-26T02:00:00Z' }), later(30_000))
  assert.deepEqual(await refusing({ state: 'retry_later', retryAt: '2026-12-27T03:00:00Z' }), later(300_000))
  assert.deepEqual(await refusing({ state: 'retry_later' }), later(30_000))
  for (const run of [{ state: 'waiting_person' }, undefined, null]) assert.deepEqual(await refusing(run), { claimed: false, reason: 'taken' })
})

test('two PCs claim the same AI turn at the same version: exactly one wins, the other runs nothing', async () => {
  const server = fakeServer()
  const pcA = claimsFor(server)
  const pcB = claimsFor(server)
  const [a, b] = await Promise.all([
    pcA.claim(COMPANY, RECORD, 3, 'conversation-aaaa'),
    pcB.claim(COMPANY, RECORD, 3, 'conversation-bbbb'),
  ])
  assert.deepEqual([a, b].filter(r => r.claimed).length, 1)
  assert.deepEqual([a, b].find(r => !r.claimed), { claimed: false, reason: 'taken' })
  assert.deepEqual(server.record, { state: 'reading', version: 4 })
  // The server's run decided first: the loser never got a token. The winner's claim is the AI's
  // (an act token for that consultation, bound to the run), never the session.
  assert.deepEqual(server.tokens.map(t => [t.agent, t.scope, t.run]), [['claude-code', 'act', { id: 'run-1', generation: 1 }]])
  await pcA.settle(COMPANY, RECORD)
  await pcB.settle(COMPANY, RECORD)
})

test('a write the server already did for this run (same key) is read back, not done again: the AI sees the same answer', async () => {
  const seen: string[] = []
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    seen.push(`${init?.method ?? 'GET'} ${url.pathname}`)
    if (url.pathname.endsWith('/me/record-tokens')) return json(201, { data: { token: 'acb_rec_x', tokenId: 't1', scope: 'act' } })
    if (url.pathname === '/api/records-ai/outbound') return json(200, { data: { replayed: true, operationKey: 'k', ref: { kind: 'outbound', id: 'outbound_message-abc123' } } })
    if (url.pathname === '/api/records-ai/outbound/outbound_message-abc123') return json(200, { data: { draft: { id: 'outbound_message-abc123' } } })
    return json(200, { data: {} })
  }) as typeof fetch
  const runs = createRunRegistry()
  runs.set(COMPANY, 'conversation-aaaa', { id: 'run-1', generation: 2 })
  const api = createRecordsApi({ baseUrl: () => 'https://acb.example', cookies: () => ['s=1'], fetch, runOf: runs.runOf })
  const access = (await api.openTurn(COMPANY, { conversationId: 'conversation-aaaa', agent: 'claude-code', scope: 'act' }))!
  assert.deepEqual(await access.call('POST', '/outbound', { subject: 'お礼' }), { draft: { id: 'outbound_message-abc123' } })
  assert.deepEqual(seen.slice(1), ['POST /api/records-ai/outbound', 'GET /api/records-ai/outbound/outbound_message-abc123'])
})

test('a run-bound token sends every write with an idempotency key made from the request itself', async () => {
  const server = fakeServer()
  const pc = claimsFor(server)
  assert.deepEqual(await pc.claim(COMPANY, RECORD, 3, 'conversation-aaaa'), { claimed: true, version: 4 })
  const body = { expectedVersion: 3 }
  assert.deepEqual(server.run.keys, [operationKeyOf('POST', `/item/${RECORD}/actions/start_reading`, body)])
  // The same request from another PC redoing the step carries the same key (the server answers what the first made).
  assert.equal(operationKeyOf('POST', '/item', { b: 1, a: [2] }), operationKeyOf('POST', '/item', { a: [2], b: 1 }))
  assert.notEqual(operationKeyOf('POST', '/item', { a: 1 }), operationKeyOf('POST', '/item', { a: 2 }))
  await pc.settle(COMPANY, RECORD)
})

test('at a sign-out a run is let go: not renewed on, and the same person signed in again within its five minutes takes it up', async () => {
  const server = fakeServer()
  const runs = createRunRegistry()
  const pc = claimsFor(server, { runs, renewEveryMs: 5 })
  const renewals = () => server.calls.filter(c => c.endsWith('/renew')).length
  assert.deepEqual(await pc.claim(COMPANY, RECORD, 3, 'conversation-aaaa'), { claimed: true, version: 4 })
  while (renewals() === 0) await new Promise(r => setTimeout(r, 5))
  pc.signedOut()
  assert.equal(pc.runsConversation('conversation-aaaa'), false)
  assert.equal(runs.runOf(COMPANY, 'conversation-aaaa'), null)
  const before = renewals()
  await new Promise(r => setTimeout(r, 50))
  assert.equal(renewals(), before)
  // Its reading was put back by the server once the claim ran out.
  Object.assign(server.record, { state: 'received', version: 5 })
  assert.deepEqual(await pc.claim(COMPANY, RECORD, 5, 'conversation-bbbb'), { claimed: true, version: 6 })
  await pc.settle(COMPANY, RECORD)
})

test('a claim answered only after its person signed out is held by nobody', async () => {
  const server = fakeServer()
  let answer!: () => void
  const held = new Promise<void>(r => { answer = r })
  const pc = claimsFor(server, { fetch: (async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).endsWith('/ai-run-claims')) await held
    return server.fetch(url, init)
  }) as typeof fetch })
  const claiming = pc.claim(COMPANY, RECORD, 3, 'conversation-aaaa')
  while (!server.calls.some(c => c.includes('/records/item/'))) await new Promise(r => setTimeout(r, 1))
  pc.signedOut()
  answer()
  assert.deepEqual(await claiming, { claimed: false, reason: 'unavailable' })
  assert.equal(pc.runsConversation('conversation-aaaa'), false)
})

test('a run the server holds for a person is not started; 「もう一度」 gives it back on the server', async () => {
  const server = fakeServer()
  server.run.state = 'waiting_person'
  const pc = claimsFor(server)
  assert.deepEqual(await pc.claim(COMPANY, RECORD, 3, 'conversation-aaaa'), { claimed: false, reason: 'taken' })
  assert.ok(!server.calls.some(c => c.includes('/actions/')))
  assert.deepEqual(await pc.retry(COMPANY, RECORD), { ok: true })
  assert.equal(server.run.state, 'open')
  assert.deepEqual(await pc.claim(COMPANY, RECORD, 3, 'conversation-aaaa'), { claimed: true, version: 4 })
  await pc.settle(COMPANY, RECORD)
})

test('after the turn the run is finished with its class: done, the AI could not (a person), unfinished (later)', async () => {
  for (const [after, expected] of [
    [{ state: 'read', version: 5 }, { outcome: 'done' }],
    [{ state: 'failed', version: 5 }, { outcome: 'failed', failure: { class: 'bad-input', code: 'AI_COULD_NOT_FINISH' } }],
    [{ state: 'reading', version: 4 }, { outcome: 'failed', failure: { class: 'temporary', code: 'UNFINISHED' } }],
  ] as const) {
    const server = fakeServer()
    const pc = claimsFor(server)
    assert.deepEqual(await pc.claim(COMPANY, RECORD, 3, 'conversation-aaaa'), { claimed: true, version: 4 })
    Object.assign(server.record, after)
    await pc.settle(COMPANY, RECORD)
    assert.deepEqual(server.run.finished, [{ generation: 1, ...expected }])
  }
})

test('a finish refused because the claim was lost (the PC slept past its lease): sent once, never again, and nothing put back', async () => {
  for (const [after, outcome] of [[{ state: 'read', version: 5 }, 'done'], [{ state: 'reading', version: 4 }, 'unknown']] as const) {
    const server = fakeServer()
    const warned: string[] = []
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith(`/ai-runs/${server.run.id}/finish`)) {
        server.calls.push(`${init?.method} finish`)
        return new Response(JSON.stringify({ error: 'x', code: 'RUN_SUPERSEDED' }), { status: 409, headers: { 'content-type': 'application/json' } })
      }
      return server.fetch(input, init)
    }) as typeof globalThis.fetch
    const pc = claimsFor(server, { fetch, log: { warn: (m: string, fields?: object) => { warned.push(safeLogText(m, fields as LogFields)) } } })
    assert.deepEqual(await pc.claim(COMPANY, RECORD, 3, 'conversation-aaaa'), { claimed: true, version: 4 })
    Object.assign(server.record, after)
    // A done record is done. One still reading is not put back by this PC (another PC may hold it by now; the server's
    // clock puts a stale reading back). Never a second finish.
    assert.deepEqual((await pc.settle(COMPANY, RECORD)).outcome, outcome)
    assert.ok(!server.calls.some(c => c.endsWith('/actions/retry')))
    assert.deepEqual(server.record, after)
    assert.deepEqual(warned, ['[ai-turns] finish run: answered status=409'])
    await pc.settle(COMPANY, RECORD)
    assert.equal(server.calls.filter(c => c === 'POST finish').length, 1)
  }
})

test('Codex, a closed main window or the emergency stop: nothing is claimed and the server is not asked', async () => {
  for (const over of [{ agent: () => 'codex' as const }, { agent: () => 'api-key' as const }, { windowOpen: () => false }, { aiAllowed: () => false }]) {
    const server = fakeServer()
    assert.deepEqual(await claimsFor(server, over).claim(COMPANY, RECORD, 3, 'conversation-aaaa'), { claimed: false, reason: 'not-allowed' })
    assert.deepEqual(server.calls, [])
    assert.deepEqual(server.record, { state: 'received', version: 3 })
  }
})

test('a stop policy the server has not confirmed: nothing is claimed and the server is not asked (owner decision 2026-11-09)', async () => {
  const server = fakeServer()
  const asked: string[] = []
  const claims = claimsFor(server, { stopPolicyConfirmed: async companyId => { asked.push(companyId); return false } })
  assert.deepEqual(await claims.claim(COMPANY, RECORD, 3, 'conversation-aaaa'), { claimed: false, reason: 'not-allowed' })
  assert.deepEqual(asked, [COMPANY])
  assert.deepEqual(server.calls, [])
  assert.deepEqual(server.record, { state: 'received', version: 3 })
  // A check that fails counts as not confirmed.
  const broken = claimsFor(server, { stopPolicyConfirmed: async () => { throw new Error('boom') } })
  assert.deepEqual(await broken.claim(COMPANY, RECORD, 3, 'conversation-aaaa'), { claimed: false, reason: 'not-allowed' })
  assert.deepEqual(server.calls, [])
})

test('a record kind without a step is never claimed and the server is not asked', async () => {
  const server = fakeServer()
  assert.equal((await claimsFor(server).claim(COMPANY, 'decision-0a1b2c3d4e5f', 3, 'conversation-aaaa')).claimed, false)
  assert.deepEqual(server.calls, [])
})

test('after the turn: a reading left unfinished goes back to 「AI の番」; a finished one is left alone', async () => {
  const unfinished = fakeServer({ state: 'reading', version: 4 })
  assert.deepEqual(await claimsFor(unfinished).settle(COMPANY, RECORD), { outcome: 'put-back' })
  assert.deepEqual(unfinished.record, { state: 'received', version: 5 })

  const finished = fakeServer({ state: 'read', version: 6 })
  assert.deepEqual(await claimsFor(finished).settle(COMPANY, RECORD), { outcome: 'done' })
  assert.ok(!finished.calls.some(c => c.endsWith('/actions/retry')))
})

test("「自動で進める」 comes from the company's task settings (S6); not readable means off, never a guess", async () => {
  const on = fakeServer(undefined, { enabled: true, dailyLimit: 12, stopAfterFailures: 2 })
  assert.deepEqual(await claimsFor(on).settings(COMPANY), { enabled: true, dailyLimit: 12, stopAfterFailures: 2 })
  const off = fakeServer(undefined, { enabled: false, dailyLimit: 30, stopAfterFailures: 3 })
  assert.equal((await claimsFor(off).settings(COMPANY)).enabled, false)
  // (An older server without the member's own switch: the company's switch as before.)
  // An older server without the settings (404), or offline: nothing runs by itself.
  assert.equal((await claimsFor(fakeServer()).settings(COMPANY)).enabled, false)
})

test('「自動で進める」 is the member\'s own switch on their PC (work-switches.ts), within the company\'s; unreadable means off', async () => {
  const company = { enabled: true, dailyLimit: 12, stopAfterFailures: 2 }
  assert.deepEqual(await claimsFor(fakeServer(undefined, company, MINUTES, false)).settings(COMPANY), { ...company, enabled: false })
  assert.deepEqual(await claimsFor(fakeServer(undefined, company, MINUTES, true)).settings(COMPANY), company)
  assert.equal((await claimsFor(fakeServer(undefined, company, MINUTES, 'broken')).settings(COMPANY)).enabled, false)
  // The company not allowing it wins over the member's own (stored) choice.
  assert.equal((await claimsFor(fakeServer(undefined, { ...company, enabled: false }, MINUTES, true)).settings(COMPANY)).enabled, false)
})

test('a notice older than the record (an earlier run was put back): the claim starts it at the version now and says which', async () => {
  // The notice saw version 2; two put-backs later the record is at 6. Claiming at 2 was refused forever.
  const server = fakeServer({ state: 'received', version: 6 })
  const pc = claimsFor(server)
  assert.deepEqual(await pc.claim(COMPANY, RECORD, 2, 'conversation-aaaa'), { claimed: true, version: 7 })
  assert.deepEqual(server.record, { state: 'reading', version: 7 })
  await pc.settle(COMPANY, RECORD)
})

test('a record another PC already finished: nothing is claimed and the notices are read again at once', async () => {
  const server = fakeServer({ state: 'read', version: 5 })
  const moved: string[] = []
  const pc = claimsFor(server, { recordMovedOn: companyId => moved.push(companyId) })
  assert.deepEqual(await pc.claim(COMPANY, RECORD, 3, 'conversation-aaaa'), { claimed: false, reason: 'taken' })
  assert.ok(!server.calls.some(c => c.endsWith('/ai-run-claims') || c.includes('/actions/')))
  assert.deepEqual(moved, [COMPANY])
})

test('an unfinished run is put back by finishing it on the server, never as the member\'s own retry', async () => {
  const server = fakeServer()
  const pc = claimsFor(server)
  assert.equal((await pc.claim(COMPANY, RECORD, 3, 'conversation-aaaa')).claimed, true)
  assert.deepEqual(await pc.settle(COMPANY, RECORD), { outcome: 'put-back' })
  assert.deepEqual(server.record, { state: 'received', version: 5 })
  assert.ok(!server.calls.some(c => c.endsWith('/records/item/' + RECORD + '/actions/retry')))
})

test('a kind without a start mark (an incoming message in 届いた): the server\'s run alone is the claim, no record action; left in 届いた it is given back', async () => {
  const server = fakeServer({ state: 'received', version: 2 }, undefined, INTERACTION)
  const pcA = claimsFor(server)
  const pcB = claimsFor(server)
  const [a, b] = await Promise.all([pcA.claim(COMPANY, INTERACTION, 2, 'conversation-aaaa'), pcB.claim(COMPANY, INTERACTION, 2, 'conversation-bbbb')])
  const won = [a, b].filter(r => r.claimed)
  // One PC; the version the claim read is what the AI judges at (nothing moved it).
  assert.deepEqual(won, [{ claimed: true, version: 2 }])
  assert.equal(server.calls.filter(c => c.includes('/api/records-ai/item/')).length, 0)
  assert.deepEqual(server.record, { state: 'received', version: 2 })
  // The AI stopped without judging: the run is finished as temporary and the record is back in 「AI の番」.
  const winner = a.claimed ? pcA : pcB
  assert.deepEqual(await winner.settle(COMPANY, INTERACTION), { outcome: 'put-back' })
  assert.deepEqual(server.run.finished.at(-1), { generation: 1, outcome: 'failed', failure: { class: 'temporary', code: 'UNFINISHED' } })
  // Judged (handled): done.
  const again = fakeServer({ state: 'received', version: 2 }, undefined, INTERACTION)
  const pc = claimsFor(again)
  assert.equal((await pc.claim(COMPANY, INTERACTION, 2, 'conversation-cccc')).claimed, true)
  again.record.state = 'handled'
  assert.deepEqual(await pc.settle(COMPANY, INTERACTION), { outcome: 'done' })
})

// Owner FB 2026-11-05: the run names a message that came without a subject; the runner renames its consultation from this.
test('settle answers the record\'s title as read after the run (the AI may have named it)', async () => {
  const server = fakeServer({ state: 'received', version: 2, title: '（件名なし）' }, undefined, INTERACTION)
  const pc = claimsFor(server)
  assert.equal((await pc.claim(COMPANY, INTERACTION, 2, 'conversation-aaaa')).claimed, true)
  server.record.state = 'handled'
  server.record.title = '見積書の送付のお願い'
  assert.deepEqual(await pc.settle(COMPANY, INTERACTION), { outcome: 'done', title: '見積書の送付のお願い' })
})

test('a 返事のお願い is claimed from 準備中 or 確かめ中 (no start mark); finished elsewhere, nothing is claimed', async () => {
  for (const state of ['preparing', 'checking']) {
    const server = fakeServer({ state, version: 4 }, undefined, REPLY_REQUEST)
    const pc = claimsFor(server)
    assert.deepEqual(await pc.claim(COMPANY, REPLY_REQUEST, 4, 'conversation-aaaa'), { claimed: true, version: 4 })
    // Stopped without a move: given back; handed to the person (open): done.
    assert.deepEqual(await pc.settle(COMPANY, REPLY_REQUEST), { outcome: 'put-back' })
    assert.equal((await pc.claim(COMPANY, REPLY_REQUEST, 4, 'conversation-bbbb')).claimed, true)
    server.record.state = 'open'
    assert.deepEqual(await pc.settle(COMPANY, REPLY_REQUEST), { outcome: 'done' })
  }
  const waitingReply = fakeServer({ state: 'waiting_reply', version: 4 }, undefined, REPLY_REQUEST)
  assert.deepEqual(await claimsFor(waitingReply).claim(COMPANY, REPLY_REQUEST, 4, 'conversation-cccc'), { claimed: false, reason: 'taken' })
  assert.equal(waitingReply.calls.filter(c => c.endsWith('/ai-run-claims')).length, 0)
})

test('a task whose wait is over is claimed from 準備中 as the wait-over step (no start mark); handed to the person: done, cancelled: closed, left in 準備中: given back', async () => {
  const server = fakeServer({ state: 'preparing', version: 5 }, undefined, TASK)
  const pc = claimsFor(server)
  assert.deepEqual(await pc.claim(COMPANY, TASK, 5, 'conversation-aaaa'), { claimed: true, version: 5 })
  // The server's run of that step is the claim (the server checks the clock put it there); no record action ran.
  assert.deepEqual(server.run.steps, ['task-wait-over'])
  assert.equal(server.calls.filter(c => c.includes('/actions/')).length, 0)
  assert.deepEqual(await pc.settle(COMPANY, TASK), { outcome: 'put-back' })
  for (const [state, outcome] of [['todo', 'done'], ['cancelled', 'failed']] as const) {
    server.record.state = 'preparing'
    assert.equal((await pc.claim(COMPANY, TASK, 5, `conversation-${state}`)).claimed, true)
    server.record.state = state
    assert.deepEqual(await pc.settle(COMPANY, TASK), { outcome })
  }
  // Still waiting (返事待ち): not the AI's turn, nothing claimed.
  const waiting = fakeServer({ state: 'waiting', version: 4 }, undefined, TASK)
  assert.deepEqual(await claimsFor(waiting).claim(COMPANY, TASK, 4, 'conversation-cccc'), { claimed: false, reason: 'taken' })
  assert.equal(waiting.calls.filter(c => c.endsWith('/ai-run-claims')).length, 0)
})

test('「伝える」 refuses a consultation a run of this app is in, only while the run is held', async () => {
  const server = fakeServer()
  const pc = claimsFor(server)
  assert.equal(pc.runsConversation('conversation-aaaa'), false)
  assert.deepEqual(await pc.claim(COMPANY, RECORD, 3, 'conversation-aaaa'), { claimed: true, version: 4 })
  assert.equal(pc.runsConversation('conversation-aaaa'), true)
  assert.equal(pc.runsConversation('conversation-bbbb'), false)
  await pc.settle(COMPANY, RECORD)
  assert.equal(pc.runsConversation('conversation-aaaa'), false)
})
