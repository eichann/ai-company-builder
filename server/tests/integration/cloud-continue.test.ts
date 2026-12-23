/**
 * クラウド実行 Level 2 (「クラウドで続ける」, the design: ACB開発 inbox 12-20 「クラウド実行 Level2_3 設計」): an `auto` job's run
 * (schema 6, 「自動」) started by the member's PC confirms its steps on ACB, is handed over by the PC itself, and is continued
 * by the member's own cloud runner on **the same run** with its generation raised — never two writers, never a second
 * やること, never more approved minutes. Each test names the decision it guards; each guard was broken once and its test failed.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'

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
import { companyCloudLimits, createCloudHandover } from '../../src/services/jobs/cloud-handover'
import { CLOUD_RUNNER_BASE, CLOUD_RUNNER_HEADERS } from '../../../shared/types/cloud-runner'
import { occurrenceTaskId } from '../../../shared/core/jobs'
import { fakeCloudRunnerStarter } from '../helpers/fake-cloud-runner-starter'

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
const PC = 'pc-alice-0001'
let CO = ''
let SHELF = ''

async function as(user: string, method: string, path: string, body?: unknown) {
  currentUser.id = user
  const res = await app.request(`/api/companies/${CO}${path}`, { method, headers: { 'Content-Type': 'application/json', 'X-ACB-Job-Accept': 'separate', 'X-ACB-Job-Schemas': '1,2,3,4,5,6' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
async function runner(method: string, path: string, pass: string, body?: unknown) {
  currentUser.id = null
  const headers: Record<string, string> = { 'Content-Type': 'application/json', [CLOUD_RUNNER_HEADERS.authorization]: `Bearer ${pass}`, [CLOUD_RUNNER_HEADERS.runner]: 'runner-cc-alice', [CLOUD_RUNNER_HEADERS.key]: KEY }
  const res = await app.request(`${CLOUD_RUNNER_BASE}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const owner = () => ({ companyId: CO, userId: 'cc-owner', role: 'owner' as const })
const alice = () => ({ companyId: CO, userId: 'cc-alice', role: 'member' as const })
const companyData = sqliteCompanyData(db)
const deliveries = sqliteCloudDeliveries(db)
const clock = { now: () => new Date().toISOString(), nowMs: () => Date.now() }

const meetingWriter = createServiceRecordWriter({
  companyData, transactions: sqliteTransactions(db), clock, ids: randomIds,
  isMember: (co, user) => sqliteMembershipRepository(db).roleOf(co, user) !== null,
  roleOf: (co, user) => sqliteMembershipRepository(db).roleOf(co, user),
  notify: () => {}, recordChanged: () => {},
})
function meeting(title: string, at: number): string {
  const r = meetingWriter.create(CO, {
    type: 'meeting', title, members: ['cc-alice'], fields: { assignee: 'cc-alice', meeting_at: new Date(at).toISOString() },
    actor: { id: 'acb:minutes', kind: 'external', source: 'minutes' }, quiet: true,
  })
  if (!r.ok) throw new Error(r.reason)
  return r.record.id
}

/** The cloud as this test sets it up: a dispatch with a fake starter, and the hand-over over the real run core. */
function cloud(script?: Parameters<typeof fakeCloudRunnerStarter>[0], hasRunner?: () => boolean) {
  const starter = fakeCloudRunnerStarter(script ?? (r => ({ accepted: true, runnerId: 'runner-cc-alice', externalStartId: `start-${r.deliveryId}` })))
  const dispatch = createCloudDispatch({
    companyData, deliveries, starter, transactions: sqliteTransactions(db), clock, ids: randomIds,
    tokenDigest: sha256TokenDigest, timeZoneOf: () => 'Asia/Tokyo', memberOf: (co, user) => services.access.memberOf(co, user),
    ...(hasRunner ? { hasRunner } : {}),
    aiStops: member => services.agentStops.policyFor(member), limitsOf: co => companyCloudLimits(deliveries, co), log: { info: () => {}, warn: () => {} },
  })
  const handover = createCloudHandover({
    runs: services.aiRuns, dispatch, deliveries, jobRuns: services.jobRuns, clock,
    aiStops: member => services.agentStops.policyFor(member), log: { info: () => {}, warn: () => {} },
  })
  return { starter, dispatch, handover }
}

/**
 * An `auto` job of alice's (or another placement), two meetings of hers, its occurrence due at 09:00 JST on 12/20 and — at
 * 09:15, in the day — claimed by her PC.
 */
async function pcRunning(placement: 'auto' | 'a' = 'auto'): Promise<{ job: string; occ: string; meetings: string[]; run: Json }> {
  vi.setSystemTime(new Date('2026-12-19T12:00:00Z'))
  const schema6 = placement === 'auto'
  const made = await as('cc-owner', 'POST', '/jobs', {
    definition: {
      schema: schema6 ? 6 : 1, name: '商談の確認', actingUser: 'cc-alice', trigger: { every: 'day', at: '09:00', businessDaysOnly: false },
      check: { kind: 'new_meetings', titleWords: ['商談'] }, run: { kind: 'procedure', procedure: { source: 'shelf_skill', item: SHELF } },
      placement, ...(schema6 ? { subscription: 'member' } : {}), missed: { policy: 'latest_only', expiresAfterMinutes: 1440 },
      grant: { tools: ['records'], creates: ['task'], routes: ['GET /minutes/:recordId/text'], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 30, runsPerDay: 1 } },
    },
  })
  expect(made.status, JSON.stringify(made.body)).toBe(201)
  const job = made.body.data.id
  expect((await as('cc-owner', 'POST', `/jobs/${job}/approve`, { version: 1 })).status).toBe(200)
  expect((await as('cc-alice', 'POST', `/me/jobs/${job}/accept`, { version: 1 })).status).toBe(200)
  vi.setSystemTime(new Date('2026-12-19T23:00:00Z'))
  const meetings = [meeting('商談：A社', Date.now() - 10 * MINUTE), meeting('商談：B社', Date.now() - 5 * MINUTE)]
  vi.setSystemTime(new Date('2026-12-20T00:10:00Z'))
  services.jobOccurrences.makeOccurrences(CO)
  const occ = (db.prepare('SELECT id FROM ai_job_occurrences WHERE company_id = ? AND job_id = ?').get(CO, job) as Json).id
  vi.setSystemTime(new Date('2026-12-20T00:15:00Z'))
  const claim = await as('cc-alice', 'POST', '/job-run-claims', { occurrenceId: occ, deviceId: PC, conversationId: 'conv-cc-1', checks: ['new_meetings'] })
  expect(claim.status, JSON.stringify(claim.body)).toBe(201)
  return { job, occ, meetings, run: claim.body.data.run }
}
const occState = (id: string) => (db.prepare('SELECT state FROM ai_job_occurrences WHERE company_id = ? AND id = ?').get(CO, id) as Json).state
const openDeliveries = () => deliveries.open(CO)

beforeAll(async () => {
  initDatabase()
  process.env.OPERATOR_USER_IDS = 'cc-owner'
  currentUser.id = 'cc-owner'
  const res = await app.request('/api/companies', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Cloud Continue Co', folderKind: 'none' }) })
  CO = ((await res.json()) as Json).data.id
  const at = new Date().toISOString()
  db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${CO}-cc-alice`, 'cc-alice', CO, 'member', at, at)
  db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${CO}-cc-bob`, 'cc-bob', CO, 'member', at, at)
  const shelf = services.skillShelf.publish(owner(), {
    kind: 'skill', departmentId: null, name: 'meeting-points', files: [{ path: 'SKILL.md', base64: Buffer.from('# 会議の確認\n確認事項を出す。').toString('base64') }], expectedVersion: null,
  })
  if (!shelf.ok) throw new Error(JSON.stringify(shelf.body))
  SHELF = shelf.value.item.id
  vi.useFakeTimers({ toFake: ['Date'] })
})

beforeEach(() => {
  process.env.CLOUD_RUNNER_KEY = KEY
  for (const t of ['ai_cloud_deliveries', 'ai_cloud_quota_waits', 'ai_cloud_limits', 'ai_job_run_steps', 'ai_job_occurrences', 'ai_job_versions', 'ai_jobs', 'notifications', 'agent_stops']) db.prepare(`DELETE FROM ${t}`).run()
  db.prepare("DELETE FROM ai_runs WHERE subject_kind = 'occurrence'").run()
  db.prepare("DELETE FROM record_state WHERE record_id IN (SELECT id FROM records WHERE type IN ('task', 'meeting'))").run()
  db.prepare("DELETE FROM records WHERE type IN ('task', 'meeting')").run()
})
afterAll(() => { delete process.env.CLOUD_RUNNER_KEY })

describe('確定した段：ACB に書けて、読み直せる1件分', () => {
  it('確定した段は、今の世代で実行権を持つ間しか書けない', async () => {
    const { run, meetings } = await pcRunning()
    const step = (generation: number) => as('cc-alice', 'POST', `/job-runs/${run.id}/steps`, { generation, key: meetings[0], note: 'A社：予算の上限が未定。' })
    expect(await step(run.generation + 1)).toMatchObject({ status: 409, body: { code: 'RUN_SUPERSEDED' } })
    vi.setSystemTime(Date.now() + 6 * MINUTE) // the lease (5 minutes) ran out
    expect(await step(run.generation)).toMatchObject({ status: 409, body: { code: 'RUN_SUPERSEDED' } })
    expect(services.jobRuns.progress(alice() as Json, run.subject.id)).toMatchObject({ confirmed: 0 })
  })

  it('同じ段を2回書いても1件のまま。違うまとめで上書きはできない', async () => {
    const { run, meetings, occ } = await pcRunning()
    const body = { generation: run.generation, key: meetings[0], note: 'A社：予算の上限が未定。' }
    expect((await as('cc-alice', 'POST', `/job-runs/${run.id}/steps`, body)).status).toBe(201)
    expect((await as('cc-alice', 'POST', `/job-runs/${run.id}/steps`, body)).status).toBe(200)
    expect(await as('cc-alice', 'POST', `/job-runs/${run.id}/steps`, { ...body, note: '別のまとめ' })).toMatchObject({ status: 409, body: { code: 'STEP_ALREADY_CONFIRMED' } })
    expect(db.prepare('SELECT COUNT(*) AS n FROM ai_job_run_steps WHERE company_id = ? AND occurrence_id = ?').get(CO, occ)).toEqual({ n: 1 })
  })

  it('その回の会議でないものは段にできない。ほかの人は書けない', async () => {
    const { run } = await pcRunning()
    const other = meeting('商談：C社（別の人）', Date.now())
    expect(await as('cc-alice', 'POST', `/job-runs/${run.id}/steps`, { generation: run.generation, key: other, note: 'x' })).toMatchObject({ status: 403 })
    expect(await as('cc-bob', 'POST', `/job-runs/${run.id}/steps`, { generation: run.generation, key: other, note: 'x' })).toMatchObject({ status: 404 })
  })

  it('「このPCのみ」の仕事は段を残さない（クラウドに渡らない仕事）', async () => {
    const { run, meetings } = await pcRunning('a')
    expect(await as('cc-alice', 'POST', `/job-runs/${run.id}/steps`, { generation: run.generation, key: meetings[0], note: 'x' })).toMatchObject({ status: 403 })
  })
})

describe('手渡し：PC が自分で実行権を返し、クラウドが同じ実行を世代を上げて引き受ける', () => {
  it('手渡しは、持っている本人の今の世代でだけ通る', async () => {
    const { run } = await pcRunning()
    const { handover } = cloud()
    expect(handover.handOver(alice() as Json, run.id, { generation: run.generation + 1 })).toMatchObject({ ok: false, body: { code: 'RUN_SUPERSEDED' } })
    expect(handover.handOver({ ...alice(), userId: 'cc-bob' } as Json, run.id, { generation: run.generation })).toMatchObject({ ok: false, body: { code: 'RUN_NOT_FOUND' } })
    expect(openDeliveries()).toHaveLength(0)
  })

  it('引き継いだクラウドは同じ実行を世代を上げて引き受け、確定した会議を受け取る。やることは1つ', async () => {
    const { run, meetings, occ } = await pcRunning()
    expect((await as('cc-alice', 'POST', `/job-runs/${run.id}/steps`, { generation: run.generation, key: meetings[0], note: 'A社：予算の上限が未定。' })).status).toBe(201)
    const { handover, starter } = cloud()
    const handed = handover.handOver(alice() as Json, run.id, { generation: run.generation })
    expect(handed.ok, JSON.stringify(handed)).toBe(true)
    await vi.waitFor(() => expect(starter.asked).toHaveLength(1))
    expect(openDeliveries()[0]).toMatchObject({ reason: 'handover', occurrenceId: occ })
    const claim = await runner('POST', '/claim', starter.asked[0].pass)
    expect(claim.status, JSON.stringify(claim.body)).toBe(200)
    const { run: cloudRun, runToken, turn } = claim.body.data
    expect(cloudRun).toMatchObject({ id: run.id, generation: run.generation + 1 })
    expect(turn.confirmed).toEqual([{ key: meetings[0], note: 'A社：予算の上限が未定。' }])
    // The cloud confirms the second meeting and finishes: one やること, the occurrence done.
    expect((await runner('POST', '/steps', runToken, { generation: cloudRun.generation, key: meetings[1], note: 'B社：日程は来週。' })).body.data).toMatchObject({ created: true })
    const done = await runner('POST', '/finish', runToken, { generation: cloudRun.generation, outcome: 'done', jobResult: { title: 'A社・B社の確認', summary: '予算と日程' } })
    expect(done.status, JSON.stringify(done.body)).toBe(200)
    expect(occState(occ)).toBe('done')
    expect(db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'task'").get(CO)).toEqual({ n: 1 })
    expect(db.prepare('SELECT id FROM records WHERE company_id = ? AND id = ?').get(CO, occurrenceTaskId(occ))).toBeTruthy()
  })

  it('手渡しの後、PC の古い世代の延長・段・終わりは断られ、PC はこの回を引き受け直せない', async () => {
    const { run, meetings, occ } = await pcRunning()
    const { handover, starter } = cloud()
    expect(handover.handOver(alice() as Json, run.id, { generation: run.generation }).ok).toBe(true)
    await vi.waitFor(() => expect(starter.asked).toHaveLength(1))
    // Before the cloud claims: nobody holds it, and the PC may not take it back.
    expect(await as('cc-alice', 'POST', `/ai-runs/${run.id}/renew`, { generation: run.generation })).toMatchObject({ status: 409, body: { code: 'RUN_SUPERSEDED' } })
    expect(await as('cc-alice', 'POST', '/job-run-claims', { occurrenceId: occ, deviceId: PC, conversationId: 'conv-cc-1', checks: ['new_meetings'] })).toMatchObject({ status: 409, body: { code: 'JOB_CONTINUING_IN_CLOUD' } })
    expect((await as('cc-alice', 'GET', '/me/job-turns')).body.data.turns).toEqual([])
    const { run: cloudRun } = (await runner('POST', '/claim', starter.asked[0].pass)).body.data
    // After: the member's session does not reach the cloud's claim, even with its generation.
    for (const [method, path, body] of [['POST', `/ai-runs/${run.id}/renew`, { generation: cloudRun.generation }],
      ['POST', `/ai-runs/${run.id}/finish`, { generation: cloudRun.generation, outcome: 'done', jobResult: { title: 'x' } }], ['GET', `/ai-runs/${run.id}`, undefined]] as const) {
      expect(await as('cc-alice', method, path, body), path).toMatchObject({ status: 404 })
    }
    expect(await as('cc-alice', 'POST', `/job-runs/${run.id}/steps`, { generation: cloudRun.generation, key: meetings[0], note: 'x' })).toMatchObject({ status: 409, body: { code: 'RUN_SUPERSEDED' } })
    expect(occState(occ)).toBe('running')
    // The PC reads where it stands instead.
    expect(await as('cc-alice', 'GET', `/me/job-occurrences/${occ}/progress`)).toMatchObject({ status: 200, body: { data: { where: 'cloud', total: 2, line: 'クラウドで続けています（0件まで終わっています）。' } } })
  })

  it('引き継いでも承認された時間は延びない（最初に始めた時から数える）', async () => {
    const { run } = await pcRunning()
    for (let i = 0; i < 3; i++) {
      vi.setSystemTime(Date.now() + 4 * MINUTE)
      expect((await as('cc-alice', 'POST', `/ai-runs/${run.id}/renew`, { generation: run.generation })).status).toBe(200)
    }
    const { handover, starter } = cloud()
    expect(handover.handOver(alice() as Json, run.id, { generation: run.generation }).ok).toBe(true)
    await vi.waitFor(() => expect(starter.asked).toHaveLength(1))
    const { turn } = (await runner('POST', '/claim', starter.asked[0].pass)).body.data
    expect(Date.parse(turn.deadlineAt)).toBe(Date.parse(run.createdAt) + 30 * MINUTE)
  })

  it('承認された時間が残り少なければ渡さない（PC のまま）', async () => {
    const { run } = await pcRunning()
    for (let i = 0; i < 7; i++) {
      vi.setSystemTime(Date.now() + 4 * MINUTE)
      expect((await as('cc-alice', 'POST', `/ai-runs/${run.id}/renew`, { generation: run.generation })).status).toBe(200)
    }
    const { handover } = cloud()
    expect(handover.handOver(alice() as Json, run.id, { generation: run.generation })).toMatchObject({ ok: false, body: { code: 'HANDOVER_REFUSED', reason: 'TOO_LATE' } })
    // Nothing was handed: the PC still holds it.
    expect((await as('cc-alice', 'POST', `/ai-runs/${run.id}/renew`, { generation: run.generation })).status).toBe(200)
  })

  it('外の操作が途中なら手渡しにせず、人が確かめるまで待つ', async () => {
    const { run, occ } = await pcRunning()
    const at = new Date().toISOString()
    companyData.forCompany(CO).aiRuns.insertOperation({ runId: run.id, key: 'op-1', fingerprint: 'f', kind: 'record-create', state: 'in_progress', generation: run.generation, refKind: null, refId: null, status: null, reconciledBy: null, createdAt: at, updatedAt: at })
    const { handover } = cloud()
    expect(handover.handOver(alice() as Json, run.id, { generation: run.generation })).toMatchObject({ ok: false, body: { code: 'RUN_NEEDS_RECONCILE' } })
    expect(openDeliveries()).toHaveLength(0)
    expect(services.jobRuns.progress(alice() as Json, occ)).toMatchObject({ where: 'person' })
  })

  it('「このPCのみ」の仕事は渡せない', async () => {
    const { run } = await pcRunning('a')
    const { handover } = cloud()
    expect(handover.handOver(alice() as Json, run.id, { generation: run.generation })).toMatchObject({ ok: false, body: { code: 'HANDOVER_REFUSED', reason: 'NOT_CLOUD' } })
    expect((await as('cc-alice', 'POST', `/ai-runs/${run.id}/renew`, { generation: run.generation })).status).toBe(200)
  })

  it('止める指示が出ていれば渡さず、段も書けない', async () => {
    const { run, meetings } = await pcRunning()
    expect(services.agentStops.stop(owner(), { userId: 'cc-alice', tool: 'write' }).ok).toBe(true)
    const { handover } = cloud()
    expect(handover.handOver(alice() as Json, run.id, { generation: run.generation })).toMatchObject({ ok: false, body: { code: 'AI_STOPPED' } })
    expect(handover.writeStep(alice() as Json, run.id, { generation: run.generation, key: meetings[0], note: 'x' })).toMatchObject({ ok: false, body: { code: 'AI_STOPPED' } })
    expect(openDeliveries()).toHaveLength(0)
  })

  it('クラウドのつながりを切った人の実行は渡さない（PC のまま進む）', async () => {
    const { run } = await pcRunning()
    const { handover } = cloud(undefined, () => false)
    expect(handover.handOver(alice() as Json, run.id, { generation: run.generation })).toMatchObject({ ok: false, body: { code: 'HANDOVER_REFUSED', reason: 'NOT_CONNECTED' } })
    expect(openDeliveries()).toEqual([])
    expect((await as('cc-alice', 'POST', `/ai-runs/${run.id}/renew`, { generation: run.generation })).status).toBe(200)
  })

  it('クラウドが使えない設定・1日の上限なら渡さない（PC のまま）', async () => {
    const { run } = await pcRunning()
    const noCloud = createCloudHandover({
      runs: services.aiRuns, dispatch: { ...services.cloudHandover, enabled: () => false, reserveContinuation: () => null, startReserved: async () => 0 }, deliveries, jobRuns: services.jobRuns, clock,
      aiStops: member => services.agentStops.policyFor(member), log: { info: () => {}, warn: () => {} },
    })
    expect(noCloud.handOver(alice() as Json, run.id, { generation: run.generation })).toMatchObject({ ok: false, body: { code: 'HANDOVER_REFUSED', reason: 'CLOUD_NOT_SET_UP' } })
    const { handover } = cloud()
    expect(handover.setLimits(owner() as Json, { minutesPerDayPerMember: 20 }).ok).toBe(true)
    expect(handover.handOver(alice() as Json, run.id, { generation: run.generation })).toMatchObject({ ok: false, body: { code: 'HANDOVER_REFUSED', reason: 'NIGHT_LIMIT' } })
    expect((await as('cc-alice', 'POST', `/ai-runs/${run.id}/renew`, { generation: run.generation })).status).toBe(200)
  })

  it('PC の引き受けは、クラウドの実行係の機器名を名乗れない', async () => {
    const { occ } = await pcRunning()
    expect(await as('cc-alice', 'POST', '/job-run-claims', { occurrenceId: occ, deviceId: 'cloud-runner-cc-alice', conversationId: 'c', checks: ['new_meetings'] })).toMatchObject({ status: 400 })
  })
})

describe('クラウドの上限は会社の設定（今の値が既定）', () => {
  it('既定は今の値。管理者だけが変えられ、範囲の外は断る。null で既定に戻る', async () => {
    const { handover } = cloud()
    expect(handover.viewLimits(owner() as Json)).toMatchObject({ ok: true, value: { limits: { scheduledNightOnly: true, night: { from: '22:00', until: '07:00' }, runsAtOncePerMember: 1, runsAtOncePerCompany: 3, runsPerDayPerMember: 10, minutesPerDayPerMember: 120 } } })
    expect(handover.setLimits(alice() as Json, { runsPerDayPerMember: 20 })).toMatchObject({ ok: false, body: { code: 'FORBIDDEN' } })
    expect(handover.setLimits(owner() as Json, { runsPerDayPerMember: 100000 })).toMatchObject({ ok: false, body: { code: 'BAD_REQUEST' } })
    expect(handover.setLimits(owner() as Json, { scheduledNightOnly: false, runsPerDayPerMember: 20 })).toMatchObject({ ok: true, value: { limits: { scheduledNightOnly: false, runsPerDayPerMember: 20 } } })
    expect(companyCloudLimits(deliveries, CO)).toMatchObject({ scheduledNightOnly: false, runsPerDayPerMember: 20, minutesPerDayPerMember: 120 })
    expect(handover.setLimits(owner() as Json, { runsPerDayPerMember: null }).ok).toBe(true)
    expect(companyCloudLimits(deliveries, CO).runsPerDayPerMember).toBe(10)
  })
})

describe('PC が急に消えた（Level 3）：実行権が切れたら、見回りがクラウドで続ける', () => {
  /** The clock's pass as the server runs it: settle and reserve, then the starts (not awaited by the clock; awaited here). */
  async function clockPass(c: ReturnType<typeof cloud>) {
    const made = c.dispatch.scan(CO)
    await c.dispatch.startReserved(CO)
    return made
  }

  it('実行権が切れる前は自動で続けない（短い圏外では何も起きない）', async () => {
    const { run } = await pcRunning()
    const c = cloud()
    vi.setSystemTime(Date.now() + 4 * MINUTE)
    expect(await clockPass(c)).toBe(0)
    // The PC comes back within its lease and goes on as if nothing happened.
    expect((await as('cc-alice', 'POST', `/ai-runs/${run.id}/renew`, { generation: run.generation })).status).toBe(200)
    expect(openDeliveries()).toHaveLength(0)
  })

  it('急に閉じたら、昼でも、確定した段の次からクラウドが同じ実行を引き受ける。やることは1つ', async () => {
    const { run, meetings, occ } = await pcRunning()
    expect((await as('cc-alice', 'POST', `/job-runs/${run.id}/steps`, { generation: run.generation, key: meetings[0], note: 'A社：予算の上限が未定。' })).status).toBe(201)
    const c = cloud()
    vi.setSystemTime(Date.now() + 6 * MINUTE) // the lid closed right after; its lease ran out (09:21 in Tokyo, daytime)
    expect(await clockPass(c)).toBe(1)
    expect(openDeliveries()[0]).toMatchObject({ reason: 'lease_lost', state: 'started' })
    const claim = await runner('POST', '/claim', c.starter.asked[0].pass)
    expect(claim.status, JSON.stringify(claim.body)).toBe(200)
    const { run: cloudRun, runToken, turn } = claim.body.data
    expect(cloudRun).toMatchObject({ id: run.id, generation: run.generation + 1 })
    expect(turn.confirmed.map((s: Json) => s.key)).toEqual([meetings[0]])
    expect((await runner('POST', '/finish', runToken, { generation: cloudRun.generation, outcome: 'done', jobResult: { title: 'A社・B社の確認' } })).status).toBe(200)
    expect(occState(occ)).toBe('done')
    expect(db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'task'").get(CO)).toEqual({ n: 1 })
  })

  it('PC が戻ったら古い世代として断られ、引き受け直せず、最新の進み具合を読む', async () => {
    const { run, occ } = await pcRunning()
    const c = cloud()
    vi.setSystemTime(Date.now() + 6 * MINUTE)
    expect(await clockPass(c)).toBe(1)
    // Before the cloud claims and after: the PC's old generation writes nothing, and it does not take the run back.
    expect(await as('cc-alice', 'POST', `/ai-runs/${run.id}/renew`, { generation: run.generation })).toMatchObject({ status: 409, body: { code: 'RUN_SUPERSEDED' } })
    expect(await as('cc-alice', 'POST', '/job-run-claims', { occurrenceId: occ, deviceId: PC, conversationId: 'conv-cc-2', checks: ['new_meetings'] })).toMatchObject({ status: 409, body: { code: 'JOB_CONTINUING_IN_CLOUD' } })
    expect((await as('cc-alice', 'GET', `/me/job-occurrences/${occ}/progress`)).body.data).toMatchObject({ where: 'handing' })
    expect((await runner('POST', '/claim', c.starter.asked[0].pass)).status).toBe(200)
    expect(await as('cc-alice', 'POST', `/ai-runs/${run.id}/finish`, { generation: run.generation, outcome: 'done', jobResult: { title: 'x' } })).toMatchObject({ status: 404 })
    expect((await as('cc-alice', 'GET', `/me/job-occurrences/${occ}/progress`)).body.data).toMatchObject({ where: 'cloud' })
  })

  it('実行権の取り合い：切れた直後に PC が先に引き受け直したら、クラウドは始めない', async () => {
    const { occ } = await pcRunning()
    const c = cloud()
    vi.setSystemTime(Date.now() + 6 * MINUTE)
    const again = await as('cc-alice', 'POST', '/job-run-claims', { occurrenceId: occ, deviceId: PC, conversationId: 'conv-cc-2', checks: ['new_meetings'] })
    expect(again.status, JSON.stringify(again.body)).toBe(200)
    expect(await clockPass(c)).toBe(0)
    expect(openDeliveries()).toHaveLength(0)
  })

  it('実行権の取り合い：予約の後、クラウドが引き受ける前に PC が戻っても、勝つのはクラウドだけ', async () => {
    const { occ, run } = await pcRunning()
    const c = cloud()
    vi.setSystemTime(Date.now() + 6 * MINUTE)
    expect(await clockPass(c)).toBe(1)
    // (One request at a time: the claim's check and write are one transaction on the server's one connection.)
    const pc = await as('cc-alice', 'POST', '/job-run-claims', { occurrenceId: occ, deviceId: PC, conversationId: 'conv-cc-2', checks: ['new_meetings'] })
    const cl = await runner('POST', '/claim', c.starter.asked[0].pass)
    expect(pc).toMatchObject({ status: 409, body: { code: 'JOB_CONTINUING_IN_CLOUD' } })
    expect(cl.body.data.run).toMatchObject({ id: run.id, generation: run.generation + 1 })
  })

  it('本人が止めた（失敗で待つ）実行は、切断扱いで再開しない', async () => {
    const { run } = await pcRunning()
    expect((await as('cc-alice', 'POST', `/ai-runs/${run.id}/finish`, { generation: run.generation, outcome: 'failed', failure: { class: 'temporary', code: 'UNFINISHED' } })).status).toBe(200)
    const c = cloud()
    vi.setSystemTime(Date.now() + 6 * MINUTE)
    expect(await clockPass(c)).toBe(0)
  })

  it('「このPCのみ」の仕事は、切れてもクラウドに移さない', async () => {
    await pcRunning('a')
    const c = cloud()
    vi.setSystemTime(Date.now() + 6 * MINUTE)
    expect(await clockPass(c)).toBe(0)
  })

  it('止める指示・使える量の待ち・結果不明の外の操作があれば、自動では続けない', async () => {
    const { run } = await pcRunning()
    const c = cloud()
    vi.setSystemTime(Date.now() + 6 * MINUTE)
    expect(services.agentStops.stop(owner(), { userId: 'cc-alice', tool: 'write' }).ok).toBe(true)
    expect(await clockPass(c)).toBe(0)
    db.prepare('DELETE FROM agent_stops').run()
    deliveries.waitForQuota(CO, 'cc-alice', new Date(Date.now() + 60 * MINUTE).toISOString(), new Date().toISOString())
    expect(await clockPass(c)).toBe(0)
    db.prepare('DELETE FROM ai_cloud_quota_waits').run()
    const at = new Date().toISOString()
    companyData.forCompany(CO).aiRuns.insertOperation({ runId: run.id, key: 'op-1', fingerprint: 'f', kind: 'record-create', state: 'unknown', generation: run.generation, refKind: null, refId: null, status: null, reconciledBy: null, createdAt: at, updatedAt: at })
    expect(await clockPass(c)).toBe(0)
    expect(openDeliveries()).toHaveLength(0)
  })

  it('権限が消えたら（会社を離れた）続けない', async () => {
    await pcRunning()
    const c = cloud()
    vi.setSystemTime(Date.now() + 6 * MINUTE)
    db.prepare('DELETE FROM memberships WHERE company_id = ? AND user_id = ?').run(CO, 'cc-alice')
    try {
      expect(await clockPass(c)).toBe(0)
    } finally {
      const now = new Date().toISOString()
      db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${CO}-cc-alice`, 'cc-alice', CO, 'member', now, now)
    }
  })

  it('クラウドが寝たら、その予約を閉じ（古い通行証は使えない）、次の見回りで続きを作る。同じ回は3回まで', async () => {
    const { run } = await pcRunning()
    const c = cloud()
    vi.setSystemTime(Date.now() + 6 * MINUTE)
    expect(await clockPass(c)).toBe(1)
    const { runToken, run: first } = (await runner('POST', '/claim', c.starter.asked[0].pass)).body.data
    vi.setSystemTime(Date.now() + 6 * MINUTE) // the cloud runner slept: its lease ran out
    expect(await clockPass(c)).toBe(1)
    expect(await runner('POST', '/renew', runToken, { generation: first.generation })).toMatchObject({ status: 409, body: { code: 'DELIVERY_GONE' } })
    const second = (await runner('POST', '/claim', c.starter.asked[1].pass)).body.data
    expect(second.run).toMatchObject({ id: run.id, generation: first.generation + 1 })
    vi.setSystemTime(Date.now() + 6 * MINUTE)
    expect(await clockPass(c)).toBe(1)
    expect((await runner('POST', '/claim', c.starter.asked[2].pass)).status).toBe(200)
    vi.setSystemTime(Date.now() + 6 * MINUTE)
    // Three tries: the run now waits for the PC (its next claim takes it back).
    expect(await clockPass(c)).toBe(0)
  })
})

describe('引き継いだ後の境目（Codex の点検 #1349）', () => {
  async function handedAndClaimed() {
    const p = await pcRunning()
    const c = cloud()
    expect(c.handover.handOver(alice() as Json, p.run.id, { generation: p.run.generation }).ok).toBe(true)
    await vi.waitFor(() => expect(c.starter.asked).toHaveLength(1))
    const claim = (await runner('POST', '/claim', c.starter.asked[0].pass)).body.data
    return { ...p, ...claim, c }
  }

  it('続きの途中で使える量が尽きても、実行は残り（承認された時間はそのまま）、PC が同じ実行を引き受け直せる', async () => {
    const { run, occ, runToken, run: _x } = await handedAndClaimed()
    const cloudRun = (await runner('GET', '/run', runToken)).body.data.run
    expect((await runner('POST', '/quota-wait', runToken, { generation: cloudRun.generation })).status).toBe(200)
    expect(occState(occ)).toBe('running')
    const again = await as('cc-alice', 'POST', '/job-run-claims', { occurrenceId: occ, deviceId: PC, conversationId: 'conv-cc-3', checks: ['new_meetings'] })
    expect(again.status, JSON.stringify(again.body)).toBe(200)
    expect(again.body.data.run).toMatchObject({ id: run.id, createdAt: run.createdAt })
    void _x
  })

  it('クラウドが終えた後に答えが失われても、実行係は自分の実行を調べられる（二度は送らない）', async () => {
    const { runToken, run: cloudRun } = await handedAndClaimed()
    expect((await runner('POST', '/finish', runToken, { generation: cloudRun.generation, outcome: 'done', jobResult: { title: 'A社・B社の確認' } })).status).toBe(200)
    expect(await runner('GET', '/run', runToken)).toMatchObject({ status: 200, body: { data: { run: { id: cloudRun.id, state: 'done', generation: cloudRun.generation } } } })
  })

  it('実行係の引き受けが遅れて時間が残り少なくなっていたら、引き受けない', async () => {
    const { run } = await pcRunning()
    for (let i = 0; i < 6; i++) {
      vi.setSystemTime(Date.now() + 4 * MINUTE)
      expect((await as('cc-alice', 'POST', `/ai-runs/${run.id}/renew`, { generation: run.generation })).status).toBe(200)
    }
    // 24 minutes of 30 used: handed over with 6 left; the runner claims 4 minutes later (2 left).
    const c = cloud()
    expect(c.handover.handOver(alice() as Json, run.id, { generation: run.generation }).ok).toBe(true)
    await vi.waitFor(() => expect(c.starter.asked).toHaveLength(1))
    vi.setSystemTime(Date.now() + 4 * MINUTE)
    expect((await runner('POST', '/claim', c.starter.asked[0].pass)).status).toBe(409)
  })
})

describe('渡したのにクラウドが始まらなかったとき・試みの上限（Codex の点検 #1349）', () => {
  it('渡した後にクラウドの起動が断られても、見回りがもう一度続けようとする（PC は閉じてよいと言われている）', async () => {
    const { run } = await pcRunning()
    const c = cloud(() => ({ accepted: false, code: 'NOT_CONNECTED' }))
    expect(c.handover.handOver(alice() as Json, run.id, { generation: run.generation }).ok).toBe(true)
    await vi.waitFor(() => expect(c.starter.asked).toHaveLength(1))
    await vi.waitFor(() => expect(openDeliveries()).toHaveLength(0))
    c.starter.script = r => ({ accepted: true, runnerId: 'runner-cc-alice', externalStartId: `start-${r.deliveryId}` })
    vi.setSystemTime(Date.now() + 5 * MINUTE)
    expect(c.dispatch.scan(CO)).toBe(1)
    await c.dispatch.startReserved(CO)
    expect((await runner('POST', '/claim', c.starter.asked[1].pass)).body.data.run).toMatchObject({ id: run.id, generation: run.generation + 1 })
  })

  it('同じ回のクラウドの続きは、手渡しを押し直しても3回まで', async () => {
    const { run, occ } = await pcRunning()
    const c = cloud(() => ({ accepted: false, code: 'NOT_CONNECTED' }))
    let generation = run.generation
    for (let i = 0; i < 3; i++) {
      expect(c.handover.handOver(alice() as Json, run.id, { generation }).ok, `try ${i + 1}`).toBe(true)
      await vi.waitFor(() => expect(c.starter.asked).toHaveLength(i + 1))
      await vi.waitFor(() => expect(openDeliveries()).toHaveLength(0))
      const again = await as('cc-alice', 'POST', '/job-run-claims', { occurrenceId: occ, deviceId: PC, conversationId: 'conv-cc-1', checks: ['new_meetings'] })
      expect(again.status, JSON.stringify(again.body)).toBe(200)
      generation = again.body.data.run.generation
    }
    expect(c.handover.handOver(alice() as Json, run.id, { generation })).toMatchObject({ ok: false, body: { code: 'HANDOVER_REFUSED', reason: 'TRIES_USED' } })
    expect((await as('cc-alice', 'POST', `/ai-runs/${run.id}/renew`, { generation })).status).toBe(200)
  })
})
