/**
 * A business plugin's step started by a meeting's minutes (`when: { minutes_read: { about: deal } }`, 2c, design memo
 * 「when 2b」 §15), from the installed plugin to the run on its person's PC — the composition's own wiring.
 *
 * Guards (each mutation-checked):
 * - the step's job carries the minutes trigger, and the clock (`makeOccurrences`) makes its occurrence from a reading;
 * - its turn is listed and claimed only by an app naming `plugin_step_event` beside `plugin_step` (an app of the timed steps
 *   only would run it without the meeting in its first message);
 * - its run reads the minutes of the meeting pinned on its occurrence, never another meeting's, even one she reads.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { readFileSync, writeFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import { Hono } from 'hono'
import { putSampleHub } from '../helpers/plugin-packages'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })

const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
let CO = ''
const ALICE = 'sv-alice'
const ts = () => new Date().toISOString()
const alice = () => ({ companyId: CO, userId: ALICE, role: 'member' })
const AI = { kind: 'ai' as const, source: 'claude' }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any, db: any, app: Hono, writer: any

const STEPS = `
steps:
  after_meeting:
    label: 打ち合わせの反映
    when: { minutes_read: { about: deal } }
    start: ai_turn
    procedure: { default: steps/after_meeting.md, overridable: true }
    tools: [records]
    actions: []
    creates: [task]
`

async function call(user: string, method: string, path: string, body?: unknown) {
  currentUser.id = user
  const res = await app.request(`/api/companies/${CO}${path}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const ok = <T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
const versionOf = (id: string) => (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).version

async function deal(): Promise<string> {
  const made = await call(ALICE, 'POST', '/records/item', { type: 'deal', title: 'A社の導入' })
  if (made.status !== 201) throw new Error(JSON.stringify(made.body))
  return made.body.data.record.id
}
function meeting(links: string[]): string {
  const made = writer.create(CO, {
    type: 'meeting', title: 'A社 定例', state: 'received', members: [ALICE], ...(links.length ? { links: { bundle: links } } : {}),
    fields: { assignee: ALICE, attendees: JSON.stringify([ALICE]), external_count: 1, meeting_at: ts() },
    actor: { id: 'google', kind: 'external', source: 'google' }, quiet: true,
  })
  if (!made.ok) throw new Error(made.reason)
  return made.record.id
}
async function read(meetingId: string): Promise<void> {
  ok(await services.recordEngine.act(alice(), AI, meetingId, 'start_reading', { expectedVersion: versionOf(meetingId) }))
  ok(await services.recordEngine.act(alice(), AI, meetingId, 'finish_reading', { expectedVersion: versionOf(meetingId), args: { summary_text: '次は見積もり' } }))
}

beforeAll(async () => {
  const shelfDir = makeTempDir('acb-sv-shelf-')
  putSampleHub(shelfDir)
  const dir = join(shelfDir, 'sample-sales@0.1.0')
  writeFileSync(join(dir, 'plugin.yaml'), readFileSync(join(dir, 'plugin.yaml'), 'utf8').replace('contract: 1', 'contract: 2') + STEPS)
  mkdirSync(join(dir, 'steps'), { recursive: true })
  writeFileSync(join(dir, 'steps', 'after_meeting.md'), '# after meeting\n')
  process.env.PLUGINS_DIR = shelfDir
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const { createServiceRecordWriter } = await import('../../src/services/record-engine')
  const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
  const { sqliteMembershipRepository } = await import('../../src/adapters/sqlite/memberships')
  const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
  const { randomIds } = await import('../../src/adapters/system')
  const roleOf = (co: string, user: string) => sqliteMembershipRepository(db).roleOf(co, user)
  writer = createServiceRecordWriter({
    companyData: sqliteCompanyData(db), transactions: sqliteTransactions(db), clock: { now: ts, nowMs: () => Date.now() }, ids: randomIds,
    isMember: (co: string, user: string) => roleOf(co, user) !== null, roleOf, notify: () => {}, recordChanged: () => {},
  })
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toContain('sample-sales@0.1.0')
  app = new Hono()
  app.route('/api/companies', (await import('../../src/routes/companies')).companiesRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/plugins')).pluginsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/plugin-steps')).pluginStepsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/jobs')).jobsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/records')).recordsRoute)

  process.env.OPERATOR_USER_IDS = 'sv-owner'
  currentUser.id = 'sv-owner'
  const made = await app.request('/api/companies', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Step Event Runs Co', folderKind: 'none' }) })
  expect(made.status).toBe(201)
  CO = ((await made.json()) as Json).data.id
  db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${ALICE}`, ALICE, CO, 'member', ts(), ts())
  db.prepare('UPDATE record_settings SET enabled = 1 WHERE company_id = ?').run(CO)
  expect((await call('sv-owner', 'PUT', '/plugins/sample-sales', { version: '0.1.0', keyId: null })).status).toBe(200)
  expect((await call('sv-owner', 'PUT', '/plugins/sample-sales/enabled', { enabled: true })).status).toBe(200)
})

afterAll(() => { currentUser.id = null })

describe('a step started by a meeting\'s minutes runs on her PC, for that meeting only', () => {
  let occId = ''
  let pinned = ''
  let run: Json = null

  beforeAll(async () => {
    const jobId = (await call('sv-owner', 'PUT', '/plugins/sample-sales/step-jobs/after_meeting', { userId: ALICE })).body.data.jobId
    ok(await services.jobs.accept(alice(), jobId, { version: 1 }, [1, 2, 3, 4, 5, 6, 7], true))
    pinned = meeting([await deal()])
    await read(pinned)
    services.jobOccurrences.makeOccurrences(CO)
    const rows = db.prepare('SELECT id, state, event_meeting_id FROM ai_job_occurrences WHERE company_id = ? AND job_id = ?').all(CO, jobId) as Json[]
    expect(rows.map(r => [r.state, r.event_meeting_id])).toEqual([['due', pinned]])
    occId = rows[0].id
  })

  it('is listed and claimed only by an app naming plugin_step_event beside plugin_step', async () => {
    const list = async (checks: string) => (await call(ALICE, 'GET', `/me/job-turns?kinds=time,event&checks=${checks}`)).body.data.turns.map((t: Json) => t.occurrenceId)
    expect(await list('plugin_step')).toEqual([])
    expect(await list('plugin_step,plugin_step_event')).toEqual([occId])
    const claim = (checks: string[]) => call(ALICE, 'POST', '/job-run-claims', { occurrenceId: occId, deviceId: 'device-sv-0001', conversationId: 'conv-sv-1', checks, kinds: ['time', 'event'] })
    expect((await claim(['plugin_step'])).body.code).toBe('JOB_CHECK_NOT_SUPPORTED')
    const claimed = await claim(['plugin_step', 'plugin_step_event'])
    expect(claimed.status, JSON.stringify(claimed.body)).toBe(201)
    run = claimed.body.data.run
  })

  it('reads the minutes of its own meeting, never another she reads', async () => {
    const other = meeting([])
    const minutes = (recordId: string) => services.aiRuns.routeRefusal(alice(), run.id, 'GET /minutes/:recordId/text', { recordId })?.body.code ?? null
    expect(minutes(pinned)).toBeNull()
    expect(minutes(other)).toBe('NOT_IN_STEP')
    // Its tools' routes as a timed step's.
    expect(services.aiRuns.routeRefusal(alice(), run.id, 'POST /query', {})).toBeNull()
    expect(services.aiRuns.routeRefusal(alice(), run.id, 'GET /approvals', {})?.body.code).toBe('NOT_IN_STEP')
    // Of the writes what it declares, no connector operation, no connector role.
    const write = async (w: Json) => (await services.pluginRunGate.runWriteRefusal(alice(), { runId: run.id, conversationId: 'conv-sv-1' }, w))?.body.code ?? null
    expect([await write({ kind: 'create', type: 'task' }), await write({ kind: 'create', type: 'decision' })]).toEqual([null, 'NOT_IN_STEP'])
    expect([await write({ kind: 'action', type: 'deal', action: 'win' }), await write({ kind: 'own-gate' })]).toEqual(['NOT_IN_STEP', 'NOT_IN_STEP'])
    expect(await services.pluginRunGate.allowsConnectorRole(alice(), run.id, 'mail.read')).toBe(false)
  })

  it('stops while its plugin is off — no claim, no call, no renew, nothing stored — and goes on once it is on again', async () => {
    const state = () => db.prepare('SELECT state, outcome_code FROM ai_job_occurrences WHERE id = ?').get(occId) as Json
    const claimAgain = () => call(ALICE, 'POST', '/job-run-claims', { occurrenceId: occId, deviceId: 'device-sv-0002', conversationId: 'conv-sv-2', checks: ['plugin_step', 'plugin_step_event'], kinds: ['time', 'event'] })
    expect((await call('sv-owner', 'PUT', '/plugins/sample-sales/enabled', { enabled: false })).status).toBe(200)
    expect((await claimAgain()).body.code).toBe('JOB_STEP_UNAVAILABLE')
    expect(services.aiRuns.routeRefusal(alice(), run.id, 'POST /query', {})?.body.code).toBe('NOT_IN_STEP')
    const renewed = services.aiRuns.renew(alice(), run.id, { generation: run.generation })
    expect(renewed.ok ? null : renewed.body.code).toBe('JOB_STEP_UNAVAILABLE')
    expect(state()).toEqual({ state: 'running', outcome_code: null })
    expect((await call('sv-owner', 'PUT', '/plugins/sample-sales/enabled', { enabled: true })).status).toBe(200)
    expect(services.aiRuns.routeRefusal(alice(), run.id, 'POST /query', {})).toBeNull()
  })

  it('may finish with nothing to do (what it wrote went through its step\'s gate)', () => {
    const finished = services.aiRuns.finish(alice(), run.id, { generation: run.generation, outcome: 'done', jobResult: 'nothing' })
    expect(finished.ok, JSON.stringify(finished)).toBe(true)
    expect((db.prepare('SELECT state FROM ai_job_occurrences WHERE id = ?').get(occId) as Json).state).toBe('nothing')
  })
})
