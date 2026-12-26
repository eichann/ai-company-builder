/**
 * Who sees a business plugin's records (「見られる人」, plugins.md "Who sees its records") end to end: the real
 * services and database, a fake HubSpot behind a real socket (so a choice can land while an answer is awaited).
 *
 * Guards: nothing changes until someone chooses; only owners / admins choose; the choice takes in every record of
 * the plugin (an earlier connection's too) and what was made from them, all or nothing; what is written while it is
 * being chosen is in it; making a record needs its folder **and** the audience.
 */
import { chmodSync, rmSync, writeFileSync } from 'fs'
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
const KEY = 'pat-fake-NOT-REAL-approvals-0123456789'
const CO = 'pa-co'
const OTHER = 'pa-co2'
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
  links:
    customer:   { from_association: companies }
company:
  visible_to_folder: 営業部
  fields:
    title:  { from: name, write: false }
    domain: { from: domain, write: false }
people:
  owners:
    "75123001": pa-member
`
const ACK = ['confidence', 'next_step']

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any, services: any, db: any
let fake: FakeHubSpot
let server: ServerType
let kekDir: string, shelfDir: string
const owner = { companyId: CO, userId: 'pa-owner', role: 'owner' }

async function call(opts: { user?: string; token?: string; method: string; path: string; body?: unknown }) {
  currentUser.id = opts.user ?? null
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`
  const res: Response = await app.request(opts.path, { method: opts.method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const A = `/api/companies/${CO}/approvals`
const person = (user: string, method: string, path: string, body?: unknown) => call({ user, method, path: `${A}${path}`, body })

async function tokenFor(user: string, turn: { memberTurn?: true } = {}): Promise<string> {
  const r = await call({ user, method: 'POST', path: `/api/companies/${CO}/me/record-tokens`, body: { conversationId: 'conv-ap', agent: 'claude-code', scope: 'act', ...turn } })
  if (r.status !== 201) throw new Error(JSON.stringify(r.body))
  return r.body.data.token
}

beforeAll(async () => {
  fake = createFakeHubSpot()
  fake.addKey(KEY)
  server = serve({ fetch: fake.app.fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise(r => setTimeout(r, 50))
  const port = (server.address() as AddressInfo).port
  kekDir = makeTempDir('acb-pa-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  shelfDir = makeTempDir('acb-pa-shelf-')
  putSampleHub(shelfDir)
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
  await services.pluginShelf.load()

  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  for (const co of [CO, OTHER]) {
    db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, `${co}-x`, ts(), ts())
    ensureCompanyScope(db, co)
  }
  for (const [u, r] of [['pa-owner', 'owner'], ['pa-admin', 'admin'], ['pa-member', 'member'], ['pa-boss', 'member'], ['pa-boss2', 'member'], ['pa-reader', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts(), ts())
  }
  db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('m-pa-x', 'pa-x', OTHER, 'owner', ts(), ts())
  for (const [id, folder] of [['pa-d-sales', '営業部'], ['pa-d-dev', '開発部']]) {
    db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, CO, folder, folder, ts(), ts())
  }
  db.prepare('INSERT INTO department_managers (company_id, department_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(CO, 'pa-d-sales', 'pa-boss', ts())
  db.prepare('INSERT INTO department_managers (company_id, department_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(CO, 'pa-d-dev', 'pa-boss2', ts())
  // 営業部: only the member, the sales manager and the dev manager read it (the dev manager manages another department).
  db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('pa-s-sales', ?, '営業部', 'folder', ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'pa-r1', 'pa-s-sales', 'everyone', NULL, 0, 0, ?)`).run(CO, ts())
  for (const [id, u] of [['pa-r2', 'pa-member'], ['pa-r3', 'pa-boss'], ['pa-r4', 'pa-boss2']]) {
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'pa-s-sales', 'user', ?, 1, 1, ?)`).run(CO, id, u, ts())
  }
  for (const co of [CO, OTHER]) db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(co, ts(), 'x')
  const audience = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }
  const key = (await services.keyBroker.create(owner, { service: 'hubspot', displayName: 'HubSpot', secret: KEY, audience })).value.keys[0].id
  await enableSampleSales(services.plugins, owner)
  expect((await services.plugins.install(owner, 'sample-hub', { version: '0.1.0', keyId: key })).ok).toBe(true)
  expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ACK })).ok).toBe(true)
  expect((await services.plugins.setReadScope(owner, 'sample-hub', { userIds: ['pa-member'] })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: true })).ok).toBe(true)
  expect((await services.pluginImport.run(owner, 'sample-sales')).value).toMatchObject({ status: 'complete' })
  // Another connection since: its records are new, the first one's stay.
  expect(services.pluginImport.renewConnection(owner, 'sample-hub').ok).toBe(true)
  expect((await services.plugins.setReadScope(owner, 'sample-hub', { userIds: ['pa-member'] })).ok).toBe(true)
  expect((await services.pluginImport.run(owner, 'sample-sales')).value).toMatchObject({ status: 'complete' })
})

afterAll(async () => {
  fake.close()
  await new Promise(r => server.close(() => r(null)))
  rmSync(kekDir, { recursive: true, force: true })
  rmSync(shelfDir, { recursive: true, force: true })
  for (const k of ['BROKER_KEK_FILE', 'PLUGINS_DIR', 'ACB_ALLOW_FAKE_UPSTREAMS', 'ACB_FAKE_HUBSPOT_URL']) delete process.env[k]
})

const P = 'sample-sales'
const AUD = `/api/companies/${CO}/plugins/${P}/audience`
const as = (userId: string, role = 'member') => ({ companyId: CO, userId, role })
const people = (...ids: string[]) => ids.map(id => ({ type: 'user' as const, id }))
const EVERYONE = [{ type: 'everyone' as const, id: '' }]
const get = () => services.pluginAudiences.get(owner, P).value
const save = (subjects: Json, revision = get().revision) => services.pluginAudiences.save(owner, P, { subjects, revision })
const preview = (subjects: Json) => services.pluginAudiences.preview(owner, P, { subjects }).value
const linked = () => db.prepare('SELECT r.id, r.type, r.audience_id, r.updated_at, l.connection_id, l.object, l.external_id FROM plugin_external_links l JOIN records r ON r.company_id = l.company_id AND r.id = l.record_id WHERE l.company_id = ? ORDER BY r.id').all(CO) as Json[]
const audienceOf = (id: string) => (db.prepare('SELECT audience_id FROM records WHERE company_id = ? AND id = ?').get(CO, id) as Json).audience_id as string | null
const chosenId = () => (db.prepare('SELECT audience_id FROM plugin_audiences WHERE company_id = ? AND plugin_id = ?').get(CO, P) as Json)?.audience_id ?? null
const reads = async (user: string, id: string, role = 'member') => (await services.records.get(as(user, role), id)).ok as boolean
/** A deal of the connection in use. */
const dealNow = (externalId = '1000000001') => {
  const now = (db.prepare("SELECT connection_id FROM plugin_installs WHERE company_id = ? AND plugin_id = 'sample-hub'").get(CO) as Json).connection_id
  return linked().find(l => l.object === 'deal' && l.external_id === externalId && l.connection_id === now).id as string
}

/** As before anyone chose. */
afterEach(() => {
  db.prepare('UPDATE records SET audience_id = NULL WHERE company_id = ?').run(CO)
  db.prepare('DELETE FROM plugin_audiences WHERE company_id = ?').run(CO)
  db.prepare('DELETE FROM record_audiences WHERE company_id = ?').run(CO)
  // Open requests only: a decided one stays as it is (an approval moves only as its machine allows, the database too).
  db.prepare("UPDATE record_state SET state = 'withdrawn' WHERE company_id = ? AND record_id LIKE 'approval-%' AND state IN ('pending', 'sent_back')").run(CO)
})

let writer: Json
beforeAll(async () => {
  const { createServiceRecordWriter } = await import('../../src/services/record-engine')
  const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
  const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
  const { systemClock, randomIds } = await import('../../src/adapters/system')
  writer = createServiceRecordWriter({
    companyData: sqliteCompanyData(db), transactions: sqliteTransactions(db), clock: systemClock, ids: randomIds,
    isMember: () => true, roleOf: () => 'member', notify: () => {},
  })
})

async function asksNewDeal(user: string, title: string) {
  return call({ token: await tokenFor(user), method: 'POST', path: `/api/records-ai/plugins/${P}/create/create_deal`, body: { title, fields: { stage: 'first_meeting', next_step: '提案書を送る' }, note: '相談があったため' } })
}
const actor = { id: 'pa-member', kind: 'human', source: null }

describe('until someone chooses', () => {
  it('the records carry no audience and are read by their folder alone; the answer says nobody chose', async () => {
    expect(linked().length).toBeGreaterThan(20)
    expect(new Set(linked().map(l => l.connection_id)).size).toBe(2)
    expect(linked().every(l => l.audience_id === null)).toBe(true)
    expect(get()).toEqual({ chosen: false, revision: 0, subjects: [], records: linked().length, cannotReadFolder: [] })
    expect([await reads('pa-boss2', dealNow()), await reads('pa-reader', dealNow())]).toEqual([true, false])
    const asked = await asksNewDeal('pa-boss2', '選ぶ前の案件')
    expect(asked.status).toBe(202)
    expect(audienceOf(asked.body.data.approval.id)).toBeNull()
  })

  it('a first choice while the package is off the shelf is refused (its types are not known); nothing is stored', () => {
    const find = services.pluginShelf.find
    try {
      services.pluginShelf.find = (co: string, plugin: string, v: string) => (plugin === P ? null : find(co, plugin, v))
      expect(save(people('pa-member'))).toMatchObject({ ok: false, body: { code: 'PLUGIN_PACKAGE_NOT_ON_SHELF' } })
      expect(chosenId()).toBeNull()
      expect(linked().every(l => l.audience_id === null)).toBe(true)
    } finally {
      services.pluginShelf.find = find
    }
  })
})

describe('choosing', () => {
  it('only owners and admins ask or choose; a connector has none', async () => {
    const body = { subjects: people('pa-member'), revision: 0 }
    for (const user of ['pa-member', 'pa-boss']) {
      expect((await call({ user, method: 'GET', path: AUD })).status).toBe(403)
      expect((await call({ user, method: 'PUT', path: AUD, body })).status).toBe(403)
      expect((await call({ user, method: 'POST', path: `${AUD}/preview`, body })).status).toBe(403)
    }
    expect(chosenId()).toBeNull()
    expect(await call({ user: 'pa-admin', method: 'PUT', path: `/api/companies/${CO}/plugins/sample-hub/audience`, body })).toMatchObject({ status: 409, body: { code: 'NOT_A_BUSINESS' } })
    expect(await call({ user: 'pa-admin', method: 'PUT', path: AUD, body })).toMatchObject({ status: 200, body: { data: { chosen: true, revision: 1 } } })
  })

  it('refuses nobody, the company with others, and whoever is not of this company; nothing changes', () => {
    for (const subjects of [[], undefined, [...EVERYONE, ...people('pa-member')], people('pa-x'), [{ type: 'group', id: 'no-such' }], [{ type: 'department', id: 'no-such' }], [{ type: 'owner', id: '' }]]) {
      expect(save(subjects), JSON.stringify(subjects)).toMatchObject({ ok: false, body: { code: 'PLUGIN_AUDIENCE_INVALID' } })
    }
    expect(chosenId()).toBeNull()
  })

  it('takes in every record of the plugin, an earlier connection\'s too, and what was made from them; not what only mentions them', async () => {
    const deal = dealNow()
    const onDeal = await call({ token: await tokenFor('pa-member'), method: 'POST', path: `/api/records-ai/plugins/${P}/records/${deal}/operations/log_meeting`, body: { title: '打ち合わせ', body: '', at: '2026-12-11T10:00:00+09:00', note: '記録のため' } })
    expect(onDeal.status, JSON.stringify(onDeal.body)).toBe(202)
    const notMade = await asksNewDeal('pa-member', 'まだない案件')
    expect(notMade.status).toBe(202)
    const approvals = [onDeal, notMade].map(r => r.body.data.approval.id as string)
    const make = (body: Json) => { const r = writer.create(CO, { actor, ...body }); expect(r.ok, JSON.stringify(r)).toBe(true); return r.record.id as string }
    const decision = make({ type: 'decision', title: '値引きを決めた', folder: '営業部', links: { bundle: [deal] }, fields: {} })
    const meeting = make({ type: 'meeting', title: '打ち合わせ', folder: '営業部', state: 'received', fields: { assignee: 'pa-member', external_count: 1 }, links: { bundle: [deal] } })
    const task = make({ type: 'task', title: '提案書を作る', folder: '営業部', fields: { assignee: 'pa-member' }, links: { bundle: [deal] } })
    const mine = make({ type: 'task', title: '自分だけのメモ', personalOwner: 'pa-member', fields: { assignee: 'pa-member' }, links: { bundle: [deal] } })
    const secret = make({ type: 'decision', title: '自分だけの決めごと', personalOwner: 'pa-member', links: { bundle: [deal] }, fields: {} })
    const before = linked()
    const records = get().records
    expect(records).toBeGreaterThanOrEqual(before.length + 4)
    expect(await reads('pa-boss2', meeting)).toBe(true)

    expect(save(people('pa-member', 'pa-boss'))).toMatchObject({ ok: true, value: { chosen: true, revision: 1, subjects: people('pa-boss', 'pa-member'), records } })
    const id = chosenId()
    expect(linked().map(l => l.audience_id)).toEqual(before.map(() => id))
    expect([...approvals, decision, task].map(audienceOf)).toEqual([id, id, id, id])
    expect([meeting, mine].map(audienceOf)).toEqual([null, null])
    // When they last changed is the records' own: a list in that order stays as it was.
    expect(linked().map(l => l.updated_at)).toEqual(before.map(l => l.updated_at))
    for (const r of [deal, decision, task, approvals[0], approvals[1]]) {
      expect([await reads('pa-member', r), await reads('pa-boss2', r), await reads('pa-admin', r, 'admin')], r).toEqual([true, false, true])
    }
    expect(await reads('pa-boss2', meeting)).toBe(true)
    // Someone's own decision is in it too, and no owner or admin is told it exists (a count).
    expect(audienceOf(secret)).toBe(id)
    db.prepare("UPDATE records SET removed_at = ? WHERE id = ?").run(ts(), secret)
    expect(get().records).toBe(records)
    const [history] = db.prepare("SELECT * FROM permission_history WHERE company_id = ? AND action = 'plugin-audience' ORDER BY rowid DESC").all(CO) as Json[]
    expect(history.by_user).toBe('pa-owner')
    expect(JSON.parse(history.detail)).toEqual({ pluginId: P, before: null, after: people('pa-member', 'pa-boss') })
  })

  it('all or nothing: a failure half way leaves the choice, the records and the histories as they were', () => {
    const rows = () => JSON.stringify([linked(), db.prepare('SELECT * FROM plugin_audiences').all(), db.prepare('SELECT * FROM record_audiences').all(), db.prepare('SELECT * FROM record_audience_subjects').all(),
      db.prepare('SELECT COUNT(*) FROM permission_history').get(), db.prepare('SELECT COUNT(*) FROM plugin_history').get()])
    const failing = (when: string, run: () => void) => {
      const before = rows()
      db.exec(`CREATE TRIGGER pa_fail ${when} BEGIN SELECT RAISE(ABORT, 'half way'); END`)
      try { expect(run).toThrow('half way') } finally { db.exec('DROP TRIGGER pa_fail') }
      expect(rows()).toBe(before)
    }
    const last = linked().at(-1).id as string
    failing(`BEFORE UPDATE OF audience_id ON records WHEN NEW.id = '${last}'`, () => save(people('pa-member')))
    expect(save(people('pa-member', 'pa-boss2')).ok).toBe(true)
    failing(`BEFORE INSERT ON plugin_history WHEN NEW.action = 'audience'`, () => save(people('pa-member')))
  })

  it('choosing again changes only who: the same audience, at once for every record; two people saving at once, one is told', async () => {
    expect(save(people('pa-member', 'pa-boss2')).ok).toBe(true)
    const id = chosenId()
    expect(save(people('pa-member'), 0)).toMatchObject({ ok: false, body: { code: 'PLUGIN_AUDIENCE_CHANGED' } })
    expect(await reads('pa-boss2', dealNow())).toBe(true)
    expect(save(people('pa-member'), 1)).toMatchObject({ ok: true, value: { revision: 2 } })
    expect([chosenId(), await reads('pa-boss2', dealNow())]).toEqual([id, false])
    expect(save(EVERYONE).ok).toBe(true)
    // The whole company is still the folder's readers alone.
    expect([await reads('pa-boss2', dealNow()), await reads('pa-reader', dealNow())]).toEqual([true, false])
  })

  it('a group and a department: whoever joins or leaves sees or stops seeing; the group deleted leaves owners and admins; it holds while the plugin is off', async () => {
    db.prepare("INSERT INTO member_groups (id, company_id, name, name_key, created_at, created_by) VALUES ('pa-g', ?, '法人営業', '法人営業', ?, 'x')").run(CO, ts())
    expect(save([{ type: 'group', id: 'pa-g' }, { type: 'department', id: 'pa-d-dev' }]).ok).toBe(true)
    expect([await reads('pa-boss', dealNow()), await reads('pa-boss2', dealNow())]).toEqual([false, false])
    db.prepare("INSERT INTO member_group_members (company_id, group_id, user_id, added_at, added_by) VALUES (?, 'pa-g', 'pa-boss', ?, 'x')").run(CO, ts())
    db.prepare("INSERT INTO department_members (company_id, department_id, user_id, created_at) VALUES (?, 'pa-d-dev', 'pa-boss2', ?)").run(CO, ts())
    expect([await reads('pa-boss', dealNow()), await reads('pa-boss2', dealNow())]).toEqual([true, true])
    db.prepare("DELETE FROM department_members WHERE company_id = ? AND user_id = 'pa-boss2'").run(CO)
    expect((await services.plugins.setEnabled(owner, P, { enabled: false })).ok).toBe(true)
    try {
      expect([await reads('pa-boss', dealNow()), await reads('pa-boss2', dealNow())]).toEqual([true, false])
      expect(services.groups.remove?.(owner, 'pa-g') ?? services.groups.delete(owner, 'pa-g')).toMatchObject({ ok: true })
      expect(get()).toMatchObject({ chosen: true, subjects: [{ type: 'department', id: 'pa-d-dev' }] })
      expect([await reads('pa-boss', dealNow()), await reads('pa-admin', dealNow(), 'admin')]).toEqual([false, true])
      expect(save(people('pa-boss')).ok).toBe(true)
      expect(await reads('pa-boss', dealNow())).toBe(true)
    } finally { expect((await services.plugins.setEnabled(owner, P, { enabled: true })).ok).toBe(true) }
  })

  it('a record another audience already decides: refused, nothing changes', () => {
    db.prepare("INSERT INTO record_audiences (company_id, id, created_at, created_by) VALUES (?, 'pa-other', ?, 'x')").run(CO, ts())
    db.prepare("UPDATE records SET audience_id = 'pa-other' WHERE company_id = ? AND id = ?").run(CO, dealNow())
    expect(save(people('pa-member'))).toMatchObject({ ok: false, body: { code: 'PLUGIN_AUDIENCE_CONFLICT' } })
    expect([chosenId(), linked().filter(l => l.audience_id !== null).length]).toEqual([null, 1])
  })
})

describe('before saving', () => {
  it('says who would newly see how many, and changes nothing; the folder still counts', () => {
    expect(preview(people('pa-member')).gained).toEqual({ userIds: [], records: 0 })
    expect(chosenId()).toBeNull()
    expect(save(people('pa-member')).ok).toBe(true)
    const before = JSON.stringify([linked(), get()])
    // pa-reader cannot read 営業部, so gains nothing and is named as such; an admin always reads.
    // Approval requests are read by their people, not by the audience's place (review 2026-12-13 #1): pa-boss2 gains
    // every record but the requests they are not among (the one they asked for themselves they gain).
    const requests = (db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'approval' AND removed_at IS NULL AND audience_id = ?").get(CO, chosenId()) as { n: number }).n
    expect(requests).toBeGreaterThan(1)
    const shown = preview(people('pa-member', 'pa-boss2', 'pa-reader', 'pa-admin'))
    expect(shown).toMatchObject({ records: get().records, gained: { userIds: ['pa-boss2'] }, cannotReadFolder: [{ userId: 'pa-reader', folders: ['営業部'] }] })
    expect(shown.gained.records).toBeLessThan(get().records)
    expect(shown.gained.records).toBeGreaterThanOrEqual(get().records - requests)
    expect(preview(EVERYONE)).toMatchObject({ gained: { userIds: ['pa-boss', 'pa-boss2'] }, cannotReadFolder: [] })
    expect(JSON.stringify([linked(), get()])).toBe(before)
    expect(save(people('pa-reader'))).toMatchObject({ ok: true, value: { cannotReadFolder: [{ userId: 'pa-reader', folders: ['営業部'] }] } })
  })

  it('names the folders of records already there and the one the mapping puts new ones in', () => {
    db.prepare("UPDATE records SET folder = '開発部' WHERE company_id = ? AND folder = '営業部'").run(CO)
    db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('pa-s-dev', ?, '開発部', 'folder', ?)`).run(CO, ts())
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'pa-r9', 'pa-s-dev', 'everyone', NULL, 0, 0, ?)`).run(CO, ts())
    try {
      expect(preview(people('pa-member', 'pa-reader')).cannotReadFolder).toEqual([{ userId: 'pa-member', folders: ['開発部'] }, { userId: 'pa-reader', folders: ['営業部', '開発部'] }])
    } finally {
      db.prepare("DELETE FROM scopes WHERE id = 'pa-s-dev'").run()
      db.prepare("UPDATE records SET folder = '営業部' WHERE company_id = ? AND folder = '開発部'").run(CO)
    }
  })
})

describe('what is written afterwards', () => {
  const reached = async (path: RegExp, from: number) => vi.waitFor(() => expect(fake.requests.slice(from).some(r => path.test(r.path))).toBe(true), { timeout: 10_000 })

  it('an import waiting for the outside system when the choice is made writes into it', async () => {
    expect(services.pluginImport.renewConnection(owner, 'sample-hub').ok).toBe(true)
    expect((await services.plugins.setReadScope(owner, 'sample-hub', { userIds: ['pa-member'] })).ok).toBe(true)
    const before = new Set(linked().map(l => l.id))
    // Started, its requests held: it decided everything it decides before its first record.
    const release = fake.faults.holdRequests()
    const run = services.pluginImport.run(owner, P)
    await new Promise(r => setTimeout(r, 200))
    expect(save(people('pa-member')).ok).toBe(true)
    release()
    expect((await run).value).toMatchObject({ status: 'complete' })
    const made = linked().filter(l => !before.has(l.id))
    expect(made.length).toBeGreaterThan(5)
    expect(made.every(l => l.audience_id === chosenId())).toBe(true)
  })

  it('an import takes in a record of it that has none', async () => {
    expect(save(people('pa-member')).ok).toBe(true)
    const id = dealNow()
    db.prepare('UPDATE records SET audience_id = NULL WHERE company_id = ? AND id = ?').run(CO, id)
    expect((await services.pluginImport.run(owner, P)).ok).toBe(true)
    expect(audienceOf(id)).toBe(chosenId())
  })

  it('a new deal being made when the choice is made is in it, and so is its request', async () => {
    const asked = await asksNewDeal('pa-member', '選ぶ間にできる案件')
    const approval = asked.body.data.approval
    const from = fake.requests.length
    fake.faults.delayMs = 300
    const approving = person('pa-owner', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '進めてよい' })
    try {
      await reached(/\/deals$/, from)
      expect(save(people('pa-member')).ok).toBe(true)
    } finally { fake.faults.delayMs = 0 }
    const r = await approving
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(audienceOf(r.body.data.operation.recordId)).toBe(chosenId())
    expect(audienceOf(approval.id)).toBe(chosenId())
  })

  it('a request for a new deal is in the audience, asked of someone in it, also when chosen while it is being made', async () => {
    expect(save(people('pa-member', 'pa-boss')).ok).toBe(true)
    const first = await asksNewDeal('pa-member', '範囲つきの新しい案件')
    expect([audienceOf(first.body.data.approval.id), await reads('pa-boss2', first.body.data.approval.id)]).toEqual([chosenId(), false])
    // Chosen at the last await before the request is written.
    db.prepare('UPDATE records SET audience_id = NULL WHERE company_id = ?').run(CO)
    db.prepare('DELETE FROM plugin_audiences WHERE company_id = ?').run(CO)
    const token = await tokenFor('pa-member')
    const active = services.plugins.active.bind(services.plugins)
    const spy = vi.spyOn(services.plugins, 'active').mockImplementation(async (...args: unknown[]) => {
      const r = await active(...args)
      if ((args[2] as Json)?.collectingFacts && chosenId() === null) expect(save(people('pa-member')).ok).toBe(true)
      return r
    })
    try {
      const asked = await call({ token, method: 'POST', path: `/api/records-ai/plugins/${P}/create/create_deal`, body: { title: '待つ間に選ばれた案件', fields: { stage: 'first_meeting', next_step: 'x' }, note: '相談' } })
      expect(asked.status, JSON.stringify(asked.body)).toBe(202)
      expect(chosenId()).not.toBeNull()
      expect(audienceOf(asked.body.data.approval.id)).toBe(chosenId())
    } finally { spy.mockRestore() }
  })

  it('whoever reads the folder but is outside asks for no new deal, and one asked before is not made for them', async () => {
    const asked = await asksNewDeal('pa-boss2', '外れる前に頼んだ案件')
    const approval = asked.body.data.approval
    expect(save(people('pa-member')).ok).toBe(true)
    expect((await asksNewDeal('pa-boss2', '外れた人の案件')).status).toBe(403)
    const posts = () => fake.requests.filter(r => r.method === 'POST' && /\/deals$/.test(r.path)).length
    const n = posts()
    const r = await person('pa-owner', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '進めてよい' })
    expect([r.status >= 400, posts() - n]).toEqual([true, 0])
    expect((await asksNewDeal('pa-member', '中の人の案件')).status).toBe(202)
  })
})

describe('a record of its types made in ACB, not brought in', () => {
  const makeDeal = (who: Json, title: string, more: Json = {}) => services.recordEngine.create(who, { kind: 'human' }, { type: 'deal', title, folder: '営業部', ...more })
  const ids: string[] = []
  const made = (r: Json) => { expect(r.ok, JSON.stringify(r)).toBe(true); ids.push(r.value.record.id); return r.value.record.id as string }
  afterEach(() => { for (const id of ids.splice(0)) db.prepare('UPDATE records SET removed_at = ? WHERE company_id = ? AND id = ?').run(ts(), CO, id) })

  it('nobody chose: as ever', async () => {
    const id = made(makeDeal(as('pa-boss2'), '手で作った案件'))
    expect([audienceOf(id), await reads('pa-member', id)]).toEqual([null, true])
  })

  it('made by a person or their AI: in the audience; whoever is outside is told why and makes none; an assignee must be inside', async () => {
    expect(save(people('pa-member', 'pa-boss')).ok).toBe(true)
    const mine = made(makeDeal(as('pa-member'), '手で作った案件'))
    const byAi = made(services.recordEngine.createByAi(as('pa-member'), { kind: 'ai' }, { type: 'customer', title: 'AI が作った顧客', folder: '営業部' }))
    const byAdmin = made(makeDeal(as('pa-admin', 'admin'), '管理者が作った案件'))
    expect([mine, byAi, byAdmin].map(audienceOf)).toEqual([chosenId(), chosenId(), chosenId()])
    expect([await reads('pa-boss', mine), await reads('pa-boss2', mine), await reads('pa-boss2', byAi)]).toEqual([true, false, false])
    const before = (db.prepare('SELECT COUNT(*) n FROM records').get() as Json).n
    expect(makeDeal(as('pa-boss2'), '外の人の案件')).toMatchObject({ ok: false, kind: 'forbidden', body: { error: '「案件」を見られる人に入っていないため、作れません。管理者に相談してください', code: 'OUTSIDE_AUDIENCE' } })
    expect(makeDeal(as('pa-member'), '外の人が担当の案件', { fields: { assignee: 'pa-boss2' } })).toMatchObject({ ok: false, body: { code: 'ASSIGNEE_CANNOT_READ' } })
    expect((db.prepare('SELECT COUNT(*) n FROM records').get() as Json).n).toBe(before)
    // Another type is nobody's: as ever.
    expect(audienceOf(made(services.recordEngine.create(as('pa-boss2'), { kind: 'human' }, { type: 'task', title: 'ふつうのやること', folder: '営業部', fields: { assignee: 'pa-boss2' } })))).toBeNull()
  })

  it('made before the choice: taken in with what was made from it; an owner-only one is not', async () => {
    const id = made(makeDeal(as('pa-member'), '前に手で作った案件'))
    const decision = writer.create(CO, { actor, type: 'decision', title: '手で作った案件の決めごと', folder: '営業部', links: { bundle: [id] }, fields: {} }).record.id as string
    const own = made(makeDeal(as('pa-member'), '自分だけの案件'))
    db.prepare("UPDATE records SET personal_owner = 'pa-member' WHERE id = ?").run(own)
    expect(save(people('pa-member')).ok).toBe(true)
    expect([id, decision, own].map(audienceOf)).toEqual([chosenId(), chosenId(), null])
    // Where it is counts for whom the folder keeps out.
    db.prepare("UPDATE records SET folder = '総務部' WHERE id = ?").run(id)
    db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('pa-s-gen', ?, '総務部', 'folder', ?)`).run(CO, ts())
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'pa-r10', 'pa-s-gen', 'everyone', NULL, 0, 0, ?)`).run(CO, ts())
    expect(get().cannotReadFolder).toEqual([{ userId: 'pa-member', folders: ['総務部'] }])
    db.prepare("DELETE FROM scopes WHERE id = 'pa-s-gen'").run()
    // Shared later, it is in it; someone outside does not share one out of their own sight.
    expect(services.recordEngine.share(as('pa-member'), { kind: 'human' }, own, { folder: '営業部', expectedVersion: 1 })).toMatchObject({ ok: true })
    expect(audienceOf(own)).toBe(chosenId())
  })

  it('a record of the type another plugin brought in stays with that one', () => {
    const id = made(makeDeal(as('pa-member'), 'ほかの業務が取り込んだ案件'))
    db.prepare("INSERT INTO plugin_external_links (company_id, plugin_id, connection_id, account_id, object, external_id, record_id, seen_at) VALUES (?, 'other-plugin', 'c', '1', 'deal', 'x1', ?, ?)").run(CO, id, ts())
    expect(save(people('pa-member')).ok).toBe(true)
    expect(audienceOf(id)).toBeNull()
    db.prepare("DELETE FROM plugin_external_links WHERE plugin_id = 'other-plugin'").run()
  })

  it('the plugin off, and its package off the shelf: the choice still holds', async () => {
    expect(save(people('pa-member')).ok).toBe(true)
    expect((await services.plugins.setEnabled(owner, P, { enabled: false })).ok).toBe(true)
    const find = services.pluginShelf.find
    try {
      expect(audienceOf(made(makeDeal(as('pa-member'), 'オフの間の案件')))).toBe(chosenId())
      services.pluginShelf.find = (co: string, plugin: string, v: string) => (plugin === P ? null : find(co, plugin, v))
      expect(services.plugins.typeOwner(CO, 'deal')).toBeNull()
      expect(audienceOf(made(makeDeal(as('pa-member'), '棚にない間の案件')))).toBe(chosenId())
      expect(makeDeal(as('pa-boss2'), '棚にない間の外の人の案件')).toMatchObject({ ok: false, body: { code: 'OUTSIDE_AUDIENCE' } })
    } finally {
      services.pluginShelf.find = find
      expect((await services.plugins.setEnabled(owner, P, { enabled: true })).ok).toBe(true)
    }
  })
})

describe('taken out while the outside system is awaited', () => {
  /** Run `ask`; its first request to the outside system waits until `change` is done. */
  async function during(ask: () => Promise<Json>, change: () => void) {
    const release = fake.faults.holdRequests()
    const running = ask()
    await new Promise(r => setTimeout(r, 300))
    change()
    release()
    return running
  }
  const sent = () => fake.requests.filter(r => (r.method === 'POST' && /\/deals$/.test(r.path)) || r.method === 'PATCH').length

  it('no new deal is made and no deal changed for them', async () => {
    const asked = (await asksNewDeal('pa-boss2', '待つ間に外れる案件')).body.data.approval
    expect(save(people('pa-member', 'pa-boss2')).ok).toBe(true)
    let n = sent()
    // The approval's own checks pass; the choice lands while its first request waits.
    const made = await during(() => person('pa-owner', 'POST', `/${asked.id}/approve`, { hash: asked.hash, reason: '進めてよい' }), () => expect(save(people('pa-member')).ok).toBe(true))
    expect([made.status >= 400, sent() - n]).toEqual([true, 0])

    expect(save(people('pa-member', 'pa-boss')).ok).toBe(true)
    const deal = dealNow('1000000002')
    const change = (next_step: string) => services.pluginOperations.run(as('pa-boss'), { kind: 'human' }, P, deal, 'update_deal', {
      expectedVersion: (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, deal) as Json).version, fields: { next_step }, note: '確認',
    })
    n = sent()
    const inside = await change('中にいる間の変更')
    expect([inside.ok, sent() - n], JSON.stringify(inside)).toEqual([true, 1])
    n = sent()
    const changed = await during(() => change('外れた人の変更'), () => expect(save(people('pa-member')).ok).toBe(true))
    expect([changed.ok, sent() - n]).toEqual([false, 0])
  })
})

// plugins.md "Who uses it": whose screens its things are put on — never who may see or do anything.
describe('who uses it', () => {
  afterEach(() => {
    db.prepare('DELETE FROM plugin_users WHERE company_id = ?').run(CO)
    db.prepare('DELETE FROM plugin_role_assignments WHERE company_id = ?').run(CO)
    db.prepare('DELETE FROM plugin_role_overrides WHERE company_id = ?').run(CO)
  })
  const USERS = `/api/companies/${CO}/plugins/${P}/users`
  const choose = (subjects: Json, revision = services.pluginUsers.get(owner, P).value.revision) => services.pluginUsers.save(owner, P, { subjects, revision })
  const everyone = [['pa-owner', 'owner'], ['pa-admin', 'admin'], ['pa-member', 'member'], ['pa-boss', 'member'], ['pa-boss2', 'member'], ['pa-reader', 'member']] as const
  const using = () => everyone.filter(([u, r]) => services.pluginUse.uses(as(u, r), P)).map(([u]) => u)
  const ALL = everyone.map(([u]) => u)

  it('nobody chose anything: everyone, and nothing is kept off anyone\'s screens', async () => {
    expect(using()).toEqual(ALL)
    for (const user of ALL) expect((await call({ user, method: 'GET', path: `/api/companies/${CO}/me/plugin-use` })).body.data).toEqual({ notUsed: [] })
    expect(services.pluginUse.typesNotUsed(as('pa-member')).size).toBe(0)
  })

  it('not chosen: those named by who sees its records, as they change; an owner or admin only when named', async () => {
    expect(save(people('pa-member', 'pa-owner')).ok).toBe(true)
    expect(using()).toEqual(['pa-owner', 'pa-member'])
    expect((await call({ user: 'pa-admin', method: 'GET', path: `/api/companies/${CO}/me/plugin-use` })).body.data).toEqual({ notUsed: [P] })
    expect(await reads('pa-admin', dealNow(), 'admin')).toBe(true)
    expect([...services.pluginUse.typesNotUsed(as('pa-admin', 'admin'))].sort()).toEqual(['customer', 'deal'])
    expect(save(EVERYONE).ok).toBe(true)
    expect(using()).toEqual(ALL)
  })

  it('chosen: they alone, and never one who cannot see its records; chosen back to the same people', () => {
    expect(choose(people('pa-member', 'pa-boss')).ok).toBe(true)
    expect(using()).toEqual(['pa-member', 'pa-boss'])
    expect(save(people('pa-member', 'pa-boss2')).ok).toBe(true)
    expect(using()).toEqual(['pa-member'])
    expect(services.pluginUsers.get(owner, P).value).toEqual({ chosen: true, revision: 1, subjects: people('pa-member', 'pa-boss'), byRole: [], cannotSee: ['pa-boss'] })
    expect(choose(null)).toMatchObject({ ok: true, value: { chosen: false, revision: 2, subjects: [], cannotSee: [] } })
    expect(using()).toEqual(['pa-member', 'pa-boss2'])
  })

  it('who holds one of its roles, or a まとまり\'s, uses it whoever is chosen — if they see its records', () => {
    db.prepare("INSERT INTO plugin_role_assignments (company_id, plugin_id, role, user_ids, updated_at, updated_by) VALUES (?, ?, 'approver', ?, ?, 'x')").run(CO, P, JSON.stringify(['pa-owner', 'pa-boss']), ts())
    db.prepare("INSERT INTO plugin_role_overrides (company_id, plugin_id, role, bundle_id, user_ids, updated_at, updated_by) VALUES (?, ?, 'approver', ?, ?, ?, 'x')").run(CO, P, dealNow(), JSON.stringify(['pa-boss2']), ts())
    expect(save(people('pa-member', 'pa-boss2')).ok).toBe(true)
    expect(choose(people('pa-member')).ok).toBe(true)
    expect(using()).toEqual(['pa-owner', 'pa-member', 'pa-boss2'])
    expect(services.pluginUsers.get(owner, P).value).toMatchObject({ cannotSee: ['pa-boss'] })
  })

  it('whoever does not use it still finds a deal, does and asks by hand, and sees what is asked of them', async () => {
    expect(choose(people('pa-member')).ok).toBe(true)
    expect(await reads('pa-boss2', dealNow())).toBe(true)
    const found = await call({ user: 'pa-boss2', method: 'POST', path: `/api/companies/${CO}/records/query`, body: { type: 'deal' } })
    expect(found.body.data.records.map((r: Json) => r.id)).toContain(dealNow())
    expect((await asksNewDeal('pa-boss2', '使う人でない人の案件')).status).toBe(202)
    const asked = (await asksNewDeal('pa-member', '承認のお願い')).body.data.approval.id
    expect((await person('pa-admin', 'GET', `/${asked}`)).status).toBe(200)
  })

  it('their AI gets nothing that writes; reading stays (a step handed to them: plugin-steps.test.ts)', async () => {
    const kinds = async (u: string) =>
      ((await services.plugins.aiTools(as(u), 'act')).value.plugins as Json[]).flatMap(p => p.operations.map((o: Json) => o.kind))
    const before = await kinds('pa-boss2')
    expect(new Set(before)).toEqual(new Set(['read', 'update', 'create']))
    expect(choose(people('pa-member')).ok).toBe(true)
    expect(await kinds('pa-member')).toEqual(before)
    expect(await kinds('pa-boss2')).toEqual(before.filter(k => k === 'read'))
  })

  it('only owners and admins ask or choose; whoever saves over another is told; what cannot be chosen changes nothing', async () => {
    const body = { subjects: people('pa-member'), revision: 0 }
    expect([(await call({ user: 'pa-boss', method: 'GET', path: USERS })).status, (await call({ user: 'pa-boss', method: 'PUT', path: USERS, body })).status]).toEqual([403, 403])
    expect(await call({ user: 'pa-admin', method: 'PUT', path: `/api/companies/${CO}/plugins/sample-hub/users`, body })).toMatchObject({ status: 409, body: { code: 'NOT_A_BUSINESS' } })
    for (const subjects of [[], undefined, people('pa-x')]) expect(choose(subjects), JSON.stringify(subjects)).toMatchObject({ ok: false, body: { code: 'PLUGIN_USERS_INVALID' } })
    expect(db.prepare('SELECT COUNT(*) n FROM plugin_users').get()).toEqual({ n: 0 })
    expect((await call({ user: 'pa-admin', method: 'PUT', path: USERS, body })).status).toBe(200)
    expect(choose(people('pa-boss'), 0)).toMatchObject({ ok: false, body: { code: 'PLUGIN_USERS_CHANGED' } })
    expect(using()).toEqual(['pa-member'])
  })
})

describe('the company deleted', () => {
  it('its choice goes with it', () => {
    expect(save(people('pa-member')).ok).toBe(true)
    class Back extends Error {}
    expect(() => db.transaction(() => {
      db.prepare('DELETE FROM companies WHERE id = ?').run(CO)
      expect(db.prepare('SELECT COUNT(*) n FROM plugin_audiences').get()).toEqual({ n: 0 })
      throw new Back()
    })()).toThrow(Back)
  })
})

describe('what a member asks their AI to make (owner decision 2026-12-27)', () => {
  const make = async (user: string, said: Json = {}, turn: { memberTurn?: true } = { memberTurn: true }) =>
    call({ token: await tokenFor(user, turn), method: 'POST', path: '/api/records-ai/item', body: { type: 'deal', title: 'AI に頼んだ案件', ...said } })
  const byHand = async (said: Json) => (await call({ user: 'pa-member', method: 'POST', path: `/api/companies/${CO}/records/item`, body: { type: 'deal', title: '画面から', ...said } })).body.data.record.id as string
  const readersOf = async (id: string) => Promise.all(['pa-owner', 'pa-member', 'pa-boss', 'pa-reader'].map(u => reads(u, id, u === 'pa-owner' ? 'owner' : 'member')))
  const folderOf = (id: string) => (db.prepare('SELECT folder FROM records WHERE company_id = ? AND id = ?').get(CO, id) as Json).folder

  it('nobody chose → refused; some chose → made where the business’s records are put, read by exactly their people, also when the choice is widened later', async () => {
    expect(await make('pa-member')).toMatchObject({ status: 400, body: { code: 'PLACE_REQUIRED' } })
    expect(save(people('pa-member', 'pa-reader')).ok).toBe(true)
    const made: string[] = []
    // Told the whole company too: the mapping's department all the same.
    for (const said of [{}, { place: 'company' }]) {
      const r = await make('pa-member', said)
      expect(r.status, JSON.stringify(r.body)).toBe(201)
      made.push(r.body.data.record.id)
    }
    const ids = [...made, await byHand({ folder: '営業部' }), dealNow()]
    expect(ids.map(folderOf)).toEqual(ids.map(() => '営業部'))
    expect(ids.map(audienceOf)).toEqual(ids.map(() => chosenId()))
    // pa-reader was chosen, but does not read 営業部.
    for (const id of ids) expect(await readersOf(id)).toEqual([true, true, false, false])
    expect(save(EVERYONE).ok).toBe(true)
    for (const id of ids) expect(await readersOf(id)).toEqual([true, true, true, false])
  })

  it('refused: someone who does not read that department, and a token that is not of the member’s own turn', async () => {
    expect(save(people('pa-member', 'pa-reader')).ok).toBe(true)
    expect(await make('pa-reader')).toMatchObject({ status: 400, body: { code: 'PLACE_REQUIRED' } })
    expect(await make('pa-member', {}, {})).toMatchObject({ status: 400, body: { code: 'PLACE_REQUIRED' } })
  })

  it('where a type goes, as the mapping says it: its object’s folder, the one the others share, none, or not told', () => {
    const place = (text: string) => {
      const row = db.prepare('SELECT m.version v, m.text t FROM plugin_installs i JOIN plugin_mappings m ON m.company_id = i.company_id AND m.plugin_id = i.plugin_id AND m.version = i.mapping_version WHERE i.company_id = ? AND i.plugin_id = ?').get(CO, P) as Json
      const write = (t: string) => db.prepare('UPDATE plugin_mappings SET text = ? WHERE company_id = ? AND plugin_id = ? AND version = ?').run(t, CO, P, row.v)
      write(text)
      try { return services.plugins.typePlace(CO, 'deal') } finally { write(row.t) }
    }
    expect(services.plugins.typePlace(CO, 'deal')).toEqual({ folder: '営業部' })
    expect(place('deal:\n  visible_to_folder: null\n')).toEqual({ folder: null })
    expect(place('company:\n  visible_to_folder: 開発部\n')).toEqual({ folder: '開発部' })
    expect(place('company:\n  visible_to_folder: 開発部\nnote:\n  visible_to_folder: 営業部\n')).toBeNull()
    expect(services.plugins.typePlace(CO, 'task')).toBeNull()
  })
})

describe('as many as a company has', () => {
  it('552 records change hands in one go without holding the server up', () => {
    const more = 552 - linked().length
    db.transaction(() => {
      for (let i = 0; i < more; i++) {
        db.prepare("INSERT INTO records (company_id, id, type, type_version, folder, title, summary, created_at, updated_at) SELECT company_id, ?, type, type_version, folder, title, summary, created_at, updated_at FROM records WHERE company_id = ? AND id = ?").run(`deal-many${String(i).padStart(8, '0')}`, CO, dealNow())
        // Half brought in, half made in ACB.
        if (i % 2 === 0) db.prepare("INSERT INTO plugin_external_links (company_id, plugin_id, connection_id, account_id, object, external_id, record_id, seen_at) VALUES (?, ?, 'old', '1', 'deal', ?, ?, ?)").run(CO, P, `many${i}`, `deal-many${String(i).padStart(8, '0')}`, ts())
      }
    })()
    const all = () => db.prepare("SELECT audience_id FROM records WHERE company_id = ? AND type IN ('deal', 'customer') AND removed_at IS NULL AND personal_owner IS NULL").all(CO) as Json[]
    expect(all().length).toBeGreaterThanOrEqual(552)
    const took = (f: () => void) => { const t = performance.now(); f(); return performance.now() - t }
    const ms = [took(() => preview(people('pa-member'))), took(() => save(people('pa-member'))), took(() => save(people('pa-member', 'pa-boss')))]
    process.stderr.write(`552 records — preview / first save / second save: ${ms.map(m => m.toFixed(0)).join(' / ')} ms\n`)
    expect(all().every(l => l.audience_id === chosenId())).toBe(true)
    expect(Math.max(...ms)).toBeLessThan(5_000)
  })
})
