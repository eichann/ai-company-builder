/**
 * クラウド実行 Level 1 (owner decisions 2026-12-19/20): a scheduled job allowed to run in the cloud (schema 6, placement `cloud`)
 * — approved and accepted on screens that can show it, its occurrences made by the clock like a PC job's, and never one the
 * member's PC lists or claims, nor one the server runs itself. Each test names the decision it guards; each guard was broken
 * once and its test failed.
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
import { aiRunsRoute } from '../../src/routes/ai-runs'
import { jobsRoute } from '../../src/routes/jobs'
import { services } from '../../src/composition'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })

const app = new Hono()
app.route('/api/companies', companiesRoute)
app.route('/api/companies/:companyId', aiRunsRoute)
app.route('/api/companies/:companyId', jobsRoute)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
let CO = ''
const ALL = { 'X-ACB-Job-Schemas': '1,2,3,4,5,6' }

async function as(user: string, method: string, path: string, body?: unknown, headers: Record<string, string> = ALL) {
  currentUser.id = user
  const res = await app.request(`/api/companies/${CO}${path}`, { method, headers: { 'Content-Type': 'application/json', 'X-ACB-Job-Accept': 'separate', ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const owner = () => ({ companyId: CO, userId: 'cj-owner', role: 'owner' })

let SHELF = ''
const cloudJob = (over: Record<string, unknown> = {}) => ({
  schema: 6, name: '商談の確認', actingUser: 'cj-alice',
  trigger: { every: 'day', at: '09:00', businessDaysOnly: false },
  check: { kind: 'new_meetings', titleWords: ['商談'] },
  run: { kind: 'procedure', procedure: { source: 'shelf_skill', item: SHELF } },
  placement: 'cloud', subscription: 'member',
  missed: { policy: 'latest_only', expiresAfterMinutes: 1440 },
  grant: { tools: ['records'], creates: ['task'], routes: ['GET /minutes/:recordId/text'], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 15, runsPerDay: 1 } },
  ...over,
})

/** A cloud job approved by the owner and accepted by alice (its responsible person). */
async function acceptedCloudJob(over: Record<string, unknown> = {}): Promise<string> {
  const made = await as('cj-owner', 'POST', '/jobs', { definition: cloudJob(over) })
  expect(made.status, JSON.stringify(made.body)).toBe(201)
  const job = made.body.data.id
  expect((await as('cj-owner', 'POST', `/jobs/${job}/approve`, { version: 1 })).status).toBe(200)
  expect((await as('cj-alice', 'POST', `/me/jobs/${job}/accept`, { version: 1 })).status).toBe(200)
  return job
}
const occurrences = (job: string) => db.prepare('SELECT id, state FROM ai_job_occurrences WHERE company_id = ? AND job_id = ?').all(CO, job) as Json[]

beforeAll(async () => {
  initDatabase()
  process.env.OPERATOR_USER_IDS = 'cj-owner'
  currentUser.id = 'cj-owner'
  const res = await app.request('/api/companies', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Cloud Jobs Co', folderKind: 'none' }) })
  CO = ((await res.json()) as Json).data.id
  const at = new Date().toISOString()
  db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${CO}-cj-alice`, 'cj-alice', CO, 'member', at, at)
  const shelf = services.skillShelf.publish(owner(), {
    kind: 'skill', departmentId: null, name: 'meeting-points', files: [{ path: 'SKILL.md', base64: Buffer.from('# 会議の確認\n確認事項を出す。').toString('base64') }], expectedVersion: null,
  })
  if (!shelf.ok) throw new Error(JSON.stringify(shelf.body))
  SHELF = shelf.value.item.id
  vi.useFakeTimers({ toFake: ['Date'] })
})

beforeEach(() => {
  for (const t of ['ai_job_occurrences', 'ai_job_versions', 'ai_jobs', 'notifications', 'agent_stops']) db.prepare(`DELETE FROM ${t}`).run()
  db.prepare("DELETE FROM ai_runs WHERE subject_kind = 'occurrence'").run()
  vi.setSystemTime(new Date('2026-12-19T12:00:00Z'))
})

describe('クラウドで動かせる仕事は、新しい形（版6）の明示した「動く場所」だけ', () => {
  it('作って承認し、責任者が受け取れる（この形を見せられる画面からだけ）', async () => {
    // A screen that does not say it shows schema 6 can neither make it nor approve it.
    const old = await as('cj-owner', 'POST', '/jobs', { definition: cloudJob() }, {})
    expect(old).toMatchObject({ status: 409, body: { code: 'JOB_NEEDS_NEWER_SCREEN' } })
    const job = await acceptedCloudJob()
    const view = await as('cj-alice', 'GET', `/jobs/${job}`)
    expect(view.body.data).toMatchObject({ placement: 'cloud', accepted: true })
    expect(view.body.data.versions[0].definition).toMatchObject({ schema: 6, placement: 'cloud', subscription: 'member' })
  })

  it('PC で読むもの・外に出すもの・ほかの道具は、版6では作れない', async () => {
    const refused = [
      { check: { kind: 'new_files', path: '営業部' }, grant: { ...cloudJob().grant, tools: ['records', 'files_read'], reads: { paths: ['営業部'], calls: [] } } },
      { grant: { ...cloudJob().grant, tools: ['records', 'outbound_draft'], routes: ['GET /minutes/:recordId/text', 'POST /outbound'], outbound: 'draft_only' } },
      { placement: 'a' },
      { subscription: 'company' },
    ]
    for (const over of refused) {
      const r = await as('cj-owner', 'POST', '/jobs', { definition: cloudJob(over) })
      expect(r.status, JSON.stringify(over)).toBe(400)
    }
  })

  it('動く場所・だれの契約・読む会議が変わる版は、受け取り直すまで動かない', async () => {
    const job = await acceptedCloudJob()
    // A name changes nothing the responsible person consented to.
    expect((await as('cj-owner', 'PUT', `/jobs/${job}`, { definition: cloudJob({ name: '商談の確認（名前だけ）' }) })).status).toBe(200)
    expect((await as('cj-owner', 'POST', `/jobs/${job}/approve`, { version: 2 })).status).toBe(200)
    expect((await as('cj-alice', 'GET', `/jobs/${job}`)).body.data.accepted).toBe(true)
    // Which meetings it reads is part of the consent of a cloud job.
    expect((await as('cj-owner', 'PUT', `/jobs/${job}`, { definition: cloudJob({ check: { kind: 'new_meetings', titleWords: [] } }) })).status).toBe(200)
    expect((await as('cj-owner', 'POST', `/jobs/${job}/approve`, { version: 3 })).status).toBe(200)
    expect((await as('cj-alice', 'GET', `/jobs/${job}`)).body.data.accepted).toBe(false)
  })
})

describe('クラウドの仕事の回は時計が作り、PC もサーバーも自分では動かさない', () => {
  it('時刻が来ると回ができる。PC の一覧に出ず、PC は引き受けられず、サーバーの実行も手を付けない', async () => {
    const job = await acceptedCloudJob()
    vi.setSystemTime(new Date('2026-12-20T00:10:00Z')) // 09:10 in Tokyo
    services.jobOccurrences.makeOccurrences(CO)
    const [occ] = occurrences(job)
    expect(occ).toMatchObject({ state: 'due' })
    expect((await as('cj-alice', 'GET', '/me/job-turns')).body.data.turns).toEqual([])
    const claim = await as('cj-alice', 'POST', '/job-run-claims', { occurrenceId: occ.id, deviceId: 'device-alice-1', conversationId: 'c1', checks: ['new_files', 'new_meetings'] })
    expect(claim).toMatchObject({ status: 404 })
    expect(services.jobOccurrences.runDue(CO)).toBe(0)
    expect(occurrences(job)[0]).toMatchObject({ state: 'due' })
    expect(db.prepare("SELECT COUNT(*) AS n FROM ai_runs WHERE company_id = ? AND subject_kind = 'occurrence'").get(CO)).toEqual({ n: 0 })
  })

  // Codex review of PR 1: a cloud job runs at night only — 「もう一度」 whose new deadline comes before the next night would only
  // wait and expire, so it is refused like one too close to the next slot.
  it('「もう一度」は、新しい期限までに夜が来るときだけ', async () => {
    const job = await acceptedCloudJob()
    vi.setSystemTime(new Date('2026-12-20T00:10:00Z')) // 09:10 in Tokyo
    services.jobOccurrences.makeOccurrences(CO)
    const [occ] = occurrences(job)
    db.prepare("UPDATE ai_job_occurrences SET state = 'needs_person', outcome_code = 'RUN_FAILED' WHERE company_id = ? AND id = ?").run(CO, occ.id)
    // 08:00 the next morning: its next slot (09:00) comes before any night.
    vi.setSystemTime(new Date('2026-12-20T23:00:00Z'))
    expect(await as('cj-owner', 'POST', `/jobs/${job}/occurrences/${occ.id}/retry`)).toMatchObject({ status: 409, body: { code: 'NEXT_SLOT_SOON' } })
    expect(occurrences(job)[0]).toMatchObject({ state: 'needs_person' })
    // 10:00 the day of the slot: tonight comes before the next slot.
    vi.setSystemTime(new Date('2026-12-20T01:00:00Z'))
    expect(await as('cj-owner', 'POST', `/jobs/${job}/occurrences/${occ.id}/retry`)).toMatchObject({ status: 200 })
  })
})
