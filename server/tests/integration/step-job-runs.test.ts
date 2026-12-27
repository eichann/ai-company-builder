/**
 * A business plugin's step started by `when:` run on its responsible person's PC (design memo 「when 2b」 §1–§2, Codex
 * design review 1): its occurrence is made by the clock and handed only to an app that names `plugin_step`; its run may use
 * only its tools' routes and, through the step's gate (C4), only the installed step narrowed by what the person accepted —
 * no connector role, no route that answers for itself; the plugin turned off or its procedure changed stops it live,
 * storing nothing of its own.
 *
 * Guards (each mutation-checked):
 * - turns and claims of a timed step's occurrence only for an app naming `plugin_step`; the turn names the step;
 * - the run's routes: its tools' only; the gate: creates and actions the intersection, never a connector role or own-gate;
 * - the plugin off or stopped by the operator (read now): not listed, the claim refused, a call and a renew refused, nothing
 *   stored for it; while it lasts its slot is made held (`STEP_UNAVAILABLE`) and told once, not at each slot; a stop list read too long ago or never (a restart) is a stop at
 *   every one of those entrances, none of which reads it first;
 * - only the procedure text the person accepted runs (its fingerprint, live);
 * - a done finish ends the occurrence without a task of its own, even once the step may no longer run;
 * - 「もう一度」 never sends back such an occurrence that ran (one run of it, one a day); ［いま動かす］ runs one its PC never took,
 *   pressed by its person, only while its step may run.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { readFileSync, writeFileSync, cpSync, mkdirSync, rmSync } from 'fs'
import { join } from 'path'
import { Hono } from 'hono'
import { putSampleHub } from '../helpers/plugin-packages'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { STOP_LIST_MAX_AGE_MS } from '../../src/services/plugins/plugin-shelf'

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
const CO = 'sr-co'
const ts = () => new Date().toISOString()

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any, db: any, app: Hono

/** Two 業務の関数: `morning` names only the first. */
const compute = (name: string) => `
  ${name}:
    label: 件数の見立て
    input:
      count: { kind: number }
    output:
      many: { kind: boolean }
    table:
      rows:
        - when: { count: { gt: 10 } }
          then: { many: true }
      otherwise: { many: false }`
const COMPUTE = `
compute:${compute('morning_size')}${compute('other_size')}
ui:
  bridge: 3
  tab: { label: 案件, icon: Briefcase, entry: ui/index.html }
`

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
    tools: [records, outbound_draft]
    actions: [task.set_due]
    creates: [task]
    computes: [morning_size]
  site_look:
    label: サイトの確かめ
    when: { every: day, at: "08:00" }
    start: ai_turn
    procedure: { default: steps/morning.md, overridable: true }
    tools: [records]
    actions: []
    creates: []
    site_reads:
      - { skill: delivery-check, site: supplier.example.com, record: deal, takes: { code: title } }
` : ''}${COMPUTE}`

async function call(user: string, method: string, path: string, body?: unknown) {
  currentUser.id = user
  const res = await app.request(`/api/companies/${CO}${path}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}

beforeAll(async () => {
  shelfDir = makeTempDir('acb-sr-shelf-')
  putSampleHub(shelfDir)
  const base = join(shelfDir, 'sample-sales@0.1.0')
  const manifest = readFileSync(join(base, 'plugin.yaml'), 'utf8').replace('contract: 1', 'contract: 2')
  for (const [version, withMorning, text] of [['0.1.0', true, 'A'], ['0.2.0', true, 'B'], ['0.3.0', false, 'B']] as const) {
    const dir = join(shelfDir, `sample-sales@${version}`)
    if (version !== '0.1.0') cpSync(base, dir, { recursive: true, filter: f => !f.endsWith('morning.md') })
    writeFileSync(join(dir, 'plugin.yaml'), manifest.replace('version: 0.1.0', `version: ${version}`) + steps(withMorning))
    mkdirSync(join(dir, 'steps'), { recursive: true })
    mkdirSync(join(dir, 'ui'), { recursive: true })
    writeFileSync(join(dir, 'ui', 'index.html'), '<!doctype html><title>x</title>')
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
  app.route('/api/companies/:companyId', (await import('../../src/routes/jobs')).jobsRoute)

  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'sr-owner', ts(), ts())
  ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'x')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('sr-other', 'sr-other', 'sr-other', 'sr-outsider', ts(), ts())
  for (const [u, r, co] of [['sr-owner', 'owner', CO], ['sr-alice', 'member', CO], ['sr-bob', 'member', CO], ['sr-outsider', 'owner', 'sr-other']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, co, r, ts(), ts())
  }
  expect((await call('sr-owner', 'PUT', '/plugins/sample-sales', { version: '0.1.0', keyId: null })).status).toBe(200)
  expect((await call('sr-owner', 'PUT', '/plugins/sample-sales/enabled', { enabled: true })).status).toBe(200)
})

afterAll(() => { currentUser.id = null })

let shelfDir = ''
const alice = { companyId: CO, userId: 'sr-alice', role: 'member' }
const JOB_READS = [1, 2, 3, 4, 5, 6, 7]
const occurrences = (jobId: string) => db.prepare('SELECT id, state, outcome_code FROM ai_job_occurrences WHERE company_id = ? AND job_id = ?').all(CO, jobId) as Json[]
/** 08:30 in Tokyo, a day or two ahead: the 08:00 slot is due and not expired (2 h). */
function nextMorning(): number {
  const d = new Date(Date.now() + 24 * 3_600_000)
  d.setUTCHours(23, 30, 0, 0)
  return d.getTime()
}

describe('a step that reads a site with nobody there', () => {
  afterAll(() => { vi.useRealTimers() })

  it('is listed and claimed only by an app that names plugin_step_site beside plugin_step; its turn says what it may read', async () => {
    const jobId = (await call('sr-owner', 'PUT', '/plugins/sample-sales/step-jobs/site_look', { userId: 'sr-alice' })).body.data.jobId
    expect((await services.jobs.accept(alice, jobId, { version: 1 }, JOB_READS, true)).ok).toBe(true)
    // What the fields are called, beside the definition that holds their machine names: the person reads it before accepting.
    const seen = services.jobs.get(alice, jobId, JOB_READS)
    expect(seen.value.versions[0].fieldNames, JSON.stringify(seen)).toEqual({ 'deal.title': '件名' })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(nextMorning())
    await services.jobOccurrences.makeOccurrences(CO)
    const occurrenceId = occurrences(jobId)[0]?.id
    expect(occurrenceId).toBeTruthy()
    const listed = async (checks: string) => (await call('sr-alice', 'GET', `/me/job-turns?kinds=time,event&checks=${checks}`)).body.data.turns
    const claim = (checks: string[]) => call('sr-alice', 'POST', '/job-run-claims', { occurrenceId, deviceId: 'device-sr-0001', conversationId: 'conv-sr-site', checks })
    // A released app: it names the step's check and the minutes' lock.
    expect(await listed('plugin_step,plugin_step_event')).toEqual([])
    expect((await claim(['plugin_step', 'plugin_step_event'])).body.code).toBe('JOB_CHECK_NOT_SUPPORTED')
    const turns = await listed('plugin_step,plugin_step_site')
    expect(turns.map((t: Json) => [t.occurrenceId, t.step.siteReads])).toEqual([[occurrenceId, [{ skill: 'delivery-check', site: 'supplier.example.com', record: 'deal', takes: { code: 'title' } }]]])
    expect((await claim(['plugin_step', 'plugin_step_site'])).status).toBe(201)
    await call('sr-owner', 'DELETE', '/plugins/sample-sales/step-jobs/site_look')
  })
})

describe('a timed step runs on its person\'s PC within its step', () => {
  let jobId = ''
  let occId = ''
  let run: Json = null

  beforeAll(async () => {
    jobId = (await call('sr-owner', 'PUT', '/plugins/sample-sales/step-jobs/morning', { userId: 'sr-alice' })).body.data.jobId
    const accepted = await services.jobs.accept(alice, jobId, { version: 1 }, JOB_READS, true)
    expect(accepted.ok, JSON.stringify(accepted)).toBe(true)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(nextMorning())
    await services.jobOccurrences.makeOccurrences(CO)
    occId = occurrences(jobId)[0]?.id
    expect(occId).toBeTruthy()
  })
  afterAll(() => { vi.useRealTimers() })

  it('is listed and claimed only by an app that names plugin_step; its turn names the step', async () => {
    expect((await call('sr-alice', 'GET', '/me/job-turns?checks=new_files,new_meetings')).body.data.turns).toEqual([])
    // As the app of 0.9.0 asks (client job-runs.ts: its kinds, the set watch's check and lock, and plugin_step).
    const listed = (await call('sr-alice', 'GET', '/me/job-turns?kinds=time,event&checks=matched_record,set_first_read,plugin_step')).body.data.turns
    expect(listed.map((t: Json) => t.occurrenceId)).toEqual([occId])
    expect(listed[0].step).toMatchObject({ kind: 'plugin_step', plugin: 'sample-sales', step: 'morning', creates: ['task'], version: '0.1.0', file: 'steps/morning.md' })
    expect(listed[0].procedure).toBeUndefined()
    const old = await call('sr-alice', 'POST', '/job-run-claims', { occurrenceId: occId, deviceId: 'device-sr-0001', conversationId: 'conv-sr-1', checks: ['new_files', 'new_meetings'] })
    expect(old.body.code).toBe('JOB_CHECK_NOT_SUPPORTED')
    const claimed = await call('sr-alice', 'POST', '/job-run-claims', { occurrenceId: occId, deviceId: 'device-sr-0001', conversationId: 'conv-sr-1', checks: ['new_files', 'new_meetings', 'plugin_step'] })
    expect(claimed.status, JSON.stringify(claimed.body)).toBe(201)
    run = claimed.body.data.run
  })

  it('uses only its tools\' routes, and through the gate only what the person accepted of the step', async () => {
    const route = (r: string, params: Record<string, string> = {}) => services.aiRuns.routeRefusal(alice, run.id, r, params)?.body.code ?? null
    expect(route('POST /query')).toBeNull()
    expect(route('POST /outbound')).toBeNull()
    expect(route('GET /approvals')).toBe('NOT_IN_STEP')
    expect(route('POST /plugins/:pluginId/calls/:call')).toBe('NOT_IN_STEP')
    expect(route('POST /google/drive/put')).toBe('NOT_IN_STEP')
    const write = async (w: Json) => (await services.pluginRunGate.runWriteRefusal(alice, { runId: run.id, conversationId: 'conv-sr-1' }, w))?.body.code ?? null
    expect(await write({ kind: 'create', type: 'task' })).toBeNull()
    expect(await write({ kind: 'create', type: 'decision' })).toBe('NOT_IN_STEP')
    expect([await write({ kind: 'action', type: 'task', action: 'set_due' }), await write({ kind: 'action', type: 'task', action: 'close' })]).toEqual([null, 'NOT_IN_STEP'])
    expect(await write({ kind: 'own-gate' })).toBe('NOT_IN_STEP')
    expect(await services.pluginRunGate.allowsConnectorRole(alice, run.id, 'mail.read')).toBe(false)
  })

  it('asks only the 業務の関数 its step names, of its own plugin', async () => {
    expect(services.aiRuns.routeRefusal(alice, run.id, 'POST /plugins/:pluginId/ops/:op', {})).toBeNull()
    const may = (plugin: string) => services.pluginRunGate.mayCompute(alice, { runId: run.id, conversationId: 'conv-sr-1' }, plugin)
    const own = await may('sample-sales')
    expect([own('morning_size'), own('other_size')]).toEqual([true, false])
    expect((await may('sample-other'))('morning_size')).toBe(false)
    const listed = await services.plugins.aiTools(alice, 'act', run.id, 'conv-sr-1')
    expect(listed.value.plugins.map((p: Json) => [p.id, p.operations, p.computes?.map((c: Json) => c.name)])).toEqual([['sample-sales', [], ['morning_size']]])
  })

  const turnsNow = async () => (await call('sr-alice', 'GET', '/me/job-turns?checks=plugin_step')).body.data.turns
  const claimAgain = () => call('sr-alice', 'POST', '/job-run-claims', { occurrenceId: occId, deviceId: 'device-sr-0002', conversationId: 'conv-sr-2', checks: ['plugin_step'] })

  it('stops live when the operator stops the plugin, read now (not from an earlier read)', async () => {
    writeFileSync(join(shelfDir, 'stopped'), 'sample-sales\n')
    try {
      expect((await services.pluginRunGate.runWriteRefusal(alice, { runId: run.id, conversationId: 'conv-sr-1' }, { kind: 'create', type: 'task' }))?.body.code).toBe('NOT_IN_STEP')
      expect(await services.pluginRunGate.allowsConnectorRole(alice, run.id, 'mail.read')).toBe(false)
    } finally {
      rmSync(join(shelfDir, 'stopped'))
    }
    expect(await services.pluginRunGate.runWriteRefusal(alice, { runId: run.id, conversationId: 'conv-sr-1' }, { kind: 'create', type: 'task' })).toBeNull()
  })

  it('a stop list read too long ago (or never, after a restart) answers stopped at every entrance, with no read asked first', async () => {
    const definition = JSON.parse((db.prepare('SELECT definition FROM ai_job_versions WHERE company_id = ? AND job_id = ? ORDER BY version DESC LIMIT 1').get(CO, jobId) as Json).definition)
    expect(services.aiRuns.routeRefusal(alice, run.id, 'POST /query', {})).toBeNull()
    writeFileSync(join(shelfDir, 'stopped'), 'sample-sales\n')
    const realNow = performance.now()
    const aged = vi.spyOn(performance, 'now').mockReturnValue(realNow + STOP_LIST_MAX_AGE_MS + 1_000)
    try {
      // The synchronous entrances first, before any await lets a read land: each answers from the aged list alone.
      // `stepNow` is what the clock asks before it makes an occurrence (job-occurrences.ts `latestSlotOf`).
      expect(services.stepJobs.stepNow(CO, definition)).toBeNull()
      expect(services.aiRuns.routeRefusal(alice, run.id, 'POST /query', {})?.body.code).toBe('NOT_IN_STEP')
      const renewed = services.aiRuns.renew(alice, run.id, { generation: run.generation })
      expect(renewed.ok ? null : renewed.body.code).toBe('JOB_STEP_UNAVAILABLE')
      expect(await turnsNow()).toEqual([])
      expect((await claimAgain()).body.code).toBe('JOB_STEP_UNAVAILABLE')
    } finally {
      aged.mockRestore()
      rmSync(join(shelfDir, 'stopped'))
      await services.pluginShelf.refreshStops()
    }
    expect(services.aiRuns.routeRefusal(alice, run.id, 'POST /query', {})).toBeNull()
  })

  it('stops live when the plugin is turned off: no turn, no claim, no call, no renew, nothing stored of its own', async () => {
    expect((await call('sr-owner', 'PUT', '/plugins/sample-sales/enabled', { enabled: false })).status).toBe(200)
    expect(await turnsNow()).toEqual([])
    expect((await claimAgain()).body.code).toBe('JOB_STEP_UNAVAILABLE')
    expect(services.aiRuns.routeRefusal(alice, run.id, 'POST /query', {})?.body.code).toBe('NOT_IN_STEP')
    expect((await services.pluginRunGate.runWriteRefusal(alice, { runId: run.id, conversationId: 'conv-sr-1' }, { kind: 'create', type: 'task' }))?.body.code).toBe('NOT_IN_STEP')
    const renewed = services.aiRuns.renew(alice, run.id, { generation: run.generation })
    expect(renewed.ok).toBe(false)
    expect(renewed.body.code).toBe('JOB_STEP_UNAVAILABLE')
    expect(occurrences(jobId)[0]).toMatchObject({ state: 'running', outcome_code: null })
  })

  it('a done finish while it may not run still ends the occurrence (it writes nothing), without a task of its own', async () => {
    const finished = services.aiRuns.finish(alice, run.id, { generation: run.generation, outcome: 'done', jobResult: { title: '朝の確かめ' } })
    expect(finished.ok, JSON.stringify(finished)).toBe(true)
    expect(occurrences(jobId)[0]).toMatchObject({ state: 'done', outcome_code: null })
    expect((db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'task'").get(CO) as Json).n).toBe(0)
  })

  it('while it may not run, its slot is made held and told once (not silent); the next is made once it may run again', async () => {
    const told = () => (db.prepare("SELECT user_id, dedupe_key FROM notifications WHERE company_id = ? AND kind = 'job_failed' ORDER BY user_id").all(CO) as Json[])
    // The plugin off: the slot is held with its reason, and its person and whoever chose them are told.
    vi.setSystemTime(nextMorning() + 24 * 3_600_000)
    await services.jobOccurrences.makeOccurrences(CO)
    expect(occurrences(jobId).filter(o => o.id !== occId)).toEqual([expect.objectContaining({ state: 'held', outcome_code: 'STEP_UNAVAILABLE' })])
    expect(told().map(t => t.user_id)).toEqual(['sr-alice', 'sr-owner'])
    expect(told()[0].dedupe_key).toContain(':STEP_UNAVAILABLE')
    // Off on the next day too: held, and not told again while it stays so.
    vi.setSystemTime(nextMorning() + 2 * 24 * 3_600_000)
    await services.jobOccurrences.makeOccurrences(CO)
    expect(occurrences(jobId).filter(o => o.state === 'held')).toHaveLength(2)
    expect(told()).toHaveLength(2)
    expect((await call('sr-owner', 'PUT', '/plugins/sample-sales/enabled', { enabled: true })).status).toBe(200)
    // On, but stopped by the operator in a list read too long ago (or never) — maybe only a read not done yet: nothing is
    // made (and nobody told), reading nothing first; once read, the slot is made due in time.
    vi.setSystemTime(nextMorning() + 3 * 24 * 3_600_000)
    writeFileSync(join(shelfDir, 'stopped'), 'sample-sales\n')
    const aged = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + STOP_LIST_MAX_AGE_MS + 1_000)
    try {
      await services.jobOccurrences.makeOccurrences(CO)
      expect(occurrences(jobId)).toHaveLength(3)
      expect(told()).toHaveLength(2)
    } finally {
      aged.mockRestore()
      rmSync(join(shelfDir, 'stopped'))
      await services.pluginShelf.refreshStops()
    }
    await services.jobOccurrences.makeOccurrences(CO)
    expect(occurrences(jobId).filter(o => o.state === 'due')).toHaveLength(1)
  })

  it('is never sent back by 「もう一度」 once it ran: a second run could make again what the first made', async () => {
    // The first occurrence ran (its run made and finished): expired or not, it is never sent back.
    db.prepare("UPDATE ai_job_occurrences SET state = 'expired' WHERE company_id = ? AND id = ?").run(CO, occId)
    try {
      const listed = (await call('sr-owner', 'GET', `/jobs/${jobId}/occurrences`)).body.data.occurrences.find((o: Json) => o.id === occId)
      expect(listed.retry).toMatchObject({ allowed: false })
      // (An older one: refused as not the newest too; that a run of it bars it even for an owner is guarded in the next test.)
      const r = await call('sr-owner', 'POST', `/jobs/${jobId}/occurrences/${occId}/retry`)
      expect(r.status, JSON.stringify(r.body)).toBe(409)
      // Its person may not either (theirs is only one that never ran).
      expect((await call('sr-alice', 'POST', `/jobs/${jobId}/occurrences/${occId}/retry`)).status).toBe(403)
    } finally {
      db.prepare("UPDATE ai_job_occurrences SET state = 'done' WHERE company_id = ? AND id = ?").run(CO, occId)
    }
  })

  it('［いま動かす］: one its PC never took is run now by one press of its person, while its step may run', async () => {
    const other = occurrences(jobId).find(o => o.state === 'due')?.id
    db.prepare("UPDATE ai_job_occurrences SET state = 'expired', outcome_code = 'EXPIRED' WHERE company_id = ? AND id = ?").run(CO, other)
    try {
      // Someone else (not its person, not an owner / admin): nothing.
      expect((await call('sr-bob', 'POST', `/jobs/${jobId}/occurrences/${other}/retry`)).status).toBe(403)
      // The plugin off: refused with why, nothing changes.
      expect((await call('sr-owner', 'PUT', '/plugins/sample-sales/enabled', { enabled: false })).status).toBe(200)
      const off = await call('sr-alice', 'POST', `/jobs/${jobId}/occurrences/${other}/retry`)
      expect(off.status, JSON.stringify(off.body)).toBe(409)
      expect(off.body.code).toBe('STEP_UNAVAILABLE')
      expect(occurrences(jobId).find(o => o.id === other)).toMatchObject({ state: 'expired' })
      expect((await call('sr-owner', 'PUT', '/plugins/sample-sales/enabled', { enabled: true })).status).toBe(200)
      // Its person presses: due again, and their PC's next turn takes it.
      const r = await call('sr-alice', 'POST', `/jobs/${jobId}/occurrences/${other}/retry`)
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      expect(occurrences(jobId).find(o => o.id === other)).toMatchObject({ state: 'due', outcome_code: null })
      expect((await turnsNow()).map((t: Json) => t.occurrenceId ?? t.id)).toContain(other)
      // Once its PC took it, it ran: never again, not even by an owner.
      const took = await call('sr-alice', 'POST', '/job-run-claims', { occurrenceId: other, deviceId: 'device-sr-0009', conversationId: 'conv-sr-9', checks: ['plugin_step'] })
      expect(took.status, JSON.stringify(took.body)).toBe(201)
      db.prepare("UPDATE ai_job_occurrences SET state = 'expired' WHERE company_id = ? AND id = ?").run(CO, other)
      const again = await call('sr-owner', 'POST', `/jobs/${jobId}/occurrences/${other}/retry`)
      expect(again.body.code).toBe('NOT_RETRYABLE')
    } finally {
      db.prepare("UPDATE ai_job_occurrences SET state = 'due', outcome_code = NULL WHERE company_id = ? AND id = ?").run(CO, other)
    }
  })

  it('runs only the procedure text the person accepted: another version that changed it stops the accepted one', async () => {
    const pending = occurrences(jobId).find(o => o.state === 'due')?.id
    expect((await call('sr-owner', 'PUT', '/plugins/sample-sales', { version: '0.2.0', keyId: null })).status).toBe(200)
    expect(await turnsNow()).toEqual([])
    const r = await call('sr-alice', 'POST', '/job-run-claims', { occurrenceId: pending, deviceId: 'device-sr-0003', conversationId: 'conv-sr-3', checks: ['plugin_step'] })
    // The changed text is a new version of the job for the person to accept: the accepted one is not run with it.
    expect(r.body.code).toBe('JOB_VERSION_CHANGED')
  })

  it('a definition whose procedure fingerprint is not the installed text\'s is never a step now', () => {
    const v = db.prepare('SELECT definition FROM ai_job_versions WHERE company_id = ? AND job_id = ? ORDER BY version DESC LIMIT 1').get(CO, jobId) as Json
    const definition = JSON.parse(v.definition)
    expect(services.stepJobs.stepNow(CO, definition)).not.toBeNull()
    const other = { ...definition, run: { ...definition.run, procedure: { source: 'plugin', fingerprint: 'f'.repeat(64) } } }
    expect(services.stepJobs.stepNow(CO, other)).toBeNull()
  })
})
