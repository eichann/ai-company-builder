/**
 * クラウド実行 Level 1 PR 2: the dispatch (services/jobs/cloud-dispatch.ts) hands a due occurrence of a cloud job to its
 * member's own runner as a delivery — a short reservation, then a start asked of the cloud (a fake here). Each test names the
 * decision it guards; each guard was broken once and its test failed.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'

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
import { services } from '../../src/composition'
import { sqliteCloudDeliveries } from '../../src/adapters/sqlite/cloud-deliveries'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { randomIds, sha256TokenDigest } from '../../src/adapters/system'
import { companyCloudLimits } from '../../src/services/jobs/cloud-handover'
import { createCloudDispatch, CLOUD_ATTEMPTS_PER_OCCURRENCE } from '../../src/services/jobs/cloud-dispatch'
import { CLOUD_NIGHT_RUNS_PER_MEMBER, CLOUD_RUNS_AT_ONCE_PER_COMPANY } from '../../../shared/core/cloud-run-limits'
import { fakeCloudRunnerStarter } from '../helpers/fake-cloud-runner-starter'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })

const app = new Hono()
app.route('/api/companies', companiesRoute)
app.route('/api/companies/:companyId', jobsRoute)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
let CO = ''
const USERS = ['cd-alice', 'cd-bob', 'cd-carol', 'cd-dave', 'cd-erin']

async function as(user: string, method: string, path: string, body?: unknown) {
  currentUser.id = user
  const res = await app.request(`/api/companies/${CO}${path}`, { method, headers: { 'Content-Type': 'application/json', 'X-ACB-Job-Accept': 'separate', 'X-ACB-Job-Schemas': '1,2,3,4,5,6' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const owner = () => ({ companyId: CO, userId: 'cd-owner', role: 'owner' })

let SHELF = ''
async function acceptedCloudJob(user: string, minutes = 15): Promise<string> {
  const made = await as('cd-owner', 'POST', '/jobs', {
    definition: {
      schema: 6, name: '商談の確認', actingUser: user, trigger: { every: 'day', at: '09:00', businessDaysOnly: false },
      check: { kind: 'new_meetings', titleWords: [] }, run: { kind: 'procedure', procedure: { source: 'shelf_skill', item: SHELF } },
      placement: 'cloud', subscription: 'member', missed: { policy: 'latest_only', expiresAfterMinutes: 1440 },
      grant: { tools: ['records'], creates: ['task'], routes: ['GET /minutes/:recordId/text'], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes, runsPerDay: 1 } },
    },
  })
  expect(made.status, JSON.stringify(made.body)).toBe(201)
  const job = made.body.data.id
  expect((await as('cd-owner', 'POST', `/jobs/${job}/approve`, { version: 1 })).status).toBe(200)
  expect((await as(user, 'POST', `/me/jobs/${job}/accept`, { version: 1 })).status).toBe(200)
  return job
}

const deliveries = sqliteCloudDeliveries(db)
function dispatchWith(starter: ReturnType<typeof fakeCloudRunnerStarter> | null, companyLimits = false, hasRunner?: (co: string, user: string) => boolean) {
  const lines: string[] = []
  const line = (tag: string, what: string, fields?: Record<string, unknown>) => { lines.push(`[${tag}] ${what} ${JSON.stringify(fields ?? {})}`) }
  const dispatch = createCloudDispatch({
    companyData: sqliteCompanyData(db), deliveries, starter, transactions: sqliteTransactions(db), clock: { now: () => new Date().toISOString(), nowMs: () => Date.now() }, ids: randomIds,
    tokenDigest: sha256TokenDigest, timeZoneOf: () => 'Asia/Tokyo',
    memberOf: (co, user) => services.access.memberOf(co, user),
    aiStops: member => services.agentStops.policyFor(member),
    ...(hasRunner ? { hasRunner } : {}),
    ...(companyLimits ? { limitsOf: (co: string) => companyCloudLimits(deliveries, co) } : {}),
    log: { info: line, warn: line } as Json,
  })
  return { dispatch, lines }
}
const rows = () => db.prepare('SELECT * FROM ai_cloud_deliveries WHERE company_id = ? ORDER BY created_at, rowid').all(CO) as Json[]
const occOf = (job: string) => (db.prepare('SELECT id, state FROM ai_job_occurrences WHERE company_id = ? AND job_id = ?').get(CO, job) as Json)

/** Jobs made and accepted on the 19th; their 09:00 occurrence made on the 20th; then 22:30 that night (Tokyo). */
async function dueAtNight(users: string[], minutes = 15): Promise<string[]> {
  vi.setSystemTime(new Date('2026-12-19T12:00:00Z'))
  const jobs: string[] = []
  for (const u of users) jobs.push(await acceptedCloudJob(u, minutes))
  vi.setSystemTime(new Date('2026-12-20T00:10:00Z'))
  services.jobOccurrences.makeOccurrences(CO)
  vi.setSystemTime(new Date('2026-12-20T13:30:00Z'))
  return jobs
}

beforeAll(async () => {
  initDatabase()
  process.env.OPERATOR_USER_IDS = 'cd-owner'
  currentUser.id = 'cd-owner'
  const res = await app.request('/api/companies', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Cloud Dispatch Co', folderKind: 'none' }) })
  CO = ((await res.json()) as Json).data.id
  const at = new Date().toISOString()
  for (const u of USERS) db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${CO}-${u}`, u, CO, 'member', at, at)
  const shelf = services.skillShelf.publish(owner(), {
    kind: 'skill', departmentId: null, name: 'meeting-points', files: [{ path: 'SKILL.md', base64: Buffer.from('# 会議の確認').toString('base64') }], expectedVersion: null,
  })
  if (!shelf.ok) throw new Error(JSON.stringify(shelf.body))
  SHELF = shelf.value.item.id
  vi.useFakeTimers({ toFake: ['Date'] })
})

beforeEach(() => {
  for (const t of ['ai_cloud_deliveries', 'ai_cloud_quota_waits', 'ai_cloud_limits', 'ai_job_occurrences', 'ai_job_versions', 'ai_jobs', 'notifications', 'agent_stops']) db.prepare(`DELETE FROM ${t}`).run()
  db.prepare("DELETE FROM ai_runs WHERE subject_kind = 'occurrence'").run()
})

describe('クラウドの仕事の回は、夜のあいだだけ本人の実行係に配る', () => {
  it('届いている回を夜に予約し、本人の実行係の起動を頼む（昼は予約しない）', async () => {
    const [job] = await dueAtNight(['cd-alice'])
    const starter = fakeCloudRunnerStarter()
    const { dispatch } = dispatchWith(starter)
    vi.setSystemTime(new Date('2026-12-20T05:00:00Z')) // 14:00 in Tokyo
    expect(dispatch.scan(CO)).toBe(0)
    vi.setSystemTime(new Date('2026-12-20T13:30:00Z')) // 22:30
    expect(dispatch.scan(CO)).toBe(1)
    expect(await dispatch.startReserved(CO)).toBe(1)
    const [d] = rows()
    expect(d).toMatchObject({ occurrence_id: occOf(job).id, attempt: 1, user_id: 'cd-alice', state: 'started', runner_id: 'runner-cd-alice', night: '2026-12-20', minutes: 15 })
    expect(starter.asked).toHaveLength(1)
    expect(starter.asked[0]).toMatchObject({ deliveryId: d.id, companyId: CO, userId: 'cd-alice', occurrenceId: occOf(job).id })
  })

  it('配る行に合言葉そのもの・ログイン・本文を持たない（合言葉は sha256 だけ）', async () => {
    await dueAtNight(['cd-alice'])
    const starter = fakeCloudRunnerStarter()
    const { dispatch, lines } = dispatchWith(starter)
    dispatch.scan(CO)
    await dispatch.startReserved(CO)
    const pass = starter.asked[0].pass
    expect(pass.length).toBeGreaterThanOrEqual(32)
    const [d] = rows()
    expect(d.pass_hash).toBe(sha256TokenDigest.digest(pass))
    expect(JSON.stringify(rows())).not.toContain(pass)
    expect(lines.join('\n')).not.toContain(pass)
  })

  it('同じ回は二重に予約しない（走査を繰り返しても、時計が2つあっても）', async () => {
    await dueAtNight(['cd-alice'])
    const a = dispatchWith(fakeCloudRunnerStarter()).dispatch
    const b = dispatchWith(fakeCloudRunnerStarter()).dispatch
    expect(a.scan(CO)).toBe(1)
    expect(b.scan(CO)).toBe(0)
    expect(a.scan(CO)).toBe(0)
    // The database itself refuses a second open one of the occurrence.
    const [d] = rows()
    expect(deliveries.insert({ ...toRow(d), id: 'cdl.second', attempt: 2, userId: 'cd-bob' })).toBe(false)
    expect(rows()).toHaveLength(1)
  })

  it('つながりを切った人の回は配らず、試みの数も使わない。もう一度つないだら同じ夜に配る', async () => {
    await dueAtNight(['cd-alice'])
    let connected = false
    const { dispatch } = dispatchWith(fakeCloudRunnerStarter(), false, () => connected)
    for (let i = 0; i < 5; i++) expect(dispatch.scan(CO)).toBe(0)
    expect(rows()).toEqual([])
    connected = true
    expect(dispatch.scan(CO)).toBe(1)
    // Reserved, then disconnected before the start: not started.
    connected = false
    expect(await dispatch.startReserved(CO)).toBe(0)
    expect(rows()[0]).toMatchObject({ state: 'ended', outcome_code: 'NOT_CONNECTED' })
  })

  it('1人に同時に1件、会社で同時に3件まで', async () => {
    await dueAtNight(USERS)
    const { dispatch } = dispatchWith(fakeCloudRunnerStarter())
    expect(dispatch.scan(CO)).toBe(CLOUD_RUNS_AT_ONCE_PER_COMPANY)
    expect(new Set(rows().map(r => r.user_id)).size).toBe(CLOUD_RUNS_AT_ONCE_PER_COMPANY)
  })

  it('1人が同時に持てる数は会社の設定（既定は1件）。2つ目の仕事は1件目が終わるまで待つ', async () => {
    await dueAtNight(['cd-alice', 'cd-alice'])
    const { dispatch } = dispatchWith(fakeCloudRunnerStarter())
    expect(dispatch.scan(CO)).toBe(1)
    expect(dispatch.scan(CO)).toBe(0)
    // The company loosens it (no code change): the second goes too.
    db.prepare('INSERT INTO ai_cloud_limits (company_id, limits, updated_by, updated_at) VALUES (?, ?, ?, ?)').run(CO, JSON.stringify({ runsAtOncePerMember: 2 }), 'cd-owner', new Date().toISOString())
    expect(dispatchWith(fakeCloudRunnerStarter(), true).dispatch.scan(CO)).toBe(1)
    expect(rows().filter(r => r.user_id === 'cd-alice')).toHaveLength(2)
  })

  it('夜だけにするかは会社の設定。外すと昼でも予定の仕事を配る', async () => {
    await dueAtNight(['cd-alice'])
    vi.setSystemTime(new Date('2026-12-20T03:00:00Z')) // 12:00 in Tokyo
    expect(dispatchWith(fakeCloudRunnerStarter(), true).dispatch.scan(CO)).toBe(0)
    db.prepare('INSERT INTO ai_cloud_limits (company_id, limits, updated_by, updated_at) VALUES (?, ?, ?, ?)').run(CO, JSON.stringify({ scheduledNightOnly: false }), 'cd-owner', new Date().toISOString())
    expect(dispatchWith(fakeCloudRunnerStarter(), true).dispatch.scan(CO)).toBe(1)
  })

  it('起動の答えが来ないまま期限が過ぎれば切れ、次の走査で次の試み。1つの回は3回まで', async () => {
    await dueAtNight(['cd-alice'])
    const starter = fakeCloudRunnerStarter(() => 'no-answer')
    const { dispatch } = dispatchWith(starter)
    for (let i = 0; i < CLOUD_ATTEMPTS_PER_OCCURRENCE + 1; i++) {
      dispatch.scan(CO)
      await dispatch.startReserved(CO)
      // A start asked once is never asked again with another pass (its answer may have been lost).
      await dispatch.startReserved(CO)
      vi.setSystemTime(Date.now() + 11 * 60_000)
    }
    dispatch.scan(CO)
    expect(rows().map(r => [r.attempt, r.state, r.outcome_code])).toEqual([[1, 'lapsed', 'NOT_CLAIMED'], [2, 'lapsed', 'NOT_CLAIMED'], [3, 'lapsed', 'NOT_CLAIMED']])
    expect(starter.asked).toHaveLength(CLOUD_ATTEMPTS_PER_OCCURRENCE)
    // A person's 「もう一度」 on the occurrence gives it as many tries again (Codex review of PR 2).
    db.prepare('UPDATE ai_job_occurrences SET retries = 1 WHERE company_id = ?').run(CO)
    expect(dispatch.scan(CO)).toBe(1)
    expect(rows().at(-1)).toMatchObject({ attempt: CLOUD_ATTEMPTS_PER_OCCURRENCE + 1, state: 'reserved' })
  })

  it('無人の実行を止められている人には配らない（止める判定の「クラウドの実行係」の経路）', async () => {
    await dueAtNight(['cd-alice'])
    const { dispatch } = dispatchWith(fakeCloudRunnerStarter())
    // Only 書き込み stopped for alice: an unattended run is one of the paths it stops.
    expect(services.agentStops.stop(owner(), { userId: 'cd-alice', tool: 'write' }).ok).toBe(true)
    expect(dispatch.scan(CO)).toBe(0)
  })

  it('1晩の時間（承認された分）の上限を超えて配らない', async () => {
    await dueAtNight(['cd-alice'], 30)
    const { dispatch } = dispatchWith(fakeCloudRunnerStarter())
    // 100 minutes counted already this night: another 30 would pass 120.
    deliveries.insert({ ...base(), id: 'cdl.longpast', occurrenceId: 'occ.' + '9'.repeat(32), attempt: 1, minutes: 100 })
    deliveries.move(CO, 'cdl.longpast', ['reserved'], { state: 'ended' }, new Date().toISOString())
    expect(dispatch.scan(CO)).toBe(0)
  })

  it('1晩の回数の上限を超えて配らない', async () => {
    const jobs = await dueAtNight(['cd-alice'], 5)
    const { dispatch } = dispatchWith(fakeCloudRunnerStarter())
    const occ = occOf(jobs[0]).id
    // The night already counted its runs (closed deliveries of other occurrences).
    for (let i = 0; i < CLOUD_NIGHT_RUNS_PER_MEMBER; i++) {
      deliveries.insert({ ...base(), id: `cdl.past${i}`, occurrenceId: `occ.${String(i).padStart(32, '0')}`, attempt: 1, state: 'reserved', minutes: 5 })
      deliveries.move(CO, `cdl.past${i}`, ['reserved'], { state: 'ended' }, new Date().toISOString())
    }
    expect(dispatch.scan(CO)).toBe(0)
    expect(rows().some(r => r.occurrence_id === occ)).toBe(false)
  })

  it('使える量が尽きた（枠待ち）と答えた人には、その時刻まで配らない。有料の道には切り替えない', async () => {
    await dueAtNight(['cd-alice'])
    const until = '2026-12-21T13:00:00.000Z'
    const starter = fakeCloudRunnerStarter(() => ({ accepted: false, code: 'QUOTA_WAIT', quotaWaitUntil: until }))
    const { dispatch } = dispatchWith(starter)
    dispatch.scan(CO)
    await dispatch.startReserved(CO)
    expect(rows()[0]).toMatchObject({ state: 'quota_wait', quota_until: until, outcome_code: 'QUOTA_WAIT' })
    // Later the same night: nothing more for alice.
    vi.setSystemTime(new Date('2026-12-20T15:00:00Z'))
    expect(dispatch.scan(CO)).toBe(0)
    // After the time it said (the next night, and the occurrence still waiting): handed out again.
    db.prepare("UPDATE ai_job_occurrences SET expires_at = '2026-12-23T00:00:00.000Z' WHERE company_id = ?").run(CO)
    vi.setSystemTime(new Date('2026-12-21T13:30:00Z'))
    expect(dispatch.scan(CO)).toBe(1)
  })

  it('枠待ちの答えが、予約が切れたあとに届いても、その人の待ちは守る', async () => {
    await dueAtNight(['cd-alice'])
    let release: (a: Json) => void = () => {}
    const starter = fakeCloudRunnerStarter()
    const { dispatch } = dispatchWith(starter)
    starter.start = async (request) => { starter.asked.push(request); return new Promise(resolve => { release = resolve }) }
    dispatch.scan(CO)
    const pending = dispatch.startReserved(CO)
    // The delivery lapses before the answer comes.
    vi.setSystemTime(Date.now() + 11 * 60_000)
    dispatch.scan(CO)
    expect(rows()[0].state).toBe('lapsed')
    release({ accepted: false, code: 'QUOTA_WAIT', quotaWaitUntil: '2026-12-21T13:00:00.000Z' })
    await pending
    expect(deliveries.quotaWaitUntil(CO, 'cd-alice')).toBe('2026-12-21T13:00:00.000Z')
    expect(dispatch.scan(CO)).toBe(0)
  })

  it('予約のあと起動の前に止められたら、起動しない。同時に2回起動を頼んでも、合言葉は1つだけ', async () => {
    await dueAtNight(['cd-alice'])
    const starter = fakeCloudRunnerStarter()
    const { dispatch } = dispatchWith(starter)
    dispatch.scan(CO)
    expect(services.agentStops.stop(owner(), { userId: 'cd-alice', tool: 'write' }).ok).toBe(true)
    expect(await dispatch.startReserved(CO)).toBe(0)
    expect(starter.asked).toHaveLength(0)
    expect(rows()[0]).toMatchObject({ state: 'ended', outcome_code: 'AI_STOPPED' })
    db.prepare('DELETE FROM agent_stops').run()
    db.prepare('DELETE FROM ai_cloud_deliveries').run()
    dispatch.scan(CO)
    await Promise.all([dispatch.startReserved(CO), dispatch.startReserved(CO)])
    expect(starter.asked).toHaveLength(1)
    expect(rows()[0].pass_hash).toBe(sha256TokenDigest.digest(starter.asked[0].pass))
    // Another server's start of the same delivery: its pass is never written over the first one.
    deliveries.insert({ ...base(), id: 'cdl.twice', occurrenceId: 'occ.' + '7'.repeat(32), userId: 'cd-bob' })
    expect(deliveries.closeUnstarted(CO, 'cdl.twice', 'ended', 'AI_STOPPED', new Date().toISOString())).toBe(true)
    db.prepare("DELETE FROM ai_cloud_deliveries WHERE id = 'cdl.twice'").run()
    deliveries.insert({ ...base(), id: 'cdl.twice', occurrenceId: 'occ.' + '7'.repeat(32), userId: 'cd-bob' })
    expect(deliveries.issuePass(CO, 'cdl.twice', 'e'.repeat(64), new Date().toISOString())).toBe(true)
    expect(deliveries.issuePass(CO, 'cdl.twice', 'f'.repeat(64), new Date().toISOString())).toBe(false)
    expect(deliveries.byId(CO, 'cdl.twice')?.passHash).toBe('e'.repeat(64))
    // A server that saw a stop never closes a delivery another server already gave its pass (its runner may be starting).
    expect(deliveries.closeUnstarted(CO, 'cdl.twice', 'ended', 'AI_STOPPED', new Date().toISOString())).toBe(false)
    expect(deliveries.byId(CO, 'cdl.twice')?.state).toBe('reserved')
  })

  it('PC で引き受けられている回（実行権が生きている）や、クラウドでない仕事の回は配らない。起動の口が無ければ何も予約しない', async () => {
    const [job] = await dueAtNight(['cd-alice'])
    // A PC job's due occurrence (placement a, the same check and Skill): never the dispatch's.
    const pcMade = await as('cd-owner', 'POST', '/jobs', {
      definition: {
        schema: 1, name: 'PC の確認', actingUser: 'cd-bob', trigger: { every: 'day', at: '09:00', businessDaysOnly: false },
        check: { kind: 'new_meetings', titleWords: [] }, run: { kind: 'procedure', procedure: { source: 'shelf_skill', item: SHELF } }, placement: 'a',
        missed: { policy: 'latest_only', expiresAfterMinutes: 1440 },
        grant: { tools: ['records'], creates: ['task'], routes: ['GET /minutes/:recordId/text'], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 15, runsPerDay: 1 } },
      },
    })
    const pcJob = pcMade.body.data.id
    expect((await as('cd-owner', 'POST', `/jobs/${pcJob}/approve`, { version: 1 })).status).toBe(200)
    expect((await as('cd-bob', 'POST', `/me/jobs/${pcJob}/accept`, { version: 1 })).status).toBe(200)
    vi.setSystemTime(new Date('2026-12-21T00:10:00Z'))
    services.jobOccurrences.makeOccurrences(CO)
    vi.setSystemTime(new Date('2026-12-21T13:30:00Z'))
    expect(occOf(pcJob).state).toBe('due')
    db.prepare("UPDATE ai_job_occurrences SET state = 'skipped' WHERE company_id = ? AND job_id <> ?").run(CO, pcJob)
    expect(dispatchWith(fakeCloudRunnerStarter()).dispatch.scan(CO)).toBe(0)
    db.prepare("UPDATE ai_job_occurrences SET state = 'due', expires_at = '2026-12-23T00:00:00.000Z' WHERE company_id = ? AND job_id = ?").run(CO, job)
    db.prepare("UPDATE ai_job_occurrences SET state = 'skipped' WHERE company_id = ? AND (job_id = ? OR due_slot LIKE '2026-12-21%')").run(CO, pcJob)
    expect(dispatchWith(null).dispatch.scan(CO)).toBe(0)
    const occ = occOf(job).id
    const now = new Date().toISOString()
    db.prepare(`INSERT INTO ai_runs (company_id, id, record_id, subject_kind, step, user_id, state, generation, device_id, claim_expires_at, attempts, created_at, updated_at)
      VALUES (?, 'run-held', ?, 'occurrence', 'job-procedure', 'cd-alice', 'running', 1, 'pc-1', ?, 0, ?, ?)`).run(CO, occ, new Date(Date.now() + 5 * 60_000).toISOString(), now, now)
    db.prepare("UPDATE ai_job_occurrences SET state = 'running', run_id = 'run-held' WHERE company_id = ? AND id = ?").run(CO, occ)
    expect(dispatchWith(fakeCloudRunnerStarter()).dispatch.scan(CO)).toBe(0)
  })
})

function base(): Json {
  const at = new Date().toISOString()
  return {
    companyId: CO, id: '', occurrenceId: '', attempt: 1, userId: 'cd-alice', state: 'reserved', deadlineAt: new Date(Date.now() + 60_000).toISOString(),
    night: '2026-12-20', minutes: 15, runnerId: null, externalStartId: null, passHash: null, runTokenHash: null, runId: null, outcomeCode: null, quotaUntil: null, reason: 'scheduled',
    createdAt: at, updatedAt: at,
  }
}
function toRow(d: Json): Json {
  return { ...base(), id: d.id, occurrenceId: d.occurrence_id, attempt: d.attempt, userId: d.user_id }
}

describe('実行係がいま受けられないだけの断りは、回の試みに数えない（Codex の点検）', () => {
  it('BUSY・CAPACITY・DAILY_LIMIT で断られても、その回は次の見回りでまた配られる（3回で使い切らない）', async () => {
    await dueAtNight(['cd-alice'])
    const codes = ['CAPACITY', 'BUSY', 'DAILY_LIMIT', 'CAPACITY']
    const starter = fakeCloudRunnerStarter(() => ({ accepted: false, code: codes.shift() ?? 'CAPACITY' }))
    const { dispatch } = dispatchWith(starter)
    for (let i = 0; i < CLOUD_ATTEMPTS_PER_OCCURRENCE + 1; i++) {
      expect(dispatch.scan(CO), `scan ${i + 1}`).toBe(1)
      await dispatch.startReserved(CO)
    }
    expect(starter.asked).toHaveLength(CLOUD_ATTEMPTS_PER_OCCURRENCE + 1)
  })
})
