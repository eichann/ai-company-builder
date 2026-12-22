// これを外すと起きる事故：会社の形の書き出しに、人や部署の名前・外の道具の id・非公開フォルダの名前が混ざって、FDE の PC へ出る
/**
 * The company's shape (会社の形, services/plugins/company-shape.ts) end to end, on a company whose every name, outside
 * id and key carries a marker (カナリア / canary / 99887766): a business plugin with its connector, a mapping, a role
 * with a holder who left, who sees and who uses it, the relay's read scope, a group, departments, a private folder.
 *
 * Guards (each fails when its code is removed):
 * - owners and admins only: a member, a department manager → 403; another company → 404;
 * - no marker anywhere in the answer, keys included (names, folder, private folder, group, the mapping's outside side,
 *   the outside people table, the key, the company name);
 * - placeholders are drawn anew for each export, and one export's placeholders agree with each other;
 * - a holder who is no longer a member is counted, never dropped silently;
 * - a mapping that does not read is `mapping-unreadable`, never its reason;
 * - every export is recorded (counts only).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chmodSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import { enableSampleSales, putSampleHub } from '../helpers/plugin-packages'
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
const KEY = 'pat-fake-NOT-REAL-canary-0123456789'
const CO = 'canary-co'
const OTHER = 'canary-co2'
const ts = () => new Date().toISOString()
/** The mapping: every outside name and the outside person id carry a marker. */
const MAPPING = `
deal:
  visible_to_folder: 営業カナリア部
  import:
    pipelines: [canary-pipeline]
  fields:
    title:      { from: dealname, write: false }
    confidence: { from: canary_prop, write: true, values: { canary_hi: a, canary_mid: b, canary_lo: c } }
    next_step:  { from: hs_next_step, write: true }
    amount:     { from: amount, write: true }
    assignee:   { from: hubspot_owner_id, write: false, people: owners }
people:
  owners:
    "99887766": canary-tanaka
approval_by:
  amount: role:sales_manager
`
/** What must never be in the answer: the markers, and a few real words of the company. */
const NEVER = [/canary/i, /カナリア/, /99887766/, /営業/, /dealname|hubspot_owner_id|hs_next_step/, /pat-fake/, /秘密/, /example\.com/]

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any, services: any, db: any
let kekDir: string, shelfDir: string
const owner = { companyId: CO, userId: 'canary-owner', role: 'owner' }

async function call(user: string | null, method: string, path: string, body?: unknown) {
  currentUser.id = user
  const res: Response = await app.request(path, { method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, text: await res.text() }
}
const shapeAs = (user: string, company = CO) => call(user, 'GET', `/api/companies/${company}/shape`)
const shapeOf = async (user = 'canary-owner') => {
  const r = await shapeAs(user)
  expect(r.status, r.text).toBe(200)
  return { text: r.text, shape: JSON.parse(r.text).data as Json }
}
const exports = () => (db.prepare("SELECT COUNT(*) AS n FROM permission_history WHERE company_id = ? AND action = 'company-shape-export'").get(CO) as Json).n as number

beforeAll(async () => {
  kekDir = makeTempDir('acb-shape-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  shelfDir = makeTempDir('acb-shape-shelf-')
  putSampleHub(shelfDir)
  // The business plugin as contract 2 with a declared role.
  const manifest = join(shelfDir, 'sample-sales@0.1.0', 'plugin.yaml')
  const { readFileSync } = await import('fs')
  writeFileSync(manifest, readFileSync(manifest, 'utf8').replace('contract: 1', 'contract: 2') + '\nroles:\n  sales_manager: { label: 営業の責任者 }\n')
  Object.assign(process.env, { BROKER_KEK_FILE: join(kekDir, 'kek'), PLUGINS_DIR: shelfDir })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const { Hono } = await import('hono')
  app = new Hono()
  app.route('/api/companies', (await import('../../src/routes/companies')).companiesRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/plugins')).pluginsRoute)
  expect((await services.pluginShelf.load()).loaded).toContain('sample-sales@0.1.0')

  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  for (const co of [CO, OTHER]) {
    db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, `カナリア商事 ${co}`, co, `${co}-x`, ts(), ts())
    ensureCompanyScope(db, co)
  }
  for (const [u, r] of [['canary-owner', 'owner'], ['canary-admin', 'admin'], ['canary-tanaka', 'member'], ['canary-boss', 'member'], ['canary-suzuki', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts(), ts())
  }
  db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('m-canary-x', 'canary-x', OTHER, 'owner', ts(), ts())
  for (const [id, name] of [['canary-dept-sales', '営業カナリア部'], ['canary-dept-back', 'カナリア経理部']]) {
    db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, CO, name, name, ts(), ts())
    db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, ?, 'folder', ?)`).run(`s-${id}`, CO, name, ts())
  }
  db.prepare('INSERT INTO department_managers (company_id, department_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(CO, 'canary-dept-sales', 'canary-boss', ts())
  for (const u of ['canary-tanaka', 'canary-boss']) {
    db.prepare('INSERT INTO department_members (company_id, department_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(CO, 'canary-dept-sales', u, ts())
  }
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'canary-r1', 's-canary-dept-sales', 'everyone', NULL, 1, 1, ?)`).run(CO, ts())
  // A private folder: neither its name nor that it exists may be in the shape.
  db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('s-canary-secret', ?, '営業カナリア部/カナリア秘密', 'folder', ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_repos (id, company_id, scope_id, created_at) VALUES ('canary-secret-repo', ?, 's-canary-secret', ?)`).run(CO, ts())
  db.prepare(`INSERT INTO member_groups (id, company_id, name, name_key, created_at) VALUES ('canary-group', ?, 'カナリア班', 'カナリア班', ?)`).run(CO, ts())
  db.prepare(`INSERT INTO member_group_members (company_id, group_id, user_id, added_at) VALUES (?, 'canary-group', 'canary-suzuki', ?)`).run(CO, ts())
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'x')

  const audience = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }
  const key = (await services.keyBroker.create(owner, { service: 'hubspot', displayName: 'カナリアの鍵', secret: KEY, audience })).value.keys[0].id
  await enableSampleSales(services.plugins, owner)
  expect((await services.plugins.install(owner, 'sample-hub', { version: '0.1.0', keyId: key })).ok).toBe(true)
  const saved = await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ['confidence', 'next_step'] })
  expect(saved.ok, JSON.stringify(saved)).toBe(true)
  expect((await services.plugins.setReadScope(owner, 'sample-hub', { departmentIds: ['canary-dept-sales'], userIds: ['canary-suzuki'] })).ok).toBe(true)
  // The role: one holder who is a member, one who left the company.
  db.prepare(`DELETE FROM plugin_role_assignments WHERE company_id = ?`).run(CO)
  db.prepare(`INSERT INTO plugin_role_assignments (company_id, plugin_id, role, user_ids, updated_at, updated_by) VALUES (?, 'sample-sales', 'sales_manager', ?, ?, 'canary-owner')`)
    .run(CO, JSON.stringify(['canary-boss', 'canary-gone']), ts())
  const seen = await call('canary-owner', 'PUT', `/api/companies/${CO}/plugins/sample-sales/audience`, {
    revision: 0, subjects: [{ type: 'department', id: 'canary-dept-sales' }, { type: 'group', id: 'canary-group' }, { type: 'user', id: 'canary-tanaka' }],
  })
  expect(seen.status, seen.text).toBe(200)
  const users = await call('canary-owner', 'PUT', `/api/companies/${CO}/plugins/sample-sales/users`, { revision: 0, subjects: [{ type: 'user', id: 'canary-tanaka' }] })
  expect(users.status, users.text).toBe(200)
})

afterAll(() => {
  rmSync(kekDir, { recursive: true, force: true })
  rmSync(shelfDir, { recursive: true, force: true })
  for (const k of ['BROKER_KEK_FILE', 'PLUGINS_DIR']) delete process.env[k]
})

describe('who may export a company\'s shape', () => {
  it('owners and admins; a member or a department manager is refused; another company is not found', async () => {
    expect((await shapeAs('canary-owner')).status).toBe(200)
    expect((await shapeAs('canary-admin')).status).toBe(200)
    expect((await shapeAs('canary-tanaka')).status).toBe(403)
    expect((await shapeAs('canary-boss')).status).toBe(403)
    expect((await shapeAs('canary-x')).status).toBe(404)
  })
})

describe('the shape holds nothing the company wrote', () => {
  it('no name, outside id, key or private folder in it, keys included', async () => {
    const { text } = await shapeOf()
    for (const never of NEVER) expect(text, String(never)).not.toMatch(never)
  })

  it('keeps the shape: placeholders that agree, the declared names, the counts', async () => {
    const { shape } = await shapeOf()
    expect(shape.shapeVersion).toBe(1)
    expect(shape.people).toHaveLength(5)
    expect(shape.departments).toHaveLength(2)
    const ids = new Set(shape.people.map((p: Json) => p.id))
    const manager = shape.people.find((p: Json) => p.manages.length === 1)
    expect(manager.role).toBe('member')
    expect(manager.departments).toEqual(manager.manages)

    const sales = shape.plugins.find((p: Json) => p.id === 'sample-sales')
    expect(sales).toMatchObject({ kind: 'business', enabled: true, onShelf: true, version: '0.1.0' })
    // The holder who left is counted; the one who is here is the department manager.
    expect(sales.roles.sales_manager).toEqual({ holders: [manager.id], notMembers: 1, bundleOverrides: 0 })
    expect(sales.writeBack.deal).toMatchObject({ title: false, confidence: true, next_step: true, assignee: false })
    expect(sales.audience.map((s: Json) => s.type).sort()).toEqual(['department', 'group', 'user'])
    for (const s of [...sales.audience, ...sales.users].filter((x: Json) => x.type === 'user')) expect(ids.has(s.id)).toBe(true)
    expect(sales.audience.find((s: Json) => s.type === 'department').id).toBe(manager.departments[0])

    const hub = shape.plugins.find((p: Json) => p.id === 'sample-hub')
    expect(hub).toMatchObject({ kind: 'connector', writeBack: null, roles: {} })
    expect(hub.readScope).toEqual(expect.arrayContaining([{ type: 'department', id: manager.departments[0] }]))
    expect(hub.readScope).toHaveLength(2)
    expect(shape.omitted).toContain('private-folders')
  })

  it('draws placeholders anew for each export', async () => {
    const a = (await shapeOf()).shape.people.map((p: Json) => p.id)
    const b = (await shapeOf()).shape.people.map((p: Json) => p.id)
    expect(a.filter((x: string) => b.includes(x))).toEqual([])
  })

  it('a mapping that does not read says so, never why', async () => {
    const version = (db.prepare(`SELECT mapping_version AS v FROM plugin_installs WHERE company_id = ? AND plugin_id = 'sample-sales'`).get(CO) as Json).v as number
    db.prepare(`INSERT INTO plugin_mappings (company_id, plugin_id, version, text, created_at, created_by) VALUES (?, 'sample-sales', ?, ?, ?, 'canary-owner')`)
      .run(CO, version + 1, 'deal:\n  fields:\n    canary_field: { from: canary_broken }\n', ts())
    db.prepare(`UPDATE plugin_installs SET mapping_version = ? WHERE company_id = ? AND plugin_id = 'sample-sales'`).run(version + 1, CO)
    try {
      const { text, shape } = await shapeOf()
      expect(shape.plugins.find((p: Json) => p.id === 'sample-sales').writeBack).toBe('mapping-unreadable')
      for (const never of NEVER) expect(text, String(never)).not.toMatch(never)
    } finally {
      db.prepare(`UPDATE plugin_installs SET mapping_version = ? WHERE company_id = ? AND plugin_id = 'sample-sales'`).run(version, CO)
    }
  })

  it('records every export, counts only', async () => {
    const before = exports()
    await shapeOf('canary-admin')
    expect(exports()).toBe(before + 1)
    const row = db.prepare(`SELECT detail, by_user FROM permission_history WHERE company_id = ? AND action = 'company-shape-export' ORDER BY seq DESC LIMIT 1`).get(CO) as Json
    expect(row.by_user).toBe('canary-admin')
    expect(Object.keys(JSON.parse(row.detail)).sort()).toEqual(['people', 'plugins'])
  })
})
