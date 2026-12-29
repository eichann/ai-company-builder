/**
 * A business plugin's step started by what arrives from outside (`when: { outside }`), from the signed delivery to the run
 * on its person's PC — the composition's own wiring, with two businesses that have nothing in common (an order to ship, a
 * room booking that moved): everything between them is the declaration in their fixture folders, no code.
 *
 * Guards (each mutation-checked):
 * - the one open record holding the outside's number starts it, for its assignee; none waits a day; several never start and
 *   only someone reading all of them is told; no assignee waits;
 * - what happened before the business was in, or a day ago, or before a later one, is never begun; one start per arrival;
 * - its run reads its own record and what arrived, nothing else of the company's, and writes what its step declares; it
 *   stops — call, renew, and inside a write — once the assignee changed, the record closed or a later one arrived;
 * - on a record that is its person's alone (one that opened by itself), whatever the run makes is theirs alone too, by every
 *   door that makes something, or is not made;
 * - the list asks its records once however many wait, and nothing when none may begin;
 * - the kept events are not touched, and what stopped is counted without a number or a name.
 */
import { SCAN_CAP } from '../../src/services/records'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, cpSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { createHmac, randomBytes } from 'crypto'
import { join } from 'path'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { ASKED, SO_FAR, stepAsks } from '../helpers/step-asks'
import { STEP_ARRIVALS_PER_DAY } from '../../src/services/plugins/step-arrivals'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })

const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

/** The Skills a company's set watch takes over (skill → job), beside the real ones. */
const takenOver = vi.hoisted(() => new Map<string, string>())
vi.mock('../../src/services/job-set-watch', async importOriginal => {
  const real = await importOriginal<typeof import('../../src/services/job-set-watch')>()
  return { ...real, skillsTakenBySetWatches: (h: never) => new Map([...real.skillsTakenBySetWatches(h), ...takenOver]) }
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'sa-co'
const FIXTURES = join(__dirname, '../fixtures/plugins-arrivals')
const owner = { companyId: CO, userId: 'sa-owner', role: 'owner' }
const mika = { companyId: CO, userId: 'sa-mika', role: 'member' }
const ren = { companyId: CO, userId: 'sa-ren', role: 'member' }
const HOUR = 3_600_000
const START = Date.UTC(2026, 11, 1, 1, 0, 0)

/** The two businesses: what differs is only what their declarations say. */
const ORDER = { connector: 'arrivals-shop', business: 'arrivals-shipping', step: 'prepare_parcel', type: 'parcel', field: 'order_no', event: 'order_placed', extra: { items: 3, gift: true } }
const BOOKING = { connector: 'arrivals-rooms', business: 'arrivals-events', step: 'recheck_plan', type: 'gathering', field: 'booking_ref', event: 'booking_moved', extra: { change: 'room', starts_on: '2026-12-20' } }
type Case = typeof ORDER | typeof BOOKING

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any, db: any, app: any
let kekDir: string, shelfDir: string
/** A business whose step starts by the other kind (step-settled.test.ts). */
const SETTLED = 'settled-opening'
const endpoints: Record<string, { id: string; secret: string }> = {}
let n = 0

const ts = () => new Date().toISOString()
const at = (ms: number) => vi.setSystemTime(ms)
async function call(user: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  currentUser.id = user
  const res = await app.request(path, { method, headers: { 'Content-Type': 'application/json', ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const co = (path: string) => `/api/companies/${CO}${path}`

/** The outside tells us, signed, as it would. */
async function deliver(x: Case, number: string, over: { occurredAt?: string } = {}): Promise<string> {
  const id = `evt_${++n}`
  const body = JSON.stringify({ id, version: 1, type: x.event, occurred_at: over.occurredAt ?? ts(), data: { [x.field]: number, ...x.extra } })
  const timestamp = String(Math.floor(Date.now() / 1000))
  const signature = `v1,${createHmac('sha256', Buffer.from(endpoints[x.connector].secret.slice('whsec_'.length), 'base64')).update(`${id}.${timestamp}.${body}`, 'utf8').digest('base64')}`
  const res = await app.request(`/api/webhooks/${endpoints[x.connector].id}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': signature }, body })
  expect(res.status, await res.text()).toBeLessThan(300)
  return id
}
async function record(x: Case, number: string | null, assignee: string | null, more: Json = {}): Promise<string> {
  const made = await services.recordEngine.create(owner, { kind: 'human' }, { type: x.type, title: `見本 ${++n}`, fields: { ...(number ? { [x.field]: number } : {}), ...(assignee ? { assignee } : {}) }, ...more })
  expect(made.ok, JSON.stringify(made)).toBe(true)
  return made.value.record.id
}
const setField = (recordId: string, name: string, value: string) =>
  db.prepare(`UPDATE record_state SET fields = json_set(fields, '$.${name}', ?), version = version + 1 WHERE company_id = ? AND record_id = ?`).run(value, CO, recordId)
const sweep = () => services.stepArrivals.sweep(CO) as number
const rows = () => db.prepare('SELECT * FROM step_arrivals WHERE company_id = ? ORDER BY rowid').all(CO) as Json[]
const last = () => rows().at(-1)
const turns = async (user = mika.userId) => (await call(user, 'GET', co('/me/plugin-step-turns'))).body.data.arrivals as Json[]
const claim = (user: string, arrivalId: string, key = 'one') => call(user, 'POST', co('/step-arrival-claims'), { arrivalId, deviceId: `device-sa-${key}-0001`, conversationId: `conv-sa-${user}-${arrivalId}` })
/** Arrived, looked at, taken: the run and its AI's token. */
async function begun(x: Case, number = `N-${++n}`, on?: string) {
  const recordId = on ?? await record(x, number, mika.userId)
  await deliver(x, number)
  sweep()
  const arrivalId = last().id as string
  const claimed = await claim(mika.userId, arrivalId)
  expect(claimed.status, JSON.stringify(claimed.body)).toBe(201)
  const run = claimed.body.data.run
  const token = await call(mika.userId, 'POST', co('/me/record-tokens'), { conversationId: `conv-sa-${mika.userId}-${arrivalId}`, agent: 'claude-code', scope: 'act', run: { id: run.id, generation: run.generation } })
  expect(token.status, JSON.stringify(token.body)).toBe(201)
  const ai = (method: string, path: string, body?: unknown) => call('nobody', method, `/api/records-ai${path}`, body, { Authorization: `Bearer ${token.body.data.token}`, 'Idempotency-Key': `sa-${++n}` })
  return { recordId, arrivalId, number, run, step: claimed.body.data.step, ai }
}
const finish = (b: Json) => call(mika.userId, 'POST', co(`/ai-runs/${b.run.id}/finish`), { generation: b.run.generation, outcome: 'done' })
const versionOf = (id: string) => (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).version
const contentsOf = (id: string) => (JSON.parse((db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).fields) as Json).contents
async function byHand(id: string, action: string, args: Json) {
  const by = await services.recordEngine.act(mika, { kind: 'human' }, id, action, { expectedVersion: versionOf(id), args })
  expect(by.ok, JSON.stringify(by)).toBe(true)
}
const noticesOf = (user: string) => (db.prepare("SELECT dedupe_key FROM notifications WHERE company_id = ? AND user_id = ? AND kind = 'step_not_started'").all(CO, user) as Json[]).map(r => r.dedupe_key as string)

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: START - 2 * HOUR })
  kekDir = makeTempDir('acb-sa-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  shelfDir = makeTempDir('acb-sa-shelf-')
  for (const id of readdirSync(FIXTURES)) cpSync(join(FIXTURES, id), join(shelfDir, `${id}@1.0.0`), { recursive: true })
  cpSync(join(FIXTURES, '../plugins-settled', SETTLED), join(shelfDir, `${SETTLED}@1.0.0`), { recursive: true })
  Object.assign(process.env, { BROKER_KEK_FILE: join(kekDir, 'kek'), PLUGINS_DIR: shelfDir,
    // The events list is asked of nobody: a port of this machine nothing listens on.
    ACB_ALLOW_FAKE_UPSTREAMS: '1', ACB_FAKE_PORTAL_URL: 'http://127.0.0.1:9', ACB_FAKE_PORTAL_HOST: `${BOOKING.connector}.example`, ACB_FAKE_PORTAL_SERVICE: BOOKING.connector })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  app = (await import('../../src/app')).app
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded.sort(), JSON.stringify(loaded.refused)).toEqual([...readdirSync(FIXTURES), SETTLED].map(id => `${id}@1.0.0`).sort())

  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, owner.userId, ts(), ts())
  ensureCompanyScope(db, CO)
  for (const m of [owner, mika, ren]) db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, CO, m.role, ts(), ts())
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('sa-co2', 'sa-co2', 'sa-co2', ren.userId, ts(), ts())
  ensureCompanyScope(db, 'sa-co2')
  db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('m-sa-two', ren.userId, 'sa-co2', 'owner', ts(), ts())
  db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('sa-d', CO, '現場', '現場', ts(), ts())
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'x')
  const { ensureCoreTypes } = await import('../../src/services/record-index')
  const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
  ensureCoreTypes(sqliteCompanyData(db).forCompany(CO).records, ts())
  const audience = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }
  for (const x of [ORDER, BOOKING]) {
    const key = await services.keyBroker.create(owner, { service: x.connector, displayName: x.connector, secret: `pat-fake-NOT-REAL-${x.connector}-0123456789`, audience, destinations: { hosts: [`${x.connector}.example`], pathPrefixes: [], models: [] } })
    expect(key.ok, JSON.stringify(key)).toBe(true)
    for (const [id, keyId] of [[x.connector, key.value.keys.find((k: Json) => k.service === x.connector).id], [x.business, null]]) {
      const put = await services.plugins.install(owner, id, { version: '1.0.0', keyId })
      expect(put.ok, JSON.stringify(put)).toBe(true)
      expect((await services.plugins.setEnabled(owner, id, { enabled: true })).ok).toBe(true)
    }
    const made = await services.webhooks.create(owner, { pluginId: x.connector })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    endpoints[x.connector] = { id: made.value.endpoint.id, secret: made.value.secret }
  }
})

let day = 0
beforeEach(() => {
  // Each test on a day of its own: the day's share and the day's notices start again.
  at(START + ++day * 24 * HOUR)
  db.prepare('DELETE FROM step_arrivals').run()
  db.prepare('DELETE FROM outside_events').run()
  db.prepare("DELETE FROM notifications WHERE kind = 'step_not_started'").run()
})
afterEach(() => { currentUser.id = null })
afterAll(() => {
  vi.useRealTimers()
  rmSync(kekDir, { recursive: true, force: true })
  rmSync(shelfDir, { recursive: true, force: true })
})

describe.each([['an order to ship', ORDER], ['a booking that moved', BOOKING]] as const)('%s, by its declaration alone', (_, x) => {
  it('starts the step for the assignee of the record holding the number, once, with what arrived as data', async () => {
    const other = await record(x, `other-${n}`, ren.userId)
    const b = await begun(x)
    expect(b.step).toMatchObject({ pluginId: x.business })
    expect((await b.ai('GET', '/arrival')).body.data).toEqual({ event: x.event, occurredAt: last().occurred_at, recordId: b.recordId, fields: { [x.field]: b.number, ...x.extra }, made: [] })
    expect((await b.ai('GET', `/item/${b.recordId}`)).status).toBe(200)
    // Of the company's records, none that is not near it: a search finds its own alone, and another's id answers as one there is not.
    expect((await b.ai('POST', '/query', { type: x.type })).body.data).toMatchObject({ total: 1, records: [{ id: b.recordId }] })
    const refused = await Promise.all([other, 'rec-none'].map(id => b.ai('GET', `/item/${id}`)))
    for (const r of refused) expect([r.status, r.body.code]).toEqual([403, 'NOT_IN_STEP'])
    expect(refused[0].body).toEqual(refused[1].body)
    // The event is the outside works' too: nothing of it was changed.
    expect(db.prepare('SELECT DISTINCT state FROM outside_events WHERE company_id = ?').all(CO)).toEqual([{ state: 'received' }])
    expect(sweep()).toBe(0)
    expect((await turns()).length).toBe(0)
    const done = await call(mika.userId, 'POST', co(`/ai-runs/${b.run.id}/finish`), { generation: b.run.generation, outcome: 'done' })
    expect(done.status, JSON.stringify(done.body)).toBe(200)
    expect(rows().map(r => [r.state, r.reason])).toEqual([['done', null]])
    sweep()
    expect((await claim(mika.userId, b.arrivalId)).status).toBe(404)
  })
})

describe('what is heard', () => {
  it('its connector\'s events list is read by the clock too, for a business that has only such a step', async () => {
    expect(await services.outsidePolls.runDue(CO)).toBe(1)
    expect((db.prepare('SELECT DISTINCT plugin_id FROM outside_poll_runs WHERE company_id = ?').all(CO) as Json[]).map(r => r.plugin_id)).toEqual([BOOKING.connector])
  })

  it('the clock looks at what arrived by itself', async () => {
    await record(ORDER, 'clock', mika.userId)
    await deliver(ORDER, 'clock')
    await services.serverClock.runOnce()
    expect(rows().map(r => r.state)).toEqual(['waiting'])
  })

  it('what another connection of the same service said is not this one\'s; what arrived is told to nobody but its own run', async () => {
    const b = await begun(ORDER)
    expect((await services.stepArrivals.signal(mika, b.run.id)).ok).toBe(true)
    expect((await services.stepArrivals.signal(ren, b.run.id)).body.code).toBe('ARRIVAL_NOT_FOUND')
    await record(ORDER, 'moved-on', mika.userId)
    await deliver(ORDER, 'moved-on')
    sweep()
    expect((await turns()).length).toBe(1)
    const before = (db.prepare('SELECT connection_id FROM plugin_installs WHERE company_id = ? AND plugin_id = ?').get(CO, ORDER.connector) as Json).connection_id
    const connect = (id: string) => db.prepare('UPDATE plugin_installs SET connection_id = ? WHERE company_id = ? AND plugin_id = ?').run(id, CO, ORDER.connector)
    connect('another-connection')
    expect((await turns()).length).toBe(0)
    connect(before)
  })
})

describe('which record, and whose', () => {
  it('no record yet: it waits, starts once the number is written on one, and after a day is over without telling anybody', async () => {
    await deliver(ORDER, 'late-1')
    await deliver(ORDER, 'late-2')
    sweep()
    expect(rows().map(r => [r.state, r.record_id])).toEqual([['waiting', null], ['waiting', null]])
    at(Date.now() + 3 * HOUR)
    const id = await record(ORDER, 'late-1', mika.userId)
    sweep()
    expect((await turns()).map(t => t.recordId)).toEqual([id])
    at(Date.now() + 22 * HOUR)
    sweep()
    expect(rows().map(r => r.reason).sort()).toEqual(['NO_RECORD', 'TOO_LATE'])
    expect(noticesOf(mika.userId).length).toBe(1)
    expect(noticesOf(owner.userId)).toEqual([])
    // It never began: that is what they are told, not that the AI could not finish it.
    expect(services.stepArrivals.noticeText(mika, noticesOf(mika.userId)[0])).toContain('始められませんでした')
    // Counted for who set the business up, with no number of the outside's; to nobody else.
    const counts = await call(owner.userId, 'GET', co(`/plugins/${ORDER.business}/step-arrivals`))
    expect(counts.body.data.stopped).toEqual([{ step: ORDER.step, reason: 'NO_RECORD', count: 1 }, { step: ORDER.step, reason: 'TOO_LATE', count: 1 }])
    expect((await call(mika.userId, 'GET', co(`/plugins/${ORDER.business}/step-arrivals`))).status).toBe(403)
  })

  it('several: never started; told once a day, only to an assignee who reads all of them', async () => {
    await record(ORDER, 'twice', mika.userId)
    await record(ORDER, 'twice', ren.userId, { personalOwner: undefined })
    const alone = await record(ORDER, 'hidden', mika.userId)
    await record(ORDER, 'hidden', ren.userId)
    db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run(mika.userId, CO, alone)
    await deliver(ORDER, 'twice')
    sweep()
    expect([last().state, last().reason]).toEqual(['stopped', 'SEVERAL_RECORDS'])
    expect([noticesOf(mika.userId).length, noticesOf(ren.userId).length]).toEqual([1, 1])
    await deliver(ORDER, 'twice')
    sweep()
    expect(noticesOf(mika.userId).length).toBe(1)
    db.prepare("DELETE FROM notifications WHERE kind = 'step_not_started'").run()
    await deliver(ORDER, 'hidden')
    sweep()
    expect(last().reason).toBe('SEVERAL_RECORDS')
    // Ren reads one of the two: told nothing, not even that there is another.
    expect([noticesOf(mika.userId).length, noticesOf(ren.userId).length]).toEqual([1, 0])
    const shown = (await call(mika.userId, 'GET', co('/me/notifications'))).body.data
    expect(JSON.stringify(shown)).toContain('同じ番号の記録が2つ以上ある')
    expect(JSON.stringify(shown)).not.toContain('hidden')
  })

  it('more holding the number than are looked up at once: nobody is told, as one of the rest may be hidden from them', async () => {
    const id = await record(ORDER, 'crowd', mika.userId)
    const copies = (table: string, key: string) => {
      const columns = (db.prepare(`PRAGMA table_info(${table})`).all() as Json[]).map(c => c.name as string)
      const same = columns.map(c => (c === key ? `${key} || printf('%05d', i)` : `"${c}"`)).join(', ')
      db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000) INSERT INTO ${table} (${columns.map(c => `"${c}"`).join(', ')}) SELECT ${same} FROM ${table}, n WHERE company_id = ? AND ${key} = ?`).run(CO, id)
    }
    copies('records', 'id')
    copies('record_state', 'record_id')
    try {
      await deliver(ORDER, 'crowd')
      sweep()
      expect([last().state, last().reason, noticesOf(mika.userId)]).toEqual(['stopped', 'SEVERAL_RECORDS', []])
    } finally {
      db.prepare('DELETE FROM record_state WHERE company_id = ? AND record_id LIKE ? AND record_id <> ?').run(CO, `${id}%`, id)
      db.prepare('DELETE FROM records WHERE company_id = ? AND id LIKE ? AND id <> ?').run(CO, `${id}%`, id)
    }
  })

  it('nobody in charge: it waits until somebody is; only they see and take it', async () => {
    const id = await record(ORDER, 'nobody', null)
    await deliver(ORDER, 'nobody')
    sweep()
    const arrival = last().id
    expect([(await turns()).length, (await claim(mika.userId, arrival)).status]).toEqual([0, 404])
    setField(id, 'assignee', ren.userId)
    expect((await turns()).length).toBe(0)
    expect((await turns(ren.userId)).map(t => t.arrivalId)).toEqual([arrival])
    expect((await claim(mika.userId, arrival)).body).toEqual((await claim(mika.userId, 'none')).body)
    // Nor from another company she is in: it is not there.
    const elsewhere = await call(ren.userId, 'POST', '/api/companies/sa-co2/step-arrival-claims', { arrivalId: arrival, deviceId: 'device-sa-two-0001', conversationId: 'conv-sa-two' })
    expect([elsewhere.status, elsewhere.body]).toEqual([404, (await claim(mika.userId, 'none')).body])
  })

  it('a closed record is no match, and the same letters in another case are another number', async () => {
    const id = await record(ORDER, 'Ab-1', mika.userId)
    await deliver(ORDER, 'ab-1')
    sweep()
    expect(last().record_id).toBeNull()
    expect((await services.recordEngine.act(mika, { kind: 'human' }, id, 'send', { expectedVersion: versionOf(id) })).ok).toBe(true)
    await deliver(ORDER, 'Ab-1')
    sweep()
    expect(last().record_id).toBeNull()
  })
})

describe('what is never begun', () => {
  it('what happened before the business was put in or on, and what is a day old', async () => {
    await record(ORDER, 'old', mika.userId)
    await deliver(ORDER, 'old', { occurredAt: new Date(START - 3 * HOUR).toISOString() })
    expect(sweep()).toBe(0)
    await deliver(ORDER, 'old', { occurredAt: new Date(Date.now() - 25 * HOUR).toISOString() })
    sweep()
    expect(last().reason).toBe('TOO_LATE')
    // Off, something happens, on again: that is not caught up on; what comes after is.
    expect((await services.plugins.setEnabled(owner, ORDER.business, { enabled: false })).ok).toBe(true)
    const whileOff = ts()
    at(Date.now() + 60_000)
    expect((await services.plugins.setEnabled(owner, ORDER.business, { enabled: true })).ok).toBe(true)
    await deliver(ORDER, 'old', { occurredAt: whileOff })
    expect(sweep()).toBe(0)
    at(Date.now() + 60_000)
    await deliver(ORDER, 'old')
    expect(sweep()).toBe(1)
  })

  it('one said to happen later than it came waits a day from when it came, no longer', async () => {
    await deliver(ORDER, 'future', { occurredAt: new Date(Date.now() + 72 * HOUR).toISOString() })
    sweep()
    at(Date.now() + 24 * HOUR)
    sweep()
    expect(last().reason).toBe('NO_RECORD')
  })

  it('an earlier one once a later one for the same record arrived, whichever came first', async () => {
    await record(BOOKING, 'moved', mika.userId)
    const early = ts()
    at(Date.now() + HOUR)
    await deliver(BOOKING, 'moved')
    await deliver(BOOKING, 'moved', { occurredAt: early })
    sweep()
    expect(rows().sort((a, b) => a.occurred_at.localeCompare(b.occurred_at)).map(r => [r.state, r.reason])).toEqual([['stopped', 'NEWER'], ['waiting', null]])
  })

  it('by when it happened or came, whichever is first, then by which came later: one from the future makes no later one old', async () => {
    const id = await record(BOOKING, 'ahead', mika.userId)
    const order = () => (db.prepare('SELECT a.state, a.reason, e.external_id FROM step_arrivals a JOIN outside_events e ON e.id = a.source_id AND e.company_id = a.company_id WHERE a.company_id = ? AND a.record_id = ?').all(CO, id) as Json[])
    await deliver(BOOKING, 'ahead', { occurredAt: new Date(Date.now() + 100 * HOUR).toISOString() })
    at(Date.now() + 1000)
    const second = await deliver(BOOKING, 'ahead')
    sweep()
    expect(order().map(r => [r.external_id === second, r.state, r.reason]).sort()).toEqual([[false, 'stopped', 'NEWER'], [true, 'waiting', null]])
    // Two that happened at one moment: one of them alone is begun, the one that came later.
    const same = new Date(Date.now() + 1000).toISOString()
    at(Date.now() + 2000)
    await deliver(BOOKING, 'ahead', { occurredAt: same })
    at(Date.now() + 1000)
    const latest = await deliver(BOOKING, 'ahead', { occurredAt: same })
    // …and with no time between them at all.
    await deliver(BOOKING, 'ahead', { occurredAt: same })
    sweep()
    expect(order().filter(r => r.state === 'waiting').length).toBe(1)
    expect((await turns()).length).toBe(1)
    expect(latest).not.toBe(second)
  })

  it('the list searches the records once for the step, however many wait, and not at all when none may begin', async () => {
    for (let i = 0; i < 8; i++) { await record(ORDER, `share-${i}`, mika.userId); await deliver(ORDER, `share-${i}`) }
    sweep()
    /** What the list answered, and how many times it searched the records of the type. */
    const asked = async () => {
      const spy = vi.spyOn(db, 'prepare')
      try { return [(await turns()).length, spy.mock.calls.filter(c => String(c[0]).includes('r.removed_at IS NULL') && String(c[0]).includes('ORDER BY max(r.updated_at')).length] } finally { spy.mockRestore() }
    }
    expect(await asked()).toEqual([8, 1])
    // Not theirs to begin, or none left of today's share: nothing is searched.
    expect((await services.workSwitches.set(mika, { switch: 'autoRun', on: false })).ok).toBe(true)
    expect(await asked()).toEqual([0, 0])
    expect((await services.workSwitches.set(mika, { switch: 'autoRun', on: true })).ok).toBe(true)
    const run = db.prepare('SELECT * FROM ai_runs WHERE company_id = ? AND id = ?').get(CO, (await begun(ORDER)).run.id) as Json
    const columns = Object.keys(run)
    for (let i = 0; i < STEP_ARRIVALS_PER_DAY; i++) {
      const row = { ...run, id: `run-used-${++n}`, record_id: `none-${n}` }
      db.prepare(`INSERT INTO ai_runs (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...columns.map(c => (row as Json)[c]))
    }
    expect(await asked()).toEqual([0, 0])
  })

  it(`more than ${STEP_ARRIVALS_PER_DAY} a day for one person: the rest wait for the next`, async () => {
    for (let i = 0; i < STEP_ARRIVALS_PER_DAY; i++) expect((await finish(await begun(ORDER))).status).toBe(200)
    await record(ORDER, 'over', mika.userId)
    await deliver(ORDER, 'over')
    sweep()
    expect([(await turns()).length, (await claim(mika.userId, last().id)).status]).toEqual([0, 409])
    at(Date.now() + 23 * HOUR)
    expect((await turns()).map(t => t.arrivalId)).toEqual([last().id])
  })

  it('not begun where a record\'s own turn would not be: its Skill is one a set watch takes over', async () => {
    await record(ORDER, 'taken', mika.userId)
    await deliver(ORDER, 'taken')
    sweep()
    expect((await turns()).length).toBe(1)
    db.prepare('INSERT INTO plugin_step_skills (company_id, plugin_id, step, skill, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)').run(CO, ORDER.business, ORDER.step, 'packing', ts(), owner.userId)
    takenOver.set('packing', 'job-packing')
    try {
      const claimed = await claim(mika.userId, last().id)
      expect([(await turns()).length, claimed.status, claimed.body.code]).toEqual([0, 409, 'NOT_AI_TURN'])
    } finally {
      takenOver.clear()
      db.prepare('DELETE FROM plugin_step_skills WHERE company_id = ?').run(CO)
    }
    expect((await turns()).length).toBe(1)
  })

  it('nothing while the member does not let the AI go on by itself, or the step is off in the company', async () => {
    await record(ORDER, 'switch', mika.userId)
    await deliver(ORDER, 'switch')
    sweep()
    expect((await turns()).length).toBe(1)
    expect((await services.workSwitches.set(mika, { switch: 'autoRun', on: false })).ok).toBe(true)
    expect([(await turns()).length, (await claim(mika.userId, last().id)).status]).toEqual([0, 404])
    expect((await services.workSwitches.set(mika, { switch: 'autoRun', on: true })).ok).toBe(true)
    expect((await turns()).length).toBe(1)
    expect((await services.plugins.setEnabled(owner, ORDER.business, { enabled: false })).ok).toBe(true)
    expect([(await turns()).length, (await claim(mika.userId, last().id)).status]).toEqual([0, 404])
    expect((await services.plugins.setEnabled(owner, ORDER.business, { enabled: true })).ok).toBe(true)
  })
})

describe('what its run reads', () => {
  const made = async (type: string, more: Json = {}) => {
    const r = await services.recordEngine.create(owner, { kind: 'human' }, { type, title: `見本 ${++n}`, ...more })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    return r.value.record.id as string
  }
  const link = (from: string, to: string, name = 'addressee') => db.prepare('INSERT INTO record_links (company_id, source_id, name, position, target_id) VALUES (?, ?, ?, 0, ?)').run(CO, from, name, to)
  /** The run's record; one step from it, a link and a field each way; and what is two steps away. */
  async function around() {
    const addressee = await made('addressee')
    const together = await record(ORDER, `near-${++n}`, mika.userId)
    const b = await begun(ORDER)
    const slip = await made('slip', { fields: { parcel: b.recordId } })
    setField(b.recordId, 'packed_with', together)
    link(b.recordId, addressee)
    const note = await made('packing_note')
    link(note, b.recordId, 'parcels')
    const sibling = await record(ORDER, `far-${++n}`, mika.userId)
    link(sibling, addressee)
    return { b, addressee, together, slip, note, far: [sibling, await made('slip', { fields: { parcel: together } })] }
  }
  const found = async (b: Json, body: Json) => { const r = await b.ai('POST', '/query', body); return r.status === 200 ? (r.body.data.records as Json[]).map(x => x.id as string).sort() : r.body }

  it('its record and those one step from it, by a link or a field either way; nothing two steps away, by any road', async () => {
    const { b, addressee, together, slip, note, far } = await around()
    for (const id of [b.recordId, addressee, together, slip, note]) expect([id, (await b.ai('GET', `/item/${id}`)).status, (await b.ai('GET', `/item/${id}/history`)).status]).toEqual([id, 200, 200])
    const none = (await b.ai('GET', '/item/rec-none')).body
    for (const id of far) for (const path of [`/item/${id}`, `/item/${id}/history`]) expect((await b.ai('GET', path)).body).toEqual(none)
    expect(none.error).toContain('それにつながった記録だけ')
    // A search by type, by id or from a record: the same few, and counted as such.
    expect(await found(b, { type: 'parcel' })).toEqual([b.recordId, together].sort())
    expect((await b.ai('POST', '/query', { type: 'parcel', countOnly: true })).body.data.total).toBe(2)
    expect(await found(b, { type: 'slip' })).toEqual([slip])
    expect(await found(b, { ids: [addressee, together, slip, ...far] })).toEqual([addressee, together, slip].sort())
    expect(await found(b, { linkedTo: { id: addressee } })).toEqual([b.recordId])
    expect(await found(b, { linkedTo: { id: far[0] } })).toEqual(await found(b, { linkedTo: { id: 'parcel-0000000000' } }))
    // The record beside it does not tell of its other links.
    const beside = (await b.ai('GET', `/item/${addressee}`)).body.data
    expect(beside.links.map((l: Json) => l.record.id)).toEqual([b.recordId])
    expect(JSON.stringify(beside)).not.toContain(far[0])
    // The member themself reads it, as before.
    expect((await call(mika.userId, 'GET', co(`/records/item/${far[0]}`))).status).toBe(200)
  })

  it('as they stand at each call: a link taken off, or a record the member no longer reads, is out', async () => {
    const { b, addressee, slip } = await around()
    db.prepare("DELETE FROM record_links WHERE company_id = ? AND source_id = ? AND name = 'addressee'").run(CO, b.recordId)
    db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run(ren.userId, CO, slip)
    const none = (await b.ai('GET', '/item/rec-none')).body
    for (const id of [addressee, slip]) expect((await b.ai('GET', `/item/${id}`)).body).toEqual(none)
    expect(await found(b, { ids: [addressee, slip] })).toEqual([])
  })

  it('only what everyone who reads its own record reads: what it writes there, they all read', async () => {
    const { b, addressee, together, slip } = await around()
    const alone = (id: string) => db.prepare('UPDATE records SET folder = NULL, personal_owner = ? WHERE company_id = ? AND id = ?').run(mika.userId, CO, id)
    alone(addressee); alone(slip)
    // Its person alone reads them, and with their own hand still does.
    for (const id of [addressee, slip]) expect((await call(mika.userId, 'GET', co(`/records/item/${id}`))).status).toBe(200)
    const none = (await b.ai('GET', '/item/rec-none')).body
    for (const id of [addressee, slip]) expect((await b.ai('GET', `/item/${id}`)).body).toEqual(none)
    expect(await found(b, { ids: [addressee, slip, together] })).toEqual([together])
    // A mail its person alone wrote so far: at a place everyone reads, read by its author alone.
    const draft = await made('addressee')
    db.prepare("UPDATE records SET type = 'outbound_message' WHERE company_id = ? AND id = ?").run(CO, draft)
    setField(draft, 'requested_by', mika.userId)
    link(draft, b.recordId, 'parcels')
    expect((await call(mika.userId, 'GET', co(`/records/item/${draft}`))).status).toBe(200)
    expect((await b.ai('GET', `/item/${draft}`)).body).toEqual(none)
    // Its own record is its person's alone too: nobody else reads what is written there.
    alone(b.recordId)
    expect(await found(b, { ids: [addressee, slip, together] })).toEqual([addressee, slip, together].sort())
    const got = await b.ai('GET', `/item/${draft}`)
    expect([got.status, got.body.code]).toEqual([200, undefined])
  })

  it('what this step made for the record before is told and read at its next start, as it stands; another record\'s is not', async () => {
    const make = async (b: Json, title: string) => {
      const r = await b.ai('POST', '/item', { type: 'task', title, folder: '現場', fields: { assignee: mika.userId } })
      expect(r.status, JSON.stringify(r.body)).toBe(201)
      return r.body.data.record.id as string
    }
    const first = await begun(ORDER)
    const [kept, gone, mine] = [await make(first, '箱を用意する'), await make(first, '本人だけになった事'), await make(first, '担当の人だけの事')]
    // Written on, not made: the record itself is none of what was made for it.
    expect((await first.ai('POST', `/item/${first.recordId}/actions/note_contents`, { expectedVersion: versionOf(first.recordId), args: { contents: '本' } })).status).toBe(200)
    expect((await finish(first)).status).toBe(200)
    const other = await begun(ORDER)
    const others = await make(other, 'ほかの荷物の箱を用意する')
    db.prepare('UPDATE records SET folder = NULL, personal_owner = ? WHERE company_id = ? AND id = ?').run(ren.userId, CO, gone)
    db.prepare('UPDATE records SET folder = NULL, personal_owner = ? WHERE company_id = ? AND id = ?').run(mika.userId, CO, mine)
    vi.setSystemTime(Date.now() + 60_000)
    const again = await begun(ORDER, first.number, first.recordId)
    expect((await again.ai('GET', '/arrival')).body.data.made).toEqual([{ id: kept, type: 'task', title: '箱を用意する', state: 'todo' }])
    expect((await again.ai('GET', `/item/${kept}`)).status).toBe(200)
    for (const id of [gone, mine, others]) expect([id, (await again.ai('GET', `/item/${id}`)).status]).toEqual([id, 403])
    expect(await found(again, { type: 'task' })).toEqual([kept])
  })

  it('however many others match a search, they push out none it reads, and it is not told there are more', async () => {
    const { b, together } = await around()
    const row = db.prepare('SELECT * FROM records WHERE company_id = ? AND id = ?').get(CO, together) as Json
    const columns = Object.keys(row)
    const add = db.prepare(`INSERT INTO records (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
    db.transaction(() => {
      for (let i = 0; i <= SCAN_CAP; i++) add.run(...Object.values({ ...row, id: `parcel-m${String(i).padStart(9, '0')}`, updated_at: '2099-01-01T00:00:00.000Z' }))
    })()
    const r = (await b.ai('POST', '/query', { type: 'parcel' })).body.data
    expect(r.records.map((x: Json) => x.id)).toContain(together)
    expect(r.more).toBeUndefined()
    db.prepare("DELETE FROM records WHERE company_id = ? AND id LIKE 'parcel-m%'").run(CO)
  })

  it('it brings no other record near by writing, and writes on none beside its own', async () => {
    const { b, together, far } = await around()
    const act = (id: string, action: string, args: Json) => b.ai('POST', `/item/${id}/actions/${action}`, { expectedVersion: versionOf(id), args })
    const missing = await act(b.recordId, 'pack_with', { packed_with: 'parcel-0000000000' })
    expect([missing.status, missing.body.code]).toEqual([400, 'BAD_VALUE'])
    expect((await act(b.recordId, 'pack_with', { packed_with: far[0] })).body).toEqual(missing.body)
    const slipFor = (parcel: string) => b.ai('POST', '/item', { type: 'slip', title: '新しい送り状', folder: '現場', fields: { parcel } })
    const none = await slipFor('parcel-0000000000')
    expect([none.status, none.body.code]).toEqual([400, 'BAD_VALUE'])
    expect((await slipFor(far[0])).body).toEqual(none.body)
    expect((await slipFor(b.recordId)).status).toBe(201)
    expect((await b.ai('GET', `/item/${far[0]}`)).status).toBe(403)
    expect((await act(together, 'note_contents', { contents: 'x' })).body.code).toBe('NOT_IN_STEP')
    expect((await act(b.recordId, 'pack_with', { packed_with: together })).status).toBe(200)
  })
})

describe('on a record that is its person\'s alone', () => {
  const alone = (id: string) => db.prepare('UPDATE records SET folder = NULL, personal_owner = ? WHERE company_id = ? AND id = ?').run(mika.userId, CO, id)
  /** Every door by which such a run may make something: the record made, or null when nothing is. */
  const makes = (b: Json): Array<[string, () => Promise<{ status: number; body: Json }>]> => [
    ...['task', 'project', 'packing_note'].map(type => [type, () => b.ai('POST', '/item', { type, title: `用意した物 ${++n}`, folder: '現場' })] as [string, () => Promise<Json>]),
    ['decision', () => b.ai('POST', '/decisions', { folder: '現場', title: '箱は大きい方にする', why: '本が入らないため', source: '注文の知らせ' })],
    ['mail draft', () => b.ai('POST', '/outbound', { subject: '発送のご連絡', body: '本日お送りします。' })],
    ['drive file', () => b.ai('POST', '/google/drive/put', { name: 'a.md' })],
  ]
  const seenByRen = async (id: string) => (await call(ren.userId, 'GET', co(`/records/item/${id}`))).status

  it('what the run makes is read by nobody else, by whichever door, wherever the AI said to put it', async () => {
    const b = await begun(ORDER)
    alone(b.recordId)
    const made: string[] = []
    for (const [what, make] of makes(b)) {
      const r = await make()
      if (r.status >= 400) { expect([what, r.status, r.body.code]).toEqual([what, 403, 'NOT_IN_STEP']); continue }
      made.push(what)
      const id = r.body.data.record.id as string
      expect([what, await seenByRen(id), db.prepare('SELECT folder, personal_owner FROM records WHERE company_id = ? AND id = ?').get(CO, id)]).toEqual([what, 404, { folder: null, personal_owner: mika.userId }])
    }
    expect(made).toEqual(['task', 'project', 'packing_note'])
    expect((await b.ai('POST', `/item/${b.recordId}/actions/note_contents`, { expectedVersion: versionOf(b.recordId), args: { contents: '本3冊' } })).status).toBe(200)
    expect(await seenByRen(b.recordId)).toBe(404)
  })

  it('nobody asked for it, though its person made the record with their own hand', async () => {
    const mine = await services.recordEngine.create(mika, { kind: 'human' }, { type: ORDER.type, title: '自分で作った荷物', fields: { [ORDER.field]: 'by-hand', assignee: mika.userId } })
    await deliver(ORDER, 'by-hand')
    sweep()
    const { run } = (await claim(mika.userId, last().id)).body.data
    expect(last().record_id).toBe(mine.value.record.id)
    expect(services.pluginSteps.callOf(mika, { kind: 'ai', runId: run.id })).toEqual({ asked: false, inRun: true, unpressed: false })
  })

  it('on a record others read, it goes where the AI said', async () => {
    const b = await begun(ORDER)
    for (const [what, make] of makes(b).slice(0, 4)) {
      const r = await make()
      expect([what, r.status, await seenByRen(r.body.data?.record?.id)], JSON.stringify(r.body)).toEqual([what, 201, 200])
    }
  })

  it('a run on a record its person no longer reads is as one that is not there', async () => {
    const b = await begun(ORDER)
    db.prepare('UPDATE records SET folder = NULL, personal_owner = ? WHERE company_id = ? AND id = ?').run(ren.userId, CO, b.recordId)
    expect((await call(mika.userId, 'GET', co(`/ai-runs/${b.run.id}`))).status).toBe(404)
  })
})

describe('its AI asks a person', () => {
  const asks = () => stepAsks({ call, db, company: CO, to: ren.userId })

  it.each([['an order to ship', ORDER], ['a booking that moved', BOOKING]] as const)('%s: it goes on once with the answer, however late that comes', async (_, x) => {
    const q = asks()
    const b = await begun(x)
    const asked = await q.ask(mika.userId, b.run)
    expect([asked.status, q.run(b.run.id).state, await q.withThem()]).toEqual([201, 'waiting_person', []])
    await q.press(mika.userId, asked.id)
    // Longer than what arrived waits for a PC.
    at(Date.now() + 50 * HOUR)
    day += 3
    sweep()
    expect([last().state, await turns(), await q.withThem()]).toEqual(['waiting', [], [ASKED]])
    expect(await q.answer(asked.id, '森本さんです')).toBe(true)
    sweep()
    expect(await turns()).toMatchObject([{ arrivalId: b.arrivalId, recordId: b.recordId, goesOnFrom: expect.any(String) }])
    // An app that would not hand the answer to the AI does not take it.
    expect(await q.claim(mika.userId, b.arrivalId, {})).toMatchObject({ status: 409, body: { code: 'RUN_NEEDS_NEWER_APP' } })
    const on = await q.claim(mika.userId, b.arrivalId)
    expect(on, JSON.stringify(on.body)).toMatchObject({ status: 200, body: { data: { recordId: b.recordId, step: { step: x.step }, run: { id: b.run.id, generation: 2 }, continues: { soFar: SO_FAR, answers: [{ question: ASKED, answer: '森本さんです', by: ren.userId }] } } } })
    expect((await finish({ run: on.body.data.run })).status).toBe(200)
    expect([rows().length, last().state, await turns()]).toEqual([1, 'done', []])
  })

  it('an app that does not hand an answer on is not told that its AI may ask; one that does is', async () => {
    const q = asks()
    for (const [more, left] of [[{}, undefined], [{ continues: true }, 3]] as const) {
      const number = `N-${++n}`
      await record(ORDER, number, mika.userId)
      await deliver(ORDER, number)
      sweep()
      expect((await q.claim(mika.userId, last().id, more)).body.data.questionsLeft).toBe(left)
    }
  })

  it('nobody is asked any more once it does not matter: done by its person, given to another, closed, or a later one arrived; an answer starts nothing then', async () => {
    const gone: Array<[string, (b: Json) => unknown]> = [
      ['RECORD_CHANGED', b => byHand(b.recordId, 'note_contents', { contents: '自分で書いた' })],
      ['ASSIGNEE_CHANGED', async b => { setField(b.recordId, 'assignee', ren.userId); sweep() }],
      ['NEWER', async b => { at(Date.now() + 60_000); await deliver(ORDER, b.number); sweep() }],
    ]
    for (const [why, happens] of gone) {
      const q = asks()
      const b = await begun(ORDER)
      const asked = await q.ask(mika.userId, b.run)
      await q.press(mika.userId, asked.id)
      expect(await q.withThem()).toEqual([ASKED])
      at(Date.now() + 60_000)
      await happens(b)
      expect([why, rows().find(r => r.id === b.arrivalId).reason, await q.withThem()]).toEqual([why, why, []])
      expect(await q.answer(asked.id, 'もう遅い答え')).not.toBe(true)
      expect((await turns()).map(t => t.arrivalId)).not.toContain(b.arrivalId)
      expect((await q.claim(mika.userId, b.arrivalId)).status).toBeGreaterThanOrEqual(400)
    }
  })

  it('over while its AI was still at work: it asks nobody, and no question is left that an answer would start nothing from', async () => {
    const q = asks()
    const b = await begun(ORDER)
    at(Date.now() + 60_000)
    await deliver(ORDER, b.number)
    sweep()
    expect(rows().find(r => r.id === b.arrivalId).reason).toBe('NEWER')
    const asked = await q.ask(mika.userId, b.run)
    expect([asked.status, asked.code]).toEqual([403, 'RUN_CANNOT_WAIT'])
    expect(db.prepare('SELECT COUNT(*) AS n FROM run_waits WHERE company_id = ? AND run_id = ?').get(CO, b.run.id)).toEqual({ n: 0 })
  })

  it('taken back by its person: over, theirs to do, and nobody is told that it stopped', async () => {
    const q = asks()
    const b = await begun(ORDER)
    const asked = await q.ask(mika.userId, b.run)
    expect(await q.takeBack(mika.userId, asked.id)).toBe(200)
    sweep()
    expect([last().state, last().reason, await turns(), noticesOf(mika.userId)]).toEqual(['stopped', 'TAKEN_BACK', [], []])
    expect((await q.claim(mika.userId, b.arrivalId)).status).toBeGreaterThanOrEqual(400)
  })
})

describe('while its run is going', () => {
  it('writes what its step declares on its own record, and nothing else', async () => {
    const b = await begun(ORDER)
    const other = await record(ORDER, `x-${n}`, mika.userId)
    const act = (id: string, action: string, args?: Json) => b.ai('POST', `/item/${id}/actions/${action}`, { expectedVersion: versionOf(id), ...(args ? { args } : {}) })
    expect((await act(b.recordId, 'note_contents', { contents: '本3冊' })).status).toBe(200)
    expect([(await act(other, 'note_contents', { contents: 'x' })).body.code, (await act(b.recordId, 'send')).status >= 400]).toEqual(['NOT_IN_STEP', true])
    const task = await b.ai('POST', '/item', { type: 'task', title: '箱を用意する', folder: '現場' })
    expect(task.status, JSON.stringify(task.body)).toBe(201)
    expect(task.body.data.record).toMatchObject({ title: '箱を用意する', state: 'todo' })
    expect((await b.ai('POST', '/item', { type: 'parcel', title: '別の荷物' })).status).toBe(403)
    expect((await b.ai('GET', '/approvals')).status).toBe(403)
  })

  it('a write read before another hand changed the record is refused and writes nothing; read again, it may write', async () => {
    const b = await begun(ORDER)
    const read = versionOf(b.recordId)
    const note = (contents: string, expectedVersion: number) => b.ai('POST', `/item/${b.recordId}/actions/note_contents`, { expectedVersion, args: { contents } })
    // Not the step's own work: a value of another field.
    setField(b.recordId, 'packed_with', '')
    const late = await note('後から', read)
    expect([late.status, late.body.code]).toEqual([409, 'VERSION_CONFLICT'])
    expect(contentsOf(b.recordId)).toBeUndefined()
    expect((await note('読み直して', versionOf(b.recordId))).status).toBe(200)
  })

  it('a field its person wrote themselves after it arrived keeps their words', async () => {
    const b = await begun(ORDER)
    at(Date.now() + 60_000)
    await byHand(b.recordId, 'note_contents', { contents: '人が書いた' })
    expect((await b.ai('POST', `/item/${b.recordId}/actions/note_contents`, { expectedVersion: versionOf(b.recordId), args: { contents: 'AI が書いた' } })).status).toBe(403)
    expect(contentsOf(b.recordId)).toBe('人が書いた')
  })

  it('what its person did themselves since it arrived is not written over: begun it ends, not begun it does not start; what they did before counts for nothing', async () => {
    const b = await begun(ORDER)
    at(Date.now() + 60_000)
    // Any of the step's actions: the one it was about to do, or another.
    await byHand(b.recordId, 'pack_with', { packed_with: await record(ORDER, null, mika.userId) })
    const after = versionOf(b.recordId)
    expect((await b.ai('POST', `/item/${b.recordId}/actions/note_contents`, { expectedVersion: after, args: { contents: 'AI が書いた' } })).status).toBe(403)
    expect([versionOf(b.recordId), last().state, last().reason]).toEqual([after, 'stopped', 'RECORD_CHANGED'])

    const id = await record(ORDER, 'hand-first', mika.userId)
    await byHand(id, 'note_contents', { contents: '前に書いた' })
    at(Date.now() + 60_000)
    await deliver(ORDER, 'hand-first')
    sweep()
    expect((await turns()).map(t => t.recordId)).toEqual([id])
    at(Date.now() + 60_000)
    await byHand(id, 'note_contents', { contents: '人が書いた' })
    expect(await turns()).toEqual([])
    expect((await claim(mika.userId, last().id)).status).toBe(404)
    sweep()
    expect([last().state, last().reason, noticesOf(mika.userId)]).toEqual(['stopped', 'RECORD_CHANGED', []])
  })

  it('done by hand after it happened, though it came late (its list is read now and then): not started', async () => {
    const id = await record(ORDER, 'late-list', mika.userId)
    const occurredAt = new Date(Date.now() + 60_000).toISOString()
    at(Date.now() + 120_000)
    await byHand(id, 'note_contents', { contents: '人が書いた' })
    at(Date.now() + 60_000)
    await deliver(ORDER, 'late-list', { occurredAt })
    sweep()
    expect(await turns()).toEqual([])
  })

  it('stops at once when somebody else is in charge, and is left for them', async () => {
    const b = await begun(ORDER)
    setField(b.recordId, 'assignee', ren.userId)
    expect((await b.ai('GET', '/arrival')).status).toBe(403)
    expect([last().state, last().reason]).toEqual(['stopped', 'ASSIGNEE_CHANGED'])
    expect([noticesOf(mika.userId).length, noticesOf(ren.userId).length]).toEqual([0, 1])
    expect((await call(mika.userId, 'POST', co(`/ai-runs/${b.run.id}/renew`), { generation: b.run.generation })).status).toBe(409)
  })

  it('stops when a later one arrived for the same record; the later one is its own start', async () => {
    const b = await begun(BOOKING)
    at(Date.now() + 60_000)
    await deliver(BOOKING, b.number)
    sweep()
    // Inside a write too: the engine asks again in its transaction, between the route's look and the row written.
    const own = { kind: 'ai', source: 'claude-code', conversationId: `conv-sa-${mika.userId}-${b.arrivalId}`, runId: b.run.id, runGeneration: b.run.generation }
    const wrote = await services.recordEngine.act(mika, own, b.recordId, 'close_plan', { expectedVersion: versionOf(b.recordId) })
    expect([wrote.ok, wrote.body?.code]).toEqual([false, 'NOT_IN_STEP'])
    expect((await b.ai('GET', `/item/${b.recordId}`)).status).toBe(403)
    expect((await turns()).map(t => t.recordId)).toEqual([b.recordId])
  })

  it('its record closed by somebody ends it; closed by the run itself is the work done', async () => {
    const taken = await begun(ORDER)
    expect((await services.recordEngine.act(mika, { kind: 'human' }, taken.recordId, 'send', { expectedVersion: versionOf(taken.recordId) })).ok).toBe(true)
    expect((await taken.ai('GET', '/arrival')).status).toBe(403)
    expect(last().reason).toBe('RECORD_CHANGED')

    const own = await begun(BOOKING)
    expect((await own.ai('POST', `/item/${own.recordId}/actions/close_plan`, { expectedVersion: versionOf(own.recordId) })).status).toBe(200)
    expect((await own.ai('GET', '/arrival')).status).toBe(200)
    expect((await finish(own)).status).toBe(200)
    expect(last().state).toBe('done')
  })

  it('a run that failed for good is told to its person, once; it is not begun again', async () => {
    const b = await begun(ORDER)
    const failed = await call(mika.userId, 'POST', co(`/ai-runs/${b.run.id}/finish`), { generation: b.run.generation, outcome: 'failed', failure: { class: 'bad-input' } })
    expect(failed.status, JSON.stringify(failed.body)).toBe(200)
    expect([last().state, last().reason]).toEqual(['stopped', 'RUN_STOPPED'])
    expect(noticesOf(mika.userId).length).toBe(1)
    expect(services.stepArrivals.noticeText(mika, noticesOf(mika.userId)[0])).toContain('終えられませんでした')
    expect((await turns()).length).toBe(0)
  })
})

it('each kind has its own share of what is listed at once: many of one never keep the other from an app that knows only that', async () => {
  expect((await services.plugins.install(owner, SETTLED, { version: '1.0.0', keyId: null })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, SETTLED, { enabled: true })).ok).toBe(true)
  at(Date.now() + 60_000)
  const made = async (type: string, fields: Json) => (await services.recordEngine.create(owner, { kind: 'human' }, { type, title: `見本 ${++n}`, fields })).value.record.id as string
  const opening = await made('opening', { assignee: mika.userId })
  const check = await made('corner_check', { opening_day: opening, assignee: mika.userId })
  expect((await services.recordEngine.act(mika, { kind: 'human' }, check, 'pass', { expectedVersion: versionOf(check) })).ok).toBe(true)
  for (let i = 0; i < 21; i++) { await record(ORDER, `kinds-${i}`, mika.userId); await deliver(ORDER, `kinds-${i}`) }
  sweep()
  const listed = (await call(mika.userId, 'GET', co('/me/plugin-step-turns'))).body.data
  expect([listed.arrivals.length, listed.settled.map((t: Json) => t.recordId)]).toEqual([20, [opening]])
})
