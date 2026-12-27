/**
 * Business roles end to end (plan C3 「役割」, `.claude/rules/plugin-roles.md`):
 * a contract-2 business plugin declares `sales_manager`; the company assigns
 * it (owner / admin), a まとまり (the deal) may override it; the approver,
 * the delegate and the engine's `who` all resolve it through the one service.
 *
 * Guards (each mutation-checked):
 * - an approval whose rule is the role goes to its holder; a department
 *   manager who does not hold it cannot approve; nobody assigned → an owner /
 *   admin is asked;
 * - a まとまり's override wins over the company's for that deal only; only an
 *   owner / admin or the まとまり's department manager may set it;
 * - an absent holder's delegate approves on their behalf;
 * - a type's action `who: [role:…]` is met by the holder only;
 * - assignments name only this company's members; members cannot assign.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import type { AddressInfo } from 'net'
import { serve, type ServerType } from '@hono/node-server'
import { createFakeHubSpot, type FakeHubSpot } from '../fakes/hubspot/fake-hubspot'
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
const KEY = 'pat-fake-NOT-REAL-roles-0123456789'
const CO = 'ro-co'
const OTHER = 'ro-co2'
const ts = () => new Date().toISOString()
const MAPPING = `
deal:
  visible_to_folder: 営業部
  import:
    pipelines: [default]
  fields:
    title:      { from: dealname, write: false }
    confidence: { from: juchu_kakudo, write: true, values: { high: a, medium: b, low: c } }
    next_step:  { from: hs_next_step, write: true }
    amount:     { from: amount, write: true }
    assignee:   { from: hubspot_owner_id, write: false, people: owners }
people:
  owners:
    "75123001": ro-member
approval_by:
  amount: role:sales_manager
`
const ACK = ['confidence', 'next_step']

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any, services: any, db: any
let fake: FakeHubSpot
let server: ServerType
let kekDir: string, shelfDir: string
const owner = { companyId: CO, userId: 'ro-owner', role: 'owner' }
const m = (userId: string) => ({ companyId: CO, userId, role: 'member' })

async function call(opts: { user?: string; token?: string; method: string; path: string; body?: unknown; app?: string | null; kinds?: string }) {
  currentUser.id = opts.user ?? null
  // The app's version (0.9.0 shows an OK's reasons on its card: only its press gives one); `app: null` sends none.
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(opts.app === null ? {} : { 'X-ACB-Client-Version': opts.app ?? '0.9.0' }) }
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`
  if (opts.kinds) headers['X-ACB-Approval-Kinds'] = opts.kinds
  const res: Response = await app.request(opts.path, { method: opts.method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const P = `/api/companies/${CO}/plugins/sample-sales/roles`
const approve = (user: string, a: Json, reason = '確認しました') => call({ user, method: 'POST', path: `/api/companies/${CO}/approvals/${a.id}/approve`, body: { hash: a.hash, reason } })

async function tokenFor(user: string): Promise<string> {
  const r = await call({ user, method: 'POST', path: `/api/companies/${CO}/me/record-tokens`, body: { conversationId: 'conv-ro', agent: 'claude-code', scope: 'act' } })
  if (r.status !== 201) throw new Error(JSON.stringify(r.body))
  return r.body.data.token
}
const recordOf = (externalId: string) => (db.prepare("SELECT record_id FROM plugin_external_links WHERE company_id = ? AND external_id = ? AND object = 'deal'").get(CO, externalId) as Json).record_id as string
const versionOf = (recordId: string) => (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, recordId) as Json).version as number

/** The member's AI asks to change a deal's amount: an approval request (202). */
async function aiAsksAmount(externalId: string, amount: number) {
  const id = recordOf(externalId)
  await call({ user: 'ro-member', method: 'POST', path: `/api/companies/${CO}/plugins/sample-sales/records/${id}/operations/refresh_deal`, body: {} })
  const r = await call({
    token: await tokenFor('ro-member'), method: 'POST', path: `/api/records-ai/plugins/sample-sales/records/${id}/operations/update_deal`,
    body: { expectedVersion: versionOf(id), fields: { amount }, note: '先方の依頼（議事録）' },
  })
  expect(r.status).toBe(202)
  return r.body.data.approval as Json
}

beforeAll(async () => {
  fake = createFakeHubSpot()
  fake.addKey(KEY)
  server = serve({ fetch: fake.app.fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise(r => setTimeout(r, 50))
  const port = (server.address() as AddressInfo).port
  kekDir = makeTempDir('acb-ro-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  shelfDir = makeTempDir('acb-ro-shelf-')
  putSampleHub(shelfDir)
  // The business plugin as contract 2 with a declared role, and a deal action only the role (or the assignee) may do.
  const manifest = join(shelfDir, 'sample-sales@0.1.0', 'plugin.yaml')
  // update_deal is the role's too (so a delegate may run it: the ok_by tests at the end), named first: one's own right counts before it.
  writeFileSync(manifest, readFileSync(manifest, 'utf8').replace('contract: 1', 'contract: 2')
    .replace('who: [assignee, dept_manager, admin, ai]', 'who: [role:sales_manager, assignee, dept_manager, admin, ai]') + '\nroles:\n  sales_manager: { label: 営業の責任者 }\n  deal_maker: { label: 案件を作る人 }\n')
  const deal = join(shelfDir, 'sample-sales@0.1.0', 'types', 'deal.md')
  writeFileSync(deal, readFileSync(deal, 'utf8').replace('final: [won, lost]\n', 'final: [won, lost]\nactions:\n  close_won: { label: 受注にする, from: [open], to: won, who: [role:sales_manager], note: optional }\n'))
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
  const { Hono } = await import('hono')
  app = new Hono()
  app.route('/api/companies/:companyId', (await import('../../src/routes/plugins')).pluginsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/records')).recordsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/approvals')).approvalsRoute)
  app.route('/api/records-ai', (await import('../../src/routes/records-ai')).recordsAiRoute)
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded).toContain('sample-sales@0.1.0')

  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  for (const co of [CO, OTHER]) {
    db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, `${co}-x`, ts(), ts())
    ensureCompanyScope(db, co)
  }
  for (const [u, r] of [['ro-owner', 'owner'], ['ro-admin', 'admin'], ['ro-member', 'member'], ['ro-boss', 'member'], ['ro-lead', 'member'], ['ro-lead2', 'member'], ['ro-cover', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts(), ts())
  }
  db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('m-ro-x', 'ro-x', OTHER, 'owner', ts(), ts())
  db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('ro-d-sales', CO, '営業部', '営業部', ts(), ts())
  db.prepare('INSERT INTO department_managers (company_id, department_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(CO, 'ro-d-sales', 'ro-boss', ts())
  db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('ro-s-sales', ?, '営業部', 'folder', ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'ro-r1', 'ro-s-sales', 'everyone', NULL, 0, 0, ?)`).run(CO, ts())
  for (const [i, u] of ['ro-member', 'ro-boss', 'ro-lead', 'ro-lead2', 'ro-cover'].entries()) {
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'ro-s-sales', 'user', ?, 1, 1, ?)`).run(CO, `ro-r${i + 2}`, u, ts())
  }
  for (const co of [CO, OTHER]) db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(co, ts(), 'x')
  const audience = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }
  const key = (await services.keyBroker.create(owner, { service: 'hubspot', displayName: 'HubSpot', secret: KEY, audience })).value.keys[0].id
  await enableSampleSales(services.plugins, owner)
  expect((await services.plugins.install(owner, 'sample-hub', { version: '0.1.0', keyId: key })).ok).toBe(true)
  const saved = await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ACK })
  expect(saved.ok, JSON.stringify(saved)).toBe(true)
  expect((await services.plugins.setReadScope(owner, 'sample-hub', { userIds: ['ro-member'] })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: true })).ok).toBe(true)
  expect((await services.pluginImport.run(owner, 'sample-sales')).ok).toBe(true)
})

afterAll(async () => {
  fake.close()
  await new Promise(r => server.close(() => r(null)))
  rmSync(kekDir, { recursive: true, force: true })
  rmSync(shelfDir, { recursive: true, force: true })
  for (const k of ['BROKER_KEK_FILE', 'PLUGINS_DIR', 'ACB_ALLOW_FAKE_UPSTREAMS', 'ACB_FAKE_HUBSPOT_URL']) delete process.env[k]
})

describe('the company assigns a declared role (owner / admin)', () => {
  it('lists the declared role; only this company\'s members; members cannot assign; every change is in the history', async () => {
    const view = await call({ user: 'ro-admin', method: 'GET', path: P })
    expect(view.status).toBe(200)
    // Starting value (管理画面の見直し 2-4): the 部署の管理役 of the department the first mapping names (営業部: ro-boss).
    expect(view.body.data.roles).toEqual([{ name: 'sales_manager', label: '営業の責任者', description: null, userIds: ['ro-boss'] }, { name: 'deal_maker', label: '案件を作る人', description: null, userIds: ['ro-boss'] }])
    expect((await call({ user: 'ro-member', method: 'PUT', path: `${P}/sales_manager`, body: { userIds: ['ro-member'] } })).status).toBe(403)
    expect((await call({ user: 'ro-admin', method: 'PUT', path: `${P}/sales_manager`, body: { userIds: ['ro-x'] } })).body.code).toBe('ROLE_HOLDERS_INVALID')
    expect((await call({ user: 'ro-admin', method: 'PUT', path: `${P}/no_such_role`, body: { userIds: [] } })).status).toBe(404)
    const set = await call({ user: 'ro-admin', method: 'PUT', path: `${P}/sales_manager`, body: { userIds: ['ro-lead'] } })
    expect(set.status).toBe(200)
    expect(set.body.data.roles[0].userIds).toEqual(['ro-lead'])
    expect(set.body.data.history[0]).toMatchObject({ role: 'sales_manager', bundleId: null, action: 'assign', userIds: ['ro-lead'], by: 'ro-admin' })
    // Another company sees no such plugin.
    expect((await call({ user: 'ro-x', method: 'GET', path: `/api/companies/${OTHER}/plugins/sample-sales/roles` })).status).toBe(404)
  })
})

describe('the approver is the role\'s holder', () => {
  it('the request goes to the holder; the department manager who does not hold it cannot approve; the holder can', async () => {
    const a = await aiAsksAmount('1000000001', 1500000)
    expect(a).toMatchObject({ approver: 'ro-lead', approverRule: 'role', approverRole: 'sales_manager', approverRuleLabel: '営業の責任者' })
    expect((await approve('ro-boss', a)).status).toBe(404)
    const r = await approve('ro-lead', a)
    expect(r.status).toBe(200)
    expect(r.body.data.approval.state).toBe('approved')
  })

  it('a まとまり\'s override wins for that deal; only an owner / admin or its department manager sets it; null goes back', async () => {
    const deal = recordOf('1000000001')
    expect((await call({ user: 'ro-member', method: 'PUT', path: `${P}/sales_manager/bundles/${deal}`, body: { userIds: ['ro-member'] } })).status).toBe(403)
    const set = await call({ user: 'ro-boss', method: 'PUT', path: `${P}/sales_manager/bundles/${deal}`, body: { userIds: ['ro-lead2'] } })
    expect(set.status).toBe(200)
    expect(set.body.data.overrides).toEqual([{ role: 'sales_manager', bundleId: deal, title: expect.any(String), userIds: ['ro-lead2'] }])
    const a = await aiAsksAmount('1000000001', 1600000)
    expect(a.approver).toBe('ro-lead2')
    expect((await approve('ro-lead', a)).status).toBe(404)
    // Another deal keeps the company's holder.
    expect((await aiAsksAmount('1000000002', 900000)).approver).toBe('ro-lead')
    expect((await approve('ro-lead2', a)).status).toBe(200)
    // Cleared: the company's holder again.
    expect((await call({ user: 'ro-boss', method: 'PUT', path: `${P}/sales_manager/bundles/${deal}`, body: { userIds: null } })).status).toBe(200)
    expect((await aiAsksAmount('1000000001', 1700000)).approver).toBe('ro-lead')
  })

  it('an absent holder\'s delegate approves on their behalf (also a holder who was not the one asked)', async () => {
    // Two holders: the request goes to ro-lead; ro-lead2 holds the role too.
    expect((await call({ user: 'ro-owner', method: 'PUT', path: `${P}/sales_manager`, body: { userIds: ['ro-lead', 'ro-lead2'] } })).status).toBe(200)
    const today = services.absences.view(owner, 'ro-lead2').value.today as string
    const a = await aiAsksAmount('1000000001', 1800000)
    expect(a.approver).toBe('ro-lead')
    expect((await approve('ro-cover', a)).status).toBe(404)
    const absence = services.absences.create(owner, { userId: 'ro-lead2', from: today, until: today, delegateId: 'ro-cover' }).value.absence.id as string
    try {
      const r = await approve('ro-cover', a, '不在のため代わりに')
      expect(r.status).toBe(200)
      expect(r.body.data.approval.outcome).toMatchObject({ by: 'ro-cover', onBehalfOf: 'ro-lead2' })
    } finally {
      expect(services.absences.remove(owner, absence).ok).toBe(true)
      expect((await call({ user: 'ro-owner', method: 'PUT', path: `${P}/sales_manager`, body: { userIds: ['ro-lead'] } })).status).toBe(200)
    }
  })

  it('nobody holds the role: an owner / admin is asked', async () => {
    expect((await call({ user: 'ro-owner', method: 'PUT', path: `${P}/sales_manager`, body: { userIds: [] } })).status).toBe(200)
    const a = await aiAsksAmount('1000000002', 950000)
    expect(a.approver).toBe('ro-admin')
    expect((await approve('ro-boss', a)).status).toBe(404)
    expect((await call({ user: 'ro-owner', method: 'PUT', path: `${P}/sales_manager`, body: { userIds: ['ro-lead'] } })).status).toBe(200)
  })
})

describe('how a deal\'s requests stand, for a plugin\'s screen (approvals.status)', () => {
  it('a role\'s request waits for its holders who read its place now, never the requester; decided, it waits for nobody', async () => {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('m-ro-outside', 'ro-outside', CO, 'member', ts(), ts())
    expect((await call({ user: 'ro-owner', method: 'PUT', path: `${P}/sales_manager`, body: { userIds: ['ro-lead', 'ro-lead2', 'ro-member', 'ro-outside'] } })).status).toBe(200)
    try {
      const deal = recordOf('1000000002')
      const a = await aiAsksAmount('1000000002', 990000)
      const lineOf = () => services.approvals.onRecord(m('ro-member'), 'sample-sales', ['update_deal'], deal).find((l: Json) => l.id === a.id)
      // ro-outside holds the role but does not read 営業部; ro-member asked.
      expect(lineOf()).toMatchObject({ state: 'pending', asked: [{ field: 'amount', after: 990000 }], waitingFor: ['ro-lead', 'ro-lead2'], outcome: null })
      expect((await approve('ro-lead2', a, '金額を確かめました')).status).toBe(200)
      // Nobody holding the role: the owner / admin asked instead is the one waited for (never "nobody").
      expect((await call({ user: 'ro-owner', method: 'PUT', path: `${P}/sales_manager`, body: { userIds: [] } })).status).toBe(200)
      const b = await aiAsksAmount('1000000002', 991000)
      const waiting = services.approvals.onRecord(m('ro-member'), 'sample-sales', ['update_deal'], deal).find((l: Json) => l.id === b.id).waitingFor
      expect([b.approver, waiting]).toEqual(['ro-admin', ['ro-admin']])
      expect(lineOf()).toMatchObject({ state: 'approved', waitingFor: [], outcome: { by: 'ro-lead2', note: '金額を確かめました', at: expect.any(String) } })
    } finally {
      expect((await call({ user: 'ro-owner', method: 'PUT', path: `${P}/sales_manager`, body: { userIds: ['ro-lead'] } })).status).toBe(200)
    }
  })
})

describe('the engine\'s who: role:<name>', () => {
  it('a type\'s action for the role is done by its holder only (not the department manager, not the assignee alone)', async () => {
    const deal = recordOf('1000000002')
    const act = (userId: string) => services.recordEngine.act(m(userId), { kind: 'human' }, deal, 'close_won', { expectedVersion: versionOf(deal) })
    expect(await act('ro-boss')).toMatchObject({ ok: false, body: { code: 'NOT_ALLOWED' } })
    expect(await act('ro-member')).toMatchObject({ ok: false, body: { code: 'NOT_ALLOWED' } })
    const done = await act('ro-lead')
    expect(done.ok, JSON.stringify(done)).toBe(true)
    expect(done.value.record.state).toBe('won')
  })
})

describe('a plugin write\'s ok_by: the holder\'s own write is their OK, never their delegate\'s', () => {
  it('the delegate of an absent holder may run the operation, but is told the holder\'s OK is needed; the holder\'s own write goes', async () => {
    const { parseTypeFile } = await import('../../../shared/core/record-types')
    const deal = recordOf('1000000001')
    const row = db.prepare("SELECT version, definition FROM record_types WHERE company_id = ? AND name = 'deal' ORDER BY version DESC LIMIT 1").get(CO) as Json
    const text = readFileSync(join(shelfDir, 'sample-sales@0.1.0', 'types', 'deal.md'), 'utf8')
      .replace('states: [open', 'rules:\n  first: { when: { confidence: a }, ok_by: role:sales_manager, say: 確度 A には責任者の OK が要ります }\nstates: [open')
    const parsed = parseTypeFile('deal', text, { rules: true })
    if (!parsed.ok) throw new Error(parsed.errors.join())
    const store = (definition: string) => db.prepare("UPDATE record_types SET definition = ? WHERE company_id = ? AND name = 'deal' AND version = ?").run(definition, CO, row.version)
    store(JSON.stringify({ ...JSON.parse(row.definition), rules: parsed.definition.rules }))
    expect((await call({ user: 'ro-owner', method: 'PUT', path: `${P}/sales_manager`, body: { userIds: ['ro-lead'] } })).status).toBe(200)
    const today = services.absences.view(owner, 'ro-lead').value.today as string
    const absence = services.absences.create(owner, { userId: 'ro-lead', from: today, until: today, delegateId: 'ro-cover' }).value.absence.id as string
    const write = (userId: string) => services.pluginOperations.run(m(userId), { kind: 'human' }, 'sample-sales', deal, 'update_deal',
      { expectedVersion: versionOf(deal), fields: { confidence: 'a' }, note: '確度を上げる' })
    try {
      expect(await write('ro-cover')).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET', unmet: [{ rule: 'first', ok: { by: 'role:sales_manager', label: '営業の責任者' } }] } })
      const own = await write('ro-lead')
      expect(own.ok, JSON.stringify(own)).toBe(true)
    } finally {
      expect(services.absences.remove(owner, absence).ok).toBe(true)
      store(row.definition)
    }
  })
})

describe('a plugin write\'s ok_by, on an approval: the approver\'s own press is the OK (owner decision 2026-12-22)', () => {
  it('asked for without the OK; approved by one holding the role it goes; by a delegate, or one the rule does not name, it is not sent', async () => {
    const { parseTypeFile } = await import('../../../shared/core/record-types')
    const row = db.prepare("SELECT version, definition FROM record_types WHERE company_id = ? AND name = 'deal' ORDER BY version DESC LIMIT 1").get(CO) as Json
    const store = (definition: string) => db.prepare("UPDATE record_types SET definition = ? WHERE company_id = ? AND name = 'deal' AND version = ?").run(definition, CO, row.version)
    const rule = (okBy: string) => {
      const text = readFileSync(join(shelfDir, 'sample-sales@0.1.0', 'types', 'deal.md'), 'utf8')
        .replace('states: [open', `rules:\n  first: { when: { amount: { gte: 1 } }, ok_by: ${okBy}, say: 金額には OK が要ります }\nstates: [open`)
      const parsed = parseTypeFile('deal', text, { rules: true })
      if (!parsed.ok) throw new Error(parsed.errors.join())
      store(JSON.stringify({ ...JSON.parse(row.definition), rules: parsed.definition.rules }))
    }
    const amountOf = (externalId: string) => fake.deal(externalId)!.properties.amount
    expect((await call({ user: 'ro-owner', method: 'PUT', path: `${P}/sales_manager`, body: { userIds: ['ro-lead', 'ro-lead2'] } })).status).toBe(200)
    const today = services.absences.view(owner, 'ro-lead2').value.today as string
    let absence: string | null = null
    try {
      rule('role:sales_manager')
      // The holder approves: their press is the OK, and it is sent.
      const a = await aiAsksAmount('1000000001', 1310000)
      // The card says the rule in its own words (the approver's press is its OK), and keeps every change in sight
      // (a batch approval leaves such a request out: approval-batches.test.ts).
      const card = await services.approvals.get({ companyId: CO, userId: 'ro-lead', role: 'member' }, a.id)
      expect(card.ok, JSON.stringify(card)).toBe(true)
      expect(card.value.approval.glance).toMatchObject({ reasons: ['金額には OK が要ります'], fold: false })
      expect(card.value.approval.okRequest).toEqual({ says: ['金額には OK が要ります'] })
      // While they do not read the record: no rule's words, reason or mark either (a rule may name a field or an amount).
      const target = recordOf('1000000001')
      const was = db.prepare('SELECT personal_owner FROM records WHERE company_id = ? AND id = ?').get(CO, target) as Json
      const setOwner = (to: string | null) => db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run(to, CO, target)
      setOwner('ro-owner')
      try {
        const hidden = await services.approvals.get({ companyId: CO, userId: 'ro-lead', role: 'member' }, a.id)
        expect(hidden.value.approval).toMatchObject({ contentHidden: true, changes: [] })
        expect(hidden.value.approval.okRequest ?? null).toBeNull()
        expect(hidden.value.approval.glance ?? null).toBeNull()
        expect(JSON.stringify(hidden.value)).not.toContain('OK が要ります')
      } finally {
        setOwner(was.personal_owner)
      }
      expect((await approve('ro-lead', a)).status).toBe(200)
      expect(amountOf('1000000001')).toBe('1310000')
      // A rule naming someone the approver is not (the department's manager): the press is not that OK; nothing sent.
      rule('dept_manager')
      const c = await aiAsksAmount('1000000002', 1330000)
      expect(await approve('ro-lead', c)).toMatchObject({ status: 409, body: { code: 'RULE_NOT_MET' } })
      expect(amountOf('1000000002')).not.toBe('1330000')
      // The department's manager approving as the delegate of an absent holder: a delegate's press is never the OK,
      // whoever they are; nothing sent, the request stays.
      absence = services.absences.create(owner, { userId: 'ro-lead2', from: today, until: today, delegateId: 'ro-boss' }).value.absence.id as string
      expect(await approve('ro-boss', c)).toMatchObject({ status: 409, body: { code: 'RULE_NOT_MET' } })
      expect(amountOf('1000000002')).not.toBe('1330000')
    } finally {
      if (absence) expect(services.absences.remove(owner, absence).ok).toBe(true)
      store(row.definition)
      expect((await call({ user: 'ro-owner', method: 'PUT', path: `${P}/sales_manager`, body: { userIds: ['ro-lead'] } })).status).toBe(200)
    }
  })
})

describe('a plugin request keeps the ok_by rules it was asked under: any other set at the press or before the send is stale, nothing sent', () => {
  it('an OK rule added after the request is not given by the press; a rule written otherwise is stale, also while the outside is read', async () => {
    const { parseTypeFile } = await import('../../../shared/core/record-types')
    const row = db.prepare("SELECT version, definition FROM record_types WHERE company_id = ? AND name = 'deal' ORDER BY version DESC LIMIT 1").get(CO) as Json
    const store = (definition: string) => db.prepare("UPDATE record_types SET definition = ? WHERE company_id = ? AND name = 'deal' AND version = ?").run(definition, CO, row.version)
    const rule = (say: string) => {
      const text = readFileSync(join(shelfDir, 'sample-sales@0.1.0', 'types', 'deal.md'), 'utf8')
        .replace('states: [open', `rules:\n  first: { when: { amount: { gte: 1 } }, ok_by: role:sales_manager, say: ${say} }\nstates: [open`)
      const parsed = parseTypeFile('deal', text, { rules: true })
      if (!parsed.ok) throw new Error(parsed.errors.join())
      store(JSON.stringify({ ...JSON.parse(row.definition), rules: parsed.definition.rules }))
    }
    const amountOf = (externalId: string) => fake.deal(externalId)!.properties.amount
    const stateOf = async (a: Json) => (await services.approvals.get({ companyId: CO, userId: 'ro-lead', role: 'member' }, a.id)).value.approval.state
    expect((await call({ user: 'ro-owner', method: 'PUT', path: `${P}/sales_manager`, body: { userIds: ['ro-lead'] } })).status).toBe(200)
    try {
      // Asked when no OK was needed; the rule added afterwards would be given by the holder's press, unseen: stale.
      const a = await aiAsksAmount('1000000001', 1410000)
      rule('金額には OK が要ります')
      expect(await approve('ro-lead', a)).toMatchObject({ status: 409, body: { code: 'APPROVAL_STALE', error: 'お願いのあとで、OK が要る決まりが変わったため、送っていません。もう一度お願いしてください' } })
      expect(amountOf('1000000001')).not.toBe('1410000')
      expect(await stateOf(a)).toBe('stale')
      // Asked under the rule, the rule then written otherwise: stale, nothing sent.
      const b = await aiAsksAmount('1000000002', 1420000)
      rule('金額の変更には責任者の OK が要ります')
      expect(await approve('ro-lead', b)).toMatchObject({ status: 409, body: { code: 'APPROVAL_STALE' } })
      expect(amountOf('1000000002')).not.toBe('1420000')
      // Pressed, and the rule written otherwise while the outside is read: stale, nothing sent.
      const c = await aiAsksAmount('1000000001', 1430000)
      const release = fake.faults.holdRequests()
      const pressing = approve('ro-lead', c)
      await new Promise(r => setTimeout(r, 200))
      rule('金額には OK が要ります')
      release()
      expect(await pressing).toMatchObject({ status: 409, body: { code: 'APPROVAL_STALE' } })
      expect(amountOf('1000000001')).not.toBe('1430000')
      // An app whose card does not show the OK's reasons (before 0.9.0, or none said): its press gives no OK; nothing sent.
      const e = await aiAsksAmount('1000000002', 1435000)
      const fromOldApp = (app: string | null) => call({ user: 'ro-lead', method: 'POST', path: `/api/companies/${CO}/approvals/${e.id}/approve`, body: { hash: e.hash, reason: '確認しました' }, app })
      expect(await fromOldApp('0.8.14')).toMatchObject({ status: 409, body: { code: 'OK_NEEDS_APP' } })
      expect(await fromOldApp(null)).toMatchObject({ status: 409, body: { code: 'OK_NEEDS_APP' } })
      expect(amountOf('1000000002')).not.toBe('1435000')
      // The phone page (no app version) gives the OK only when it says it drew the reasons above its button.
      const fromPhone = (kinds?: string) => call({ user: 'ro-lead', method: 'POST', path: `/api/companies/${CO}/approvals/${e.id}/approve`, body: { hash: e.hash, reason: '確認しました' }, app: null, ...(kinds ? { kinds } : {}) })
      expect(await fromPhone('skill-share')).toMatchObject({ status: 409, body: { code: 'OK_NEEDS_APP' } })
      expect(amountOf('1000000002')).not.toBe('1435000')
      expect((await fromPhone('ok-reasons')).status).toBe(200)
      expect(amountOf('1000000002')).toBe('1435000')
      // The rules as asked: the holder's press is the OK, and it is sent.
      const d = await aiAsksAmount('1000000002', 1440000)
      expect((await approve('ro-lead', d)).status).toBe(200)
      expect(amountOf('1000000002')).toBe('1440000')
    } finally {
      store(row.definition)
    }
  })
})

describe('the card names every OK the send needs: also a field the outside fills from a property the write sets', () => {
  it('next_step and purpose both read hs_next_step: asking next_step needs the OK purpose\'s rule asks, and the card says it', async () => {
    const { parseTypeFile } = await import('../../../shared/core/record-types')
    const row = db.prepare("SELECT version, definition FROM record_types WHERE company_id = ? AND name = 'deal' ORDER BY version DESC LIMIT 1").get(CO) as Json
    const store = (definition: string) => db.prepare("UPDATE record_types SET definition = ? WHERE company_id = ? AND name = 'deal' AND version = ?").run(definition, CO, row.version)
    const text = readFileSync(join(shelfDir, 'sample-sales@0.1.0', 'types', 'deal.md'), 'utf8')
      .replace('states: [open', 'rules:\n  urgent: { when: { purpose: { eq: 至急 } }, ok_by: role:sales_manager, say: 至急の案件には責任者の OK が要ります }\nstates: [open')
    const parsed = parseTypeFile('deal', text, { rules: true })
    if (!parsed.ok) throw new Error(parsed.errors.join())
    const twoFromOne = MAPPING.replace('    amount:     { from: amount, write: true }\n', '    amount:     { from: amount, write: true }\n    purpose:    { from: hs_next_step, write: false }\n')
      .replace('  amount: role:sales_manager\n', '  amount: role:sales_manager\n  next_step: role:sales_manager\n') + 'policy:\n  next_step: prior\n'
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: twoFromOne, acknowledgeAuto: ['confidence'] })).ok).toBe(true)
    store(JSON.stringify({ ...JSON.parse(row.definition), rules: parsed.definition.rules }))
    expect((await call({ user: 'ro-owner', method: 'PUT', path: `${P}/sales_manager`, body: { userIds: ['ro-lead'] } })).status).toBe(200)
    try {
      const id = recordOf('1000000001')
      await call({ user: 'ro-member', method: 'POST', path: `/api/companies/${CO}/plugins/sample-sales/records/${id}/operations/refresh_deal`, body: {} })
      const r = await call({
        token: await tokenFor('ro-member'), method: 'POST', path: `/api/records-ai/plugins/sample-sales/records/${id}/operations/update_deal`,
        body: { expectedVersion: versionOf(id), fields: { next_step: '至急' }, note: '先方の依頼（議事録）' },
      })
      expect(r.status, JSON.stringify(r.body)).toBe(202)
      const card = (await services.approvals.get(m('ro-lead'), r.body.data.approval.id)).value.approval
      expect(card.okRequest?.says, JSON.stringify(card.okRequest)).toEqual(['至急の案件には責任者の OK が要ります'])
      // The press is that OK, as the card said: sent.
      expect((await approve('ro-lead', r.body.data.approval)).status).toBe(200)
      expect(fake.deal('1000000001')!.properties.hs_next_step).toBe('至急')
    } finally {
      store(row.definition)
      expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ACK })).ok).toBe(true)
    }
  })
})

describe('a plugin request made before its rules were recorded goes as before only while its write needs no OK now', () => {
  it('stale when an OK is needed now (its card never named it); sent when none is', async () => {
    const { parseTypeFile } = await import('../../../shared/core/record-types')
    const { canonicalJson } = await import('../../../shared/core/fixed-content')
    const { hashCanonical } = await import('../../src/lib/content-hash')
    const row = db.prepare("SELECT version, definition FROM record_types WHERE company_id = ? AND name = 'deal' ORDER BY version DESC LIMIT 1").get(CO) as Json
    const store = (definition: string) => db.prepare("UPDATE record_types SET definition = ? WHERE company_id = ? AND name = 'deal' AND version = ?").run(definition, CO, row.version)
    const rule = () => {
      const text = readFileSync(join(shelfDir, 'sample-sales@0.1.0', 'types', 'deal.md'), 'utf8')
        .replace('states: [open', 'rules:\n  first: { when: { amount: { gte: 1 } }, ok_by: role:sales_manager, say: 金額には OK が要ります }\nstates: [open')
      const parsed = parseTypeFile('deal', text, { rules: true })
      if (!parsed.ok) throw new Error(parsed.errors.join())
      store(JSON.stringify({ ...JSON.parse(row.definition), rules: parsed.definition.rules }))
    }
    /** The request as a server before this change stored it: the same payload without `rules`. */
    const madeBefore = (a: Json): Json => {
      const fixed = db.prepare("SELECT version, canonical FROM fixed_payloads WHERE company_id = ? AND owner_kind = 'approval' AND owner_id = ? ORDER BY version DESC LIMIT 1").get(CO, a.id) as Json
      const payload = JSON.parse(fixed.canonical)
      expect(payload.rules).toEqual([])
      delete payload.rules
      const canonical = canonicalJson(payload)
      const hash = hashCanonical(canonical)
      const trigger = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'fixed_payloads_immutable'").get() as Json).sql as string
      db.exec('DROP TRIGGER fixed_payloads_immutable')
      try {
        db.prepare("UPDATE fixed_payloads SET canonical = ?, hash = ? WHERE company_id = ? AND owner_kind = 'approval' AND owner_id = ? AND version = ?").run(canonical, hash, CO, a.id, fixed.version)
      } finally { db.exec(trigger) }
      return { ...a, hash }
    }
    const amountOf = (externalId: string) => fake.deal(externalId)!.properties.amount
    expect((await call({ user: 'ro-owner', method: 'PUT', path: `${P}/sales_manager`, body: { userIds: ['ro-lead'] } })).status).toBe(200)
    try {
      // No OK needed now: it goes as before.
      const a = madeBefore(await aiAsksAmount('1000000001', 1460000))
      expect((await approve('ro-lead', a)).status).toBe(200)
      expect(amountOf('1000000001')).toBe('1460000')
      // An OK needed now, that its card never named: the press does not give it.
      const b = madeBefore(await aiAsksAmount('1000000002', 1470000))
      rule()
      expect(await approve('ro-lead', b)).toMatchObject({ status: 409, body: { code: 'APPROVAL_STALE' } })
      expect(amountOf('1000000002')).not.toBe('1470000')
    } finally {
      store(row.definition)
    }
  })
})

describe('a department manager\'s own plugin write is the dept_manager OK only where they read (owner decisions 2026-12-13, 2026-12-22)', () => {
  it('a manager who reads writes with their OK; one who does not is answered as a missing record; an approver who does not read cannot approve', async () => {
    const { parseTypeFile } = await import('../../../shared/core/record-types')
    const row = db.prepare("SELECT version, definition FROM record_types WHERE company_id = ? AND name = 'deal' ORDER BY version DESC LIMIT 1").get(CO) as Json
    const store = (definition: string) => db.prepare("UPDATE record_types SET definition = ? WHERE company_id = ? AND name = 'deal' AND version = ?").run(definition, CO, row.version)
    const text = readFileSync(join(shelfDir, 'sample-sales@0.1.0', 'types', 'deal.md'), 'utf8')
      .replace('states: [open', 'rules:\n  high_ok: { when: { confidence: a }, ok_by: dept_manager, say: 確度を A にするには部署の管理役の OK が要ります }\nstates: [open')
    const parsed = parseTypeFile('deal', text, { rules: true })
    if (!parsed.ok) throw new Error(parsed.errors.join())
    const kakudo = (externalId: string) => fake.deal(externalId)!.properties.juchu_kakudo
    const updateConfidence = (user: string, externalId: string) => {
      const id = recordOf(externalId)
      return call({ user, method: 'POST', path: `/api/companies/${CO}/plugins/sample-sales/records/${id}/operations/update_deal`, body: { expectedVersion: versionOf(id), fields: { confidence: 'a' }, note: '確度を上げる' } })
    }
    // A manager of 営業部 who is not among the readers of its read-restricted folder.
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('m-ro-blind', 'ro-blind', CO, 'member', ts(), ts())
    db.prepare('INSERT INTO department_managers (company_id, department_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(CO, 'ro-d-sales', 'ro-blind', ts())
    try {
      store(JSON.stringify({ ...JSON.parse(row.definition), rules: parsed.definition.rules }))
      // The manager who reads 営業部: their own write is the rule's OK, and it goes.
      const read = await updateConfidence('ro-boss', '1000000006')
      expect(read.status, JSON.stringify(read.body)).toBe(200)
      expect(kakudo('1000000006')).toBe('high')
      // The manager who does not: a missing record (the place is not named), nothing sent.
      const before = kakudo('1000000005')
      const blind = await updateConfidence('ro-blind', '1000000005')
      expect(blind.status).toBe(404)
      expect(JSON.stringify(blind.body)).not.toContain('営業部')
      expect(kakudo('1000000005')).toBe(before)
      // Someone pressed as an admin and is a member by the time the rule is asked (the member read at the press still
      // says admin; ro-member is in charge of the deal and reads 営業部): their write is no longer every rule's OK.
      const deal10 = recordOf('1000000010')
      const kept = kakudo('1000000010')
      const demoted = await services.pluginOperations.run({ companyId: CO, userId: 'ro-member', role: 'admin' }, { kind: 'human' }, 'sample-sales', deal10, 'update_deal',
        { expectedVersion: versionOf(deal10), fields: { confidence: 'a' }, note: '確度を上げる' })
      expect(demoted).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
      expect(kakudo('1000000010')).toBe(kept)
      // An approver who does not read the deal's place (the role's only holder): cannot approve; nothing sent.
      expect((await call({ user: 'ro-owner', method: 'PUT', path: `${P}/sales_manager`, body: { userIds: ['ro-blind'] } })).status).toBe(200)
      const a = await aiAsksAmount('1000000007', 4810000)
      expect((await approve('ro-blind', a)).status).toBe(404)
      expect(fake.deal('1000000007')!.properties.amount).not.toBe('4810000')
    } finally {
      store(row.definition)
      expect((await call({ user: 'ro-owner', method: 'PUT', path: `${P}/sales_manager`, body: { userIds: ['ro-lead'] } })).status).toBe(200)
      db.prepare('DELETE FROM department_managers WHERE company_id = ? AND user_id = ?').run(CO, 'ro-blind')
      db.prepare('DELETE FROM memberships WHERE id = ?').run('m-ro-blind')
    }
  })
})

describe('a create of a record whose type needs a role\'s OK: the press of one holding the role in the company\'s assignment is the OK (owner decision 2026-12-23)', () => {
  it('approved by the role\'s holder it is made outside; by someone else it is not', async () => {
    const { parseTypeFile } = await import('../../../shared/core/record-types')
    const row = db.prepare("SELECT version, definition FROM record_types WHERE company_id = ? AND name = 'deal' ORDER BY version DESC LIMIT 1").get(CO) as Json
    const store = (definition: string) => db.prepare("UPDATE record_types SET definition = ? WHERE company_id = ? AND name = 'deal' AND version = ?").run(definition, CO, row.version)
    const text = readFileSync(join(shelfDir, 'sample-sales@0.1.0', 'types', 'deal.md'), 'utf8')
      .replace('states: [open', 'rules:\n  high_ok: { when: { confidence: a }, ok_by: role:sales_manager, say: 確度 A には責任者の OK が要ります }\nstates: [open')
    const parsed = parseTypeFile('deal', text, { rules: true })
    if (!parsed.ok) throw new Error(parsed.errors.join())
    const made = () => (db.prepare("SELECT COUNT(*) AS n FROM plugin_operations WHERE company_id = ? AND operation = 'create_deal' AND state IN ('applied', 'external-ok')").get(CO) as Json).n as number
    const asker = { userId: 'ro-member', actorKind: 'human' as const, conversationId: null }
    // A new deal needs its stage outside: the mapping writes it for this test only.
    const withStage = MAPPING.replace('    amount:     { from: amount, write: true }\n', '    amount:     { from: amount, write: true }\n    stage:      { from: dealstage, write: true, values: { appointmentscheduled: first_meeting, qualifiedtobuy: proposal, presentationscheduled: quote, decisionmakerboughtin: final } }\n')
    expect(withStage).not.toBe(MAPPING)
    const mapped = await services.plugins.saveMapping(owner, 'sample-sales', { text: withStage, acknowledgeAuto: ACK })
    expect(mapped.ok, JSON.stringify(mapped)).toBe(true)
    try {
      store(JSON.stringify({ ...JSON.parse(row.definition), rules: parsed.definition.rules }))
      const n = made()
      const other = await services.pluginOperations.prepareApproval(m('ro-member'), { kind: 'human' }, 'sample-sales', null, 'create_deal', { title: '見本の新しい取引（ほかの人）', fields: { confidence: 'a', stage: 'proposal' }, folder: '営業部' })
      expect(other.ok, JSON.stringify(other)).toBe(true)
      expect(await services.pluginOperations.executeApproved(m('ro-boss'), asker, other.value.payload, '確かめた')).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
      expect(made()).toBe(n)
      const own = await services.pluginOperations.prepareApproval(m('ro-member'), { kind: 'human' }, 'sample-sales', null, 'create_deal', { title: '見本の新しい取引（責任者）', fields: { confidence: 'a', stage: 'proposal' }, folder: '営業部' })
      expect(own.ok, JSON.stringify(own)).toBe(true)
      const r = await services.pluginOperations.executeApproved(m('ro-lead'), asker, own.value.payload, '確かめた')
      expect(r.ok, JSON.stringify(r)).toBe(true)
      expect(made()).toBe(n + 1)
      // One approval makes at most one deal outside: left pending after it went out (a stop before its result was kept),
      // pressed again it is looked up outside and answered, nothing made a second time.
      const posts = () => fake.requests.filter(q => q.method === 'POST' && /\/deals$/.test(q.path)).length
      const once = await services.pluginOperations.prepareApproval(m('ro-member'), { kind: 'human' }, 'sample-sales', null, 'create_deal', { title: '見本の新しい取引（一度だけ）', fields: { confidence: 'a', stage: 'proposal' }, folder: '営業部' })
      expect(once.ok, JSON.stringify(once)).toBe(true)
      const byApproval = { ...asker, approvalId: 'apr-roonce00000001' }
      const p = posts()
      expect((await services.pluginOperations.executeApproved(m('ro-lead'), byApproval, once.value.payload, '確かめた')).ok).toBe(true)
      expect(posts()).toBe(p + 1)
      db.prepare("UPDATE plugin_operations SET state = 'pending' WHERE company_id = ? AND approval_id = ?").run(CO, byApproval.approvalId)
      const again = await services.pluginOperations.executeApproved(m('ro-lead'), byApproval, once.value.payload, '確かめた')
      // Found outside, or not known (never a second one): the answer is that operation.
      expect(again, JSON.stringify(again)).toMatchObject({ ok: true, value: { state: expect.stringMatching(/^(applied|external-ok|sent-unknown)$/) } })
      expect(posts()).toBe(p + 1)
    } finally {
      store(row.definition)
      expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ACK })).ok).toBe(true)
    }
  })
})

describe('an outside write whose rule takes no asker\'s own OK (ok_by: other:role:…)', () => {
  /** The deal type with `rule`, and a mapping that writes the stage (a new deal needs one), while `run` runs. */
  async function withRule(rule: string, run: () => Promise<void>) {
    const { parseTypeFile } = await import('../../../shared/core/record-types')
    const row = db.prepare("SELECT version, definition FROM record_types WHERE company_id = ? AND name = 'deal' ORDER BY version DESC LIMIT 1").get(CO) as Json
    const store = (definition: string) => db.prepare("UPDATE record_types SET definition = ? WHERE company_id = ? AND name = 'deal' AND version = ?").run(definition, CO, row.version)
    const parsed = parseTypeFile('deal', readFileSync(join(shelfDir, 'sample-sales@0.1.0', 'types', 'deal.md'), 'utf8').replace('states: [open', `rules:\n  not_own: ${rule}\nstates: [open`), { rules: true })
    if (!parsed.ok) throw new Error(parsed.errors.join())
    const text = MAPPING.replace('    amount:     { from: amount, write: true }\n', '    amount:     { from: amount, write: true }\n    stage:      { from: dealstage, write: true, values: { appointmentscheduled: first_meeting, qualifiedtobuy: proposal } }\n')
    const mapped = await services.plugins.saveMapping(owner, 'sample-sales', { text, acknowledgeAuto: ACK })
    expect(mapped.ok, JSON.stringify(mapped)).toBe(true)
    try {
      store(JSON.stringify({ ...JSON.parse(row.definition), rules: parsed.definition.rules }))
      await run()
    } finally {
      store(row.definition)
      expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ACK })).ok).toBe(true)
      db.prepare('DELETE FROM member_absences WHERE company_id = ?').run(CO)
      expect((await call({ user: 'ro-owner', method: 'PUT', path: `${P}/sales_manager`, body: { userIds: ['ro-lead'] } })).status).toBe(200)
    }
  }
  const holders = async (...userIds: string[]) => expect((await call({ user: 'ro-owner', method: 'PUT', path: `${P}/sales_manager`, body: { userIds } })).status).toBe(200)
  const away = (userId: string, delegateId: string, besides = false) => {
    if (!besides) db.prepare('DELETE FROM member_absences WHERE company_id = ?').run(CO)
    const today = services.absences.view(owner, userId).value.today as string
    expect(services.absences.create(owner, { userId, from: today, until: today, delegateId }).ok).toBe(true)
  }
  const amountOf = (externalId: string) => fake.deal(externalId)!.properties.amount
  async function asksAmount(userId: string, amount: number) {
    const id = recordOf('1000000002')
    await call({ user: 'ro-member', method: 'POST', path: `/api/companies/${CO}/plugins/sample-sales/records/${id}/operations/refresh_deal`, body: {} })
    return services.approvals.request(m(userId), { kind: 'human' }, 'sample-sales', id, 'update_deal', { expectedVersion: versionOf(id), fields: { amount } })
  }

  it('asked by the delegate of an absent holder: neither of the two may approve it, another holder may', async () => {
    await withRule('{ when: { amount: { gte: 1 } }, ok_by: other:role:sales_manager, say: 金額には頼んだ本人のほかの責任者の OK が要ります }', async () => {
      await holders('ro-lead', 'ro-lead2')
      away('ro-lead', 'ro-cover')
      const asked = await asksAmount('ro-cover', 1410000)
      expect(asked.ok, JSON.stringify(asked)).toBe(true)
      expect(asked.value.approval.approver).toBe('ro-lead2')
      expect(await approve('ro-lead', asked.value.approval)).toMatchObject({ status: 403, body: { code: 'NOT_APPROVER' } })
      expect(amountOf('1000000002')).not.toBe('1410000')
      // The one they stood in for is kept with the request: the send asks the same, whoever let the press through.
      const prepared = await services.pluginOperations.prepareApproval(m('ro-cover'), { kind: 'human' }, 'sample-sales', recordOf('1000000002'), 'update_deal', { expectedVersion: versionOf(recordOf('1000000002')), fields: { amount: 1410000 } })
      expect(prepared).toMatchObject({ ok: true, value: { standsInFor: ['ro-lead'] } })
      expect(await services.pluginOperations.executeApproved(m('ro-lead'), { userId: 'ro-cover', onBehalfOf: prepared.value.standsInFor[0], actorKind: 'human', conversationId: null }, prepared.value.payload, '確かめた'))
        .toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
      expect((await approve('ro-lead2', asked.value.approval)).status).toBe(200)
      expect(amountOf('1000000002')).toBe('1410000')
      // In their own right (they hold it too): nobody was stood in for, and the absent one's OK is another person's.
      await holders('ro-lead', 'ro-cover')
      const own = await asksAmount('ro-cover', 1420000)
      expect(own.ok, JSON.stringify(own)).toBe(true)
      expect((await approve('ro-lead', own.value.approval)).status).toBe(200)
      // So too when it is another of `who` they are in their own right (the deal's assignee), while they cover the holder.
      await holders('ro-lead')
      away('ro-lead', 'ro-member')
      const assignee = await asksAmount('ro-member', 1440000)
      expect(assignee.ok, JSON.stringify(assignee)).toBe(true)
      expect((await approve('ro-lead', assignee.value.approval)).status).toBe(200)
    })
  })

  it('nobody is left to say the OK: refused when asked, saying whom to turn to', async () => {
    await withRule('{ when: { amount: { gte: 1 } }, ok_by: other:role:sales_manager, say: 金額には頼んだ本人のほかの責任者の OK が要ります }', async () => {
      away('ro-lead', 'ro-cover')
      const full = db.prepare("SELECT id, role FROM memberships WHERE company_id = ? AND role IN ('owner', 'admin')").all(CO) as Json[]
      const setRole = db.prepare('UPDATE memberships SET role = ? WHERE id = ?')
      full.forEach(f => setRole.run('member', f.id))
      try {
        expect(await asksAmount('ro-cover', 1430000)).toMatchObject({ ok: false, body: { code: 'NO_APPROVER', error: 'この件の担当や頼んだ人のほかに、営業の責任者がいません。管理者に、もう1人決めてもらってください。' } })
      } finally { full.forEach(f => setRole.run(f.role, f.id)) }
    })
  })

  it('a create goes to one whose press the rule takes, not to the department\'s manager; a rule without other: as before', async () => {
    const ask = (title: string) => services.approvals.request(m('ro-member'), { kind: 'human' }, 'sample-sales', null, 'create_deal', { title, fields: { confidence: 'a', stage: 'proposal' } })
    const rule = (by: string) => `{ when: { confidence: a }, ok_by: ${by}, say: 確度 A には責任者の OK が要ります }`
    await withRule(rule('role:sales_manager'), async () => {
      expect((await ask('見本の取引（今までどおり）')).value.approval).toMatchObject({ approver: 'ro-member', approverRule: 'self' })
    })
    await withRule(rule('other:role:sales_manager'), async () => {
      const asked = await ask('見本の取引（本人のほか）')
      expect(asked.ok, JSON.stringify(asked)).toBe(true)
      expect(asked.value.approval).toMatchObject({ approver: 'ro-lead', approverRole: 'sales_manager' })
      const pressed = await approve('ro-lead', asked.value.approval)
      expect(pressed.status, JSON.stringify(pressed.body)).toBe(200)
    })
  })

  it('whom a new record is for is an asker too: another is asked, and their own press is refused', async () => {
    await withRule('{ when: { confidence: a }, ok_by: other:role:sales_manager, say: 確度 A には責任者の OK が要ります }', async () => {
      await holders('ro-lead', 'ro-lead2')
      const text = (db.prepare("SELECT text FROM plugin_mappings WHERE company_id = ? AND plugin_id = 'sample-sales' ORDER BY version DESC LIMIT 1").get(CO) as Json).text as string
      const mapped = await services.plugins.saveMapping(owner, 'sample-sales', {
        text: text.replace('hubspot_owner_id, write: false', 'hubspot_owner_id, write: true').replace('"75123001": ro-member', '"75123001": ro-member\n    "75123002": ro-lead'), acknowledgeAuto: [...ACK, 'assignee'],
      })
      expect(mapped.ok, JSON.stringify(mapped)).toBe(true)
      const asked = await services.approvals.request(m('ro-member'), { kind: 'human' }, 'sample-sales', null, 'create_deal', { title: '見本の取引（担当つき）', fields: { confidence: 'a', stage: 'proposal', assignee: 'ro-lead' } })
      expect(asked.ok, JSON.stringify(asked)).toBe(true)
      expect(asked.value.approval.approver).toBe('ro-lead2')
      expect(await approve('ro-lead', asked.value.approval)).toMatchObject({ status: 403, body: { code: 'NOT_APPROVER' } })
    })
  })

  it('asked for two absent members at once (one role runs the create, another makes the type): neither may approve it', async () => {
    await withRule('{ when: { confidence: a }, ok_by: other:role:sales_manager, say: 確度 A には責任者の OK が要ります }', async () => {
      await holders('ro-lead', 'ro-lead2')
      const makers = (userIds: string[]) => call({ user: 'ro-owner', method: 'PUT', path: `${P}/deal_maker`, body: { userIds } })
      expect((await makers(['ro-lead2'])).status).toBe(200)
      away('ro-lead', 'ro-cover')
      away('ro-lead2', 'ro-cover', true)
      const real = services.plugins.active.bind(services.plugins)
      const spy = vi.spyOn(services.plugins, 'active').mockImplementation(async (...args: Json[]) => {
        const r = await (real as Json)(...args)
        if (!r.ok) return r
        const { manifest, types } = r.plugin
        return { ok: true, plugin: { ...r.plugin, types: { ...types, deal: { ...types.deal, createWho: ['role:deal_maker'] } },
          manifest: { ...manifest, operations: { ...manifest.operations, create_deal: { ...manifest.operations.create_deal, who: ['role:sales_manager'] } } } } }
      })
      try {
        const asked = await services.approvals.request(m('ro-cover'), { kind: 'human' }, 'sample-sales', null, 'create_deal', { title: '見本の取引（2人の代わり）', fields: { confidence: 'a', stage: 'proposal' } })
        expect(asked.ok, JSON.stringify(asked)).toBe(true)
        expect(['ro-lead', 'ro-lead2', 'ro-cover']).not.toContain(asked.value.approval.approver)
        for (const u of ['ro-lead', 'ro-lead2']) expect(await approve(u, asked.value.approval)).toMatchObject({ status: 403, body: { code: 'NOT_APPROVER' } })
        // The send asks the same of the request's content, whoever let the press through.
        const prepared = await services.pluginOperations.prepareApproval(m('ro-cover'), { kind: 'human' }, 'sample-sales', null, 'create_deal', { title: '見本の取引（2人の代わり・送る時）', fields: { confidence: 'a', stage: 'proposal' } })
        expect(prepared).toMatchObject({ ok: true, value: { standsInFor: ['ro-lead', 'ro-lead2'] } })
        const [onBehalfOf, ...askers] = prepared.value.standsInFor
        expect(await services.pluginOperations.executeApproved(m('ro-lead2'), { userId: 'ro-cover', onBehalfOf, actorKind: 'human', conversationId: null }, { ...prepared.value.payload, askers }, '確かめた'))
          .toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
      } finally {
        spy.mockRestore()
        await makers([])
      }
    })
  })
})
