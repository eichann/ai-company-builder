/**
 * 「自動の仕事」 with each one's 準備の答え (`GET /automations`, design memo 12-23 §4, PR 4): one answer per 自動の仕事 for the
 * person asking — ready, or the one next thing, who does it, whether they can do it now, in words built for them.
 *
 * Guards (each mutation-checked):
 * - a business plugin's timed step nobody runs is an owner / admin's 「動かす人を選ぶ」, and no one else sees it;
 * - the responsible person reads 「受け取ると動きます」 they can press; an owner / admin reads that person's name, nothing to press;
 * - accepted is ready; a member not named sees nothing; a retired job is not listed;
 * - overlapping blockers are told in the jobs' own order (a pause before the company's stop), one at a time;
 * - the plugin turned off is the step's gate: never ready while the step could not run.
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
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.filter(id => id === 'sj-alice').map(id => [id, { id, email: 'alice@example.com', name: '有田 明子', image: null }]))),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'au-co'
const ts = () => new Date().toISOString()

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any, db: any, app: Hono

/** Steps of a version: `morning` runs at 08:00 (absent from 0.3.0); `work` is a record's step. */
const steps = (withMorning: boolean) => `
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
` : ''}`

async function call(user: string, method: string, path: string, body?: unknown) {
  currentUser.id = user
  const res = await app.request(`/api/companies/${CO}${path}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}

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
  const { jobsRoute } = await import('../../src/routes/jobs')
  app.route('/api/companies/:companyId', jobsRoute)

  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'sj-owner', ts(), ts())
  ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'x')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('au-other', 'au-other', 'au-other', 'sj-outsider', ts(), ts())
  for (const [u, r, co] of [['sj-owner', 'owner', CO], ['sj-alice', 'member', CO], ['sj-bob', 'member', CO], ['sj-outsider', 'owner', 'au-other']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, co, r, ts(), ts())
  }
  expect((await call('sj-owner', 'PUT', '/plugins/sample-sales', { version: '0.1.0', keyId: null })).status).toBe(200)
  expect((await call('sj-owner', 'PUT', '/plugins/sample-sales/enabled', { enabled: true })).status).toBe(200)
})


afterAll(() => { currentUser.id = null })

const JOB_READS = [1, 2, 3, 4, 5, 6, 7]
const alice = { companyId: CO, userId: 'sj-alice', role: 'member' as const }
const list = async (user: string) => {
  const r = await call(user, 'GET', '/automations')
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body.data.automations as Json[]
}
const next = (a: Json) => (a.readiness.ready ? null : { condition: a.readiness.next.condition, who: a.readiness.next.who, canAct: a.readiness.next.canAct })

describe('GET /automations', () => {
  let jobId = ''

  it('a timed step nobody runs: an owner / admin chooses the person; nobody else sees it', async () => {
    const [step] = await list('sj-owner')
    expect(step).toMatchObject({ id: 'step:sample-sales:morning', jobId: null, name: '朝の確かめ', origin: { pluginId: 'sample-sales', step: 'morning' } })
    expect(typeof step.origin.pluginLabel).toBe('string')
    expect(next(step)).toEqual({ condition: 'no-responsible', who: 'admin', canAct: true })
    expect(await list('sj-alice')).toEqual([])
  })

  it('chosen: the person reads what they press; the owner reads their name and has nothing to press; then ready', async () => {
    const chosen = await call('sj-owner', 'PUT', '/plugins/sample-sales/step-jobs/morning', { userId: 'sj-alice' })
    expect(chosen.status, JSON.stringify(chosen.body)).toBe(200)
    jobId = chosen.body.data.jobId
    const [mine] = await list('sj-alice')
    expect(mine).toMatchObject({ id: jobId, jobId, origin: { pluginId: 'sample-sales', step: 'morning' } })
    expect(next(mine)).toEqual({ condition: 'not-accepted', who: 'you', canAct: true })
    expect(mine.readiness.next.words).toBe('内容を確かめて受け取ると動きます。')
    const [seen] = await list('sj-owner')
    expect(next(seen)).toEqual({ condition: 'not-accepted', who: 'person', canAct: false })
    expect(seen.readiness.next.words).toBe('有田 明子さんが受け取ると動きます。')
    expect(await list('sj-bob')).toEqual([])
    const accepted = await services.jobs.accept(alice, jobId, { version: 1 }, JOB_READS, true)
    expect(accepted.ok, JSON.stringify(accepted)).toBe(true)
    expect((await list('sj-alice'))[0].readiness).toMatchObject({ ready: true })
    expect((await list('sj-owner'))[0]).toMatchObject({ readiness: { ready: true }, nextSlot: expect.any(String) })
  })

  it('overlapping blockers, one at a time in the jobs\' order: the pause first, then the company\'s stop', async () => {
    expect((await call('sj-owner', 'POST', `/jobs/${jobId}/pause`)).status).toBe(200)
    expect((await call('sj-owner', 'PUT', '/jobs-stop', { stopped: true })).status).toBe(200)
    expect(next((await list('sj-owner'))[0])).toEqual({ condition: 'paused', who: 'admin', canAct: true })
    const [hers] = await list('sj-alice')
    expect(next(hers)).toEqual({ condition: 'paused', who: 'admin', canAct: false })
    expect(hers.readiness.next.words).toBe('管理者が止めています。再開すると動きます。')
    expect((await call('sj-owner', 'POST', `/jobs/${jobId}/resume`)).status).toBe(200)
    expect(next((await list('sj-owner'))[0])).toEqual({ condition: 'company-stopped', who: 'admin', canAct: true })
    expect((await call('sj-owner', 'PUT', '/jobs-stop', { stopped: false })).status).toBe(200)
    expect((await list('sj-owner'))[0].readiness.ready).toBe(true)
  })

  it('the AI\'s emergency stop: told exactly when the run\'s claim refuses it (AI_STOPPED) — everyone\'s, the person\'s, each kind it reaches', async () => {
    const owner = { companyId: CO, userId: 'sj-owner', role: 'owner' as const }
    // The claim asks the stop before reading anything (ai-runs.ts `claimStopped`): its refusal code is the run's own answer.
    const claimSaysStopped = async () => {
      const r = await services.aiRuns.claimOccurrence(alice, { occurrenceId: `occ.${'0'.repeat(32)}`, deviceId: 'pc-alice-01', conversationId: 'c-1' })
      return !r.ok && r.body.code === 'AI_STOPPED'
    }
    const agree = async (stopped: boolean) => {
      expect(await claimSaysStopped()).toBe(stopped)
      const [seen] = await list('sj-owner')
      const [hers] = await list('sj-alice')
      if (!stopped) {
        expect(seen.readiness.ready, JSON.stringify(seen.readiness)).toBe(true)
        expect(hers.readiness.ready).toBe(true)
        return
      }
      expect(next(seen)).toEqual({ condition: 'ai-stopped', who: 'admin', canAct: true })
      expect(next(hers)).toEqual({ condition: 'ai-stopped', who: 'admin', canAct: false })
      // Never whose stop it is or why, to the person (agent-stop.ts `AI_STOPPED_WORDS`).
      expect(hers.readiness.next.words).toBe('管理者が AI の動きを止めています。再開されるまで動きません。')
    }
    const stop = (body: Json) => {
      const r = services.agentStops.stop(owner, { reason: 'test', ...body })
      expect(r.ok, JSON.stringify(r)).toBe(true)
      return (r as Json).value.active[0].id as string
    }
    const release = (id: string) => expect(services.agentStops.release(owner, id).ok).toBe(true)

    await agree(false)
    for (const body of [{}, { userId: 'sj-alice' }, { tool: 'web' }, { tool: 'write' }]) {
      const id = stop(body)
      await agree(true)
      release(id)
      await agree(false)
    }
    // Another person's stop, and a kind no unattended run reaches (the member's PC commands): not this job's.
    for (const body of [{ userId: 'sj-bob' }, { tool: 'command' }]) {
      const id = stop(body)
      await agree(false)
      release(id)
    }
  })

  it('the plugin turned off: the step\'s gate says it cannot run — never ready', async () => {
    expect((await call('sj-owner', 'PUT', '/plugins/sample-sales/enabled', { enabled: false })).status).toBe(200)
    expect(next((await list('sj-owner'))[0])).toEqual({ condition: 'step-unavailable', who: 'admin', canAct: true })
    expect(next((await list('sj-alice'))[0])).toEqual({ condition: 'step-unavailable', who: 'admin', canAct: false })
    expect((await call('sj-owner', 'PUT', '/plugins/sample-sales/enabled', { enabled: true })).status).toBe(200)
    expect((await list('sj-owner'))[0].readiness.ready).toBe(true)
  })

  it('a retired job is not listed (the step is nobody\'s again)', async () => {
    expect((await call('sj-owner', 'DELETE', '/plugins/sample-sales/step-jobs/morning')).status).toBe(200)
    expect(await list('sj-alice')).toEqual([])
    expect((await list('sj-owner')).map((a: Json) => a.id)).toEqual(['step:sample-sales:morning'])
  })
})
