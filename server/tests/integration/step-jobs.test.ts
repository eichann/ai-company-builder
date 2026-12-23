/**
 * A business plugin's step started by `when:` as its one scheduled job (services/jobs/step-jobs.ts, design memo
 * 「きっかけで動く手順」 server PR): an owner / admin chooses the step's responsible person and the server makes the schema-7
 * job, approved, for that person to accept; the job follows the installed plugin.
 *
 * Guards (each mutation-checked):
 * - choosing makes one approved schema-7 job and asks the person to accept it; a member may not choose; the person is a
 *   member who sees the plugin's records; a screen may not approve its versions;
 * - a plugin turned off keeps its job and refuses a choice until it is on;
 * - choosing the same person again adds no version (a run going on is never stopped by it); someone else is a new version;
 * - another version of the plugin whose step's procedure changed is a new version of the job (through the install route);
 *   the step gone is the job retired, and a later choice makes a new job;
 * - a company Skill given to the step: choosing is refused and the job is retired (not offered yet);
 * - a business installed at a version without timed steps lists none (not "not installed");
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { readFileSync, writeFileSync, cpSync, mkdirSync } from 'fs'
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
const CO = 'sj-co'
const ts = () => new Date().toISOString()
const owner = { companyId: CO, userId: 'sj-owner', role: 'owner' }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any, db: any, app: Hono

/** Steps of a version: `morning` runs at 08:00 (absent from 0.3.0); `work` is a record's step. */
const steps = (withMorning: boolean) => `
roles:
  checker: { label: 朝に確かめる人 }
steps:
  work:
    label: 案件を進める
    for: { type: deal, state: open }
    start: ai_turn
    procedure: { default: steps/work.md, overridable: true }
    tools: [records]
${withMorning ? `  morning:
    label: 朝の確かめ
    when: { every: day, at: "08:00" }
    missed: { expires_after: 2h }
    start: ai_turn
    procedure: { default: steps/morning.md, overridable: true }
    tools: [records]
    actions: []
    creates: []
    runs_as: [{ type: role, id: checker }]
` : ''}`

async function call(user: string, method: string, path: string, body?: unknown) {
  currentUser.id = user
  const res = await app.request(`/api/companies/${CO}${path}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const jobRow = (id: string) => db.prepare('SELECT state, acting_user_id, latest_version, approved_version FROM ai_jobs WHERE company_id = ? AND id = ?').get(CO, id) as Json
const versions = (id: string) => (db.prepare('SELECT schema, acting_user_id FROM ai_job_versions WHERE company_id = ? AND job_id = ? ORDER BY version').all(CO, id) as Json[])
const asks = (user: string) => (db.prepare("SELECT dedupe_key FROM notifications WHERE company_id = ? AND user_id = ? AND kind = 'job_accept_needed'").all(CO, user) as Json[]).length

beforeAll(async () => {
  const shelfDir = makeTempDir('acb-sj-shelf-')
  putSampleHub(shelfDir)
  const base = join(shelfDir, 'sample-sales@0.1.0')
  const original = readFileSync(join(base, 'plugin.yaml'), 'utf8')
  const manifest = original.replace('contract: 1', 'contract: 2')
  // A contract-1 version (no timed steps): what the screen lists for it.
  cpSync(base, join(shelfDir, 'sample-sales@0.0.9'), { recursive: true })
  writeFileSync(join(shelfDir, 'sample-sales@0.0.9', 'plugin.yaml'), original.replace('version: 0.1.0', 'version: 0.0.9'))
  for (const [version, withMorning, text] of [['0.1.0', true, 'A'], ['0.2.0', true, 'B'], ['0.3.0', false, 'B']] as const) {
    const dir = join(shelfDir, `sample-sales@${version}`)
    if (version !== '0.1.0') cpSync(base, dir, { recursive: true, filter: f => !f.endsWith('morning.md') })
    writeFileSync(join(dir, 'plugin.yaml'), manifest.replace('version: 0.1.0', `version: ${version}`) + steps(withMorning))
    mkdirSync(join(dir, 'steps'), { recursive: true })
    writeFileSync(join(dir, 'steps', 'work.md'), '# work\n')
    if (withMorning) writeFileSync(join(dir, 'steps', 'morning.md'), `# morning ${text}\n`)
  }
  process.env.PLUGINS_DIR = shelfDir
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toEqual(expect.arrayContaining(['sample-sales@0.1.0', 'sample-sales@0.2.0', 'sample-sales@0.3.0']))
  const { pluginsRoute } = await import('../../src/routes/plugins')
  const { pluginStepsRoute } = await import('../../src/routes/plugin-steps')
  app = new Hono()
  app.route('/api/companies/:companyId', pluginsRoute)
  app.route('/api/companies/:companyId', pluginStepsRoute)

  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'sj-owner', ts(), ts())
  ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'x')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('sj-other', 'sj-other', 'sj-other', 'sj-outsider', ts(), ts())
  for (const [u, r, co] of [['sj-owner', 'owner', CO], ['sj-alice', 'member', CO], ['sj-bob', 'member', CO], ['sj-outsider', 'owner', 'sj-other']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, co, r, ts(), ts())
  }
  expect((await call('sj-owner', 'PUT', '/plugins/sample-sales', { version: '0.1.0', keyId: null })).status).toBe(200)
  expect((await call('sj-owner', 'PUT', '/plugins/sample-sales/enabled', { enabled: true })).status).toBe(200)
})

afterAll(() => { currentUser.id = null })

describe('a step started by when: as its one job', () => {
  let jobId = ''

  it('lists the timed steps only; a member may not choose', async () => {
    const listed = await call('sj-owner', 'GET', '/plugins/sample-sales/step-jobs')
    expect(listed.status).toBe(200)
    expect(listed.body.data.steps).toEqual([{ step: 'morning', label: '朝の確かめ', responsible: null, jobId: null, state: null, suggested: [], choosable: expect.any(Array) }])
    expect((await call('sj-alice', 'PUT', '/plugins/sample-sales/step-jobs/morning', { userId: 'sj-alice' })).status).toBe(403)
    expect((await call('sj-owner', 'PUT', '/plugins/sample-sales/step-jobs/work', { userId: 'sj-alice' })).status).toBe(404)
  })

  it('choosing makes one approved schema-7 job and asks the person to accept it', async () => {
    const chosen = await call('sj-owner', 'PUT', '/plugins/sample-sales/step-jobs/morning', { userId: 'sj-alice' })
    expect(chosen.status, JSON.stringify(chosen.body)).toBe(200)
    jobId = chosen.body.data.jobId
    expect(jobRow(jobId)).toMatchObject({ state: 'active', acting_user_id: 'sj-alice', latest_version: 1, approved_version: 1 })
    expect(versions(jobId)).toEqual([{ schema: 7, acting_user_id: 'sj-alice' }])
    expect(asks('sj-alice')).toBe(1)
  })

  it('the person must be a member of the company who sees the plugin\'s records', async () => {
    for (const userId of ['sj-nobody', 'sj-outsider']) {
      const refused = await call('sj-owner', 'PUT', '/plugins/sample-sales/step-jobs/morning', { userId })
      expect(refused.body.code).toBe('JOB_OWNER_NOT_MEMBER')
    }
    // Only Bob sees its records now: Alice may not be its person.
    const audience = await call('sj-owner', 'PUT', '/plugins/sample-sales/audience', { subjects: [{ type: 'user', id: 'sj-bob' }], revision: 0 })
    expect(audience.status, JSON.stringify(audience.body)).toBe(200)
    const outside = await call('sj-owner', 'PUT', '/plugins/sample-sales/step-jobs/morning', { userId: 'sj-alice' })
    expect(outside.body.code).toBe('JOB_STEP_PERSON_OUTSIDE')
    expect((await call('sj-owner', 'PUT', '/plugins/sample-sales/audience', { subjects: [{ type: 'everyone', id: '' }], revision: 1 })).status).toBe(200)
  })

  it('a screen may not approve a version of it (the server approves when the person is chosen)', async () => {
    currentUser.id = 'sj-owner'
    const approved = await services.jobs.approve(owner, jobId, { version: 1 }, [1, 2, 3, 4, 5, 6, 7])
    expect(approved.ok).toBe(false)
    expect(approved.body.code).toBe('JOB_STEP_SERVER_ONLY')
  })

  it('the same person again adds no version; someone else is a new version of the same job', async () => {
    expect((await call('sj-owner', 'PUT', '/plugins/sample-sales/step-jobs/morning', { userId: 'sj-alice' })).body.data.jobId).toBe(jobId)
    expect(jobRow(jobId).latest_version).toBe(1)
    expect((await call('sj-owner', 'PUT', '/plugins/sample-sales/step-jobs/morning', { userId: 'sj-bob' })).body.data.jobId).toBe(jobId)
    expect(jobRow(jobId)).toMatchObject({ acting_user_id: 'sj-bob', latest_version: 2, approved_version: 2 })
    expect(asks('sj-bob')).toBe(1)
  })

  it('a plugin turned off keeps its job; choosing waits until it is on', async () => {
    expect((await call('sj-owner', 'PUT', '/plugins/sample-sales/enabled', { enabled: false })).status).toBe(200)
    expect(jobRow(jobId).state).toBe('active')
    expect((await call('sj-owner', 'PUT', '/plugins/sample-sales/step-jobs/morning', { userId: 'sj-alice' })).body.code).toBe('PLUGIN_OFF')
    expect((await call('sj-owner', 'PUT', '/plugins/sample-sales/enabled', { enabled: true })).status).toBe(200)
    expect(jobRow(jobId)).toMatchObject({ state: 'active', acting_user_id: 'sj-bob' })
  })

  it('another version whose procedure changed is a new version; the step gone retires the job', async () => {
    expect((await call('sj-owner', 'PUT', '/plugins/sample-sales', { version: '0.2.0', keyId: null })).status).toBe(200)
    expect(jobRow(jobId)).toMatchObject({ state: 'active', acting_user_id: 'sj-bob', latest_version: 3, approved_version: 3 })
    expect((await call('sj-owner', 'PUT', '/plugins/sample-sales', { version: '0.3.0', keyId: null })).status).toBe(200)
    expect(jobRow(jobId).state).toBe('retired')
    expect((await call('sj-owner', 'PUT', '/plugins/sample-sales', { version: '0.2.0', keyId: null })).status).toBe(200)
    const again = await call('sj-owner', 'PUT', '/plugins/sample-sales/step-jobs/morning', { userId: 'sj-alice' })
    expect(again.body.data.jobId).not.toBe(jobId)
    jobId = again.body.data.jobId
  })

  it('a company Skill given to the step retires its job, and choosing is refused until it is taken off', async () => {
    db.prepare('INSERT INTO plugin_step_skills (company_id, plugin_id, step, skill, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)').run(CO, 'sample-sales', 'morning', 'my-skill', ts(), 'sj-owner')
    services.stepJobs.refresh(owner)
    expect(jobRow(jobId).state).toBe('retired')
    const refused = await call('sj-owner', 'PUT', '/plugins/sample-sales/step-jobs/morning', { userId: 'sj-alice' })
    expect(refused.status).toBe(409)
    expect(refused.body.code).toBe('STEP_JOB_COMPANY_SKILL')
  })

  it('a business installed at a version without timed steps lists none (the screen shows nothing, not an error)', async () => {
    expect((await call('sj-owner', 'PUT', '/plugins/sample-sales', { version: '0.0.9', keyId: null })).status).toBe(200)
    const listed = await call('sj-owner', 'GET', '/plugins/sample-sales/step-jobs')
    expect(listed.status).toBe(200)
    expect(listed.body.data.steps).toEqual([])
    // Not installed at all is still said.
    expect((await call('sj-owner', 'GET', '/plugins/no-such/step-jobs')).status).toBe(404)
    // Back at the version with its timed step: the cases below choose its person.
    expect((await call('sj-owner', 'PUT', '/plugins/sample-sales', { version: '0.2.0', keyId: null })).status).toBe(200)
  })
})

describe('handing a timed step to someone else, and taking it away', () => {
  let jobId = ''
  let n = 0
  /** A `due` occurrence of the job's approved version now, as the clock would have made it. */
  const waiting = (id: string) => {
    const row = jobRow(id)
    const occ = `occ.${String(++n).padStart(32, '0')}`
    db.prepare(`INSERT INTO ai_job_occurrences (company_id, id, job_id, job_version, due_slot, time_zone, due_at, expires_at, state, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'Asia/Tokyo', ?, ?, 'due', ?, ?)`).run(CO, occ, id, row.approved_version, `2026-12-${String(n).padStart(2, '0')}T08:00`, ts(), new Date(Date.now() + 3_600_000).toISOString(), ts(), ts())
    return occ
  }
  const occState = (occ: string) => db.prepare('SELECT state, outcome_code FROM ai_job_occurrences WHERE company_id = ? AND id = ?').get(CO, occ) as Json
  const pause = (id: string, reason: string) => db.prepare("UPDATE ai_jobs SET state = 'paused', paused_reason = ?, paused_by = 'server', paused_at = ? WHERE company_id = ? AND id = ?").run(reason, ts(), CO, id)

  beforeAll(async () => {
    db.prepare('DELETE FROM plugin_step_skills WHERE company_id = ?').run(CO)
    const chosen = await call('sj-owner', 'PUT', '/plugins/sample-sales/step-jobs/morning', { userId: 'sj-alice' })
    expect(chosen.status, JSON.stringify(chosen.body)).toBe(200)
    jobId = chosen.body.data.jobId
  })

  it('what still waits for the person before is held when someone else is chosen, not left to expire and be told', async () => {
    const before = waiting(jobId)
    expect((await call('sj-owner', 'PUT', '/plugins/sample-sales/step-jobs/morning', { userId: 'sj-bob' })).status).toBe(200)
    expect(occState(before)).toEqual({ state: 'held', outcome_code: 'JOB_VERSION_CHANGED' })
  })

  it('the same person again (a version of the plugin that changes nothing they agreed to) holds nothing', async () => {
    const still = waiting(jobId)
    expect((await call('sj-owner', 'PUT', '/plugins/sample-sales/step-jobs/morning', { userId: 'sj-bob' })).status).toBe(200)
    expect(occState(still).state).toBe('due')
    db.prepare('DELETE FROM ai_job_occurrences WHERE company_id = ? AND id = ?').run(CO, still)
  })

  it('a pause the server made because of its person ends when someone else is chosen; an admin\'s or a person\'s own pause stays', async () => {
    pause(jobId, 'OWNER_LEFT')
    expect((await call('sj-owner', 'PUT', '/plugins/sample-sales/step-jobs/morning', { userId: 'sj-alice' })).body.data.state).toBe('active')
    expect(db.prepare('SELECT state, paused_reason FROM ai_jobs WHERE company_id = ? AND id = ?').get(CO, jobId)).toEqual({ state: 'active', paused_reason: null })
    pause(jobId, 'ADMIN')
    expect((await call('sj-owner', 'PUT', '/plugins/sample-sales/step-jobs/morning', { userId: 'sj-bob' })).body.data.state).toBe('paused')
    expect(jobRow(jobId).state).toBe('paused')
    pause(jobId, 'BY_RESPONSIBLE')
    expect((await call('sj-owner', 'PUT', '/plugins/sample-sales/step-jobs/morning', { userId: 'sj-alice' })).body.data.state).toBe('paused')
  })

  it('taking the person away holds what still waits', async () => {
    const left = waiting(jobId)
    expect((await call('sj-owner', 'DELETE', '/plugins/sample-sales/step-jobs/morning')).status).toBe(200)
    expect(jobRow(jobId).state).toBe('retired')
    expect(occState(left)).toEqual({ state: 'held', outcome_code: 'JOB_VERSION_CHANGED' })
  })
})

describe('the person the business names for a step (runs_as)', () => {
  const suggested = async () => (await call('sj-owner', 'GET', '/plugins/sample-sales/step-jobs')).body.data.steps[0].suggested
  const audience = async (subjects: Json[]) => {
    const now = await call('sj-owner', 'GET', '/plugins/sample-sales/audience')
    const r = await call('sj-owner', 'PUT', '/plugins/sample-sales/audience', { subjects, revision: now.body.data.revision })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
  }

  it('the holders of the role it names come first — only those the step could run as (members who see its records); nothing is chosen', async () => {
    expect((await call('sj-owner', 'PUT', '/plugins/sample-sales/roles/checker', { userIds: ['sj-alice', 'sj-bob'] })).status).toBe(200)
    expect(await suggested()).toEqual(['sj-alice', 'sj-bob'])
    await audience([{ type: 'user', id: 'sj-bob' }])
    expect(await suggested()).toEqual(['sj-bob'])
    // Whom the screen lists: the members who see its records (an owner sees every record; Alice no longer does).
    expect([...(await call('sj-owner', 'GET', '/plugins/sample-sales/step-jobs')).body.data.steps[0].choosable].sort()).toEqual(['sj-bob', 'sj-owner'])
    await audience([{ type: 'everyone', id: '' }])
    expect(await suggested()).toEqual(['sj-alice', 'sj-bob'])
    const all = (await call('sj-owner', 'GET', '/plugins/sample-sales/step-jobs')).body.data.steps[0].choosable
    expect(all).toEqual(expect.arrayContaining(['sj-owner', 'sj-alice', 'sj-bob']))
    expect(all).not.toContain('sj-outsider')
    // A hint only: listing it chose nobody.
    expect((await call('sj-owner', 'GET', '/plugins/sample-sales/step-jobs')).body.data.steps[0].responsible).toBeNull()
  })
})
