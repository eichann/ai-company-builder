// A business plugin's step started by `when:` run on this PC (schema 7, design memo 「when 2b」 §13, Codex design review):
// - its turn is read by the one definition parser (schema 7); nothing of another kind of turn rides on it;
// - the list and the claim name `plugin_step` (an app that cannot read its text names neither);
// - the step's text comes from the package this PC keeps at the version the turn names, and runs only when it is the text
//   the person accepted (its sha256 = the pinned fingerprint): another text is given back, never run;
// - the run's ceiling is the step's: the server's routes for its tools, of the writes only what it declares, no plugin
//   operation, no file or web tool, and `job_report`, which says it ends the run (no やること is made).
//
// Guards (each mutation-checked): the parser's frame and refusals; the names on the list and the claim; the fingerprint
// check; the ceiling's route and declaration filters; the report's words for a step's run.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createAiTurnClaims } from '../electron/features/ai-turns/claims'
import { createRecordsApi } from '../electron/records/api'
import { createRunRegistry } from '../electron/records/runs'
import { createJobReportTools } from '../electron/features/ai-turns/job-report-tool'
import { jobStepFirstMessage, jobStepToolAccess, parseJobTurn } from '../shared/ai-turn-steps/job'
import { registerAiTurnsIpc } from '../electron/features/ai-turns/ipc'

const COMPANY = 'acme'
const OCC = `occ.${'3'.repeat(32)}`
const TEXT = '# 朝の確かめ\n期限の近いやることを見て、期限を整える。\n'
const FP = createHash('sha256').update(TEXT, 'utf8').digest('hex')
const EMPTY_GRANT = { tools: [], creates: [], routes: [], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 30, runsPerDay: 20 } }
const STEP = { kind: 'plugin_step', plugin: 'sample-sales', step: 'morning', procedure: { source: 'plugin', fingerprint: FP }, tools: ['records'], actions: ['task.set_due'], creates: ['task'], version: '0.1.0', file: 'steps/morning.md' }
const turn = (over: Record<string, unknown> = {}) => ({
  occurrenceId: OCC, jobId: `job.${'4'.repeat(32)}`, jobVersion: 1, fingerprint: 'sha256:x', name: '朝の確かめ', dueSlot: '2026-12-24T08:00',
  dueAt: '2026-12-23T23:00:00.000Z', expiresAt: '2026-12-24T01:00:00.000Z', state: 'due', check: { kind: 'plugin_step' },
  checkSince: '2026-12-23T23:00:00.000Z', step: STEP, grant: EMPTY_GRANT, ...over,
})

function fakeServer(over: Record<string, unknown> = {}, claimed: Record<string, unknown> = over) {
  const calls: Array<{ method: string; path: string; query: string; body: Record<string, unknown> }> = []
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
    const p = url.pathname.replace(`/api/companies/${COMPANY}`, '')
    calls.push({ method: init?.method ?? 'GET', path: p, query: url.search, body })
    if (p === '/me/job-turns') return json(200, { data: { turns: [turn(over)] } })
    if (p === '/task-settings') return json(200, { data: { settings: { autoRun: { enabled: true } } } })
    if (p === '/me/work-switches') return json(404, { code: 'NOT_FOUND' })
    if (p === '/job-run-claims') {
      const now = new Date().toISOString()
      return json(201, { data: { run: { id: 'run-s1', generation: 1, createdAt: now, updatedAt: now }, turn: turn({ state: 'running', ...claimed }) } })
    }
    if (p === '/ai-runs/run-s1/renew') return json(200, { data: { run: { id: 'run-s1', generation: 1 } } })
    if (p === '/ai-runs/run-s1/finish') return json(200, { data: {} })
    return json(404, { code: 'NOT_FOUND' })
  }) as typeof fetch
  return { calls, fetch }
}

function claimsFor(server: ReturnType<typeof fakeServer>, text: string | null = TEXT, reads = true, awake?: { held: number; released: number }, siteReads?: Record<string, unknown>) {
  const base = { baseUrl: () => 'https://acb.example', cookies: () => ['s=1'] }
  const runs = createRunRegistry()
  const read: unknown[] = []
  const claims = createAiTurnClaims({
    ...base, records: createRecordsApi({ ...base, fetch: server.fetch, runOf: runs.runOf }), runs, deviceId: 'device-step-1',
    renewEveryMs: 3_600_000, fetch: server.fetch, agent: () => 'claude-code', windowOpen: () => true, aiAllowed: () => true, stopPolicyConfirmed: async () => true,
    log: { warn: () => {} }, ...(reads ? { readProcedure: async (_c: string, pin: unknown, file: string) => { read.push({ pin, file }); return text } } : {}),
    jobs: { readShelfSkill: async () => null, fetchMark: async () => 'mark-0', checkPoint: async () => ({ commit: 'c'.repeat(40) }), newFiles: async () => [], stopTurn: () => {},
      ...(siteReads ? { siteReads: () => siteReads } : {}),
      ...(awake ? { keepAwake: () => { awake.held += 1; return () => { awake.released += 1 } } } : {}) } as NonNullable<Parameters<typeof createAiTurnClaims>[0]['jobs']>,
  })
  return { claims, read }
}

test('a step\'s turn is read with schema 7\'s parser; anything of another kind of turn on it refuses it', () => {
  const t = parseJobTurn(turn())
  assert.deepEqual(t?.step, STEP)
  assert.equal(t?.procedure, undefined)
  for (const over of [
    { procedure: { source: 'company_skill', skill: 'x', fingerprint: 'b'.repeat(40) } }, { kind: 'event', source: { recordId: 'task-0123456789ab' } },
    { meetings: [] }, { cloudContinue: true }, { step: { ...STEP, file: '../plugin.yaml' } }, { step: { ...STEP, version: '' } },
    { step: { ...STEP, tools: ['plugin_operations'] } }, { step: { ...STEP, procedure: { source: 'plugin', fingerprint: 'short' } } },
    { step: { ...STEP, extra: 1 } }, { grant: { ...EMPTY_GRANT, tools: ['records'] } }, { step: undefined },
  ]) assert.equal(parseJobTurn(turn(over)), null, JSON.stringify(over))
})

test('its ceiling: the server\'s routes for its tools, of the writes only what it declares, and job_report', () => {
  const a = jobStepToolAccess(STEP as never)
  for (const name of ['records_query', 'records_get', 'records_my_turn', 'records_create', 'task__set_due', 'job_report']) assert.ok(a.allowsRecordTool(name), name)
  for (const name of ['task__close', 'decisions_record', 'mail_draft_create', 'approvals_list', 'sample-sales__push', 'records_types_x']) assert.ok(!a.allowsRecordTool(name), name)
  assert.deepEqual(a.createTypes, ['task'])
  // Without the records tool, no declared action nor create (the server's routes refuse them).
  const noRecords = jobStepToolAccess({ tools: ['outbound_draft'], actions: ['task.set_due'], creates: ['task'] })
  assert.ok(!noRecords.allowsRecordTool('task__set_due') && !noRecords.allowsRecordTool('records_create'))
  assert.deepEqual(a.builtinTools, [])
  const drafts = jobStepToolAccess({ tools: ['outbound_draft'], actions: [], creates: [] })
  assert.ok(drafts.allowsRecordTool('mail_draft_create') && !drafts.allowsRecordTool('records_query') && !drafts.allowsRecordTool('records_create'))
  // A decision only when it creates one; a service's type never through records_create.
  const decides = jobStepToolAccess({ tools: ['records'], actions: [], creates: ['decision'] })
  assert.ok(decides.allowsRecordTool('decisions_record') && !decides.allowsRecordTool('records_create'))
})

test('the list and the claim name plugin_step; the step\'s text runs only when it is the one accepted', async () => {
  const server = fakeServer()
  const { claims, read } = claimsFor(server)
  await claims.jobTurns(COMPANY)
  assert.match(server.calls.find(c => c.path === '/me/job-turns')?.query ?? '', /checks=plugin_step/)
  const r = await claims.claim(COMPANY, OCC, 1, 'conv-step-0001')
  assert.ok(r.claimed, JSON.stringify(r))
  assert.ok((server.calls.find(c => c.path === '/job-run-claims')?.body.checks as string[]).includes('plugin_step'))
  assert.deepEqual(read, [{ pin: { source: 'plugin', pluginId: 'sample-sales', version: '0.1.0', fingerprint: '' }, file: 'steps/morning.md' }])
  assert.ok(r.message?.includes('期限の近いやることを見て') && r.message.includes('業務プラグインの手順'))
  const tools = claims.jobTools('conv-step-0001', 'job-procedure')
  assert.ok(tools?.allowsRecordTool('task__set_due') && !tools.allowsRecordTool('mail_draft_create'))
  assert.deepEqual(claims.jobWriteArea('conv-step-0001'), { nowhere: true, reads: [] })
  // records_create only of its declared types, checked with each call's input.
  assert.ok(tools?.allowsRecordCall?.('records_create', { type: 'task' }) && !tools.allowsRecordCall?.('records_create', { type: 'deal' }))
  // Its job_report is told no やること is made (the runner's, for this consultation).
  const reporter = claims.jobReporter('conv-step-0001')
  assert.equal((reporter as { makesTask?: boolean } | null)?.makesTask, false)
  assert.match(createJobReportTools(reporter!).specs[0].description, /やることは作られない/)
})

test('another text than the one accepted (or none here) is given back, never run', async () => {
  for (const text of ['# 朝の確かめ（書き換えた）\n', null]) {
    const server = fakeServer()
    const { claims } = claimsFor(server, text)
    await claims.jobTurns(COMPANY)
    const r = await claims.claim(COMPANY, OCC, 1, 'conv-step-0002')
    assert.equal(r.claimed, false)
    assert.equal(claims.jobTools('conv-step-0002', 'job-procedure'), null)
    const finish = server.calls.find(c => c.path === '/ai-runs/run-s1/finish')?.body
    assert.match(JSON.stringify(finish), /PROCEDURE_NOT_HERE/)
  }
})

test('its job_report ends the run and says no やること was made', async () => {
  const report = Object.assign(async () => null, { makesTask: false })
  const tools = createJobReportTools(report)
  const answer = JSON.parse(await tools.execute('job_report', { title: '朝の確かめ' }) as string)
  assert.equal(answer.note, 'この回を終えました。これで終えてください。')
  assert.doesNotMatch(tools.specs[0].description, /アプリが作る/)
  const normal = createJobReportTools(async () => null)
  assert.equal(JSON.parse(await normal.execute('job_report', { title: 'x' }) as string).note, 'やることを作りました。これで終えてください。')
  // The first message says so too.
  assert.match(jobStepFirstMessage({ name: '朝', procedure: TEXT, step: { tools: [], creates: [], actions: [] }, deadline: '9:00' }), /やることは新しく作られません/)
})

test('an app that cannot read step files names no plugin_step and claims no step turn', async () => {
  const server = fakeServer()
  const { claims } = claimsFor(server, TEXT, false)
  await claims.jobTurns(COMPANY)
  assert.doesNotMatch(server.calls.find(c => c.path === '/me/job-turns')?.query ?? '', /plugin_step/)
  assert.deepEqual(await claims.claim(COMPANY, OCC, 1, 'conv-step-0003'), { claimed: false, reason: 'not-allowed' })
  assert.equal(server.calls.some(c => c.path === '/job-run-claims'), false)
})

test('a claim answering another kind of turn than the one listed (a Skill run for a step) is not run', async () => {
  const skillTurn = { step: undefined, check: { kind: 'new_files', path: '人事部' }, procedure: { source: 'company_skill', skill: 'x', fingerprint: 'b'.repeat(40) }, grant: { ...EMPTY_GRANT, tools: ['records'], creates: ['task'], limits: { minutes: 30, runsPerDay: 1 } } }
  const server = fakeServer({}, skillTurn)
  const { claims } = claimsFor(server)
  await claims.jobTurns(COMPANY)
  const r = await claims.claim(COMPANY, OCC, 1, 'conv-step-0004')
  assert.equal(r.claimed, false)
  assert.equal(claims.jobTools('conv-step-0004', 'job-procedure'), null)
  assert.match(JSON.stringify(server.calls.find(c => c.path === '/ai-runs/run-s1/finish')?.body), /TURN_NOT_READABLE/)
})

test('the PC is kept awake while a run is held here, released once at its end; a run never started keeps nothing (★4)', async () => {
  const awake = { held: 0, released: 0 }
  const server = fakeServer()
  const { claims } = claimsFor(server, TEXT, true, awake)
  await claims.jobTurns(COMPANY)
  assert.ok((await claims.claim(COMPANY, OCC, 1, 'conv-step-0005')).claimed)
  assert.deepEqual(awake, { held: 1, released: 0 })
  await claims.settle(COMPANY, OCC)
  await claims.settle(COMPANY, OCC)
  assert.deepEqual(awake, { held: 1, released: 1 })
  // Given back before it started (another text than the one accepted): never kept awake.
  const none = { held: 0, released: 0 }
  const other = claimsFor(fakeServer(), '# 書き換えた\n', true, none)
  await other.claims.jobTurns(COMPANY)
  assert.equal((await other.claims.claim(COMPANY, OCC, 1, 'conv-step-0006')).claimed, false)
  assert.deepEqual(none, { held: 0, released: 0 })
})

// A step started by a meeting's minutes (2c, `when: minutes_read`): the server hands it only to an app naming
// `plugin_step_event` beside `plugin_step`; its turn names the one record it is about and the meeting. This app runs it on
// the same path as a timed step's (one claim, the same consent, generation and lease), and says both in its first message.
const MEETING = 'meeting-0123456789ab'
const DEAL = 'deal-0123456789ab'
const EVENT_TURN = { kind: 'event', source: { recordId: DEAL, meetingId: MEETING } }

test('a step started by minutes is read with its record and meeting; one without the other, or a timed one with a source, is refused', () => {
  const t = parseJobTurn(turn(EVENT_TURN))
  assert.equal(t?.kind, 'event')
  assert.deepEqual(t?.source, { recordId: DEAL, meetingId: MEETING })
  assert.deepEqual(t?.step, STEP)
  // A timed step's turn has neither.
  const timed = parseJobTurn(turn())
  assert.equal(timed?.kind, undefined)
  assert.equal(timed?.source, undefined)
  for (const over of [
    { kind: 'event', source: { recordId: DEAL } }, { kind: 'event', source: { meetingId: MEETING } }, { kind: 'event' },
    { kind: 'event', source: { recordId: DEAL, meetingId: DEAL } }, { kind: 'event', source: { recordId: '../x', meetingId: MEETING } },
    { source: { recordId: DEAL, meetingId: MEETING } }, { kind: 'set', source: { recordId: DEAL, meetingId: MEETING } },
  ]) assert.equal(parseJobTurn(turn(over)), null, JSON.stringify(over))
})

test('the list and the claim name plugin_step_event beside plugin_step; the run reads that one meeting\'s minutes and is told both', async () => {
  const server = fakeServer(EVENT_TURN)
  const { claims } = claimsFor(server)
  await claims.jobTurns(COMPANY)
  const query = new URLSearchParams(server.calls.find(c => c.path === '/me/job-turns')?.query ?? '')
  assert.deepEqual(query.get('checks')?.split(',').filter(c => c.startsWith('plugin_step')).sort(), ['plugin_step', 'plugin_step_event'])
  const r = await claims.claim(COMPANY, OCC, 1, 'conv-step-0101')
  assert.ok(r.claimed, JSON.stringify(r))
  const claim = server.calls.find(c => c.path === '/job-run-claims')?.body
  assert.ok((claim?.checks as string[]).includes('plugin_step') && (claim?.checks as string[]).includes('plugin_step_event'))
  // An event occurrence's claim says it runs event occurrences (the server's lock on the kind).
  assert.ok((claim?.kinds as string[] | undefined)?.includes('event'))
  assert.ok(r.message?.includes(MEETING) && r.message.includes(DEAL) && r.message.includes('minutes_read'), r.message)
  const tools = claims.jobTools('conv-step-0101', 'job-procedure')
  assert.ok(tools?.allowsRecordTool('minutes_read') && tools.allowsRecordTool('task__set_due') && !tools.allowsRecordTool('mail_draft_create'))
  assert.deepEqual(claims.jobWriteArea('conv-step-0101'), { nowhere: true, reads: [] })
})

test('a timed step\'s run gets no minutes and its first message names no meeting', async () => {
  assert.ok(!jobStepToolAccess(STEP as never).allowsRecordTool('minutes_read'))
  const server = fakeServer()
  const { claims } = claimsFor(server)
  await claims.jobTurns(COMPANY)
  const r = await claims.claim(COMPANY, OCC, 1, 'conv-step-0103')
  assert.ok(r.claimed)
  assert.doesNotMatch(r.message ?? '', /議事録/)
  assert.ok(!claims.jobTools('conv-step-0103', 'job-procedure')?.allowsRecordTool('minutes_read'))
})

test('a claim answering a timed step for a listed minutes step (or the reverse) is not run', async () => {
  for (const [listed, answered] of [[EVENT_TURN, {}], [{}, EVENT_TURN]] as const) {
    const server = fakeServer(listed, answered)
    const { claims } = claimsFor(server)
    await claims.jobTurns(COMPANY)
    const r = await claims.claim(COMPANY, OCC, 1, 'conv-step-0104')
    assert.equal(r.claimed, false)
    assert.match(JSON.stringify(server.calls.find(c => c.path === '/ai-runs/run-s1/finish')?.body), /TURN_NOT_READABLE/)
  }
})

const SITE_READS = [{ skill: 'delivery-check', site: 'supplier.example.com', record: 'order', takes: { code: 'note' }, gives: { arrives_on: 'due' } }]
const READING = { step: { ...STEP, siteReads: SITE_READS } }
test('a step that reads a site: named and claimed only where a site can be read, and its one tool is that run\'s alone', async () => {
  const asked: unknown[] = []
  const tool = async () => null
  const port = { able: async () => true, wait: async (_c: string, reads: unknown) => { asked.push(reads); return null }, toolOf: (run: unknown) => { asked.push(run); return { tool, left: () => null } } }
  const server = fakeServer(READING)
  const { claims } = claimsFor(server, TEXT, true, undefined, port)
  await claims.jobTurns(COMPANY)
  assert.match(server.calls.find(c => c.path === '/me/job-turns')?.query ?? '', /plugin_step_site/)
  const r = await claims.claim(COMPANY, OCC, 1, 'conv-step-0009')
  assert.ok(r.claimed, JSON.stringify(r))
  assert.ok((server.calls.find(c => c.path === '/job-run-claims')?.body.checks as string[]).includes('plugin_step_site'))
  assert.match(r.message ?? '', /site_read[^\n]*「delivery-check」で種類「order」/)
  assert.match(r.message ?? '', /まだサイトに載っていなかった記録は変えず、「まだ載っていません」と1行/)
  assert.match(r.message ?? '', /読みに行かなかった記録は「見ていません」に数え/)
  assert.deepEqual(asked, [SITE_READS, { companyId: COMPANY, conversationId: 'conv-step-0009', reads: SITE_READS, lent: new Set() }])
  assert.deepEqual(claims.runTools('conv-step-0009'), [tool])
  assert.deepEqual(claims.runTools('conv-other-0001'), [])
  assert.ok(claims.jobTools('conv-step-0009', 'job-procedure')?.allowsRecordTool('site_read'))
  // A step that reads none has neither the tool nor the word of it.
  assert.ok(!jobStepToolAccess(STEP as never).allowsRecordTool('site_read'))
  assert.doesNotMatch(jobStepFirstMessage({ name: 'x', procedure: 'y', step: STEP as never, deadline: '9:00' }), /site_read/)
})

test('a step that reads a site is not taken while a site is in use or its login is gone, nor where none can be read: no try is spent', async () => {
  const cases: Array<[Record<string, unknown> | undefined, unknown, boolean]> = [
    [{ able: async () => true, wait: async () => ({ retryAfterMs: 600_000, waits: { host: 'supplier.example.com', for: 'window' } }), toolOf: () => null },
      { claimed: false, reason: 'unavailable', retryAfterMs: 600_000, waits: { host: 'supplier.example.com', for: 'window' } }, true],
    [{ able: async () => false, wait: async () => null, toolOf: () => null }, { claimed: false, reason: 'not-allowed' }, false],
    [undefined, { claimed: false, reason: 'not-allowed' }, false],
  ]
  for (const [port, answer, named] of cases) {
    const server = fakeServer(READING)
    const { claims } = claimsFor(server, TEXT, true, undefined, port)
    await claims.jobTurns(COMPANY)
    assert.equal(/plugin_step_site/.test(server.calls[0].query), named)
    assert.deepEqual(await claims.claim(COMPANY, OCC, 1, 'conv-step-0010'), answer)
    assert.equal(server.calls.some(c => c.path === '/job-run-claims'), false)
  }
})

test('a run that did not finish a read it asked for is not done: given back when a login is all it takes and nothing may have been written, else a person looks; when every record is absent from the site, a person looks', async () => {
  for (const [left, wrote, failure, settled] of [
    [null, true, undefined, 'done'],
    ['signed-out', false, 'temporary', 'put-back'], ['signed-out', true, 'bad-input', 'failed'], ['unread', false, 'bad-input', 'failed'],
    ['not-found-only', false, 'bad-input', 'failed'],
  ] as const) {
    const lent: unknown[] = []
    const port = { able: async () => true, wait: async (_c: string, _r: unknown, l: unknown) => { lent.push(l); return null }, toolOf: (run: { lent: unknown }) => { lent.push(run.lent); return { tool: async () => null, left: () => left } } }
    const server = fakeServer(READING)
    const { claims } = claimsFor(server, TEXT, true, undefined, port)
    await claims.jobTurns(COMPANY)
    assert.ok((await claims.claim(COMPANY, OCC, 1, 'conv-step-0011', null, null, ['supplier.example.com'])).claimed)
    assert.deepEqual(lent, [new Set(['supplier.example.com']), new Set(['supplier.example.com'])], 'the window they pressed for, in the wait and in the run')
    const tools = claims.jobTools('conv-step-0011', 'job-procedure')!
    // Reading, and a call that is refused, write nothing.
    for (const [name, allowed] of [['records_get', true], ['records_query', true], ['site_read', true], ['task__close', false]] as const) assert.equal(tools.allowsRecordCall!(name, {}), allowed, name)
    if (wrote) assert.ok(tools.allowsRecordCall!('task__set_due', {}))
    const said = await claims.jobReporter('conv-step-0011')!({ title: '確かめました', summary: '2件' })
    assert.equal(said === null, left === null, String(said))
    // Never a dead end: its person writes in the consultation, and the site is read again by the very names the step gives.
    if (left === 'unread') assert.match(said as string, /この相談に『続けて』と書くと.*\n.*\{"part":"delivery-check","with":\{"code":"note","arrives_on":"due"\}\}/)
    if (left === 'not-found-only') assert.match(said as string, /読みに行った記録は、どれもまだサイトに載っていませんでした/)
    const finish = server.calls.filter(c => /finish/.test(c.path))
    assert.equal(finish.length, 1)
    assert.equal((finish[0].body.failure as { class?: string } | undefined)?.class, failure)
    assert.equal((finish[0].body.failure as { code?: string } | undefined)?.code, left === 'signed-out' && !wrote ? 'SITE_SIGNED_OUT' : left === 'not-found-only' ? 'SITE_NOT_FOUND' : left === null ? undefined : 'SITE_NOT_READ')
    assert.equal((await claims.settle(COMPANY, OCC)).outcome, settled)
    // What is written there next is an ordinary turn of its person: nothing of the run is over it any more.
    assert.deepEqual([claims.jobTools('conv-step-0011', 'job-procedure'), claims.runTools('conv-step-0011'), claims.jobWriteArea('conv-step-0011'), claims.jobReporter('conv-step-0011')], [null, [], null, null])
  }
})

test('the window the member let a run use reaches its claim from the main window alone, and only as names of sites', async () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const lent: unknown[] = []
  registerAiTurnsIpc({ handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn) } } as never, {
    claims: { claim: async (...args: unknown[]) => { lent.push(args[6]); return { claimed: false, reason: 'taken' } } } as never,
    isMainWindow: id => id === 1, paths: { validate: (p: string) => p } as never,
  })
  const claim = (sender: number, windows?: unknown) => handlers.get('aiTurns:claim')!({ sender: { id: sender } }, COMPANY, OCC, 1, 'conv-step-0012', null, null, windows)
  await claim(1, ['supplier.example.com', 7, null])
  await claim(1)
  await claim(1, 'supplier.example.com')
  assert.deepEqual(lent, [['supplier.example.com'], [], []])
  assert.deepEqual(await claim(2, ['supplier.example.com']), { claimed: false, reason: 'not-allowed' })
  assert.equal(lent.length, 3)
})
