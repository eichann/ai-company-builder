/**
 * クラウド実行 Level 1 PR 3: the cloud runner's own route (routes/cloud-runner.ts, services/jobs/cloud-runs.ts; the contract:
 * shared/types/cloud-runner.ts). A member's own runner claims the occurrence its delivery names with the delivery's one-time
 * pass, and goes on with the run's own pass through the PC's run core — never with the member's session, never by naming a
 * company, a member or an occurrence, never to a person's 「もう一度」 or reconciliation. Each test names the decision it guards;
 * each guard was broken once and its test failed.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import { resolve } from 'path'

const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: {
    handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })),
    api: { getSession: vi.fn().mockResolvedValue(null) },
  },
}))

import { Hono } from 'hono'
import { db, initDatabase } from '../../src/db'
import { companiesRoute } from '../../src/routes/companies'
import { jobsRoute } from '../../src/routes/jobs'
import { aiRunsRoute } from '../../src/routes/ai-runs'
import { cloudRunnerRoute } from '../../src/routes/cloud-runner'
import { services } from '../../src/composition'
import { sqliteCloudDeliveries } from '../../src/adapters/sqlite/cloud-deliveries'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { randomIds, sha256TokenDigest } from '../../src/adapters/system'
import { createServiceRecordWriter } from '../../src/services/record-engine/service-writer'
import { createCloudDispatch } from '../../src/services/jobs/cloud-dispatch'
import { CLOUD_RUNNER_BASE, CLOUD_RUNNER_HEADERS, CLOUD_RUNNER_ROUTES } from '../../../shared/types/cloud-runner'
import { occurrenceTaskId } from '../../../shared/core/jobs'
import { fakeCloudRunnerStarter } from '../helpers/fake-cloud-runner-starter'
import { captureLogOutput } from '../helpers/log-output'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })

const app = new Hono()
app.route('/api/companies', companiesRoute)
app.route('/api/companies/:companyId', jobsRoute)
app.route('/api/companies/:companyId', aiRunsRoute)
app.route(CLOUD_RUNNER_BASE, cloudRunnerRoute)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const MINUTE = 60_000
const KEY = 'k'.repeat(40)
let CO = ''

async function as(user: string, method: string, path: string, body?: unknown) {
  currentUser.id = user
  const res = await app.request(`/api/companies/${CO}${path}`, { method, headers: { 'Content-Type': 'application/json', 'X-ACB-Job-Accept': 'separate', 'X-ACB-Job-Schemas': '1,2,3,4,5,6' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
/** The runner's call: no session at all (whoever was signed in last is cleared), its key, its id and a pass. */
async function runner(method: string, path: string, pass: string, opts: { key?: string | null; runnerId?: string; body?: unknown } = {}) {
  currentUser.id = null
  const headers: Record<string, string> = { 'Content-Type': 'application/json', [CLOUD_RUNNER_HEADERS.authorization]: `Bearer ${pass}`, [CLOUD_RUNNER_HEADERS.runner]: opts.runnerId ?? 'runner-cr-alice' }
  if (opts.key !== null) headers[CLOUD_RUNNER_HEADERS.key] = opts.key ?? KEY
  const res = await app.request(`${CLOUD_RUNNER_BASE}${path}`, { method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const owner = () => ({ companyId: CO, userId: 'cr2-owner', role: 'owner' })
const companyData = sqliteCompanyData(db)
const deliveries = sqliteCloudDeliveries(db)

const meetingWriter = createServiceRecordWriter({
  companyData, transactions: sqliteTransactions(db), clock: { now: () => new Date().toISOString(), nowMs: () => Date.now() }, ids: randomIds,
  isMember: (co, user) => sqliteMembershipRepository(db).roleOf(co, user) !== null,
  roleOf: (co, user) => sqliteMembershipRepository(db).roleOf(co, user),
  notify: () => {}, recordChanged: () => {},
})
function meeting(title: string, members: string[], at: number): string {
  const r = meetingWriter.create(CO, {
    type: 'meeting', title, members, fields: { assignee: members[0], meeting_at: new Date(at).toISOString() },
    actor: { id: 'acb:minutes', kind: 'external', source: 'minutes' }, quiet: true,
  })
  if (!r.ok) throw new Error(r.reason)
  return r.record.id
}

let SHELF = ''
/** A cloud job of alice's, a meeting of hers, its occurrence due, and — at 22:30 that night — a started delivery. */
async function started(): Promise<{ job: string; occ: string; meetingId: string; pass: string; deliveryId: string }> {
  vi.setSystemTime(new Date('2026-12-19T12:00:00Z'))
  const made = await as('cr2-owner', 'POST', '/jobs', {
    definition: {
      schema: 6, name: '商談の確認', actingUser: 'cr-alice', trigger: { every: 'day', at: '09:00', businessDaysOnly: false },
      check: { kind: 'new_meetings', titleWords: ['商談'] }, run: { kind: 'procedure', procedure: { source: 'shelf_skill', item: SHELF } },
      placement: 'cloud', subscription: 'member', missed: { policy: 'latest_only', expiresAfterMinutes: 1440 },
      grant: { tools: ['records'], creates: ['task'], routes: ['GET /minutes/:recordId/text'], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 30, runsPerDay: 1 } },
    },
  })
  expect(made.status, JSON.stringify(made.body)).toBe(201)
  const job = made.body.data.id
  expect((await as('cr2-owner', 'POST', `/jobs/${job}/approve`, { version: 1 })).status).toBe(200)
  expect((await as('cr-alice', 'POST', `/me/jobs/${job}/accept`, { version: 1 })).status).toBe(200)
  vi.setSystemTime(new Date('2026-12-19T23:00:00Z'))
  const meetingId = meeting('商談：A社', ['cr-alice'], Date.now() - 5 * MINUTE)
  vi.setSystemTime(new Date('2026-12-20T00:10:00Z'))
  services.jobOccurrences.makeOccurrences(CO)
  const occ = (db.prepare('SELECT id FROM ai_job_occurrences WHERE company_id = ? AND job_id = ?').get(CO, job) as Json).id
  vi.setSystemTime(new Date('2026-12-20T13:30:00Z'))
  const starter = fakeCloudRunnerStarter()
  const dispatch = createCloudDispatch({
    companyData, deliveries, starter, transactions: sqliteTransactions(db), clock: { now: () => new Date().toISOString(), nowMs: () => Date.now() }, ids: randomIds,
    tokenDigest: sha256TokenDigest, timeZoneOf: () => 'Asia/Tokyo', memberOf: (co, user) => services.access.memberOf(co, user),
    aiStops: member => services.agentStops.policyFor(member), log: { info: () => {}, warn: () => {} },
  })
  expect(dispatch.scan(CO)).toBe(1)
  expect(await dispatch.startReserved(CO)).toBe(1)
  return { job, occ, meetingId, pass: starter.asked[0].pass, deliveryId: starter.asked[0].deliveryId }
}
const deliveryOf = (id: string) => deliveries.byId(CO, id)
const occState = (id: string) => (db.prepare('SELECT state FROM ai_job_occurrences WHERE company_id = ? AND id = ?').get(CO, id) as Json).state

beforeAll(async () => {
  initDatabase()
  process.env.OPERATOR_USER_IDS = 'cr2-owner'
  currentUser.id = 'cr2-owner'
  const res = await app.request('/api/companies', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Cloud Runner Route Co', folderKind: 'none' }) })
  CO = ((await res.json()) as Json).data.id
  const at = new Date().toISOString()
  db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${CO}-cr-alice`, 'cr-alice', CO, 'member', at, at)
  const shelf = services.skillShelf.publish(owner(), {
    kind: 'skill', departmentId: null, name: 'meeting-points', files: [{ path: 'SKILL.md', base64: Buffer.from('# 会議の確認\n確認事項を出す。').toString('base64') }], expectedVersion: null,
  })
  if (!shelf.ok) throw new Error(JSON.stringify(shelf.body))
  SHELF = shelf.value.item.id
  vi.useFakeTimers({ toFake: ['Date'] })
})

beforeEach(() => {
  process.env.CLOUD_RUNNER_KEY = KEY
  for (const t of ['ai_cloud_deliveries', 'ai_cloud_quota_waits', 'ai_job_occurrences', 'ai_job_versions', 'ai_jobs', 'notifications', 'agent_stops']) db.prepare(`DELETE FROM ${t}`).run()
  db.prepare("DELETE FROM ai_runs WHERE subject_kind = 'occurrence'").run()
  db.prepare("DELETE FROM record_state WHERE record_id IN (SELECT id FROM records WHERE type IN ('task', 'meeting'))").run()
  db.prepare("DELETE FROM records WHERE type IN ('task', 'meeting')").run()
})
afterAll(() => { delete process.env.CLOUD_RUNNER_KEY })

describe('クラウドの実行係は、配る予約の1回きりの合言葉で引き受け、PC と同じ実行の芯を通る', () => {
  it('引き受けると回と読める会議が渡り、終わりは本人だけのやること1つになる', async () => {
    const { occ, meetingId, pass, deliveryId } = await started()
    const claim = await runner('POST', '/claim', pass)
    expect(claim.status, JSON.stringify(claim.body)).toBe(201)
    const { run, runToken, turn } = claim.body.data
    expect(turn).toMatchObject({ occurrenceId: occ, procedure: { source: 'shelf_skill', item: SHELF }, meetings: [{ id: meetingId }] })
    expect(Date.parse(turn.deadlineAt) - Date.parse(run.createdAt)).toBe(30 * MINUTE)
    expect(deliveryOf(deliveryId)).toMatchObject({ state: 'claimed', runId: run.id, runnerId: 'runner-cr-alice' })
    expect(occState(occ)).toBe('running')
    // The pinned Skill, at its version.
    const skill = await runner('GET', '/skill', runToken)
    expect(skill.status).toBe(200)
    expect(skill.body.data).toMatchObject({ name: 'meeting-points', version: turn.procedure.fingerprint })
    expect((await runner('GET', '/stop', runToken)).body.data).toEqual({ stopped: false })
    expect((await runner('POST', '/renew', runToken, { body: { generation: run.generation } })).status).toBe(200)
    const done = await runner('POST', '/finish', runToken, { body: { generation: run.generation, outcome: 'done', jobResult: { title: 'A社：予算の上限を確かめる', summary: '予算の話が出ませんでした。' } } })
    expect(done.status, JSON.stringify(done.body)).toBe(200)
    expect(occState(occ)).toBe('done')
    const task = db.prepare('SELECT id, personal_owner FROM records WHERE company_id = ? AND id = ?').get(CO, occurrenceTaskId(occ)) as Json
    expect(task).toMatchObject({ personal_owner: 'cr-alice' })
    expect(deliveryOf(deliveryId)).toMatchObject({ state: 'ended', outcomeCode: 'FINISHED' })
    // The lookup after a lost answer still answers (never a second finish).
    expect((await runner('GET', '/run', runToken)).body.data.run).toMatchObject({ id: run.id, state: 'done' })
    expect((await runner('POST', '/finish', runToken, { body: { generation: run.generation, outcome: 'done', jobResult: 'nothing' } })).status).toBe(409)
  })

  it('合言葉は1回だけ。2回目の引き受けも、合言葉での続きの呼び出しも断る', async () => {
    const { pass } = await started()
    expect((await runner('POST', '/claim', pass)).status).toBe(201)
    expect(await runner('POST', '/claim', pass)).toMatchObject({ status: 409, body: { code: 'DELIVERY_GONE' } })
    // The claim's pass is not the run's: once spent, nothing takes it (the stop is asked with it only before the claim).
    expect(await runner('GET', '/stop', pass)).toMatchObject({ status: 409, body: { code: 'DELIVERY_GONE' } })
    expect(await runner('POST', '/renew', pass, { body: { generation: 1 } })).toMatchObject({ status: 401, body: { code: 'RUNNER_UNKNOWN' } })
  })

  it('配備の鍵・実行係の id・合言葉のどれかが違えば断る。鍵が設定されていなければ受け口は無い', async () => {
    const { pass } = await started()
    expect(await runner('POST', '/claim', pass, { key: 'x'.repeat(40) })).toMatchObject({ status: 401, body: { code: 'RUNNER_UNKNOWN' } })
    expect(await runner('POST', '/claim', pass, { key: null })).toMatchObject({ status: 401, body: { code: 'RUNNER_UNKNOWN' } })
    expect(await runner('POST', '/claim', pass, { runnerId: 'runner-cr-bobby' })).toMatchObject({ status: 401, body: { code: 'RUNNER_UNKNOWN' } })
    expect(await runner('POST', '/claim', 'p'.repeat(64))).toMatchObject({ status: 401, body: { code: 'RUNNER_UNKNOWN' } })
    delete process.env.CLOUD_RUNNER_KEY
    expect(await runner('POST', '/claim', pass)).toMatchObject({ status: 404, body: { code: 'RUNNER_NOT_SET_UP' } })
    process.env.CLOUD_RUNNER_KEY = KEY
    // None of those spent the pass.
    expect((await runner('POST', '/claim', pass)).status).toBe(201)
  })

  // Independent review of PR 3: the pass is spent before the run core is asked.
  it('同じ合言葉で同時に2回引き受けても、通るのは1回だけで、その実行は続けられる', async () => {
    const { pass } = await started()
    const [a, b] = await Promise.all([runner('POST', '/claim', pass), runner('POST', '/claim', pass)])
    const won = [a, b].filter(r => r.status === 201)
    expect(won).toHaveLength(1)
    expect([a, b].find(r => r.status !== 201)).toMatchObject({ status: 409, body: { code: 'DELIVERY_GONE' } })
    const { run, runToken } = won[0].body.data
    expect((await runner('POST', '/renew', runToken, { body: { generation: run.generation } })).status).toBe(200)
  })

  it('実行の承認された時間を過ぎたら、実行の合言葉でも何も通らない（調べるだけは通る）', async () => {
    const { pass } = await started()
    const { run, runToken } = (await runner('POST', '/claim', pass)).body.data
    for (let i = 0; i < 7; i++) {
      vi.setSystemTime(Date.now() + 4 * MINUTE)
      expect((await runner('POST', '/renew', runToken, { body: { generation: run.generation } })).status).toBe(200)
    }
    vi.setSystemTime(Date.now() + 3 * MINUTE) // 31 minutes after the claim (approved: 30)
    expect(await runner('POST', '/renew', runToken, { body: { generation: run.generation } })).toMatchObject({ status: 409, body: { code: 'DELIVERY_GONE' } })
    expect((await runner('GET', '/run', runToken)).status).toBe(200)
  })

  it('期限を過ぎた予約は引き受けられない', async () => {
    const { pass } = await started()
    vi.setSystemTime(Date.now() + 11 * MINUTE)
    expect(await runner('POST', '/claim', pass)).toMatchObject({ status: 409, body: { code: 'DELIVERY_GONE' } })
  })

  it('クラウドの実行は、本人の道（ログインの Cookie）からは見えず触れない。人の「もう一度」・照合の道も実行係には無い', async () => {
    const { pass } = await started()
    const { run, runToken } = (await runner('POST', '/claim', pass)).body.data
    for (const [method, path, body] of [['GET', `/ai-runs/${run.id}`, undefined], ['POST', `/ai-runs/${run.id}/renew`, { generation: run.generation }],
      ['POST', `/ai-runs/${run.id}/finish`, { generation: run.generation, outcome: 'done', jobResult: 'nothing' }], ['POST', `/ai-runs/${run.id}/retry`, undefined]] as const) {
      expect(await as('cr-alice', method, path, body), path).toMatchObject({ status: 404, body: { code: 'RUN_NOT_FOUND' } })
    }
    expect((await as('cr-alice', 'GET', '/ai-runs')).body.data.runs).toEqual([])
    // The runner's pass reaches nothing of the member's routes (there is no session; a pass is not one).
    currentUser.id = null
    const res = await app.request(`/api/companies/${CO}/ai-runs/${run.id}`, { headers: { Authorization: `Bearer ${runToken}` } })
    expect(res.status).toBe(401)
    // The run goes on: the runner's renew still holds it.
    expect((await runner('POST', '/renew', runToken, { body: { generation: run.generation } })).status).toBe(200)
  })

  it('止めると、実行係の呼び出しはすべて止まる（延長も終わりも断る）', async () => {
    const { pass } = await started()
    const { run, runToken } = (await runner('POST', '/claim', pass)).body.data
    expect(services.agentStops.stop(owner(), { userId: 'cr-alice', tool: 'write' }).ok).toBe(true)
    expect((await runner('GET', '/stop', runToken)).body.data).toEqual({ stopped: true })
    expect(await runner('POST', '/renew', runToken, { body: { generation: run.generation } })).toMatchObject({ status: 503, body: { code: 'AI_STOPPED' } })
    expect(await runner('POST', '/finish', runToken, { body: { generation: run.generation, outcome: 'done', jobResult: 'nothing' } })).toMatchObject({ status: 503 })
    expect(await runner('GET', '/skill', runToken)).toMatchObject({ status: 503 })
  })

  it('停止中は引き受けない（予約のあとに止められた場合も）', async () => {
    const { pass } = await started()
    expect(services.agentStops.stop(owner(), { userId: 'cr-alice', tool: 'write' }).ok).toBe(true)
    expect(await runner('POST', '/claim', pass)).toMatchObject({ status: 503, body: { code: 'AI_STOPPED' } })
  })

  it('古い世代や切れた実行権での終わりは受けない。読めるのはその回で見つかった会議の議事録だけ', async () => {
    const { pass } = await started()
    const { run, runToken } = (await runner('POST', '/claim', pass)).body.data
    expect(await runner('POST', '/finish', runToken, { body: { generation: run.generation + 1, outcome: 'done', jobResult: { title: 'x' } } })).toMatchObject({ status: 409, body: { code: 'RUN_SUPERSEDED' } })
    expect(await runner('GET', `/minutes/${'meeting-0000000000000000'}`, runToken)).toMatchObject({ status: 403, body: { code: 'MEETING_NOT_IN_TURN' } })
    // A failure the runner reports is never "unknown outside result": it reached nothing outside.
    expect(await runner('POST', '/finish', runToken, { body: { generation: run.generation, outcome: 'failed', failure: { class: 'unknown-result' } } })).toMatchObject({ status: 400 })
    vi.setSystemTime(Date.now() + 6 * MINUTE)
    expect(await runner('POST', '/finish', runToken, { body: { generation: run.generation, outcome: 'done', jobResult: { title: 'x' } } })).toMatchObject({ status: 409, body: { code: 'RUN_SUPERSEDED' } })
  })

  // Codex review of PR 3.
  it('一時的な失敗で終えると、その配る予約は終わり、再試行の時刻のあと次の予約で同じ実行を引き受け直せる', async () => {
    const { occ, pass, deliveryId } = await started()
    const { run, runToken } = (await runner('POST', '/claim', pass)).body.data
    // Meetings were found: 「nothing」 is not an answer.
    expect(await runner('POST', '/finish', runToken, { body: { generation: run.generation, outcome: 'done', jobResult: 'nothing' } })).toMatchObject({ status: 400, body: { code: 'JOB_NOTHING_REFUSED' } })
    // A refusal of the run core carries a code too.
    expect((await runner('POST', '/renew', runToken, { body: {} })).body.code).toBe('BAD_REQUEST')
    expect((await runner('POST', '/finish', runToken, { body: { generation: run.generation, outcome: 'failed', failure: { class: 'temporary', code: 'CLI_TIMEOUT' } } })).status).toBe(200)
    expect(deliveryOf(deliveryId)).toMatchObject({ state: 'ended', outcomeCode: 'FINISHED_FAILED' })
    expect(occState(occ)).toBe('running')
    vi.setSystemTime(Date.now() + 6 * MINUTE) // past the first retry's 5 minutes
    const starter = fakeCloudRunnerStarter()
    const dispatch = createCloudDispatch({
      companyData, deliveries, starter, transactions: sqliteTransactions(db), clock: { now: () => new Date().toISOString(), nowMs: () => Date.now() }, ids: randomIds,
      tokenDigest: sha256TokenDigest, timeZoneOf: () => 'Asia/Tokyo', memberOf: (co, user) => services.access.memberOf(co, user),
      aiStops: member => services.agentStops.policyFor(member), log: { info: () => {}, warn: () => {} },
    })
    expect(dispatch.scan(CO)).toBe(1)
    await dispatch.startReserved(CO)
    expect(deliveries.ofOccurrence(CO, occ).at(-1)?.attempt).toBe(2)
    const again = await runner('POST', '/claim', starter.asked[0].pass)
    expect(again.status, JSON.stringify(again.body)).toBe(200)
    expect(again.body.data.run).toMatchObject({ id: run.id, generation: run.generation + 1 })
  })

  it('終わりは受け付けたのに予約が閉じる前に止まっても、次の走査で予約は閉じ、配り直せる', async () => {
    const { pass, deliveryId } = await started()
    const { run } = (await runner('POST', '/claim', pass)).body.data
    // The run's finish taken (a temporary failure), the process stopped before the delivery was ended.
    expect(services.aiRuns.finish({ companyId: CO, userId: 'cr-alice', role: 'member' }, run.id, { generation: run.generation, outcome: 'failed', failure: { class: 'temporary' } }, 'cloud-runner').ok).toBe(true)
    expect(deliveryOf(deliveryId)?.state).toBe('claimed')
    const dispatch = createCloudDispatch({
      companyData, deliveries, starter: fakeCloudRunnerStarter(), transactions: sqliteTransactions(db), clock: { now: () => new Date().toISOString(), nowMs: () => Date.now() }, ids: randomIds,
      tokenDigest: sha256TokenDigest, timeZoneOf: () => 'Asia/Tokyo', memberOf: (co, user) => services.access.memberOf(co, user),
      aiStops: member => services.agentStops.policyFor(member), log: { info: () => {}, warn: () => {} },
    })
    dispatch.scan(CO)
    expect(deliveryOf(deliveryId)).toMatchObject({ state: 'ended', outcomeCode: 'RUN_ENDED' })
  })

  it('ログに合言葉・実行の合言葉・やることの文を出さない', async () => {
    const out = captureLogOutput()
    try {
      const { pass } = await started()
      const { run, runToken } = (await runner('POST', '/claim', pass)).body.data
      await runner('POST', '/finish', runToken, { body: { generation: run.generation, outcome: 'done', jobResult: { title: 'B社：見積もりの宛先を確かめる' } } })
      expect(out.text()).not.toContain(pass)
      expect(out.text()).not.toContain(runToken)
      expect(out.text()).not.toContain('見積もりの宛先')
    } finally {
      out.stop()
    }
  })
})

describe('使える量が尽きたら待つ（クラウド実行 Level 1 PR 4）', () => {
  const dispatchNow = () => createCloudDispatch({
    companyData, deliveries, starter: fakeCloudRunnerStarter(), transactions: sqliteTransactions(db), clock: { now: () => new Date().toISOString(), nowMs: () => Date.now() }, ids: randomIds,
    tokenDigest: sha256TokenDigest, timeZoneOf: () => 'Asia/Tokyo', memberOf: (co, user) => services.access.memberOf(co, user),
    aiStops: member => services.agentStops.policyFor(member), log: { info: () => {}, warn: () => {} },
  })

  it('失敗には数えず人にも回さない。実行は閉じ、回は次の夜まで待ち、その人にはそれまで配らない', async () => {
    const { occ, pass, deliveryId } = await started()
    const { run, runToken } = (await runner('POST', '/claim', pass)).body.data
    expect(await runner('POST', '/quota-wait', runToken, { body: { generation: run.generation + 1 } })).toMatchObject({ status: 409, body: { code: 'RUN_SUPERSEDED' } })
    const waited = await runner('POST', '/quota-wait', runToken, { body: { generation: run.generation } })
    expect(waited.status, JSON.stringify(waited.body)).toBe(200)
    // No time from the provider: the next night (22:00 on the 21st in Tokyo).
    expect(waited.body.data.until).toBe('2026-12-21T13:00:00.000Z')
    const row = db.prepare('SELECT state, failure_class, attempts FROM ai_runs WHERE company_id = ? AND id = ?').get(CO, run.id) as Json
    expect(row).toEqual({ state: 'done', failure_class: null, attempts: 0 })
    expect(db.prepare('SELECT code FROM ai_run_events WHERE company_id = ? AND run_id = ? ORDER BY seq DESC LIMIT 1').get(CO, run.id)).toEqual({ code: 'QUOTA_WAIT' })
    expect(occState(occ)).toBe('due')
    expect(deliveryOf(deliveryId)).toMatchObject({ state: 'quota_wait', quotaUntil: '2026-12-21T13:00:00.000Z' })
    expect(db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE company_id = ? AND kind = 'job_failed'").get(CO)).toEqual({ n: 0 })
    // The run's pass reaches nothing more.
    expect(await runner('POST', '/renew', runToken, { body: { generation: run.generation } })).toMatchObject({ status: 409, body: { code: 'DELIVERY_GONE' } })
    // Not handed out again this night.
    vi.setSystemTime(new Date('2026-12-20T16:00:00Z'))
    expect(dispatchNow().scan(CO)).toBe(0)
    // The next night: a new try (not counted as a failed one), and the claim makes a new run with its minutes anew.
    db.prepare("UPDATE ai_job_occurrences SET expires_at = '2026-12-23T00:00:00.000Z' WHERE company_id = ?").run(CO)
    vi.setSystemTime(new Date('2026-12-21T13:30:00Z'))
    const again = dispatchNow()
    for (let i = 0; i < 3; i++) {
      // Earlier quota waits of the same occurrence never use up its tries.
      deliveries.insert({ companyId: CO, id: `cdl.quota${i}`, occurrenceId: occ, attempt: 10 + i, userId: 'cr-alice', state: 'reserved', deadlineAt: new Date(Date.now() + MINUTE).toISOString(), night: '2026-12-19', minutes: 1, runnerId: null, externalStartId: null, passHash: null, runTokenHash: null, runId: null, outcomeCode: null, quotaUntil: null, reason: 'scheduled', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
      deliveries.move(CO, `cdl.quota${i}`, ['reserved'], { state: 'quota_wait', quotaUntil: '2026-12-21T00:00:00.000Z' }, new Date().toISOString())
    }
    expect(again.scan(CO)).toBe(1)
  })

  // The runner of #1339 says it as a finish (`failure.code: 'QUOTA_WAIT'`): the same wait, never a temporary failure.
  it('実行係が「枠切れ」を終わりの報告で言っても、同じ待ちになる（一時的な失敗に数えない）', async () => {
    const { occ, pass, deliveryId } = await started()
    const { run, runToken } = (await runner('POST', '/claim', pass)).body.data
    const done = await runner('POST', '/finish', runToken, { body: { generation: run.generation, outcome: 'failed', failure: { class: 'temporary', code: 'QUOTA_WAIT' } } })
    expect(done.status, JSON.stringify(done.body)).toBe(200)
    expect(db.prepare('SELECT state, failure_class, attempts FROM ai_runs WHERE company_id = ? AND id = ?').get(CO, run.id)).toEqual({ state: 'done', failure_class: null, attempts: 0 })
    expect(occState(occ)).toBe('due')
    expect(deliveryOf(deliveryId)).toMatchObject({ state: 'quota_wait' })
    expect(deliveries.quotaWaitUntil(CO, 'cr-alice')).toBe('2026-12-21T13:00:00.000Z')
  })

  it('提供元が言った時刻まで待つ（7日より先は7日まで）', async () => {
    const { pass } = await started()
    const { run, runToken } = (await runner('POST', '/claim', pass)).body.data
    const waited = await runner('POST', '/quota-wait', runToken, { body: { generation: run.generation, until: '2026-12-20T18:00:00Z' } })
    expect(waited.body.data.until).toBe('2026-12-20T18:00:00.000Z')
    expect(deliveries.quotaWaitUntil(CO, 'cr-alice')).toBe('2026-12-20T18:00:00.000Z')
    for (const t of ['ai_cloud_deliveries', 'ai_cloud_quota_waits', 'ai_job_occurrences']) db.prepare(`DELETE FROM ${t}`).run()
    const far = await started()
    const second = (await runner('POST', '/claim', far.pass)).body.data
    const capped = await runner('POST', '/quota-wait', second.runToken, { body: { generation: second.run.generation, until: '2027-06-01T00:00:00Z' } })
    expect(Date.parse(capped.body.data.until) - Date.now()).toBe(7 * 24 * 60 * MINUTE)
  })
})

describe('実行係の道は契約のとおり、ほかには無い', () => {
  const SRC = resolve(__dirname, '../../src')
  it('受け口の道は契約の一覧と同じ（足すなら契約に書く）', () => {
    const routes = cloudRunnerRoute.routes.map(r => `${r.method} ${r.path}`).filter((v, i, a) => a.indexOf(v) === i)
    expect(routes.sort()).toEqual([...CLOUD_RUNNER_ROUTES].sort())
  })
  it('受け口は人の「もう一度」・照合・記録のトークン・鍵の代理人に触れず、実行の芯は実行係の道として呼ぶ', () => {
    const route = readFileSync(resolve(SRC, 'routes/cloud-runner.ts'), 'utf8')
    const service = readFileSync(resolve(__dirname, '../../src/services/jobs/cloud-runs.ts'), 'utf8')
    for (const text of [route, service]) expect(text).not.toMatch(/\.retry\(|\.reconcile|reconcileFor|recordTokens|brokerTokens|companyMember/)
    expect(service.match(/deps\.runs\.(?:renew|finish|get)\([^)]*\)/g)?.every(call => call.includes("'cloud-runner'"))).toBe(true)
  })
  it('実行係の道を使うのは受け口のファイルだけ', () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(resolve(dir, e.name)) : e.name.endsWith('.ts') ? [resolve(dir, e.name)] : [])
    const users = files(resolve(SRC, 'routes')).filter(f => /cloudRuns\b/.test(readFileSync(f, 'utf8'))).map(f => f.slice(SRC.length + 1))
    expect(users).toEqual(['routes/cloud-runner.ts'])
  })
})
