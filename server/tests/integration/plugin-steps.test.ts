/**
 * A business plugin's steps as work (plan C5, plugin-steps.md): a step's work
 * is pinned at its first run and later runs use the pin; the step's tools stay
 * the ceiling whichever procedure runs (the plugin's or a company Skill); the
 * operator's stop overrides a pin; a `start: person` step pins and answers its
 * procedure for a consultation; another company sees none of it.
 *
 * Guards (each mutation-checked):
 * - the first claim pins the installed version + fingerprint; after a newer
 *   version is installed, a re-claim keeps the pin and the gate allows only
 *   what the pinned version's step allows (a new work runs the new version);
 * - the pinned version stays listed for the apps while its work is open;
 * - a work moves to a newer version only at that version's `upgrade.at` point
 *   (from `upgrade.from` on);
 * - the operator's stop of the pinned version refuses the claim and the gate;
 * - a company Skill chosen for an overridable step is pinned by its tree id
 *   (a later change of the Skill does not move the work); a step that is not
 *   overridable refuses a Skill; the step's tools are still the ceiling;
 * - a person's start: only `start: person` steps, only at the step's state;
 * - another company: the record and the plugin are missing, no turns.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { join } from 'path'
import { randomBytes } from 'crypto'
import type { AddressInfo } from 'net'
import { serve, type ServerType } from '@hono/node-server'
import { createFakeHubSpot, type FakeHubSpot } from '../fakes/hubspot/fake-hubspot'
import { enableSampleSales, putSampleHub } from '../helpers/plugin-packages'
import { ensureCoreTypes } from '../../src/services/record-index'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { insertRun } from '../helpers/run-move'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const KEY = 'pat-fake-NOT-REAL-plugin-steps-0123456789'
const CO = 'ps-co'
const OTHER = 'ps-other'
const ts = () => new Date().toISOString()
const MAPPING = `
deal:
  visible_to_folder: 営業部
  import:
    pipelines: [default]
  fields:
    title:      { from: dealname, write: false }
    next_step:  { from: hs_next_step, write: true }
    assignee:   { from: hubspot_owner_id, write: false, people: owners }
people:
  owners:
    "75123001": ps-member
`
/**
 * The steps of a version: `work` (automatic) gets plugin_operations from 0.2.0 on; `prepare` is a person's; `fixed` is not
 * overridable; `propose` is a person's a company may start by itself (with tools that reach outside, which that run never gets).
 */
const steps = (workTools: string) => `
steps:
  work:
    label: 案件を進める
    for: { type: deal, state: open }
    start: ai_turn
    procedure: { default: steps/work.md, overridable: true }
    tools: [${workTools}]
    connector_roles: [mail.read]
  prepare:
    label: 提案書を用意する
    for: { type: deal, state: open }
    start: person
    procedure: { default: steps/prepare.md, overridable: true }
    tools: [records]
  fixed:
    label: 決まった手順
    for: { type: deal, state: open }
    start: person
    procedure: { default: steps/fixed.md }
    tools: [records]
  propose:
    label: 提案を用意する
    for: { type: deal, state: open }
    start: person
    procedure: { default: steps/propose.md, overridable: true }
    tools: [records, plugin_operations, files_write, web_research]
    connector_roles: [mail.read, mail.send]
  reflect_meeting:
    label: 会議を案件に反映する
    for: { type: deal, state: after_meeting }
    start: ai_turn
    procedure: { default: steps/reflect.md }
    tools: [records, plugin_operations, approvals]
`

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any, db: any, companyData: any
let fake: FakeHubSpot
let server: ServerType
let kekDir: string, shelfDir: string, workDir: string
const member = { companyId: CO, userId: 'ps-member', role: 'member' }
const owner = { companyId: CO, userId: 'ps-owner', role: 'owner' }
const outsider = { companyId: OTHER, userId: 'ps-outsider', role: 'owner' }
const SKILL = 'deal-proposal'

const recordOf = (externalId: string) => (db.prepare("SELECT record_id FROM plugin_external_links WHERE company_id = ? AND external_id = ? AND object = 'deal'").get(CO, externalId) as Json).record_id as string
const fingerprintOf = (version: string) => services.pluginShelf.find(CO, 'sample-sales', version).fingerprint as string
const listed = async () => (await services.pluginDistribution.pluginsFor(CO) as Json[]).filter(p => p.id === 'sample-sales').map(p => `${p.version}:${p.use}`).sort()
const aiIn = (runId: string) => ({ kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-ps', runId })
const refresh = (runId: string, recordId: string) => services.pluginOperations.run(member, aiIn(runId), 'sample-sales', recordId, 'refresh_deal', {})
const NOT_IN_STEP = { ok: false, kind: 'forbidden', body: { code: 'NOT_IN_STEP', error: 'この手順では使えない操作です' } }

let device = 0
/** Claim (or re-claim) the `work` step's run of a record as a fresh app instance; a held run is given back first. */
async function claim(recordId: string) {
  const open = (companyData.forCompany(CO).aiRuns.openOf(member.userId) as Json[]).find(r => r.subject.id === recordId)
  if (open?.state === 'running') {
    expect((services.aiRuns.finish(member, open.id, { generation: open.generation, outcome: 'failed', failure: { class: 'permission' } })).ok).toBe(true)
    expect(services.aiRuns.retry(member, open.id).ok).toBe(true)
  }
  device += 1
  return services.aiRuns.claim(member, { recordId, step: 'sample-sales__work', deviceId: `device-ps-${String(device).padStart(4, '0')}`, conversationId: `conv-ps-${device}` })
}
const pinOf = (r: Json) => r.value.run.procedure.pin

function install(version: string) {
  return services.plugins.install(owner, 'sample-sales', { version, keyId: null })
}

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } }).trim()
}
/** Commit the company Skill with `text` and push it to the company repository; its tree id. */
function putSkill(text: string): string {
  mkdirSync(join(workDir, '.claude', 'skills', SKILL), { recursive: true })
  writeFileSync(join(workDir, '.claude', 'skills', SKILL, 'SKILL.md'), text)
  git(workDir, 'add', '-A')
  git(workDir, 'commit', '-q', '-m', 'skill')
  git(workDir, 'push', '-q', 'origin', 'HEAD:refs/heads/main')
  return git(workDir, 'rev-parse', `HEAD:.claude/skills/${SKILL}`)
}

beforeAll(async () => {
  fake = createFakeHubSpot()
  fake.addKey(KEY)
  server = serve({ fetch: fake.app.fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise(r => setTimeout(r, 50))
  const port = (server.address() as AddressInfo).port
  kekDir = makeTempDir('acb-ps-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  shelfDir = makeTempDir('acb-ps-shelf-')
  putSampleHub(shelfDir)
  // Three contract-2 versions of the business plugin: 0.3.0 lets work pinned to 0.2.0 move at (deal, open).
  const base = join(shelfDir, 'sample-sales@0.1.0')
  const manifest = readFileSync(join(base, 'plugin.yaml'), 'utf8').replace('contract: 1', 'contract: 2')
  // The deal gets a state after a meeting, reached by the AI (the meeting read moves it there).
  const dealType = join(base, 'types', 'deal.md')
  writeFileSync(dealType, readFileSync(dealType, 'utf8').replace('states: [open, won, lost]', `states: [open, talking, after_meeting, won, lost]
actions:
  meeting_held: { label: 会議のあと, from: [talking], to: after_meeting, who: [assignee, ai] }
  reflected:    { label: 反映した, from: [after_meeting], to: open, who: [assignee, ai] }`))
  for (const [version, tools, upgrade] of [
    ['0.1.0', 'records', ''],
    ['0.2.0', 'records, plugin_operations', ''],
    ['0.3.0', 'records, plugin_operations', 'upgrade:\n  from: 0.2.0\n  at: [{ type: deal, state: open }]\n'],
  ] as const) {
    const dir = join(shelfDir, `sample-sales@${version}`)
    if (version !== '0.1.0') cpSync(base, dir, { recursive: true })
    writeFileSync(join(dir, 'plugin.yaml'), manifest.replace('version: 0.1.0', `version: ${version}`) + steps(tools).replace('connector_roles: [mail.read]\n', `connector_roles: [mail.read]\n    creates: [task, ${version === '0.1.0' ? 'decision' : 'project'}]\n${version === '0.1.0' ? '' : '    actions: [deal.reflected, task.set_due]\n'}`) + upgrade)
    mkdirSync(join(dir, 'steps'), { recursive: true })
    for (const s of ['work', 'prepare', 'fixed', 'reflect', 'propose']) writeFileSync(join(dir, 'steps', `${s}.md`), `# ${s} ${version}\n`)
  }
  Object.assign(process.env, {
    BROKER_KEK_FILE: join(kekDir, 'kek'), PLUGINS_DIR: shelfDir, ACB_ALLOW_FAKE_UPSTREAMS: '1', ACB_FAKE_HUBSPOT_URL: `http://127.0.0.1:${port}`,
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  companyData = (await import('../../src/adapters/sqlite/company-data')).sqliteCompanyData(db)
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toEqual(expect.arrayContaining(['sample-sales@0.1.0', 'sample-sales@0.2.0', 'sample-sales@0.3.0']))

  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  for (const [co, own] of [[CO, 'ps-owner'], [OTHER, 'ps-outsider']]) {
    db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, own, ts(), ts())
    ensureCompanyScope(db, co)
    db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(co, ts(), 'x')
  }
  for (const [u, r, co] of [['ps-owner', 'owner', CO], ['ps-member', 'member', CO], ['ps-outsider', 'owner', OTHER]]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, co, r, ts(), ts())
  }
  db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('ps-d-sales', CO, '営業部', '営業部', ts(), ts())
  const audience = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }
  const key = (await services.keyBroker.create(owner, { service: 'hubspot', displayName: 'HubSpot', secret: KEY, audience })).value.keys[0].id
  await enableSampleSales(services.plugins, owner)
  expect((await services.plugins.install(owner, 'sample-hub', { version: '0.1.0', keyId: key })).ok).toBe(true)
  const saved = await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ['next_step'] })
  expect(saved.ok, JSON.stringify(saved)).toBe(true)
  expect((await services.plugins.setReadScope(owner, 'sample-hub', { userIds: ['ps-member'] })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: true })).ok).toBe(true)
  expect((await services.pluginImport.run(owner, 'sample-sales')).ok).toBe(true)

  // The company repository with a company Skill (its tree id is what a Skill pin names).
  const { companyRepoPath } = await import('../../src/lib/config')
  const bare = companyRepoPath(CO)
  mkdirSync(bare, { recursive: true })
  git(bare, 'init', '-q', '--bare')
  workDir = makeTempDir('acb-ps-work-')
  git(workDir, 'init', '-q')
  git(workDir, 'remote', 'add', 'origin', bare)
})

afterAll(async () => {
  fake.close()
  server.closeAllConnections?.()
  await new Promise(r => server.close(() => r(null)))
  for (const d of [kekDir, shelfDir, workDir]) if (d) rmSync(d, { recursive: true, force: true })
  for (const k of ['BROKER_KEK_FILE', 'PLUGINS_DIR', 'ACB_ALLOW_FAKE_UPSTREAMS', 'ACB_FAKE_HUBSPOT_URL']) delete process.env[k]
})

describe('the emergency stop (agent-stop.md "Runs with no person present")', () => {
  it('a step claimed while the member’s AI is stopped is refused before anything is pinned or run', async () => {
    const a = recordOf('1000000001')
    const pins = () => (db.prepare('SELECT COUNT(*) AS n FROM plugin_step_pins WHERE company_id = ? AND record_id = ?').get(CO, a) as Json).n
    expect(pins()).toBe(0)
    const stopped = services.agentStops.stop(owner, { userId: member.userId }).value
    try {
      expect(await claim(a)).toMatchObject({ ok: false, kind: 'unavailable', body: { code: 'AI_STOPPED' } })
      expect(pins()).toBe(0)
      expect((companyData.forCompany(CO).aiRuns.openOf(member.userId) as Json[]).filter(r => r.subject.id === a)).toEqual([])
    } finally {
      for (const s of stopped.active) services.agentStops.release(owner, s.id)
    }
  })
})

describe('a step’s work is pinned at its first run', () => {
  it('pins the installed version; later runs keep it after a newer install, and the gate follows the pin', async () => {
    const a = recordOf('1000000001')
    const first = await claim(a)
    expect(first, JSON.stringify(first)).toMatchObject({ ok: true })
    expect(pinOf(first)).toEqual({ source: 'plugin', pluginId: 'sample-sales', version: '0.1.0', fingerprint: fingerprintOf('0.1.0') })

    expect((await install('0.2.0')).ok).toBe(true)
    const again = await claim(a)
    expect(again.value.run.generation).toBe(2)
    expect(pinOf(again)).toMatchObject({ version: '0.1.0' })
    // 0.2.0 gives `work` plugin_operations; the work pinned to 0.1.0 still may not call them.
    expect(await refresh(again.value.run.id, a)).toEqual(NOT_IN_STEP)
    const roles = await services.pluginRunGate.allowsConnectorRole(member, again.value.run.id, 'mail.read')
    expect(roles).toBe(true)
    // What the app reads after its claim: the work's pin and the step it runs (narrowed by the pinned version).
    const work = (services.pluginSteps.stepsOn(member, a).value.steps as Json[]).find(st => st.step === 'work')
    expect(work).toMatchObject({ pin: { version: '0.1.0' }, tools: ['records'], procedure: 'steps/work.md' })
    // Both versions say what a run may make: what both say.
    expect(work.creates).toEqual(['task'])
    // Only one says its actions: the other allows its own type's, so another type's is not added by the newer version.
    expect(work.actions).toEqual(['deal.reflected'])

    // A work whose first run comes now runs 0.2.0, and may.
    const b = recordOf('1000000002')
    const fresh = await claim(b)
    expect(pinOf(fresh)).toMatchObject({ version: '0.2.0' })
    expect((await services.pluginSteps.stepOfRun(CO, companyData.forCompany(CO).aiRuns.byId(fresh.value.run.id)))).toMatchObject({ creates: ['task', 'project'], actions: ['deal.reflected', 'task.set_due'] })
    expect((await services.pluginSteps.stepOfRun(CO, companyData.forCompany(CO).aiRuns.byId(again.value.run.id))).creates).toEqual(['task'])
    expect(await refresh(fresh.value.run.id, b)).not.toEqual(NOT_IN_STEP)
    // The other way round: the pinned version names another type's action, the one installed now does not say.
    expect((await install('0.1.0')).ok).toBe(true)
    try {
      expect((await services.pluginSteps.stepOfRun(CO, companyData.forCompany(CO).aiRuns.byId(fresh.value.run.id))).actions).toEqual(['deal.reflected'])
    } finally { expect((await install('0.2.0')).ok).toBe(true) }
  })

  it('keeps the pinned version listed for the apps while its work is open (not once it is finished)', async () => {
    expect(await listed()).toEqual(['0.1.0:pinned', '0.2.0:current'])
    const a = recordOf('1000000001')
    db.prepare("UPDATE record_state SET state = 'won' WHERE company_id = ? AND record_id = ?").run(CO, a)
    try {
      expect(await listed()).toEqual(['0.2.0:current'])
    } finally {
      db.prepare("UPDATE record_state SET state = 'open' WHERE company_id = ? AND record_id = ?").run(CO, a)
    }
  })

  it("is claimable only at the step's state, as the record's assignee, for a step that starts as an AI turn", async () => {
    const a = recordOf('1000000001')
    const claimAs = (who: Json, step: string) => services.aiRuns.claim(who, { recordId: a, step, deviceId: 'device-ps-turn', conversationId: 'conv-ps-turn' })
    expect(await claimAs(member, 'sample-sales__prepare')).toMatchObject({ ok: false, body: { code: 'NOT_AI_TURN' } })
    expect(await claimAs(owner, 'sample-sales__work')).toMatchObject({ ok: false, body: { code: 'NOT_AI_TURN' } })
    db.prepare("UPDATE record_state SET state = 'won' WHERE company_id = ? AND record_id = ?").run(CO, a)
    try {
      expect(await claimAs(member, 'sample-sales__work')).toMatchObject({ ok: false, body: { code: 'NOT_AI_TURN' } })
    } finally {
      db.prepare("UPDATE record_state SET state = 'open' WHERE company_id = ? AND record_id = ?").run(CO, a)
    }
  })

  it('moves a work to a newer version only at its upgrade point, from upgrade.from on', async () => {
    expect((await install('0.3.0')).ok).toBe(true)
    // Pinned to 0.2.0 (≥ from), at (deal, open): moves. Pinned to 0.1.0 (< from): stays.
    expect(pinOf(await claim(recordOf('1000000002')))).toMatchObject({ version: '0.3.0', fingerprint: fingerprintOf('0.3.0') })
    expect(pinOf(await claim(recordOf('1000000001')))).toMatchObject({ version: '0.1.0' })
    expect(await listed()).toEqual(['0.1.0:pinned', '0.3.0:current'])
  })
})

describe("the operator's stop overrides a pin", () => {
  it('a stopped pinned version: no claim, nothing through the gate, not listed; other work goes on', async () => {
    const a = recordOf('1000000001')
    const held = await claim(a)
    expect(held.ok).toBe(true)
    writeFileSync(join(shelfDir, 'stopped'), 'sample-sales@0.1.0\n')
    try {
      expect(await services.pluginRunGate.allowsConnectorRole(member, held.value.run.id, 'mail.read')).toBe(false)
      expect(await claim(a)).toMatchObject({ ok: false, body: { code: 'PROCEDURE_STOPPED' } })
      expect(await listed()).toEqual(['0.3.0:current'])
      expect(await claim(recordOf('1000000002'))).toMatchObject({ ok: true })
    } finally {
      rmSync(join(shelfDir, 'stopped'))
    }
  })
})

describe('a company Skill as an overridable step’s procedure', () => {
  it('only an overridable step takes one, and only a Skill on the shared branch', async () => {
    expect(await services.pluginSteps.setStepSkill(owner, 'sample-sales', 'prepare', { skill: SKILL })).toMatchObject({ ok: false, body: { code: 'STEP_SKILL_MISSING' } })
    putSkill('# 提案書（会社の版 1）\n')
    expect(await services.pluginSteps.setStepSkill(owner, 'sample-sales', 'fixed', { skill: SKILL })).toMatchObject({ ok: false, body: { code: 'STEP_NOT_OVERRIDABLE' } })
    expect(await services.pluginSteps.setStepSkill(member, 'sample-sales', 'prepare', { skill: SKILL })).toMatchObject({ ok: false, kind: 'forbidden' })
    const set = await services.pluginSteps.setStepSkill(owner, 'sample-sales', 'prepare', { skill: SKILL })
    expect(set.value.steps).toEqual(expect.arrayContaining([expect.objectContaining({ step: 'prepare', label: '提案書を用意する', overridable: true, skill: SKILL })]))
  })

  it('pins the Skill by its tree id; a later change of the Skill does not move the work; the step’s tools stay the ceiling', async () => {
    const d = recordOf('1000000007')
    const tree1 = git(workDir, 'rev-parse', `HEAD:.claude/skills/${SKILL}`)
    const first = await services.pluginSteps.startPerson(member, d, 'sample-sales', 'prepare')
    expect(first, JSON.stringify(first)).toMatchObject({ ok: true })
    expect(first.value.pin).toEqual({ source: 'company_skill', skill: SKILL, fingerprint: tree1 })
    expect(first.value.tools).toEqual(['records'])
    const tree2 = putSkill('# 提案書（会社の版 2）\n')
    expect(tree2).not.toBe(tree1)
    expect((await services.pluginSteps.startPerson(member, d, 'sample-sales', 'prepare')).value.pin.fingerprint).toBe(tree1)
    // Another work's first run takes the Skill as it is now.
    expect((await services.pluginSteps.startPerson(member, recordOf('1000000002'), 'sample-sales', 'prepare')).value.pin.fingerprint).toBe(tree2)
    // A step that is not overridable runs the plugin's own procedure.
    expect((await services.pluginSteps.startPerson(member, d, 'sample-sales', 'fixed')).value.pin).toMatchObject({ source: 'plugin', version: '0.3.0' })
  })
})

describe("a person's start", () => {
  it('only a start: person step, only at its state; the card lists the steps at the record’s state', async () => {
    const d = recordOf('1000000007')
    expect(await services.pluginSteps.startPerson(member, d, 'sample-sales', 'work')).toMatchObject({ ok: false, body: { code: 'PLUGIN_STEP_NOT_FOUND' } })
    const on = services.pluginSteps.stepsOn(member, d)
    expect(on.value.steps.map((s: Json) => `${s.step}:${s.start}`).sort()).toEqual(['fixed:person', 'prepare:person', 'propose:person', 'work:ai_turn'])
    db.prepare("UPDATE record_state SET state = 'won' WHERE company_id = ? AND record_id = ?").run(CO, d)
    try {
      expect(await services.pluginSteps.startPerson(member, d, 'sample-sales', 'prepare')).toMatchObject({ ok: false, body: { code: 'NOT_AT_STEP' } })
      expect(services.pluginSteps.stepsOn(member, d).value.steps).toEqual([])
    } finally {
      db.prepare("UPDATE record_state SET state = 'open' WHERE company_id = ? AND record_id = ?").run(CO, d)
    }
  })

  it("the member's 「AI の番」 of steps lists their records at an ai_turn step", () => {
    const turns = services.pluginSteps.turns(member).value.turns as Json[]
    expect(turns.map(t => t.step)).toEqual(expect.arrayContaining(['work']))
    expect(turns.every(t => t.step === 'work')).toBe(true)
    expect(turns.map(t => t.recordId)).toEqual(expect.arrayContaining([recordOf('1000000001'), recordOf('1000000002'), recordOf('1000000007')]))
  })
})

describe('a turn the member\'s own press put there (`pressed`): read from the ledger row that brought the record to its state', () => {
  const currentVersion = (id: string) => (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).version as number
  /** One more ledger row (as the engine writes it), the record's version moved on to it. */
  const entry = (id: string, row: { from: string; to: string; actorId: string; actorKind: string; via?: Json }) => {
    const v = currentVersion(id) + 1
    db.prepare(`INSERT INTO record_ledger (company_id, record_id, version, action, from_state, to_state, actor_id, actor_kind, at, via)
      VALUES (?, ?, ?, 'move', ?, ?, ?, ?, ?, ?)`).run(CO, id, v, row.from, row.to, row.actorId, row.actorKind, ts(), row.via ? JSON.stringify(row.via) : null)
    db.prepare('UPDATE record_state SET version = ? WHERE company_id = ? AND record_id = ?').run(v, CO, id)
  }
  const pressedOf = (id: string) => (services.pluginSteps.turns(member).value.turns as Json[]).find(t => t.recordId === id && t.step === 'work')?.pressed
  const back = (id: string, actorId: string, actorKind: string, via?: Json) => entry(id, { from: 'after_meeting', to: 'open', actorId, actorKind, via })

  it('the member\'s own action in ACB\'s screens counts; the AI, another member, an outside system, the server never do', () => {
    const d = recordOf('1000000002')
    back(d, 'ps-member', 'human')
    expect(pressedOf(d)).toBe(true)
    back(d, 'ps-member', 'ai')
    expect(pressedOf(d)).toBeUndefined()
    back(d, 'ps-owner', 'human')
    expect(pressedOf(d)).toBeUndefined()
    back(d, 'hubspot', 'external')
    expect(pressedOf(d)).toBeUndefined()
    back(d, 'acb:rules', 'external')
    expect(pressedOf(d)).toBeUndefined()
  })

  it('only the row that moved the state counts: the member\'s later field change on what the AI brought there does not', () => {
    const d = recordOf('1000000002')
    back(d, 'ps-member', 'ai')
    entry(d, { from: 'open', to: 'open', actorId: 'ps-member', actorKind: 'human' })
    expect(pressedOf(d)).toBeUndefined()
  })

  it('through a plugin screen: only one whose writes the door lets through on a press alone (an older screen may write without one)', () => {
    const d = recordOf('1000000002')
    // sample-sales 0.1.0's screen is written for an app before the press mark: it never counts.
    back(d, 'ps-member', 'human', { plugin: 'sample-sales', version: '0.1.0' })
    expect(pressedOf(d)).toBeUndefined()
    // A version not on the shelf (cannot be told): not counted either.
    back(d, 'ps-member', 'human', { plugin: 'sample-sales', version: '9.9.9' })
    expect(pressedOf(d)).toBeUndefined()
  })
})

describe('「画面に出す物」 (F20, record-switch-work.test.ts): a step run by itself stops with the member’s やること, unless required', () => {
  it('off: no ai_turn step listed or claimed for them; required: listed again', async () => {
    const a = recordOf('1000000001')
    const workTurns = () => (services.pluginSteps.turns(member).value.turns as Json[]).filter(t => t.step === 'work')
    const set = (value: string) => expect(services.recordSwitches.setMine(member, { switch: 'tasks', value }).ok).toBe(true)
    const mark = (id: string, required: boolean) => companyData.forCompany(CO).tasks.setRequiredWork('plugin-step', id, required, 'ps-owner', new Date().toISOString())
    const claimWork = () => services.aiRuns.claim(member, { recordId: a, step: 'sample-sales__work', deviceId: 'device-ps-f20', conversationId: 'conv-ps-f20' })
    expect(workTurns().length).toBeGreaterThan(0)
    set('off')
    try {
      expect(workTurns()).toEqual([])
      expect(await claimWork()).toMatchObject({ ok: false, body: { code: 'NOT_AI_TURN' } })
      // A person's button marked required runs nothing by itself: no note — until the company starts it by itself.
      mark('sample-sales__propose', true)
      expect(services.recordSwitches.mine(member).switches.tasks.requiredRuns).toBeUndefined()
      expect(services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { autoStart: true }).ok).toBe(true)
      expect(services.recordSwitches.mine(member).switches.tasks.requiredRuns).toBe(true)
      expect(services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { autoStart: false }).ok).toBe(true)
      mark('sample-sales__propose', false)
      // Another step's mark does not reach it; its own does (the admin's list names it).
      mark('sample-sales__reflect_meeting', true)
      expect(workTurns()).toEqual([])
      expect(services.recordSwitchWork.list(owner).value.work).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'plugin-step', id: 'sample-sales__work', required: false })]))
      expect(services.recordSwitchWork.set(owner, { kind: 'plugin-step', id: 'sample-sales__work', required: true }).ok).toBe(true)
      expect(workTurns().length).toBeGreaterThan(0)
      expect(services.recordSwitches.mine(member).switches.tasks.requiredRuns).toBe(true)
    } finally {
      set('on')
      mark('sample-sales__reflect_meeting', false)
      mark('sample-sales__work', false)
    }
  })
})

describe("a person's consultation: the plugin's power stays the step's", () => {
  it('bound to a started person step: only its operations and roles, a company Skill never widens it, for good', async () => {
    const d = recordOf('1000000007')
    const conv = 'conv-ps-person'
    const consult = { kind: 'ai' as const, source: 'claude-code', conversationId: conv, runId: null }
    const refreshIn = () => services.pluginOperations.run(member, consult, 'sample-sales', d, 'refresh_deal', {})
    // An ordinary consultation: as before.
    expect(await refreshIn()).not.toEqual(NOT_IN_STEP)
    expect(await services.pluginRunGate.allowsConnectorRole(member, null, 'mail.read', conv)).toBe(true)
    // Only a person step whose work was started (pinned) binds.
    expect(services.pluginSteps.bindConsultation(member, { conversationId: conv, recordId: d, pluginId: 'sample-sales', step: 'work' })).toMatchObject({ ok: false, kind: 'not-found' })
    expect(services.pluginSteps.bindConsultation(member, { conversationId: conv, recordId: recordOf('1000000001'), pluginId: 'sample-sales', step: 'prepare' })).toMatchObject({ ok: false, kind: 'not-found' })
    // `prepare` (tools [records], no connector roles) runs the company Skill: no plugin operation, no role.
    expect(services.pluginSteps.bindConsultation(member, { conversationId: conv, recordId: d, pluginId: 'sample-sales', step: 'prepare' })).toMatchObject({ ok: true })
    expect(await refreshIn()).toEqual(NOT_IN_STEP)
    expect(await services.pluginRunGate.allowsConnectorRole(member, null, 'mail.read', conv)).toBe(false)
    expect((await services.plugins.aiTools(member, 'act', null, conv)).value.plugins).toEqual([])
    // Never rebound to another step; another member's consultation of the same id is not bound.
    expect(services.pluginSteps.bindConsultation(member, { conversationId: conv, recordId: d, pluginId: 'sample-sales', step: 'fixed' })).toMatchObject({ ok: false, body: { code: 'CONSULTATION_BOUND' } })
    expect(await services.pluginRunGate.allowsConnectorRole(owner, null, 'mail.read', conv)).toBe(true)
    // The app asks which step it is (its writes go only to the step's deliverable folder): only its own member is told.
    expect(services.pluginSteps.consultationOf(member, conv).value.step).toEqual({ recordId: d, pluginId: 'sample-sales', step: 'prepare', deliverableFolder: '提案書を用意する' })
    expect(services.pluginSteps.consultationOf(owner, conv).value.step).toBeNull()
    expect(services.pluginSteps.consultationOf(outsider, conv).value.step).toBeNull()
    expect(services.pluginSteps.consultationOf(member, 'conv-never-bound').value.step).toBeNull()
  })
})

describe('a member who does not use the plugin (plugins.md "Who uses it")', () => {
  it('a consultation has nothing that writes; the step they were handed keeps its own', async () => {
    const d = recordOf('1000000007')
    companyData.forCompany(CO).pluginSteps.bindConsultation({ userId: member.userId, conversationId: 'conv-ps-not-user', recordId: d, pluginId: 'sample-sales', step: 'propose', at: ts() })
    const writes = async (conv: string) => ((await services.plugins.aiTools(member, 'act', null, conv)).value.plugins as Json[]).flatMap(p => p.operations).filter((o: Json) => o.kind !== 'read').map((o: Json) => o.name)
    const step = await writes('conv-ps-not-user')
    expect(step).toContain('update_deal')
    const uses = vi.spyOn(services.pluginUse, 'uses').mockReturnValue(false)
    try { expect([await writes('conv-ps-free'), await writes('conv-ps-not-user')]).toEqual([[], step]) } finally { uses.mockRestore() }
  })
})

describe('another company never sees it', () => {
  it('the record, the plugin and the turns are missing there', async () => {
    const d = recordOf('1000000007')
    expect(services.pluginSteps.stepsOn(outsider, d)).toMatchObject({ ok: false, kind: 'not-found' })
    expect(await services.pluginSteps.startPerson(outsider, d, 'sample-sales', 'prepare')).toMatchObject({ ok: false, kind: 'not-found' })
    expect(services.pluginSteps.turns(outsider).value.turns).toEqual([])
    expect(services.pluginSteps.stepSkills(outsider, 'sample-sales')).toMatchObject({ ok: false, kind: 'not-found' })
    expect(await services.aiRuns.claim(outsider, { recordId: d, step: 'sample-sales__work', deviceId: 'device-ps-other', conversationId: 'conv-x' }))
      .toMatchObject({ ok: false, kind: 'not-found' })
  })
})

describe('a meeting read moves its まとまり to the business plugin\'s step (no guessing)', () => {
  const stateOf = (id: string) => (db.prepare('SELECT state, version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json)
  const setState = (id: string, state: string) => db.prepare('UPDATE record_state SET state = ?, version = version + 1 WHERE company_id = ? AND record_id = ?').run(state, CO, id)
  let n = 0
  /** A meeting being read (or its まとまり's part being done), assigned to `assignee`, linked to `bundle`. */
  function meeting(bundle: string | null, state = 'reading', assignee = member.userId, members: string[] | null = null): string {
    const handle = companyData.forCompany(CO)
    ensureCoreTypes(handle.records, ts())
    const id = `meeting-ps${String(++n).padStart(8, '0')}`
    const typeVersion = (db.prepare("SELECT MAX(version) AS v FROM record_types WHERE company_id = ? AND name = 'meeting'").get(CO) as Json).v
    handle.records.upsert({ id, type: 'meeting', typeVersion, scopeId: null, path: null, folder: null, personalOwner: null, members, title: `商談 ${n}`, summary: '', createdAt: ts(), updatedAt: ts(), removedAt: null })
    if (members) handle.records.addMembers(id, members, member.userId, ts())
    handle.records.writeState({ recordId: id, state, fields: JSON.stringify({ assignee }), version: 1, updatedAt: ts() }, 0)
    if (bundle) handle.records.replaceLinks(id, [{ sourceId: id, name: 'bundle', position: 0, targetId: bundle, targetPath: null }])
    return id
  }
  const aiOf = (who: Json) => ({ kind: 'ai' as const, source: 'claude-code', conversationId: `conv-meet-${who.userId}`, runId: null })
  /** Whether a run of `reflect_meeting` on the deal is one a person asked for (the approvals ask it before a settled create is asked again). */
  const askedOn = (deal: string, who: Json = member): boolean => {
    const id = `run-ps-asked-${String(++n).padStart(4, '0')}`
    insertRun(companyData.forCompany(CO).aiRuns, {
      id, subject: { kind: 'record', id: deal }, step: 'sample-sales__reflect_meeting', userId: member.userId, state: 'done', deviceId: 'device-ps-asked', conversationId: `conv-${id}`,
      claimExpiresAt: new Date(Date.now() + 600_000).toISOString(), pluginVersion: null, stepsVersion: null, procedure: null, createdAt: ts(), updatedAt: ts(),
    })
    const { asked, unpressed } = services.pluginSteps.callOf(who, { kind: 'ai', runId: id, conversationId: null })
    // A まとまり's step goes on with work people see already.
    expect(unpressed).toBe(false)
    return asked
  }
  const finish = (who: Json, id: string, action = 'finish_reading') =>
    services.recordEngine.act(who, aiOf(who), id, action, { expectedVersion: 1, ...(action === 'finish_reading' ? { args: { summary_text: '要約' } } : {}) })

  it('read → the deal moves to after_meeting by the AI for the reader, its note naming the meeting; the step is the AI\'s turn now', async () => {
    const deal = recordOf('1000000002')
    setState(deal, 'talking')
    const m = meeting(deal)
    expect(await finish(member, m)).toMatchObject({ ok: true })
    expect(stateOf(deal).state).toBe('after_meeting')
    const entries = services.recordEngine.history(member, deal).value.entries as Json[]
    const last = entries[entries.length - 1]
    expect(last).toMatchObject({ action: 'meeting_held', actorId: member.userId, actorKind: 'ai' })
    expect(last.note).toContain(m)
    const turn = (services.pluginSteps.turns(member).value.turns as Json[]).find(t => t.recordId === deal && t.step === 'reflect_meeting')
    expect(turn).toBeDefined()
    // The AI read it by itself: nobody pressed, and the run is one nobody asked for.
    expect(turn.pressed).toBeUndefined()
    expect(askedOn(deal)).toBe(false)
    setState(deal, 'talking')
  })

  it('a members-only meeting: the deal moves the same way, its note naming no meeting (the deal\'s readers are not on the list)', async () => {
    const deal = recordOf('1000000002')
    setState(deal, 'talking')
    const m = meeting(deal, 'reading', member.userId, [member.userId])
    expect(await finish(member, m)).toMatchObject({ ok: true })
    expect(stateOf(deal).state).toBe('after_meeting')
    const entries = services.recordEngine.history(member, deal).value.entries as Json[]
    const last = entries[entries.length - 1]
    expect(last).toMatchObject({ action: 'meeting_held', note: '会議を読んだあと' })
    expect(last.note).not.toContain(m)
    setState(deal, 'talking')
  })

  it('a meeting in an audience (records.md "Audiences"): its note names no meeting either', async () => {
    const deal = recordOf('1000000002')
    setState(deal, 'talking')
    const m = meeting(deal)
    db.prepare("INSERT INTO record_audiences (company_id, id, created_at, created_by) VALUES (?, 'ps-aud', ?, 'x')").run(CO, ts())
    db.prepare("INSERT INTO record_audience_subjects (company_id, audience_id, subject_type, subject_id, added_at, added_by) VALUES (?, 'ps-aud', 'user', ?, ?, 'x')").run(CO, member.userId, ts())
    db.prepare("UPDATE records SET audience_id = 'ps-aud' WHERE company_id = ? AND id = ?").run(CO, m)
    expect(await finish(member, m)).toMatchObject({ ok: true })
    expect(stateOf(deal).state).toBe('after_meeting')
    const last = (services.recordEngine.history(member, deal).value.entries as Json[]).at(-1)
    expect(last).toMatchObject({ action: 'meeting_held', note: '会議を読んだあと' })
    setState(deal, 'talking')
  })

  it('a meeting in a place only some read (a private folder or a read-restricted place): its note names no meeting either', async () => {
    const deal = recordOf('1000000002')
    setState(deal, 'talking')
    // 営業部/役員会: a gate the member reads (server.md "Groups"; the private folder row stands for both kinds).
    const at = ts()
    db.prepare("INSERT INTO scopes (id, company_id, path, kind, department_id, repo_id, created_at) VALUES ('ps-gate', ?, '営業部/役員会', 'folder', NULL, 'ps-gate-repo', ?)").run(CO, at)
    db.prepare("INSERT INTO scope_rules (id, company_id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('ps-gate-1', ?, 'ps-gate', 'everyone', NULL, 0, 0, ?)").run(CO, at)
    db.prepare("INSERT INTO scope_rules (id, company_id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('ps-gate-2', ?, 'ps-gate', 'user', ?, 1, 1, ?)").run(CO, member.userId, at)
    try {
      const m = meeting(deal)
      db.prepare("UPDATE records SET folder = '営業部/役員会' WHERE company_id = ? AND id = ?").run(CO, m)
      expect(await finish(member, m)).toMatchObject({ ok: true })
      expect(stateOf(deal).state).toBe('after_meeting')
      const entries = services.recordEngine.history(member, deal).value.entries as Json[]
      const last = entries[entries.length - 1]
      expect(last).toMatchObject({ action: 'meeting_held', note: '会議を読んだあと' })
    } finally {
      db.prepare("DELETE FROM scope_rules WHERE company_id = ? AND scope_id = 'ps-gate'").run(CO)
      db.prepare("DELETE FROM scopes WHERE company_id = ? AND id = 'ps-gate'").run(CO)
      setState(deal, 'talking')
    }
  })

  it('the まとまり chosen later by a person: the meeting stays read, no AI run of its own, and the deal moves the same way', async () => {
    const deal = recordOf('1000000002')
    const m = meeting(null, 'read')
    const runs = () => (db.prepare('SELECT COUNT(*) AS n FROM ai_runs WHERE company_id = ? AND record_id = ?').get(CO, m) as Json).n as number
    const linked = await services.minutes.linkBundle(member, { kind: 'human', source: null }, m, { bundleId: deal })
    expect(linked, JSON.stringify(linked)).toMatchObject({ ok: true })
    expect(stateOf(m).state).toBe('read')
    expect(runs()).toBe(0)
    expect(stateOf(deal).state).toBe('after_meeting')
    const entries = services.recordEngine.history(member, deal).value.entries as Json[]
    expect(entries[entries.length - 1]).toMatchObject({ action: 'meeting_held', actorId: member.userId, actorKind: 'ai' })
    // Their own press put it there: it does not wait behind what the AI began by itself.
    expect((services.pluginSteps.turns(member).value.turns as Json[]).find(t => t.recordId === deal && t.step === 'reflect_meeting')).toMatchObject({ pressed: true })
    // Its run is one they asked for — theirs, not another member's.
    expect(askedOn(deal)).toBe(true)
    expect(askedOn(deal, owner)).toBe(false)
    setState(deal, 'talking')
    // Chosen again (a まとまり was there): only the link changes, nothing moves a second time.
    expect(await services.minutes.linkBundle(member, { kind: 'human', source: null }, m, { bundleId: deal })).toMatchObject({ ok: true })
    expect(stateOf(deal).state).toBe('talking')
    // Linked before the reading: the reading's finish moves it, not the link.
    const early = meeting(null, 'received')
    expect(await services.minutes.linkBundle(member, { kind: 'human', source: null }, early, { bundleId: deal })).toMatchObject({ ok: true })
    expect(stateOf(deal).state).toBe('talking')
  })

  /** Linked while the move after it fails on the way (its way there is gone for that moment): the link stands. */
  async function linkOnly(m: string, deal: string) {
    const swap = (from: string, to: string) => db.prepare("UPDATE record_types SET definition = replace(definition, ?, ?) WHERE company_id = ? AND name = 'deal'").run(from, to, CO)
    swap('"after_meeting"', '"after_meeting_"')
    try { expect(await services.minutes.linkBundle(member, { kind: 'human', source: null }, m, { bundleId: deal })).toMatchObject({ ok: true }) } finally { swap('"after_meeting_"', '"after_meeting"') }
  }

  it('linked but the move failed: told to whom the deal is, and ［もう一度］ makes it once, however often and from wherever it is pressed', async () => {
    const deal = recordOf('1000000002')
    setState(deal, 'talking')
    const m = meeting(null, 'read')
    const after = async (who: Json, id = m) => (await services.pluginSteps.afterMeeting(who, id)).value.notStarted as boolean
    expect(await after(member)).toBe(false)
    await linkOnly(m, deal)
    expect(stateOf(deal).state).toBe('talking')
    expect(await after(member)).toBe(true)
    // Not whose the deal is, and not another company's.
    expect(await after(owner)).toBe(false)
    expect(await after(outsider)).toBe(false)
    const version = stateOf(deal).version
    const pressed = await Promise.all([1, 2].map(() => services.pluginSteps.startAfterMeetingAgain(member, m)))
    // Said to have moved it by the one press that did.
    expect(pressed.map(p => p.value).sort((a, b) => Number(b.started) - Number(a.started))).toEqual([{ notStarted: false, started: true }, { notStarted: false, started: false }])
    expect(stateOf(deal)).toEqual({ state: 'after_meeting', version: version + 1 })
    expect((services.pluginSteps.turns(member).value.turns as Json[]).find(t => t.recordId === deal && t.step === 'reflect_meeting')).toMatchObject({ pressed: true })
    // Done and gone on: the deal is back where it may move again, and this meeting never asks a second time.
    await services.recordEngine.act(member, aiOf(member), deal, 'reflected', { expectedVersion: stateOf(deal).version })
    setState(deal, 'talking')
    expect(await after(member)).toBe(false)
    expect(await services.pluginSteps.startAfterMeetingAgain(member, m)).toEqual({ ok: true, value: { notStarted: false, started: false } })
    expect(stateOf(deal).state).toBe('talking')
  })

  it('［もう一度］ only moves the まとまり: a step the company starts by itself, asked for already, is not asked a second time', async () => {
    const deal = recordOf('1000000002')
    setState(deal, 'talking')
    services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { autoStart: true })
    const asked = () => db.prepare("SELECT requested_at, meeting_id, done_at FROM plugin_step_requests WHERE company_id = ? AND record_id = ? AND step = 'propose'").get(CO, deal) as Json | undefined
    try {
      db.prepare('DELETE FROM plugin_step_requests WHERE company_id = ? AND record_id = ?').run(CO, deal)
      const m = meeting(null, 'read')
      await linkOnly(m, deal)
      db.prepare('UPDATE plugin_step_requests SET done_at = ? WHERE company_id = ? AND record_id = ?').run(ts(), CO, deal)
      const done = asked()
      expect(done).toMatchObject({ meeting_id: m, done_at: expect.any(String) })
      expect(await services.pluginSteps.startAfterMeetingAgain(member, m)).toEqual({ ok: true, value: { notStarted: false, started: true } })
      expect(stateOf(deal).state).toBe('after_meeting')
      expect(asked()).toEqual(done)
      // Never asked (it failed before that): asked now.
      setState(deal, 'talking')
      const lost = meeting(null, 'read')
      await linkOnly(lost, deal)
      db.prepare("DELETE FROM record_ledger WHERE company_id = ? AND record_id = ? AND action = 'meeting_held'").run(CO, deal)
      db.prepare('DELETE FROM plugin_step_requests WHERE company_id = ? AND record_id = ?').run(CO, deal)
      expect(await services.pluginSteps.startAfterMeetingAgain(member, lost)).toEqual({ ok: true, value: { notStarted: false, started: true } })
      expect(asked()).toMatchObject({ meeting_id: lost, done_at: null })
    } finally {
      services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { autoStart: false })
      db.prepare('DELETE FROM plugin_step_requests WHERE company_id = ? AND record_id = ?').run(CO, deal)
      setState(deal, 'talking')
    }
  })

  it('written on since the meeting (a person, their AI, the outside system), or before the plugin was turned on: not offered', async () => {
    const deal = recordOf('1000000002')
    const after = async (m: string) => (await services.pluginSteps.afterMeeting(member, m)).value.notStarted as boolean
    setState(deal, 'talking')
    const m = meeting(null, 'read')
    await linkOnly(m, deal)
    expect(await after(m)).toBe(true)
    const v = stateOf(deal).version + 1
    const write = (kind: string, runId: string | null) => companyData.forCompany(CO).records.appendLedger({
      recordId: deal, version: v, action: 'edit', fromState: 'talking', toState: 'talking', actorId: member.userId, actorKind: kind as 'human' | 'ai' | 'external', actorSource: null, at: ts(), note: '',
      changes: [], attachments: [], decision: null, isDecision: false, typeVersion: null, reversesVersion: null, proposedBy: null, conversationId: null, runId,
    })
    const unwrite = () => db.prepare('DELETE FROM record_ledger WHERE company_id = ? AND record_id = ? AND version = ?').run(CO, deal, v)
    for (const [kind, runId, offered] of [['human', null, false], ['external', null, false], ['ai', null, false], ['ai', 'run-x', true]] as const) {
      write(kind, runId)
      try {
        expect(await after(m), `${kind} ${runId}`).toBe(offered)
        if (!offered) {
          expect(await services.pluginSteps.startAfterMeetingAgain(member, m)).toEqual({ ok: true, value: { notStarted: false, started: false } })
          expect(stateOf(deal).state).toBe('talking')
        }
      } finally { unwrite() }
    }
    const on = db.prepare("SELECT rowid, at FROM plugin_history WHERE company_id = ? AND plugin_id = 'sample-sales' AND action = 'enable'").all(CO) as Json[]
    expect(on.length).toBeGreaterThan(0)
    db.prepare("UPDATE plugin_history SET at = '2999-01-01T00:00:00.000Z' WHERE company_id = ? AND plugin_id = 'sample-sales' AND action = 'enable'").run(CO)
    try { expect(await after(m)).toBe(false) } finally { for (const h of on) db.prepare('UPDATE plugin_history SET at = ? WHERE rowid = ?').run(h.at, h.rowid) }
    expect(await after(m)).toBe(true)
  })

  it('a meeting moved to another まとまり, or linked long ago, is not said to have failed', async () => {
    const deal = recordOf('1000000002')
    const other = recordOf('1000000001')
    setState(deal, 'talking')
    const moved = meeting(null, 'read')
    expect(await services.minutes.linkBundle(member, { kind: 'human', source: null }, moved, { bundleId: other })).toMatchObject({ ok: true })
    expect(await services.minutes.linkBundle(member, { kind: 'human', source: null }, moved, { bundleId: deal })).toMatchObject({ ok: true })
    expect(await services.pluginSteps.afterMeeting(member, moved)).toEqual({ ok: true, value: { notStarted: false } })
    const old = meeting(null, 'read')
    await linkOnly(old, deal)
    expect(await services.pluginSteps.afterMeeting(member, old)).toEqual({ ok: true, value: { notStarted: true } })
    const at = db.prepare('UPDATE record_ledger SET at = ? WHERE company_id = ? AND record_id = ?')
    at.run('2025-12-01T00:00:00.000Z', CO, deal)
    at.run('2026-01-01T00:00:00.000Z', CO, old)
    expect(await services.pluginSteps.afterMeeting(member, old)).toEqual({ ok: true, value: { notStarted: false } })
  })

  describe('what a meeting should have begun and did not: the clock begins it, and only then a person is told', () => {
    const MIN = 60_000
    const deal = () => recordOf('1000000002')
    /** The meeting was read or linked `minutes` ago, and nobody wrote on the deal since. */
    const ago = (m: string, minutes: number) => {
      db.prepare("UPDATE record_ledger SET at = '2025-12-01T00:00:00.000Z' WHERE company_id = ? AND record_id = ?").run(CO, deal())
      db.prepare('UPDATE record_ledger SET at = ? WHERE company_id = ? AND record_id = ?').run(new Date(Date.now() - minutes * MIN).toISOString(), CO, m)
    }
    const tick = async () => { expect(await services.serverClock.runOnce()).toMatchObject({ ran: true, failedCompanies: 0 }) }
    const told = (who: Json, m: string) => (services.notifications.list(who).value.items as Json[]).filter(i => i.kind === 'after_meeting_not_started' && i.recordId === m)
    /** Read by the owner, whose the deal is not: the engine refuses their move, and lets its person's. */
    const readByOwner = async (members: string[] | null = null) => {
      const m = meeting(deal(), 'reading', owner.userId, members)
      expect(await finish(owner, m)).toMatchObject({ ok: true })
      return m
    }
    /** The deal's type with its move to the step changed, for `during`. */
    const withMove = async (change: (actions: Json) => Json, during: () => Promise<void>) => {
      const row = db.prepare("SELECT version, definition FROM record_types WHERE company_id = ? AND name = 'deal' ORDER BY version DESC LIMIT 1").get(CO) as Json
      const def = JSON.parse(row.definition)
      const put = (text: string) => db.prepare("UPDATE record_types SET definition = ? WHERE company_id = ? AND name = 'deal' AND version = ?").run(text, CO, row.version)
      put(JSON.stringify({ ...def, actions: change(def.actions) }))
      try { await during() } finally { put(row.definition) }
    }
    // The business was on long before these meetings.
    let on: Json[] = []
    let types: Json[] = []
    beforeAll(() => {
      on = db.prepare('SELECT rowid, at FROM plugin_history WHERE company_id = ?').all(CO) as Json[]
      types = db.prepare('SELECT rowid, created_at FROM record_types WHERE company_id = ?').all(CO) as Json[]
      db.prepare("UPDATE plugin_history SET at = '2025-01-01T00:00:00.000Z' WHERE company_id = ?").run(CO)
      db.prepare("UPDATE record_types SET created_at = '2025-01-01T00:00:00.000Z' WHERE company_id = ?").run(CO)
    })
    afterAll(() => {
      for (const h of on) db.prepare('UPDATE plugin_history SET at = ? WHERE rowid = ?').run(h.at, h.rowid)
      for (const t of types) db.prepare('UPDATE record_types SET created_at = ? WHERE rowid = ?').run(t.created_at, t.rowid)
    })
    beforeEach(() => { setState(deal(), 'talking') })
    // Nothing of one test is left for the next one's clock.
    afterEach(() => {
      setState(deal(), 'talking')
      db.prepare("UPDATE record_ledger SET at = '2025-12-01T00:00:00.000Z' WHERE company_id = ? AND record_id LIKE 'meeting-ps%'").run(CO)
    })

    it('failed on the way: begun once by the clock, for whoever linked it, and nobody is told', async () => {
      const m = meeting(null, 'read')
      await linkOnly(m, deal())
      const { version } = stateOf(deal())
      ago(m, 1)
      await tick()
      expect(stateOf(deal())).toEqual({ state: 'talking', version })
      ago(m, 5)
      await tick()
      expect(stateOf(deal())).toEqual({ state: 'after_meeting', version: version + 1 })
      expect((services.recordEngine.history(member, deal()).value.entries as Json[]).at(-1)).toMatchObject({ action: 'meeting_held', actorId: member.userId, actorKind: 'ai' })
      // Done and gone on: never a second time for this meeting.
      await services.recordEngine.act(member, aiOf(member), deal(), 'reflected', { expectedVersion: version + 1 })
      setState(deal(), 'talking')
      await tick()
      expect(stateOf(deal()).state).toBe('talking')
      expect(told(member, m)).toEqual([])
    })

    it('still not begun after half an hour: told once to whose the deal is, whose press begins it, and over once it began', async () => {
      const m = await readByOwner()
      ago(m, 20)
      await tick()
      expect(told(member, m)).toEqual([])
      ago(m, 31)
      await tick()
      await tick()
      expect(told(member, m)).toEqual([expect.objectContaining({
        read: false, recordId: m, text: `「商談 ${n}」のあとの準備が、まだ始まっていません。会議を開いて［もう一度］を押してください`,
        desktop: { title: '会議のあとの準備が始まっていません', body: `商談 ${n}` },
      })])
      expect(told(member, m)[0].settled).toBeUndefined()
      // Told to the app over a night or a weekend too: it says when to interrupt, and this goes by itself once it is over.
      db.prepare("UPDATE notifications SET created_at = ? WHERE company_id = ? AND record_id = ?").run(new Date(Date.now() - 60 * 60 * MIN).toISOString(), CO, m)
      expect(told(member, m)[0].desktop).toBeDefined()
      // The way gone meanwhile: the meeting offers no ［もう一度］, so nothing asks for it.
      await withMove(() => ({}), async () => { expect(told(member, m)).toEqual([expect.objectContaining({ settled: true })]) })
      expect(told(owner, m)).toEqual([])
      expect(await services.pluginSteps.startAfterMeetingAgain(member, m)).toEqual({ ok: true, value: { notStarted: false, started: true } })
      expect(told(member, m)).toEqual([expect.objectContaining({ settled: true })])
      expect(told(member, m)[0].desktop).toBeUndefined()
      await tick()
      expect(told(member, m)).toHaveLength(1)
    })

    it('never told: no deal, a deal with no way to a step, two ways, a press that would be refused, gone on by hand, or too old', async () => {
      const quiet = async (m: string, why: string) => { await tick(); expect([member, owner].flatMap(w => told(w, m)), why).toEqual([]); expect(stateOf(deal()).state, why).not.toBe('after_meeting') }
      const alone = meeting(null)
      expect(await finish(member, alone)).toMatchObject({ ok: true })
      ago(alone, 60)
      await quiet(alone, 'no deal')

      // A meeting the deal's person does not read: nothing of it reaches them, not even that it was.
      const theirs = await readByOwner([owner.userId])
      ago(theirs, 60)
      await quiet(theirs, 'not theirs to read')
      expect(db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE company_id = ? AND record_id = ? AND user_id = ? AND kind = 'after_meeting_not_started'").get(CO, theirs, member.userId)).toEqual({ n: 0 })
      expect(await services.pluginSteps.afterMeeting(member, theirs)).toEqual({ ok: true, value: { notStarted: false } })

      const m = await readByOwner()
      ago(m, 60)
      await withMove(a => Object.fromEntries(Object.entries(a).filter(([name]) => name !== 'meeting_held')), () => quiet(m, 'nothing begins after a meeting'))
      await withMove(a => ({ ...a, meeting_held_again: a.meeting_held }), () => quiet(m, 'two ways'))
      await withMove(a => ({ ...a, meeting_held: { ...a.meeting_held, who: ['ai', 'role:nobody'] } }), () => quiet(m, 'their press would be refused'))
      db.prepare('UPDATE record_ledger SET at = ? WHERE company_id = ? AND record_id = ? AND version = (SELECT MAX(version) FROM record_ledger WHERE company_id = ? AND record_id = ?)').run(ts(), CO, deal(), CO, deal())
      await quiet(m, 'gone on by hand')
      ago(m, 25 * 60)
      await quiet(m, 'too old')
      // The same meeting, nothing of that: told (what the lines above rest on).
      ago(m, 60)
      await tick()
      expect(told(member, m)).toHaveLength(1)
    })

    it('the work begun late is one the person asked for when their own press linked the meeting, not when a plugin\'s screen did', async () => {
      for (const via of [null, '{"plugin":"sample-sales","version":"0.1.0"}']) {
        const m = meeting(null, 'read')
        await linkOnly(m, deal())
        ago(m, 5)
        db.prepare('UPDATE record_ledger SET via = ? WHERE company_id = ? AND record_id = ?').run(via, CO, m)
        expect(await services.pluginSteps.startLate(CO, 10)).toEqual([])
        expect(stateOf(deal()).state).toBe('after_meeting')
        expect(askedOn(deal()), String(via)).toBe(via === null)
        setState(deal(), 'talking')
      }
    })

    it('a version or a type that came after the meeting: the clock takes up none of the earlier ones, tells nobody, and does what comes later', async () => {
      const at = (minutes: number) => new Date(Date.now() - minutes * MIN).toISOString()
      const version = {
        come: () => companyData.forCompany(CO).plugins.addHistory({ id: 'ps-later', pluginId: 'sample-sales', action: 'change', at: at(40), by: owner.userId, change: '{}' }),
        gone: () => db.prepare("DELETE FROM plugin_history WHERE company_id = ? AND id = 'ps-later'").run(CO),
      }
      const type = {
        come: () => db.prepare("UPDATE record_types SET created_at = ? WHERE company_id = ? AND name = 'deal' AND version = (SELECT MAX(version) FROM record_types WHERE company_id = ? AND name = 'deal')").run(at(40), CO, CO),
        gone: () => db.prepare("UPDATE record_types SET created_at = '2025-01-01T00:00:00.000Z' WHERE company_id = ? AND name = 'deal'").run(CO),
      }
      for (const [what, later] of Object.entries({ version, type })) {
        const m = meeting(null, 'read')
        await linkOnly(m, deal())
        ago(m, 60)
        later.come()
        try {
          await tick()
          expect(stateOf(deal()).state, what).toBe('talking')
          expect(told(member, m), what).toEqual([])
          // ［もう一度］ on the meeting is there as before.
          expect(await services.pluginSteps.afterMeeting(member, m), what).toEqual({ ok: true, value: { notStarted: true } })
          ago(m, 5)
          await tick()
          expect(stateOf(deal()).state, what).toBe('after_meeting')
          setState(deal(), 'talking')
          ago(m, 25 * 60)
        } finally { later.gone() }
      }
    })

    it('while the AI is stopped (everyone\'s, or a member\'s own) the clock begins nothing and tells nobody; released, it does', async () => {
      const m = meeting(null, 'read')
      await linkOnly(m, deal())
      const theirs = await readByOwner()
      const under = async (body: Json, during: () => Promise<void>) => {
        const before = new Set((services.agentStops.get(owner).value.active as Json[]).map(s => s.id))
        const mine = (services.agentStops.stop(owner, body).value.active as Json[]).filter(s => !before.has(s.id))
        expect(mine).toHaveLength(1)
        try { await during() } finally { for (const s of mine) services.agentStops.release(owner, s.id) }
      }
      for (const body of [{}, { userId: member.userId }]) {
        await under(body, async () => {
          ago(m, 60)
          ago(theirs, 60)
          await tick()
          expect(stateOf(deal()).state).toBe('talking')
          expect([m, theirs].flatMap(id => told(member, id))).toEqual([])
        })
      }
      await tick()
      expect(stateOf(deal()).state).toBe('after_meeting')
    })

    it('somebody goes on by hand while the clock looks: theirs stands, the clock moves nothing over it', async () => {
      const m = meeting(null, 'read')
      await linkOnly(m, deal())
      ago(m, 5)
      const refresh = services.pluginShelf.refreshStops
      const spy = vi.spyOn(services.pluginShelf, 'refreshStops').mockImplementation(async () => {
        await refresh()
        db.prepare('UPDATE record_ledger SET at = ? WHERE company_id = ? AND record_id = ? AND version = (SELECT MAX(version) FROM record_ledger WHERE company_id = ? AND record_id = ?)').run(ts(), CO, deal(), CO, deal())
      })
      try { expect(await services.pluginSteps.startLate(CO, 10)).toEqual([]) } finally { spy.mockRestore() }
      expect(stateOf(deal()).state).toBe('talking')
    })

    it('someone wrote on the deal in the very moment: moved from where it is then', async () => {
      const act = services.recordEngine.act
      let lost = 0
      const spy = vi.spyOn(services.recordEngine, 'act').mockImplementation((...a: unknown[]) =>
        (a[3] === 'meeting_held' && lost++ === 0 ? Promise.resolve({ ok: false, kind: 'conflict', body: { error: '', code: 'VERSION_CONFLICT' } }) : act(...a)))
      try { expect(await services.minutes.linkBundle(member, { kind: 'human', source: null }, meeting(null, 'read'), { bundleId: deal() })).toMatchObject({ ok: true }) } finally { spy.mockRestore() }
      expect(lost).toBe(2)
      expect(stateOf(deal()).state).toBe('after_meeting')
    })
  })

  it('no まとまり, already the AI\'s turn, no permission, or two ways there → nothing (the meeting is still read)', async () => {
    const deal = recordOf('1000000002')
    expect(stateOf(deal).state).toBe('talking')
    expect(await finish(member, meeting(null))).toMatchObject({ ok: true })
    expect(stateOf(deal).state).toBe('talking')
    // The reader (an owner who is not the deal's assignee) may not move it: the engine's who decides.
    expect(await finish(owner, meeting(deal, 'reading', owner.userId))).toMatchObject({ ok: true })
    expect(stateOf(deal).state).toBe('talking')
    // Already at an ai_turn step's state (this one, or `work`'s open): nothing more.
    for (const at of ['after_meeting', 'open']) {
      setState(deal, at)
      const before = stateOf(deal).version
      expect(await finish(member, meeting(deal))).toMatchObject({ ok: true })
      expect(stateOf(deal)).toMatchObject({ state: at, version: before })
    }
    setState(deal, 'talking')
    // Two actions lead there: no guessing.
    const row = db.prepare("SELECT version, definition FROM record_types WHERE company_id = ? AND name = 'deal' ORDER BY version DESC LIMIT 1").get(CO) as Json
    const def = JSON.parse(row.definition)
    const twin = { ...def, actions: { ...def.actions, meeting_held_again: { ...def.actions.meeting_held, label: 'もう一つ' } } }
    db.prepare("UPDATE record_types SET definition = ? WHERE company_id = ? AND name = 'deal' AND version = ?").run(JSON.stringify(twin), CO, row.version)
    try {
      expect(await finish(member, meeting(deal))).toMatchObject({ ok: true })
      expect(stateOf(deal).state).toBe('talking')
      // A way there the AI may not take is not a second way: the one AI action runs.
      const personOnly = { ...def, actions: { ...def.actions, meeting_held_again: { ...def.actions.meeting_held, who: ['assignee'] } } }
      db.prepare("UPDATE record_types SET definition = ? WHERE company_id = ? AND name = 'deal' AND version = ?").run(JSON.stringify(personOnly), CO, row.version)
      expect(await finish(member, meeting(deal))).toMatchObject({ ok: true })
      expect(stateOf(deal).state).toBe('after_meeting')
      setState(deal, 'talking')
    } finally {
      db.prepare("UPDATE record_types SET definition = ? WHERE company_id = ? AND name = 'deal' AND version = ?").run(row.definition, CO, row.version)
    }
  })
})

describe('a create from a meeting that was settled: a run nobody asked for never asks it again', () => {
  let n = 0
  function meetingOf(): string {
    const { records } = companyData.forCompany(CO)
    ensureCoreTypes(records, ts())
    const id = `meeting-settled${String(++n).padStart(6, '0')}`
    const typeVersion = (db.prepare("SELECT MAX(version) AS v FROM record_types WHERE company_id = ? AND name = 'meeting'").get(CO) as Json).v
    records.upsert({ id, type: 'meeting', typeVersion, scopeId: null, path: null, folder: null, personalOwner: null, members: null, title: `商談 ${n}`, summary: '', createdAt: ts(), updatedAt: ts(), removedAt: null })
    records.writeState({ recordId: id, state: 'read', fields: JSON.stringify({ assignee: member.userId }), version: 1, updatedAt: ts() }, 0)
    return id
  }
  /** A run of `reflect_meeting` going now, of the member's AI; `revises`: a person's 「直す」 of that run. */
  function running(revises?: string): string {
    const id = `run-ps-settled-${String(++n).padStart(4, '0')}`
    insertRun(companyData.forCompany(CO).aiRuns, {
      id, subject: { kind: 'record', id: `deal-settled${String(n).padStart(8, '0')}` }, step: 'sample-sales__reflect_meeting', userId: member.userId, state: 'running', deviceId: 'device-ps-settled',
      conversationId: `conv-${id}`, claimExpiresAt: new Date(Date.now() + 600_000).toISOString(), pluginVersion: null, stepsVersion: null, procedure: null, createdAt: ts(), updatedAt: ts(), ...(revises ? { revises } : {}),
    })
    return id
  }
  const ask = (meetingId: string, title: string, runId: string | null, conversationId: string | null = null) =>
    services.approvals.createOrRequest(member, { kind: 'ai', source: 'claude-code', runId, conversationId }, 'sample-sales', 'create_deal',
      { title, fields: { next_step: '提案書を送る' }, note: '新しい相談があったため', basis: { meetingId, quote: '新しい研修も相談したい' } })
  const SETTLED = { ok: false, kind: 'conflict', body: { code: 'SOURCE_SETTLED', error: expect.stringContaining('別の話なら、その題を結果に書いて本人に知らせて') } }
  const NEW = { ok: true, value: { existing: false } }
  const withdraw = async (r: Json) => expect(await services.approvals.withdraw(member, r.value.approval.id)).toMatchObject({ ok: true })

  for (const [how, settle] of [
    ['approved', (a: Json) => ({ ok: db.prepare("UPDATE record_state SET state = 'approved' WHERE company_id = ? AND record_id = ? AND state = 'pending'").run(CO, a.id).changes === 1 })],
    // The fake outside takes no deal without a stage: pressed, and refused there.
    ['approved, but the outside refused it', async (a: Json) => ({ ok: (await services.approvals.approve(member, a.id, { hash: a.hash, reason: '新しい取引のため' })).body.approval.state === 'failed' })],
    ['sent back', (a: Json) => services.approvals.sendBack(member, a.id, { hash: a.hash, reason: '金額が違う' })],
    ['「同じ案件でした」', (a: Json) => services.approvals.sameAs(member, a.id, { recordId: recordOf('1000000001') })],
    ['withdrawn', (a: Json) => services.approvals.withdraw(member, a.id)],
  ] as const) {
    it(`${how}: refused for a run, by its token or its conversation; taken when the person asked`, async () => {
      const m = meetingOf()
      const made = await ask(m, `決まる案（${how}）`, running())
      expect(made, JSON.stringify(made)).toMatchObject(NEW)
      const done = await settle(made.value.approval)
      expect(done.ok, JSON.stringify(done)).toBe(true)

      const second = running()
      // Another title is still the same meeting's.
      expect(await ask(m, '名前を変えた案', second)).toMatchObject(SETTLED)
      expect(await ask(m, '名前を変えた案', null, `conv-${second}`)).toMatchObject(SETTLED)
      // Another meeting is asked as before.
      expect(await ask(meetingOf(), `別の会議の案（${how}）`, second)).toMatchObject(NEW)
      // The run of what a person's press started (a button of the plugin's screen).
      const spy = vi.spyOn(services.pluginSteps, 'callOf').mockReturnValue({ asked: true, inRun: true, unpressed: false })
      const pressed = await ask(m, `ボタンから（${how}）`, second)
      spy.mockRestore()
      expect(pressed).toMatchObject(NEW)
      await withdraw(pressed)
      // The person asked in a consultation.
      expect(await ask(m, `相談から（${how}）`, null, 'conv-ps-talk')).toMatchObject(NEW)
    })
  }

  describe('until its person presses it, a request nobody asked for is seen by them alone', () => {
    const colleague = { companyId: CO, userId: 'ps-colleague', role: 'member' }
    const manager = { companyId: CO, userId: 'ps-manager', role: 'member' }
    const admin = { companyId: CO, userId: 'ps-admin', role: 'admin' }
    beforeAll(() => {
      for (const m of [colleague, manager, admin]) db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, CO, m.role, ts(), ts())
      for (const m of [member, colleague, manager]) db.prepare('INSERT OR IGNORE INTO department_members (department_id, user_id, company_id, created_at) VALUES (?, ?, ?, ?)').run('ps-d-sales', m.userId, CO, ts())
      db.prepare('INSERT INTO department_managers (department_id, user_id, company_id, created_at) VALUES (?, ?, ?, ?)').run('ps-d-sales', manager.userId, CO, ts())
    })
    /** The roads on which `who` meets the request `id` (its title is 「取引を作る」-like, the same for all): the screens, the lists and their counts, the search, the notices, the AI's tools and what a file is written from (the last two ask the records' service). */
    async function met(who: Json, id: string): Promise<string[]> {
      const { records, recordFind, approvals, decideList, notifications } = services
      const has = (x: unknown) => JSON.stringify(x).includes(id)
      const on: Record<string, boolean> = {
        card: (await approvals.get(who, id)).ok, glance: !!approvals.glance(who, id),
        'to me': has(await approvals.list(who, { scope: 'to-me', state: 'any', all: true })),
        detail: records.detailNow(who, id).ok, item: (await records.get(who, id)).ok,
        query: has(records.query(who, { type: 'approval', limit: 200 })), 'query all': has(records.queryAll(who, { type: 'approval' })),
        search: has(recordFind.find(who, { text: 'を作る', today: '2026-12-25' })),
        decide: has(decideList.list(who)), 'my turn': has(records.myTurn(who)), notices: has(notifications.list(who)),
      }
      return Object.keys(on).filter(k => on[k])
    }
    const OTHERS = [['a colleague of the department', colleague], ['the department’s manager', manager], ['the company’s admin', admin]] as const

    it('not on one road, by a colleague, the department’s manager or an admin — whom the same request asked by the person reaches', async () => {
      const asked = await ask(meetingOf(), '本人が頼んだ案', null, 'conv-ps-talk')
      const aloneRun = running()
      const alone = await ask(meetingOf(), '自動で出た案', aloneRun)
      expect([asked, alone], JSON.stringify(alone)).toMatchObject([NEW, NEW])
      for (const [who, m] of OTHERS) {
        const before = await met(m, asked.value.approval.id)
        expect(before, who).toEqual(expect.arrayContaining(['card', 'glance', 'detail', 'item', 'query', 'query all']))
        expect(await met(m, alone.value.approval.id), who).toEqual([])
      }
      // The admin's lists count one, not two.
      const total = async (m: Json) => (await services.approvals.list(m, { scope: 'to-me', state: 'pending', all: true })).value.total
      const both = await total(admin)
      expect(await met(member, alone.value.approval.id)).toEqual(expect.arrayContaining(['card', 'to me', 'detail', 'query', 'decide']))
      // Nobody else decides it, by its id either.
      const id = alone.value.approval.id, hash = alone.value.approval.hash
      for (const [, m] of OTHERS) for (const call of ['approve', 'sendBack', 'withdraw']) expect(await services.approvals[call](m, id, { hash, reason: '確かめました' })).toMatchObject({ ok: false, kind: 'not-found' })
      // Corrected before the press (「直す」 is the person's): still theirs alone.
      const m2 = meetingOf(), first = running()
      const old = await ask(m2, '直す前の案', first)
      // What the run made, as its route writes it down (what 「直す」 corrects).
      companyData.forCompany(CO).aiRuns.insertOperation({ runId: first, key: 'k1', kind: 'approval', fingerprint: 'f', generation: 1, state: 'done', refKind: 'approval', refId: old.value.approval.id, status: 200, reconciledBy: null, createdAt: ts(), updatedAt: ts() })
      const fixed = await ask(m2, '直した案', running(first))
      expect(fixed, JSON.stringify(fixed)).toMatchObject(NEW)
      expect(fixed.value.approval.id).not.toBe(old.value.approval.id)
      for (const [who, m] of OTHERS) expect(await met(m, fixed.value.approval.id), who).toEqual([])
      expect(await total(admin)).toBe(both)
      // Not pressed but sent back, withdrawn or stale before anything left: nobody hears of it, nor of the record it came from.
      const unpressed = vi.spyOn(services.pluginSteps, 'pressed')
      const [taken, old3] = [await ask(meetingOf(), '取り下げる案', running()), await ask(meetingOf(), '古くなった案', running())]
      await withdraw(taken)
      const send = vi.spyOn(services.pluginOperations, 'executeApproved').mockResolvedValue({ ok: false, kind: 'conflict', body: { error: '変わっています', code: 'APPROVAL_STALE' } })
      expect(await services.approvals.approve(member, old3.value.approval.id, { hash: old3.value.approval.hash, reason: '確かめました' })).toMatchObject({ ok: false, body: { code: 'APPROVAL_STALE', approval: { state: 'stale' } } })
      send.mockRestore()
      for (const a of [taken, old3]) for (const [who, m] of OTHERS) expect(await met(m, a.value.approval.id), who).toEqual([])
      await services.approvals.sendBack(member, fixed.value.approval.id, { hash: fixed.value.approval.hash, reason: '仕事の話ではない' })
      await withdraw(asked)
      for (const [who, m] of OTHERS) expect(await met(m, fixed.value.approval.id), who).toEqual([])
      expect(unpressed).not.toHaveBeenCalled()
      unpressed.mockRestore()

      // Pressed: seen by whom a request the person asked is.
      const pressedAsked = await ask(meetingOf(), '本人が頼んで押す案', null, 'conv-ps-talk')
      // The step hears of the press once, inside the request's own write: its run, else only the record it names (a create names none; never by its meeting).
      const pressed = vi.spyOn(services.pluginSteps, 'pressed').mockImplementation(() => { expect(db.inTransaction).toBe(true) })
      for (const a of [pressedAsked.value.approval, alone.value.approval]) await services.approvals.approve(member, a.id, { hash: a.hash, reason: '確かめました' })
      const of = (runId: string | null) => [expect.objectContaining({ userId: member.userId }), { runId, pluginId: 'sample-sales', recordId: null }]
      expect(pressed.mock.calls).toEqual([of(null), of(aloneRun)])
      pressed.mockRestore()
      const { folder, personalOwner } = companyData.forCompany(CO).records.byIds([id])[0]
      expect({ folder, personalOwner }).toEqual({ folder: '営業部', personalOwner: null })
      for (const [who, m] of OTHERS) expect(await met(m, id), who).toEqual(await met(m, pressedAsked.value.approval.id))
      expect(await met(colleague, id)).toContain('card')
    })

    it('the run a press of theirs started (a button of the business\'s screen) starts there too: theirs alone until they press the request', async () => {
      const runId = running()
      // As told of a run on a record their own press brought to its state (`pressed`).
      const callOf = services.pluginSteps.callOf
      const spy = vi.spyOn(services.pluginSteps, 'callOf').mockImplementation((...a: unknown[]) => ({ ...callOf(...a), asked: true, unpressed: false }))
      const made = await ask(meetingOf(), 'ボタンから始めた案', runId)
      spy.mockRestore()
      expect(made, JSON.stringify(made)).toMatchObject(NEW)
      const { id, hash } = made.value.approval
      for (const [who, m] of OTHERS) expect(await met(m, id), who).toEqual([])
      expect(await met(member, id)).toEqual(expect.arrayContaining(['card', 'to me', 'decide']))
      await services.approvals.approve(member, id, { hash, reason: '確かめました' })
      for (const [who, m] of OTHERS) expect(await met(m, id), who).toContain('card')
    })

    it('one that someone else would have to approve: not filed for a step that began by itself; as before for one that goes on', async () => {
      const save = async (text: string) => { const r = await services.plugins.saveMapping(owner, 'sample-sales', { text, acknowledgeAuto: ['next_step'] }); expect(r.ok, JSON.stringify(r)).toBe(true) }
      await save(`${MAPPING}approval_by:\n  create_deal: dept_manager\n`)
      try {
        const m = meetingOf()
        // Also by the person's 「直す」 of it: a correction asks for words, not for someone else to hear of it.
        for (const asked of [false, true]) {
          const spy = vi.spyOn(services.pluginSteps, 'callOf').mockReturnValue({ asked, inRun: true, unpressed: true })
          const began = await ask(m, 'ほかの人が確かめる案', running())
          spy.mockRestore()
          expect(began, String(asked)).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'NOT_THEIRS_TO_CONFIRM' } })
        }
        const goesOn = await ask(m, 'ほかの人が確かめる案', running())
        expect(goesOn, JSON.stringify(goesOn)).toMatchObject({ ok: true, value: { existing: false, approval: { approver: manager.userId } } })
        expect(await met(manager, goesOn.value.approval.id)).toEqual(expect.arrayContaining(['card', 'to me', 'decide']))
        await withdraw(goesOn)
      } finally { await save(MAPPING) }
    })
  })

  it('still waiting: asked again it is the one that waits, as before; 「直す」 of a set asks again', async () => {
    const m = meetingOf()
    const first = running()
    const made = await ask(m, '待っている案', first)
    expect(await ask(m, '待っている案の言い直し', first)).toMatchObject({ ok: true, value: { existing: true, approval: { id: made.value.approval.id } } })
    await withdraw(made)
    expect(await ask(m, '直した案', running(first))).toMatchObject(NEW)
  })
})

describe("the core's minutes reading writes nothing of a business plugin", () => {
  it("a minutes-reading run may read the deal but not update it (the plugin's own step does that)", async () => {
    const deal = recordOf('1000000002')
    const at = ts()
    const runId = 'ps-run-minutes'
    insertRun(companyData.forCompany(CO).aiRuns, {
      id: runId, subject: { kind: 'record', id: deal }, step: 'minutes-reading', userId: member.userId, state: 'running', generation: 1, deviceId: 'device-ps-minutes',
      conversationId: 'conv-ps-minutes', claimExpiresAt: new Date(Date.now() + 3_600_000).toISOString(), failureClass: null, failureCode: null,
      retryAt: null, attempts: 0, pluginVersion: null, stepsVersion: null, procedure: null, createdAt: at, updatedAt: at, closedAt: null,
    })
    const version = (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, deal) as Json).version
    const ai = { kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-ps-minutes', runId }
    expect(await services.pluginOperations.run(member, ai, 'sample-sales', deal, 'update_deal', { expectedVersion: version, fields: { next_step: '見積' } })).toEqual(NOT_IN_STEP)
    expect(await services.pluginOperations.run(member, ai, 'sample-sales', deal, 'refresh_deal', {})).not.toEqual(NOT_IN_STEP)
  })
})

describe('a person\'s step the company starts by itself (「自動で始める」)', () => {
  const stateOf = (id: string) => (db.prepare('SELECT state, version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json)
  const setState = (id: string, state: string) => db.prepare('UPDATE record_state SET state = ?, version = version + 1 WHERE company_id = ? AND record_id = ?').run(state, CO, id)
  let n = 0
  function readMeeting(bundle: string) {
    const handle = companyData.forCompany(CO)
    ensureCoreTypes(handle.records, ts())
    const id = `meeting-auto${String(++n).padStart(8, '0')}`
    const typeVersion = (db.prepare("SELECT MAX(version) AS v FROM record_types WHERE company_id = ? AND name = 'meeting'").get(CO) as Json).v
    handle.records.upsert({ id, type: 'meeting', typeVersion, scopeId: null, path: null, folder: null, personalOwner: null, members: null, title: `商談 ${n}`, summary: '', createdAt: ts(), updatedAt: ts(), removedAt: null })
    handle.records.writeState({ recordId: id, state: 'reading', fields: JSON.stringify({ assignee: member.userId }), version: 1, updatedAt: ts() }, 0)
    handle.records.replaceLinks(id, [{ sourceId: id, name: 'bundle', position: 0, targetId: bundle, targetPath: null }])
    const ai = { kind: 'ai' as const, source: 'claude-code', conversationId: `conv-auto-${n}`, runId: null }
    return services.recordEngine.act(member, ai, id, 'finish_reading', { expectedVersion: 1, args: { summary_text: '要約' } })
  }
  const proposeTurns = (who: Json = member) => (services.pluginSteps.turns(who).value.turns as Json[]).filter(t => t.step === 'propose')
  /** Give back any run of the record still held, so another step may claim it (one run per record). */
  function release(recordId: string) {
    for (const r of companyData.forCompany(CO).aiRuns.openOf(member.userId) as Json[]) {
      if (r.subject.id === recordId && r.state === 'running') services.aiRuns.finish(member, r.id, { generation: r.generation, outcome: 'failed', failure: { class: 'permission' } })
    }
  }
  /** Give back every running run of the record and make it claimable again (one run per record). */
  function giveBack(recordId: string) {
    for (const r of companyData.forCompany(CO).aiRuns.openOf(member.userId) as Json[]) {
      if (r.subject.id !== recordId || r.state !== 'running') continue
      services.aiRuns.finish(member, r.id, { generation: r.generation, outcome: 'failed', failure: { class: 'permission' } })
      services.aiRuns.retry(member, r.id)
    }
  }
  const claimPropose = (who: Json, recordId: string, k: string) =>
    services.aiRuns.claim(who, { recordId, step: 'sample-sales__propose', deviceId: `device-auto-${k}`, conversationId: `conv-auto-run-${k}` })

  it('is the button by default: a meeting read asks nothing and the step is never the AI\'s turn', async () => {
    const deal = recordOf('1000000001')
    release(deal)
    const view = services.pluginSteps.stepSkills(owner, 'sample-sales').value.steps.find((x: Json) => x.step === 'propose')
    expect(view).toMatchObject({ start: 'person', autoStart: false, deliverableFolder: '提案を用意する', deliverableFolderChosen: null })
    setState(deal, 'talking')
    expect(await readMeeting(deal)).toMatchObject({ ok: true })
    setState(deal, 'open')
    expect(proposeTurns()).toEqual([])
    expect(await claimPropose(member, deal, 'default')).toMatchObject({ ok: false, body: { code: 'NOT_AI_TURN' } })
  })

  it('only an owner / admin chooses it, only for a person\'s step, with a folder name for the deliverables', async () => {
    expect(services.pluginSteps.setStepSettings(member, 'sample-sales', 'propose', { autoStart: true })).toMatchObject({ ok: false, kind: 'forbidden' })
    expect(services.pluginSteps.setStepSettings(owner, 'sample-sales', 'work', { autoStart: true })).toMatchObject({ ok: false, body: { code: 'STEP_NOT_PERSON' } })
    for (const bad of ['a/b', '..', '.hidden', '', 'x'.repeat(61), 42]) {
      expect(services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { deliverableFolder: bad }), String(bad)).toMatchObject({ ok: false, kind: 'bad-request' })
    }
    expect(services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { other: 1 })).toMatchObject({ ok: false, kind: 'bad-request' })
    expect(services.pluginSteps.setStepSettings(outsider, 'sample-sales', 'propose', { autoStart: true })).toMatchObject({ ok: false, kind: 'not-found' })
    const set = services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { deliverableFolder: '提案書' })
    expect(set.value.steps.find((x: Json) => x.step === 'propose')).toMatchObject({ autoStart: false, deliverableFolder: '提案書', deliverableFolderChosen: '提案書' })
    // The member's app gets the folder with the step (the card and the run).
    const on = services.pluginSteps.stepsOn(member, recordOf('1000000001')).value.steps as Json[]
    expect(on.find(x => x.step === 'propose').deliverableFolder).toBe('提案書')
    expect(on.find(x => x.step === 'prepare').deliverableFolder).toBe('提案書を用意する')
  })

  it('chosen: after a meeting it is the assignee\'s AI turn at its state, without anything that reaches outside, once per meeting', async () => {
    const deal = recordOf('1000000001')
    release(deal)
    expect(services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { autoStart: true }).value.steps.find((x: Json) => x.step === 'propose').autoStart).toBe(true)
    // Not before a meeting asks for it.
    db.prepare("DELETE FROM plugin_step_requests WHERE company_id = ? AND record_id = ?").run(CO, deal)
    expect(proposeTurns()).toEqual([])
    setState(deal, 'talking')
    expect(await readMeeting(deal)).toMatchObject({ ok: true })
    expect(stateOf(deal).state).toBe('after_meeting')
    // Asked, but not at its state yet (the meeting's own step comes first).
    expect(proposeTurns()).toEqual([])
    setState(deal, 'open')
    const [turn] = proposeTurns()
    expect(turn).toMatchObject({ recordId: deal, start: 'person', auto: true, deliverableFolder: '提案書' })
    expect(turn.tools.sort()).toEqual(['files_write', 'plugin_operations', 'records'])
    expect(turn.connectorRoles).toEqual(['mail.read'])
    // Not someone else's turn (not the assignee).
    expect(proposeTurns(owner)).toEqual([])
    expect(await claimPropose(owner, deal, 'owner')).toMatchObject({ ok: false, body: { code: 'NOT_AI_TURN' } })
    // The run's ceiling on the server: no sending role either.
    const claimed = await claimPropose(member, deal, 'a')
    expect(claimed, JSON.stringify(claimed)).toMatchObject({ ok: true })
    const run = claimed.value.run
    expect(await services.pluginRunGate.allowsConnectorRole(member, run.id, 'mail.read')).toBe(true)
    expect(await services.pluginRunGate.allowsConnectorRole(member, run.id, 'mail.send')).toBe(false)
    expect(await services.pluginRunGate.allowsConnectorRole(member, run.id, 'mail')).toBe(false)
    // Nor another type's action: its own type's only.
    const act = async (type: string) => (await services.pluginRunGate.runWriteRefusal(member, { runId: run.id, conversationId: null }, { kind: 'action', type, action: 'set_next' }))?.body.code ?? null
    expect([await act('deal'), await act('task')]).toEqual([null, 'NOT_IN_STEP'])
    // Finished: answered, no longer a turn until the next meeting.
    expect(services.aiRuns.finish(member, run.id, { generation: run.generation, outcome: 'done' })).toMatchObject({ ok: true })
    expect(proposeTurns()).toEqual([])
    expect(await claimPropose(member, deal, 'b')).toMatchObject({ ok: false, body: { code: 'NOT_AI_TURN' } })
    setState(deal, 'talking')
    expect(await readMeeting(deal)).toMatchObject({ ok: true })
    setState(deal, 'open')
    expect(proposeTurns().map(t => t.recordId)).toEqual([deal])
    // A failed run leaves it asked (tried again later).
    const again = await claimPropose(member, deal, 'c')
    expect(services.aiRuns.finish(member, again.value.run.id, { generation: again.value.run.generation, outcome: 'failed', failure: { class: 'temporary' } })).toMatchObject({ ok: true })
    expect(proposeTurns().map(t => t.recordId)).toEqual([deal])
    // Turned back to the button: nothing runs by itself.
    services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { autoStart: false })
    expect(proposeTurns()).toEqual([])
    expect(services.aiRuns.retry(member, again.value.run.id)).toMatchObject({ ok: true })
    expect(await claimPropose(member, deal, 'd')).toMatchObject({ ok: false, body: { code: 'NOT_AI_TURN' } })
    db.prepare("DELETE FROM plugin_step_requests WHERE company_id = ? AND record_id = ?").run(CO, deal)
  })

  it('what the run made reaches the deal as one やること: its questions and files for the member, no trace of their .personal files for anyone else', async () => {
    const deal = recordOf('1000000001')
    const ai = { kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-auto-report', runId: null }
    const file = '営業部/.personal/提案書/2026-11-06_A社/提案書.pdf'
    const made = await services.recordEngine.createByAi(member, ai, {
      type: 'task', title: '提案を用意する：A社', folder: '営業部',
      fields: { assignee: member.userId, prep_summary: '・予算の上限を確かめてください' }, links: { bundle: deal, files: [file] },
    })
    expect(made, JSON.stringify(made)).toMatchObject({ ok: true })
    const id = made.value.record.id
    const linked = async (who: Json) => (await services.records.query(who, { type: 'task', link: { name: 'bundle', id: deal } })).value.records.map((r: Json) => r.id)
    const files = async (who: Json) => (await services.records.get(who, id)).value.links.flatMap((l: Json) => l.path !== undefined ? [l.path] : [])
    expect(await linked(member)).toContain(id)
    expect((await services.records.get(member, id)).value.record.fields.prep_summary).toContain('予算')
    expect(await files(member)).toEqual([file])
    // Someone else who reads the deal and the task: the task, never the member's own file.
    expect(await linked(owner)).toContain(id)
    expect(await files(owner)).toEqual([])
  })

  it('what the person\'s own start from the plugin\'s screen made (a consultation bound to the step) is listed for that screen too; an unbound consultation\'s is not', async () => {
    const deal = recordOf('1000000001')
    const file = '営業部/.personal/提案書/画面から/提案書.md'
    const makeIn = async (conversationId: string) => {
      const made = await services.recordEngine.createByAi(member, { kind: 'ai' as const, source: 'claude-code', conversationId, runId: null }, {
        type: 'task', title: '提案を用意する：画面から', folder: '営業部', fields: { assignee: member.userId, prep_summary: '・金額を確かめてください' }, links: { bundle: deal, files: [file] },
      })
      expect(made, JSON.stringify(made)).toMatchObject({ ok: true })
      return made.value.record.id as string
    }
    await makeIn('conv-screen-unbound')
    // Bound to the step for another deal: not this deal's.
    companyData.forCompany(CO).pluginSteps.bindConsultation({ userId: member.userId, conversationId: 'conv-screen-elsewhere', recordId: recordOf('1000000002'), pluginId: 'sample-sales', step: 'propose', at: ts() })
    await makeIn('conv-screen-elsewhere')
    expect(services.pluginSteps.madeFiles(member, deal, 'sample-sales')).toBeNull()
    expect((await services.pluginSteps.startPerson(member, deal, 'sample-sales', 'propose')).ok).toBe(true)
    expect(services.pluginSteps.bindConsultation(member, { conversationId: 'conv-screen-start', recordId: deal, pluginId: 'sample-sales', step: 'propose' })).toMatchObject({ ok: true })
    const taskId = await makeIn('conv-screen-start')
    expect(services.pluginSteps.madeFiles(member, deal, 'sample-sales')).toEqual({ taskId, files: [{ path: file }] })
    expect(services.pluginSteps.madeFiles(member, deal, null)).toEqual({ taskId, files: [{ path: file }] })
    expect(services.pluginSteps.madeFiles(owner, deal, 'sample-sales')).toBeNull()
    expect(services.pluginSteps.madeFiles(member, deal, 'sample-flow')).toBeNull()
    // Marked done, the document is still what the step made: the screen keeps it and starts nothing again.
    const version = async (id: string) => (await services.records.get(member, id)).value.record.version as number
    expect(await services.recordEngine.act(member, { kind: 'human' as const, source: 'app', conversationId: null, runId: null }, taskId, 'complete', { expectedVersion: await version(taskId) })).toMatchObject({ ok: true })
    expect(services.pluginSteps.madeFiles(member, deal, 'sample-sales')).toEqual({ taskId, files: [{ path: file }] })
    expect(services.pluginSteps.madeFiles(owner, deal, 'sample-sales')).toBeNull()
    // The newest made counts, though the older one was changed after it; a removed one does not.
    db.prepare("UPDATE record_ledger SET at = '2026-01-01T00:00:00.000Z' WHERE company_id = ? AND record_id = ? AND version = 1").run(CO, taskId)
    const newer = await makeIn('conv-screen-start')
    db.prepare("UPDATE records SET updated_at = '2099-01-01T00:00:00.000Z' WHERE company_id = ? AND id = ?").run(CO, taskId)
    expect(services.pluginSteps.madeFiles(member, deal, 'sample-sales')?.taskId).toBe(newer)
    setState(newer, 'dismissed')
    expect(services.pluginSteps.madeFiles(member, deal, 'sample-sales')?.taskId).toBe(taskId)
    setState(taskId, 'cancelled')
    expect(services.pluginSteps.madeFiles(member, deal, 'sample-sales')).toBeNull()
  })

  it('「続きをする」 only where an automatic run prepared something: on the deal and on its やること, never for a consultation\'s', async () => {
    const deal = recordOf('1000000001')
    const continuationOn = (who: Json, id: string) => services.pluginSteps.stepsOn(who, id).value?.continuation ?? null
    // The earlier test's やること was made in a consultation (no run): nothing to continue.
    expect(continuationOn(member, deal)).toBeNull()
    giveBack(deal)
    services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { autoStart: true })
    setState(deal, 'talking')
    expect(await readMeeting(deal)).toMatchObject({ ok: true })
    setState(deal, 'open')
    const claimed = await claimPropose(member, deal, 'cont')
    expect(claimed, JSON.stringify(claimed)).toMatchObject({ ok: true })
    const run = claimed.value.run
    const ai = { kind: 'ai' as const, source: 'claude-code', conversationId: run.conversationId, runId: run.id }
    const made = await services.recordEngine.createByAi(member, ai, {
      type: 'task', title: '提案を用意する：B社', folder: '営業部',
      fields: { assignee: member.userId, prep_summary: '・残り（PDF にすること）は「続きをする」で一緒に仕上げます' },
      links: { bundle: deal, files: ['営業部/.personal/提案書/B社/提案書.md', '営業部/共有/B社メモ.md'] },
    })
    expect(made, JSON.stringify(made)).toMatchObject({ ok: true })
    const taskId = made.value.record.id
    expect(services.aiRuns.finish(member, run.id, { generation: run.generation, outcome: 'done' })).toMatchObject({ ok: true })
    const want = { recordId: deal, pluginId: 'sample-sales', step: 'propose', label: '提案を用意する', taskId }
    expect(continuationOn(member, deal)).toEqual(want)
    expect(continuationOn(member, taskId)).toEqual(want)
    // What the step made, for its plugin's screen (係 C3): the run's やること's own .personal file — not the earlier
    // consultation's, not a file outside .personal, nothing for someone else, nothing for another plugin.
    expect(services.pluginSteps.madeFiles(member, deal, 'sample-sales')).toEqual({ taskId, files: [{ path: '営業部/.personal/提案書/B社/提案書.md' }] })
    expect(services.pluginSteps.madeFiles(owner, deal, 'sample-sales')).toBeNull()
    expect(services.pluginSteps.madeFiles(member, deal, 'sample-flow')).toBeNull()
    // The member's own consultation asks for any plugin's (段10: the AI proposes a paragraph of what the step made).
    expect(services.pluginSteps.madeFiles(member, deal, null)).toEqual({ taskId, files: [{ path: '営業部/.personal/提案書/B社/提案書.md' }] })
    expect(services.pluginSteps.madeFiles(owner, deal, null)).toBeNull()
    // A folder the member cannot read now: its path is left out, though the member made the link (Codex review).
    const at = new Date().toISOString()
    db.prepare("INSERT INTO scopes (id, company_id, path, kind, department_id, repo_id, created_at) VALUES ('ps-made', ?, '営業部/.personal/提案書', 'folder', NULL, 'ps-made-repo', ?)").run(CO, at)
    db.prepare("INSERT INTO scope_rules (id, company_id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('ps-made-1', ?, 'ps-made', 'everyone', NULL, 0, 0, ?)").run(CO, at)
    try {
      expect(services.pluginSteps.madeFiles(member, deal, 'sample-sales')).toEqual({ taskId, files: [] })
    } finally {
      db.prepare("DELETE FROM scope_rules WHERE company_id = ? AND scope_id = 'ps-made'").run(CO)
      db.prepare("DELETE FROM scopes WHERE company_id = ? AND id = 'ps-made'").run(CO)
    }
    // The continuation is the person's start of the same step: it works on the deal, with the step's folder.
    expect((await services.pluginSteps.startPerson(member, deal, 'sample-sales', 'propose')).value).toMatchObject({ step: 'propose', deliverableFolder: '提案書' })
    // Not at the step's state, or the やること finished: nothing to continue.
    setState(deal, 'won')
    expect(continuationOn(member, deal)).toBeNull()
    setState(deal, 'open')
    db.prepare("UPDATE record_state SET state = 'done' WHERE company_id = ? AND record_id = ?").run(CO, taskId)
    expect(continuationOn(member, deal)).toBeNull()
    expect(continuationOn(member, taskId)).toBeNull()
    services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { autoStart: false })
    db.prepare("DELETE FROM plugin_step_requests WHERE company_id = ? AND record_id = ?").run(CO, deal)
    // An ai_turn step's run is not a person's step: its やること offers no continuation.
    const other = recordOf('1000000002')
    const was = stateOf(other).state
    setState(other, 'open')
    giveBack(other)
    const work = await claim(other)
    expect(work, JSON.stringify(work)).toMatchObject({ ok: true })
    const workAi = { kind: 'ai' as const, source: 'claude-code', conversationId: work.value.run.conversationId, runId: work.value.run.id }
    const byWork = await services.recordEngine.createByAi(member, workAi, {
      type: 'task', title: '案件を進める：C社', folder: '営業部', fields: { assignee: member.userId, prep_summary: '・確かめる点' }, links: { bundle: other },
    })
    expect(byWork, JSON.stringify(byWork)).toMatchObject({ ok: true })
    expect(continuationOn(member, other)).toBeNull()
    expect(services.aiRuns.finish(member, work.value.run.id, { generation: work.value.run.generation, outcome: 'failed', failure: { class: 'permission' } })).toMatchObject({ ok: true })
    expect(services.aiRuns.retry(member, work.value.run.id)).toMatchObject({ ok: true })
    setState(other, was)
  })

  it('another company: the setting is the same 404 as none, and its requests are not here', () => {
    expect(services.pluginSteps.setStepSettings(outsider, 'sample-sales', 'propose', { autoStart: true })).toMatchObject({ ok: false, kind: 'not-found' })
    expect(services.pluginSteps.turns(outsider).value?.turns ?? []).toEqual([])
  })

  /**
   * 4b-4 §3 ④ (PR4, T10 / T19): while a set watch (schema 5) whose Skills include a company Skill is approved and not retired, no
   * business plugin step runs that Skill by itself — never chosen for a step, a step set to it never switched to start by itself,
   * a meeting's request for it closed by the job at once, never listed as a turn nor claimed (a first claim, a re-claim and one
   * after 「もう一度」), whatever was pinned before the job. The job's own approval-side rules: job-set-watch.test.ts.
   */
  describe('a Skill a set watch takes over is never run by a step by itself (4b-4 §3 ④)', () => {
    const JOB = `job.${'4b4'.padEnd(32, '0')}`
    /** A set watch reading `skill`; `draft`: its only version made but never approved. */
    function setWatch(state: 'active' | 'paused' | 'retired' | 'draft', skill = SKILL) {
      const approved = state !== 'draft'
      const definition = JSON.stringify({
        schema: 5,
        run: { kind: 'procedure', procedure: { source: 'department_skill', place: '営業部', skill: 'sales-proposal-auto', fingerprint: 'tree-a' } },
        grant: { reads: { skills: [{ place: '営業部', skill, fingerprint: 'tree-b' }] } },
      })
      db.prepare('DELETE FROM ai_jobs WHERE company_id = ? AND id = ?').run(CO, JOB)
      db.prepare(`INSERT INTO ai_jobs (company_id, id, name, state, acting_user_id, latest_version, approved_version, approved_fingerprint, created_by, created_at, updated_at)
        VALUES (?, ?, '提案書', ?, ?, 1, ?, ?, ?, ?, ?)`).run(CO, JOB, state, member.userId, approved ? 1 : null, approved ? 'sha256:x' : null, owner.userId, ts(), ts())
      db.prepare(`INSERT INTO ai_job_versions (company_id, job_id, version, schema, definition, fingerprint, consent_fingerprint, acting_user_id, created_by, created_at, approved_by, approved_at)
        VALUES (?, ?, 1, 5, ?, 'sha256:x', 'sha256:y', ?, ?, ?, ?, ?)`).run(CO, JOB, definition, member.userId, owner.userId, ts(), approved ? owner.userId : null, approved ? ts() : null)
    }
    const noJob = () => db.prepare('DELETE FROM ai_jobs WHERE company_id = ? AND id = ?').run(CO, JOB)
    const pinSkill = (recordId: string, step: string, skill = SKILL) => db.prepare(`INSERT OR REPLACE INTO plugin_step_pins
      (company_id, record_id, plugin_id, step, source, version, skill, fingerprint, pinned_at, updated_at) VALUES (?, ?, 'sample-sales', ?, 'company_skill', NULL, ?, 'tree-old', ?, ?)`)
      .run(CO, recordId, step, skill, ts(), ts())
    const unpin = (recordId: string, step: string) => db.prepare('DELETE FROM plugin_step_pins WHERE company_id = ? AND record_id = ? AND plugin_id = ? AND step = ?').run(CO, recordId, 'sample-sales', step)
    const settingOf = (step: string) => (db.prepare('SELECT skill FROM plugin_step_skills WHERE company_id = ? AND plugin_id = ? AND step = ?').get(CO, 'sample-sales', step) as Json)?.skill ?? null
    const requestOf = (recordId: string) => db.prepare("SELECT done_at, done_by_job FROM plugin_step_requests WHERE company_id = ? AND record_id = ? AND step = 'propose'").get(CO, recordId) as Json
    const runsOf = (recordId: string) => (db.prepare('SELECT COUNT(*) AS n, MAX(generation) AS g FROM ai_runs WHERE company_id = ? AND record_id = ?').get(CO, recordId) as Json)
    const openRequest = (recordId: string) => db.prepare(`INSERT OR REPLACE INTO plugin_step_requests (company_id, record_id, plugin_id, step, requested_at, meeting_id, done_at)
      VALUES (?, ?, 'sample-sales', 'propose', ?, NULL, NULL)`).run(CO, recordId, ts())
    const forgetRequests = (recordId: string) => db.prepare('DELETE FROM plugin_step_requests WHERE company_id = ? AND record_id = ?').run(CO, recordId)
    let k = 0
    const claimAgain = (recordId: string) => claimPropose(member, recordId, `taken-${++k}`)

    it('choosing the Skill for a step is refused while such a job is approved (paused too); the plugin’s own procedure and other Skills stay choosable', async () => {
      const before = settingOf('propose')
      for (const state of ['active', 'paused'] as const) {
        setWatch(state)
        expect(await services.pluginSteps.setStepSkill(owner, 'sample-sales', 'propose', { skill: SKILL }), state).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'STEP_SKILL_TAKEN_BY_JOB' } })
        expect(settingOf('propose')).toBe(before)
        expect(await services.pluginSteps.setStepSkill(owner, 'sample-sales', 'propose', { skill: null })).toMatchObject({ ok: true })
      }
      // Another job's Skill is not this one's.
      setWatch('active', 'other-skill')
      expect(await services.pluginSteps.setStepSkill(owner, 'sample-sales', 'propose', { skill: SKILL })).toMatchObject({ ok: true })
      expect(await services.pluginSteps.setStepSkill(owner, 'sample-sales', 'propose', { skill: null })).toMatchObject({ ok: true })
      // Not approved yet (its approval is refused while a step is set to the Skill, job-set-watch.test.ts): nothing taken over.
      setWatch('draft')
      expect(await services.pluginSteps.setStepSkill(owner, 'sample-sales', 'propose', { skill: SKILL })).toMatchObject({ ok: true })
      expect(await services.pluginSteps.setStepSkill(owner, 'sample-sales', 'propose', { skill: null })).toMatchObject({ ok: true })
      // Retired: the Skill is free again.
      setWatch('retired')
      expect(await services.pluginSteps.setStepSkill(owner, 'sample-sales', 'propose', { skill: SKILL })).toMatchObject({ ok: true })
      expect(await services.pluginSteps.setStepSkill(owner, 'sample-sales', 'propose', { skill: null })).toMatchObject({ ok: true })
      noJob()
    })

    it('a step whose setting names the Skill (left from before the job) is not switched to start by itself; switching it off works', () => {
      db.prepare(`INSERT OR REPLACE INTO plugin_step_skills (company_id, plugin_id, step, skill, updated_at, updated_by) VALUES (?, 'sample-sales', 'propose', ?, ?, 'x')`).run(CO, SKILL, ts())
      setWatch('active')
      expect(services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { autoStart: true })).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'STEP_SKILL_TAKEN_BY_JOB' } })
      expect(services.pluginSteps.stepSkills(owner, 'sample-sales').value.steps.find((x: Json) => x.step === 'propose').autoStart).toBe(false)
      expect(services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { autoStart: false, deliverableFolder: '提案書' })).toMatchObject({ ok: true })
      noJob()
      expect(services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { autoStart: true })).toMatchObject({ ok: true })
      services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { autoStart: false })
      db.prepare("DELETE FROM plugin_step_skills WHERE company_id = ? AND plugin_id = 'sample-sales' AND step = 'propose'").run(CO)
    })

    it('a meeting’s request for a work pinned to the Skill is closed by the job at once and is nobody’s turn; without the job it is asked as before', async () => {
      const deal = recordOf('1000000001')
      giveBack(deal)
      services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { autoStart: true })
      pinSkill(deal, 'propose')
      setWatch('active')
      setState(deal, 'talking')
      expect(await readMeeting(deal)).toMatchObject({ ok: true })
      setState(deal, 'open')
      expect(requestOf(deal)).toMatchObject({ done_by_job: JOB })
      expect(requestOf(deal).done_at).not.toBeNull()
      expect(proposeTurns()).toEqual([])
      // Without the job, the same meeting read asks as before (the closed request opened anew, its closer forgotten).
      noJob()
      setState(deal, 'talking')
      expect(await readMeeting(deal)).toMatchObject({ ok: true })
      setState(deal, 'open')
      expect(requestOf(deal)).toEqual({ done_at: null, done_by_job: null })
      expect(proposeTurns().map(t => t.recordId)).toEqual([deal])
      forgetRequests(deal)
      unpin(deal, 'propose')
      services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { autoStart: false })
    })

    it('an open request of a work pinned to the Skill (an older version, a step switched on again) is not listed and not claimed; nothing is written', async () => {
      const deal = recordOf('1000000001')
      giveBack(deal)
      services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { autoStart: true })
      pinSkill(deal, 'propose')
      openRequest(deal)
      setWatch('paused')
      expect(proposeTurns()).toEqual([])
      const runs = runsOf(deal)
      expect(await claimAgain(deal)).toMatchObject({ ok: false, body: { code: 'NOT_AI_TURN' } })
      expect(runsOf(deal)).toEqual(runs)
      // Pinned to the plugin's own procedure: the job takes nothing over (the pin decides, even when the setting names the Skill now).
      unpin(deal, 'propose')
      db.prepare(`INSERT INTO plugin_step_pins (company_id, record_id, plugin_id, step, source, version, skill, fingerprint, pinned_at, updated_at)
        VALUES (?, ?, 'sample-sales', 'propose', 'plugin', '0.3.0', NULL, ?, ?, ?)`).run(CO, deal, fingerprintOf('0.3.0'), ts(), ts())
      db.prepare(`INSERT OR REPLACE INTO plugin_step_skills (company_id, plugin_id, step, skill, updated_at, updated_by) VALUES (?, 'sample-sales', 'propose', ?, ?, 'x')`).run(CO, SKILL, ts())
      expect(proposeTurns().map(t => t.recordId)).toEqual([deal])
      const ok = await claimAgain(deal)
      expect(ok, JSON.stringify(ok)).toMatchObject({ ok: true })
      db.prepare("DELETE FROM plugin_step_skills WHERE company_id = ? AND plugin_id = 'sample-sales' AND step = 'propose'").run(CO)
      giveBack(deal)
      noJob()
      unpin(deal, 'propose')
      forgetRequests(deal)
      services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { autoStart: false })
    })

    it('a run claimed before the job: once the job is approved, its re-claim after 「もう一度」 is refused (resuming it)', async () => {
      const deal = recordOf('1000000001')
      giveBack(deal)
      services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { autoStart: true })
      pinSkill(deal, 'propose')
      openRequest(deal)
      const first = await claimAgain(deal)
      expect(first, JSON.stringify(first)).toMatchObject({ ok: true })
      const run = first.value.run
      setWatch('active')
      expect(services.aiRuns.finish(member, run.id, { generation: run.generation, outcome: 'failed', failure: { class: 'temporary' } })).toMatchObject({ ok: true })
      expect(services.aiRuns.retry(member, run.id)).toMatchObject({ ok: true })
      const runs = runsOf(deal)
      expect(await claimAgain(deal)).toMatchObject({ ok: false, body: { code: 'NOT_AI_TURN' } })
      expect(runsOf(deal)).toEqual(runs)
      noJob()
      giveBack(deal)
      unpin(deal, 'propose')
      forgetRequests(deal)
      services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { autoStart: false })
    })

    it('a job approved while the claim awaits its pin: the claim is refused in its transaction, nothing written', async () => {
      const deal = recordOf('1000000001')
      giveBack(deal)
      services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { autoStart: true })
      pinSkill(deal, 'propose')
      openRequest(deal)
      const runs = runsOf(deal)
      const original = services.pluginShelf.isStopped.bind(services.pluginShelf)
      const spy = vi.spyOn(services.pluginShelf, 'isStopped').mockImplementationOnce(async (...args: Json[]) => {
        setWatch('active')
        return original(...args)
      })
      try {
        expect(await claimAgain(deal)).toMatchObject({ ok: false, body: { code: 'NOT_AI_TURN' } })
      } finally {
        spy.mockRestore()
      }
      expect(runsOf(deal)).toEqual(runs)
      noJob()
      unpin(deal, 'propose')
      forgetRequests(deal)
      services.pluginSteps.setStepSettings(owner, 'sample-sales', 'propose', { autoStart: false })
    })

    it('an ai_turn step whose work is pinned to the Skill is not the AI’s turn either', async () => {
      const other = recordOf('1000000002')
      const was = stateOf(other).state
      setState(other, 'open')
      giveBack(other)
      pinSkill(other, 'work')
      setWatch('active')
      const workTurns = () => (services.pluginSteps.turns(member).value.turns as Json[]).filter(t => t.step === 'work' && t.recordId === other)
      expect(workTurns()).toEqual([])
      expect(await claim(other)).toMatchObject({ ok: false, body: { code: 'NOT_AI_TURN' } })
      noJob()
      expect(workTurns()).toHaveLength(1)
      unpin(other, 'work')
      setState(other, was)
    })
  })
})

describe("「確かめて1回押す」 is the run's own person's: someone else of the same company neither sees nor presses it", () => {
  it('the owner of the company (another person) gets the same not-found as a missing run; nothing is pressed', async () => {
    const r = await claim(recordOf('1000000001'))
    expect(r.ok, JSON.stringify(r)).toBe(true)
    const runId = r.value.run.id as string
    const other = await services.preparedPress.view(owner, runId)
    const missing = await services.preparedPress.view(owner, 'no-such-run')
    expect(other).toMatchObject({ ok: false, kind: 'not-found' })
    expect(other.body).toEqual(missing.body)
    expect(await services.preparedPress.press(owner, runId, { hash: 'sha256:x', slots: [] })).toMatchObject({ ok: false, kind: 'not-found' })
    expect(companyData.forCompany(CO).aiRuns.press(runId)).toBeNull()
    // The run's own person reaches the run (this step prepares nothing to press: said as such, not as a missing run).
    const own = await services.preparedPress.view(member, runId)
    expect(own.ok ? null : own.body.code).not.toBe(missing.body.code)
  })
})
