/**
 * A record's outside page (`outside.page`, bridge 4, an app of ui.app 3) through the real composition: the connector's
 * `pages` (contract 4), the record brought in by the import with the account bound, and the door's reading check.
 *
 * Guards: the page is given only to someone who reads the record now; anyone else gets the one refusal, as for a
 * record that does not exist (plugin-pages.test.ts has the building of the URL, door-answers.test.ts the door's order).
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
const KEY = 'pat-fake-NOT-REAL-outside-0123456789'
const CO = 'op-co'
const ts = () => new Date().toISOString()
const MAPPING = `
deal:
  visible_to_folder: 営業部
  import:
    pipelines: [default]
  fields:
    title:      { from: dealname, write: false }
    stage:      { from: dealstage, write: false, values: { appointmentscheduled: first_meeting, qualifiedtobuy: proposal, presentationscheduled: quote, decisionmakerboughtin: final } }
    assignee:   { from: hubspot_owner_id, write: false, people: owners }
people:
  owners:
    "75123001": op-member
    "75123002": op-owner
`
const PAGES = 'pages:\n  host: app.hubspot.com\n  objects:\n    deal: "/contacts/{account}/record/0-3/{id}"\n'
const REFUSED = { ok: false, kind: 'forbidden', body: { code: 'PLUGIN_BRIDGE_REFUSED', error: expect.any(String) } }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any, db: any
let fake: FakeHubSpot
let server: ServerType
let kekDir: string, shelfDir: string
const owner = { companyId: CO, userId: 'op-owner', role: 'owner' }
const member = { companyId: CO, userId: 'op-member', role: 'member' }
const stranger = { companyId: CO, userId: 'op-stranger', role: 'member' }

const bridge = (m: Json, op: string, args: Json) => services.operationsDoor.bridge(m, { pluginId: 'sample-sales', version: '0.1.0', op, args })
const recordOf = (externalId: string) => (db.prepare("SELECT record_id FROM plugin_external_links WHERE company_id = ? AND external_id = ? AND object = 'deal'").get(CO, externalId) as Json).record_id as string

beforeAll(async () => {
  fake = createFakeHubSpot()
  fake.addKey(KEY)
  server = serve({ fetch: fake.app.fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise(r => setTimeout(r, 50))
  const port = (server.address() as AddressInfo).port
  kekDir = makeTempDir('acb-op-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  shelfDir = makeTempDir('acb-op-shelf-')
  putSampleHub(shelfDir)
  // The connector declares its pages (contract 4); the business plugin's screen is for an app of part 3.
  const hub = join(shelfDir, 'sample-hub@0.1.0', 'plugin.yaml')
  writeFileSync(hub, `${readFileSync(hub, 'utf8').replace('contract: 1', 'contract: 4')}\n${PAGES}`)
  const pkg = join(shelfDir, 'sample-sales@0.1.0')
  const manifest = readFileSync(join(pkg, 'plugin.yaml'), 'utf8').replace('contract: 1', 'contract: 2')
  cpSync(join(PLUGIN_FIXTURES, 'sample-flow', 'ui'), join(pkg, 'ui'), { recursive: true })
  writeFileSync(join(pkg, 'plugin.yaml'), `${manifest}\nui:\n  bridge: 4\n  app: 3\n  tab: { label: 案件, icon: Briefcase, entry: ui/index.html }\n`)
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
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toEqual(expect.arrayContaining(['sample-sales@0.1.0', 'sample-hub@0.1.0']))

  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'op-owner', ts(), ts())
  for (const [u, r] of [['op-owner', 'owner'], ['op-member', 'member'], ['op-stranger', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts(), ts())
  }
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  ensureCompanyScope(db, CO)
  // 営業部 is read by op-member only: op-stranger is a member of the company who does not read the deals.
  db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('op-s-sales', ?, '営業部', 'folder', ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'op-r1', 'op-s-sales', 'everyone', NULL, 0, 0, ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'op-r2', 'op-s-sales', 'user', 'op-member', 1, 1, ?)`).run(CO, ts())
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'op-owner')
  const audience = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }
  const key = (await services.keyBroker.create(owner, { service: 'hubspot', displayName: 'HubSpot', secret: KEY, audience })).value.keys[0].id
  expect((await services.plugins.install(owner, 'sample-sales', { version: '0.1.0', keyId: null })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-sales', { enabled: true })).ok).toBe(true)
  expect((await services.plugins.install(owner, 'sample-hub', { version: '0.1.0', keyId: key })).ok).toBe(true)
  expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING })).ok).toBe(true)
  expect((await services.plugins.setReadScope(owner, 'sample-hub', { userIds: ['op-member'] })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: true })).ok).toBe(true)
  expect((await services.pluginImport.run(owner, 'sample-sales')).ok).toBe(true)
})

afterAll(async () => {
  fake.close()
  await new Promise(r => server.close(() => r(null)))
  rmSync(kekDir, { recursive: true, force: true })
  rmSync(shelfDir, { recursive: true, force: true })
})

describe('outside.page: the record\'s page on the service, only to someone who reads the record', () => {
  it('a reader gets the page on the service\'s web screen, of the account the import bound', async () => {
    const r = await bridge(member, 'outside.page', { recordId: recordOf('1000000001') })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(r.value.value).toEqual({ url: 'https://app.hubspot.com/contacts/90000001/record/0-3/1000000001' })
  })

  it('a member who does not read the record gets the one refusal, the same as for a record that does not exist', async () => {
    expect(await bridge(stranger, 'outside.page', { recordId: recordOf('1000000001') })).toEqual(REFUSED)
    expect(await bridge(member, 'outside.page', { recordId: 'deal-zzzzzzzz' })).toEqual(REFUSED)
  })
})
