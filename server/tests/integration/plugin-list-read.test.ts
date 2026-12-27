/**
 * A list copied from an outside system, read again because someone opens it (owner decision 2026-12-27;
 * services/plugins/plugin-list-read.ts), on the real routes, services and database:
 *
 * - against the practice CRM (sample-hub / sample-sales): through `/records/query` and the AI's `/records-ai/query`;
 * - against a help desk that speaks another shape (its own requests, answers and times), through the import service itself.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { serve, type ServerType } from '@hono/node-server'
import type { AddressInfo } from 'net'
import { chmodSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import { createFakeHubSpot, type FakeHubSpot } from '../fakes/hubspot/fake-hubspot'
import { enableSampleSales, putSampleHub } from '../helpers/plugin-packages'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import type { ConnectorWire, WireFilter, WireSearch } from '../../src/ports/connector-wire'
import type { ConnectorCall } from '../../src/services/plugins/plugin-connector'

const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))
/** The messages outside ACB, in the words the server makes, up to the moment one would go to Slack. */
const messages = vi.hoisted(() => [] as Array<{ to: string; text: string }>)
vi.mock('../../src/services/slack-notices', async original => {
  const real = await original<typeof import('../../src/services/slack-notices')>()
  return { ...real, createSlackNotices: (deps: Parameters<typeof real.createSlackNotices>[0]) => real.createSlackNotices({
    ...deps, pause: async () => {}, sendNoticeDm: async (_companyId, to, text) => { messages.push({ to, text }); return { ok: true, json: {} } as never },
  }) }
})
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const KEY = 'pat-fake-NOT-REAL-lists-0123456789'
const CO = 'lr-co'
const MINUTE = 60_000
const ts = () => new Date().toISOString()
const MAPPING = (max = 500) => `
deal:
  visible_to_folder: 営業部
  import:
    pipelines: [default]
    max: ${max}
  fields:
    title:      { from: dealname, write: false }
    stage:      { from: dealstage, write: true, values: { appointmentscheduled: first_meeting, qualifiedtobuy: proposal, presentationscheduled: quote, decisionmakerboughtin: final } }
    next_step:  { from: hs_next_step, write: true }
    amount:     { from: amount, write: true }
    assignee:   { from: hubspot_owner_id, write: false, people: owners }
  links:
    customer:   { from_association: companies }
company:
  visible_to_folder: 営業部
  fields:
    title:  { from: name, write: false }
people:
  owners:
    "75123001": lr-member
`
const owner = { companyId: CO, userId: 'lr-owner', role: 'owner' as const }
let app: Json, services: Json, db: Json
let fake: FakeHubSpot
let server: ServerType
let kekDir: string, shelfDir: string, key: string
/** Told of each request once the outside has done it, before its answer goes back. */
const answered: { on: ((method: string, path: string) => Promise<void>) | null } = { on: null }

async function call(opts: { user?: string; token?: string; path: string; body?: unknown }) {
  currentUser.id = opts.user ?? null
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) }
  const res: Response = await app.request(opts.path, { method: 'POST', headers, body: JSON.stringify(opts.body ?? {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
/** The list as a person's app asks for it. */
const list = async (user = 'lr-member', body: Json = { type: 'deal', limit: 100 }) => (await call({ user, path: `/api/companies/${CO}/records/query`, body })).body.data
const readOver = () => services.pluginImport.listRead(CO, 30_000)
/** Opens the list, waits for the read behind it, and answers the list as it is then. */
const openAndRead = async (user?: string) => { const first = await list(user); await readOver(); return { first, then: await list(user) } }
const amounts = (l: Json) => Object.fromEntries(l.records.map((r: Json) => [r.title, r.fields.amount]))
const later = (ms: number) => vi.setSystemTime(Date.now() + ms)
const searches = () => fake.requests.filter(r => r.path.endsWith('/search')).length
const gets = () => fake.requests.filter(r => r.method === 'GET' && /\/deals\/\d+$/.test(r.path)).length
/** Runs `run` with one fault set again after each use: the connector tries a read up to four times. */
async function whileFailing(fail: () => void, run: () => Promise<unknown>): Promise<void> {
  fail()
  const again = setInterval(fail, 5)
  try { await run() } finally { clearInterval(again); fake.faults.reset() }
}
const marks = () => db.prepare('SELECT object, through, read_at FROM plugin_read_marks WHERE company_id = ?').all(CO) as Json[]
const dealTitled = (l: Json, title: string) => l.records.find((r: Json) => r.title === title)
const makeOutside = async (dealname: string, extra: Record<string, string> = {}) => {
  const res = await fake.app.request('https://api.example/crm/v3/objects/deals', {
    method: 'POST', headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ properties: { dealname, pipeline: 'default', dealstage: 'qualifiedtobuy', amount: '5000', ...extra } }),
  })
  expect(res.status).toBe(201)
  return (await res.json() as Json).id as string
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  fake = createFakeHubSpot()
  fake.addKey(KEY)
  server = serve({
    fetch: async (req: Request, ...rest: unknown[]) => {
      const answer = await (fake.app.fetch as (...a: unknown[]) => Response | Promise<Response>)(req, ...rest)
      await answered.on?.(req.method, new URL(req.url).pathname)
      return answer
    }, port: 0, hostname: '127.0.0.1',
  })
  await new Promise(r => setTimeout(r, 50))
  kekDir = makeTempDir('acb-lr-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  shelfDir = makeTempDir('acb-lr-shelf-')
  putSampleHub(shelfDir)
  Object.assign(process.env, {
    BROKER_KEK_FILE: join(kekDir, 'kek'), PLUGINS_DIR: shelfDir, ACB_ALLOW_FAKE_UPSTREAMS: '1', ACB_FAKE_HUBSPOT_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  })
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {})
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const { Hono } = await import('hono')
  app = new Hono()
  app.route('/api/companies/:companyId', (await import('../../src/routes/records')).recordsRoute)
  app.route('/api/records-ai', (await import('../../src/routes/records-ai')).recordsAiRoute)
  await services.pluginShelf.load()
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'lr-owner', ts(), ts())
  ensureCompanyScope(db, CO)
  for (const [u, r] of [['lr-owner', 'owner'], ['lr-member', 'member'], ['lr-reader', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts(), ts())
  }
  // 営業部: lr-member reads it, lr-reader does not.
  db.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('lr-s', ?, '営業部', 'folder', ?)").run(CO, ts())
  db.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'lr-r1', 'lr-s', 'everyone', NULL, 0, 0, ?)").run(CO, ts())
  db.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'lr-r2', 'lr-s', 'user', 'lr-member', 1, 1, ?)").run(CO, ts())
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'x')
  const audience = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }
  key = (await services.keyBroker.create(owner, { service: 'hubspot', displayName: 'HubSpot', secret: KEY, audience })).value.keys[0].id
  await enableSampleSales(services.plugins, owner)
  expect((await services.plugins.install(owner, 'sample-hub', { version: '0.1.0', keyId: key })).ok).toBe(true)
  expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING(), acknowledgeAuto: ['next_step'] })).ok).toBe(true)
  expect((await services.plugins.setReadScope(owner, 'sample-hub', { userIds: ['lr-member'] })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: true })).ok).toBe(true)
})

afterAll(async () => {
  vi.useRealTimers()
  fake.close()
  await new Promise(r => server.close(() => r(null)))
  for (const d of [kekDir, shelfDir]) rmSync(d, { recursive: true, force: true })
  for (const k of ['BROKER_KEK_FILE', 'PLUGINS_DIR', 'ACB_ALLOW_FAKE_UPSTREAMS', 'ACB_FAKE_HUBSPOT_URL']) delete process.env[k]
})

describe('before the first import', () => {
  it('opening the list brings nothing in and says nothing: the first import stays the admin\'s press', async () => {
    const n = fake.requests.length
    expect(await list()).toEqual({ total: 0, records: [] })
    // Nor for someone who reads another record of the type already (one made in ACB).
    expect(services.pluginImport.listOnUse(owner, 'deal', { start: true, reads: true })).toBeNull()
    await readOver()
    expect(fake.requests.length).toBe(n)
    expect((await services.pluginImport.run(owner, 'sample-sales')).value.status).toBe('complete')
    expect(marks()).toEqual([{ object: 'deal', through: expect.any(String), read_at: expect.any(String) }])
  })
})

describe('someone opens the list (the practice CRM)', () => {
  // Each test starts with a list read a while ago.
  beforeEach(async () => { await readOver(); later(61 * MINUTE); await openAndRead(); later(6 * MINUTE) })
  afterEach(() => { fake.faults.reset() })

  it('an amount changed and a deal made outside since are there after one opening, which itself is answered at once', async () => {
    const title = '研修導入（株式会社サンプル）'
    fake.changeDealOutside('1000000001', { amount: '4321000' })
    await makeOutside('外で作った案件', { hubspot_owner_id: '75123001' })
    const release = fake.faults.holdRequests()
    const first = await list()
    expect(first.outside).toMatchObject({ name: 'HubSpot', state: 'reading', readAt: expect.any(String) })
    expect(amounts(first)[title]).not.toBe(4321000)
    release()
    await readOver()
    const then = await list()
    expect(amounts(then)).toMatchObject({ [title]: 4321000, 外で作った案件: 5000 })
    expect(then.outside.state).toBe('read')
    expect(then.outside.readAt > first.outside.readAt).toBe(true)
    // Through the import's own door: where the mapping puts it, and whose it is.
    const made = dealTitled(then, '外で作った案件')
    expect(made.fields.assignee).toBe('lr-member')
    expect(db.prepare('SELECT folder, path FROM records WHERE company_id = ? AND id = ?').get(CO, made.id)).toEqual({ folder: '営業部', path: null })
  })

  it('only what changed is read again; nothing at all within five minutes', async () => {
    fake.changeDealOutside('1000000002', { amount: '11' })
    const [s, g] = [searches(), gets()]
    await openAndRead()
    expect([searches() - s, gets() - g]).toEqual([1, 1])
    later(4 * MINUTE)
    fake.changeDealOutside('1000000002', { amount: '12' })
    const n = fake.requests.length
    expect((await openAndRead()).then.outside.state).toBe('read')
    expect(fake.requests.length).toBe(n)
  })

  it('many people opening at once share one read', async () => {
    const s = searches()
    await Promise.all([list(), list('lr-owner'), list(), list('lr-owner')])
    await readOver()
    expect(searches() - s).toBe(1)
  })

  it('someone who reads none of the records starts nothing and is told nothing, not even when it was read', async () => {
    const n = fake.requests.length
    expect(await list('lr-reader')).toEqual({ total: 0, records: [] })
    await readOver()
    expect(fake.requests.length).toBe(n)
    // While it is read for somebody else too.
    const release = fake.faults.holdRequests()
    await list()
    expect(await list('lr-reader')).toEqual({ total: 0, records: [] })
    release()
  })

  it('a search that finds nothing still reads for someone who reads the others', async () => {
    const l = await list('lr-member', { type: 'deal', text: 'どこにもない名前' })
    expect(l).toMatchObject({ total: 0, outside: { state: 'reading' } })
  })

  it('cut short halfway, the mark stays: the next opening brings what was left, not what was taken already', async () => {
    const mark = marks()[0].through
    for (const n of [3, 4, 5]) fake.changeDealOutside(`100000000${n}`, { amount: `${n}01` })
    // Newest first: 5 is read, then 4 cannot be for now (every try of it), so the read stops before 3.
    await whileFailing(() => fake.faults.failGetOfDeal('1000000004', 503), openAndRead)
    const cut = amounts(await list())
    expect([cut['eラーニング導入（架空ラーニング株式会社）'], cut['管理職研修（見本商事株式会社）'], cut['新人研修パッケージ（見本商事株式会社）']]).toEqual([501, 1800000, 2400000])
    expect(marks()[0].through).toBe(mark)
    later(6 * MINUTE)
    const g = gets()
    const then = amounts((await openAndRead()).then)
    expect([then['管理職研修（見本商事株式会社）'], then['新人研修パッケージ（見本商事株式会社）']]).toEqual([401, 301])
    expect(gets() - g).toBe(2)
    expect(marks()[0].through > mark).toBe(true)
  })

  it('an answer of "busy" stops the read quietly: the copy is still shown, told as not read, and not asked again for five minutes', async () => {
    const mark = marks()[0]
    fake.changeDealOutside('1000000006', { amount: '601' })
    fake.faults.failNext(20, 429)
    const { then } = await openAndRead()
    expect(then.outside).toMatchObject({ state: 'not-read', readAt: mark.read_at })
    expect(then.total).toBeGreaterThan(9)
    expect(marks()[0]).toEqual(mark)
    fake.faults.reset()
    const n = fake.requests.length
    later(2 * MINUTE)
    await openAndRead()
    expect(fake.requests.length).toBe(n)
    later(4 * MINUTE)
    expect(amounts((await openAndRead()).then)['AI活用ワークショップ（例示製作所）']).toBe(601)
  })

  it("a customer that could not be read for now holds the mark: the deal's link is not lost for good", async () => {
    const id = await makeOutside('つなぐ相手を読めなかった案件')
    fake.setDealCompaniesOutside(id, ['2000000005'])
    const mark = marks()[0].through
    await whileFailing(() => fake.faults.failGetOfCompany('2000000005', 503), openAndRead)
    expect(marks()[0].through).toBe(mark)
    later(6 * MINUTE)
    const { then } = await openAndRead()
    const made = dealTitled(then, 'つなぐ相手を読めなかった案件')
    expect(db.prepare("SELECT COUNT(*) AS n FROM record_links WHERE company_id = ? AND source_id = ? AND name = 'customer' AND target_id IS NOT NULL").get(CO, made.id).n).toBe(1)
  })

  it("the same in an admin's import, which goes on past it: the mark stays for the lists", async () => {
    const id = await makeOutside('取り込みで相手を読めなかった案件')
    fake.setDealCompaniesOutside(id, ['2000000005'])
    const mark = marks()[0]
    await whileFailing(() => fake.faults.failGetOfCompany('2000000005', 503), () => services.pluginImport.run(owner, 'sample-sales'))
    expect(marks()[0]).toEqual(mark)
  })

  it("a list read while a deal's create is on its way brings it in first: one record, with the member's entry and links, which the next read keeps", async () => {
    const member = { companyId: CO, userId: 'lr-member', role: 'member' }
    const customer = db.prepare("SELECT record_id AS id FROM plugin_external_links WHERE company_id = ? AND object = 'company' LIMIT 1").get(CO).id as string
    const prepared = await services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', null, 'create_deal', { title: '作成と重なった案件', fields: { stage: 'proposal', next_step: '提案' } })
    expect(prepared.ok, JSON.stringify(prepared)).toBe(true)
    let broughtIn = 0
    const dealsOf = () => db.prepare("SELECT id FROM records WHERE company_id = ? AND type = 'deal'").all(CO).length as number
    const before = dealsOf()
    answered.on = async (method, path) => {
      if (method !== 'POST' || !path.endsWith('/deals')) return
      answered.on = null
      // Someone corrects it there at once: the list's read brings that value.
      fake.changeDealOutside(fake.withOperationId(db.prepare("SELECT id FROM plugin_operations WHERE company_id = ? AND operation = 'create_deal'").get(CO).id)[0].id, { hs_next_step: '外ですぐ直した' })
      services.pluginImport.listOnUse(member, 'deal', { start: true, reads: true })
      await readOver()
      broughtIn = dealsOf() - before
    }
    const done = await services.pluginOperations.executeApproved(owner, { userId: 'lr-member', actorKind: 'human', conversationId: null }, prepared.value.payload, '確認した', undefined, undefined, undefined, () => ({ customer: [customer] }))
    expect(done, JSON.stringify(done)).toMatchObject({ ok: true, value: { kind: 'create', state: 'applied' } })
    expect([broughtIn, dealsOf() - before]).toEqual([1, 1])
    const { recordId, id } = done.value
    expect(dealTitled(await list(), '作成と重なった案件').fields.next_step).toBe('外ですぐ直した')
    expect(services.recordEngine.history(member, recordId).value.entries.find((e: Json) => e.receipt?.operationId === id)).toMatchObject({ actorId: 'lr-member', isDecision: true })
    const customers = () => db.prepare("SELECT target_id AS id FROM record_links WHERE company_id = ? AND source_id = ? AND name = 'customer'").all(CO, recordId).map((l: Json) => l.id)
    expect(customers()).toEqual([customer])
    // The outside holds no company on it: the next read leaves what the member's create said.
    later(6 * MINUTE)
    fake.changeDealOutside(fake.withOperationId(id)[0].id, { amount: '77' })
    expect(dealTitled((await openAndRead()).then, '作成と重なった案件').fields.amount).toBe(77)
    expect(customers()).toEqual([customer])
  })

  it('a change that reaches the search late is still found', async () => {
    fake.setSearchIndexDelay(3 * MINUTE)
    await makeOutside('遅れて探せるようになった案件')
    fake.setSearchIndexDelay(0)
    later(MINUTE)
    // Another change, seen at once, moves the mark past the late one's time.
    fake.changeDealOutside('1000000007', { amount: '701' })
    expect(dealTitled((await openAndRead()).then, '遅れて探せるようになった案件')).toBeUndefined()
    later(6 * MINUTE)
    expect(dealTitled((await openAndRead()).then, '遅れて探せるようになった案件')).toBeTruthy()
  })

  it('a deal opened by itself before the search names it: its customer, changed with it, still comes with the list', async () => {
    const { id } = dealTitled(await list(), '営業研修（テスト物産株式会社）')
    await readOver()
    later(6 * MINUTE)
    fake.setSearchIndexDelay(3 * MINUTE)
    fake.setDealCompaniesOutside('1000000008', ['2000000003'])
    fake.changeDealOutside('1000000008', { amount: '808' })
    fake.setSearchIndexDelay(0)
    later(MINUTE)
    fake.changeDealOutside('1000000007', { amount: '707' })
    await openAndRead()
    await services.pluginImport.refreshOnUse({ companyId: CO, userId: 'lr-member', role: 'member' }, id, { waitMs: 10_000 })
    const customers = () => db.prepare(`SELECT e.external_id AS id FROM record_links l JOIN plugin_external_links e ON e.company_id = l.company_id AND e.record_id = l.target_id
      WHERE l.company_id = ? AND l.source_id = ? AND l.name = 'customer'`).all(CO, id).map((r: Json) => r.id)
    expect([amounts(await list())['営業研修（テスト物産株式会社）'], customers()]).toEqual([808, [expect.not.stringMatching('2000000003')]])
    await readOver()
    later(6 * MINUTE)
    await openAndRead()
    expect(customers()).toEqual(['2000000003'])
    // Read whole once, it is not asked for again while the reads still go over that time.
    later(6 * MINUTE)
    const g = gets()
    await openAndRead()
    expect(gets() - g).toBe(0)
  })

  it("ACB's clock set back: a mark from the future is not fresh for ever", async () => {
    db.prepare('UPDATE plugin_read_marks SET read_at = ? WHERE company_id = ?').run(new Date(Date.now() + 86_400_000).toISOString(), CO)
    fake.changeDealOutside('1000000008', { amount: '801' })
    expect(amounts((await openAndRead()).then)['営業研修（テスト物産株式会社）']).toBe(801)
  })

  it("a reading older than what the record already holds never goes over it (ACB's own write went out meanwhile)", async () => {
    const id = dealTitled(await list(), '新人研修パッケージ（見本商事株式会社）').id
    await readOver()
    later(6 * MINUTE)
    fake.changeDealOutside('1000000003', { amount: '302' })
    // As after ACB's write: the record holds its value, and the outside's time of it, later than what the search answers.
    db.prepare("UPDATE record_state SET fields = json_set(fields, '$.amount', 999) WHERE company_id = ? AND record_id = ?").run(CO, id)
    db.prepare('UPDATE plugin_external_links SET external_updated_at = ? WHERE company_id = ? AND record_id = ?').run(new Date(Date.now() + MINUTE).toISOString(), CO, id)
    expect(dealTitled((await openAndRead()).then, '新人研修パッケージ（見本商事株式会社）').fields.amount).toBe(999)
  })

  it('the plugin turned off: nothing is asked outside, and the list says so', async () => {
    expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: false })).ok).toBe(true)
    try {
      const n = fake.requests.length
      expect((await openAndRead()).then.outside.state).toBe('not-read')
      expect(fake.requests.length).toBe(n)
    } finally {
      expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: true })).ok).toBe(true)
    }
  })

  it("an admin's import goes first: a read under way stops for it", async () => {
    for (const n of [1, 2]) fake.changeDealOutside(`100000000${n}`, { hs_next_step: '取り込みに譲る' })
    const from = fake.requests.length
    const release = fake.faults.holdRequests()
    await list()
    const run = services.pluginImport.run(owner, 'sample-sales')
    await new Promise(r => setTimeout(r, 50))
    release()
    expect(await run).toMatchObject({ ok: true, value: { status: 'complete' } })
    // The read, held at its first request, asked for nothing after it: the one search is the import's.
    expect(fake.requests.slice(from).filter(r => r.path.endsWith('/deals/search')).length).toBe(1)
    expect((await list()).outside.state).toBe('read')
  })

  it('more changed than one read may take (`max`): the next openings go on with the rest', async () => {
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING(2), acknowledgeAuto: ['next_step'] })).ok).toBe(true)
    try {
      for (const n of [1, 2, 4, 5, 6]) fake.changeDealOutside(`100000000${n}`, { hs_next_step: 'まとめて直した' })
      const mark = marks()[0].through
      const changed = (l: Json) => l.records.filter((r: Json) => r.fields.next_step === 'まとめて直した').length
      expect(changed((await openAndRead()).then)).toBe(2)
      expect(marks()[0].through).toBe(mark)
      later(6 * MINUTE)
      expect(changed((await openAndRead()).then)).toBe(4)
      later(6 * MINUTE)
      expect(changed((await openAndRead()).then)).toBe(5)
      expect(marks()[0].through > mark).toBe(true)
    } finally {
      expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING(), acknowledgeAuto: ['next_step'] })).ok).toBe(true)
    }
  })

  it('not let in outside (403): told as not read and the mark stays, while the other changes come; asked again no sooner than an hour on, it comes once the key is let in', async () => {
    const title = '鍵の許可がない間の案件'
    const id = await makeOutside(title)
    fake.setDealCompaniesOutside(id, ['2000000005'])
    const mark = marks()[0]
    const linked = (l: Json) => db.prepare("SELECT COUNT(*) AS n FROM record_links WHERE company_id = ? AND source_id = ? AND name = 'customer' AND target_id IS NOT NULL").get(CO, dealTitled(l, title).id).n
    // No deal at all could be read.
    await whileFailing(() => fake.faults.failGetOfDeal(id, 403), openAndRead)
    const none = await list()
    expect([none.outside.state, dealTitled(none, title), marks()[0]]).toEqual(['not-read', undefined, mark])
    // The deals are read, no customer is: the deals come, that one without its customer for now.
    later(61 * MINUTE)
    db.prepare("DELETE FROM plugin_external_links WHERE company_id = ? AND object = 'company' AND external_id = '2000000005'").run(CO)
    fake.changeDealOutside('1000000001', { amount: '110' })
    fake.setDealCompaniesOutside('1000000001', [])
    await whileFailing(() => fake.faults.failGetOfCompany('2000000005', 403), openAndRead)
    const half = await list()
    expect([half.outside.state, linked(half), marks()[0], amounts(half)['研修導入（株式会社サンプル）']]).toEqual(['not-read', 0, mark, 110])
    const n = fake.requests.length
    for (let i = 0; i < 5; i++) { later(11 * MINUTE); await openAndRead() }
    expect(fake.requests.length).toBe(n)
    later(6 * MINUTE)
    const { then } = await openAndRead()
    expect([then.outside.state, linked(then), marks()[0].through > mark.through]).toEqual(['read', 1, true])
  })

  it.each([
    ['another key put in its place', async () => { expect((await services.keyBroker.replaceSecret(owner, key, { secret: KEY })).ok).toBe(true) }],
    ["an admin's import", async () => { expect((await services.pluginImport.run(owner, 'sample-sales')).ok).toBe(true); later(6 * MINUTE) }],
  ])('not let in outside: an hour without asking, which %s ends at once', async (_what, end) => {
    fake.changeDealOutside('1000000001', { amount: '333' })
    await whileFailing(() => fake.faults.failGetOfDeal('1000000001', 401), openAndRead)
    later(50 * MINUTE)
    const n = searches()
    await openAndRead()
    expect([searches(), (await list()).outside.state]).toEqual([n, 'not-read'])
    await end()
    const before = searches()
    const { then } = await openAndRead()
    expect([searches() > before, then.outside.state, amounts(then)['研修導入（株式会社サンプル）']]).toEqual([true, 'read', 333])
  })

  it('one deal kept from the key for good, among others that are read, does not hold up the list', async () => {
    const mark = marks()[0].through
    fake.changeDealOutside('1000000001', { amount: '111' })
    fake.changeDealOutside('1000000002', { amount: '222' })
    await whileFailing(() => fake.faults.failGetOfDeal('1000000002', 403), openAndRead)
    const l = await list()
    expect([l.outside.state, amounts(l)['研修導入（株式会社サンプル）'], marks()[0].through > mark]).toEqual(['read', 111, true])
  })

  it('a deal whose customer is kept from the key for good, among others that are read, is not read again each time', async () => {
    const mark = marks()[0].through
    fake.setDealCompaniesOutside('1000000002', ['2000000005'])
    fake.setDealCompaniesOutside('1000000003', ['2000000001'])
    for (const n of [2, 3]) fake.changeDealOutside(`100000000${n}`, { amount: '223' })
    await whileFailing(() => fake.faults.failGetOfCompany('2000000005', 403), openAndRead)
    expect([(await list()).outside.state, marks()[0].through > mark]).toEqual(['read', true])
    later(6 * MINUTE)
    const g = gets()
    await openAndRead()
    expect(gets() - g).toBe(0)
  })

  it('a deal gone between the search and its reading (404) holds nothing up', async () => {
    fake.changeDealOutside('1000000001', { amount: '112' })
    const mark = marks()[0].through
    await whileFailing(() => fake.faults.failGetOfDeal('1000000001', 404), openAndRead)
    expect([(await list()).outside.state, marks()[0].through > mark]).toEqual(['read', true])
  })

  it('the key itself turned away (401) stops the read at once: not read, the mark stays', async () => {
    for (const n of [1, 2]) fake.changeDealOutside(`100000000${n}`, { amount: '113' })
    const mark = marks()[0]
    const g = gets()
    await whileFailing(() => fake.faults.failGetOfDeal('1000000002', 401), openAndRead)
    expect([(await list()).outside.state, marks()[0], gets() - g]).toEqual(['not-read', mark, 1])
  })

  it('changes that reach the search late, more than one read may take: none is passed over by the mark moving on with a newer one', async () => {
    fake.setSearchIndexDelay(3 * MINUTE)
    for (const n of [1, 2, 3]) await makeOutside(`遅れて届いた案件 ${n}`, { hs_next_step: '遅れて届いた' })
    fake.setSearchIndexDelay(0)
    later(MINUTE)
    fake.changeDealOutside('1000000007', { amount: '702' })
    await openAndRead()
    later(11 * MINUTE)
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING(2), acknowledgeAuto: ['next_step'] })).ok).toBe(true)
    try {
      fake.changeDealOutside('1000000008', { amount: '802' })
      const late = (l: Json) => l.records.filter((r: Json) => r.fields.next_step === '遅れて届いた').length
      expect(late((await openAndRead()).then)).toBe(1)
      later(6 * MINUTE)
      expect(late((await openAndRead()).then)).toBe(3)
    } finally {
      expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING(), acknowledgeAuto: ['next_step'] })).ok).toBe(true)
    }
  })

  it('fifty deals newly in charge of one person, brought in by one read: their notices hold none by default, as after an import', async () => {
    const noticesOf = () => services.notifications.list({ companyId: CO, userId: 'lr-member', role: 'member' }).value.items as Json[]
    const written = () => db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE company_id = ? AND user_id = 'lr-member' AND kind = 'others'").get(CO).n as number
    // The admin's imports before told of their deals in the same way.
    expect([written() > 0, noticesOf()]).toEqual([true, []])
    const before = written()
    for (let i = 0; i < 50; i++) await makeOutside(`休みの間の案件 ${i}`, { hubspot_owner_id: '75123001' })
    later(1_000)
    // More than ten seconds' worth of reads: the clock goes on meanwhile, as the connector's pace waits on it.
    const clock = setInterval(() => later(1_000), 20)
    try { await openAndRead() } finally { clearInterval(clock) }
    expect(written() - before).toBe(50)
    expect(noticesOf()).toEqual([])
  })

  it('the AI in a consultation waits a little and answers with the change; a run nobody is there for starts nothing', async () => {
    fake.changeDealOutside('1000000009', { amount: '901' })
    const token = (await call({ user: 'lr-member', path: `/api/companies/${CO}/me/record-tokens`, body: { conversationId: 'conv-lr', agent: 'claude-code', scope: 'read' } }))
    expect(token.status).toBe(201)
    const ask = async () => (await call({ token: token.body.data.token, path: '/api/records-ai/query', body: { type: 'deal', limit: 100 } })).body.data
    const got = await ask()
    expect(amounts(got)['リーダー研修（例示製作所）']).toBe(901)
    expect(got.outside).toMatchObject({ name: 'HubSpot', state: 'read' })
    later(6 * MINUTE)
    const n = fake.requests.length
    expect(services.pluginImport.listOnUse({ companyId: CO, userId: 'lr-member', role: 'member' }, 'deal', { start: false, reads: true })).toMatchObject({ state: 'read' })
    await readOver()
    expect(fake.requests.length).toBe(n)
  })
})

/**
 * Another subject: a help desk with its own words — tickets under `rows`, `changed` in seconds with an offset, a page
 * number — read through the import service itself. Nothing in the read of lists knows either system.
 */
describe('a help desk of another shape', () => {
  interface Ticket { no: string; subject: string; prio: string; changed: string; agent?: string; slot?: string; queue?: string; /** Merged there: asked for, this one answers. */ into?: string }
  let inUse = true
  /** Asked for by its id, this one answers 503. */
  let down: string | null = null
  let tickets: Ticket[]
  let sent: ConnectorCall[]
  let imports: Json
  /** A server started again: the same database, nothing remembered. */
  let startAgain: () => void
  let onSearch: ((page: number) => void) | null
  const DESK_CO = 'lr-desk'
  const member = { companyId: DESK_CO, userId: 'lr-desk-owner', role: 'owner' as const }
  const plugin = {
    pluginId: 'desk-support', version: '1.0.0', connectorId: 'desk', connectorVersion: '1.0.0', connectionId: 'c-desk', accountId: '-', keyId: null, mappingVersion: 1, fingerprint: 'f', businessFingerprint: 'f',
    manifest: { label: '見本のヘルプデスク', service: 'desk', accountInfo: null, objects: { ticket: { recordType: 'ticket', endpoints: { get: { method: 'GET', path: '/t/{id}' }, search: { method: 'POST', path: '/t/query' } } } }, operations: {} },
    types: {} as Json,
    mapping: { objects: { ticket: { visibleToFolder: null, import: { pipelines: [], updatedWithinDays: null, max: 500 }, fields: { title: { from: 'subject', write: false, values: null, people: null }, priority: { from: 'prio', write: false, values: { P1: 'high', P2: 'normal' }, people: null }, assignee: { from: 'agent', write: false, values: null, people: 'agents' }, slot: { from: 'slot', write: false, values: null, people: null } }, links: {} } }, people: { agents: { A7: 'lr-desk-owner' } }, policy: {}, approvalBy: {}, closingStages: [] },
  }
  const wire = {
    lastModified: 'changed', pipeline: 'queue',
    objectOf: (b: Json) => (b?.no ? { id: b.no, properties: { subject: b.subject, prio: b.prio, changed: b.changed, ...(b.agent ? { agent: b.agent } : {}), ...(b.slot ? { slot: b.slot } : {}), queue: b.queue ?? 'main' }, associations: {} } : null),
    getQuery: () => ({}),
    searchBody: (s: WireSearch) => ({ since: s.anyOf[0]?.find((f: WireFilter) => f.is === 'at-least'), size: 2, page: Number(s.after ?? 0) }),
    searchPage: (b: Json) => ({ items: b.rows, next: b.next, total: null }),
  } as unknown as ConnectorWire
  const connector = {
    async call(_c: string, _p: unknown, call: ConnectorCall) {
      sent.push(call)
      if (call.endpoint === 'get') {
        if (call.id === down) return { ok: false, kind: 'unavailable', reason: 'unavailable', status: 503 }
        const asked = tickets.find(t => t.no === call.id)
        const one = asked?.into ? tickets.find(t => t.no === asked.into) : asked
        return one ? { ok: true, status: 200, body: one } : { ok: false, kind: 'refused', reason: 'refused', status: 404 }
      }
      const { since, size, page } = call.body as Json
      onSearch?.(page)
      const all = tickets.filter(t => !since || Date.parse(t.changed) >= Number(since.value)).sort((a, b) => Date.parse(b.changed) - Date.parse(a.changed))
      const rows = all.slice(page * size, (page + 1) * size)
      return { ok: true, status: 200, body: { rows, next: all.length > (page + 1) * size ? String(page + 1) : null } }
    },
  }
  const at = (msAgo: number) => new Date(Date.now() - msAgo).toISOString().replace('Z', '+00:00')
  const titles = () => (db.prepare("SELECT s.fields, r.id FROM records r JOIN record_state s ON s.company_id = r.company_id AND s.record_id = r.id WHERE r.company_id = ? AND r.type = 'ticket'").all(DESK_CO) as Json[]).map(r => JSON.parse(r.fields).priority).sort()
  const open = async () => {
    const told = imports.listOnUse(member, 'ticket', { start: true, reads: true })
    await imports.listRead(DESK_CO, 30_000)
    return told
  }

  beforeAll(async () => {
    const { createPluginImportService } = await import('../../src/services/plugins/plugin-import')
    const { storeBusinessTypes } = await import('../../src/services/plugins/plugin-service-common')
    const { createExternalRecordWriter } = await import('../../src/services/record-engine/external-writer')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
    const { systemClock, randomIds } = await import('../../src/adapters/system')
    const { parseTypeFile } = await import('../../../shared/core/record-types')
    const { readFileSync } = await import('fs')
    const { PLUGIN_FIXTURES } = await import('../helpers/plugin-packages')
    db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(DESK_CO, DESK_CO, DESK_CO, 'lr-desk-owner', ts(), ts())
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('m-desk', 'lr-desk-owner', DESK_CO, 'owner', ts(), ts())
    db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(DESK_CO, ts(), 'x')
    for (const [id, service] of [['desk-support', ''], ['desk', 'desk']]) {
      db.prepare('INSERT INTO plugin_installs (company_id, plugin_id, version, fingerprint, service, connection_id, enabled, key_id, mapping_version, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 1, ?, ?)')
        .run(DESK_CO, id, '1.0.0', 'f', service, 'c-desk' + (service ? '' : '-own'), null, ts(), 'x')
    }
    // The fixture's type, as a 仕事 somebody is in charge of.
    const parsed = parseTypeFile('ticket', readFileSync(join(PLUGIN_FIXTURES, 'sample-support/types/ticket.md'), 'utf8')
      .replace('storage: server\n', 'implements: [work]\nstorage: server\nunique:\n  one_slot: { fields: [slot] }\n').replace('fields:\n', `fields:\n${['assignee: 担当, person', 'requested_by: 頼んだ人, person', 'next_actor: 次の人, person', 'waiting_on: 待っている物, text', 'due: 期限, date', 'slot: 枠, text']
        .map(f => f.replace(/^(\w+): (.*), (\w+)$/, '  $1: { label: $2, kind: $3, source: server }\n')).join('')}`), { rules: true })
    if (!parsed.ok) throw new Error(JSON.stringify(parsed))
    plugin.types = { ticket: parsed.definition }
    const companyData = sqliteCompanyData(db)
    const transactions = sqliteTransactions(db)
    transactions.run(() => storeBusinessTypes(companyData, DESK_CO, 'desk-support', plugin.types, ts()))
    const base = { companyData, transactions, clock: systemClock, ids: randomIds, roleOf: () => 'owner' as const }
    startAgain = () => { imports = createPluginImportService({
      ...base, wire, connector: connector as Json, readsSome: () => true, keyStamp: () => null, tellTogether: services.notifications.tellTogether,
      plugins: {
        active: async () => (inUse ? { ok: true, plugin } : { ok: false, value: { ok: false, status: 409, body: { error: 'off' } } }), outsideWordsFor: () => ({}),
        listSource: (_c: string, type: string) => (type === 'ticket' && inUse ? { pluginId: 'desk-support', name: '見本のヘルプデスク', connectionId: 'c-desk', accountId: '-', keyId: null, searched: ['ticket'], ofType: ['ticket'] } : null),
      } as Json,
      writer: createExternalRecordWriter({ ...base, isMember: () => true, notify: (co: string, to: string[], change: Json) => services.notifications.recordChange(co, to, change) } as Json),
    }) }
    startAgain()
  })
  beforeEach(() => {
    sent = []
    onSearch = null
  })

  it('its own names, times and pages: what changed since the last read is brought in, page by page', async () => {
    tickets = [['1', 40], ['2', 30], ['3', 25]].map(([no, min]) => ({ no: String(no), subject: `問い合わせ ${no}`, prio: 'P2', changed: at((min as number) * MINUTE) }))
    expect((await imports.run(member, 'desk-support')).value.status).toBe('complete')
    expect(titles()).toEqual(['normal', 'normal', 'normal'])
    later(6 * MINUTE)
    tickets[0] = { ...tickets[0], prio: 'P1', changed: at(MINUTE) }
    tickets.push({ no: '4', subject: '問い合わせ 4', prio: 'P1', changed: at(MINUTE) })
    sent = []
    expect(await open()).toMatchObject({ name: '見本のヘルプデスク', state: 'reading' })
    expect(titles()).toEqual(['high', 'high', 'normal', 'normal'])
    expect(sent.every(c => c.endpoint === 'search' && c.behind === true)).toBe(true)
  })

  it('a ticket that moves to the first page while a later page is read is found by the next read, however long this one took', async () => {
    later(20 * MINUTE)
    for (const [i, t] of tickets.entries()) t.changed = at((5 - i) * MINUTE)
    // Ticket 1 is on the last page; once the first is read it changes, as the read goes on.
    onSearch = page => { if (page === 1) { tickets[0] = { ...tickets[0], prio: 'P2', changed: at(0) }; later(4 * MINUTE) } }
    await open()
    onSearch = null
    expect(titles()).toEqual(['high', 'high', 'normal', 'normal'])
    later(30 * MINUTE)
    await open()
    expect(titles()).toEqual(['high', 'normal', 'normal', 'normal'])
  })

  it('one ticket dated years ahead does not hide the changes after it', async () => {
    later(6 * MINUTE)
    tickets[1] = { ...tickets[1], changed: '2099-01-01T00:00:00+00:00' }
    await open()
    later(30 * MINUTE)
    tickets[2] = { ...tickets[2], prio: 'P1', changed: at(MINUTE) }
    await open()
    expect(titles()).toEqual(['high', 'high', 'normal', 'normal'])
  })

  it('four or more newly one person\'s turn, brought in by the read behind a list: one message outside ACB, not one each', async () => {
    later(30 * MINUTE)
    messages.length = 0
    for (const n of ['11', '12', '13', '14', '15']) tickets.push({ no: n, subject: `問い合わせ ${n}`, prio: 'P2', changed: at(MINUTE), agent: 'A7' })
    await open()
    await vi.waitFor(() => expect(messages.length).toBeGreaterThan(0))
    expect(messages).toEqual([{ to: 'lr-desk-owner', text: expect.stringContaining('あなたの番になったものが 5 件あります。') }])
  })

  describe('a ticket that takes the slot of another one', () => {
    const slots = () => Object.fromEntries((db.prepare("SELECT s.fields, l.external_id AS no FROM record_state s JOIN plugin_external_links l ON l.company_id = s.company_id AND l.record_id = s.record_id WHERE s.company_id = ?").all(DESK_CO) as Json[])
      .map(r => [r.no, JSON.parse(r.fields).slot]).filter(([, slot]) => slot))
    const leftOut = () => JSON.parse(db.prepare('SELECT left_out FROM plugin_read_marks WHERE company_id = ?').get(DESK_CO).left_out)
    const asked = () => sent.filter(c => c.endpoint === 'get').map(c => c.id)
    const change = (no: string, to: Partial<Ticket>) => { const t = tickets.find(x => x.no === no) as Ticket; Object.assign(t, to, { changed: at(0) }) }
    beforeEach(async () => {
      later(61 * MINUTE)
      tickets = [{ no: '21', subject: '先の人', prio: 'P2', slot: 'A', changed: at(MINUTE) }]
      expect((await imports.run(member, 'desk-support')).value.status).toBe('complete')
      later(61 * MINUTE)
      tickets.push({ no: '22', subject: '重なった人', prio: 'P2', slot: 'A', changed: at(2 * MINUTE) }, { no: '23', subject: 'ほかの人', prio: 'P2', slot: 'C', changed: at(MINUTE) })
      await open()
      expect(slots()).toEqual({ 21: 'A', 23: 'C' })
      expect(leftOut()).toEqual(['22'])
      sent = []
    })
    afterEach(() => { db.prepare("DELETE FROM plugin_read_marks WHERE company_id = ?").run(DESK_CO); db.prepare('DELETE FROM plugin_external_links WHERE company_id = ?').run(DESK_CO); db.prepare("DELETE FROM record_unique_keys WHERE company_id = ?").run(DESK_CO); startAgain() })

    it('comes in once the slot is free, though nothing of it changed outside — also after the server started again', async () => {
      later(61 * MINUTE)
      change('21', { slot: 'B' })
      startAgain()
      await open()
      expect(slots()).toEqual({ 21: 'B', 22: 'A', 23: 'C' })
      expect(leftOut()).toEqual([])
      later(61 * MINUTE)
      sent = []
      await open()
      expect(asked()).toEqual([])
    })

    it('while it stays so: asked for once an hour at most, and the others come as ever', async () => {
      for (let i = 0; i < 10; i++) {
        later(6 * MINUTE)
        change('23', { slot: `C${i}` })
        await open()
        expect(slots()).toEqual({ 21: 'A', 23: `C${i}` })
      }
      expect(asked()).toEqual(['22'])
      expect(leftOut()).toEqual(['22'])
    })

    it("an admin's import that takes it, or finds one more, says so to the lists", async () => {
      change('21', { slot: 'B' })
      later(MINUTE)
      // Newest first: 21 gives its slot up before 22 is taken; 24 asks for the one of 23.
      tickets.push({ no: '24', subject: 'もう一人', prio: 'P2', slot: 'C', changed: at(90 * MINUTE) })
      expect((await imports.run(member, 'desk-support')).value.status).toBe('complete')
      expect(slots()).toEqual({ 21: 'B', 22: 'A', 23: 'C' })
      expect(leftOut()).toEqual(['24'])
    })

    it('more than fifty of them: the fifty newest are kept', async () => {
      later(MINUTE)
      tickets.push(...Array.from({ length: 60 }, (_, i) => ({ no: `${100 + i}`, subject: '重なった人', prio: 'P2', slot: 'A', changed: at((60 - i) * 1000) })))
      await open()
      later(6 * MINUTE)
      tickets.push({ no: '200', subject: '重なった人', prio: 'P2', slot: 'A', changed: at(0) })
      await open()
      expect(leftOut()).toEqual([...Array.from({ length: 49 }, (_, i) => `${111 + i}`), '200'])
    })

    it('one that cannot be read for now does not keep those behind it waiting', async () => {
      tickets.push({ no: '24', subject: 'もう一人', prio: 'P2', slot: 'C', changed: at(0) })
      later(6 * MINUTE)
      await open()
      expect(leftOut()).toEqual(['22', '24'])
      down = '22'
      try {
        for (let i = 0; i < 3; i++) { later(61 * MINUTE); if (i === 1) change('23', { slot: 'D' }); await open() }
        expect([slots()[24], leftOut()]).toEqual(['C', ['22']])
      } finally { down = null }
    })

    it('while the business is off nothing is asked for and it stays remembered; on again, it comes in', async () => {
      change('21', { slot: 'B' })
      inUse = false
      try {
        later(61 * MINUTE)
        await open()
        expect([asked(), leftOut()]).toEqual([[], ['22']])
      } finally { inUse = true }
      later(61 * MINUTE)
      await open()
      expect([slots()[22], leftOut()]).toEqual(['A', []])
    })

    it.each([
      ['gone outside', () => { tickets = tickets.filter(t => t.no !== '22') }],
      ['merged into another one there', () => { (tickets.find(t => t.no === '22') as Ticket).into = '23' }],
      ['moved to where this business does not read', () => { (plugin.mapping.objects.ticket.import as Json).pipelines = ['main']; (tickets.find(t => t.no === '22') as Ticket).queue = 'other' }],
    ])('%s: not asked for any more', async (_what, happen) => {
      later(61 * MINUTE)
      happen()
      try {
        await open()
        expect([asked(), leftOut()]).toEqual([['22'], []])
      } finally { plugin.mapping.objects.ticket.import.pipelines = [] }
    })
  })
})
