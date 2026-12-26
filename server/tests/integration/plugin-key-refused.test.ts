/**
 * Integration Test: a connected service that refuses its connector's key (services/plugins/plugin-key-refusals.ts), on the
 * real services and database against the fake outside service.
 *
 * - Shown on the connector and on the business using it, while it stands; the owners / admins are told once, nobody else.
 * - A call that goes through ends it (the notice too). So does a new key: an answer to the old one that comes late says
 *   nothing of the new.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import { createFakeHubSpot, type FakeHubSpot } from '../fakes/hubspot/fake-hubspot'
import { fakeUpstream } from '../helpers/fake-upstream'
import { enableSampleSales, putSampleHub } from '../helpers/plugin-packages'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const KEY = 'pat-fake-NOT-REAL-refused-0123456789'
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
    "75123001": kr-member
`
let services: Json, db: Json, CO: string, owner: Json, keyId: string
let fake: FakeHubSpot
let way: ReturnType<typeof fakeUpstream>
let kekDir: string, shelfDir: string
/** The outside refuses every call's key while true; `onRefuse` runs before that answer comes back. */
let refusing = false
let onRefuse: (() => Promise<unknown>) | null = null

const run = () => services.pluginImport.run(owner, 'sample-sales')
const shown = async (id: string) => (await services.plugins.list(owner)).value.plugins.find((p: Json) => p.id === id).install as Json
const refused = async () => [(await shown('sample-hub')).keyRefused, (await shown('sample-sales')).keyRefused]
const as = (userId: string, role: string) => ({ companyId: CO, userId, role })
const told = (m: Json) => services.notifications.list(m).value.items.filter((i: Json) => i.kind === 'connection_broken') as Json[]

beforeAll(async () => {
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {})
  kekDir = makeTempDir('acb-kr-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  process.env.BROKER_KEK_FILE = join(kekDir, 'kek')
  shelfDir = makeTempDir('acb-kr-shelf-')
  putSampleHub(shelfDir)
  fake = createFakeHubSpot()
  fake.addKey(KEY)
  way = fakeUpstream(() => fake.app)
  const real = way.send.bind(way)
  way.send = async req => {
    if (!refusing) return real(req)
    const before = onRefuse
    onRefuse = null
    await before?.()
    return { ok: true, response: { status: 401, headers: [], body: (async function* () { yield new TextEncoder().encode('{}') })(), viaPrivateAddress: false } }
  }

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  const { createServices } = await import('../../src/composition')
  services = createServices(db, undefined, { pluginsDir: shelfDir, upstream: way })
  await services.pluginShelf.load()
  CO = (await services.companies.create('kr-owner', 'Refused', 'refused')).id
  owner = as('kr-owner', 'owner')
  const ts = new Date().toISOString()
  for (const [u, r] of [['kr-admin', 'admin'], ['kr-member', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts, ts)
  }
  const audience = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }
  keyId = (await services.keyBroker.create(owner, { service: 'hubspot', displayName: 'HubSpot', secret: KEY, audience })).value.keys[0].id
  await enableSampleSales(services.plugins, owner)
  expect((await services.plugins.install(owner, 'sample-hub', { version: '0.1.0', keyId })).ok).toBe(true)
  const saved = await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ['confidence', 'next_step', 'close_date'] })
  expect(saved.ok, JSON.stringify(saved)).toBe(true)
  expect((await services.plugins.setReadScope(owner, 'sample-hub', { userIds: ['kr-member'] })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: true })).ok).toBe(true)
})

beforeEach(() => {
  refusing = false
  onRefuse = null
  db.prepare('DELETE FROM plugin_key_refusals WHERE company_id = ?').run(CO)
  db.prepare("DELETE FROM notifications WHERE company_id = ? AND kind = 'connection_broken'").run(CO)
})

afterAll(() => {
  fake.close()
  rmSync(kekDir, { recursive: true, force: true })
  rmSync(shelfDir, { recursive: true, force: true })
  delete process.env.BROKER_KEK_FILE
})

describe('a service that refuses the key', () => {
  it('is shown on the connector and the business, told once to owners / admins only, and gone once a call goes through', async () => {
    expect(await run()).toMatchObject({ ok: true, value: { status: 'complete' } })
    expect(await refused()).toEqual([undefined, undefined])

    refusing = true
    await run()
    await run()
    expect(await refused()).toEqual([true, true])
    for (const m of [owner, as('kr-admin', 'admin')]) {
      expect(told(m)).toHaveLength(1)
      expect(told(m)[0]).toMatchObject({ recordId: '', text: expect.stringMatching(/ の鍵が断られました。続くようなら、管理画面の「つなぎ先」で新しい鍵にしてください$/) })
    }
    expect(told(as('kr-member', 'member'))).toEqual([])
    // Someone who is an owner / admin no longer is not shown the row they were told by.
    const role = (r: string) => db.prepare("UPDATE memberships SET role = ? WHERE company_id = ? AND user_id = 'kr-admin'").run(r, CO)
    role('member')
    expect(told(as('kr-admin', 'member'))).toEqual([])
    role('admin')

    refusing = false
    expect(await run()).toMatchObject({ ok: true, value: { status: 'complete' } })
    expect(await refused()).toEqual([undefined, undefined])
    expect(told(owner)).toEqual([])
  })

  it('refused, accepted and refused again on one day tells nobody a second time', async () => {
    for (const no of [true, false, true]) { refusing = no; await run() }
    expect(await refused()).toEqual([true, true])
    expect((db.prepare("SELECT COUNT(*) n FROM notifications WHERE company_id = ? AND kind = 'connection_broken'").get(CO) as Json).n).toBe(2)
  })

  it('one that began on an earlier day is told of by its own notice alone: that day\'s while it stands, never beside a later day\'s', async () => {
    const DAY = 24 * 60 * 60 * 1000
    const dayOf = (key: string) => key.split(':')[2]
    refusing = true
    await run()
    // The refusal and what it told, as begun a day before.
    const today = dayOf((db.prepare("SELECT dedupe_key FROM notifications WHERE company_id = ? AND kind = 'connection_broken'").get(CO) as Json).dedupe_key)
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - DAY).toISOString().slice(0, 10)
    db.prepare("UPDATE notifications SET dedupe_key = replace(dedupe_key, ?, ?) WHERE company_id = ? AND kind = 'connection_broken'").run(today, yesterday, CO)
    db.prepare('UPDATE plugin_key_refusals SET at = ? WHERE company_id = ?').run(new Date(Date.now() - DAY).toISOString(), CO)
    // Still refused today: the same one, not told again.
    await run()
    expect(told(owner)).toHaveLength(1)

    // Accepted, then refused anew today: today's alone is shown.
    refusing = false
    await run()
    refusing = true
    await run()
    const rows = db.prepare("SELECT id, dedupe_key FROM notifications WHERE company_id = ? AND user_id = ? AND kind = 'connection_broken'").all(CO, owner.userId) as Json[]
    expect(rows.map(r => dayOf(r.dedupe_key)).sort()).toEqual([yesterday, today])
    expect(told(owner).map((i: Json) => i.id)).toEqual(rows.filter(r => dayOf(r.dedupe_key) === today).map(r => r.id))
  })

  it('a new key is not the refused one, and a late answer to the old key does not mark it', async () => {
    const renew = async (secret: string) => {
      fake.addKey(secret)
      await new Promise(r => setTimeout(r, 5)) // another moment than the last time the key was set
      const was = refusing
      refusing = false
      const r = await services.keyBroker.replaceSecret(owner, keyId, { secret })
      refusing = was
      expect(r.ok, JSON.stringify(r)).toBe(true)
    }
    refusing = true
    await run()
    expect(await refused()).toEqual([true, true])
    await renew(`${KEY}-second`)
    expect(await refused()).toEqual([undefined, undefined])
    expect(told(owner)).toEqual([])

    // Only the first answer is to the old key: whatever is asked after it is accepted.
    onRefuse = async () => { await renew(`${KEY}-third`); refusing = false }
    await run()
    expect(await refused()).toEqual([undefined, undefined])
  })

  it('a late answer to a key replaced meanwhile says nothing of the new one, whichever it is', async () => {
    refusing = true
    await run()
    for (const accepted of [true, false]) {
      services.plugins.keyAnswered(CO, 'sample-hub', `${keyId}.before`, accepted)
      expect(await refused()).toEqual([true, true])
    }
  })

  it('what was said of the key cannot be kept: the call it answered goes on', async () => {
    refusing = true
    await run()
    refusing = false
    db.exec("CREATE TRIGGER kr_broken BEFORE DELETE ON plugin_key_refusals BEGIN SELECT RAISE(ABORT, 'broken'); END")
    try {
      expect(await run()).toMatchObject({ ok: true, value: { status: 'complete' } })
    } finally { db.exec('DROP TRIGGER kr_broken') }
  })

  it('the connector turned off: the notice is not shown (nothing is asked of the service any more)', async () => {
    refusing = true
    await run()
    expect(told(owner)).toHaveLength(1)
    expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: false })).ok).toBe(true)
    expect(told(owner)).toEqual([])
    expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: true })).ok).toBe(true)
  })
})
