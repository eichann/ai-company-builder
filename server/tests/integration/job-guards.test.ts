/**
 * Job guards that do not depend on any other build (moved from the former rollback-floor test, owner decision 2026-12-15:
 * production is never rolled back, deployment.md "Rolling back production: never"):
 * - a fingerprint the caller's view does not show is never compared (approve / accept answer a guess as the right one);
 *   a stored version of a shape this server does not know answers `JOB_SCHEMA_UNKNOWN` first (fail closed);
 * - a pause holds every waiting and running occurrence of the job, beyond one batch, and only that job's;
 * - screens that do not show a shape cannot edit, approve or accept it (`X-ACB-Job-Schemas`).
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
import { createJobService } from '../../src/services/jobs'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { randomIds } from '../../src/adapters/system'
import { hashCanonical } from '../../src/lib/content-hash'
import { canonicalJson } from '../../../shared/core/fixed-content'
import { JOB_SCHEMAS, jobConsentCanonical, type JobDefinition } from '../../../shared/core/jobs'

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 })

const app = new Hono()
app.route('/api/companies', companiesRoute)
app.route('/api/companies/:companyId', jobsRoute)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const MINUTE = 60_000
let CO = ''
const companyData = sqliteCompanyData(db)
const clock = { now: () => new Date().toISOString(), nowMs: () => Date.now() }
const past = (min = 60) => new Date(Date.now() - min * MINUTE).toISOString()
const later = (min = 24 * 60) => new Date(Date.now() + min * MINUTE).toISOString()

async function call(user: string, method: string, path: string, body?: unknown) {
  currentUser.id = user
  const res = await app.request(`/api/companies/${CO}${path}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const owner = () => ({ companyId: CO, userId: 'rf-owner', role: 'owner' })
const alice = () => ({ companyId: CO, userId: 'rf-alice', role: 'member' })

function serverJob(over: Record<string, unknown> = {}): Json {
  return {
    schema: 1, name: '週の報告', actingUser: 'rf-alice', trigger: { every: 'day', at: '09:00', businessDaysOnly: false }, check: { kind: 'none' },
    run: { kind: 'operation', operation: 'create_task', title: '週の報告を書く', dueBusinessDays: null }, placement: 'e',
    missed: { policy: 'latest_only', expiresAfterMinutes: 1440 },
    grant: { tools: [], creates: ['task'], routes: [], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 5, runsPerDay: 1 } },
    ...over,
  }
}
/** A shape this build does not know (the next schema number). */
const LATER_SCHEMA = Math.max(...JOB_SCHEMAS) + 1
/** A stored version of a shape this build does not know: an event job run by the PC's AI under the next schema. */
const as4b1 = (d: Json): Json => ({ ...d, schema: LATER_SCHEMA, placement: 'a', trigger: { kind: 'record', type: 'task', event: 'state', to: 'done', startRecord: 'task-0000000000000001', ai: true } })

async function approvedJob(definition: Json = serverJob()): Promise<string> {
  const made = await services.jobs.create(owner(), { definition })
  if (!made.ok) throw new Error(JSON.stringify(made.body))
  const job = made.value.id
  const approved = await services.jobs.approve(owner(), job, { version: 1 })
  if (!approved.ok) throw new Error(JSON.stringify(approved.body))
  const accepted = await services.jobs.accept(alice(), job, { version: 1 }, undefined, true)
  if (!accepted.ok) throw new Error(JSON.stringify(accepted.body))
  return job
}

/** Version 2 of a shape this build does not know (`LATER_SCHEMA`), approved and accepted. */
function store4b1(job: string, definition: Json = as4b1(serverJob())) {
  const text = canonicalJson(definition)
  const consent = hashCanonical(jobConsentCanonical(definition as JobDefinition))
  const at = past(3 * 24 * 60)
  db.prepare(`INSERT INTO ai_job_versions (company_id, job_id, version, schema, definition, fingerprint, consent_fingerprint, acting_user_id, created_by, created_at,
      approved_by, approved_at, accepted_by, accepted_at) VALUES (?, ?, 2, ?, ?, ?, ?, 'rf-alice', 'rf-owner', ?, 'rf-owner', ?, 'rf-alice', ?)`)
    .run(CO, job, LATER_SCHEMA, text, hashCanonical(text), consent, at, at, at)
  db.prepare(`UPDATE ai_jobs SET latest_version = 2, approved_version = 2, approved_fingerprint = ?, accepted_version = 2, accepted_consent = ?, state = 'active'
    WHERE company_id = ? AND id = ?`).run(hashCanonical(text), consent, CO, job)
}

let slot = 0
const nextId = () => `occ.${(++slot).toString(16).padStart(32, '0')}`
/** An occurrence of `version` in `state` (event-shaped when `record` is given). */
function occurrence(job: string, version: number, state: string, opts: { expires?: string; dueAt?: string; record?: string; runId?: string | null; code?: string | null } = {}): string {
  const id = nextId()
  const now = new Date().toISOString()
  const event = opts.record !== undefined
  db.prepare(`INSERT INTO ai_job_occurrences (company_id, id, job_id, job_version, due_slot, time_zone, due_at, expires_at, state, run_id, outcome_code, created_at, updated_at,
      event_seq, event_record_id, event_version, event_day) VALUES (?, ?, ?, ?, ?, 'Asia/Tokyo', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(CO, id, job, version, event ? `ev:${slot}` : `2025-01-01T00:00+${slot}`, opts.dueAt ?? past(), opts.expires ?? later(), state, opts.runId ?? null, opts.code ?? null,
      now, now, event ? slot : null, event ? opts.record : null, event ? 1 : null, event ? now.slice(0, 10) : null)
  return id
}
const occOf = (id: string) => db.prepare('SELECT state, outcome_code, run_id FROM ai_job_occurrences WHERE company_id = ? AND id = ?').get(CO, id) as Json

/** Alice's own やること (owner-only): what an event occurrence's record would be. */
const alicesTask = () => {
  const r = services.recordEngine.create(alice() as Json, { kind: 'human' }, { type: 'task', title: 'アリスのやること', personal: true, fields: { assignee: 'rf-alice' } })
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value.record.id
}

beforeAll(async () => {
  initDatabase()
  process.env.OPERATOR_USER_IDS = 'rf-owner'
  currentUser.id = 'rf-owner'
  const res = await app.request('/api/companies', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Job Guards Co', folderKind: 'none' }) })
  CO = ((await res.json()) as Json).data.id
  const at = new Date().toISOString()
  for (const [user, role] of [['rf-alice', 'member'], ['rf-admin', 'admin']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${CO}-${user}`, user, CO, role, at, at)
  }
})

beforeEach(() => {
  for (const t of ['ai_job_event_cursors', 'ai_job_event_gaps', 'ai_job_occurrences', 'ai_job_versions', 'ai_jobs', 'notifications', 'ai_job_settings', 'agent_stops']) db.prepare(`DELETE FROM ${t} WHERE company_id = ?`).run(CO)
  db.prepare("DELETE FROM ai_runs WHERE company_id = ? AND subject_kind = 'occurrence'").run(CO)
})

describe('a fingerprint not shown cannot be guessed through approve or accept (independent review)', () => {
  const GUESS = 'sha256:' + '0'.repeat(64)
  const versionFp = (job: string, version: number) => (db.prepare('SELECT fingerprint FROM ai_job_versions WHERE company_id = ? AND job_id = ? AND version = ?').get(CO, job, version) as Json).fingerprint
  /** Version 2 of a 4a event job (schema 2) watching `startRecord`, approved, not accepted: written as a screen of 4a would. */
  function eventVersion(job: string, startRecord: string) {
    const d = { ...serverJob(), schema: 2, trigger: { kind: 'record', type: 'task', event: 'state', to: 'done', assignee: 'responsible', startRecord, followMadeTask: true } }
    const text = canonicalJson(d)
    db.prepare(`INSERT INTO ai_job_versions (company_id, job_id, version, schema, definition, fingerprint, consent_fingerprint, acting_user_id, created_by, created_at, approved_by, approved_at)
      VALUES (?, ?, 2, 2, ?, ?, ?, 'rf-alice', 'rf-owner', ?, 'rf-owner', ?)`).run(CO, job, text, hashCanonical(text), hashCanonical(jobConsentCanonical(d as JobDefinition)), past(), past())
    db.prepare('UPDATE ai_jobs SET latest_version = 2, approved_version = 2, approved_fingerprint = ? WHERE company_id = ? AND id = ?').run(hashCanonical(text), CO, job)
  }

  it('a version of a shape this server does not know: the right fingerprint and a guess get the same JOB_SCHEMA_UNKNOWN', async () => {
    const job = await approvedJob()
    store4b1(job)
    const right = versionFp(job, 2)
    for (const fingerprint of [right, GUESS]) {
      expect(await services.jobs.approve(owner() as Json, job, { version: 2, fingerprint }, [1, 2])).toMatchObject({ ok: false, body: { code: 'JOB_SCHEMA_UNKNOWN' } })
      expect(await services.jobs.accept(alice() as Json, job, { version: 2, fingerprint }, [1, 2], true)).toMatchObject({ ok: false, body: { code: 'JOB_SCHEMA_UNKNOWN' } })
    }
  })

  it('a version hidden from the caller (a start record they cannot read): a guess is answered as the right one', async () => {
    // Watching Alice's own やること: the owner may not see the version. Watching the owner's own one: Alice may not.
    const forOwner = await approvedJob()
    eventVersion(forOwner, alicesTask())
    const ownersOwn = services.recordEngine.create(owner() as Json, { kind: 'human' }, { type: 'task', title: '持ち主のやること', personal: true, fields: { assignee: 'rf-owner' } })
    if (!ownersOwn.ok) throw new Error(JSON.stringify(ownersOwn.body))
    const forAlice = await approvedJob(serverJob({ name: '別の仕事' }))
    eventVersion(forAlice, ownersOwn.value.record.id)
    expect((await call('rf-owner', 'GET', `/jobs/${forOwner}`)).body.data.versions[0].fingerprint).toBeNull()
    const approveRight = await services.jobs.approve(owner() as Json, forOwner, { version: 2, fingerprint: versionFp(forOwner, 2) }, [1, 2])
    expect(approveRight.ok).toBe(false)
    expect(await services.jobs.approve(owner() as Json, forOwner, { version: 2, fingerprint: GUESS }, [1, 2])).toEqual(approveRight)
    const acceptRight = await services.jobs.accept(alice() as Json, forAlice, { version: 2, fingerprint: versionFp(forAlice, 2) }, [1, 2], true)
    expect(acceptRight.ok).toBe(false)
    expect(await services.jobs.accept(alice() as Json, forAlice, { version: 2, fingerprint: GUESS }, [1, 2], true)).toEqual(acceptRight)
    // A version they do see still checks the fingerprint.
    const plain = await approvedJob(serverJob({ name: '三つめ' }))
    expect(await services.jobs.approve(owner() as Json, plain, { version: 1, fingerprint: GUESS })).toMatchObject({ ok: false, body: { code: 'JOB_VERSION_FINGERPRINT' } })
  })
})

describe('a pause holds every occurrence of the job', () => {
  it('a pause holds more than one batch of the job’s own waiting and running occurrences, and only that job’s', async () => {
    const job = await approvedJob()
    const other = await approvedJob(serverJob({ name: '別の仕事' }))
    const insert = db.prepare(`INSERT INTO ai_job_occurrences (company_id, id, job_id, job_version, due_slot, time_zone, due_at, expires_at, state, created_at, updated_at)
      VALUES (?, ?, ?, 1, ?, 'Asia/Tokyo', ?, ?, 'due', ?, ?)`)
    const at = new Date().toISOString()
    db.transaction(() => {
      for (let i = 0; i < 10_010; i++) insert.run(CO, nextId(), job, `k-${i}`, at, later(), at, at)
      for (let i = 0; i < 10_010; i++) insert.run(CO, nextId(), job, `r-${i}`, at, later(), at, at)
    })()
    db.prepare("UPDATE ai_job_occurrences SET state = 'running' WHERE company_id = ? AND job_id = ? AND due_slot LIKE 'r-%'").run(CO, job)
    const others = occurrence(other, 1, 'due')
    const othersRunning = occurrence(other, 1, 'running')
    expect(await call('rf-owner', 'POST', `/jobs/${job}/pause`)).toMatchObject({ status: 200 })
    expect(db.prepare("SELECT COUNT(*) AS n FROM ai_job_occurrences WHERE company_id = ? AND job_id = ? AND state IN ('due', 'running')").get(CO, job)).toEqual({ n: 0 })
    expect(occOf(others)).toMatchObject({ state: 'due' })
    expect(occOf(othersRunning)).toMatchObject({ state: 'running' })
  })
})

describe('screens that do not show a shape cannot edit, approve or accept it', () => {
  /** A server of a later build (its core reads `LATER_SCHEMA`), with the same rules. */
  const laterServer = () => createJobService({
    companyData, memberships: sqliteMembershipRepository(db), transactions: sqliteTransactions(db), clock, ids: randomIds,
    skillTree: async () => null, hasCompanyFolder: () => false, knownSchemas: [1, 2, 3, LATER_SCHEMA],
  })
  it('an old tab (schema 1) and a rebuilt screen that shows 1 and 2 only are both refused; the version is not handed to them', async () => {
    const job = await approvedJob()
    const text = canonicalJson(as4b1(serverJob()))
    db.prepare(`INSERT INTO ai_job_versions (company_id, job_id, version, schema, definition, fingerprint, consent_fingerprint, acting_user_id, created_by, created_at)
      VALUES (?, ?, 2, ?, ?, ?, ?, 'rf-alice', 'rf-owner', ?)`).run(CO, job, LATER_SCHEMA, text, hashCanonical(text), hashCanonical(jobConsentCanonical(as4b1(serverJob()))), past())
    db.prepare('UPDATE ai_jobs SET latest_version = 2 WHERE company_id = ? AND id = ?').run(CO, job)
    const s = laterServer()
    for (const reads of [[1], [1, 2]]) {
      const seen = s.get(owner() as Json, job, reads)
      expect(seen.ok && seen.value.versions?.[0]).toMatchObject({ version: 2, definition: null, needsUpdate: true })
      expect(await s.approve(owner() as Json, job, { version: 2 }, reads)).toMatchObject({ ok: false, body: { code: 'JOB_NEEDS_NEWER_SCREEN' } })
      expect(await s.update(owner() as Json, job, { definition: serverJob({ name: '上書き' }) }, reads)).toMatchObject({ ok: false, body: { code: 'JOB_NEEDS_NEWER_SCREEN' } })
    }
    // Approved meanwhile (by a screen of the later build).
    db.prepare("UPDATE ai_job_versions SET approved_by = 'rf-owner', approved_at = ? WHERE company_id = ? AND job_id = ? AND version = 2").run(past(), CO, job)
    db.prepare("UPDATE ai_jobs SET approved_version = 2, approved_fingerprint = ? WHERE company_id = ? AND id = ?").run(hashCanonical(text), CO, job)
    for (const reads of [[1], [1, 2]]) {
      expect(await s.accept(alice() as Json, job, { version: 2 }, reads, true)).toMatchObject({ ok: false, body: { code: 'JOB_NEEDS_NEWER_SCREEN' } })
    }
    expect(db.prepare('SELECT accepted_version FROM ai_jobs WHERE company_id = ? AND id = ?').get(CO, job)).toEqual({ accepted_version: 1 })
  })
})
