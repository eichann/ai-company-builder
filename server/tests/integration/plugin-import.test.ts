/**
 * Integration Test: the connector and the import (milestone 3 P5,
 * `.claude/rules/plugins.md` "Import"), on the real services, database, key
 * broker and a real company repository, against the fake HubSpot.
 *
 * - Imported records are server-only: no file, no commit in the company
 *   repository (owner rule §8-3).
 * - The ledger holds each observed change as `external`, with a receipt
 *   (plugin, version, fingerprint, mapping version, connection, account,
 *   outside id) — never the key.
 * - Only the declared calls leave ACB, to the declared host.
 * - Records are visible where the mapping says (readers of 営業部 only).
 * - The connection is bound to the outside account; another account stops
 *   everything until a new connection, whose records never mix with the old.
 * - One run per company at a time; a stop between requests ends the run.
 * - A single record is refreshed only for someone who may read it (nothing is
 *   asked outside for anyone else).
 * - Two business plugins using one connector (owner decision 2026-11-01)
 *   never touch each other's records: the import skips an outside object
 *   another business plugin brought in, and refresh / operations through the
 *   other plugin are refused with nothing asked outside.
 * - A type a migration keeps 「見るだけ」 (records.md "Retired types") takes nothing from the import, through
 *   the writer composition.ts builds.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chmodSync, cpSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { createFakeHubSpot, type FakeHubSpot } from '../fakes/hubspot/fake-hubspot'
import { fakeUpstream } from '../helpers/fake-upstream'
import { PLUGIN_FIXTURES, enableSampleSales, putSampleHub } from '../helpers/plugin-packages'
import { withRecordText } from '../helpers/record-text'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { FRESH_ON_USE_MS, LINK_NOT_READ, NOT_READ_WHOLE } from '../../src/services/plugins/plugin-import'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

/** What is told outside ACB, as the composition hands it over: how many notices, and whether as one run's. */
const toldOutside = vi.hoisted(() => [] as Array<{ rows: number; together: boolean }>)
vi.mock('../../src/services/slack-notices', () => ({
  createSlackNotices: () => ({ deliver: async () => 0, outside: (_c: string, rows: unknown[], how?: { oneRun: boolean }) => { toldOutside.push({ rows: rows.length, together: how?.oneRun === true }) } }),
}))

// Creating a real company repository (and its hook) can take a while on a busy machine.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const KEY = 'pat-fake-NOT-REAL-import-0123456789'
const ts = () => new Date().toISOString()

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: any, services: any
let kekDir: string, shelfDir: string
let CO: string
let owner: Json, member: Json, reader: Json
let fake: FakeHubSpot
let way: ReturnType<typeof fakeUpstream>
const logged: string[] = []
/** The company's type migration runs (records.md "Retired types"): none but in its own test. */
let migrationRuns: Array<{ oldType: string; newTypes: string[]; state: 'switching' | 'done' | 'rolled_back'; startedAt: string }> = []

const MAPPING = `
deal:
  visible_to_folder: 営業部
  import:
    pipelines: [default]
    max: 500
  fields:
    title:      { from: dealname, write: false }
    stage:      { from: dealstage, write: false, values: { appointmentscheduled: first_meeting, qualifiedtobuy: proposal, presentationscheduled: quote, decisionmakerboughtin: final } }
    confidence: { from: juchu_kakudo, write: true, values: { high: a, medium: b, low: c } }
    next_step:  { from: hs_next_step, write: true }
    close_date: { from: closedate, write: true }
    amount:     { from: amount, write: true }
    assignee:   { from: hubspot_owner_id, write: false, people: owners }
  links:
    customer:   { from_association: companies }
company:
  visible_to_folder: 営業部
  fields:
    title: { from: name, write: false }
people:
  owners:
    "75123001": im-member
`

const git = promisify(execFile)
const commits = async () => {
  const { REPOS_DIR } = await import('../../src/lib/config')
  return (await git('git', ['rev-list', '--all', '--count'], { cwd: join(REPOS_DIR, `${CO}.git`) })).stdout.trim()
}
const deals = () => withRecordText(db, CO, db.prepare("SELECT * FROM records WHERE company_id = ? AND type = 'deal' ORDER BY id").all(CO) as Json[])
const linkOf = (recordId: string) => db.prepare('SELECT * FROM plugin_external_links WHERE company_id = ? AND record_id = ?').get(CO, recordId) as Json
const recordOf = (externalId: string) => (db.prepare("SELECT record_id FROM plugin_external_links WHERE company_id = ? AND object = 'deal' AND external_id = ? ORDER BY seen_at DESC").get(CO, externalId) as Json)?.record_id

beforeAll(async () => {
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(' ')) })
  kekDir = makeTempDir('acb-im-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  process.env.BROKER_KEK_FILE = join(kekDir, 'kek')
  shelfDir = makeTempDir('acb-im-shelf-')
  putSampleHub(shelfDir)

  fake = createFakeHubSpot()
  fake.addKey(KEY)
  way = fakeUpstream(() => fake.app)

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  const { createServices } = await import('../../src/composition')
  services = createServices(db, undefined, { pluginsDir: shelfDir, upstream: way, typeMigrationRuns: () => migrationRuns })
  await services.pluginShelf.load()
  const company = await services.companies.create('im-owner', 'Import', 'import')
  CO = company.id
  owner = { companyId: CO, userId: 'im-owner', role: 'owner' }
  member = { companyId: CO, userId: 'im-member', role: 'member' }
  reader = { companyId: CO, userId: 'im-reader', role: 'member' }
  for (const m of [member, reader]) db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, CO, m.role, ts(), ts())
  // 営業部: only im-member (and owners / admins) may read it.
  let sales = (db.prepare("SELECT id FROM scopes WHERE company_id = ? AND path = '営業部'").get(CO) as Json)?.id as string | undefined
  if (!sales) {
    sales = 'im-s-sales'
    db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '営業部', 'folder', ?)`).run(sales, CO, ts())
  }
  db.prepare('DELETE FROM scope_rules WHERE company_id = ? AND scope_id = ?').run(CO, sales)
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'im-r1', ?, 'everyone', NULL, 0, 0, ?)`).run(CO, sales, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'im-r2', ?, 'user', 'im-member', 1, 1, ?)`).run(CO, sales, ts())
  // A new company starts with the records feature on (管理画面の見直し 2-4).
  expect(db.prepare('SELECT enabled FROM record_settings WHERE company_id = ?').get(CO)).toEqual({ enabled: 1 })

  const audience = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }
  const key = (await services.keyBroker.create(owner, { service: 'hubspot', displayName: 'HubSpot', secret: KEY, audience })).value.keys[0].id
  await enableSampleSales(services.plugins, owner)
  expect((await services.plugins.install(owner, 'sample-hub', { version: '0.1.0', keyId: key })).ok).toBe(true)
  expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ['confidence', 'next_step', 'close_date'] })).ok).toBe(true)
  expect((await services.plugins.setReadScope(owner, 'sample-hub', { userIds: ['im-member'] })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: true })).ok).toBe(true)
})

afterAll(() => {
  fake.close()
  rmSync(kekDir, { recursive: true, force: true })
  rmSync(shelfDir, { recursive: true, force: true })
  delete process.env.BROKER_KEK_FILE
})

describe('import from the outside system', () => {
  it('brings deals in as server-only records — no file, no commit — with an external ledger entry and a receipt', async () => {
    const before = await commits()
    const r = await services.pluginImport.run(owner, 'sample-sales')
    expect(r.ok).toBe(true)
    expect(r.value).toMatchObject({ status: 'complete', reason: null, objects: { deal: { seen: 10, created: 10, updated: 0, truncated: false } } })
    // Stages and owners the mapping does not translate are reported by field name, never value.
    expect(Object.keys(r.value.objects.deal.problems).sort()).toEqual(['欄「assignee」: 担当者の対応表にない番号です', '欄「stage」: 読み替え表にない値です'])
    expect(await commits()).toBe(before)
    const rows = deals()
    expect(rows).toHaveLength(10)
    expect(rows.every(d => d.path === null && d.scope_id === null && d.folder === '営業部')).toBe(true)
    const sample = rows.find(d => d.title === '研修導入（株式会社サンプル）')
    const state = JSON.parse(db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, sample.id).fields)
    expect(state).toMatchObject({ stage: 'proposal', confidence: 'b', next_step: '資料送付', amount: 1200000, close_date: '2026-12-15', assignee: 'im-member' })
    const [entry] = services.recordEngine.history(owner, sample.id).value.entries
    expect(entry).toMatchObject({ action: 'create', actorKind: 'external', actorSource: 'sample-sales' })
    expect(entry.receipt).toMatchObject({
      plugin: 'sample-sales', pluginVersion: '0.1.0', mappingVersion: 1, accountId: '90000001', object: 'deal', externalId: '1000000001', kind: 'observed', operationId: null,
    })
    expect(linkOf(sample.id)).toMatchObject({ account_id: '90000001', object: 'deal', external_id: '1000000001' })
    // The customer: a server-only record linked from the deal (name only).
    const [customer] = withRecordText(db, CO, db.prepare("SELECT r.* FROM record_links l JOIN records r ON r.company_id = l.company_id AND r.id = l.target_id WHERE l.company_id = ? AND l.source_id = ? AND l.name = 'customer'").all(CO, sample.id) as Json[])
    expect(customer).toMatchObject({ type: 'customer', title: '株式会社サンプル', path: null })
  })

  it("who is in charge of what a run brought in is told outside ACB once, for the whole run", () => {
    expect(toldOutside).toEqual([{ rows: expect.any(Number), together: true }])
    expect(toldOutside[0].rows).toBe(db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE company_id = ? AND actor_kind = 'external'").get(CO).n)
    expect(toldOutside[0].rows).toBeGreaterThan(3)
  })

  it('a change made in the outside system arrives as one external entry with before / after; the rest is unchanged', async () => {
    fake.changeDealOutside('1000000001', { juchu_kakudo: 'high', hs_next_step: '11/7 デモ' })
    const r = await services.pluginImport.run(owner, 'sample-sales')
    expect(r.value.objects.deal).toMatchObject({ seen: 10, created: 0, updated: 1, unchanged: 9 })
    const entries = services.recordEngine.history(owner, recordOf('1000000001')).value.entries
    expect(entries.at(-1)).toMatchObject({
      version: 2, action: 'sample-sales.import', actorKind: 'external',
      changes: [{ field: 'confidence', before: 'b', after: 'a' }, { field: 'next_step', before: '資料送付', after: '11/7 デモ' }],
      receipt: { kind: 'observed', externalId: '1000000001' },
    })
  })

  it('only the declared calls, to the declared host; the key never appears in the database or the logs', () => {
    const declared = [/^\/account-info\/v3\/details$/, /^\/crm\/objects\/2026-09\/deals\/search$/, /^\/crm\/objects\/2026-03\/deals\/\d+\?/, /^\/crm\/objects\/2026-03\/companies\/\d+\?/]
    expect(way.sent.length).toBeGreaterThan(10)
    for (const s of way.sent) {
      expect(s.host).toBe('api.hubapi.com')
      expect(declared.some(d => d.test(s.path)), s.path).toBe(true)
    }
    const everything = JSON.stringify(['records', 'record_state', 'record_ledger', 'plugin_history', 'plugin_external_links', 'plugin_installs']
      .map(t => db.prepare(`SELECT * FROM ${t}`).all()))
    expect(everything).not.toContain(KEY)
    expect(logged.join('\n')).not.toContain(KEY)
  })

  it('deals are visible where the mapping says: not to someone who cannot read 営業部', () => {
    const q = (m: Json) => services.records.query(m, { type: 'deal', countOnly: true })
    expect(q(member).value.total).toBe(10)
    expect(q(reader).value.total).toBe(0)
  })
})

describe('one record at a time', () => {
  it('refreshes only for someone who may read it; nothing is asked outside for anyone else', async () => {
    const id = recordOf('1000000003')
    const n = way.sent.length
    expect(await services.pluginImport.refreshRecord(reader, 'sample-sales', id)).toMatchObject({ ok: false, kind: 'not-found' })
    expect(way.sent.length).toBe(n)
    fake.changeDealOutside('1000000003', { amount: '2500000' })
    const r = await services.pluginImport.refreshRecord(member, 'sample-sales', id)
    expect(r).toMatchObject({ ok: true, value: { changed: true, accountId: '90000001' } })
    expect(JSON.parse(db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id).fields).amount).toBe(2500000)
  })
})

describe('the answer read is the object asked about, read whole', () => {
  it('a record whose outside object was merged into another is not refreshed from that other one: nothing changes, no record is made', async () => {
    const id = recordOf('1000000004')
    const into = recordOf('1000000005')
    const before = { count: deals().length, mine: db.prepare('SELECT version, fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id), into: db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, into) }
    fake.changeDealOutside('1000000005', { hs_next_step: '統合後の次の一手' })
    fake.mergeDealsOutside('1000000004', '1000000005')
    const r = await services.pluginImport.refreshRecord(member, 'sample-sales', id)
    expect(r).toMatchObject({ ok: false, body: { code: 'OUTSIDE_UNAVAILABLE', reason: 'other-object' } })
    expect(deals().length).toBe(before.count)
    expect(db.prepare('SELECT version, fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id)).toEqual(before.mine)
    // The other object's record is not written by this refresh either (its own refresh or the import brings its change).
    expect(db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, into)).toEqual(before.into)
    expect(linkOf(id)).toMatchObject({ external_id: '1000000004' })
  })

  it('an object whose own read fails during the import is not applied from the search alone: its values and links stay, the report counts it', async () => {
    const id = recordOf('1000000002')
    const linksBefore = db.prepare("SELECT name, target_id FROM record_links WHERE company_id = ? AND source_id = ? ORDER BY name").all(CO, id)
    expect(linksBefore.length).toBeGreaterThan(0)
    const stateBefore = db.prepare('SELECT version, fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id)
    fake.changeDealOutside('1000000002', { hs_next_step: '読めなかった回の値' })
    fake.faults.failGetOfDeal('1000000002', 404)
    const r = await services.pluginImport.run(owner, 'sample-sales')
    expect(r.value.objects.deal.problems[NOT_READ_WHOLE]).toBe(1)
    expect(db.prepare('SELECT version, fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id)).toEqual(stateBefore)
    expect(db.prepare("SELECT name, target_id FROM record_links WHERE company_id = ? AND source_id = ? ORDER BY name").all(CO, id)).toEqual(linksBefore)
    // Read whole the next time: brought in.
    const again = await services.pluginImport.run(owner, 'sample-sales')
    expect(again.value.objects.deal.problems[NOT_READ_WHOLE]).toBeUndefined()
    expect(JSON.parse(db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id).fields).next_step).toBe('読めなかった回の値')
  })
})

describe('an answer about another object during the import', () => {
  const customerOf = (recordId: string) => (db.prepare("SELECT target_id FROM record_links WHERE company_id = ? AND source_id = ? AND name = 'customer'").all(CO, recordId) as Json[]).map(l => l.target_id)

  it('an object whose own read answers another object is not applied from that answer; the report counts it', async () => {
    const id = recordOf('1000000007')
    const before = db.prepare('SELECT version, fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id)
    fake.faults.answerGetWithOther('deals', '1000000007', '1000000008')
    const r = await services.pluginImport.run(owner, 'sample-sales')
    expect(r.value.objects.deal.problems[NOT_READ_WHOLE]).toBe(1)
    expect(db.prepare('SELECT version, fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id)).toEqual(before)
  })

  it('a linked object whose read answers another one is not linked as that one: the link it has stays', async () => {
    const deal = recordOf('1000000006')
    const other = recordOf('1000000001')
    const sampleCustomer = customerOf(other)[0]
    const before = customerOf(deal)
    expect(sampleCustomer).toBeTruthy()
    expect(before).toHaveLength(1)
    expect(before).not.toContain(sampleCustomer)
    fake.faults.answerGetWithOther('companies', '2000000004', '2000000001')
    await services.pluginImport.run(owner, 'sample-sales')
    expect(customerOf(deal)).toEqual(before)
  })

  it('a linked object refused now keeps the link the records have (every row sharing it)', async () => {
    const deals = [recordOf('1000000007'), recordOf('1000000008')]
    const before = deals.map(customerOf)
    expect(before.every(l => l.length === 1)).toBe(true)
    fake.faults.failGetOfCompany('2000000005', 403)
    const r = await services.pluginImport.run(owner, 'sample-sales')
    expect(deals.map(customerOf)).toEqual(before)
    expect(r.value.objects.deal.problems[LINK_NOT_READ]).toBeUndefined()
  })

  it("a deal's contacts are offered only from the answer about that deal, and each contact only as itself", async () => {
    const id = recordOf('1000000003')
    fake.faults.answerGetWithOther('deals', '1000000003', '1000000001')
    expect(await services.pluginImport.recordContacts(member, id)).toEqual({ ok: false, reason: 'other-object' })
    fake.faults.answerGetWithOther('contacts', '5000000001', '5000000002')
    expect(await services.pluginImport.recordContacts(member, recordOf('1000000001'))).toEqual({ ok: false, reason: 'other-object' })
    const fine = await services.pluginImport.recordContacts(member, recordOf('1000000001'))
    expect(fine.ok && fine.contacts.map(c => c.externalId).sort()).toEqual(['5000000001', '5000000002'])
  })
})

describe('read again when used (owner decision 2026-12-24)', () => {
  const stale = (recordId: string) => db.prepare('UPDATE plugin_external_links SET seen_at = ? WHERE company_id = ? AND record_id = ?')
    .run(new Date(Date.now() - FRESH_ON_USE_MS - 60_000).toISOString(), CO, recordId)
  const gets = (externalId: string) => way.sent.filter(s => s.method === 'GET' && s.path.includes(`/deals/${externalId}?`)).length
  const accountAsks = () => way.sent.filter(s => s.path.startsWith('/account-info/')).length
  const amountOf = (recordId: string) => JSON.parse(db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, recordId).fields).amount

  it('read within the window: nothing is asked; older: one read brings the change, then fresh again', async () => {
    const id = recordOf('1000000002')
    const n = gets('1000000002')
    expect(await services.pluginImport.refreshOnUse(member, id, { waitMs: 5000 })).toMatchObject({ readAt: expect.any(String) })
    expect(gets('1000000002')).toBe(n)
    stale(id)
    fake.changeDealOutside('1000000002', { amount: '777000' })
    const r = await services.pluginImport.refreshOnUse(member, id, { waitMs: 5000 })
    expect(gets('1000000002')).toBe(n + 1)
    expect(amountOf(id)).toBe(777000)
    expect(Date.now() - Date.parse(r.readAt as string)).toBeLessThan(60_000)
    await services.pluginImport.refreshOnUse(member, id, { waitMs: 5000 })
    expect(gets('1000000002')).toBe(n + 1)
  })

  it('two uses at once share one read, and the account confirmed within the window is not asked again', async () => {
    const id = recordOf('1000000003')
    stale(id)
    const n = gets('1000000003')
    const accounts = accountAsks()
    await Promise.all([services.pluginImport.refreshOnUse(member, id, { waitMs: 5000 }), services.pluginImport.refreshOnUse(member, id, { waitMs: 5000 })])
    expect(gets('1000000003')).toBe(n + 1)
    expect(accountAsks()).toBe(accounts)
  })

  it('someone who may not read the record asks nothing and learns nothing; it holds nothing back for a reader', async () => {
    const id = recordOf('1000000005')
    stale(id)
    const sent = way.sent.length
    expect(await services.pluginImport.refreshOnUse(reader, id, { waitMs: 5000 })).toEqual({ readAt: null })
    expect(way.sent.length).toBe(sent)
    const n = gets('1000000005')
    await services.pluginImport.refreshOnUse(member, id, { waitMs: 5000 })
    expect(gets('1000000005')).toBe(n + 1)
  })

  it('refused for a moment (the connection turned off): nothing is asked, and the next use reads', async () => {
    const id = recordOf('1000000008')
    stale(id)
    const n = gets('1000000008')
    expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: false })).ok).toBe(true)
    try {
      await services.pluginImport.refreshOnUse(member, id, { waitMs: 5000 })
      expect(gets('1000000008')).toBe(n)
    } finally {
      expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: true })).ok).toBe(true)
    }
    await services.pluginImport.refreshOnUse(member, id, { waitMs: 5000 })
    expect(gets('1000000008')).toBe(n + 1)
  })

  it('a wait is cut at its limit: the answer comes with what ACB has and when it was last read', async () => {
    const id = recordOf('1000000006')
    stale(id)
    const before = linkOf(id).seen_at
    const release = fake.faults.holdRequests()
    try {
      const t0 = Date.now()
      expect(await services.pluginImport.refreshOnUse(member, id, { waitMs: 100 })).toEqual({ readAt: before })
      expect(Date.now() - t0).toBeLessThan(2000)
    } finally {
      release()
    }
  })
})

describe('runs, stops and connections', () => {
  it('one run per company at a time', async () => {
    // The first run is caught at its first request outside (it holds the company's run by then), however
    // long its checks before took: a fixed wait raced them on a busy runner.
    const release = fake.faults.holdRequests()
    const n = way.sent.length
    const first = services.pluginImport.run(owner, 'sample-sales')
    for (let i = 0; i < 1000 && way.sent.length === n; i++) await new Promise(r => setTimeout(r, 5))
    expect(way.sent.length).toBeGreaterThan(n)
    try {
      expect(await services.pluginImport.run(owner, 'sample-sales')).toMatchObject({ ok: false, body: { code: 'IMPORT_RUNNING' } })
    } finally {
      release()
    }
    expect((await first).ok).toBe(true)
  })

  it('the plugin turned off while an object of a page is read: nothing of it is written (follow-up round 3)', async () => {
    fake.changeDealOutside('1000000002', { hs_next_step: '止めた後の一歩' })
    const real = way.send.bind(way)
    let fired = false
    way.send = async (req) => {
      const r = await real(req)
      // The first object's own get (its links): the last answer awaited before it is written.
      if (!fired && req.method === 'GET' && /\/deals\/\d+/.test(req.path)) {
        fired = true
        db.prepare("UPDATE plugin_installs SET enabled = 0 WHERE company_id = ? AND plugin_id = 'sample-sales'").run(CO)
      }
      return r
    }
    const ledger = db.prepare('SELECT COUNT(*) AS n FROM record_ledger WHERE company_id = ?').get(CO).n
    try {
      const r = await services.pluginImport.run(owner, 'sample-sales')
      expect(fired).toBe(true)
      expect(r.ok && r.value.status).not.toBe('done')
      expect(db.prepare('SELECT COUNT(*) AS n FROM record_ledger WHERE company_id = ?').get(CO).n).toBe(ledger)
      expect(JSON.stringify(deals())).not.toContain('止めた後の一歩')
    } finally {
      way.send = real
      db.prepare("UPDATE plugin_installs SET enabled = 1 WHERE company_id = ? AND plugin_id = 'sample-sales'").run(CO)
    }
  })

  it('a stop between requests ends the run: nothing more is sent', async () => {
    fake.faults.delayMs = 20
    const run = services.pluginImport.run(owner, 'sample-sales')
    await new Promise(r => setTimeout(r, 60))
    writeFileSync(join(shelfDir, 'stopped'), 'sample-hub\n')
    const r = await run
    const n = way.sent.length
    expect(r.value).toMatchObject({ status: 'stopped', reason: 'connector-stopped' })
    rmSync(join(shelfDir, 'stopped'))
    fake.faults.delayMs = 0
    expect(way.sent.length).toBe(n)
  })

  it('another outside account stops everything until a new connection, whose records never mix with the old ones', async () => {
    const before = deals().length
    const ledger = db.prepare('SELECT COUNT(*) AS n FROM record_ledger WHERE company_id = ?').get(CO).n
    const old = fake
    fake = createFakeHubSpot({ portalId: 90000002 })
    fake.addKey(KEY)
    const r = await services.pluginImport.run(owner, 'sample-sales')
    expect(r).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'ACCOUNT_CHANGED' } })
    expect(await services.pluginImport.refreshRecord(member, 'sample-sales', recordOf('1000000001'))).toMatchObject({ ok: false, body: { code: 'ACCOUNT_CHANGED' } })
    expect(deals().length).toBe(before)
    expect(db.prepare('SELECT COUNT(*) AS n FROM record_ledger WHERE company_id = ?').get(CO).n).toBe(ledger)

    expect(services.pluginImport.renewConnection(owner, 'sample-hub').ok).toBe(true)
    const again = await services.pluginImport.run(owner, 'sample-sales')
    expect(again.value.objects.deal).toMatchObject({ created: 10 })
    expect(deals().length).toBe(before + 10)
    // The same outside id in two accounts: two records, each under its own account.
    const both = db.prepare("SELECT account_id FROM plugin_external_links WHERE company_id = ? AND object = 'deal' AND external_id = '1000000001' ORDER BY account_id").all(CO)
    expect(both.map((b: Json) => b.account_id)).toEqual(['90000001', '90000002'])
    old.close()
  })

  it('records of the earlier connection are kept but marked, left out of the default query and 「あなたの番」, and nothing runs on them', async () => {
    const oldConnection = db.prepare("SELECT connection_id FROM plugin_external_links WHERE company_id = ? AND account_id = '90000001' LIMIT 1").get(CO).connection_id as string
    const oldIds = db.prepare('SELECT record_id FROM plugin_external_links WHERE company_id = ? AND connection_id = ?').all(CO, oldConnection).map((r: Json) => r.record_id as string)
    const allDeals = deals().length
    const ledger = db.prepare('SELECT COUNT(*) AS n FROM record_ledger WHERE company_id = ?').get(CO).n

    // The default query: only the current connection's deals, none marked.
    const current = services.records.query(member, { type: 'deal', limit: 200 }).value
    expect(current.total).toBe(10)
    expect(current.records.some((r: Json) => oldIds.includes(r.id) || r.fromOldConnection)).toBe(false)
    // Asked for: the old ones too, marked with the plain-Japanese label.
    const all = services.records.query(member, { type: 'deal', limit: 200, includeOldConnection: true }).value
    expect(all.total).toBe(20)
    const marked = all.records.filter((r: Json) => r.fromOldConnection)
    expect(marked.map((r: Json) => r.id).sort()).toEqual(oldIds.filter(id => id.startsWith('deal-')).sort())
    expect(marked[0].notice).toBe('前のつなぎ先から取り込んだもの（いまは使われていません）')
    expect((await services.records.get(member, oldIds[0])).value.record).toMatchObject({ fromOldConnection: true })
    expect((await services.records.get(member, recordOf('1000000001'))).value.record.fromOldConnection).toBeUndefined()

    // Nothing runs on them, and nothing is asked outside: not even a refresh.
    const n = way.sent.length
    const oldDeal = marked[0].id
    expect(await services.pluginOperations.run(member, { kind: 'ai', source: 'claude-code' }, 'sample-sales', oldDeal, 'refresh_deal', {})).toMatchObject({ ok: false, body: { code: 'NOT_LINKED' } })
    expect(await services.pluginOperations.run(member, { kind: 'human' }, 'sample-sales', oldDeal, 'refresh_deal', {})).toMatchObject({ ok: false, body: { code: 'NOT_LINKED' } })
    expect(way.sent.length).toBe(n)

    // 「あなたの番」 leaves out a request of the old connection.
    await services.records.refreshIndex(owner)
    const task = services.recordEngine.create(member, { kind: 'human' }, { type: 'task', title: 'old connection task', fields: { assignee: 'im-member' } })
    expect(task.ok).toBe(true)
    const taskId = task.value.record.id as string
    expect(services.records.myTurn(member).value.records.map((r: Json) => r.id)).toContain(taskId)
    db.prepare('INSERT INTO plugin_external_links (company_id, plugin_id, connection_id, account_id, object, external_id, record_id, external_updated_at, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)')
      .run(CO, 'sample-sales', oldConnection, '90000001', 'deal', '1999999999', taskId, ts())
    expect(services.records.myTurn(member).value.records.map((r: Json) => r.id)).not.toContain(taskId)

    // Kept, not deleted: every record and ledger entry is still there (the task's create added one).
    expect(deals().length).toBe(allDeals)
    expect(db.prepare('SELECT COUNT(*) AS n FROM record_ledger WHERE company_id = ?').get(CO).n).toBe(ledger + 1)

    // Another company is not affected: a record with the same id there is neither hidden nor marked.
    const other = (await services.companies.create('im-other-owner', 'Other', 'import-other')).id as string
    // A new company starts with the records feature on (管理画面の見直し 2-4).
    expect(db.prepare('SELECT enabled FROM record_settings WHERE company_id = ?').get(other)).toEqual({ enabled: 1 })
    db.prepare("INSERT INTO records (company_id, id, type, title, created_at, updated_at) VALUES (?, ?, 'deal', 'other company', ?, ?)").run(other, oldDeal, ts(), ts())
    const otherOwner = { companyId: other, userId: 'im-other-owner', role: 'owner' }
    const seen = services.records.query(otherOwner, { type: 'deal' }).value
    expect(seen.records.map((r: Json) => [r.id, r.fromOldConnection])).toEqual([[oldDeal, undefined]])
    expect(services.records.query(member, { includeOldConnection: true, text: 'other company' }).value.total).toBe(0)
  })

  it("two business plugins on one connector never use each other's records (import, refresh, operations)", async () => {
    // A second business plugin of the company using the same connector, its own type `lead` on the same outside deals.
    const dir = join(shelfDir, 'sample-leads@0.1.0')
    cpSync(join(PLUGIN_FIXTURES, 'sample-sales'), dir, { recursive: true })
    rmSync(join(dir, 'types/customer.md'))
    writeFileSync(join(dir, 'types/lead.md'), readFileSync(join(dir, 'types/deal.md'), 'utf8').replace('label: 案件', 'label: 引き合い').replace(/links:\n.*\n/, ''))
    rmSync(join(dir, 'types/deal.md'))
    writeFileSync(join(dir, 'plugin.yaml'), [
      'id: sample-leads', 'label: 見本の引き合い', 'version: 0.1.0', 'kind: official', 'contract: 1', 'types: [lead]', 'connector: sample-hub >= 0.1.0',
      'objects:', '  deal: { record_type: lead }', 'operations:', '  refresh_deal:', '    who: [viewer]', '  update_deal:', '    who: [admin]', '  create_deal:', '    who: [admin]', '',
    ].join('\n'))
    await services.pluginShelf.load()
    expect((await services.plugins.install(owner, 'sample-leads', { version: '0.1.0', keyId: null })).ok).toBe(true)
    expect((await services.plugins.setEnabled(owner, 'sample-leads', { enabled: true })).ok).toBe(true)
    expect((await services.plugins.saveMapping(owner, 'sample-leads', { text: 'deal:\n  visible_to_folder: 営業部\n  fields:\n    title: { from: dealname }\n    next_step: { from: hs_next_step, write: true }\n' })).ok).toBe(true)
    const ledger = () => db.prepare('SELECT COUNT(*) AS n FROM record_ledger WHERE company_id = ?').get(CO).n
    const beforeLedger = ledger()

    const r = await services.pluginImport.run(owner, 'sample-leads')
    expect(r.value.objects.deal).toMatchObject({ seen: 10, created: 0, updated: 0, unchanged: 0, problems: { 'ほかの業務の記録': 10 } })
    expect(db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'lead'").get(CO).n).toBe(0)
    expect(ledger()).toBe(beforeLedger)
    expect(db.prepare("SELECT COUNT(*) AS n FROM plugin_external_links WHERE company_id = ? AND plugin_id = 'sample-leads'").get(CO).n).toBe(0)

    // Through the other plugin, nothing runs on sample-sales's record, and nothing is asked outside.
    const id = recordOf('1000000001')
    const sent = way.sent.length
    expect(await services.pluginImport.refreshRecord(owner, 'sample-leads', id)).toMatchObject({ ok: false, body: { code: 'NOT_LINKED' } })
    const version = db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id).version
    expect(await services.pluginOperations.run(owner, { kind: 'human' }, 'sample-leads', id, 'update_deal', { expectedVersion: version, fields: { next_step: '乗っ取り' } }))
      .toMatchObject({ ok: false, body: { code: 'NOT_LINKED' } })
    // An operation the plugin did not declare does not exist for it, whatever the connector offers.
    expect(await services.pluginOperations.run(owner, { kind: 'human' }, 'sample-leads', id, 'log_meeting', { title: 'x', at: '2026-11-01T10:00:00+09:00' }))
      .toMatchObject({ ok: false, body: { code: 'OPERATION_NOT_FOUND' } })
    expect(way.sent.length).toBe(sent)
    // Similar deals for its create: HubSpot answers with sample-sales's deals, which are not this plugin's records.
    expect(await services.pluginOperations.similarRecords(owner, 'sample-leads', 'create_deal', { title: '研修導入（株式会社サンプル）', meetingId: null })).toMatchObject({ ok: true, value: { items: [] } })
    expect((await services.pluginOperations.similarRecords(owner, 'sample-sales', 'create_deal', { title: '研修導入（株式会社サンプル）', meetingId: null })).value.items.length).toBeGreaterThan(0)
    // Its AI tools: none (its operations do not list ai), while sample-sales's are unchanged.
    const tools = (await services.plugins.aiTools(owner, 'act')).value.plugins
    expect(tools.map((p: Json) => p.id)).toEqual(['sample-sales'])
    expect((await services.plugins.setEnabled(owner, 'sample-leads', { enabled: false })).ok).toBe(true)
  })

  it('a type a migration retired takes nothing from the import; done with it, the next import brings the change', async () => {
    const id = recordOf('1000000002')
    const versionOf = () => services.recordEngine.history(owner, id).value.entries.at(-1).version
    const before = versionOf()
    fake.changeDealOutside('1000000002', { hs_next_step: '移行中の変更' })
    migrationRuns = [{ oldType: 'deal', newTypes: ['edu_person'], state: 'switching', startedAt: ts() }]
    try {
      await services.pluginImport.run(owner, 'sample-sales')
      expect(versionOf()).toBe(before)
    } finally {
      migrationRuns = []
    }
    await services.pluginImport.run(owner, 'sample-sales')
    expect(versionOf()).toBe(before + 1)
  })

  it('a person of the 対応表 leaves the company: the import goes on for everyone else, and their records are nobody\'s — not the last person\'s', async () => {
    const text = MAPPING.replace('"75123001": im-member', '"75123001": im-member\n    "75123002": im-leaver')
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('m-im-leaver', 'im-leaver', CO, 'member', ts(), ts())
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text, acknowledgeAuto: ['confidence', 'next_step', 'close_date'] })).ok).toBe(true)
    const install = async () => (await services.plugins.get(owner, 'sample-sales')).value.plugin.install
    expect((await install()).mappingPeople).toEqual([{ id: 'im-member', gone: false }, { id: 'im-leaver', gone: false }])
    const fieldsOf = (id: string) => JSON.parse(db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id).fields)
    const folderOf = (id: string) => deals().find(d => d.id === id).folder
    const [one, two] = [recordOf('1000000001'), recordOf('1000000002')]
    fake.changeDealOutside('1000000001', { hubspot_owner_id: '75123001' })
    fake.changeDealOutside('1000000002', { hubspot_owner_id: '75123001' })
    await services.pluginImport.run(owner, 'sample-sales')
    expect([fieldsOf(one).assignee, fieldsOf(two).assignee]).toEqual(['im-member', 'im-member'])
    const place = folderOf(two)

    expect(services.companies.removeMember(owner, 'im-leaver').ok).toBe(true)
    expect(await services.plugins.active(CO, 'sample-sales')).toMatchObject({ ok: true })
    expect(await install()).toMatchObject({ problem: null, mappingPeople: [{ id: 'im-member', gone: false }, { id: 'im-leaver', gone: true }] })
    fake.changeDealOutside('1000000001', { hs_next_step: '辞めた後の変更' })
    fake.changeDealOutside('1000000002', { hubspot_owner_id: '75123002' })
    expect(await services.pluginImport.run(owner, 'sample-sales')).toMatchObject({ ok: true, value: { status: 'complete' } })
    expect(fieldsOf(one)).toMatchObject({ next_step: '辞めた後の変更', assignee: 'im-member' })
    expect(fieldsOf(two).assignee).toBeNull()
    expect(folderOf(two)).toBe(place)
    // Saving stays strict: a text naming them is refused.
    expect(await services.plugins.saveMapping(owner, 'sample-sales', { text })).toMatchObject({ ok: false, body: { code: 'MAPPING_INVALID' } })
  })

  it('the plugin turned off while a new connection\'s account is read: the account is not bound (stillWrites)', async () => {
    const kept = db.prepare("SELECT connection_id, account_id FROM plugin_installs WHERE company_id = ? AND plugin_id = 'sample-hub'").get(CO)
    expect(services.pluginImport.renewConnection(owner, 'sample-hub').ok).toBe(true)
    const real = way.send.bind(way)
    let fired = false
    way.send = async (req) => {
      const r = await real(req)
      if (!fired && /\/account-info\//.test(req.path)) {
        fired = true
        db.prepare("UPDATE plugin_installs SET enabled = 0 WHERE company_id = ? AND plugin_id = 'sample-sales'").run(CO)
      }
      return r
    }
    try {
      const r = await services.pluginImport.run(owner, 'sample-sales')
      expect(fired).toBe(true)
      expect(r.ok && r.value.status).toBe('stopped')
      expect(db.prepare("SELECT account_id FROM plugin_installs WHERE company_id = ? AND plugin_id = 'sample-hub'").get(CO).account_id).toBeNull()
    } finally {
      way.send = real
      db.prepare("UPDATE plugin_installs SET enabled = 1 WHERE company_id = ? AND plugin_id = 'sample-sales'").run(CO)
      db.prepare("UPDATE plugin_installs SET connection_id = ?, account_id = ? WHERE company_id = ? AND plugin_id IN ('sample-hub', 'sample-sales')").run(kept.connection_id, kept.account_id, CO)
    }
  })

  it('the records switch off: no import', async () => {
    db.prepare('UPDATE record_settings SET enabled = 0 WHERE company_id = ?').run(CO)
    expect(await services.pluginImport.run(owner, 'sample-sales')).toMatchObject({ ok: false, body: { code: 'RECORDS_DISABLED' } })
    db.prepare('UPDATE record_settings SET enabled = 1 WHERE company_id = ?').run(CO)
  })

  it('deleting the key the plugin uses is allowed, and leaves the plugin without a key', async () => {
    const keyId = db.prepare("SELECT key_id FROM plugin_installs WHERE company_id = ? AND plugin_id = 'sample-hub'").get(CO).key_id
    expect(services.keyBroker.delete(owner, keyId).ok).toBe(true)
    expect(await services.plugins.active(CO, 'sample-sales')).toEqual({ ok: false, problem: 'no-key' })
    expect(await services.pluginImport.run(owner, 'sample-sales')).toMatchObject({ ok: false, body: { code: 'PLUGIN_NOT_ACTIVE', problem: 'no-key' } })
  })
})
