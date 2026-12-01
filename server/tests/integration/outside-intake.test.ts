/**
 * The outside intake end to end (`.claude/rules/outside-events.md`, PR 1): the public mouth with the real
 * services, database, vault and plugin shelf (the fixture connector `sample-portal`, which declares `events` and a
 * `signature`), and the owners' / admins' API.
 *
 * Guards (each mutation-checked; the PR names the survivors):
 * - nothing unsigned, wrongly signed, stale, from the future, signed with another intake's secret or sent to another
 *   company's intake is kept, and each answers the same empty 401;
 * - the same outside event is kept once (a second delivery answers 200 `duplicate`);
 * - a type the declaration does not name is refused, a field it does not name is dropped, a declared field of the
 *   wrong shape refuses the envelope;
 * - the intake's switch, the connector's and the operator's stop file each stop the next delivery (503, nothing
 *   kept), but only after the signature (unsigned stays 401);
 * - a new secret stops the old one at once;
 * - the per-intake limit refuses (429) without keeping; a body over the size answers 413;
 * - only owners and admins manage intakes; the secret is answered only by create / rotate and stored only sealed.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chmodSync, cpSync, rmSync, writeFileSync } from 'fs'
import { createHmac, randomBytes } from 'crypto'
import { join } from 'path'
import { PLUGIN_FIXTURES } from '../helpers/plugin-packages'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { OUTSIDE_PER_MINUTE } from '../../src/services/outside-intake'

const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'oi-co'
const CO2 = 'oi-co2'
const HOST = 'portal.sample.example'
const SIG = 'X-Sample-Signature'
const TS = 'X-Sample-Timestamp'
const ts = () => new Date().toISOString()
const owner = (co: string) => ({ companyId: co, userId: `${co}-owner`, role: 'owner' })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any, services: any, db: any
let kekDir: string, shelfDir: string
let intake: { id: string; secret: string }
let intake2: { id: string; secret: string }

const nowSec = () => Math.floor(Date.now() / 1000)
const sign = (secret: string, timestamp: string, body: string) => `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`, 'utf8').digest('hex')}`
let seq = 0
const envelope = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ id: `evt_${++seq}`, type: 'recovered', occurred_at: '2026-12-01T09:00:00Z', data: { person_ref: 'P-1', kind: 'paid' }, ...over })

async function send(opts: { co?: string; intakeId?: string; body?: string; secret?: string; timestamp?: string; signature?: string | null; headers?: Record<string, string> } = {}) {
  const body = opts.body ?? envelope()
  const timestamp = opts.timestamp ?? String(nowSec())
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(opts.headers ?? {}) }
  headers[TS] = timestamp
  if (opts.signature !== null) headers[SIG] = opts.signature ?? sign(opts.secret ?? intake.secret, timestamp, body)
  const res: Response = await app.request(`/api/outside-events/${opts.co ?? CO}/${opts.intakeId ?? intake.id}`, { method: 'POST', headers, body })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) as Json : null, retryAfter: res.headers.get('retry-after') }
}
async function call(user: string | null, method: string, path: string, body?: unknown) {
  currentUser.id = user
  const res: Response = await app.request(`/api/companies/${CO}${path}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const events = (co = CO) => db.prepare('SELECT * FROM outside_events WHERE company_id = ? ORDER BY received_at, id').all(co) as Json[]
const clearEvents = () => db.prepare('DELETE FROM outside_events').run()

beforeAll(async () => {
  kekDir = makeTempDir('acb-oi-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  shelfDir = makeTempDir('acb-oi-shelf-')
  cpSync(join(PLUGIN_FIXTURES, 'sample-portal'), join(shelfDir, 'sample-portal@1.0.0'), { recursive: true })
  Object.assign(process.env, { BROKER_KEK_FILE: join(kekDir, 'kek'), PLUGINS_DIR: shelfDir })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const { Hono } = await import('hono')
  const routes = await import('../../src/routes/outside-events')
  app = new Hono()
  app.route('/api/outside-events', routes.outsideEventsRoute)
  app.route('/api/companies/:companyId', routes.outsideIntakesRoute)
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toContain('sample-portal@1.0.0')

  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  for (const co of [CO, CO2]) {
    db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, `${co}-owner`, ts(), ts())
    ensureCompanyScope(db, co)
    for (const [u, r] of [[`${co}-owner`, 'owner'], [`${co}-admin`, 'admin'], [`${co}-member`, 'member']]) {
      db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, co, r, ts(), ts())
    }
    const audience = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }
    const key = await services.keyBroker.create(owner(co), { service: 'sample-portal', displayName: 'ポータル', secret: 'pat-fake-NOT-REAL-outside-0123456789', audience, destinations: { hosts: [HOST], pathPrefixes: [], models: [] } })
    expect(key.ok, JSON.stringify(key)).toBe(true)
    const installed = await services.plugins.install(owner(co), 'sample-portal', { version: '1.0.0', keyId: key.value.keys[0].id })
    expect(installed.ok, JSON.stringify(installed)).toBe(true)
    const on = await services.plugins.setEnabled(owner(co), 'sample-portal', { enabled: true })
    expect(on.ok, JSON.stringify(on)).toBe(true)
  }

  const made = await call(`${CO}-owner`, 'POST', '/outside-intakes', { pluginId: 'sample-portal' })
  expect(made.status, JSON.stringify(made.body)).toBe(200)
  intake = { id: made.body.data.intake.id, secret: made.body.data.secret }
  const made2 = await services.outsideIntake.create(owner(CO2), { pluginId: 'sample-portal' })
  expect(made2.ok).toBe(true)
  intake2 = { id: made2.value.intake.id, secret: made2.value.secret }
})

afterAll(() => {
  rmSync(kekDir, { recursive: true, force: true })
  rmSync(shelfDir, { recursive: true, force: true })
})

describe('managing intakes (owners and admins)', () => {
  it('answers the secret once, keeps it only sealed, and gives one intake per connector', async () => {
    expect(intake.secret).toMatch(/^[0-9a-f]{64}$/)
    const list = await call(`${CO}-admin`, 'GET', '/outside-intakes')
    expect(list.status).toBe(200)
    expect(list.body.data.intakes).toHaveLength(1)
    const view = list.body.data.intakes[0]
    expect(view).toMatchObject({ id: intake.id, pluginId: 'sample-portal', enabled: true, problem: null, label: '見本のポータル' })
    expect(view.url).toMatch(new RegExp(`/api/outside-events/${CO}/${intake.id}$`))
    expect(view.eventTypes).toEqual(['recovered', 'unused_event'])
    expect(JSON.stringify(list.body)).not.toContain(intake.secret)
    const stored = JSON.stringify(db.prepare('SELECT * FROM outside_intakes').all())
    expect(stored).not.toContain(intake.secret)
    expect(stored).not.toContain(intake2.secret)
    expect((await call(`${CO}-owner`, 'POST', '/outside-intakes', { pluginId: 'sample-portal' })).body.code).toBe('INTAKE_EXISTS')
  })

  it('the database refuses an event under another company\'s intake, and a row moving company', () => {
    const at = new Date().toISOString()
    expect(() => db.prepare(`INSERT INTO outside_events (id, company_id, plugin_id, connection_id, intake_id, external_id, type, occurred_at, received_at, fields)
      VALUES ('x-1', ?, 'sample-portal', 'c', ?, 'x-1', 'recovered', ?, ?, '{}')`).run(CO, intake2.id, at, at)).toThrow(/its own company/)
    expect(() => db.prepare('UPDATE outside_intakes SET company_id = ? WHERE id = ?').run(CO2, intake.id)).toThrow(/never moves/)
  })

  it('refuses members, and a connector without a signature or not installed', async () => {
    expect((await call(`${CO}-member`, 'GET', '/outside-intakes')).status).toBe(403)
    expect((await call(`${CO}-member`, 'POST', '/outside-intakes', { pluginId: 'sample-portal' })).status).toBe(403)
    expect((await call(`${CO}-member`, 'PUT', `/outside-intakes/${intake.id}/enabled`, { enabled: false })).status).toBe(403)
    expect((await call(`${CO}-member`, 'POST', `/outside-intakes/${intake.id}/secret`)).status).toBe(403)
    const missing = await call(`${CO}-owner`, 'POST', '/outside-intakes', { pluginId: 'nothing-here' })
    expect(missing.status).toBe(409)
    expect(missing.body).toMatchObject({ code: 'INTAKE_NOT_POSSIBLE', problem: 'connector-missing' })
  })
})

describe('the public mouth', () => {
  it('keeps a signed event once, with only its declared fields', async () => {
    clearEvents()
    const body = envelope({ id: 'evt_once', data: { person_ref: 'P-9', kind: 'paid', undeclared: 'drop me', subject: 'not kept' }, extra: 'ignored' })
    const first = await send({ body })
    expect(first).toMatchObject({ status: 200, body: { ok: true } })
    expect(first.body.duplicate).toBeUndefined()
    const second = await send({ body })
    expect(second).toMatchObject({ status: 200, body: { ok: true, duplicate: true } })
    const rows = events()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ plugin_id: 'sample-portal', intake_id: intake.id, external_id: 'evt_once', type: 'recovered', occurred_at: '2026-12-01T09:00:00.000Z', state: 'received' })
    expect(JSON.parse(rows[0].fields)).toEqual({ person_ref: 'P-9', kind: 'paid' })
    expect(JSON.stringify(rows)).not.toContain('drop me')
    // The same outside id from another company is that company's own event.
    expect((await send({ co: CO2, intakeId: intake2.id, secret: intake2.secret, body })).body).toEqual({ ok: true })
    expect(events(CO2)).toHaveLength(1)
    const listed = await call(`${CO}-owner`, 'GET', '/outside-intakes')
    expect(listed.body.data.events.map((e: Json) => e.externalId)).toEqual(['evt_once'])
  })

  it('answers the same empty 401 to anything not signed by this intake, and keeps nothing', async () => {
    clearEvents()
    const body = envelope()
    const t = String(nowSec())
    const good = sign(intake.secret, t, body)
    const flipped = good.slice(0, -1) + (good.endsWith('0') ? '1' : '0')
    const cases = [
      await send({ body, timestamp: t, signature: flipped }),
      await send({ body, timestamp: t, signature: null }),
      await send({ body, timestamp: t, signature: good.replace('sha256=', 'v0=') }),
      await send({ body: `${body} `, timestamp: t, signature: good }),
      await send({ body, timestamp: String(nowSec() - 6 * 60), secret: intake.secret }),
      await send({ body, timestamp: String(nowSec() + 6 * 60), secret: intake.secret }),
      await send({ body, secret: intake2.secret }),
      await send({ body, intakeId: intake2.id, secret: intake2.secret }),
      await send({ body, co: CO2, intakeId: intake.id }),
      await send({ body, intakeId: 'nosuch' }),
      await send({ body, co: 'no%20such' }),
    ]
    for (const c of cases) expect(c).toEqual({ status: 401, body: null, retryAfter: null })
    expect(events()).toHaveLength(0)
    expect(events(CO2)).toHaveLength(0)
    // Within the window either side is fine.
    expect((await send({ timestamp: String(nowSec() - 4 * 60) })).status).toBe(200)
    expect((await send({ timestamp: String(nowSec() + 4 * 60) })).status).toBe(200)
  })

  it('refuses a type the declaration does not name and an envelope of the wrong shape', async () => {
    clearEvents()
    expect(await send({ body: envelope({ type: 'payment_failed' }) })).toMatchObject({ status: 400, body: { error: 'UNKNOWN_EVENT_TYPE' } })
    expect(await send({ body: envelope({ id: undefined }) })).toMatchObject({ status: 400, body: { error: 'BAD_ENVELOPE' } })
    expect(await send({ body: envelope({ occurred_at: 'yesterday' }) })).toMatchObject({ status: 400, body: { error: 'BAD_ENVELOPE' } })
    expect(await send({ body: envelope({ data: { person_ref: { nested: true } } }) })).toMatchObject({ status: 400, body: { error: 'BAD_ENVELOPE' } })
    expect(await send({ body: 'not json' })).toMatchObject({ status: 400, body: { error: 'BAD_ENVELOPE' } })
    expect(events()).toHaveLength(0)
  })

  it('stops at the intake\'s switch, the connector\'s and the operator\'s stop file — after the signature', async () => {
    clearEvents()
    const expectStopped = async () => {
      expect(await send()).toEqual({ status: 503, body: { error: 'STOPPED' }, retryAfter: '300' })
      expect((await send({ signature: null })).status).toBe(401)
      expect(events()).toHaveLength(0)
    }
    expect((await call(`${CO}-owner`, 'PUT', `/outside-intakes/${intake.id}/enabled`, { enabled: false })).body.data).toMatchObject({ enabled: false, problem: 'off' })
    await expectStopped()
    expect((await call(`${CO}-admin`, 'PUT', `/outside-intakes/${intake.id}/enabled`, { enabled: true })).body.data).toMatchObject({ enabled: true, problem: null })

    expect((await services.plugins.setEnabled(owner(CO), 'sample-portal', { enabled: false })).ok).toBe(true)
    await expectStopped()
    expect((await call(`${CO}-owner`, 'GET', '/outside-intakes')).body.data.intakes[0].problem).toBe('connector-off')
    expect((await services.plugins.setEnabled(owner(CO), 'sample-portal', { enabled: true })).ok).toBe(true)

    writeFileSync(join(shelfDir, 'stopped'), 'sample-portal\n')
    try { await expectStopped() } finally { rmSync(join(shelfDir, 'stopped'), { force: true }) }

    expect((await send()).status).toBe(200)
  })

  it('reads nothing for a connector whose package changed since it was installed (the same 401)', async () => {
    clearEvents()
    const was = (db.prepare("SELECT fingerprint FROM plugin_installs WHERE company_id = ? AND plugin_id = 'sample-portal'").get(CO) as Json).fingerprint
    db.prepare("UPDATE plugin_installs SET fingerprint = 'changed' WHERE company_id = ? AND plugin_id = 'sample-portal'").run(CO)
    try {
      expect(await send()).toEqual({ status: 401, body: null, retryAfter: null })
      expect((await call(`${CO}-owner`, 'GET', '/outside-intakes')).body.data.intakes[0].problem).toBe('package-changed')
    } finally {
      db.prepare("UPDATE plugin_installs SET fingerprint = ? WHERE company_id = ? AND plugin_id = 'sample-portal'").run(was, CO)
    }
    expect(events()).toHaveLength(0)
  })

  it('a stop or a new secret made while a delivery waits wins over it (read again before the write)', async () => {
    clearEvents()
    const spy = vi.spyOn(services.pluginShelf, 'isStopped')
    try {
      spy.mockImplementationOnce(async () => { db.prepare('UPDATE outside_intakes SET enabled = 0 WHERE id = ?').run(intake.id); return false })
      expect((await send()).status).toBe(503)
      db.prepare('UPDATE outside_intakes SET enabled = 1 WHERE id = ?').run(intake.id)
      spy.mockImplementationOnce(async () => { db.prepare("UPDATE plugin_installs SET enabled = 0 WHERE company_id = ? AND plugin_id = 'sample-portal'").run(CO); return false })
      expect((await send()).status).toBe(503)
      db.prepare("UPDATE plugin_installs SET enabled = 1 WHERE company_id = ? AND plugin_id = 'sample-portal'").run(CO)
      let fresh = ''
      spy.mockImplementationOnce(async () => { fresh = (await services.outsideIntake.rotateSecret(owner(CO), intake.id)).value.secret; return false })
      expect((await send()).status).toBe(401)
      intake.secret = fresh
    } finally { spy.mockRestore() }
    expect(events()).toHaveLength(0)
    expect((await send()).status).toBe(200)
  })

  it('a secret made for one outside account authenticates nothing after the connector moved to another, until renewed', async () => {
    clearEvents()
    const conn = (db.prepare("SELECT connection_id FROM plugin_installs WHERE company_id = ? AND plugin_id = 'sample-portal'").get(CO) as Json).connection_id
    db.prepare("UPDATE plugin_installs SET connection_id = 'conn-new' WHERE company_id = ? AND plugin_id = 'sample-portal'").run(CO)
    try {
      expect(await send()).toEqual({ status: 401, body: null, retryAfter: null })
      expect((await call(`${CO}-owner`, 'GET', '/outside-intakes')).body.data.intakes[0].problem).toBe('connection-changed')
      intake.secret = (await call(`${CO}-owner`, 'POST', `/outside-intakes/${intake.id}/secret`)).body.data.secret
      expect((await send()).status).toBe(200)
      expect(events().map((e: Json) => e.connection_id)).toEqual(['conn-new'])
    } finally {
      db.prepare("UPDATE plugin_installs SET connection_id = ? WHERE company_id = ? AND plugin_id = 'sample-portal'").run(conn, CO)
      intake.secret = (await call(`${CO}-owner`, 'POST', `/outside-intakes/${intake.id}/secret`)).body.data.secret
    }
    expect((await send()).status).toBe(200)
  })

  it('a secret that no longer opens shows as a problem and takes nothing', async () => {
    clearEvents()
    const was = (db.prepare('SELECT secret_sealed FROM outside_intakes WHERE id = ?').get(intake.id) as Json).secret_sealed
    db.prepare('UPDATE outside_intakes SET secret_sealed = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(was), tag: 'AAAAAAAAAAAAAAAAAAAAAA==' }), intake.id)
    try {
      expect((await send()).status).toBe(401)
      expect((await call(`${CO}-owner`, 'GET', '/outside-intakes')).body.data.intakes[0].problem).toBe('secret-unreadable')
    } finally { db.prepare('UPDATE outside_intakes SET secret_sealed = ? WHERE id = ?').run(was, intake.id) }
    expect(events()).toHaveLength(0)
  })

  it('a new secret stops the old one at once', async () => {
    const old = intake.secret
    const rotated = await call(`${CO}-owner`, 'POST', `/outside-intakes/${intake.id}/secret`)
    expect(rotated.status).toBe(200)
    const fresh = rotated.body.data.secret as string
    expect(fresh).toMatch(/^[0-9a-f]{64}$/)
    expect(fresh).not.toBe(old)
    expect((await send({ secret: old })).status).toBe(401)
    intake.secret = fresh
    expect((await send()).status).toBe(200)
  })

  it('refuses over the per-intake limit without keeping, and a body over the size', async () => {
    clearEvents()
    const at = new Date().toISOString()
    const add = db.prepare(`INSERT INTO outside_events (id, company_id, plugin_id, connection_id, intake_id, external_id, type, occurred_at, received_at, fields)
      VALUES (?, ?, 'sample-portal', 'c', ?, ?, 'recovered', ?, ?, '{}')`)
    for (let i = 0; i < OUTSIDE_PER_MINUTE; i++) add.run(`fill-${i}`, CO, intake.id, `fill-${i}`, at, at)
    const over = await send({ body: envelope({ id: 'evt_over' }) })
    expect(over).toEqual({ status: 429, body: { error: 'OVER_LIMIT' }, retryAfter: '60' })
    expect(events().some((e: Json) => e.external_id === 'evt_over')).toBe(false)
    // A second delivery of what is already kept is still "done", whatever the limit says (the sender stops retrying).
    db.prepare("UPDATE outside_events SET connection_id = ? WHERE company_id = ? AND external_id = 'fill-0'")
      .run((db.prepare("SELECT connection_id FROM plugin_installs WHERE company_id = ? AND plugin_id = 'sample-portal'").get(CO) as Json).connection_id, CO)
    expect((await send({ body: envelope({ id: 'fill-0' }) })).body).toEqual({ ok: true, duplicate: true })
    clearEvents()

    // The company's day counts every intake (and the server's own polling later: intake_id NULL).
    for (let i = 0; i < 5000; i++) add.run(`day-${i}`, CO, null, `day-${i}`, at, at)
    expect(await send({ body: envelope({ id: 'evt_day' }) })).toMatchObject({ status: 429, body: { error: 'OVER_LIMIT' } })
    clearEvents()
    // What was received over 30 days ago is forgotten when the next event is taken.
    const old = new Date(Date.now() - 31 * 24 * 3_600_000).toISOString()
    add.run('old-1', CO, intake.id, 'old-1', old, old)
    expect((await send()).status).toBe(200)
    expect(events().some((e: Json) => e.external_id === 'old-1')).toBe(false)
    clearEvents()

    // Bytes that are not UTF-8 were not signed as the standard says.
    const bad = Buffer.concat([Buffer.from('{"id":"evt_x","type":"recovered","occurred_at":"2026-12-01T09:00:00Z","data":{"kind":"'), Buffer.from([0xff, 0xfe]), Buffer.from('"}}')])
    const t = String(nowSec())
    const sig = `sha256=${createHmac('sha256', intake.secret).update(Buffer.concat([Buffer.from(`${t}.`), bad])).digest('hex')}`
    const res: Response = await app.request(`/api/outside-events/${CO}/${intake.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json', [TS]: t, [SIG]: sig }, body: bad })
    expect(res.status).toBe(401)
    expect(events()).toHaveLength(0)

    const big = envelope({ data: { person_ref: 'P-1', kind: 'x'.repeat(70 * 1024) } })
    expect((await send({ body: big })).status).toBe(413)
    expect(events()).toHaveLength(0)
  })
})
