/**
 * The plugin's writes on a record, for its screen (`records.history`, bridge 4): where each went, when and how it
 * ended, through the operations door over the core's operation records (fake HubSpot).
 *
 * Guards: only a record the person reads; the core's reader of a record's operations asks that too; names, never values.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chmodSync, cpSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import type { AddressInfo } from 'net'
import { serve, type ServerType } from '@hono/node-server'
import { createFakeHubSpot, type FakeHubSpot } from '../fakes/hubspot/fake-hubspot'
import { PLUGIN_FIXTURES, putSampleHub } from '../helpers/plugin-packages'
import { makeTempDir } from '../../shared/testing/temp-dirs'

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
const KEY = 'pat-fake-NOT-REAL-history-0123456789'
const CO = 'oh-co'
const ts = () => new Date().toISOString()
const MAPPING = `
deal:
  visible_to_folder: 営業部
  import:
    pipelines: [default]
  fields:
    title:      { from: dealname, write: false }
    stage:      { from: dealstage, write: true, values: { appointmentscheduled: first_meeting, qualifiedtobuy: proposal, presentationscheduled: quote, decisionmakerboughtin: final } }
    confidence: { from: juchu_kakudo, write: true, values: { high: a, medium: b, low: c } }
    next_step:  { from: hs_next_step, write: true }
    amount:     { from: amount, write: true }
    assignee:   { from: hubspot_owner_id, write: false, people: owners }
people:
  owners:
    "75123001": oh-member
    "75123002": oh-other
policy:
  log_meeting: auto
`
const REFUSED = { ok: false, kind: 'forbidden', body: { code: 'PLUGIN_BRIDGE_REFUSED', error: expect.any(String) } }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any, db: any
let fake: FakeHubSpot
let server: ServerType
let kekDir: string, shelfDir: string
const owner = { companyId: CO, userId: 'oh-owner', role: 'owner' }
/** Called as each request reaches the fake HubSpot, before it answers (a race test acts there). */
const arrival: { on: ((method: string, path: string) => void) | null } = { on: null }
const member = { companyId: CO, userId: 'oh-member', role: 'member' }
const reader = { companyId: CO, userId: 'oh-reader', role: 'member' }

const bridge = (m: Json, op: string, args: Json) => services.operationsDoor.bridge(m, { pluginId: 'sample-sales', version: '0.1.0', op, args })
const recordOf = (externalId: string) => (db.prepare("SELECT record_id FROM plugin_external_links WHERE company_id = ? AND external_id = ? AND object = 'deal'").get(CO, externalId) as Json).record_id as string
const versionOf = (recordId: string) => (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, recordId) as Json).version as number

beforeAll(async () => {
  fake = createFakeHubSpot()
  fake.addKey(KEY)
  server = serve({ fetch: async (req: Request, ...rest: unknown[]) => {
    await arrival.on?.(req.method, new URL(req.url).pathname)
    return (fake.app.fetch as (...a: unknown[]) => Response | Promise<Response>)(req, ...rest)
  }, port: 0, hostname: '127.0.0.1' })
  await new Promise(r => setTimeout(r, 50))
  const port = (server.address() as AddressInfo).port
  kekDir = makeTempDir('acb-oh-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  shelfDir = makeTempDir('acb-oh-shelf-')
  putSampleHub(shelfDir)
  // The business plugin with a screen of bridge 4.
  const pkg = join(shelfDir, 'sample-sales@0.1.0')
  const manifest = readFileSync(join(pkg, 'plugin.yaml'), 'utf8').replace('contract: 1', 'contract: 2')
  cpSync(join(PLUGIN_FIXTURES, 'sample-flow', 'ui'), join(pkg, 'ui'), { recursive: true })
  writeFileSync(join(pkg, 'plugin.yaml'), `${manifest}\nui:\n  bridge: 4\n  tab: { label: 案件, icon: Briefcase, entry: ui/index.html }\n`)
  Object.assign(process.env, {
    BROKER_KEK_FILE: join(kekDir, 'kek'), PLUGINS_DIR: shelfDir, ACB_ALLOW_FAKE_UPSTREAMS: '1', ACB_FAKE_HUBSPOT_URL: `http://127.0.0.1:${port}`,
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toContain('sample-sales@0.1.0')

  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'oh-owner', ts(), ts())
  for (const [u, r] of [['oh-owner', 'owner'], ['oh-member', 'member'], ['oh-other', 'member'], ['oh-reader', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts(), ts())
  }
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  ensureCompanyScope(db, CO)
  db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('oh-s-sales', ?, '営業部', 'folder', ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'oh-r1', 'oh-s-sales', 'everyone', NULL, 0, 0, ?)`).run(CO, ts())
  for (const [id, u] of [['oh-r2', 'oh-member'], ['oh-r3', 'oh-other']]) {
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'oh-s-sales', 'user', ?, 1, 1, ?)`).run(CO, id, u, ts())
  }
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'oh-owner')
  const audience = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }
  const key = (await services.keyBroker.create(owner, { service: 'hubspot', displayName: 'HubSpot', secret: KEY, audience })).value.keys[0].id
  expect((await services.plugins.install(owner, 'sample-sales', { version: '0.1.0', keyId: null })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-sales', { enabled: true })).ok).toBe(true)
  expect((await services.plugins.install(owner, 'sample-hub', { version: '0.1.0', keyId: key })).ok).toBe(true)
  expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ['confidence', 'next_step', 'log_meeting'] })).ok).toBe(true)
  expect((await services.plugins.setReadScope(owner, 'sample-hub', { userIds: ['oh-member'] })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: true })).ok).toBe(true)
  expect((await services.pluginImport.run(owner, 'sample-sales')).ok).toBe(true)
})

afterAll(async () => {
  fake.close()
  await new Promise(r => server.close(() => r(null)))
  rmSync(kekDir, { recursive: true, force: true })
  rmSync(shelfDir, { recursive: true, force: true })
})

describe('records.history: where each write went, when, and how it ended', () => {
  it('a write made in ACB shows at both places, done, with the fields it wrote, their values before and after, and its reason', async () => {
    const id = recordOf('1000000001')
    const before = (db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).fields
    const was = JSON.parse(before).next_step ?? null
    const run = await services.pluginOperations.run(member, { kind: 'human' }, 'sample-sales', id, 'update_deal', { expectedVersion: versionOf(id), fields: { next_step: '見積もりを送る' }, note: '会議で決まったため' })
    expect(run.ok, JSON.stringify(run)).toBe(true)
    const r = await bridge(member, 'records.history', { recordId: id })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    const [entry] = r.value.value.entries
    // Made in ACB outside this screen: the screen's ［元に戻す］ cannot take it back, so none is drawn (the undo's own rule).
    expect(entry).toMatchObject({ id: run.value.operation.id, operation: 'update_deal', by: 'person', fields: ['next_step'], undoable: false,
      targets: [{ place: 'outside', label: expect.any(String), result: 'done' }, { place: 'acb', result: 'done' }] })
    expect(entry.targets[0].label.length).toBeGreaterThan(0)
    expect(entry.changes).toEqual([{ field: 'next_step', before: was, after: '見積もりを送る' }])
    expect(entry.note).toBe('会議で決まったため')
    expect(entry.from).toEqual([])
  })

  it('its sources as the reader and the screen may open them; a place line is never told, nor then the reason', async () => {
    const id = recordOf('1000000001')
    const other = recordOf('1000000002')
    const run = await services.pluginOperations.run(member, { kind: 'human' }, 'sample-sales', id, 'update_deal', { expectedVersion: versionOf(id), fields: { next_step: '出どころつき' }, note: '人事の場所に移したため' })
    expect(run.ok, JSON.stringify(run)).toBe(true)
    // As if the entry had named its sources and moved the record (no plugin write does either today).
    const at = { co: CO, id, v: versionOf(id) }
    const row = db.prepare('SELECT changes FROM record_ledger WHERE company_id = ? AND record_id = ? AND version = ?').get(at.co, at.id, at.v) as Json
    db.prepare('UPDATE record_ledger SET changes = ?, decision = ? WHERE company_id = ? AND record_id = ? AND version = ?').run(
      JSON.stringify([...JSON.parse(row.changes), { field: 'place.folder', before: '営業部', after: '人事' }]),
      JSON.stringify({ reason: '', materials: [{ kind: 'record', id: other, version: 1 }, { kind: 'record', id: 'rec-not-there', version: 1 }], policyVersion: null, precedents: [], supersedes: null }),
      at.co, at.id, at.v)
    const r = await bridge(member, 'records.history', { recordId: id })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    const [entry] = r.value.value.entries
    expect(entry.id).toBe(run.value.operation.id)
    expect(entry.from).toEqual([other])
    expect(entry.changes.map((c: Json) => c.field)).toEqual(['next_step'])
    expect(entry.note).toBeNull()
    expect(JSON.stringify(r.value)).not.toContain('人事')
  })

  it('someone who does not read the record gets the one refusal, and the core\'s reader refuses them too', async () => {
    const id = recordOf('1000000001')
    expect(await bridge(reader, 'records.history', { recordId: id })).toEqual(REFUSED)
    expect(services.pluginOperations.operationsOn(reader, 'sample-sales', id)).toMatchObject({ ok: false })
    expect(services.pluginOperations.operationsOn(member, 'sample-sales', id)).toMatchObject({ ok: true })
  })
})
