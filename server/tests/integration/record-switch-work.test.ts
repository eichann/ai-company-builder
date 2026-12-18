/**
 * Integration test: automatic work and a member's 「使う記録」 (owner decision 2026-12-17, F20; tasks.md "Each member's
 * record switches" → "Automatic work"), over the composed services.
 *
 * Every automatic path that makes or acts on a record for a member (`AUTOMATIC_WORK_PATHS`, one key each — a new path
 * fails the type check here until it has its scenario) is walked three ways: the member's switch on → it runs; off → it
 * stops; off with the work marked required by the company → it runs (a built-in step can never be required, so it stays
 * stopped). Two paths need a fixture of their own and are walked in their files (named below).
 *
 * Also: the admin's list and mark (owner / admin only, only this company's work, unmarking always), and the member's
 * note (`requiredRuns`) — only while the switch is off and required work runs for them, never a name.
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
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import type { AutomaticWorkPath } from '../../src/services/record-switch-work'
import { REQUIRED_WORK_NOTE, type RequiredWorkKind } from '../../../shared/core/record-switches'
import { companyUnlessSaid } from '../helpers/company-place'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })

const app = new Hono()
app.route('/api/companies', companiesRoute)
app.route('/api/companies/:companyId', jobsRoute)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const MINUTE = 60_000
const READS_3 = [1, 2, 3]
let CO = ''
let OTHER = ''

async function call(user: string, method: string, path: string, body?: unknown) {
  currentUser.id = user
  const res = await app.request(path, { method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const as = (user: string, method: string, path: string, body?: unknown) => call(user, method, `/api/companies/${CO}${path}`, body)

const member = (userId: string, role: string, co = CO) => ({ companyId: co, userId, role })
const owner = () => member('rw-owner', 'owner')
const alice = () => member('rw-alice', 'member')
const HUMAN = { kind: 'human' as const }
const companyData = sqliteCompanyData(db)
const ok = <T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}

const setTasks = (value: 'on' | 'off') => ok(services.recordSwitches.setMine(alice(), { switch: 'tasks', value }) as Parameters<typeof ok>[0])
const mark = (kind: RequiredWorkKind, id: string, required = true) => companyData.forCompany(CO).tasks.setRequiredWork(kind, id, required, 'rw-owner', new Date().toISOString())

function publishSkill(): string {
  const current = (db.prepare("SELECT current_version FROM shelf_items WHERE company_id = ? AND name = 'rw-skill'").get(CO) as Json)?.current_version ?? null
  const r = services.skillShelf.publish(owner(), { kind: 'skill', departmentId: null, name: 'rw-skill', files: [{ path: 'SKILL.md', base64: Buffer.from('# 報告\n下書きを作る。').toString('base64') }], expectedVersion: current })
  return ok(r as Parameters<typeof ok>[0] as never as { ok: true; value: Json }).item.id
}

const GRANT_NONE = { tools: [], creates: ['task'], routes: [], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 5, runsPerDay: 1 } }
const MISSED = { policy: 'latest_only', expiresAfterMinutes: 1440 }

/** Made by the owner, approved, accepted by alice (who is responsible). */
async function runnableJob(definition: Json, reads?: number[]): Promise<string> {
  const made = ok(await services.jobs.create(owner(), { definition }, reads))
  ok(await services.jobs.approve(owner(), made.id, { version: 1 }, reads))
  ok(await services.jobs.accept(alice(), made.id, { version: 1 }, reads, true))
  return made.id
}
let slot = 0
function dueOccurrence(job: string): string {
  const id = `occ.${(++slot).toString(16).padStart(32, '0')}`
  const now = Date.now()
  db.prepare(`INSERT INTO ai_job_occurrences (company_id, id, job_id, job_version, due_slot, time_zone, due_at, expires_at, state, created_at, updated_at)
    VALUES (?, ?, ?, 1, ?, 'Asia/Tokyo', ?, ?, 'due', ?, ?)`).run(CO, id, job, `2026-12-${String(1 + (slot % 27)).padStart(2, '0')}T09:${String(slot % 60).padStart(2, '0')}`,
    new Date(now - MINUTE).toISOString(), new Date(now + 24 * 60 * MINUTE).toISOString(), new Date(now).toISOString(), new Date(now).toISOString())
  return id
}
const occOf = (id: string) => db.prepare('SELECT state, outcome_code FROM ai_job_occurrences WHERE company_id = ? AND id = ?').get(CO, id) as Json
const occurrenceNotices = () => (db.prepare("SELECT kind FROM notifications WHERE company_id = ? AND kind IN ('job_skipped', 'job_failed', 'job_expired')").all(CO) as Json[])
const versionOf = (id: string) => (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).version

/** An AI run of alice's on `step`, as an AI turn's claim leaves it. */
function aiRun(step: string): string {
  const id = `run-rw-${++slot}`
  const now = new Date().toISOString()
  db.pragma('foreign_keys = OFF')
  try {
    companyData.forCompany(CO).aiRuns.insert({
      id, subject: { kind: 'record', id: `task-none-${slot}` }, step, userId: 'rw-alice', state: 'running', generation: 1, deviceId: 'device-rw-0001', conversationId: `conv-${id}`,
      claimExpiresAt: new Date(Date.now() + 10 * MINUTE).toISOString(), failureClass: null, failureCode: null, retryAt: null, attempts: 0, pluginVersion: null, stepsVersion: null, procedure: null, createdAt: now, updatedAt: now, closedAt: null,
    })
  } finally { db.pragma('foreign_keys = ON') }
  return id
}
const aiCreates = (runId: string) => services.recordEngine.createByAi(alice(), { kind: 'ai', source: 'claude-code', conversationId: 'conv-rw', runId }, { type: 'task', title: '次の一手', fields: { assignee: 'rw-alice' } }) as Json

const toldToHoldBack = (runId: string) => (ok(services.records.types(alice(), runId)).onlyWhenAsked ?? []).includes('tasks')

/** One automatic path: what the company would mark (null: built in, never required), and one attempt — did it run? */
interface Scenario { prepare(): Promise<{ work: { kind: RequiredWorkKind; id: string } | null; attempt(): Promise<boolean> }> }

const SCENARIOS: Record<AutomaticWorkPath, Scenario | { walkedIn: string }> = {
  'built-in-run-create': {
    async prepare() {
      const run = aiRun('minutes-reading')
      return {
        work: null,
        async attempt() {
          const r = aiCreates(run)
          // What the run's AI is told agrees: held back exactly when the server would refuse (records/tools.ts).
          expect(toldToHoldBack(run)).toBe(!r.ok)
          if (r.ok) return true
          expect(r.body.code).toBe('RECORD_SWITCH_OFF')
          return false
        },
      }
    },
  },
  'plugin-step-run-create': {
    async prepare() {
      const run = aiRun('rw-sales__follow_up')
      return {
        work: { kind: 'plugin-step', id: 'rw-sales__follow_up' },
        async attempt() {
          const r = aiCreates(run)
          // What the run's AI is told agrees: held back exactly when the server would refuse (records/tools.ts).
          expect(toldToHoldBack(run)).toBe(!r.ok)
          if (r.ok) return true
          expect(r.body.code).toBe('RECORD_SWITCH_OFF')
          return false
        },
      }
    },
  },
  'plugin-step-turn': { walkedIn: 'plugin-steps.test.ts 「使う記録」 (F20)' },
  'job-server-task': {
    async prepare() {
      const job = await runnableJob({
        schema: 1, name: '週の報告', actingUser: 'rw-alice', trigger: { every: 'day', at: '09:00', businessDaysOnly: false }, check: { kind: 'none' },
        run: { kind: 'operation', operation: 'create_task', title: '週の報告を書く', dueBusinessDays: 1 }, placement: 'e', missed: MISSED, grant: GRANT_NONE,
      })
      return {
        work: { kind: 'job', id: job },
        async attempt() {
          const occ = dueOccurrence(job)
          const state = services.jobOccurrences.runOccurrence(CO, occ)
          if (state === 'done') return true
          // Skipped and told to nobody: the member chose it.
          expect(occOf(occ)).toEqual({ state: 'skipped', outcome_code: 'RECORD_SWITCH_OFF' })
          expect(occurrenceNotices()).toEqual([])
          return false
        },
      }
    },
  },
  'job-pc-claim': {
    async prepare() {
      const item = publishSkill()
      const job = await runnableJob({
        schema: 1, name: '面談報告書の下書き', actingUser: 'rw-alice', trigger: { every: 'day', at: '09:00', businessDaysOnly: false },
        check: { kind: 'new_files', path: '人事部' }, run: { kind: 'procedure', procedure: { source: 'shelf_skill', item } }, placement: 'a', missed: MISSED,
        grant: { tools: ['files_read', 'records'], creates: ['task'], routes: ['GET /item/:recordId'], reads: { paths: ['人事部'], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 30, runsPerDay: 1 } },
      })
      return {
        work: { kind: 'job', id: job },
        async attempt() {
          const occ = dueOccurrence(job)
          const listed = (await as('rw-alice', 'GET', '/me/job-turns')).body.data.turns.some((t: Json) => t.occurrenceId === occ)
          const r = await as('rw-alice', 'POST', '/job-run-claims', { occurrenceId: occ, deviceId: `device-rw-${slot}`, conversationId: `conv-rw-${slot}`, checks: ['new_files', 'new_meetings'] })
          if (r.status === 201) { expect(listed).toBe(true); return true }
          expect(r).toMatchObject({ status: 409, body: { code: 'JOB_RECORD_SWITCH_OFF' } })
          expect(occOf(occ)).toEqual({ state: 'skipped', outcome_code: 'RECORD_SWITCH_OFF' })
          expect(occurrenceNotices()).toEqual([])
          return false
        },
      }
    },
  },
  'job-pc-event': {
    async prepare() {
      const item = publishSkill()
      const start = ok(services.recordEngine.create(alice(), HUMAN, companyUnlessSaid({ type: 'task', title: '面談の準備', fields: { assignee: 'rw-alice' } })) as Parameters<typeof ok>[0] as never as { ok: true; value: Json }).record.id
      const job = await runnableJob({
        schema: 3, name: '面談のあとの報告書', actingUser: 'rw-alice',
        trigger: { kind: 'record', type: 'task', event: 'state', to: 'done', assignee: 'responsible', startRecord: start, followMadeTask: false },
        check: { kind: 'source_record', doneMark: 'none' }, run: { kind: 'procedure', procedure: { source: 'shelf_skill', item } }, placement: 'a', missed: MISSED,
        grant: { tools: ['records'], creates: ['task'], routes: ['GET /item/:recordId'], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 30, runsPerDay: 5 } },
      }, READS_3)
      return {
        work: { kind: 'job', id: job },
        async attempt() {
          ok(await services.recordEngine.act(alice(), HUMAN, start, 'complete', { expectedVersion: versionOf(start) }) as Parameters<typeof ok>[0])
          services.jobOccurrences.makeOccurrences(CO)
          const occ = (db.prepare('SELECT id FROM ai_job_occurrences WHERE company_id = ? AND job_id = ?').get(CO, job) as Json).id
          const r = await as('rw-alice', 'POST', '/job-run-claims', { occurrenceId: occ, deviceId: 'device-rw-ev', conversationId: 'conv-rw-ev', checks: ['source_record'], kinds: ['event'] })
          if (r.status === 201) return true
          // The clock's look at a waiting one ends it first (its conditions, as an absence); a claim then finds it gone.
          expect(r).toMatchObject({ status: 409, body: { code: 'JOB_TURN_GONE' } })
          expect(occOf(occ)).toEqual({ state: 'skipped', outcome_code: 'RECORD_SWITCH_OFF' })
          // No occurrence notice; the watch's chain stops once and its responsible person is told (as for an absence).
          expect(occurrenceNotices()).toEqual([])
          expect(db.prepare("SELECT user_id FROM notifications WHERE company_id = ? AND kind = 'job_chain_stopped'").all(CO)).toContainEqual({ user_id: 'rw-alice' })
          return false
        },
      }
    },
  },
  'job-set-watch-meeting': { walkedIn: 'job-set-watch-scan.test.ts 「the responsible person\'s own 会議 off」' },
}

beforeAll(async () => {
  initDatabase()
  process.env.OPERATOR_USER_IDS = 'rw-owner'
  const a = await call('rw-owner', 'POST', '/api/companies', { name: 'Record Switch Work Co', folderKind: 'none' })
  expect(a.status).toBe(201)
  CO = a.body.data.id
  const b = await call('rw-owner', 'POST', '/api/companies', { name: 'Other Switch Co', folderKind: 'none' })
  OTHER = b.body.data.id
  const at = new Date().toISOString()
  for (const co of [CO, OTHER]) {
    for (const [user, role] of [['rw-alice', 'member'], ['rw-admin', 'admin']]) {
      db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${co}-${user}`, user, co, role, at, at)
    }
  }
})

beforeEach(() => {
  for (const t of ['ai_job_occurrences', 'ai_job_event_cursors', 'ai_job_event_gaps', 'ai_job_versions', 'ai_jobs', 'notifications', 'required_work', 'member_record_switches']) db.prepare(`DELETE FROM ${t}`).run()
  db.prepare("DELETE FROM ai_runs WHERE subject_kind = 'occurrence'").run()
})

describe('every automatic path stops with the member\'s switch, unless the company requires it', () => {
  for (const [path, scenario] of Object.entries(SCENARIOS) as Array<[AutomaticWorkPath, Scenario | { walkedIn: string }]>) {
    if ('walkedIn' in scenario) {
      it.skip(`${path}: walked in ${scenario.walkedIn}`, () => {})
      continue
    }
    it(`${path}: on → runs; off → stops; off and required → ${path === 'built-in-run-create' ? 'still stops (never required)' : 'runs'}`, async () => {
      expect(await (await scenario.prepare()).attempt()).toBe(true)
      setTasks('off')
      try {
        expect(await (await scenario.prepare()).attempt()).toBe(false)
        const { work, attempt } = await scenario.prepare()
        if (work) mark(work.kind, work.id)
        else for (const kind of ['job', 'plugin-step'] as const) mark(kind, 'minutes-reading')
        expect(await attempt()).toBe(work !== null)
        // Another work's mark does not reach it.
        if (work) {
          mark(work.kind, work.id, false)
          mark(work.kind, `${work.id}-other`)
          expect(await (await scenario.prepare()).attempt()).toBe(false)
        }
      } finally { setTasks('on') }
    })
  }
})

describe('the company\'s marks (GET|PUT /required-work)', () => {
  it('owners and admins list this company\'s work and mark it; a member is refused; another company\'s job is not found', async () => {
    const job = await runnableJob({
      schema: 1, name: '週の報告', actingUser: 'rw-alice', trigger: { every: 'day', at: '09:00', businessDaysOnly: false }, check: { kind: 'none' },
      run: { kind: 'operation', operation: 'create_task', title: '週の報告を書く', dueBusinessDays: 1 }, placement: 'e', missed: MISSED, grant: GRANT_NONE,
    })
    expect((services.recordSwitchWork.list(owner()) as Json).value.work).toEqual([{ kind: 'job', id: job, name: '週の報告', required: false }])
    expect(services.recordSwitchWork.list(alice())).toMatchObject({ ok: false, kind: 'forbidden' })
    expect(services.recordSwitchWork.set(alice(), { kind: 'job', id: job, required: true })).toMatchObject({ ok: false, kind: 'forbidden' })
    expect(services.recordSwitchWork.set(owner(), { kind: 'job', id: job })).toMatchObject({ ok: false, kind: 'bad-request' })
    expect(services.recordSwitchWork.set(owner(), { kind: 'schedule', id: job, required: true })).toMatchObject({ ok: false, kind: 'bad-request' })
    const set = services.recordSwitchWork.set(member('rw-admin', 'admin'), { kind: 'job', id: job, required: true }) as Json
    expect(set.value.work).toEqual([{ kind: 'job', id: job, name: '週の報告', required: true }])
    // Another company's job, or a step of a plugin that is not on: not found, nothing written.
    expect(services.recordSwitchWork.set(member('rw-owner', 'owner', OTHER), { kind: 'job', id: job, required: true })).toMatchObject({ ok: false, kind: 'not-found', body: { code: 'REQUIRED_WORK_NOT_FOUND' } })
    expect(services.recordSwitchWork.set(owner(), { kind: 'plugin-step', id: 'nothing__here', required: true })).toMatchObject({ ok: false, kind: 'not-found' })
    expect(companyData.forCompany(OTHER).tasks.requiredWork()).toEqual([])
    // Unmarking always works.
    expect((services.recordSwitchWork.set(owner(), { kind: 'job', id: job, required: false }) as Json).value.work[0].required).toBe(false)
  })
})

describe('the member\'s note (requiredRuns)', () => {
  it('only while the switch is off and a required job of theirs runs; never a name', async () => {
    const job = await runnableJob({
      schema: 1, name: '週の報告', actingUser: 'rw-alice', trigger: { every: 'day', at: '09:00', businessDaysOnly: false }, check: { kind: 'none' },
      run: { kind: 'operation', operation: 'create_task', title: '週の報告を書く', dueBusinessDays: 1 }, placement: 'e', missed: MISSED, grant: GRANT_NONE,
    })
    const tasks = () => (services.recordSwitches.mine(alice()) as Json).switches.tasks
    mark('job', job)
    expect(tasks().requiredRuns).toBeUndefined()
    setTasks('off')
    try {
      expect(tasks().requiredRuns).toBe(true)
      expect(JSON.stringify(services.recordSwitches.mine(alice()))).not.toContain('週の報告')
      // Another switch has no required work of hers: no note.
      expect((services.recordSwitches.mine(alice()) as Json).switches.meetings.requiredRuns).toBeUndefined()
      // The admin's own switch: the job is not theirs.
      ok(services.recordSwitches.setMine(member('rw-admin', 'admin'), { switch: 'tasks', value: 'off' }) as Parameters<typeof ok>[0])
      expect((services.recordSwitches.mine(member('rw-admin', 'admin')) as Json).switches.tasks.requiredRuns).toBeUndefined()
      // A paused job does not run: no note.
      ok(services.jobs.pause(owner(), job) as Parameters<typeof ok>[0])
      expect(tasks().requiredRuns).toBeUndefined()
      mark('job', job, false)
      expect(tasks().requiredRuns).toBeUndefined()
    } finally { setTasks('on') }
    expect(REQUIRED_WORK_NOTE).toBe('会社が必須にしている仕事なので、オフでも動いています')
  })
})
