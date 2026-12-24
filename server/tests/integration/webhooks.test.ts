/**
 * Webhooks end to end (`.claude/rules/webhooks.md`, PR 1): the public mouth with the real services, database, vault
 * and plugin shelf (the fixture connector `sample-inbox`: Standard Webhooks, typed event fields), and the owners' /
 * admins' API.
 *
 * Guards (each mutation-checked; the PR names the survivors):
 * - nothing unsigned, wrongly signed, stale, from the future, signed with another endpoint's secret, sent to an
 *   unknown id or to another company's endpoint is kept, and each answers the same empty 401;
 * - the signed `webhook-id` is the envelope's id; the same outside event is kept once (a second delivery: 200 duplicate);
 * - a type not declared, a version not read, a missing required field, free text in a typed field are refused;
 * - the endpoint's switch, the connector's and the operator's stop file each stop the next delivery (503), after the
 *   signature only; a package changed or a new connection takes nothing (401) and shows why;
 * - a normal rotation keeps the old secret for its grace; a revocation stops it at once; a stale version is refused;
 *   a stop, a revocation or a connector switched off while a delivery waits wins over it;
 * - both limits refuse without keeping; retention runs without new arrivals; a body over the size answers 413;
 * - only owners and admins manage endpoints; the secret is answered only by create / rotate / revoke, stored only
 *   sealed; every change leaves one history line.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chmodSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { createHmac, randomBytes } from 'crypto'
import { join } from 'path'
import { PLUGIN_FIXTURES } from '../helpers/plugin-packages'
import { vaultDown } from '../helpers/vault-down'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { OUTSIDE_PER_DAY, OUTSIDE_PER_MINUTE } from '../../src/services/webhooks'

const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'wh-co'
const CO2 = 'wh-co2'
const PLUGIN = 'sample-inbox'
const ts = () => new Date().toISOString()
const owner = (co: string) => ({ companyId: co, userId: `${co}-owner`, role: 'owner' })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any, services: any, db: any
let kekDir: string, shelfDir: string
let endpoint: { id: string; secret: string; version: number }
let endpoint2: { id: string; secret: string; version: number }

const nowSec = () => Math.floor(Date.now() / 1000)
const sign = (secret: string, id: string, timestamp: string, body: string) =>
  `v1,${createHmac('sha256', Buffer.from(secret.slice('whsec_'.length), 'base64')).update(`${id}.${timestamp}.${body}`, 'utf8').digest('base64')}`
let seq = 0
const envelope = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ id: `evt_${++seq}`, version: 1, type: 'mail_arrived', occurred_at: '2026-12-01T09:00:00Z', data: { thread_ref: 'T-1', queue: 'cs' }, ...over })
const idOf = (body: string) => { try { return JSON.parse(body).id as string } catch { return 'evt_x' } }

async function send(opts: { endpointId?: string; body?: string | Buffer; secret?: string; timestamp?: string; webhookId?: string; signature?: string | null } = {}) {
  const body = opts.body ?? envelope()
  const text = typeof body === 'string' ? body : ''
  const timestamp = opts.timestamp ?? String(nowSec())
  const webhookId = opts.webhookId ?? idOf(text)
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'webhook-id': webhookId, 'webhook-timestamp': timestamp }
  if (opts.signature !== null) headers['webhook-signature'] = opts.signature ?? sign(opts.secret ?? endpoint.secret, webhookId, timestamp, text)
  const res: Response = await app.request(`/api/webhooks/${opts.endpointId ?? endpoint.id}`, { method: 'POST', headers, body })
  const out = await res.text()
  return { status: res.status, body: out ? JSON.parse(out) as Json : null, retryAfter: res.headers.get('retry-after') }
}
async function call(user: string | null, method: string, path: string, body?: unknown) {
  currentUser.id = user
  const res: Response = await app.request(`/api/companies/${CO}${path}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const events = (co = CO) => db.prepare('SELECT * FROM outside_events WHERE company_id = ? ORDER BY received_at, id').all(co) as Json[]
const clearEvents = () => db.prepare('DELETE FROM outside_events').run()
const install = (co = CO) => db.prepare('SELECT * FROM plugin_installs WHERE company_id = ? AND plugin_id = ?').get(co, PLUGIN) as Json
const setInstall = (column: string, value: unknown, co = CO) => db.prepare(`UPDATE plugin_installs SET ${column} = ? WHERE company_id = ? AND plugin_id = ?`).run(value, co, PLUGIN)
const problem = async () => (await call(`${CO}-owner`, 'GET', '/webhook-endpoints')).body.data.endpoints[0].problem
const rotate = async (kind: 'secret' | 'revoke') => {
  const r = await call(`${CO}-owner`, 'POST', `/webhook-endpoints/${endpoint.id}/${kind}`, { secretVersion: endpoint.version })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  endpoint.version = r.body.data.endpoint.secretVersion
  return r.body.data.secret as string
}

beforeAll(async () => {
  kekDir = makeTempDir('acb-wh-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  shelfDir = makeTempDir('acb-wh-shelf-')
  cpSync(join(PLUGIN_FIXTURES, 'sample-inbox'), join(shelfDir, 'sample-inbox@1.0.0'), { recursive: true })
  cpSync(join(PLUGIN_FIXTURES, 'sample-portal'), join(shelfDir, 'sample-portal@1.0.0'), { recursive: true })
  // Two near copies, each missing one thing the endpoint needs: Standard Webhooks, or a shape on every event field.
  const inbox = readFileSync(join(PLUGIN_FIXTURES, 'sample-inbox', 'plugin.yaml'), 'utf8')
  for (const [id, text] of [
    ['sample-inbox-old', inbox.replace('signature: { scheme: standard_webhooks, max_age: 5m }', 'signature: { scheme: hmac_sha256_ts_body, header: X-Sig, timestamp_header: X-Time, max_age: 5m }')],
    ['sample-inbox-untyped', inbox.replace('priority: { class: normal, keep: summary, kind: number }', 'priority: { class: normal, keep: summary }')],
  ] as const) {
    mkdirSync(join(shelfDir, `${id}@1.0.0`))
    writeFileSync(join(shelfDir, `${id}@1.0.0`, 'plugin.yaml'), text.replace('id: sample-inbox', `id: ${id}`).replace('service: sample-inbox', `service: ${id}`).replace('inbox.sample.example', `${id}.sample.example`))
  }
  Object.assign(process.env, { BROKER_KEK_FILE: join(kekDir, 'kek'), PLUGINS_DIR: shelfDir })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const { Hono } = await import('hono')
  const routes = await import('../../src/routes/webhooks')
  app = new Hono()
  app.route('/api/webhooks', routes.webhookRoute)
  app.route('/api/companies/:companyId', routes.webhookEndpointsRoute)
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toContain('sample-inbox@1.0.0')

  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  const audience = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }
  for (const co of [CO, CO2]) {
    db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, `${co}-owner`, ts(), ts())
    ensureCompanyScope(db, co)
    for (const [u, r] of [[`${co}-owner`, 'owner'], [`${co}-admin`, 'admin'], [`${co}-member`, 'member']]) {
      db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, co, r, ts(), ts())
    }
    for (const [plugin, host] of [[PLUGIN, 'inbox.sample.example'], ['sample-portal', 'portal.sample.example'],
      ['sample-inbox-old', 'sample-inbox-old.sample.example'], ['sample-inbox-untyped', 'sample-inbox-untyped.sample.example']]) {
      const key = await services.keyBroker.create(owner(co), { service: plugin, displayName: plugin, secret: `pat-fake-NOT-REAL-${plugin}-0123456789`, audience, destinations: { hosts: [host], pathPrefixes: [], models: [] } })
      expect(key.ok, JSON.stringify(key)).toBe(true)
      const keyId = key.value.keys.find((k: Json) => k.service === plugin).id
      const installed = await services.plugins.install(owner(co), plugin, { version: '1.0.0', keyId })
      expect(installed.ok, JSON.stringify(installed)).toBe(true)
    }
    const on = await services.plugins.setEnabled(owner(co), PLUGIN, { enabled: true })
    expect(on.ok, JSON.stringify(on)).toBe(true)
  }

  const made = await call(`${CO}-owner`, 'POST', '/webhook-endpoints', { pluginId: PLUGIN })
  expect(made.status, JSON.stringify(made.body)).toBe(200)
  endpoint = { id: made.body.data.endpoint.id, secret: made.body.data.secret, version: 1 }
  const made2 = await services.webhooks.create(owner(CO2), { pluginId: PLUGIN })
  expect(made2.ok).toBe(true)
  endpoint2 = { id: made2.value.endpoint.id, secret: made2.value.secret, version: 1 }
})

afterAll(() => {
  rmSync(kekDir, { recursive: true, force: true })
  rmSync(shelfDir, { recursive: true, force: true })
})

describe('managing endpoints (owners and admins)', () => {
  it('answers the secret once, keeps it only sealed, gives one endpoint per connector and records it', async () => {
    expect(endpoint.secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/)
    // The id is the whole address: `wh_` + 256 random bits, no company in it.
    expect(endpoint.id).toMatch(/^wh_[A-Za-z0-9_-]{43}$/)
    const list = await call(`${CO}-admin`, 'GET', '/webhook-endpoints')
    expect(list.status).toBe(200)
    const view = list.body.data.endpoints[0]
    expect(view).toMatchObject({ id: endpoint.id, pluginId: PLUGIN, enabled: true, problem: null, label: '見本の受信箱', secretVersion: 1, previousValidUntil: null })
    expect(view.url).toMatch(new RegExp(`/api/webhooks/${endpoint.id}$`))
    expect(view.url).not.toContain(CO)
    expect(view.eventTypes).toEqual(['mail_arrived', 'thread_closed'])
    expect(JSON.stringify(list.body)).not.toContain(endpoint.secret.slice(6))
    const stored = JSON.stringify(db.prepare('SELECT * FROM webhook_endpoints').all()) + JSON.stringify(db.prepare('SELECT * FROM plugin_history').all())
    expect(stored).not.toContain(endpoint.secret.slice(6))
    expect(stored).not.toContain(endpoint2.secret.slice(6))
    expect((await call(`${CO}-owner`, 'POST', '/webhook-endpoints', { pluginId: PLUGIN })).body.code).toBe('WEBHOOK_ENDPOINT_EXISTS')
    const history = db.prepare("SELECT action, change FROM plugin_history WHERE company_id = ? AND plugin_id = ? AND action LIKE 'webhook-%'").all(CO, PLUGIN) as Json[]
    expect(history.map(h => h.action)).toContain('webhook-create')
  })

  it('refuses members, a connector not installed, and one without Standard Webhooks', async () => {
    expect((await call(`${CO}-member`, 'GET', '/webhook-endpoints')).status).toBe(403)
    expect((await call(`${CO}-member`, 'POST', '/webhook-endpoints', { pluginId: PLUGIN })).status).toBe(403)
    expect((await call(`${CO}-member`, 'PUT', `/webhook-endpoints/${endpoint.id}/enabled`, { enabled: false })).status).toBe(403)
    expect((await call(`${CO}-member`, 'POST', `/webhook-endpoints/${endpoint.id}/secret`, { secretVersion: 1 })).status).toBe(403)
    expect((await call(`${CO}-member`, 'POST', `/webhook-endpoints/${endpoint.id}/revoke`, { secretVersion: 1 })).status).toBe(403)
    expect((await call(`${CO}-owner`, 'POST', '/webhook-endpoints', { pluginId: 'nothing-here' })).body).toMatchObject({ code: 'WEBHOOK_NOT_POSSIBLE', problem: 'connector-missing' })
    // sample-portal declares the older scheme and untyped event fields.
    expect((await call(`${CO}-owner`, 'POST', '/webhook-endpoints', { pluginId: 'sample-portal' })).body).toMatchObject({ code: 'WEBHOOK_NOT_POSSIBLE', problem: 'no-signature' })
    // Each alone is enough to refuse: the older scheme with typed fields, Standard Webhooks with one untyped field.
    expect((await call(`${CO}-owner`, 'POST', '/webhook-endpoints', { pluginId: 'sample-inbox-old' })).body).toMatchObject({ code: 'WEBHOOK_NOT_POSSIBLE', problem: 'no-signature' })
    expect((await call(`${CO}-owner`, 'POST', '/webhook-endpoints', { pluginId: 'sample-inbox-untyped' })).body).toMatchObject({ code: 'WEBHOOK_NOT_POSSIBLE', problem: 'no-signature' })
  })

  it('the database refuses an event under another company\'s endpoint, and a row moving company', () => {
    const at = new Date().toISOString()
    expect(() => db.prepare(`INSERT INTO outside_events (id, company_id, plugin_id, plugin_version, plugin_fingerprint, connection_id, endpoint_id, external_id,
      envelope_version, type, occurred_at, received_at, fields) VALUES ('x-1', ?, ?, '1.0.0', 'f', 'c', ?, 'x-1', 1, 'mail_arrived', ?, ?, '{}')`)
      .run(CO, PLUGIN, endpoint2.id, at, at)).toThrow(/its own company/)
    expect(() => db.prepare('UPDATE webhook_endpoints SET company_id = ? WHERE id = ?').run(CO2, endpoint.id)).toThrow(/never moves/)
  })
})

describe('the public mouth', () => {
  it('keeps a signed event once, with its declared fields, the envelope version and the package it came under', async () => {
    clearEvents()
    const body = envelope({ id: 'evt_once', data: { thread_ref: 'T-9', queue: 'sales', priority: 2, undeclared: 'drop me', subject: 'not kept' }, extra: 'ignored' })
    expect(await send({ body })).toMatchObject({ status: 200, body: { ok: true } })
    expect(await send({ body })).toMatchObject({ status: 200, body: { ok: true, duplicate: true } })
    const rows = events()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ plugin_id: PLUGIN, plugin_version: '1.0.0', plugin_fingerprint: install().fingerprint, endpoint_id: endpoint.id,
      external_id: 'evt_once', envelope_version: 1, type: 'mail_arrived', occurred_at: '2026-12-01T09:00:00.000Z', state: 'received' })
    expect(JSON.parse(rows[0].fields)).toEqual({ thread_ref: 'T-9', queue: 'sales', priority: 2 })
    expect(JSON.stringify(rows)).not.toContain('drop me')
    // The same outside id at another company is that company's own event.
    expect((await send({ endpointId: endpoint2.id, secret: endpoint2.secret, body })).body).toEqual({ ok: true })
    expect(events(CO2)).toHaveLength(1)
    // Looked up by its outside id; the newest page by default.
    expect((await call(`${CO}-owner`, 'GET', '/webhook-endpoints?eventId=evt_once')).body.data.events.map((e: Json) => e.externalId)).toEqual(['evt_once'])
    expect((await call(`${CO}-owner`, 'GET', '/webhook-endpoints?eventId=evt_none')).body.data.events).toEqual([])
    const listed = (await call(`${CO}-owner`, 'GET', '/webhook-endpoints')).body.data
    expect(listed.events.map((e: Json) => e.externalId)).toEqual(['evt_once'])
    expect(listed.endpoints[0].lastReceivedAt).toBe(rows[0].received_at)
  })

  it('a signed test event is kept and shown as a test, with nothing of its data', async () => {
    clearEvents()
    expect((await send({ body: envelope({ id: 'evt_test', type: 'acb.test', data: { note: 'hello' } }) })).status).toBe(200)
    const listed = (await call(`${CO}-owner`, 'GET', '/webhook-endpoints')).body.data.events
    expect(listed).toMatchObject([{ externalId: 'evt_test', type: 'acb.test', test: true, fields: {} }])
  })

  it('answers the same empty 401 to anything not signed by this endpoint, and keeps nothing', async () => {
    clearEvents()
    const body = envelope({ id: 'evt_401' })
    const t = String(nowSec())
    const good = sign(endpoint.secret, 'evt_401', t, body)
    const flipped = good.slice(0, -2) + (good.slice(-2, -1) === 'A' ? 'B' : 'A') + '='
    const cases = [
      await send({ body, timestamp: t, signature: flipped }),
      await send({ body, timestamp: t, signature: null }),
      await send({ body, timestamp: t, signature: `sha256=${'a'.repeat(64)}` }),
      await send({ body: `${body} `, timestamp: t, signature: good }),
      // The signed id is part of what is signed: another webhook-id does not verify.
      await send({ body, timestamp: t, webhookId: 'evt_other', signature: good }),
      await send({ body, timestamp: String(nowSec() - 6 * 60) }),
      await send({ body, timestamp: String(nowSec() + 6 * 60) }),
      await send({ body, secret: endpoint2.secret }),
      // Another company's endpoint with this company's secret, and with no signature.
      await send({ body, endpointId: endpoint2.id }),
      await send({ body, endpointId: endpoint2.id, signature: null }),
      // No such endpoint: well-shaped (never issued) and ill-shaped.
      await send({ body, endpointId: `wh_${'A'.repeat(43)}` }),
      await send({ body, endpointId: 'nosuch' }),
    ]
    for (const c of cases) expect(c).toEqual({ status: 401, body: null, retryAfter: null })
    expect(events()).toHaveLength(0)
    expect(events(CO2)).toHaveLength(0)
    // Within the window either side is fine; a header holding several signatures passes when one is right.
    expect((await send({ timestamp: String(nowSec() - 4 * 60) })).status).toBe(200)
    expect((await send({ timestamp: String(nowSec() + 4 * 60) })).status).toBe(200)
    const b2 = envelope()
    expect((await send({ body: b2, timestamp: t, signature: `${flipped} ${sign(endpoint.secret, idOf(b2), t, b2)}` })).status).toBe(200)
  })

  it('accepts and does not use a type the declaration does not name: 200 ignored, nothing kept, its name counted', async () => {
    clearEvents()
    const before = (await call(`${CO}-owner`, 'GET', '/webhook-endpoints')).body.data.endpoints[0].ignored
    expect(await send({ body: envelope({ type: 'payment_failed', data: { amount: 'secret words', note: 'x' } }) })).toEqual({ status: 200, body: { ok: true, ignored: true }, retryAfter: null })
    expect(await send({ body: envelope({ type: 'payment_failed' }) })).toMatchObject({ status: 200, body: { ok: true, ignored: true } })
    expect(events()).toHaveLength(0)
    const after = (await call(`${CO}-owner`, 'GET', '/webhook-endpoints')).body.data.endpoints[0].ignored
    expect(after).toMatchObject({ count: (before?.count ?? 0) + 2, lastType: 'payment_failed' })
    expect(JSON.stringify(db.prepare('SELECT * FROM webhook_endpoints').all())).not.toContain('secret words')
    // Still only after the signature, and a malformed envelope of any type is refused, not ignored.
    expect((await send({ body: envelope({ type: 'payment_failed' }), signature: null })).status).toBe(401)
    expect(await send({ body: envelope({ type: 'payment_failed', version: 'one' }) })).toMatchObject({ status: 400, body: { error: 'BAD_ENVELOPE' } })
    expect(await send({ body: envelope({ type: 'not a name!' }) })).toMatchObject({ status: 400, body: { error: 'BAD_ENVELOPE' } })
    expect((await call(`${CO}-owner`, 'GET', '/webhook-endpoints')).body.data.endpoints[0].ignored.count).toBe(after.count)
  })

  it('refuses an envelope whose id is not the signed one, an unread version, a missing or free-text field of a declared type', async () => {
    clearEvents()
    expect(await send({ body: envelope({ id: 'evt_a' }), webhookId: 'evt_b' })).toMatchObject({ status: 400, body: { error: 'BAD_ENVELOPE' } })
    expect(await send({ body: envelope({ version: 2 }) })).toMatchObject({ status: 400, body: { error: 'UNSUPPORTED_VERSION' } })
    expect(await send({ body: envelope({ data: { queue: 'cs' } }) })).toMatchObject({ status: 400, body: { error: 'BAD_ENVELOPE' } })
    expect(await send({ body: envelope({ data: { thread_ref: 'customer@example.com' } }) })).toMatchObject({ status: 400, body: { error: 'BAD_ENVELOPE' } })
    expect(await send({ body: envelope({ data: { thread_ref: 'T-1', queue: 'どんな文でも' } }) })).toMatchObject({ status: 400, body: { error: 'BAD_ENVELOPE' } })
    expect(await send({ body: 'not json', webhookId: 'evt_x' })).toMatchObject({ status: 400, body: { error: 'BAD_ENVELOPE' } })
    expect(events()).toHaveLength(0)
  })

  it('stops at the endpoint\'s switch, the connector\'s and the operator\'s stop file — after the signature', async () => {
    clearEvents()
    const expectStopped = async () => {
      expect(await send()).toEqual({ status: 503, body: { error: 'STOPPED' }, retryAfter: '300' })
      expect((await send({ signature: null })).status).toBe(401)
      expect(events()).toHaveLength(0)
    }
    expect((await call(`${CO}-owner`, 'PUT', `/webhook-endpoints/${endpoint.id}/enabled`, { enabled: false })).body.data).toMatchObject({ enabled: false, problem: 'off' })
    await expectStopped()
    expect((await call(`${CO}-admin`, 'PUT', `/webhook-endpoints/${endpoint.id}/enabled`, { enabled: true })).body.data).toMatchObject({ enabled: true, problem: null })
    const actions = (db.prepare("SELECT action FROM plugin_history WHERE company_id = ? AND action LIKE 'webhook-%' ORDER BY rowid").all(CO) as Json[]).map(h => h.action)
    expect(actions.slice(-2)).toEqual(['webhook-disable', 'webhook-enable'])

    expect((await services.plugins.setEnabled(owner(CO), PLUGIN, { enabled: false })).ok).toBe(true)
    await expectStopped()
    expect(await problem()).toBe('connector-off')
    expect((await services.plugins.setEnabled(owner(CO), PLUGIN, { enabled: true })).ok).toBe(true)

    writeFileSync(join(shelfDir, 'stopped'), `${PLUGIN}\n`)
    try { await expectStopped() } finally { rmSync(join(shelfDir, 'stopped'), { force: true }) }
    expect((await send()).status).toBe(200)
  })

  it('takes nothing for a connector whose package changed, or that moved to another outside account until a new secret', async () => {
    clearEvents()
    const was = install()
    setInstall('fingerprint', 'changed')
    try {
      expect(await send()).toEqual({ status: 401, body: null, retryAfter: null })
      expect(await problem()).toBe('package-changed')
    } finally { setInstall('fingerprint', was.fingerprint) }
    setInstall('connection_id', 'conn-new')
    try {
      expect(await send()).toEqual({ status: 401, body: null, retryAfter: null })
      expect(await problem()).toBe('connection-changed')
      // A new secret binds the new connection; the old one does not keep signing there (no grace across accounts).
      const old = endpoint.secret
      endpoint.secret = await rotate('secret')
      expect((await call(`${CO}-owner`, 'GET', '/webhook-endpoints')).body.data.endpoints[0].previousValidUntil).toBeNull()
      expect((await send({ secret: old })).status).toBe(401)
      expect((await send()).status).toBe(200)
      expect(events().map((e: Json) => e.connection_id)).toEqual(['conn-new'])
    } finally {
      setInstall('connection_id', was.connection_id)
      endpoint.secret = await rotate('revoke')
    }
    expect((await send()).status).toBe(200)
  })

  it('the vault out of reach: 503 with when to try again, shown apart from a broken secret, and taken once it is back', async () => {
    clearEvents()
    // Past the time an opened secret is kept: this one must be opened again.
    const realNow = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(realNow + 6 * 60_000)
    const down = vaultDown(services.brokerVault)
    try {
      const r = await send()
      expect([r.status, r.retryAfter]).toEqual([503, '60'])
      expect(await problem()).toBe('vault-unavailable')
      expect(events()).toHaveLength(0)
      down.back()
      expect((await send({ secret: endpoint2.secret })).status).toBe(401)
      expect((await send()).status).toBe(200)
      expect(await problem()).toBeNull()
    } finally { down.back(); clock.mockRestore() }
    clearEvents()
  })

  it('a secret that no longer opens shows as a problem and takes nothing', async () => {
    clearEvents()
    const was = (db.prepare('SELECT secret_sealed FROM webhook_endpoints WHERE id = ?').get(endpoint.id) as Json).secret_sealed
    db.prepare('UPDATE webhook_endpoints SET secret_sealed = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(was), tag: 'AAAAAAAAAAAAAAAAAAAAAA==' }), endpoint.id)
    try {
      expect((await send()).status).toBe(401)
      expect(await problem()).toBe('secret-unreadable')
    } finally { db.prepare('UPDATE webhook_endpoints SET secret_sealed = ? WHERE id = ?').run(was, endpoint.id) }
    expect(events()).toHaveLength(0)
  })
})

describe('rotating the secret', () => {
  it('a normal rotation keeps the old secret for its grace; a revocation stops it at once; a stale version is refused', async () => {
    clearEvents()
    const old = endpoint.secret
    const fresh = await rotate('secret')
    const view = (await call(`${CO}-owner`, 'GET', '/webhook-endpoints')).body.data.endpoints[0]
    expect(Date.parse(view.previousValidUntil) - Date.now()).toBeGreaterThan(23 * 3_600_000)
    expect((await send({ secret: old })).status).toBe(200)
    expect((await send({ secret: fresh })).status).toBe(200)
    // The grace is over: only the new one.
    db.prepare("UPDATE webhook_endpoints SET previous_valid_until = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(endpoint.id)
    expect((await send({ secret: old })).status).toBe(401)
    db.prepare("UPDATE webhook_endpoints SET previous_valid_until = '2999-01-01T00:00:00.000Z' WHERE id = ?").run(endpoint.id)
    expect((await send({ secret: old })).status).toBe(200)

    // Someone else rotated first: the one who saw version N is refused, nothing changed.
    const stale = await call(`${CO}-admin`, 'POST', `/webhook-endpoints/${endpoint.id}/revoke`, { secretVersion: endpoint.version - 1 })
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ code: 'WEBHOOK_SECRET_CHANGED', secretVersion: endpoint.version })
    expect((await send({ secret: fresh })).status).toBe(200)

    // Two at once from the same version: one wins, the other is refused (nothing it made signs).
    const both = await Promise.all([1, 2].map(() => services.webhooks.rotateSecret(owner(CO), endpoint.id, { secretVersion: endpoint.version })))
    expect(both.filter((r: Json) => r.ok)).toHaveLength(1)
    expect(both.find((r: Json) => !r.ok).body.code).toBe('WEBHOOK_SECRET_CHANGED')
    endpoint.version++
    const winner = both.find((r: Json) => r.ok).value.secret as string
    expect((await send({ secret: winner })).status).toBe(200)

    const revoked = await rotate('revoke')
    expect((await send({ secret: old })).status).toBe(401)
    expect((await send({ secret: fresh })).status).toBe(401)
    expect((await send({ secret: winner })).status).toBe(401)
    expect((await send({ secret: revoked })).status).toBe(200)
    endpoint.secret = revoked
    const history = (db.prepare("SELECT action, change FROM plugin_history WHERE company_id = ? AND action IN ('webhook-rotate', 'webhook-revoke') ORDER BY rowid").all(CO) as Json[])
    expect(history.slice(-2).map(h => h.action)).toEqual(['webhook-rotate', 'webhook-revoke'])
    expect(JSON.stringify(history)).not.toContain(fresh.slice(6))
  })

  it('a stop, a revocation or a connector switched off while a delivery waits wins over it; a normal rotation does not', async () => {
    clearEvents()
    const spy = vi.spyOn(services.pluginShelf, 'isStopped')
    try {
      spy.mockImplementationOnce(async () => { db.prepare('UPDATE webhook_endpoints SET enabled = 0 WHERE id = ?').run(endpoint.id); return false })
      expect((await send()).status).toBe(503)
      db.prepare('UPDATE webhook_endpoints SET enabled = 1 WHERE id = ?').run(endpoint.id)
      spy.mockImplementationOnce(async () => { setInstall('enabled', 0); return false })
      expect((await send()).status).toBe(503)
      setInstall('enabled', 1)
      // The connector's package or its outside account changed while it waited.
      const was = install()
      spy.mockImplementationOnce(async () => { setInstall('fingerprint', 'changed'); return false })
      expect((await send()).status).toBe(503)
      setInstall('fingerprint', was.fingerprint)
      spy.mockImplementationOnce(async () => { setInstall('connection_id', 'conn-moved'); return false })
      expect((await send()).status).toBe(503)
      setInstall('connection_id', was.connection_id)
      spy.mockImplementationOnce(async () => { db.prepare("UPDATE webhook_endpoints SET connection_id = 'conn-moved' WHERE id = ?").run(endpoint.id); return false })
      expect((await send()).status).toBe(401)
      db.prepare('UPDATE webhook_endpoints SET connection_id = ? WHERE id = ?').run(was.connection_id, endpoint.id)
      let next = ''
      spy.mockImplementationOnce(async () => { next = (await services.webhooks.rotateSecret(owner(CO), endpoint.id, { secretVersion: endpoint.version })).value.secret; endpoint.version++; return false })
      expect((await send()).status).toBe(200)
      endpoint.secret = next
      spy.mockImplementationOnce(async () => { next = (await services.webhooks.revokeSecret(owner(CO), endpoint.id, { secretVersion: endpoint.version })).value.secret; endpoint.version++; return false })
      expect((await send()).status).toBe(401)
      endpoint.secret = next
    } finally { spy.mockRestore() }
    expect(events()).toHaveLength(1)
    expect((await send()).status).toBe(200)
  })
})

describe('limits and retention', () => {
  it('refuses over each limit without keeping; a re-delivery of what is kept is still done; size and bytes', async () => {
    clearEvents()
    const at = new Date().toISOString()
    const conn = install().connection_id
    const add = db.prepare(`INSERT INTO outside_events (id, company_id, plugin_id, plugin_version, plugin_fingerprint, connection_id, endpoint_id, external_id,
      envelope_version, type, occurred_at, received_at, fields) VALUES (?, ?, ?, '1.0.0', 'f', ?, ?, ?, 1, 'mail_arrived', ?, ?, '{}')`)
    for (let i = 0; i < OUTSIDE_PER_MINUTE; i++) add.run(`fill-${i}`, CO, PLUGIN, conn, endpoint.id, `fill-${i}`, at, at)
    expect(await send({ body: envelope({ id: 'evt_over' }) })).toEqual({ status: 429, body: { error: 'OVER_LIMIT' }, retryAfter: '60' })
    expect(events().some((e: Json) => e.external_id === 'evt_over')).toBe(false)
    expect((await send({ body: envelope({ id: 'fill-0' }) })).body).toEqual({ ok: true, duplicate: true })
    clearEvents()
    // The company's day counts every endpoint (and the server's own polling later: endpoint_id NULL).
    for (let i = 0; i < OUTSIDE_PER_DAY; i++) add.run(`day-${i}`, CO, PLUGIN, 'elsewhere', null, `day-${i}`, at, at)
    expect(await send({ body: envelope({ id: 'evt_day' }) })).toMatchObject({ status: 429, body: { error: 'OVER_LIMIT' } })
    clearEvents()

    const bad = Buffer.concat([Buffer.from('{"id":"evt_u","version":1,"type":"mail_arrived","occurred_at":"2026-12-01T09:00:00Z","data":{"thread_ref":"T-1"},"x":"'), Buffer.from([0xff, 0xfe]), Buffer.from('"}')])
    const t = String(nowSec())
    const sig = `v1,${createHmac('sha256', Buffer.from(endpoint.secret.slice(6), 'base64')).update(Buffer.concat([Buffer.from(`evt_u.${t}.`), bad])).digest('base64')}`
    const res: Response = await app.request(`/api/webhooks/${endpoint.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'webhook-id': 'evt_u', 'webhook-timestamp': t, 'webhook-signature': sig }, body: bad })
    expect(res.status).toBe(401)
    expect((await send({ body: envelope({ data: { thread_ref: 'T-1' }, pad: 'x'.repeat(70 * 1024) }) })).status).toBe(413)
    expect(events()).toHaveLength(0)
  })

  it('the server clock forgets events past 30 days whether new ones arrive or not; the list pages by `before`', async () => {
    clearEvents()
    const add = db.prepare(`INSERT INTO outside_events (id, company_id, plugin_id, plugin_version, plugin_fingerprint, connection_id, endpoint_id, external_id,
      envelope_version, type, occurred_at, received_at, fields) VALUES (?, ?, ?, '1.0.0', 'f', 'c', ?, ?, 1, 'mail_arrived', ?, ?, '{}')`)
    const old = new Date(Date.now() - 31 * 24 * 3_600_000).toISOString()
    add.run('old-1', CO, PLUGIN, endpoint.id, 'old-1', old, old)
    for (let i = 0; i < 55; i++) { const at = new Date(Date.now() - i * 1000).toISOString(); add.run(`p-${String(i).padStart(2, '0')}`, CO, PLUGIN, endpoint.id, `p-${i}`, at, at) }
    await services.serverClock.runOnce()
    expect(events().some((e: Json) => e.external_id === 'old-1')).toBe(false)
    const first = (await call(`${CO}-owner`, 'GET', '/webhook-endpoints')).body.data
    expect(first.events).toHaveLength(50)
    const second = (await call(`${CO}-owner`, 'GET', `/webhook-endpoints?before=${encodeURIComponent(first.nextBefore)}`)).body.data
    expect(second.events).toHaveLength(5)
    expect(second.nextBefore).toBeNull()
    expect(new Set([...first.events, ...second.events].map((e: Json) => e.externalId)).size).toBe(55)
    expect((await call(`${CO}-owner`, 'GET', '/webhook-endpoints?before=yesterday')).status).toBe(400)
  })
})
