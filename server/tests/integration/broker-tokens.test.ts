/**
 * Integration Test: the key broker's short-lived tokens (K3) on the real
 * routes, database and vault with a temporary KEK.
 *
 * - A member gets a token only for the services they can use now (the
 *   service's rule, the people the company key names — the department the
 *   app sends is only a clue among several keys — or their own key); the token is
 *   unguessable and only its hash is stored — the value is in no table and
 *   no log line.
 * - The relay's validation (`brokerTokens.validate`) re-decides on every call:
 *   expired, revoked, another service, a disabled key, a member removed from
 *   the company — each stops the token at once.
 * - Lifetime: the server's default within 15–60 minutes; a member revokes only
 *   their own tokens.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { chmodSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { textOf } from '../helpers/opened-secret'

const currentUser = vi.hoisted(() => ({ id: 'bt-owner' as string | null }))

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id
      ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true }
      : null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) =>
    new Map(ids.map(id => [id, { email: `${id}@example.com`, name: `Name ${id}` }]))),
  auth: {
    handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })),
    api: { getSession: vi.fn().mockResolvedValue(null) },
  },
}))

const FAKE_COMPANY = 'fake-test-key-NOT-REAL-bt-company-0123456789'
const FAKE_OWN = 'fake-test-key-NOT-REAL-bt-own-9876543210'

const CO = 'bt-co'
const BASE = `/api/companies/${CO}`
const ROLE: Record<string, string> = { 'bt-owner': 'owner', 'bt-sales': 'member', 'bt-dev': 'member', 'bt-leaver': 'member' }
const ts = () => new Date().toISOString()

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any, db: any, services: any
let kekDir: string
const seen: string[] = []
const logs: string[] = []
const owner = { companyId: CO, userId: 'bt-owner', role: 'owner' }

async function call(user: string | null, method: string, path: string, body?: unknown) {
  currentUser.id = user
  const res = await app.request(path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const text = await res.text()
  seen.push(text)
  let json: Json = null
  try { json = JSON.parse(text) } catch { /* not JSON */ }
  return { status: res.status, json }
}

const issue = (user: string, body: Record<string, unknown> = {}) => call(user, 'POST', `${BASE}/me/broker-tokens`, { conversationId: 'conv-1', department: '営業部', ...body })

beforeAll(async () => {
  kekDir = makeTempDir('acb-bt-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  process.env.BROKER_KEK_FILE = join(kekDir, 'kek')
  process.env.BROKER_TOKEN_TTL_MINUTES = '20'

  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    const original = console[level].bind(console)
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '))
      original(...args)
    })
  }

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'bt-owner', ts(), ts())
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('bt-other', 'o', 'bt-other', 'x', ts(), ts())
  db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('m-bt-stranger', 'bt-stranger', 'bt-other', 'owner', ts(), ts())
  for (const [u, r] of Object.entries(ROLE)) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts(), ts())
  }
  const store = await import('../../src/adapters/sqlite/permission-store')
  store.ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('bt-d-sales', CO, '営業部', '営業部', ts(), ts())
  store.ensureDepartmentScope(db, CO, 'bt-d-sales', '営業部')
  const scope = db.prepare('SELECT id FROM scopes WHERE company_id = ? AND path = ?').get(CO, '営業部').id
  for (const u of ['bt-sales', 'bt-leaver']) {
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('bt-co', ?, ?, ?, ?, 1, 1, ?)`).run(`r-${u}`, scope, 'user', u, ts())
  }

  const { Hono } = await import('hono')
  const { keyBrokerRoute } = await import('../../src/routes/key-broker')
  services = (await import('../../src/composition')).services
  app = new Hono()
  app.route('/api/companies/:companyId', keyBrokerRoute)

  db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('bt-d-dev', CO, '開発', 'Dev', ts(), ts())
  // A company Gemini key for work in 営業部, by bt-sales and bt-leaver …
  const created = await services.keyBroker.create(owner, {
    service: 'gemini', displayName: '営業 Gemini', secret: FAKE_COMPANY,
    audience: { allDepartments: false, departmentIds: ['bt-d-sales'], everyone: false, addUserIds: ['bt-sales', 'bt-leaver'], removeUserIds: [] },
  })
  expect(created.ok).toBe(true)
  // … and bt-dev's own OpenAI key (members register own keys in K8; stored the same way here).
  const sealed = await services.brokerVault.seal(CO, 'own-1', FAKE_OWN)
  db.prepare(`INSERT INTO broker_keys (id, company_id, scope, owner_user_id, service, display_name, last4, cipher_scheme, ciphertext, nonce, tag,
    wrapped_key, kek_id, destinations, audience, caps, allow_private_content, status, created_at, created_by, updated_at, updated_by, secret_updated_at)
    VALUES (?, ?, 'user', ?, 'openai', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', 0, 'active', ?, ?, ?, ?, ?)`)
    .run('own-1', CO, 'bt-dev', '自分の OpenAI', FAKE_OWN.slice(-4), sealed.scheme, sealed.ciphertext, sealed.nonce, sealed.tag, sealed.wrappedKey, sealed.kekId,
      JSON.stringify({ hosts: ['api.openai.com'], pathPrefixes: [], models: [] }), JSON.stringify({ everyone: false, departmentIds: [], addUserIds: [], removeUserIds: [] }),
      ts(), 'bt-dev', ts(), 'bt-dev', ts())
})

afterAll(() => {
  rmSync(kekDir, { recursive: true, force: true })
  delete process.env.BROKER_KEK_FILE
  delete process.env.BROKER_TOKEN_TTL_MINUTES
})

describe('broker tokens', () => {
  it('needs a session and a membership', async () => {
    expect((await issue(null as unknown as string)).status).toBe(401)
    expect((await call('bt-stranger', 'POST', `${BASE}/me/broker-tokens`, { conversationId: 'c' })).status).toBe(404)
    expect((await call('bt-sales', 'POST', `${BASE}/me/broker-tokens`, {})).status).toBe(400)
    expect((await call('bt-sales', 'POST', `${BASE}/me/broker-tokens`, { conversationId: 'c', services: ['Not A Name'] })).status).toBe(400)
  })

  it('a member gets a token for what they can use now; only its hash is stored', async () => {
    const r = await issue('bt-sales', { services: ['gemini', 'openai', 'nothing-here'] })
    expect(r.status).toBe(200)
    const d = r.json.data
    expect(d.token).toMatch(/^acb_tok_[0-9a-f]{64}$/)
    expect(d.services).toEqual([{ service: 'gemini', source: 'company' }])
    expect(d.unavailable).toEqual([{ service: 'openai', reason: 'no-key' }, { service: 'nothing-here', reason: 'unknown-service' }])
    const row = db.prepare('SELECT * FROM broker_tokens WHERE id = ?').get(d.tokenId)
    expect(row).toMatchObject({ user_id: 'bt-sales', company_id: CO, conversation_id: 'conv-1', department: '営業部', services: '["gemini"]' })
    expect(JSON.stringify(row)).not.toContain(d.token.slice(8))
    // Lifetime: the server's 20 minutes.
    expect(Date.parse(d.expiresAt) - Date.now()).toBeGreaterThan(19 * 60_000)
    expect(Date.parse(d.expiresAt) - Date.now()).toBeLessThanOrEqual(20 * 60_000)

    const v = services.brokerTokens.validate(d.token, 'gemini')
    expect(v).toMatchObject({ ok: true, grant: { userId: 'bt-sales', companyId: CO, service: 'gemini', source: 'company', conversationId: 'conv-1',
      destinations: { hosts: ['generativelanguage.googleapis.com'] } } })
    expect(textOf(await services.brokerVault.reveal(v.grant.companyId, v.grant.keyId))).toBe(FAKE_COMPANY)
    expect(services.brokerTokens.validate(d.token, 'openai')).toMatchObject({ ok: false, reason: 'service-not-granted' })
  })

  it('dial ②: a person the key is not for gets no Gemini token, even in 営業部', async () => {
    const r = await issue('bt-dev', { services: ['gemini'] })
    expect(r.json.data).toMatchObject({ enabled: true, token: null, services: [], unavailable: [{ service: 'gemini', reason: 'no-key' }] })
  })

  it('another member\'s own key is not named to anyone: not in the default list, not told apart from no service at all', async () => {
    // bt-dev's own key of a service the company has no setting or key for.
    const sealed = await services.brokerVault.seal(CO, 'own-2', FAKE_OWN)
    db.prepare(`INSERT INTO broker_keys (id, company_id, scope, owner_user_id, service, display_name, last4, cipher_scheme, ciphertext, nonce, tag,
      wrapped_key, kek_id, destinations, audience, caps, allow_private_content, status, created_at, created_by, updated_at, updated_by, secret_updated_at)
      VALUES (?, ?, 'user', ?, 'acme-tool', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', 0, 'active', ?, ?, ?, ?, ?)`)
      .run('own-2', CO, 'bt-dev', '自分の道具', FAKE_OWN.slice(-4), sealed.scheme, sealed.ciphertext, sealed.nonce, sealed.tag, sealed.wrappedKey, sealed.kekId,
        JSON.stringify({ hosts: ['api.acme.example'], pathPrefixes: [], models: [] }), JSON.stringify({ everyone: false, departmentIds: [], addUserIds: [], removeUserIds: [] }),
        ts(), 'bt-dev', ts(), 'bt-dev', ts())
    try {
      const d = (await issue('bt-sales')).json.data
      expect(d.services).toEqual([{ service: 'gemini', source: 'company' }])
      expect(d.unavailable.map((u: { service: string }) => u.service)).not.toContain('openai')
      expect(d.unavailable.map((u: { service: string }) => u.service)).not.toContain('acme-tool')
      expect((await issue('bt-sales', { services: ['acme-tool', 'nothing-here'] })).json.data.unavailable)
        .toEqual([{ service: 'acme-tool', reason: 'unknown-service' }, { service: 'nothing-here', reason: 'unknown-service' }])
    } finally {
      db.prepare("DELETE FROM broker_keys WHERE company_id = ? AND id = 'own-2'").run(CO)
    }
  })

  it('who may use the key decides (owner decision 2026-12-12); the department the app sends is only a clue', async () => {
    // The member's only usable key: the department the app sends neither lets it in nor keeps it out.
    for (const department of ['営業部', 'Dev', null, 'どこでもない', '営業部'.normalize('NFD')]) {
      expect((await issue('bt-sales', { services: ['gemini'], department })).json.data.token, String(department)).toMatch(/^acb_tok_/)
    }
    // Someone the key does not name gets nothing, whatever department they send.
    for (const department of ['営業部', null]) {
      expect((await issue('bt-dev', { services: ['gemini'], department })).json.data).toMatchObject({ token: null })
    }
    // Taking the member off the key stops a live token at the next call; adding them back lets it work again.
    const token = (await issue('bt-sales', { services: ['gemini'] })).json.data.token
    const keyId = services.brokerTokens.validate(token, 'gemini').grant.keyId
    services.keyBroker.update(owner, keyId, { audience: { allDepartments: false, departmentIds: ['bt-d-sales'], everyone: false, addUserIds: ['bt-leaver'], removeUserIds: [] } })
    expect(services.brokerTokens.validate(token, 'gemini')).toMatchObject({ ok: false, reason: 'no-key' })
    services.keyBroker.update(owner, keyId, { audience: { allDepartments: false, departmentIds: ['bt-d-sales'], everyone: false, addUserIds: ['bt-sales', 'bt-leaver'], removeUserIds: [] } })
    expect(services.brokerTokens.validate(token, 'gemini').ok).toBe(true)
  })

  it('the people of a key by 所属 or group: read on every call, a removal counts at the next one; an older admin page keeps them', async () => {
    const token = (await issue('bt-sales', { services: ['gemini'] })).json.data.token
    const keyId = services.brokerTokens.validate(token, 'gemini').grant.keyId
    const legacy = { allDepartments: false, departmentIds: ['bt-d-sales'], everyone: false, addUserIds: ['bt-sales', 'bt-leaver'], removeUserIds: [] }
    db.prepare('INSERT INTO member_groups (id, company_id, name, name_key, created_at) VALUES (?, ?, ?, ?, ?)').run('bt-g-1', CO, 'まとまり', 'まとまり', ts())
    db.prepare('INSERT INTO member_groups (id, company_id, name, name_key, created_at) VALUES (?, ?, ?, ?, ?)').run('bt-g-x', 'bt-other', 'よそ', 'よそ', ts())
    // Another company's group or an unknown department is refused like one that exists nowhere.
    for (const audience of [{ ...legacy, groupIds: ['bt-g-x'] }, { ...legacy, memberDepartmentIds: ['nowhere'] }]) {
      expect(services.keyBroker.update(owner, keyId, { audience })).toMatchObject({ ok: false, kind: 'bad-request' })
    }
    expect(services.keyBroker.update(owner, keyId, { audience: { ...legacy, memberDepartmentIds: ['bt-d-dev'], groupIds: ['bt-g-1'] } }).ok).toBe(true)
    // Nobody belongs yet: bt-dev gets nothing.
    expect((await issue('bt-dev', { services: ['gemini'] })).json.data.token).toBeNull()
    // Put in 開発 (所属): a token, and the key lists them as one by 所属.
    db.prepare('INSERT INTO department_members (company_id, department_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(CO, 'bt-d-dev', 'bt-dev', ts())
    const devToken = (await issue('bt-dev', { services: ['gemini'], department: null })).json.data.token
    expect(devToken).toMatch(/^acb_tok_/)
    const usable = (id: string) => services.keyBroker.get(owner).value.keys.find((k: Json) => k.id === id).usableBy
    expect(usable(keyId)).toContainEqual(expect.objectContaining({ userId: 'bt-dev', via: 'department' }))
    // An admin page from before 12/12 saves the audience without the lists: the key keeps them.
    expect(services.keyBroker.update(owner, keyId, { audience: legacy }).ok).toBe(true)
    expect(services.brokerTokens.validate(devToken, 'gemini').ok).toBe(true)
    // Taken out of 開発: the live token stops at the next call. In the group instead: it works again.
    db.prepare('DELETE FROM department_members WHERE department_id = ? AND user_id = ?').run('bt-d-dev', 'bt-dev')
    expect(services.brokerTokens.validate(devToken, 'gemini')).toMatchObject({ ok: false, reason: 'no-key' })
    db.prepare('INSERT INTO member_group_members (company_id, group_id, user_id, added_at) VALUES (?, ?, ?, ?)').run(CO, 'bt-g-1', 'bt-dev', ts())
    expect(services.brokerTokens.validate(devToken, 'gemini').ok).toBe(true)
    expect(usable(keyId)).toContainEqual(expect.objectContaining({ userId: 'bt-dev', via: 'group' }))
    db.prepare('DELETE FROM member_group_members WHERE group_id = ? AND user_id = ?').run('bt-g-1', 'bt-dev')
    expect(services.brokerTokens.validate(devToken, 'gemini')).toMatchObject({ ok: false, reason: 'no-key' })
    // A page that knows the lists clears them with [].
    expect(services.keyBroker.update(owner, keyId, { audience: { ...legacy, memberDepartmentIds: [], groupIds: [] } }).ok).toBe(true)
    expect(services.keyBroker.get(owner).value.keys.find((k: Json) => k.id === keyId).audience).toMatchObject({ memberDepartmentIds: [], groupIds: [] })
  })

  it('the service rule decides between the company key and the member\'s own key', async () => {
    // OpenAI defaults to 会社の鍵だけ: bt-dev's own key is not used.
    expect((await issue('bt-dev', { services: ['openai'] })).json.data.token).toBeNull()
    // 会社優先 with own-key hosts allowed: falls back to the own key.
    expect((await services.keyBroker.setService(owner, 'openai', { category: 'tool', rule: 'company-first', ownKeyHosts: ['api.openai.com'] })).ok).toBe(true)
    const r = await issue('bt-dev', { services: ['openai'] })
    expect(r.json.data.services).toEqual([{ service: 'openai', source: 'user' }])
    const v = services.brokerTokens.validate(r.json.data.token, 'openai')
    expect(textOf(await services.brokerVault.reveal(CO, v.grant.keyId))).toBe(FAKE_OWN)
    // The own key's host no longer allowed → no key; members' own keys switched off → no key.
    await services.keyBroker.setService(owner, 'openai', { category: 'tool', rule: 'company-first', ownKeyHosts: [] })
    expect(services.brokerTokens.validate(r.json.data.token, 'openai')).toMatchObject({ ok: false, reason: 'no-key' })
    await services.keyBroker.setService(owner, 'openai', { category: 'tool', rule: 'company-first', ownKeyHosts: ['api.openai.com'] })
    await services.keyBroker.setSettings(owner, { memberKeysAllowed: false })
    expect(services.brokerTokens.validate(r.json.data.token, 'openai')).toMatchObject({ ok: false, reason: 'no-key' })
    await services.keyBroker.setSettings(owner, { memberKeysAllowed: true })
    expect(services.brokerTokens.validate(r.json.data.token, 'openai').ok).toBe(true)
  })

  it('validation stops a token at once: expired, revoked, key disabled, member removed, malformed', async () => {
    const token = (await issue('bt-sales', { services: ['gemini'] })).json.data
    expect(services.brokerTokens.validate(token.token, 'gemini').ok).toBe(true)

    // Key stopped by an admin → "stopped" (the emergency stop's 鍵 unit); resumed → valid.
    const keyId = services.brokerTokens.validate(token.token, 'gemini').grant.keyId
    services.keyBroker.update(owner, keyId, { status: 'disabled' })
    expect(services.brokerTokens.validate(token.token, 'gemini')).toMatchObject({ ok: false, reason: 'key-stopped', who: { userId: 'bt-sales' } })
    services.keyBroker.update(owner, keyId, { status: 'active' })

    // Expired.
    db.prepare('UPDATE broker_tokens SET expires_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), token.tokenId)
    expect(services.brokerTokens.validate(token.token, 'gemini')).toEqual({ ok: false, reason: 'expired' })

    // Revoked: only by its member.
    const second = (await issue('bt-sales', { services: ['gemini'] })).json.data
    expect((await call('bt-owner', 'DELETE', `${BASE}/me/broker-tokens/${second.tokenId}`)).status).toBe(404)
    expect((await call('bt-sales', 'DELETE', `${BASE}/me/broker-tokens/${second.tokenId}`)).status).toBe(200)
    expect(services.brokerTokens.validate(second.token, 'gemini')).toEqual({ ok: false, reason: 'revoked' })

    // Member removed from the company.
    const leaver = (await issue('bt-leaver', { services: ['gemini'] })).json.data
    expect(services.brokerTokens.validate(leaver.token, 'gemini').ok).toBe(true)
    db.prepare('DELETE FROM memberships WHERE company_id = ? AND user_id = ?').run(CO, 'bt-leaver')
    expect(services.brokerTokens.validate(leaver.token, 'gemini')).toEqual({ ok: false, reason: 'not-member' })

    // The emergency stop (M2): every live token of a member.
    const third = (await issue('bt-sales', { services: ['gemini'] })).json.data
    expect(services.brokerTokens.revokeAll(CO, 'bt-sales')).toBeGreaterThanOrEqual(1)
    expect(services.brokerTokens.validate(third.token, 'gemini')).toEqual({ ok: false, reason: 'revoked' })

    for (const bad of ['', 'acb_tok_', `acb_tok_${'g'.repeat(64)}`, FAKE_COMPANY, `acb_tok_${'0'.repeat(64)}`]) {
      expect(services.brokerTokens.validate(bad, 'gemini').ok).toBe(false)
    }
    expect(services.brokerTokens.validate(`acb_tok_${'0'.repeat(64)}`, 'gemini')).toEqual({ ok: false, reason: 'unknown' })
  })

  it('a lifetime asked by the app is kept within 15 minutes and the server\'s maximum', async () => {
    const short = (await issue('bt-sales', { ttlMinutes: 1 })).json.data
    expect(Date.parse(short.expiresAt) - Date.now()).toBeGreaterThan(14 * 60_000)
    const long = (await issue('bt-sales', { ttlMinutes: 600 })).json.data
    expect(Date.parse(long.expiresAt) - Date.now()).toBeLessThanOrEqual(20 * 60_000)
  })

  it('a member holds a bounded number of live tokens', async () => {
    db.prepare('UPDATE broker_tokens SET revoked_at = ? WHERE user_id = ?').run(ts(), 'bt-sales')
    let last = 0
    for (let i = 0; i < 51; i++) last = (await issue('bt-sales', { services: ['gemini'] })).status
    expect(last).toBe(429)
  })

  it('no token value or key value in any log line or table', async () => {
    const tokens = seen.flatMap(t => [...t.matchAll(/acb_tok_[0-9a-f]{64}/g)].map(m => m[0]))
    expect(tokens.length).toBeGreaterThan(5)
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(t => t.name)
    const dump = tables.map(t => JSON.stringify(db.prepare(`SELECT * FROM "${t}"`).all())).join('\n')
    const allLogs = logs.join('\n')
    for (const t of tokens) {
      expect(dump).not.toContain(t.slice(8))
      expect(allLogs).not.toContain(t.slice(8))
    }
    for (const v of [FAKE_COMPANY, FAKE_OWN, 'NOT-REAL']) {
      expect(dump).not.toContain(v)
      expect(allLogs).not.toContain(v)
      expect(seen.join('\n')).not.toContain(v)
    }
  })
})

describe('broker tokens without a key-encryption key', () => {
  it('the app gets "off" and no token, not an error', async () => {
    const { createServices } = await import('../../src/composition')
    const off = createServices(db, { enabled: false, reason: 'not-configured', detail: 'unset' })
    const r = off.brokerTokens.issue({ companyId: CO, userId: 'bt-sales', role: 'member' }, { conversationId: 'c' })
    expect(r).toEqual({ ok: true, value: { enabled: false, token: null, tokenId: null, expiresAt: null, services: [], unavailable: [] } })
    expect(off.brokerTokens.validate(`acb_tok_${'0'.repeat(64)}`, 'gemini')).toEqual({ ok: false, reason: 'broker-off' })
  })
})
