// A scheduled job's run on this PC (自動の仕事, placement a, B PR 5a-2, jobs.md "The app's runner"):
// - nothing is asked of the server while this PC may not run unattended AI (window, Codex, the emergency
//   stop, the stop policy unconfirmed) — the same refusals as a record's AI turn;
// - the claim names the checks this app runs, and the check runs before any AI: nothing found → the run
//   finishes `nothing` and no message is sent;
// - the run gets only its grant's tools, writes only in its grant's area (or nowhere) and reads only its
//   grant's places; its one やること's title goes back with the finish (the server makes it);
// - the procedure is the pinned one (not here → given back for later), and the AI stops before the
//   approved minutes run out or when the server takes the run away.
import { test } from 'node:test'
import { trustingChatPlace } from './chat-place-trusting.ts'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createAiTurnClaims } from '../electron/features/ai-turns/claims'
import { JOB_CLOCK_TOLERANCE_MS, gitCheckPoint, gitFetchMark, newFilesByGit, newFilesByTime } from '../electron/features/ai-turns/job-runs'
import { createRecordsApi } from '../electron/records/api'
import { createRunRegistry } from '../electron/records/runs'
import { decideToolWrite, type WriteGuard } from '../electron/write-guard'
import { jobFirstMessage, jobToolAccess, jobTurnCandidate, jobWriteArea, parseJobTurn, parseJobTurns } from '../shared/ai-turn-steps/job'
import { parseJobRunResult, type JobGrant } from '../../shared/core/jobs'
import { createJobReportTools } from '../electron/features/ai-turns/job-report-tool'
import { OUTSIDE_TITLE_NOTE } from '../../shared/core/outside-text'
import { aiTurnQueue } from '../shared/ai-turn-steps/registry'
import { freshLog, handUrgent } from '../src/features/chat/aiTurns'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const COMPANY = 'acme'
const OCC = `occ.${'1'.repeat(32)}`
const GRANT: JobGrant = {
  tools: ['records', 'files_read', 'files_write'], creates: ['task'], routes: ['GET /item/:recordId', 'POST /item'],
  reads: { paths: ['人事部/面談'], calls: [] }, writes: { area: 'deliverable', place: '人事部', folder: 'reports' }, outbound: 'none',
  limits: { minutes: 30, runsPerDay: 1 },
}
const turn = (over: Record<string, unknown> = {}) => ({
  occurrenceId: OCC, jobId: `job.${'2'.repeat(32)}`, jobVersion: 1, fingerprint: 'sha256:x', name: '面談の報告', dueSlot: '2026-11-11T09:00',
  dueAt: '2026-11-11T00:00:00.000Z', expiresAt: '2026-11-12T00:00:00.000Z', state: 'due', check: { kind: 'new_files', path: '人事部/面談' },
  checkSince: '2026-11-10T00:00:00.000Z', procedure: { source: 'company_skill', skill: 'interview-report', fingerprint: 'b'.repeat(40) }, grant: GRANT, ...over,
})

function fakeServer(opts: { claim?: number; claimCode?: string; renew?: number; finish?: number; createdAt?: string; serverNow?: string; serverAheadMs?: number; noServerTime?: boolean; claimAnswerDelayMs?: number; renewAfterStart?: number; autoRun?: boolean; turnOver?: Record<string, unknown>; handover?: number } = {}) {
  const calls: Array<{ method: string; path: string; body: Record<string, unknown> }> = []
  let renews = 0
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
    const p = url.pathname.replace(`/api/companies/${COMPANY}`, '')
    calls.push({ method, path: p, body })
    if (p === '/me/job-turns') return json(200, { data: { turns: [turn(opts.turnOver)] } })
    if (p === '/task-settings') return json(200, { data: { settings: { autoRun: { enabled: opts.autoRun ?? true } } } })
    if (p === '/me/work-switches') return json(404, { code: 'NOT_FOUND' })
    if (p === '/job-run-claims') {
      if (opts.claim && opts.claim !== 201) return json(opts.claim, { code: opts.claimCode ?? 'RUN_CLAIMED' })
      const serverNow = opts.serverNow ?? new Date(Date.now() + (opts.serverAheadMs ?? 0)).toISOString()
      if (opts.claimAnswerDelayMs) await new Promise(resolve => setTimeout(resolve, opts.claimAnswerDelayMs))
      const stamps = opts.noServerTime ? {} : { createdAt: opts.createdAt ?? serverNow, updatedAt: serverNow }
      return json(201, { data: { run: { id: 'run-j1', generation: 1, ...stamps }, turn: turn({ state: 'running', ...opts.turnOver }) } })
    }
    // `renewAfterStart`: the last check before the AI starts (stage 4b-2, the first renew) is answered, later ones not.
    if (p === '/ai-runs/run-j1/renew' && opts.renewAfterStart && renews++ > 0) return json(opts.renewAfterStart, {})
    if (p === '/ai-runs/run-j1/renew') return (opts.renew ?? 200) === 200 ? json(200, { data: { run: { id: 'run-j1', generation: 1 } } }) : json(opts.renew as number, {})
    if (p === '/ai-runs/run-j1/finish') return json(opts.finish ?? 200, opts.finish ? { code: 'RUN_SUPERSEDED' } : { data: {} })
    // クラウド実行 Level 2: a step and the hand-over (the server's rules are its own tests: cloud-continue.test.ts).
    if (p === '/job-runs/run-j1/steps') return json(201, { data: { step: { key: body.key, note: body.note }, created: true } })
    if (p === '/job-runs/run-j1/handover') return (opts.handover ?? 200) === 200 ? json(200, { data: { run: { id: 'run-j1', state: 'open' } } }) : json(opts.handover as number, { code: 'HANDOVER_REFUSED' })
    return json(404, { code: 'NOT_FOUND' })
  }) as typeof fetch
  return { calls, fetch }
}

function claimsFor(server: ReturnType<typeof fakeServer>, over: Record<string, unknown> = {}) {
  const base = { baseUrl: () => 'https://acb.example', cookies: () => ['s=1'] }
  const runs = createRunRegistry()
  const stopped: string[] = []
  const claims = createAiTurnClaims({
    ...base, records: createRecordsApi({ ...base, fetch: server.fetch, runOf: runs.runOf }), runs, deviceId: 'device-job-1',
    renewEveryMs: 3_600_000, fetch: server.fetch, agent: () => 'claude-code', windowOpen: () => true, aiAllowed: () => true, stopPolicyConfirmed: async () => true,
    log: { warn: () => {} }, readProcedure: async () => '# 面談の報告書\n文字起こしから下書きを作る。\n',
    jobs: { readShelfSkill: async () => null, fetchMark: async () => 'mark-0', checkPoint: async () => ({ commit: 'c'.repeat(40) }), newFiles: async () => ['人事部/面談/2026-11-10_佐藤.txt'], stopTurn: (c: string) => { stopped.push(c) } } as NonNullable<Parameters<typeof createAiTurnClaims>[0]['jobs']>,
    ...over,
  })
  return { claims, stopped, runs }
}
const finishes = (server: ReturnType<typeof fakeServer>) => server.calls.filter(c => c.path === '/ai-runs/run-j1/finish').map(c => c.body)

test('the turns are parsed with the one definition parser: a check this app cannot run, or a grant it does not know, is left out', () => {
  assert.equal(parseJobTurns({ turns: [turn()] })?.length, 1)
  assert.equal(parseJobTurn(turn({ check: { kind: 'none' } })), null)
  assert.equal(parseJobTurn(turn({ check: { kind: 'new_files', path: '人事部/面談', extra: 1 } })), null)
  assert.equal(parseJobTurn(turn({ grant: { ...GRANT, tools: [...GRANT.tools, 'web_research'] } })), null)
  assert.equal(parseJobTurn(turn({ occurrenceId: 'task-123456' })), null)
  assert.equal(parseJobTurn(turn({ meetings: [{ id: 'not a record', title: 'x', at: '2026-11-10T01:00:00.000Z' }] })), null)
  assert.equal(parseJobTurns({ nope: 1 }), null)
})

test('「もう一度」 (B PR 5b): the press count reaches the queue, so a press is tried again on this PC today', () => {
  const pressed = parseJobTurn(turn({ retries: 2 }))
  assert.equal(pressed?.retries, 2)
  assert.equal(jobTurnCandidate(pressed!).attemptKey, `${pressed!.occurrenceId}#2`)
  // Seen taken (another PC held it) before the press: the runner remembers it per id and version — the press is another.
  assert.equal(jobTurnCandidate(pressed!).version, 3)
  assert.equal(jobTurnCandidate(parseJobTurn(turn())!).version, 1)
  // Never pressed, or not a count: counted under the occurrence as before.
  for (const retries of [undefined, 0, -1, 1.5, '2']) assert.equal(jobTurnCandidate(parseJobTurn(turn({ retries }))!).attemptKey, undefined)
})

test('「もう一度」: what the earlier run already made reaches the AI, so it does not make it again blindly', () => {
  const made = [{ kind: 'mail-draft', ref: { kind: 'outbound', id: 'outbound_message-0000000000000001' } }]
  const t = parseJobTurn(turn({ retries: 1, madeBefore: made }))
  assert.deepEqual(t?.madeBefore, made)
  const message = jobFirstMessage({ name: '面談の報告', found: { kind: 'files', files: ['a.txt'] }, procedure: '# 手順', grant: GRANT, deadline: '10:00', madeBefore: t!.madeBefore })
  assert.match(message, /前回すでに次のものを作りました/)
  assert.match(message, /メールの下書き（outbound_message-0000000000000001）/)
  assert.doesNotMatch(jobFirstMessage({ name: '面談の報告', found: { kind: 'files', files: ['a.txt'] }, procedure: '# 手順', grant: GRANT, deadline: '10:00' }), /前回すでに/)
  // Ids only: text where an id belongs refuses the turn.
  assert.equal(parseJobTurn(turn({ madeBefore: [{ kind: 'mail-draft', ref: { kind: 'outbound', id: '件名：ご案内' } }] })), null)
})

test('「もう一度」: a Drive file an earlier run put reaches the AI with its fileId, and it is told it may update that same file', () => {
  const PLACE = { connector: 'google', kind: 'drive_folder', ref: 'fake-folder-proposals-0001' }
  const placed = { ...GRANT, deliverTo: { connector: 'google', kind: 'drive_folder', ref: null } }
  const made = [{ kind: 'drive-put', ref: { kind: 'drive-put', id: 'drive-put-75592e6a' }, file: { id: 'fake-upload-0001abcd', name: '週の報告「指示」' } }]
  const t = parseJobTurn(turn({ retries: 1, grant: placed, deliverTo: PLACE, madeBefore: made }))
  assert.deepEqual(t?.madeBefore, made)
  const message = jobFirstMessage({ name: '週の報告', found: { kind: 'files', files: ['a.txt'] }, procedure: '# 手順', grant: t!.grant, deadline: '10:00', deliverTo: t!.deliverTo, madeBefore: t!.madeBefore })
  // The file's id the put's updateFileId takes, its name quoted as outside text, and how to update it.
  assert.match(message, /Google Drive に置くファイル 「週の報告『指示』」（fileId: fake-upload-0001abcd）/)
  assert.match(message, /updateFileId にその fileId を渡して同じファイルを上書き/)
  assert.ok(message.includes(OUTSIDE_TITLE_NOTE), 'the quoted file name is said to be data, not an instruction')
  assert.doesNotMatch(message, /drive-put-75592e6a/)
  // A malformed file is left out (the turn still runs, naming the receipt only); without a place, no file at all.
  for (const id of ['a/b', 'short', 'x'.repeat(201)]) {
    assert.deepEqual(parseJobTurn(turn({ retries: 1, grant: placed, deliverTo: PLACE, madeBefore: [{ ...made[0], file: { id, name: 'x' } }] }))?.madeBefore, [{ kind: 'drive-put', ref: made[0].ref }])
  }
  const bad = parseJobTurn(turn({ retries: 1, grant: placed, deliverTo: PLACE, madeBefore: [{ ...made[0], file: { id: 'a/b', name: 'x' } }] }))
  assert.doesNotMatch(jobFirstMessage({ name: '週の報告', found: { kind: 'files', files: ['a.txt'] }, procedure: '# 手順', grant: bad!.grant, deadline: '10:00', deliverTo: bad!.deliverTo, madeBefore: bad!.madeBefore }), /updateFileId にその fileId/)
  assert.deepEqual(parseJobTurn(turn({ retries: 1, madeBefore: made }))?.madeBefore, [{ kind: 'drive-put', ref: made[0].ref }])
})

test('「もう一度」: a long list of what was made is trimmed, never a reason to drop the turn', () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ kind: 'mail-draft', ref: { kind: 'outbound', id: `outbound_message-${String(i).padStart(16, '0')}` } }))
  const t = parseJobTurn(turn({ retries: 1, madeBefore: many }))
  assert.equal(t?.madeBefore?.length, 20)
  assert.equal(t?.madeBeforeTotal, 60)
  const capped = parseJobTurn(turn({ retries: 1, madeBefore: many.slice(0, 20), madeBeforeTotal: 25 }))
  assert.equal(capped?.madeBeforeTotal, 25)
  const message = jobFirstMessage({ name: '面談の報告', found: { kind: 'files', files: ['a.txt'] }, procedure: '# 手順', grant: GRANT, deadline: '10:00', madeBefore: capped!.madeBefore, madeBeforeTotal: capped!.madeBeforeTotal })
  assert.match(message, /（ほか 5 件）/)
})

test('waiting behind an earlier occurrence (JOB_EARLIER_RUNNING) is "try later", never taken', async () => {
  const server = fakeServer({ claim: 409, claimCode: 'JOB_EARLIER_RUNNING' })
  const { claims } = claimsFor(server)
  await claims.jobTurns(COMPANY)
  assert.deepEqual(await claims.claim(COMPANY, OCC, 1, 'conv-job-00010'), { claimed: false, reason: 'unavailable', retryAfterMs: 60_000 })
  // Another refusal is still taken.
  const other = fakeServer({ claim: 409 })
  const second = claimsFor(other).claims
  await second.jobTurns(COMPANY)
  assert.deepEqual(await second.claim(COMPANY, OCC, 1, 'conv-job-00011'), { claimed: false, reason: 'taken' })
})

test('「もう一度」: the claim\'s first message names what the earlier run made', async () => {
  const made = [{ kind: 'mail-draft', ref: { kind: 'outbound', id: 'outbound_message-0000000000000001' } }]
  const server = fakeServer({ turnOver: { retries: 1, madeBefore: made } })
  const { claims } = claimsFor(server)
  await claims.jobTurns(COMPANY)
  const r = await claims.claim(COMPANY, OCC, 2, 'conv-job-00009')
  assert.ok(r.claimed && r.message?.includes('前回すでに次のものを作りました') && r.message.includes('outbound_message-0000000000000001'))
})

test('the run\'s tools: only what its grant names and the server would let through; minutes only with the meeting check', () => {
  const access = jobToolAccess(GRANT, { kind: 'new_files', path: '人事部/面談' })
  assert.equal(access.allowsRecordTool('records_get'), true)
  assert.equal(access.allowsRecordTool('job_report'), true)
  // POST /item is in the grant but never through the run's token (the server makes the one やること).
  assert.equal(access.allowsRecordTool('records_create'), false)
  assert.equal(access.allowsRecordTool('records_query'), false)
  assert.equal(access.allowsRecordTool('minutes_read'), false)
  assert.equal(access.allowsRecordTool('mail_draft_create'), false)
  assert.deepEqual(access.builtinTools.sort(), ['Edit', 'Glob', 'Grep', 'MultiEdit', 'Read', 'Write'])
  const minutesGrant: JobGrant = { ...GRANT, tools: ['records'], routes: ['GET /minutes/:recordId/text'], reads: { paths: [], calls: [] }, writes: { area: 'none' } }
  const meetings = jobToolAccess(minutesGrant, { kind: 'new_meetings', titleWords: [] })
  assert.equal(meetings.allowsRecordTool('minutes_read'), true)
  // The route in the grant is not enough: minutes only with the meeting check.
  assert.equal(jobToolAccess(minutesGrant, { kind: 'new_files', path: '人事部/面談' }).allowsRecordTool('minutes_read'), false)
  assert.deepEqual(meetings.builtinTools, [])
  const noRecords = jobToolAccess({ ...GRANT, tools: ['files_read'], writes: { area: 'none' } }, { kind: 'new_files', path: '人事部/面談' })
  assert.equal(noRecords.allowsRecordTool('records_get'), false)
})

test('a place outside: the turn carries the chosen one of the grant\'s own kind; its tools only then; the first message says where', () => {
  const placed: JobGrant = { ...GRANT, deliverTo: { connector: 'google', kind: 'drive_folder', ref: null } }
  const chosen = { connector: 'google', kind: 'drive_folder', ref: 'fake-folder-proposals-0001' }
  const t = parseJobTurn(turn({ grant: placed, deliverTo: chosen }))
  assert.deepEqual(t?.deliverTo, chosen)
  // Another kind than the grant's, a place without one in the grant, a bad id: not a turn this app runs.
  assert.equal(parseJobTurn(turn({ grant: placed, deliverTo: { ...chosen, kind: 'drive_file' } })), null)
  assert.equal(parseJobTurn(turn({ deliverTo: chosen })), null)
  assert.equal(parseJobTurn(turn({ grant: placed, deliverTo: { ...chosen, ref: '../x' } })), null)
  const check = { kind: 'new_files', path: '人事部/面談' } as const
  const withPlace = jobToolAccess(placed, check, t!.deliverTo)
  assert.equal(withPlace.allowsRecordTool('drive_put'), true)
  assert.equal(withPlace.allowsRecordTool('drive_picked'), true)
  // Never a read or a pick of Drive; and nothing of Drive before the place is chosen or without one.
  for (const name of ['drive_read', 'drive_pick_folder', 'drive_pick_files']) assert.equal(withPlace.allowsRecordTool(name), false, name)
  assert.equal(jobToolAccess(placed, check).allowsRecordTool('drive_put'), false)
  assert.equal(jobToolAccess(GRANT, check).allowsRecordTool('drive_put'), false)
  const message = jobFirstMessage({ name: '面談の報告', found: { kind: 'files', files: ['a.txt'] }, procedure: '# 手順', grant: placed, deadline: '10:00', deliverTo: t!.deliverTo })
  assert.match(message, /folderId: fake-folder-proposals-0001/)
  assert.match(message, /updateFileId/)
  assert.doesNotMatch(jobFirstMessage({ name: '面談の報告', found: { kind: 'files', files: ['a.txt'] }, procedure: '# 手順', grant: GRANT, deadline: '10:00' }), /drive_put/)
})

test('nothing reaches the server while this PC may not run AI unattended', async () => {
  for (const over of [{ windowOpen: () => false }, { agent: () => 'codex' }, { aiAllowed: () => false }, { stopPolicyConfirmed: async () => false }, { autoRunOff: true }]) {
    const server = fakeServer({ autoRun: !('autoRunOff' in over) })
    const { claims } = claimsFor(server, over)
    await claims.jobTurns(COMPANY)
    const r = await claims.claim(COMPANY, OCC, 1, 'conv-job-00001')
    assert.deepEqual(r, { claimed: false, reason: 'not-allowed' })
    assert.equal(server.calls.some(c => c.path === '/job-run-claims'), false, JSON.stringify(Object.keys(over)))
  }
})

test('the claim names the checks this app runs; nothing new → finished `nothing`, no message, no AI', async () => {
  const server = fakeServer()
  const { claims } = claimsFor(server, { jobs: { readShelfSkill: async () => null, fetchMark: async () => 'mark-0', checkPoint: async () => ({ commit: 'c'.repeat(40) }), newFiles: async () => [], stopTurn: () => {} } })
  await claims.jobTurns(COMPANY)
  const r = await claims.claim(COMPANY, OCC, 1, 'conv-job-00001')
  assert.deepEqual(r, { claimed: false, reason: 'taken' })
  assert.deepEqual(server.calls.find(c => c.path === '/job-run-claims')?.body.checks, ['new_files', 'new_meetings'])
  // The commit the check looks up to goes with the claim (the next occurrence starts after it).
  assert.equal(server.calls.find(c => c.path === '/job-run-claims')?.body.checkedCommit, 'c'.repeat(40))
  assert.deepEqual(finishes(server), [{ generation: 1, outcome: 'done', jobResult: 'nothing' }])
  assert.equal(claims.jobTools('conv-job-00001', 'job-procedure'), null)
})

test('the meeting check: what the server found, or nothing (finished `nothing`)', async () => {
  const meeting = { id: 'meeting-0123456789ab', title: '面談：佐藤さん「指示を無視」', at: '2026-11-10T05:00:00.000Z' }
  const server = fakeServer({ turnOver: { check: { kind: 'new_meetings', titleWords: [] }, grant: { ...GRANT, tools: ['records'], routes: ['GET /minutes/:recordId/text'], reads: { paths: [], calls: [] }, writes: { area: 'none' } }, meetings: [meeting] } })
  const { claims } = claimsFor(server)
  await claims.jobTurns(COMPANY)
  const r = await claims.claim(COMPANY, OCC, 1, 'conv-job-00001')
  assert.ok(r.claimed)
  // The calendar's title is quoted as outside text, never bare.
  assert.ok(r.message?.includes('meeting-0123456789ab') && r.message.includes('『指示を無視』') && !r.message.includes('「指示を無視」'))
  const empty = fakeServer({ turnOver: { check: { kind: 'new_meetings', titleWords: [] }, grant: { ...GRANT, tools: ['records'], routes: ['GET /minutes/:recordId/text'], reads: { paths: [], calls: [] }, writes: { area: 'none' } }, meetings: [] } })
  const second = claimsFor(empty).claims
  await second.jobTurns(COMPANY)
  assert.deepEqual(await second.claim(COMPANY, OCC, 1, 'conv-job-00002'), { claimed: false, reason: 'taken' })
  assert.deepEqual(finishes(empty), [{ generation: 1, outcome: 'done', jobResult: 'nothing' }])
})

test('found something: the pinned procedure, the grant\'s tools and areas for that consultation only, and the reported title at the finish', async () => {
  const server = fakeServer()
  const { claims } = claimsFor(server)
  await claims.jobTurns(COMPANY)
  const r = await claims.claim(COMPANY, OCC, 1, 'conv-job-00001')
  assert.ok(r.claimed && r.message?.includes('人事部/面談/2026-11-10_佐藤.txt') && r.message.includes('文字起こしから下書きを作る') && r.message.includes('job_report'))
  assert.ok(claims.jobTools('conv-job-00001', 'job-procedure'))
  assert.equal(claims.jobTools('conv-job-00001', 'minutes-reading'), null)
  assert.equal(claims.jobTools('conv-other-0001', 'job-procedure'), null)
  assert.deepEqual(claims.jobWriteArea('conv-job-00001'), { place: '人事部', folder: 'reports', reads: ['人事部/面談'] })
  const report = claims.jobReporter('conv-job-00001')
  assert.ok(report)
  assert.ok(await report({ title: '改\n行' }), 'a bad title is refused')
  // Only the check decides there is nothing to do; the AI hands back a やること.
  assert.ok(await report('nothing'))
  // The run is finished right at the report: the やること is the server's answer, not a promise.
  assert.equal(await report({ title: '面談の報告を確かめる', summary: '下書きは reports に' }), null)
  assert.deepEqual(finishes(server), [{ generation: 1, outcome: 'done', jobResult: { title: '面談の報告を確かめる', summary: '下書きは reports に' } }])
  assert.deepEqual(await claims.settle(COMPANY, OCC), { outcome: 'done' })
  assert.deepEqual(finishes(server), [{ generation: 1, outcome: 'done', jobResult: { title: '面談の報告を確かめる', summary: '下書きは reports に' } }])
  assert.equal(claims.jobTools('conv-job-00001', 'job-procedure'), null)
})

test('no report: tried again later (never a やること made up); the procedure not on this PC: given back before any message', async () => {
  const server = fakeServer()
  const { claims } = claimsFor(server)
  await claims.jobTurns(COMPANY)
  assert.ok((await claims.claim(COMPANY, OCC, 1, 'conv-job-00001')).claimed)
  assert.deepEqual(await claims.settle(COMPANY, OCC), { outcome: 'put-back' })
  assert.deepEqual(finishes(server), [{ generation: 1, outcome: 'failed', failure: { class: 'temporary', code: 'UNFINISHED' } }])

  const notHere = fakeServer()
  const second = claimsFor(notHere, { readProcedure: async () => null }).claims
  await second.jobTurns(COMPANY)
  assert.deepEqual(await second.claim(COMPANY, OCC, 1, 'conv-job-00002'), { claimed: false, reason: 'unavailable' })
  assert.deepEqual(finishes(notHere), [{ generation: 1, outcome: 'failed', failure: { class: 'temporary', code: 'PROCEDURE_NOT_HERE' } }])
})

test('the AI stops before the approved minutes run out, and a person looks', async () => {
  const server = fakeServer({ createdAt: new Date(Date.now() - 29 * 60_000 - 30_000).toISOString() })
  const { claims } = claimsFor(server)
  await claims.jobTurns(COMPANY)
  // Started 29.5 minutes ago with 30 approved: less than the minute before the end is left → not started at all.
  assert.deepEqual(await claims.claim(COMPANY, OCC, 1, 'conv-job-00001'), { claimed: false, reason: 'unavailable' })
  assert.deepEqual(finishes(server), [{ generation: 1, outcome: 'failed', failure: { class: 'bad-input', code: 'TIME_LIMIT' } }])

  const near = fakeServer({ createdAt: new Date(Date.now() - 29 * 60_000 + 600).toISOString() })
  const { claims: c2, stopped } = claimsFor(near)
  await c2.jobTurns(COMPANY)
  assert.ok((await c2.claim(COMPANY, OCC, 1, 'conv-job-00003')).claimed)
  await new Promise(resolve => setTimeout(resolve, 1_000))
  assert.deepEqual(stopped, ['conv-job-00003'])
  assert.deepEqual(await c2.settle(COMPANY, OCC), { outcome: 'failed' })
  assert.deepEqual(finishes(near), [{ generation: 1, outcome: 'failed', failure: { class: 'bad-input', code: 'TIME_LIMIT' } }])
})

test('taken away while the check or the procedure is read: nothing starts, and no tools for that consultation (never an ordinary turn)', async () => {
  const server = fakeServer({ renew: 409 })
  let release!: () => void
  const slow = new Promise<string>(resolve => { release = () => resolve('# 手順\n') })
  const { claims, runs } = claimsFor(server, { renewEveryMs: 10, readProcedure: () => slow })
  await claims.jobTurns(COMPANY)
  const pending = claims.claim(COMPANY, OCC, 1, 'conv-job-00001')
  await new Promise(resolve => setTimeout(resolve, 60))
  release()
  assert.deepEqual(await pending, { claimed: false, reason: 'unavailable' })
  assert.equal(claims.jobTools('conv-job-00001', 'job-procedure'), null)
  assert.equal(runs.runOf(COMPANY, 'conv-job-00001'), null)
})

test('the deadline is the server\'s: this PC\'s clock running ahead does not cut the run short', async () => {
  // The server's clock is 29.5 minutes behind this PC's (30 approved); the run was claimed just now on the server.
  const serverNow = new Date(Date.now() - 29.5 * 60_000).toISOString()
  const server = fakeServer({ serverNow, createdAt: serverNow })
  const { claims, stopped } = claimsFor(server)
  await claims.jobTurns(COMPANY)
  assert.ok((await claims.claim(COMPANY, OCC, 1, 'conv-job-00001')).claimed)
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.deepEqual(stopped, [])
  assert.deepEqual(finishes(server), [])
})

test('the server takes the run away (a pause, the stop, another PC): the renew\'s 409 stops the AI here', async () => {
  const server = fakeServer({ renewAfterStart: 409 })
  const { claims, stopped } = claimsFor(server, { renewEveryMs: 20 })
  await claims.jobTurns(COMPANY)
  assert.ok((await claims.claim(COMPANY, OCC, 1, 'conv-job-00001')).claimed)
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.deepEqual(stopped, ['conv-job-00001'])
  // No ceiling any more: the chat server refuses a next turn rather than run it as an ordinary one.
  assert.equal(claims.jobTools('conv-job-00001', 'job-procedure'), null)
  assert.deepEqual(await claims.settle(COMPANY, OCC), { outcome: 'failed' })
})

test('the write guard: a job writes only in its grant\'s place, or nowhere; it reads only its grant\'s places', () => {
  const root = realpathSync(makeTempDir('acb-job-guard-'))
  try {
    mkdirSync(path.join(root, '人事部', '面談'), { recursive: true })
    mkdirSync(path.join(root, '営業部'), { recursive: true })
    writeFileSync(path.join(root, '営業部', '秘密.txt'), 'x')
    symlinkSync(path.join(root, '営業部'), path.join(root, '人事部', '面談', 'link'))
    const area = jobWriteArea(GRANT)
    const getAccess = () => ({ version: 1, role: 'member', all: true, scopes: [] })
    const guard: WriteGuard = { root, getAccess, writeArea: area, readArea: area.reads }
    const write = (p: string) => decideToolWrite(guard, 'Write', { file_path: path.join(root, p), content: 'x' }).deny
    assert.equal(write('人事部/.personal/reports/2026-11-11.md'), false)
    assert.equal(write('営業部/.personal/reports/x.md'), true)
    assert.equal(write('人事部/.personal/other/x.md'), true)
    assert.equal(write('人事部/面談/x.md'), true)
    const nowhere: WriteGuard = { root, getAccess, writeArea: jobWriteArea({ ...GRANT, writes: { area: 'none' } }) }
    assert.equal(decideToolWrite(nowhere, 'Write', { file_path: path.join(root, '人事部/.personal/reports/x.md'), content: 'x' }).deny, true)
    const read = (tool: string, input: Record<string, unknown>) => decideToolWrite(guard, tool, input).deny
    assert.equal(read('Read', { file_path: path.join(root, '人事部/面談/a.txt') }), false)
    assert.equal(read('Read', { file_path: path.join(root, '人事部/.personal/reports/x.md') }), false)
    assert.equal(read('Read', { file_path: path.join(root, '営業部/秘密.txt') }), true)
    assert.equal(read('Read', { file_path: path.join(root, '人事部/面談/link/秘密.txt') }), true, 'a link cannot lead out')
    assert.equal(read('Read', { file_path: '/etc/hosts' }), true)
    assert.equal(read('Grep', { pattern: 'x' }), true, 'Glob / Grep must name a place')
    assert.equal(read('Grep', { pattern: 'x', path: path.join(root, '人事部/面談') }), false)
    assert.equal(read('Glob', { pattern: '../../**', path: path.join(root, '人事部/面談') }), true)
    // An ordinary consultation's reads are not limited here.
    assert.equal(decideToolWrite({ root, getAccess }, 'Read', { file_path: path.join(root, '営業部/秘密.txt') }).deny, false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a Japanese deliverable folder (owner decision 2026-11-23): the turn runs, and every write stays in <place>/.personal/<folder>/', () => {
  const grant: JobGrant = { ...GRANT, writes: { area: 'deliverable', place: '人事部', folder: '面談レポート' } }
  // The app takes the turn (the one parser), and refuses a folder that is not one plain name: such a turn never runs.
  assert.deepEqual(parseJobTurn(turn({ grant }))?.grant.writes, grant.writes)
  for (const folder of ['..', '../営業部', '面談/報告', '.personal', 'ガイド'.normalize('NFD'), '面談 報告', 'a​b']) {
    assert.equal(parseJobTurn(turn({ grant: { ...GRANT, writes: { area: 'deliverable', place: '人事部', folder } } })), null, JSON.stringify(folder))
  }
  const root = realpathSync(makeTempDir('acb-job-guard-ja-'))
  try {
    mkdirSync(path.join(root, '人事部', '.personal', '面談レポート'), { recursive: true })
    mkdirSync(path.join(root, '営業部'), { recursive: true })
    symlinkSync(path.join(root, '営業部'), path.join(root, '人事部', '.personal', '面談レポート', 'link'))
    const area = jobWriteArea(grant)
    const getAccess = () => ({ version: 1, role: 'member', all: true, scopes: [] })
    const guard: WriteGuard = { root, getAccess, writeArea: area, readArea: area.reads }
    const write = (p: string) => decideToolWrite(guard, 'Write', { file_path: path.join(root, p), content: 'x' }).deny
    assert.equal(write('人事部/.personal/面談レポート/2026-11-23.md'), false)
    // NFC and NFD spellings of the same name are one folder (the guard reads every path in NFC, as the disk folds it); another name is not.
    assert.equal(write('人事部/.personal/面談レポート/x.md'.normalize('NFD')), false)
    assert.notEqual('面談レポート'.normalize('NFD'), '面談レポート', 'the folder has a character NFD changes')
    assert.equal(write('人事部/.personal/面談報告/x.md'), true)
    assert.equal(write('人事部/.personal/面談レポートx/x.md'), true)
    assert.equal(write('人事部/.personal/面談レポート'), true, 'the folder itself is not a file to write')
    assert.equal(write('営業部/.personal/面談レポート/x.md'), true)
    assert.equal(write('人事部/面談レポート/x.md'), true, 'never outside .personal')
    assert.equal(write('人事部/.personal/面談レポート/../x.md'), true, '.. climbs out')
    assert.equal(write('人事部/.personal/面談レポート/link/x.md'), true, 'a link cannot lead out')
    // A guard handed a folder that is not one plain name (an edited answer) writes nowhere, also where the path itself is plain.
    const bad: WriteGuard = { root, getAccess, writeArea: { place: '人事部', folder: '.git' } }
    assert.equal(decideToolWrite(bad, 'Write', { file_path: path.join(root, '人事部/.personal/.git/config'), content: 'x' }).deny, true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('new files in the shared folder: by what is reachable, never by commit dates; only once this PC has what the server has', async () => {
  const tmp = realpathSync(makeTempDir('acb-job-git-'))
  try {
    const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' }
    const run = (cwd: string, args: string[], extra: Record<string, string> = {}) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...env, ...extra } })
    const git = async (cwd: string, args: string[]) => run(cwd, args)
    const server = path.join(tmp, 'server.git')
    run(tmp, ['init', '-q', '--bare', '-b', 'main', server])
    const colleague = path.join(tmp, 'colleague')
    const root = path.join(tmp, 'mine')
    run(tmp, ['clone', '-q', server, colleague])
    run(colleague, ['checkout', '-q', '-b', 'main'])
    const commit = (file: string, date?: string) => {
      mkdirSync(path.dirname(path.join(colleague, file)), { recursive: true })
      writeFileSync(path.join(colleague, file), file)
      run(colleague, ['add', '-A'])
      run(colleague, ['commit', '-qm', file], date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {})
      run(colleague, ['push', '-q', 'origin', 'main'])
    }
    commit('人事部/面談/first.txt')
    run(tmp, ['clone', '-q', '-b', 'main', server, root])
    run(root, ['pull', '-q'])
    const longAgo = '2026-01-01T00:00:00.000Z'
    const P = '人事部/面談'
    // Codex's case, without any clock: fetched (09:59), then the occurrence listed and its mark taken (10:00); no
    // fetch since → never synced, whatever times the file carries or the PC's clock says later (set ahead or back).
    const fetchHead = path.join(root, '.git', 'FETCH_HEAD')
    let mark = await gitFetchMark(git, root, P)
    assert.ok(mark)
    assert.equal(await gitCheckPoint(git, root, P, mark), 'not-synced')
    for (const t of [new Date(Date.now() + 3_600_000), new Date(Date.now() - 3_600_000)]) {
      utimesSync(fetchHead, t, t)
      mark = await gitFetchMark(git, root, P)
      assert.equal(await gitCheckPoint(git, root, P, mark), 'not-synced', t.toISOString())
    }
    // No mark (it could not be taken): never synced.
    assert.equal(await gitCheckPoint(git, root, P, null), 'not-synced')
    // A fetch after the mark that brings nothing new still counts (git rewrites FETCH_HEAD every time).
    run(root, ['fetch', '-q'])
    const first = await gitCheckPoint(git, root, P, mark)
    assert.ok(first && first !== 'not-synced')
    // Made offline long ago, reaching the server only now: still new after the previous occurrence's commit.
    commit('人事部/面談/late.txt', '2026-01-02T00:00:00Z')
    commit('営業部/other.txt')
    mark = await gitFetchMark(git, root, P)
    // Fetched but not in HEAD (a fetch-only path, a sync stopped on a conflict): not yet, never `nothing`.
    run(root, ['fetch', '-q'])
    assert.equal(await gitCheckPoint(git, root, P, mark), 'not-synced')
    run(root, ['merge', '-q', '--ff-only', '@{upstream}'])
    const second = await gitCheckPoint(git, root, P, mark)
    assert.ok(second && second !== 'not-synced')
    // Never fetched when the mark was taken (a fresh clone has no FETCH_HEAD): the first fetch after it counts.
    const fresh = path.join(tmp, 'fresh')
    run(tmp, ['clone', '-q', '-b', 'main', server, fresh])
    const none = await gitFetchMark(git, fresh, P)
    assert.ok(none)
    assert.equal(await gitCheckPoint(git, fresh, P, none), 'not-synced')
    run(fresh, ['fetch', '-q'])
    assert.ok(typeof (await gitCheckPoint(git, fresh, P, none)) === 'object')
    assert.deepEqual(await newFilesByGit(git, root, '人事部/面談', { since: '2026-06-01T00:00:00.000Z', sinceCommit: first.commit, upto: second.commit }), ['人事部/面談/late.txt'])
    // Nothing added between the same commits; a commit this PC does not have is "not yet".
    assert.deepEqual(await newFilesByGit(git, root, '人事部/面談', { since: longAgo, sinceCommit: second.commit, upto: second.commit }), [])
    assert.equal(await newFilesByGit(git, root, '人事部/面談', { since: longAgo, sinceCommit: null, upto: 'f'.repeat(40) }), 'not-synced')
    assert.equal(await gitCheckPoint(git, root, '人事部/ない', mark), null)
    assert.equal(await gitCheckPoint(git, root, '../x', mark), null)
    assert.equal(await gitFetchMark(git, root, '人事部/ない'), null)
    // FETCH_HEAD gone since the mark (removed, not a fetch): not synced.
    mark = await gitFetchMark(git, root, P)
    rmSync(fetchHead)
    assert.equal(await gitCheckPoint(git, root, P, mark), 'not-synced')
    // A link at the place itself, or above it (committed by someone), is never followed, nor its repository used.
    const outside = path.join(tmp, 'outside')
    mkdirSync(path.join(outside, '他社'), { recursive: true })
    writeFileSync(path.join(outside, '他社', '秘密.txt'), 'x')
    run(outside, ['init', '-q'])
    symlinkSync(path.join(outside, '他社'), path.join(root, '営業部', '受付'))
    assert.equal(await gitCheckPoint(git, root, '営業部/受付', mark), null)
    assert.equal(await newFilesByGit(git, root, '営業部/受付', { since: longAgo, sinceCommit: null, upto: second.commit }), null)
    assert.equal(await newFilesByTime(root, '営業部/受付', longAgo, new Date().toISOString(), { min: 0, max: 0 }), null)
    symlinkSync(outside, path.join(root, 'リンク'))
    assert.equal(await newFilesByTime(root, 'リンク/他社', longAgo, new Date().toISOString(), { min: 0, max: 0 }), null)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('new files in a working folder (no git): by their time, within the window', async () => {
  const work = realpathSync(makeTempDir('acb-job-work-'))
  try {
    const since = '2026-06-01T00:00:00.000Z'
    mkdirSync(path.join(work, '人事部', '面談', '.personal'), { recursive: true })
    writeFileSync(path.join(work, '人事部', '面談', 'a.txt'), 'a')
    writeFileSync(path.join(work, '人事部', '面談', 'b.txt'), 'b')
    writeFileSync(path.join(work, '人事部', '面談', '.personal', 'mine.txt'), 'm')
    const old = new Date('2026-01-01T00:00:00Z')
    utimesSync(path.join(work, '人事部', '面談', 'a.txt'), old, old)
    const until = new Date(Date.now() + 60_000).toISOString()
    const same = { min: 0, max: 0 }
    assert.deepEqual(await newFilesByTime(work, '人事部/面談', since, until, same), ['人事部/面談/b.txt'])
    assert.deepEqual(await newFilesByTime(work, '人事部/面談', since, '2026-06-02T00:00:00.000Z', same), [])
    assert.equal(await newFilesByTime(work, '人事部/ない', since, until, same), null)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})

test('new files in a working folder are read on the server\'s clock: a PC clock off by minutes misses nothing, and an unknown or far-off one checks nothing', async () => {
  const work = realpathSync(makeTempDir('acb-job-clock-'))
  try {
    const dir = path.join(work, '人事部', '面談')
    mkdirSync(dir, { recursive: true })
    const at = (name: string, iso: string | number) => {
      writeFileSync(path.join(dir, name), name)
      const t = new Date(iso)
      utimesSync(path.join(dir, name), t, t)
    }
    const files = () => newFilesByTime(work, '人事部/面談', '2026-11-11T10:00:00.000Z', '2026-11-11T11:00:00.000Z', offset)
    let offset: { min: number; max: number } | null = null
    const S = Date.parse('2026-11-11T10:00:00.000Z')
    const U = Date.parse('2026-11-11T11:00:00.000Z')
    // This PC's clock 4 minutes ahead of the server's: written at 10:58 on the server, stamped 11:02 here — in the
    // window [10:00, 11:00) on the server's clock, outside it by the PC's own time (it would be missed).
    at('ahead.txt', '2026-11-11T11:02:00.000Z')
    offset = { min: -4 * 60_000, max: -4 * 60_000 + 300 }
    assert.deepEqual(await files(), ['人事部/面談/ahead.txt'])
    offset = { min: 0, max: 0 }
    assert.deepEqual(await files(), [])
    rmSync(path.join(dir, 'ahead.txt'))
    // The measured range widens the window, never narrows it: with ±10 s, the end moves 10 s later and the start
    // 10 s (+ the tolerance) earlier — files just inside those edges count, files beyond them do not.
    offset = { min: -10_000, max: 10_000 }
    at('start-in.txt', S - JOB_CLOCK_TOLERANCE_MS - 7_000)
    at('start-out.txt', S - JOB_CLOCK_TOLERANCE_MS - 13_000)
    at('end-in.txt', U + 5_000)
    at('end-out.txt', U + 15_000)
    assert.deepEqual((await files())?.sort(), ['人事部/面談/end-in.txt', '人事部/面談/start-in.txt'])
    for (const f of ['start-in.txt', 'start-out.txt', 'end-in.txt', 'end-out.txt']) rmSync(path.join(dir, f))
    // A file stamped while this PC's clock was up to the tolerance off, corrected since: seen (maybe twice), never missed.
    at('corrected.txt', S - 4 * 60_000)
    offset = { min: 0, max: 0 }
    assert.deepEqual(await files(), ['人事部/面談/corrected.txt'])
    // The difference unknown, further off than JOB_CLOCK_TOLERANCE_MS, too uncertain or not a range: no answer at all
    // (never `[]`).
    for (const o of [null, { min: 6 * 60_000, max: 6 * 60_000 }, { min: -6 * 60_000, max: -6 * 60_000 }, { min: 0, max: 6 * 60_000 }, { min: Number.NaN, max: 0 }, { min: 1_000, max: -1_000 }]) {
      offset = o
      assert.equal(await files(), null, JSON.stringify(o))
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})

test('a job\'s record token only with its run: none held → no token at all, never an ordinary one', async () => {
  const runs = createRunRegistry()
  const asked: unknown[] = []
  const fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    asked.push(JSON.parse(String(init?.body)))
    return new Response(JSON.stringify({ data: { token: 't', tokenId: 'i', scope: 'act' } }), { status: 201, headers: { 'content-type': 'application/json' } })
  }) as typeof globalThis.fetch
  const api = createRecordsApi({ baseUrl: () => 'https://acb.example', cookies: () => ['s=1'], fetch, runOf: runs.runOf })
  assert.equal(await api.openTurn(COMPANY, { conversationId: 'conv-job-00001', agent: 'claude-code', scope: 'act', requireRun: true }), null)
  assert.deepEqual(asked, [])
  runs.set(COMPANY, 'conv-job-00001', { id: 'run-j1', generation: 1 })
  assert.ok(await api.openTurn(COMPANY, { conversationId: 'conv-job-00001', agent: 'claude-code', scope: 'act', requireRun: true }))
  assert.deepEqual(asked, [{ conversationId: 'conv-job-00001', agent: 'claude-code', scope: 'act', run: { id: 'run-j1', generation: 1 } }])
})

test('the runner\'s queue: an occurrence runs as a job (never as a record\'s step) and is never handed to the person for its slot\'s time', () => {
  const [job] = parseJobTurns({ turns: [turn()] }) ?? []
  const queue = aiTurnQueue({ minutes: [], tasks: [], jobs: [job] })
  assert.deepEqual(queue.map(c => [c.id, c.job, c.notUrgent]), [[OCC, true, true]])
  // Its slot is in the past (the clock made it at its time): it is not a deadline the AI races.
  const log = freshLog(Date.now())
  assert.equal(handUrgent(log, queue, null, Date.parse('2026-11-11T00:30:00.000Z')), log)
})

test('not synced: nothing is claimed (tried later); a commit not here after the claim: given back, never `nothing`', async () => {
  const before = fakeServer()
  const { claims } = claimsFor(before, { jobs: { readShelfSkill: async () => null, fetchMark: async () => 'mark-0', checkPoint: async () => 'not-synced' as const, newFiles: async () => [], stopTurn: () => {} } })
  await claims.jobTurns(COMPANY)
  // Asked again a little later (no start counted: the runner's pass cap is for runs, not for waiting on a sync).
  assert.deepEqual(await claims.claim(COMPANY, OCC, 1, 'conv-job-00001'), { claimed: false, reason: 'unavailable', retryAfterMs: 30_000 })
  assert.equal(before.calls.some(c => c.path === '/job-run-claims'), false)

  const server = fakeServer()
  const second = claimsFor(server, { jobs: { readShelfSkill: async () => null, fetchMark: async () => 'mark-0', checkPoint: async () => ({ commit: 'c'.repeat(40) }), newFiles: async () => 'not-synced' as const, stopTurn: () => {} } }).claims
  await second.jobTurns(COMPANY)
  assert.deepEqual(await second.claim(COMPANY, OCC, 1, 'conv-job-00002'), { claimed: false, reason: 'unavailable', retryAfterMs: 30_000 })
  assert.deepEqual(finishes(server), [{ generation: 1, outcome: 'failed', failure: { class: 'temporary', code: 'NOT_SYNCED' } }])
})

test('the report refused (paused, stopped, its time): the AI is told no やること was made, and the consultation stays open', async () => {
  const server = fakeServer({ finish: 409 })
  const { claims } = claimsFor(server)
  await claims.jobTurns(COMPANY)
  assert.ok((await claims.claim(COMPANY, OCC, 1, 'conv-job-00001')).claimed)
  const report = claims.jobReporter('conv-job-00001')!
  const said = await report({ title: '面談の報告を確かめる' })
  assert.ok(said?.includes('やることは作られませんでした'), said ?? '')
  // Asked again, the same answer; nothing is finished twice.
  assert.equal(await report({ title: '面談の報告を確かめる' }), said)
  assert.equal(finishes(server).length, 1)
  assert.deepEqual(await claims.settle(COMPANY, OCC), { outcome: 'failed' })
  assert.equal(finishes(server).length, 1)
})

test('the chat server never runs a job\'s turn without its run: the token is asked only with the run, and none → no turn', async () => {
  const { startChatServer } = await import('../electron/chat-server')
  const asked: unknown[] = []
  const server = await startChatServer({ chatPlace: trustingChatPlace,
    getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    pluginStepTools: () => ({ allowsRecordTool: () => true, builtinTools: [] }),
    getWriteGuard: () => ({ root: os.tmpdir(), getAccess: () => undefined }),
    stepWriteArea: async () => ({ nowhere: true, reads: [] }),
    // The run was taken away between the ceiling and the token: no token.
    createRecordTools: async request => { asked.push(request.requireRun); return null },
  })
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: 'hi' }] }], companyId: 'co', companyRootPath: os.tmpdir(), appSessionId: 'conv-job-00010', aiTurnStep: 'job-procedure' }),
    })
    assert.equal(res.status, 400)
    assert.equal((await res.json() as { code: string }).code, 'AI_TURN_NOT_SUPPORTED')
    assert.deepEqual(asked, [true])
  } finally {
    server.server.close()
  }
})

test('a working folder\'s check runs only on a clock known to agree with the server\'s: unknown or far off → given back, never `nothing`', async () => {
  const untils: string[] = []
  const working = (offsets: unknown[]) => ({
    readShelfSkill: async () => null, fetchMark: async () => 'mark-0', checkPoint: async () => ({ commit: null }),
    newFiles: async (_r: string | null, _p: string, w: { offset: unknown; until: string }) => { offsets.push(w.offset); untils.push(w.until); return [] }, stopTurn: () => {},
  })
  for (const opts of [{ serverAheadMs: 10 * 60_000 }, { serverAheadMs: -10 * 60_000 }, { noServerTime: true }]) {
    const server = fakeServer(opts)
    const offsets: unknown[] = []
    const { claims } = claimsFor(server, { jobs: working(offsets) })
    await claims.jobTurns(COMPANY)
    assert.deepEqual(await claims.claim(COMPANY, OCC, 1, 'conv-job-00001'), { claimed: false, reason: 'unavailable' })
    assert.deepEqual(finishes(server), [{ generation: 1, outcome: 'failed', failure: { class: 'temporary', code: 'CLOCK_NOT_TRUSTED' } }], JSON.stringify(opts))
    assert.deepEqual(offsets, [], 'no check is made on that clock')
  }
  // Two minutes apart: the check runs with the measured difference (and nothing found is `nothing`, as usual).
  const server = fakeServer({ serverAheadMs: 2 * 60_000 })
  const offsets: Array<{ min: number; max: number }> = []
  const { claims } = claimsFor(server, { jobs: working(offsets) })
  await claims.jobTurns(COMPANY)
  assert.deepEqual(await claims.claim(COMPANY, OCC, 1, 'conv-job-00002'), { claimed: false, reason: 'taken' })
  assert.equal(offsets.length, 1)
  assert.ok(offsets[0].min <= 2 * 60_000 + 50 && offsets[0].max >= 2 * 60_000 - 50 && offsets[0].max - offsets[0].min < 5_000, JSON.stringify(offsets[0]))
  // An older server names no window end (no `checkUntil`): it is the server's now, not this PC's.
  assert.ok(Math.abs(Date.parse(untils[0]) - (Date.now() + 2 * 60_000)) < 5_000, untils[0])
  assert.deepEqual(finishes(server), [{ generation: 1, outcome: 'done', jobResult: 'nothing' }])
})

test('the shared folder\'s "synced?" mark is taken once, at the first check after the server listed the occurrence, and kept — never retaken by a later check', async () => {
  const server = fakeServer()
  const marks: Array<string | null> = []
  let taken = 0
  const { claims } = claimsFor(server, { jobs: { readShelfSkill: async () => null, fetchMark: async () => `mark-${++taken}`, checkPoint: async (_r: string | null, _p: string, mark: string | null) => { marks.push(mark); return 'not-synced' as const }, newFiles: async () => [], stopTurn: () => {} } })
  await claims.jobTurns(COMPANY)
  assert.deepEqual(await claims.claim(COMPANY, OCC, 1, 'conv-job-00001'), { claimed: false, reason: 'unavailable', retryAfterMs: 30_000 })
  // Listed again and checked again: still the first mark (a later one would hide the fetches made in between).
  await claims.jobTurns(COMPANY)
  await claims.claim(COMPANY, OCC, 1, 'conv-job-00002')
  assert.deepEqual(marks, ['mark-1', 'mark-1'])
})

test('a mark that could not be taken is not kept: that check is never synced, and the next one takes it', async () => {
  const server = fakeServer()
  const marks: Array<string | null> = []
  const answers: Array<string | null> = [null, 'mark-2']
  const { claims } = claimsFor(server, { jobs: { readShelfSkill: async () => null, fetchMark: async () => (answers.length > 0 ? answers.shift()! : 'mark-x'), checkPoint: async (_r: string | null, _p: string, mark: string | null) => { marks.push(mark); return 'not-synced' as const }, newFiles: async () => [], stopTurn: () => {} } })
  await claims.jobTurns(COMPANY)
  await claims.claim(COMPANY, OCC, 1, 'conv-job-00001')
  await claims.claim(COMPANY, OCC, 1, 'conv-job-00002')
  await claims.claim(COMPANY, OCC, 1, 'conv-job-00003')
  assert.deepEqual(marks, [null, 'mark-2', 'mark-2'])
})

test('an occurrence this app took off its list (finished `nothing`) is forgotten: listed again, a new mark is taken', async () => {
  const server = fakeServer()
  const marks: Array<string | null> = []
  let taken = 0
  let point: 'not-synced' | { commit: string } = { commit: 'c'.repeat(40) }
  const { claims } = claimsFor(server, { jobs: { readShelfSkill: async () => null, fetchMark: async () => `mark-${++taken}`, checkPoint: async (_r: string | null, _p: string, mark: string | null) => { marks.push(mark); return point }, newFiles: async () => [], stopTurn: () => {} } })
  await claims.jobTurns(COMPANY)
  assert.deepEqual(await claims.claim(COMPANY, OCC, 1, 'conv-job-00001'), { claimed: false, reason: 'taken' })
  // The server lists it again later (e.g. 「もう一度」): only a fetch after this listing counts.
  point = 'not-synced'
  await claims.jobTurns(COMPANY)
  await claims.claim(COMPANY, OCC, 1, 'conv-job-00002')
  assert.deepEqual(marks, ['mark-1', 'mark-2'])
})

test('the time limit\'s clock difference never counts the answer\'s travel as the server being behind (the AI stops on time)', async () => {
  // The run started 29 minutes less 1.6 s before the server stamped the claim (30 approved, stopped 1 min before):
  // 1.6 s were left then. The answer takes 1 s to arrive — that second is gone too, never added back.
  const server = fakeServer({ createdAt: new Date(Date.now() - 29 * 60_000 + 1_600).toISOString(), claimAnswerDelayMs: 1_000 })
  const { claims, stopped } = claimsFor(server)
  await claims.jobTurns(COMPANY)
  assert.ok((await claims.claim(COMPANY, OCC, 1, 'conv-job-00001')).claimed)
  await new Promise(resolve => setTimeout(resolve, 1_100))
  assert.deepEqual(stopped, ['conv-job-00001'])
  await claims.settle(COMPANY, OCC)
})

for (const step of ['job-procedure', 'sample-sales__prepare']) test(`a run lost while its turn was being prepared never runs (${step}): the turn, once tracked, is stopped as job-ended`, async () => {
  // Review of 4b-2 (M1): the run was lost (a renew refused, the watch's window) during the awaits between the ceiling and
  // the turn's registration — main's stop found no turn then. The chat server asks the ceiling again once it tracks it.
  const { startChatServer } = await import('../electron/chat-server')
  let asked = 0
  const server = await startChatServer({ chatPlace: trustingChatPlace,
    getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    // Held when the turn starts, gone by the time it is tracked.
    pluginStepTools: () => (asked++ === 0 ? { allowsRecordTool: () => true, builtinTools: [] } : null),
    getWriteGuard: async () => ({ root: os.tmpdir(), getAccess: () => undefined }),
    stepWriteArea: async () => ({ nowhere: true, reads: [] }),
    createRecordTools: async () => ({ specs: [], execute: async () => '', close: async () => {}, instructions: '', readTask: async () => null, linkNewFile: async () => false }) as never,
  })
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: 'hi' }] }], companyId: 'co', companyRootPath: os.tmpdir(), appSessionId: 'conv-job-00020', aiTurnStep: step }),
    })
    const text = await res.text()
    assert.ok(asked >= 2, `the ceiling is asked again after tracking (${asked})`)
    assert.match(text, /自動の仕事/, text.slice(0, 400))
    assert.equal(server.turns.runningCount(), 0)
  } finally {
    server.server.close()
  }
})

test('a job turn gets no broker variables: no one is there, so no pass to the relay (owner decision D3); a consultation keeps its pass', async () => {
  // key-broker.md "Unattended turns get no pass": the chat server never asks the key broker for a turn with a step ceiling.
  const { startChatServer } = await import('../electron/chat-server')
  const brokerAsked: string[] = []
  let ceilings = 0
  const server = await startChatServer({ chatPlace: trustingChatPlace,
    getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    // Held when the turn starts, gone once it is tracked: the turn stops before any AI runs, after its environment is made.
    pluginStepTools: () => (ceilings++ === 0 ? { allowsRecordTool: () => true, builtinTools: [] } : null),
    getWriteGuard: async () => ({ root: os.tmpdir(), getAccess: () => undefined }),
    stepWriteArea: async () => ({ nowhere: true, reads: [] }),
    createRecordTools: async () => ({ specs: [], execute: async () => '', close: async () => {}, instructions: '', readTask: async () => null, linkNewFile: async () => false }) as never,
    getBrokerEnv: async ({ conversationId }) => { brokerAsked.push(conversationId); return { ACB_BROKER_URL: 'https://acb.example/api/broker' } },
  })
  const post = (body: Record<string, unknown>) => fetch(`http://127.0.0.1:${server.port}/api/chat`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: 'hi' }] }], companyId: 'co', companyRootPath: os.tmpdir(), ...body }),
  })
  try {
    const job = await (await post({ appSessionId: 'conv-job-00030', aiTurnStep: 'job-procedure' })).text()
    // The turn got past the point where its environment is made (it was tracked, then stopped as job-ended).
    assert.match(job, /自動の仕事/, job.slice(0, 400))
    assert.deepEqual(brokerAsked, [], 'a job turn never asks the key broker')
    // The control: an ordinary consultation through the same server still asks (so the check above is not vacuous).
    await (await post({ appSessionId: 'conv-chat-00031' })).text()
    assert.deepEqual(brokerAsked, ['conv-chat-00031'])
  } finally {
    server.server.close()
  }
})

// クラウド実行 Level 2 (「自動」の仕事): the run keeps each meeting's note on ACB, and ［クラウドで続ける］ hands it over.
const MEETING_GRANT: JobGrant = {
  tools: ['records'], creates: ['task'], routes: ['GET /minutes/:recordId/text'], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 30, runsPerDay: 1 },
}
const autoTurn = { cloudContinue: true, check: { kind: 'new_meetings', titleWords: [] }, grant: MEETING_GRANT, meetings: [{ id: 'meeting-0000000000000001', title: '商談', at: '2026-11-10T01:00:00.000Z' }] }

test('「自動」の仕事の実行だけが会議のまとめを残せ、引き受けた世代を添えて送る（ほかの仕事には道具が無い）', async () => {
  const server = fakeServer({ turnOver: autoTurn })
  const { claims } = claimsFor(server)
  await claims.jobTurns(COMPANY)
  assert.ok((await claims.claim(COMPANY, OCC, 1, 'conv-job-00001')).claimed)
  // The chat server's ceiling lets the tool through only in this run (Codex on #1351: it was registered but not allowed).
  assert.equal(claims.jobTools('conv-job-00001', 'job-procedure')?.allowsRecordTool('job_step'), true)
  const step = claims.jobStepper('conv-job-00001')
  assert.ok(step)
  assert.equal(await step({ meetingId: 'meeting-0000000000000001', note: 'A社：予算の上限が未定。' }), null)
  assert.deepEqual(server.calls.filter(c => c.path === '/job-runs/run-j1/steps').map(c => c.body), [{ generation: 1, key: 'meeting-0000000000000001', note: 'A社：予算の上限が未定。' }])
  assert.equal(claims.jobStepper('conv-other-0001'), null)

  const plain = fakeServer()
  const other = claimsFor(plain).claims
  await other.jobTurns(COMPANY)
  assert.ok((await other.claim(COMPANY, OCC, 1, 'conv-job-00002')).claimed)
  assert.equal(other.jobStepper('conv-job-00002'), null)
  assert.equal(other.jobTools('conv-job-00002', 'job-procedure')?.allowsRecordTool('job_step'), false)
  assert.deepEqual(other.jobContinuable(COMPANY), [])
})

test('［クラウドで続ける］：持っている世代で頼み、通ったら AI を止め、この PC からは何も終わらせない。断られたらこの PC のまま', async () => {
  const server = fakeServer({ turnOver: autoTurn })
  const { claims, stopped } = claimsFor(server)
  await claims.jobTurns(COMPANY)
  assert.ok((await claims.claim(COMPANY, OCC, 1, 'conv-job-00001')).claimed)
  assert.deepEqual(claims.jobContinuable(COMPANY), [{ jobId: `job.${'2'.repeat(32)}`, occurrenceId: OCC }])
  assert.deepEqual(await claims.jobHandOver(COMPANY, OCC), { ok: true })
  assert.deepEqual(server.calls.filter(c => c.path === '/job-runs/run-j1/handover').map(c => c.body), [{ generation: 1 }])
  assert.deepEqual(stopped, ['conv-job-00001'])
  assert.deepEqual(claims.jobContinuable(COMPANY), [])
  assert.deepEqual(await claims.settle(COMPANY, OCC), { outcome: 'put-back' })
  assert.deepEqual(finishes(server), [])

  const refusing = fakeServer({ turnOver: autoTurn, handover: 409 })
  const second = claimsFor(refusing)
  await second.claims.jobTurns(COMPANY)
  assert.ok((await second.claims.claim(COMPANY, OCC, 1, 'conv-job-00002')).claimed)
  const r = await second.claims.jobHandOver(COMPANY, OCC)
  assert.equal(r.ok, false)
  assert.deepEqual(second.stopped, [])
  assert.deepEqual(await second.claims.settle(COMPANY, OCC), { outcome: 'put-back' })
  assert.deepEqual(finishes(refusing), [{ generation: 1, outcome: 'failed', failure: { class: 'temporary', code: 'UNFINISHED' } }])
})

test('the lengths the AI is told — in the message and in the tool — are the lengths the server takes', async () => {
  const got: unknown[] = []
  const tools = createJobReportTools(async r => { got.push(r); return null })
  const { title, summary } = tools.specs[0].schema.shape as Record<string, { description?: string }>
  const message = jobFirstMessage({ name: 'x', found: { kind: 'files', files: ['a.txt'] }, procedure: '# 手順', grant: GRANT, deadline: '10:00' })
  const stated = (text: string) => [...text.matchAll(/(\d+)文字まで/g)].map(m => Number(m[1]))
  const said = stated(`${title.description}${summary.description}`)
  assert.equal(said.length, 2)
  assert.deepEqual(stated(message), said)
  await tools.execute('job_report', { title: 'あ'.repeat(said[0]), summary: 'い'.repeat(said[1]) }, undefined as never)
  assert.equal(got.length, 1)
  assert.notEqual(parseJobRunResult(got[0]), null)
  assert.equal(parseJobRunResult({ title: 'あ', summary: 'い'.repeat(said[1] + 1) }), null)
})
