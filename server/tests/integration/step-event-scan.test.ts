/**
 * Integration Test: a business plugin's step started by a meeting's minutes (schema 7 `step_event`, design memo 「when 2b」 §14 /
 * §15). The AI never runs: the meeting's reading is written as the AI's, the clock's scan is called, and the server's rules are
 * what is tested (the app's side and the plugin's declaration come with 2c-2 / the rest of 2c-1).
 *
 * Guards (each mutation-checked):
 * - the scan: a first reading after the acceptance, of a meeting the responsible person reads, linked to exactly one open record
 *   of the step's type they read too, makes one occurrence pinning that record and the meeting; a second pass makes nothing more;
 * - more than one such record: an occurrence written skipped `STEP_ABOUT_UNCLEAR`, told once to the responsible person alone;
 * - none yet (or only a closed one): nothing written, nobody told — it waits for the person's まとまり answer (owner decision
 *   2026-12-23); that answer after the reading starts it, at most once per meeting (relinked, or two answers before a scan);
 *   an answer for a meeting read before the acceptance starts nothing;
 * - a meeting they do not read: nothing made, nobody told; a record they do not read: nothing made;
 * - the step unable to run now (`timedSteps.stepNow`): nothing made; a reading before the acceptance: nothing made;
 * - the day's limit: nothing beyond it, its one notice;
 * - who sees its occurrence: whoever reads the meeting and the record (not only the meeting's people);
 * - whether it may still act: the meeting still linked to exactly that open record.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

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
import { recordsRoute } from '../../src/routes/records'
import { services } from '../../src/composition'
import { createJobService } from '../../src/services/jobs'
import { createJobEvents, eventShown } from '../../src/services/job-events'
import { jobOccurrenceText } from '../../src/services/notifications'
import { stepEventCondition, type StepEventDefinition } from '../../src/services/job-step-events'
import { createServiceRecordWriter } from '../../src/services/record-engine'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { randomIds } from '../../src/adapters/system'
import { hashCanonical } from '../../src/lib/content-hash'
import { canonicalJson } from '../../../shared/core/fixed-content'
import { parseJobDefinition, storedJobDefinition, type JobDefinition } from '../../../shared/core/jobs'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })

const app = new Hono()
app.route('/api/companies', companiesRoute)
app.route('/api/companies/:companyId', recordsRoute)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const READS = [1, 2, 3, 4, 5, 6, 7]
const ALICE = 'se-alice'
const BOB = 'se-bob'
let CO = ''

const member = (userId: string, role: string) => ({ companyId: CO, userId, role })
const alice = () => member(ALICE, 'member')
const AI = { kind: 'ai' as const, source: 'claude' }
const companyData = sqliteCompanyData(db)
const roleOf = (co: string, user: string) => sqliteMembershipRepository(db).roleOf(co, user)
const clock = { now: () => new Date().toISOString(), nowMs: () => Date.now() }
const jobs = createJobService({
  companyData, memberships: sqliteMembershipRepository(db), transactions: sqliteTransactions(db), clock, ids: randomIds,
  skillTree: async () => null, hasCompanyFolder: () => true,
})
const writer = createServiceRecordWriter({
  companyData, transactions: sqliteTransactions(db), clock, ids: randomIds,
  isMember: (co, user) => roleOf(co, user) !== null, roleOf, notify: () => {}, recordChanged: () => {},
})
const step = { on: true }
const events = createJobEvents({
  transactions: sqliteTransactions(db), clock, ids: randomIds, roleOf, timeZoneOf: () => 'Asia/Tokyo',
  timedSteps: { stepNow: () => (step.on ? {} : null) },
})
const tick = () => events.scan(companyData.forCompany(CO), false, new Set())
const ok = <T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}

function stepEvent(runsPerDay = 10): JobDefinition {
  const parsed = parseJobDefinition({
    schema: 7, name: '打ち合わせの反映', actingUser: ALICE, trigger: { kind: 'step_event', event: 'minutes_read', about: 'project' },
    check: { kind: 'plugin_step' },
    run: { kind: 'plugin_step', plugin: 'sample-sales', step: 'reflect', procedure: { source: 'plugin', fingerprint: 'e'.repeat(64) }, tools: ['records'], actions: [], creates: ['task'] },
    placement: 'a', missed: { policy: 'latest_only', expiresAfterMinutes: 1440 },
    grant: { tools: [], creates: [], routes: [], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 30, runsPerDay } },
  })
  if (!parsed.ok) throw new Error(parsed.problems.join(','))
  return parsed.definition
}
/** Chosen by the owner (the server's own approval of a step's job) and accepted by alice: its cursor and boundary at now. */
async function running(runsPerDay = 10): Promise<string> {
  const id = ok(jobs.saveStepJob(CO, 'se-owner', { pluginId: 'sample-sales', step: `reflect${runsPerDay}` }, stepEvent(runsPerDay), () => true)).jobId
  ok(await jobs.accept(alice(), id, { version: 1 }, READS, true))
  return id
}

const versionOf = (id: string) => (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).version
/** A まとまり (the core プロジェクト) made by the first of `readers`, shown to that list. */
async function project(readers: string[] = [ALICE, BOB], folder?: string): Promise<string> {
  currentUser.id = folder ? 'se-owner' : readers[0]
  const place = folder ? { folder } : { members: readers }
  const res = await app.request(`/api/companies/${CO}/records/item`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'project', title: 'A社の導入', ...place }) })
  const body = await res.json() as Json
  if (res.status !== 201) throw new Error(JSON.stringify(body))
  return body.data.record.id
}
function meeting(links: string[], readers: string[] = [ALICE, BOB], folder?: string): string {
  const made = writer.create(CO, {
    type: 'meeting', title: 'A社 定例', state: 'received', ...(folder ? { folder } : { members: readers }), ...(links.length ? { links: { bundle: links } } : {}),
    fields: { assignee: readers[0], attendees: JSON.stringify([readers[0]]), external_count: 1, meeting_at: new Date().toISOString() },
    actor: { id: 'google', kind: 'external', source: 'google' }, quiet: true,
  } as Json)
  if (!made.ok) throw new Error(made.reason)
  return made.record.id
}
/** The AI of `by` reads it (start, finish) in their consultation. */
async function read(meetingId: string, by = alice()): Promise<void> {
  ok(await services.recordEngine.act(by, AI, meetingId, 'start_reading', { expectedVersion: versionOf(meetingId) }))
  ok(await services.recordEngine.act(by, AI, meetingId, 'finish_reading', { expectedVersion: versionOf(meetingId), args: { summary_text: '次は見積もり' } }))
}
/** The person's まとまり answer, as `minutes.linkBundle` writes it: a `link_bundle` row that keeps the meeting's state. */
function answer(meetingId: string, bundleId: string): void {
  const r = writer.transition(CO, {
    recordId: meetingId, action: 'link_bundle', expectedVersion: versionOf(meetingId), to: null,
    links: { bundle: [bundleId], counterpart: [] }, actor: { id: ALICE, kind: 'human' },
  } as Json)
  if (!r.ok) throw new Error(r.reason)
}
const occurrences = (job: string) => db.prepare('SELECT id, state, outcome_code, event_record_id, event_meeting_id, job_id, job_version FROM ai_job_occurrences WHERE company_id = ? AND job_id = ? ORDER BY created_at').all(CO, job) as Json[]
const notices = (kind: string) => db.prepare('SELECT user_id FROM notifications WHERE company_id = ? AND kind = ?').all(CO, kind) as Json[]
const handle = () => companyData.forCompany(CO)

beforeAll(async () => {
  initDatabase()
  process.env.OPERATOR_USER_IDS = 'se-owner'
  currentUser.id = 'se-owner'
  const res = await app.request('/api/companies', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Step Event Co', folderKind: 'none' }) })
  expect(res.status).toBe(201)
  CO = ((await res.json()) as Json).data.id
  const at = new Date().toISOString()
  for (const [user, role] of [[ALICE, 'member'], [BOB, 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${CO}-${user}`, user, CO, role, at, at)
  }
})

beforeEach(() => {
  for (const t of ['ai_job_occurrences', 'ai_job_event_cursors', 'ai_job_event_gaps', 'ai_job_versions', 'ai_jobs', 'notifications', 'ai_job_settings', 'ai_job_step_jobs']) {
    try { db.prepare(`DELETE FROM ${t} WHERE company_id = ?`).run(CO) } catch { /* a table this build does not have */ }
  }
  db.prepare('UPDATE record_settings SET enabled = 1 WHERE company_id = ?').run(CO)
  step.on = true
})

describe('the scan', () => {
  it('a meeting linked to her one open record: one occurrence pinning both; a second pass makes nothing more', async () => {
    const job = await running()
    const p = (await project())
    const m = meeting([p])
    await read(m)
    tick()
    expect(occurrences(job)).toEqual([expect.objectContaining({ state: 'due', outcome_code: null, event_record_id: p, event_meeting_id: m })])
    tick()
    expect(occurrences(job)).toHaveLength(1)
  })

  it('a version whose event this build does not know stands still: a meeting makes nothing of it, and it is read as nothing', async () => {
    const id = await running()
    // What a later build stored before this one ran again: the same shape, another event, approved and accepted.
    const text = canonicalJson({ ...stepEvent(), trigger: { kind: 'step_event', event: 'a_later_event', about: 'project' } })
    db.prepare(`INSERT INTO ai_job_versions (company_id, job_id, version, schema, definition, fingerprint, consent_fingerprint, acting_user_id, created_by, created_at, approved_by, approved_at, accepted_by, accepted_at)
      SELECT company_id, job_id, 2, schema, ?, ?, consent_fingerprint, acting_user_id, created_by, created_at, approved_by, approved_at, accepted_by, accepted_at
      FROM ai_job_versions WHERE company_id = ? AND job_id = ? AND version = 1`).run(text, hashCanonical(text), CO, id)
    db.prepare('UPDATE ai_jobs SET latest_version = 2, approved_version = 2, approved_fingerprint = ? WHERE company_id = ? AND id = ?').run(hashCanonical(text), CO, id)
    await read(meeting([await project()]))
    tick()
    expect(occurrences(id)).toEqual([])
    expect(notices('job_skipped')).toEqual([])
    expect(storedJobDefinition({ schema: 7, definition: text })).toBeNull()
    expect(storedJobDefinition({ schema: 7, definition: canonicalJson({ ...stepEvent(), trigger: { kind: 'a_later_kind' } }) })).toBeNull()
    expect(storedJobDefinition({ schema: 7, definition: canonicalJson(stepEvent()) })).toEqual(stepEvent())
  })

  it('two open ones: written skipped as unclear and told once to her alone', async () => {
    const job = await running()
    const m = meeting([(await project()), (await project())])
    await read(m)
    tick()
    tick()
    expect(occurrences(job).map(o => [o.state, o.outcome_code, o.event_record_id])).toEqual([['skipped', 'STEP_ABOUT_UNCLEAR', m]])
    expect(notices('job_skipped')).toEqual([{ user_id: ALICE }])
    // Answered afterwards: still once per meeting.
    answer(m, (await project()))
    tick()
    expect(occurrences(job)).toHaveLength(1)
    // Said in its own words, not as an absence.
    expect(jobOccurrenceText('job_skipped', { name: '打ち合わせの反映', dueSlot: '2026-12-23T10:00', outcomeCode: 'STEP_ABOUT_UNCLEAR' })).toMatch(/1つに決まらなかった/)
  })

  it('none yet, or only a closed one: nothing written, nobody told — it waits', async () => {
    const job = await running()
    const closed = (await project())
    db.prepare("UPDATE record_state SET state = 'done' WHERE company_id = ? AND record_id = ?").run(CO, closed)
    for (const m of [meeting([]), meeting([closed])]) await read(m)
    tick()
    expect(occurrences(job)).toEqual([])
    expect(notices('job_skipped')).toEqual([])
  })

  it('her まとまり answer after the reading starts it once, pinning that record; a later answer makes nothing more', async () => {
    const job = await running()
    const m = meeting([])
    await read(m)
    tick()
    const p = (await project())
    answer(m, p)
    tick()
    expect(occurrences(job)).toEqual([expect.objectContaining({ state: 'due', event_record_id: p, event_meeting_id: m })])
    // Linked to another, or the same again: the step already had its one occurrence for this meeting.
    answer(m, (await project()))
    answer(m, p)
    tick()
    tick()
    expect(occurrences(job)).toHaveLength(1)
  })

  it('two answers before one scan: one occurrence, for the one it is linked to then', async () => {
    const job = await running()
    const m = meeting([])
    await read(m)
    const first = (await project())
    const second = (await project())
    answer(m, first)
    answer(m, second)
    tick()
    expect(occurrences(job).map(o => [o.state, o.event_record_id])).toEqual([['due', second]])
  })

  it('an answer for a meeting read before the acceptance starts nothing', async () => {
    const m = meeting([])
    await read(m)
    const job = await running()
    answer(m, (await project()))
    tick()
    expect(occurrences(job)).toEqual([])
  })

  it('a meeting she does not read: nothing made, nobody told; a record she does not read: nothing made', async () => {
    const job = await running()
    await read(meeting([(await project())], [BOB]), member(BOB, 'member'))
    // Not even that its record was unclear: she is never told of a meeting she does not read.
    await read(meeting([], [BOB]), member(BOB, 'member'))
    await read(meeting([(await project([BOB]))]))
    // One she reads and one hidden from her: not 「unclear」 either — what happens never depends on a hidden record.
    await read(meeting([(await project()), (await project([BOB]))]))
    tick()
    expect(occurrences(job)).toEqual([])
    expect(notices('job_skipped')).toEqual([])
  })

  it('the step unable to run now, or a reading before the acceptance: nothing made', async () => {
    const before = meeting([(await project())])
    await read(before)
    const job = await running()
    step.on = false
    await read(meeting([(await project())]))
    tick()
    expect(occurrences(job)).toEqual([])
    // Read longer ago than its 24 hours (a scan that came late): not made either.
    step.on = true
    const late = meeting([(await project())])
    await read(late)
    db.prepare("UPDATE record_ledger SET at = ? WHERE company_id = ? AND record_id = ? AND to_state = 'read'").run(new Date(Date.now() - 25 * 3_600_000).toISOString(), CO, late)
    tick()
    expect(occurrences(job)).toEqual([])
  })

  it('the day\'s limit: nothing beyond it, and its one notice', async () => {
    const job = await running(1)
    await read(meeting([(await project())]))
    await read(meeting([(await project())]))
    tick()
    expect(occurrences(job)).toHaveLength(1)
    expect(notices('job_day_limit')).toEqual([{ user_id: ALICE }])
    // Its words are read for her (the job's name), as a set watch's.
    expect(services.jobs.dayLimitNotice(alice(), job)).toEqual({ name: '打ち合わせの反映' })
  })
})

describe('its occurrence afterwards', () => {
  it('is seen by whoever reads the meeting and the record — not only the meeting\'s people', async () => {
    const job = await running()
    // In a shared folder: the owner reads the meeting and the record, and is not one of the meeting's people.
    const m = meeting([(await project([], '営業部'))], [ALICE], '営業部')
    await read(m)
    tick()
    const occ = { ...occurrences(job)[0], eventRecordId: occurrences(job)[0].event_record_id, eventMeetingId: m, jobId: job, jobVersion: 1 }
    expect(occ.eventRecordId).not.toBe(m)
    const owner = member('se-owner', 'owner')
    expect(eventShown(handle(), owner, occ)).toBe(true)
    // The job's own list says the same (not only the meeting's people).
    expect(ok(services.jobs.occurrences(owner, job)).occurrences.map((o: Json) => o.id)).toEqual([occurrences(job)[0].id])
    // Without its job, the set watch's stricter rule applies (fails closed).
    expect(eventShown(handle(), owner, { eventRecordId: occ.eventRecordId, eventMeetingId: m })).toBe(false)
  })

  it('may act while the meeting is linked to exactly that open record; not once another is linked or it is closed', async () => {
    const job = await running()
    const p = (await project())
    const m = meeting([p])
    await read(m)
    tick()
    const occ = { eventRecordId: p, eventMeetingId: m }
    const definition = stepEvent() as StepEventDefinition
    expect(stepEventCondition(handle(), definition, alice(), occ)).toBeNull()
    // The runner asks the same (its record-side part, in place of a watched record's C3–C9).
    const row = handle().jobs.occurrence(occurrences(job)[0].id)
    expect(row && services.jobOccurrences.eventCondition(handle(), row, false)).toBeNull()
    const other = (await project())
    handle().records.replaceLinks(m, [{ sourceId: m, name: 'bundle', position: 0, targetId: p, targetPath: null }, { sourceId: m, name: 'bundle', position: 1, targetId: other, targetPath: null }])
    expect(stepEventCondition(handle(), definition, alice(), occ)).toBe('EVENT_RECORD_GONE')
    expect(row && services.jobOccurrences.eventCondition(handle(), row, false)).toBe('EVENT_RECORD_GONE')
    handle().records.replaceLinks(m, [{ sourceId: m, name: 'bundle', position: 0, targetId: p, targetPath: null }])
    db.prepare("UPDATE record_state SET state = 'done' WHERE company_id = ? AND record_id = ?").run(CO, p)
    expect(stepEventCondition(handle(), definition, alice(), occ)).toBe('EVENT_RECORD_GONE')
  })
})
