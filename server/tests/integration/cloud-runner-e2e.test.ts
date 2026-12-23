/**
 * クラウド実行, end to end through the real code on both sides: ACB's dispatch reserves and starts the member's runner (the
 * start's one-time pass captured where the Cloudflare Worker would receive it), the runner's core (runner/src/run-machine.ts)
 * with its real HTTP adapter (runner/src/acb-http.ts) speaks to ACB's runner route (services/jobs/cloud-runs.ts) — claim with
 * the pass, the run's own pass after it, the pinned Skill, the meeting's minutes, renew, stop, finish — and the result comes
 * back as the one やること only its member sees. Only Google (the minutes' text) and the sandbox are fakes.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest'

const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

import { Hono, type Context } from 'hono'
import { db, initDatabase } from '../../src/db'
import { companiesRoute } from '../../src/routes/companies'
import { jobsRoute } from '../../src/routes/jobs'
import { services } from '../../src/composition'
import { sqliteCloudDeliveries } from '../../src/adapters/sqlite/cloud-deliveries'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { randomIds, sha256TokenDigest } from '../../src/adapters/system'
import { createServiceRecordWriter } from '../../src/services/record-engine/service-writer'
import { createCloudDispatch } from '../../src/services/jobs/cloud-dispatch'
import { createCloudRuns } from '../../src/services/jobs/cloud-runs'
import { companyCloudLimits } from '../../src/services/jobs/cloud-handover'
import { ok as outcomeOk } from '../../src/services/outcome'
import { createAcbHttp } from '../../../runner/src/acb-http'
import { claudeProvider } from '../../../runner/src/cli'
import { createRunnerLog } from '../../../runner/src/log'
import { createRunMachine, type Step } from '../../../runner/src/run-machine'
import type { Workspace } from '../../../runner/src/ports'
import { CLOUD_RUNNER_HEADERS } from '../../../shared/types/cloud-runner'
import { occurrenceTaskId } from '../../../shared/core/jobs'
import { fakeCloudRunnerStarter } from '../helpers/fake-cloud-runner-starter'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const MINUTE = 60_000
const KEY = 'k'.repeat(40)
const RUNNER = 'runner-e2e-alice'
let CO = ''
const TS = '2026-12-19T00:00:00.000Z'
const owner = () => ({ companyId: CO, userId: 'u-e2e-owner', role: 'owner' as const })
const site = new Hono()
site.route('/api/companies', companiesRoute)
site.route('/api/companies/:companyId', jobsRoute)
async function as(user: string, method: string, path: string, body?: unknown) {
  currentUser.id = user
  const res = await site.request(`/api/companies/${CO}${path}`, { method, headers: { 'Content-Type': 'application/json', 'X-ACB-Job-Accept': 'separate', 'X-ACB-Job-Schemas': '1,2,3,4,5,6' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const MINUTES_TEXT = '架空商事との定例。予算の上限は来月に決める。'
const clock = { now: () => new Date().toISOString(), nowMs: () => Date.now() }
const deliveries = sqliteCloudDeliveries(db)
const minutesAsked: string[] = []

const runs = createCloudRuns({
  deliveries, runs: services.aiRuns as never, jobRuns: services.jobRuns, clock, ids: randomIds, tokenDigest: sha256TokenDigest, runnerKey: () => KEY,
  memberOf: (co, user) => services.access.memberOf(co, user), aiStops: m => services.agentStops.policyFor(m as never), runnerRemoved: () => false,
  // Google is the only fake: the minutes' text as the member's own permission would read it.
  minutesText: async (_m, meetingId) => { minutesAsked.push(meetingId); return outcomeOk({ header: '（外から来た文）', text: MINUTES_TEXT, footer: '（ここまで）', truncated: false }) as never },
  shelfContent: (m, item, version) => services.skillShelf.content(m as never, item, version),
  nextNightAfterQuota: () => new Date(Date.now() + 10 * 60 * MINUTE).toISOString(), log: { info: () => {}, warn: () => {} },
})
/** The runner's route as routes/cloud-runner.ts mounts it, over this test's service. */
const app = new Hono()
const creds = (c: Context) => ({ key: c.req.header(CLOUD_RUNNER_HEADERS.key) ?? null, runnerId: c.req.header(CLOUD_RUNNER_HEADERS.runner) ?? null, authorization: c.req.header(CLOUD_RUNNER_HEADERS.authorization) ?? null })
const send = (c: Context, r: { ok: true; value: unknown } | { ok: false; body: { code?: unknown } }, status = 200) =>
  r.ok ? c.json({ success: true, data: r.value }, status as 200) : c.json({ success: false, ...r.body }, 409)
app.post('/api/cloud-runner/claim', async c => send(c, await runs.claim(creds(c)) as never, 201))
app.get('/api/cloud-runner/stop', c => send(c, runs.stop(creds(c)) as never))
app.post('/api/cloud-runner/renew', async c => send(c, runs.renew(creds(c), await c.req.json()) as never))
app.get('/api/cloud-runner/skill', c => send(c, runs.skill(creds(c)) as never))
app.get('/api/cloud-runner/minutes/:meetingId', async c => send(c, await runs.minutes(creds(c), c.req.param('meetingId')) as never))
app.post('/api/cloud-runner/finish', async c => send(c, runs.finish(creds(c), await c.req.json()) as never))
app.get('/api/cloud-runner/run', c => send(c, runs.run(creds(c)) as never))

beforeAll(async () => {
  initDatabase()
  process.env.OPERATOR_USER_IDS = 'u-e2e-owner'
  currentUser.id = 'u-e2e-owner'
  const res = await site.request('/api/companies', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Cloud E2E Co', folderKind: 'none' }) })
  CO = ((await res.json()) as Json).data.id
  db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${CO}-alice`, 'u-e2e-alice', CO, 'member', TS, TS)
  vi.useFakeTimers({ toFake: ['Date'] })
})

describe('クラウド実行の端から端まで：配る → 引き受ける → 議事録 → AI → 結果が本人だけのやることに', () => {
  it('PC を閉じたまま、夜の回がクラウドの実行係で動き、やることが1つできる', async () => {
    vi.setSystemTime(new Date('2026-12-19T12:00:00Z'))
    const shelf = services.skillShelf.publish(owner() as never, {
      kind: 'skill', departmentId: null, name: 'meeting-points', files: [{ path: 'SKILL.md', base64: Buffer.from('# 会議の確認\n確認事項を出す。').toString('base64') }], expectedVersion: null,
    })
    if (!shelf.ok) throw new Error(JSON.stringify(shelf.body))
    const made = await as('u-e2e-owner', 'POST', '/jobs', {
      definition: {
        schema: 6, name: '商談の確認', actingUser: 'u-e2e-alice', trigger: { every: 'day', at: '09:00', businessDaysOnly: false },
        check: { kind: 'new_meetings', titleWords: ['商談'] }, run: { kind: 'procedure', procedure: { source: 'shelf_skill', item: shelf.value.item.id } },
        placement: 'cloud', subscription: 'member', missed: { policy: 'latest_only', expiresAfterMinutes: 1440 },
        grant: { tools: ['records'], creates: ['task'], routes: ['GET /minutes/:recordId/text'], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 30, runsPerDay: 1 } },
      },
    })
    expect(made.status, JSON.stringify(made.body)).toBe(201)
    const job = made.body.data.id
    expect((await as('u-e2e-owner', 'POST', `/jobs/${job}/approve`, { version: 1 })).status).toBe(200)
    expect((await as('u-e2e-alice', 'POST', `/me/jobs/${job}/accept`, { version: 1 })).status).toBe(200)
    vi.setSystemTime(new Date('2026-12-19T23:00:00Z'))
    const writer = createServiceRecordWriter({
      companyData: sqliteCompanyData(db), transactions: sqliteTransactions(db), clock, ids: randomIds,
      isMember: (co, user) => sqliteMembershipRepository(db).roleOf(co, user) !== null, roleOf: (co, user) => sqliteMembershipRepository(db).roleOf(co, user),
      notify: () => {}, recordChanged: () => {},
    })
    const meeting = writer.create(CO, { type: 'meeting', title: '商談：架空商事', members: ['u-e2e-alice'], fields: { assignee: 'u-e2e-alice', meeting_at: new Date(Date.now() - 5 * MINUTE).toISOString() }, actor: { id: 'acb:minutes', kind: 'external', source: 'minutes' }, quiet: true })
    if (!meeting.ok) throw new Error(meeting.reason)
    vi.setSystemTime(new Date('2026-12-20T00:10:00Z'))
    services.jobOccurrences.makeOccurrences(CO)
    const occ = (db.prepare('SELECT id FROM ai_job_occurrences WHERE company_id = ? AND job_id = ?').get(CO, job) as Json).id

    // 22:30 in Tokyo: the dispatch reserves and starts the member's runner (the Worker would receive this pass).
    vi.setSystemTime(new Date('2026-12-20T13:30:00Z'))
    const starter = fakeCloudRunnerStarter(r => ({ accepted: true, runnerId: RUNNER, externalStartId: `start-${r.deliveryId}` }))
    const dispatch = createCloudDispatch({
      companyData: sqliteCompanyData(db), deliveries, starter, transactions: sqliteTransactions(db), clock, ids: randomIds, tokenDigest: sha256TokenDigest,
      timeZoneOf: () => 'Asia/Tokyo', memberOf: (co, user) => services.access.memberOf(co, user), aiStops: m => services.agentStops.policyFor(m as never),
      limitsOf: co => companyCloudLimits(deliveries, co), log: { info: () => {}, warn: () => {} },
    })
    expect(dispatch.scan(CO)).toBe(1)
    expect(await dispatch.startReserved(CO)).toBe(1)

    // The runner: its real core and HTTP adapter, the sandbox a fake that answers like the CLI.
    const started: string[] = []
    const workspace: Workspace = {
      async prepare(files) { for (const f of files) started.push(new TextDecoder().decode(f.bytes)) },
      async start() {},
      async poll() { return { state: 'exited', exitCode: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: '{"title": "架空商事：予算の上限を確かめる", "summary": "来月に決めると言っていた"}' }), answer: null, stderrHead: '' } },
      async stop() {},
    }
    const acb = createAcbHttp({ origin: 'http://acb.local', runnerKey: KEY, runnerId: RUNNER, pass: starter.asked[0].pass, fetch: ((url: string, init: RequestInit) => app.request(String(url).replace('http://acb.local', ''), init)) as never })
    const machine = createRunMachine({ acb, workspace, cli: claudeProvider('t'.repeat(40)), deviceId: RUNNER, nowMs: () => Date.now(), log: createRunnerLog(() => {}), save: async () => {} })
    let step: Step = await machine.begin(occ)
    for (let i = 0; i < 5 && step.kind === 'working'; i++) step = await machine.tick(step.run)
    expect(step).toMatchObject({ kind: 'ended', end: 'finished' })

    expect(minutesAsked).toEqual([meeting.record.id])
    expect(started.some(t => t.includes(MINUTES_TEXT))).toBe(true)
    expect((db.prepare('SELECT state FROM ai_job_occurrences WHERE company_id = ? AND id = ?').get(CO, occ) as Json).state).toBe('done')
    // The one やること, only its member's (its title is kept in the content store).
    expect(db.prepare('SELECT personal_owner FROM records WHERE company_id = ? AND id = ?').get(CO, occurrenceTaskId(occ))).toEqual({ personal_owner: 'u-e2e-alice' })
    expect(deliveries.ofOccurrence(CO, occ)[0]).toMatchObject({ state: 'ended', outcomeCode: 'FINISHED' })
  })
})
