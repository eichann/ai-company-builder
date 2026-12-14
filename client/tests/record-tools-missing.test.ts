// A turn whose company-record tools could not be prepared (records.md "When the record tools are missing", gap
// report 2026-11-27 Bug A): the turn used to go on silently without them, and the AI told the member
// 「この会話から記録の道具につながっていません」. These tests guard: a failure that may pass is asked once more; an
// expired token mid-turn is issued again once (a consultation's only, never with the member's-turn mark); what
// is still missing reaches the AI and the screen with its reason; a company without records is told so, with no
// line on screen.
import { test } from 'node:test'
import { trustingChatPlace } from './chat-place-trusting.ts'
import assert from 'node:assert/strict'
import os from 'node:os'
import { MockLanguageModelV3 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { createRecordsApi, missingReasonOf, RecordsApiError } from '../electron/records/api'
import { createRecordTools } from '../electron/records/tools'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import { readRecordToolsMissingPart, recordToolsMissingInstructions } from '../shared/record-tools-missing'

const TYPES = coreTypeDefinitions()
const TOKEN = (n: number) => `acb_rec_co.${String(n).repeat(64).slice(0, 64)}`

interface Seen { url: string; method: string; headers: Record<string, string>; body?: string }
type Answer = { status: number; body?: unknown } | 'network'

/** A server answering each path from a queue (the last answer repeats); records what it was asked. */
const PAST = '2000-01-01T00:00:00.000Z'
const FUTURE = '2999-01-01T00:00:00.000Z'

/**
 * `expiresAt(n)`: the n-th token's expiry as the server answers it (default: the first already past, as a turn past
 * the token's life; later ones ahead). `holdIssue(n)`: the n-th issue answers only when the promise settles.
 */
function server(answers: { issue?: Answer[]; types?: Answer[]; call?: Answer[] }, opts: { run?: boolean; expiresAt?: (n: number) => string; holdIssue?: (n: number) => Promise<void> | undefined; account?: { cookies: () => string[]; userId: () => string | null; generation: () => number }; beforeWrite?: (conversationId: string) => Promise<void>; holdCall?: () => Promise<void> | undefined } = {}) {
  const seen: Seen[] = []
  const queues = { issue: [...(answers.issue ?? [])], types: [...(answers.types ?? [])], call: [...(answers.call ?? [])] }
  let issued = 0
  const next = (q: Answer[], fallback: Answer) => (q.length > 1 ? q.shift()! : q[0] ?? fallback)
  const fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, body: init.body as string | undefined })
    const reply = (a: Answer) => {
      if (a === 'network') throw new TypeError('fetch failed')
      return new Response(JSON.stringify(a.body ?? {}), { status: a.status })
    }
    if (url.endsWith('/me/record-tokens')) {
      const a = next(queues.issue, { status: 201 })
      if (a !== 'network' && a.status === 201 && !a.body) {
        issued += 1
        const n = issued
        await opts.holdIssue?.(n)
        const ask = JSON.parse(init.body as string) as { memberTurn?: boolean }
        const expiresAt = opts.expiresAt ? opts.expiresAt(n) : n === 1 ? PAST : FUTURE
        return new Response(JSON.stringify({ data: { token: TOKEN(n), tokenId: `tok-${n}`, scope: 'act', expiresAt, memberTurn: ask.memberTurn === true } }), { status: 201 })
      }
      return reply(a)
    }
    if (url.includes('/me/record-tokens/')) return new Response(JSON.stringify({ data: { revoked: true } }), { status: 200 })
    if (url.endsWith('/api/records-ai/types')) return reply(next(queues.types, { status: 200, body: { data: { types: TYPES.map(definition => ({ definition })) } } }))
    if (url.endsWith('/api/records-ai/plugins')) return new Response(JSON.stringify({ data: { plugins: [] } }), { status: 200 })
    await opts.holdCall?.()
    return reply(next(queues.call, { status: 200, body: { data: { ok: true } } }))
  }) as unknown as typeof globalThis.fetch
  const api = createRecordsApi({
    baseUrl: () => 'https://acb.example.jp', cookies: () => ['s=1'], fetch, retryDelayMs: 0, ...opts.account,
    ...(opts.beforeWrite ? { beforeWrite: opts.beforeWrite } : {}),
    ...(opts.run ? { runOf: () => ({ id: 'run-1', generation: 1 }) } : {}),
  })
  return { api, seen, issues: () => seen.filter(s => s.url.endsWith('/me/record-tokens')) }
}

const ASK = { conversationId: 'conv-1', agent: 'claude-code', scope: 'act' as const, renewExpired: true }

test('a token that could not be had says why, and a failure that may pass is asked once more', async () => {
  const cases: Array<[Answer[], string, number]> = [
    [['network', 'network'], 'offline', 2],
    [[{ status: 500 }, { status: 502 }], 'server-error', 2],
    [[{ status: 401 }], 'signed-out', 1],
    [[{ status: 429, body: { code: 'TOO_MANY_TOKENS' } }], 'too-many', 1],
    [[{ status: 404, body: { code: 'RECORDS_DISABLED' } }], 'disabled', 1],
    [[{ status: 404 }], 'old-server', 1],
  ]
  for (const [issue, reason, tries] of cases) {
    const s = server({ issue })
    const opened = await s.api.openTurnFor('co', ASK)
    assert.deepEqual(opened, { missing: reason }, reason)
    assert.equal(s.issues().length, tries, `${reason}: asked ${tries} time(s)`)
  }
  const signedOut = createRecordsApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => [], fetch: (async () => { throw new Error('never') }) as never })
  assert.deepEqual(await signedOut.openTurnFor('co', ASK), { missing: 'signed-out' })
  // One blip, then the token: the turn has its tools.
  const blip = server({ issue: ['network', { status: 201 }] })
  const opened = await blip.api.openTurnFor('co', ASK)
  assert.ok('access' in opened)
  assert.equal(blip.issues().length, 2)
})

test('an expired token mid-turn is issued again once, without the member\'s-turn mark; the new one ends with the turn', async () => {
  const s = server({ call: [{ status: 401, body: { error: 'Unauthorized', code: 'RECORD_TOKEN_INVALID' } }, { status: 200, body: { data: { ok: 1 } } }] })
  const opened = await s.api.openTurnFor('co', { ...ASK, memberTurn: true })
  assert.ok('access' in opened)
  assert.deepEqual(await opened.access.call('GET', '/my-turn'), { ok: 1 })
  const issues = s.issues()
  assert.equal(issues.length, 2)
  assert.equal(JSON.parse(issues[0].body!).memberTurn, true)
  assert.equal(JSON.parse(issues[1].body!).memberTurn, undefined, 'the re-issued token never carries the member\'s-turn mark')
  const retried = s.seen.filter(x => x.url.endsWith('/my-turn'))
  assert.equal(retried.at(-1)!.headers.Authorization, `Bearer ${TOKEN(2)}`)
  await opened.access.close()
  assert.ok(s.seen.some(x => x.method === 'DELETE' && x.url.endsWith('/me/record-tokens/tok-2')), 'the token in use is the one ended')

  // The AI's calls side by side (codex review): one renewal for all of them, each repeated with the new token.
  const expired = { status: 401, body: { error: 'Unauthorized', code: 'RECORD_TOKEN_INVALID' } }
  const parallel = server({ call: [expired, expired, { status: 200, body: { data: { ok: 2 } } }] })
  const both = await parallel.api.openTurnFor('co', ASK)
  assert.ok('access' in both)
  assert.deepEqual(await Promise.all([both.access.call('GET', '/my-turn'), both.access.call('GET', '/ai-turn')]), [{ ok: 2 }, { ok: 2 }])
  assert.equal(parallel.issues().length, 2, 'one token at the start, one renewal')

  // Only once per turn: a second expiry is said in the member's words.
  const again = server({ call: [{ status: 401, body: { error: 'Unauthorized', code: 'RECORD_TOKEN_INVALID' } }] })
  const turn = await again.api.openTurnFor('co', ASK)
  assert.ok('access' in turn)
  await assert.rejects(turn.access.call('GET', '/my-turn'), (e: Error & { code?: string }) => e.code === 'RECORD_TOKEN_INVALID' && /期限が切れました/.test(e.message))
  assert.equal(again.issues().length, 2)

  // A run's token ends with its run: never issued again.
  const run = server({ call: [{ status: 401, body: { error: 'Unauthorized', code: 'RECORD_TOKEN_INVALID' } }] }, { run: true })
  const bound = await run.api.openTurnFor('co', ASK)
  assert.ok('access' in bound)
  await assert.rejects(bound.access.call('GET', '/my-turn'), (e: Error & { code?: string }) => e.code === 'RECORD_TOKEN_INVALID')
  assert.equal(run.issues().length, 1)

  // Nobody present (an unattended step: no `renewExpired`): never issued again either.
  const unattended = server({ call: [expired] })
  const step = await unattended.api.openTurnFor('co', { ...ASK, renewExpired: undefined })
  assert.ok('access' in step)
  await assert.rejects(step.access.call('GET', '/my-turn'), (e: Error & { code?: string }) => e.code === 'RECORD_TOKEN_INVALID')
  assert.equal(unattended.issues().length, 1)
})

test('a token refused before its expiry (ended because a newer turn started) is never renewed: the newer turn keeps its token', async () => {
  const expired = { status: 401, body: { error: 'Unauthorized', code: 'RECORD_TOKEN_INVALID' } }
  const s = server({ call: [expired] }, { expiresAt: () => FUTURE })
  const older = await s.api.openTurnFor('co', ASK)
  assert.ok('access' in older)
  await assert.rejects(older.access.call('GET', '/my-turn'), (e: Error & { code?: string }) => e.code === 'RECORD_TOKEN_INVALID')
  assert.equal(s.issues().length, 1, 'no new token: issuing one would end the newer turn\'s')
})

// Security review 2026-12-13 item 14: A's turn outliving A's sign-out renewed its expired token with the cookies of
// whoever was signed in then — B's — and went on as B. A turn's token is renewed (and ended) with the sign-in it began
// under, and not at all once another sign-in came.
test('a turn begun as A is never renewed as B: after another sign-in its expired token stays expired', async () => {
  let user = 'A'; let generation = 1; let cookies = ['s=A']
  const expired = { status: 401, body: { error: 'Unauthorized', code: 'RECORD_TOKEN_INVALID' } }
  const s = server({ call: [expired] }, { account: { cookies: () => cookies, userId: () => user, generation: () => generation } })
  const opened = await s.api.openTurnFor('co', ASK)
  assert.ok('access' in opened)
  user = 'B'; generation++; cookies = ['s=B']
  const calls = () => s.seen.filter(x => x.url.includes('/api/records-ai/')).length
  const before = calls()
  await assert.rejects(opened.access.call('GET', '/my-turn'), (e: Error & { code?: string }) => e.code === 'TURN_ENDED')
  assert.equal(calls(), before, 'nothing more goes out with A\'s token')
  assert.equal(s.issues().length, 1, 'no token asked for B\'s sign-in')
  await opened.access.close()
  assert.ok(!s.seen.some(x => x.headers.Cookie === 's=B'), 'nothing of A\'s turn is sent with B\'s cookies')
})

// Codex review 2026-12-13 #6: a token answered after another sign-in (first issue or renewal) was still used.
test('a token that arrives after another sign-in is ended and never used: the first one and a renewal', async () => {
  let user = 'A'; let generation = 1; let cookies = ['s=A']
  const account = { cookies: () => cookies, userId: () => user, generation: () => generation }
  let release!: () => void
  let held = new Promise<void>(resolve => { release = resolve })
  const first = server({}, { account, holdIssue: n => (n === 1 ? held : undefined) })
  const opening = first.api.openTurnFor('co', ASK)
  while (first.issues().length < 1) await new Promise(resolve => setImmediate(resolve))
  user = 'B'; generation++; cookies = ['s=B']
  release()
  assert.deepEqual(await opening, { missing: 'signed-out' })
  for (let i = 0; i < 20 && !first.seen.some(x => x.method === 'DELETE'); i++) await new Promise(resolve => setImmediate(resolve))
  assert.ok(first.seen.some(x => x.method === 'DELETE' && x.url.endsWith('/me/record-tokens/tok-1') && x.headers.Cookie === 's=A'))

  user = 'A'; generation++; cookies = ['s=A2']
  held = new Promise<void>(resolve => { release = resolve })
  const expired = { status: 401, body: { error: 'Unauthorized', code: 'RECORD_TOKEN_INVALID' } }
  const renewing = server({ call: [expired] }, { account, holdIssue: n => (n === 2 ? held : undefined) })
  const opened = await renewing.api.openTurnFor('co', ASK)
  assert.ok('access' in opened)
  const pending = opened.access.call('GET', '/my-turn').then(() => 'answered', (e: Error & { code?: string }) => e.code)
  while (renewing.issues().length < 2) await new Promise(resolve => setImmediate(resolve))
  user = 'B'; generation++; cookies = ['s=B']
  release()
  assert.equal(await pending, 'RECORD_TOKEN_INVALID')
  for (let i = 0; i < 20 && !renewing.seen.some(x => x.method === 'DELETE'); i++) await new Promise(resolve => setImmediate(resolve))
  assert.ok(renewing.seen.some(x => x.method === 'DELETE' && x.url.endsWith('/me/record-tokens/tok-2')), 'the late token is ended')
  assert.ok(!renewing.seen.some(x => x.headers.Authorization === `Bearer ${TOKEN(2)}`), 'and never used')
})

test('a sign-in that changes while a write waits, or while an answer is on its way: nothing goes out, nothing comes back', async () => {
  let user = 'A'; let generation = 1; let cookies = ['s=A']
  const account = { cookies: () => cookies, userId: () => user, generation: () => generation }
  // Waiting for the write's preparation (beforeWrite) across a sign-in: the call is never sent.
  const waiting = server({}, { account, expiresAt: () => FUTURE, beforeWrite: async () => { user = 'B'; generation++; cookies = ['s=B'] } })
  const opened = await waiting.api.openTurnFor('co', ASK)
  assert.ok('access' in opened)
  const sent = await opened.access.call('POST', '/tasks', { title: 'x' }).then(() => 'answered', (e: Error & { code?: string }) => e.code)
  assert.equal(sent, 'TURN_ENDED')
  assert.ok(!waiting.seen.some(x => x.url.endsWith('/api/records-ai/tasks')), 'the write never goes out')

  // An answer that comes back after another sign-in: not handed to the turn.
  user = 'A'; generation++; cookies = ['s=A2']
  let release!: () => void
  let holding = false
  const held = new Promise<void>(resolve => { release = resolve })
  const answering = server({}, { account, expiresAt: () => FUTURE, holdCall: () => (holding ? held : undefined) })
  const again = await answering.api.openTurnFor('co', ASK)
  assert.ok('access' in again)
  holding = true
  const read = again.access.call('GET', '/my-turn').then(() => 'answered', (e: Error & { code?: string }) => e.code)
  while (!answering.seen.some(x => x.url.endsWith('/my-turn'))) await new Promise(resolve => setImmediate(resolve))
  user = 'B'; generation++; cookies = ['s=B']
  release()
  assert.equal(await read, 'TURN_ENDED')
})

test('the turn ending while its renewal is on the way: the new token is ended as soon as it comes, and never used', async () => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const expired = { status: 401, body: { error: 'Unauthorized', code: 'RECORD_TOKEN_INVALID' } }
  const s = server({ call: [expired] }, { holdIssue: n => (n === 2 ? held : undefined) })
  const opened = await s.api.openTurnFor('co', ASK)
  assert.ok('access' in opened)
  const pending = opened.access.call('GET', '/my-turn').then(() => 'answered', (e: Error & { code?: string }) => e.code)
  while (s.issues().length < 2) await new Promise(resolve => setImmediate(resolve))
  await opened.access.close()
  release()
  assert.equal(await pending, 'RECORD_TOKEN_INVALID')
  for (let i = 0; i < 20 && !s.seen.some(x => x.method === 'DELETE' && x.url.endsWith('/tok-2')); i++) await new Promise(resolve => setImmediate(resolve))
  assert.ok(s.seen.some(x => x.method === 'DELETE' && x.url.endsWith('/me/record-tokens/tok-2')), 'the token issued after the end is ended')
  assert.ok(!s.seen.some(x => x.headers.Authorization === `Bearer ${TOKEN(2)}`), 'and never used')
})

test('after a renewal, the AI\'s actions at the member\'s request stop, in words that say to send again (never 「AI からはできません」)', async () => {
  const expired = { status: 401, body: { error: 'Unauthorized', code: 'RECORD_TOKEN_INVALID' } }
  const s = server({ call: [expired, { status: 200, body: { data: { items: [] } } }] })
  const opened = await s.api.openTurnFor('co', { ...ASK, memberTurn: true })
  assert.ok('access' in opened)
  const tools = await createRecordTools(opened.access)
  assert.ok(tools.specs.some(t => t.name === 'task__complete'), 'offered in a turn the member started')
  await tools.execute('records_my_turn', {})
  assert.equal(opened.access.memberTurn, false)
  const answer = JSON.parse(await tools.execute('task__complete', { id: 'task-abcdef12', expectedVersion: 1 })) as { code?: string; error?: string }
  assert.equal(answer.code, 'TURN_RENEWED')
  assert.match(answer.error!, /もう一度送って/)
  assert.ok(!s.seen.some(x => x.url.endsWith('/actions/complete')), 'the server is not asked')
})

test('the type definitions are read once more after a blip; still unread, the token is ended and the reason is the read\'s', async () => {
  const blip = server({ types: [{ status: 500 }, { status: 200, body: { data: { types: TYPES.map(definition => ({ definition })) } } }] })
  const opened = await blip.api.openTurnFor('co', ASK)
  assert.ok('access' in opened)
  const tools = await createRecordTools(opened.access)
  assert.ok(tools.specs.some(s => s.name === 'records_create'))

  const down = server({ types: ['network'] })
  const turn = await down.api.openTurnFor('co', ASK)
  assert.ok('access' in turn)
  const error = await createRecordTools(turn.access).then(() => null, (e: unknown) => e)
  assert.equal(missingReasonOf(error), 'offline')
  // The turn's own new token refused at once: send again, not 「ログインが切れています」.
  assert.equal(missingReasonOf(new RecordsApiError('RECORD_TOKEN_INVALID', 'x')), 'try-again')
  assert.equal(down.seen.filter(x => x.url.endsWith('/api/records-ai/types')).length, 2)
  assert.ok(down.seen.some(x => x.method === 'DELETE' && x.url.endsWith('/me/record-tokens/tok-1')))
})

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }

async function turnWith(createRecordTools: (request: { renewExpired?: boolean }) => Promise<unknown>, extra: Record<string, unknown> = {}) {
  const { startChatServer } = await import('../electron/chat-server')
  let system = ''
  const server = await startChatServer({ chatPlace: trustingChatPlace,
    getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    getWriteGuard: () => ({ root: os.tmpdir(), getAccess: () => undefined }),
    createRecordTools,
    createConnection: () => ({
      id: 'claude-code', ownsConversation: true, authenticationError: () => undefined, readMetadata: () => ({}),
      createTitleModel: () => { throw new Error('no title') },
      createChatModel: () => new MockLanguageModelV3({
        doStream: async (options: { prompt: Array<{ role: string; content: unknown }> }) => {
          system = options.prompt.filter(m => m.role === 'system').map(m => String(m.content)).join('\n')
          return { stream: simulateReadableStream({ chunks: [{ type: 'stream-start', warnings: [] }, { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'ok' }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage }] as never }) }
        },
      }),
    }),
  } as never)
  let stream = ''
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
      method: 'POST', headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: 'やることの件名を直して' }] }], companyId: 'co', companyRootPath: os.tmpdir(), workingDirectory: os.tmpdir(), appSessionId: 'conv-missing-01', ...extra }),
    })
    stream = await res.text()
  } finally { server.server.close() }
  return { system, stream }
}

test('tools still missing: the AI is told why with the turn, and the reply starts with one line saying so', async () => {
  const offline = await turnWith(async () => ({ unavailable: 'offline' }))
  assert.ok(offline.system.includes(recordToolsMissingInstructions('offline')))
  assert.match(offline.system, /「つながっていません」とだけ言わず/)
  assert.match(offline.stream, /"type":"data-record-tools-missing"[^\n]*"reason":"offline"/)
  // A hook that failed outright counts as missing too, never as silence.
  const thrown = await turnWith(async () => { throw new Error('boom') })
  assert.match(thrown.system, /用意できませんでした/)
  assert.match(thrown.stream, /data-record-tools-missing/)
  // A company that does not use records: the AI is told, the screen says nothing.
  const off = await turnWith(async () => ({ unavailable: 'disabled' }))
  assert.match(off.system, /記録の機能を使っていません/)
  assert.doesNotMatch(off.stream, /data-record-tools-missing/)
  // With the tools, neither.
  const fine = await turnWith(async () => ({ specs: [{ name: 'records_get' }], instructions: '', close: async () => {}, execute: async () => '', readTask: async () => null }))
  assert.doesNotMatch(fine.system, /用意できませんでした/)
  assert.doesNotMatch(fine.stream, /data-record-tools-missing/)
})

test('an expired token is renewed only where the member is present: asked for a consultation\'s turn, never for an unattended step', async () => {
  const asked: Array<boolean | undefined> = []
  await turnWith(async request => { asked.push(request.renewExpired); return { unavailable: 'offline' } })
  await turnWith(async request => { asked.push(request.renewExpired); return { unavailable: 'offline' } }, { aiTurnStep: 'minutes-reading' })
  assert.deepEqual(asked, [true, undefined])
})

test('the screen line is drawn only for a known failure, never for a company without records', () => {
  assert.deepEqual(readRecordToolsMissingPart({ reason: 'offline' }), { reason: 'offline' })
  assert.equal(readRecordToolsMissingPart({ reason: 'disabled' }), null)
  assert.equal(readRecordToolsMissingPart({ reason: '<script>' }), null)
})
