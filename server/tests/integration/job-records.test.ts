/**
 * Integration Test: a scheduled job that makes a business plugin's record (schema 7, きっかけ ③a). No AI runs here.
 *
 * Guards (each mutation-checked):
 * - the record is made as the job's responsible person — the record engine's own create: they are its assignee, the ledger
 *   names them as the person who made it, with the occurrence's run (so it is never an event) and the job's note;
 * - only while they could make it themselves now: a place they no longer read, or a type whose business plugin is not running,
 *   makes nothing (the occurrence is left for a person, `RECORD_NOT_CREATED`, or held when their rights changed);
 * - one occurrence, one record: running it again makes no second one;
 * - its approval and acceptance are refused while the type is not a running plugin's, or cannot carry its assignee.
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

import { db, initDatabase } from '../../src/db'
import { services } from '../../src/composition'
import { createJobService, type JobService } from '../../src/services/jobs'
import { createJobOccurrences, type JobOccurrences } from '../../src/services/job-occurrences'
import { JOB_RECORD_NOTE } from '../../src/services/job-records'
import { createServiceRecordWriter } from '../../src/services/record-engine'
import { applyRecordChanges } from '../../src/services/record-index'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { randomIds } from '../../src/adapters/system'
import { JOB_SCHEMAS, ledgerRowIsEvent } from '../../../shared/core/jobs'

const CO = 'jrec-co'
const TS = '2026-11-01T00:00:00.000Z'
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

const jst = (local: string) => Date.parse(`${local}:00+09:00`)
let nowMs = jst('2026-11-13T10:00')
const clock = { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs }
const companyData = sqliteCompanyData(db)
const memberships = sqliteMembershipRepository(db)
const transactions = sqliteTransactions(db)
const roleOf = (co: string, user: string) => memberships.roleOf(co, user)
const READS = [...JOB_SCHEMAS]

/** Whether the type's business plugin runs now (the plugin service's `typeRunning`, stood in). */
let running = true
const jobRecords = {
  memberOf: (co: string, user: string) => { const role = roleOf(co, user); return role ? { companyId: co, userId: user, role } : null },
  typeRunning: () => running,
  create: (...a: Parameters<typeof services.recordEngine.create>) => services.recordEngine.create(...a),
}
const jobService: JobService = createJobService({
  companyData, memberships, transactions, clock, ids: randomIds,
  skillTree: async () => null, hasCompanyFolder: () => true, noticesChanged: () => {},
  occurrenceHolds: { holdDue: (co, job, code) => occ.holdDue(co, job, code), holdPassedSlot: (co, job, code) => occ.holdPassedSlot(co, job, code) },
  typeRunning: () => running,
})
const writer = createServiceRecordWriter({
  companyData, transactions, clock, ids: randomIds, featureOff: () => false,
  isMember: (co, user) => roleOf(co, user) !== null, roleOf, notify: () => {},
})
let occ: JobOccurrences
const occurrencesService = () => createJobOccurrences({
  companyData, transactions, clock, ids: randomIds, timeZoneOf: () => 'Asia/Tokyo', holidaysOf: () => [], roleOf, jobs: jobService,
  writer, noticesChanged: () => {}, jobRecords,
})

const owner = { companyId: CO, userId: 'u-owner', role: 'owner' }
const alice = { companyId: CO, userId: 'u-alice', role: 'member' }

const REPORT_TYPE = `---
label: 週次の報告
version: 1
storage: server
fields:
  assignee: { label: 担当, kind: person, source: server }
  due:      { label: 期限, kind: date, source: server }
  memo:     { label: メモ, kind: text, source: server }
states: [open, done]
initial: open
actions:
  write: { label: メモを書く, who: [anyone], args: { memo: text } }
---
`

/** Every Monday at 09:00: a weekly report for alice in 営業部, due two business days later. */
function weeklyReport(overrides: Record<string, unknown> = {}) {
  return {
    schema: 7, name: '週次の報告の枠', actingUser: 'u-alice',
    trigger: { every: 'week', weekday: 'mon', at: '09:00', businessDaysBefore: 0 },
    check: { kind: 'none' },
    run: { kind: 'operation', operation: 'create_record', type: 'weekly_report', folder: '営業部', title: '週次の報告', dueBusinessDays: 2 },
    placement: 'e',
    missed: { policy: 'latest_only', expiresAfterMinutes: 1440 },
    grant: { tools: [], creates: ['weekly_report'], routes: [], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 5, runsPerDay: 1 } },
    ...overrides,
  }
}

async function runnableJob(definition: Json = weeklyReport()): Promise<string> {
  const made = await jobService.create(owner, { definition }, READS)
  if (!made.ok) throw new Error(JSON.stringify(made.body))
  const approved = await jobService.approve(owner, made.value.id, { version: 1 }, READS)
  if (!approved.ok) throw new Error(JSON.stringify(approved.body))
  const accepted = await jobService.accept(alice, made.value.id, { version: 1 }, READS, true)
  if (!accepted.ok) throw new Error(JSON.stringify(accepted.body))
  return made.value.id
}

const occurrencesOf = (jobId: string) => db.prepare('SELECT id, state, outcome_code, run_id FROM ai_job_occurrences WHERE company_id = ? AND job_id = ?').all(CO, jobId) as Json[]
const reportsOf = () => db.prepare("SELECT id FROM records WHERE company_id = ? AND type = 'weekly_report'").all(CO) as Json[]
const runsOf = () => db.prepare("SELECT id FROM ai_runs WHERE company_id = ? AND subject_kind = 'occurrence'").all(CO) as Json[]

/** Monday 09:00 comes: one occurrence, run by the server. */
function monday(): Json {
  nowMs = jst('2026-11-16T09:02')
  occ.makeOccurrences(CO)
  return occ.runDue(CO)
}

beforeAll(async () => {
  initDatabase()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'u-owner', TS, TS)
  db.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('jrec-root', ?, '', 'company', ?)").run(CO, TS)
  db.prepare("INSERT INTO scope_rules (id, company_id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('jrec-root-r', ?, 'jrec-root', 'everyone', NULL, 1, 1, ?)").run(CO, TS)
  for (const [user, role] of [['u-owner', 'owner'], ['u-alice', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${user}`, user, CO, role, TS, TS)
  }
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, TS, 'u-owner')
  await services.records.refreshIndex(owner)
  const handle = companyData.forCompany(CO)
  transactions.run(() => applyRecordChanges(handle.records, {
    repoKey: 'company', scopeId: null, prefix: '', full: false, tip: 'a'.repeat(40), at: TS,
    scopes: handle.scopes.listWithRules(), changes: [
      { path: '.acb/types/weekly_report.md', text: REPORT_TYPE },
      { path: '.acb/types/plain_note.md', text: REPORT_TYPE.replace('label: 週次の報告', 'label: メモ').replace(/  assignee:.*\n  due:.*\n/, '') },
    ],
  }))
})

beforeEach(() => {
  for (const t of ['ai_job_occurrences', 'ai_job_versions', 'ai_jobs', 'notifications']) db.prepare(`DELETE FROM ${t}`).run()
  db.prepare("DELETE FROM ai_runs WHERE subject_kind = 'occurrence'").run()
  db.prepare("DELETE FROM record_state WHERE record_id IN (SELECT id FROM records WHERE type = 'weekly_report')").run()
  db.prepare("DELETE FROM records WHERE type = 'weekly_report'").run()
  db.prepare("DELETE FROM scopes WHERE company_id = ? AND id != 'jrec-root'").run(CO)
  running = true
  nowMs = jst('2026-11-13T10:00')
  occ = occurrencesService()
})

describe('a job that makes a business plugin\'s record (schema 7)', () => {
  it('is made as the responsible person: their assignee, their name in its history, with the run — never an event', async () => {
    const job = await runnableJob()
    expect(monday()).toBe(1)
    const [o] = occurrencesOf(job)
    expect(o).toMatchObject({ state: 'done', outcome_code: null })
    const [r] = reportsOf()
    expect(r.id).toBe(`weekly_report-${o.id.slice(4)}`)
    const view = services.records.detailNow(alice, r.id)
    expect(view.ok && view.value.record).toMatchObject({ type: 'weekly_report', title: '週次の報告', fields: { assignee: 'u-alice', due: '2026-11-18' } })
    expect(db.prepare('SELECT folder FROM records WHERE company_id = ? AND id = ?').get(CO, r.id)).toEqual({ folder: '営業部' })
    // Read back as stored: the ledger row of its making.
    const [made] = companyData.forCompany(CO).records.ledger(r.id)
    expect(made).toMatchObject({ actorId: 'u-alice', actorKind: 'human', actorSource: '定期の仕事', runId: o.run_id, note: JOB_RECORD_NOTE })
    expect(ledgerRowIsEvent({ origin: made.origin ?? null, runId: made.runId ?? null, actorKind: made.actorKind, via: made.via ?? null })).toBe(false)
  })

  it('one occurrence, one record: running it again makes no second one', async () => {
    const job = await runnableJob()
    monday()
    expect(occ.runDue(CO)).toBe(0)
    expect(occurrencesService().runDue(CO)).toBe(0)
    const [o] = occurrencesOf(job)
    expect(occ.runOccurrence(CO, o.id)).not.toBe('done')
    expect(reportsOf()).toHaveLength(1)
    expect(runsOf()).toHaveLength(1)
  })

  it('nothing is made while the type\'s business plugin is not running: left for a person, no run kept', async () => {
    const job = await runnableJob()
    running = false
    expect(monday()).toBe(0)
    expect(occurrencesOf(job)).toEqual([expect.objectContaining({ state: 'needs_person', outcome_code: 'RECORD_NOT_CREATED', run_id: null })])
    expect(reportsOf()).toEqual([])
    expect(runsOf()).toEqual([])
  })

  it('nothing is made in a place the responsible person no longer reads', async () => {
    const job = await runnableJob()
    // 営業部 becomes a private folder alice does not read.
    db.prepare("INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES ('jrec-sales', ?, '営業部', 'folder', 'jrec-sales-repo', ?)").run(CO, TS)
    db.prepare("INSERT INTO scope_rules (id, company_id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('jrec-sales-r', ?, 'jrec-sales', 'user', 'u-owner', 1, 1, ?)").run(CO, TS)
    expect(monday()).toBe(0)
    expect(occurrencesOf(job).every(o => o.state !== 'done')).toBe(true)
    expect(reportsOf()).toEqual([])
    expect(runsOf()).toEqual([])
  })

  it('its approval and acceptance wait for a running plugin\'s type that can carry the assignee', async () => {
    running = false
    const made = await jobService.create(owner, { definition: weeklyReport() }, READS)
    expect(made.ok).toBe(true)
    if (!made.ok) return
    expect(await jobService.approve(owner, made.value.id, { version: 1 }, READS)).toMatchObject({ ok: false, body: { code: 'JOB_RECORD_TYPE_NOT_READY' } })
    running = true
    expect((await jobService.approve(owner, made.value.id, { version: 1 }, READS)).ok).toBe(true)
    running = false
    expect(await jobService.accept(alice, made.value.id, { version: 1 }, READS, true)).toMatchObject({ ok: false, body: { code: 'JOB_RECORD_TYPE_NOT_READY' } })
    running = true
    // A type with no person field to carry the responsible person: never approved, even while its plugin runs.
    const def = weeklyReport({ run: { kind: 'operation', operation: 'create_record', type: 'plain_note', folder: '営業部', title: 'メモ', dueBusinessDays: null }, grant: { ...weeklyReport().grant, creates: ['plain_note'] } })
    const plain = await jobService.create(owner, { definition: def }, READS)
    expect(plain.ok).toBe(true)
    if (!plain.ok) return
    expect(await jobService.approve(owner, plain.value.id, { version: 1 }, READS)).toMatchObject({ ok: false, body: { code: 'JOB_RECORD_TYPE_NOT_READY' } })
  })
})
