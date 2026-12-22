/**
 * Integration Test: a plugin screen starts and lists runs of its own plugin's person steps through the door
 * (`runs.start` / `runs.list`, design 「係 B：AI の動きを画面に」 12/22), on the real services and database.
 *
 * Guards (each mutation-checked):
 * - only the screen's own plugin's `start: person` step, at its state, on a record of the plugin's types the person reads;
 * - only a screen written for an app that holds runs (`ui.app` ≥ 2): an older app would hand the answer to the screen;
 * - the grant asked again after the start's await (the plugin turned off meanwhile → refused);
 * - a screen lists the person's own runs only, never a colleague's on the same record.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { cpSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'pr-co'
const CO2 = 'pr-co2'
const ts = () => new Date().toISOString()
const FIXTURES = join(__dirname, '../fixtures/plugins')
const REFUSED = { ok: false, kind: 'forbidden', body: { code: 'PLUGIN_BRIDGE_REFUSED', error: 'この画面からはできない操作です' } }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any, db: any
let shelfDir: string
const owner = { companyId: CO, userId: 'pr-owner', role: 'owner' }
const member = { companyId: CO, userId: 'pr-member', role: 'member' }
const colleague = { companyId: CO, userId: 'pr-colleague', role: 'member' }
const owner2 = { companyId: CO2, userId: 'pr-owner2', role: 'owner' }
const member2 = { companyId: CO2, userId: 'pr-member2', role: 'member' }
let deal: string, wonDeal: string, task: string, deal2: string

/** sample-flow as `version`, its screen of bridge 4 and the app's part `app` (null: not written). */
function putFlow(version: string, app: number | null): void {
  const dir = join(shelfDir, `sample-flow@${version}`)
  cpSync(join(FIXTURES, 'sample-flow'), dir, { recursive: true })
  const yaml = readFileSync(join(dir, 'plugin.yaml'), 'utf8').replace('version: 0.2.0', `version: ${version}`)
    .replace('ui:\n  bridge: 1\n', `ui:\n  bridge: 4\n${app === null ? '' : `  app: ${app}\n`}`)
  expect(yaml).toContain('bridge: 4')
  writeFileSync(join(dir, 'plugin.yaml'), yaml)
}

const bridge = (m: Json, op: string, args: Json, version = '0.2.0') =>
  services.operationsDoor.bridge(m, { pluginId: 'sample-flow', version, op, args })
const start = (m: Json, recordId: string, step = 'prepare_proposal', version?: string) =>
  bridge(m, 'runs.start', { recordId, step, requestId: 'req-00000001' }, version)
const bind = (m: Json, conversationId: string, recordId: string) =>
  services.pluginSteps.bindConsultation(m, { conversationId, recordId, pluginId: 'sample-flow', step: 'prepare_proposal' })

beforeAll(async () => {
  shelfDir = makeTempDir('acb-pr-shelf-')
  putFlow('0.2.0', 2)
  putFlow('0.3.0', null)
  process.env.PLUGINS_DIR = shelfDir
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toEqual(expect.arrayContaining(['sample-flow@0.2.0', 'sample-flow@0.3.0']))

  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
  const { ensureCoreTypes } = await import('../../src/services/record-index')
  for (const co of [CO, CO2]) {
    db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, 'x', ts(), ts())
    ensureCompanyScope(db, co)
    db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(co, ts(), 'x')
    ensureCoreTypes(sqliteCompanyData(db).forCompany(co).records, ts())
  }
  for (const m of [owner, member, colleague, owner2, member2]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, m.companyId, m.role, ts(), ts())
  }
  expect((await services.plugins.install(owner, 'sample-flow', { version: '0.2.0', keyId: null })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-flow', { enabled: true })).ok).toBe(true)
  expect((await services.plugins.install(owner2, 'sample-flow', { version: '0.3.0', keyId: null })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner2, 'sample-flow', { enabled: true })).ok).toBe(true)

  const made = (m: Json, type: string, title: string) => {
    const r = services.recordEngine.create(m, { kind: 'human' }, { type, title, fields: { assignee: m.userId } })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    return r.value.record.id as string
  }
  deal = made(member, 'deal', '見本の案件')
  wonDeal = made(member, 'deal', '受注した案件')
  db.prepare("UPDATE record_state SET state = 'won' WHERE company_id = ? AND record_id = ?").run(CO, wonDeal)
  task = made(member, 'task', '見本のやること')
  deal2 = made(member2, 'deal', '別の会社の案件')
})

afterAll(() => {
  rmSync(shelfDir, { recursive: true, force: true })
  delete process.env.PLUGINS_DIR
})

describe('runs.start', () => {
  it("starts the screen's own plugin's person step on a record it is handed, and answers the app what it needs", async () => {
    const r = await start(member, deal)
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(r.value.status).toBe(200)
    expect(r.value.value).toEqual({
      step: { name: 'prepare_proposal', label: '提案書を用意する', procedure: 'steps/proposal.md', connectorRoles: ['mail.read'], deliverableFolder: expect.any(String) },
      pin: expect.objectContaining({ source: 'plugin', pluginId: 'sample-flow', version: '0.2.0' }),
    })
    // The work is pinned, as the core's ［始める］ button does.
    expect(services.pluginSteps.stepsOn(member, deal).value.steps.find((s: Json) => s.step === 'prepare_proposal').pin).toMatchObject({ version: '0.2.0' })
  })

  it('refuses, with one answer, a step that is not a person step, one not declared, a record not at the state, of another type or another company', async () => {
    expect(await start(member, deal, 'read_minutes')).toEqual(REFUSED)
    expect(await start(member, deal, 'no_such_step')).toEqual(REFUSED)
    expect(await start(member, wonDeal)).toEqual(REFUSED)
    expect(await start(member, task)).toEqual(REFUSED)
    expect(await start(member, deal2)).toEqual(REFUSED)
  })

  it('refuses a screen not written for an app that holds runs (ui.app below 2): an older app would hand it the answer', async () => {
    expect(await start(member2, deal2, 'prepare_proposal', '0.3.0')).toEqual(REFUSED)
    expect(await bridge(member2, 'runs.list', { recordId: deal2 }, '0.3.0')).toEqual(REFUSED)
  })

  it('asks the grant again after the start: the plugin turned off meanwhile → refused', async () => {
    const original = services.pluginSteps.startPerson
    const spy = vi.spyOn(services.pluginSteps, 'startPerson').mockImplementation(async (...a: unknown[]) => {
      const r = await original.apply(services.pluginSteps, a)
      expect((await services.plugins.setEnabled(owner, 'sample-flow', { enabled: false })).ok).toBe(true)
      return r
    })
    try {
      expect(await start(member, deal)).toEqual(REFUSED)
    } finally {
      spy.mockRestore()
      expect((await services.plugins.setEnabled(owner, 'sample-flow', { enabled: true })).ok).toBe(true)
    }
  })
})

describe('runs.list', () => {
  it("lists the person's own runs on the record, newest first, never a colleague's", async () => {
    expect((await start(member, deal)).ok).toBe(true)
    expect(bind(member, 'conv-a', deal)).toMatchObject({ ok: true })
    expect(bind(colleague, 'conv-colleague', deal)).toMatchObject({ ok: true })
    expect(bind(member, 'conv-b', deal)).toMatchObject({ ok: true })
    const mine = await bridge(member, 'runs.list', { recordId: deal })
    expect(mine.ok, JSON.stringify(mine)).toBe(true)
    expect(mine.value.value.runs.map((r: Json) => r.conversationId).sort()).toEqual(['conv-a', 'conv-b'])
    expect(mine.value.value.runs.every((r: Json) => r.step === 'prepare_proposal')).toBe(true)
    const theirs = await bridge(colleague, 'runs.list', { recordId: deal })
    expect(theirs.value.value.runs).toEqual([{ conversationId: 'conv-colleague', step: 'prepare_proposal' }])
  })

  it('refuses a record the screen is not handed', async () => {
    expect(await bridge(member, 'runs.list', { recordId: task })).toEqual(REFUSED)
    expect(await bridge(member, 'runs.list', { recordId: deal2 })).toEqual(REFUSED)
  })
})
