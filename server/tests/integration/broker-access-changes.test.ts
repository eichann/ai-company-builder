/**
 * Integration Test: who may use a company key can only be widened by someone who manages keys, and a change counts
 * before anything is sent (Codex security review of 2026-12-12; `key-broker.md` "Who may use a company key").
 *
 * - An admin page from before 12/12 (no 所属 / group lists, `removeUserIds: []` under 指定した人) never brings back a
 *   person taken off a key whose people come by group or 所属.
 * - A department manager cannot add people to a department whose 所属 gives a company key (owner / admin only);
 *   taking people off, and adding to a department no key names, stay theirs.
 * - The relay decides again right before it forwards: a member taken off, a token revoked, a key stopped, or another
 *   key now theirs, or the key's limits narrowed (path, model, cap, read-only) while the body was still arriving sends
 *   nothing upstream.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { chmodSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import type { UpstreamClient } from '../../src/ports/upstream'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

const FAKE = 'fake-test-key-NOT-REAL-access-0123456789'
const CO = 'ac-co'
const ts = () => new Date().toISOString()

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: any, services: any
let kekDir: string
let keyId: string
let sent = 0
const owner = { companyId: CO, userId: 'ac-owner', role: 'owner' }
const manager = { companyId: CO, userId: 'ac-manager', role: 'member' }
const alice = { companyId: CO, userId: 'ac-alice', role: 'member' }

const fakeUpstream: UpstreamClient = {
  async send(req) {
    if (req.body) for await (const chunk of req.body) void chunk
    sent++
    return { ok: true, response: { status: 200, headers: [['content-type', 'application/json']], body: (async function* () { yield new TextEncoder().encode('{}') })(), viaPrivateAddress: false } }
  },
}

const tokenOf = (m: typeof alice) => services.brokerTokens.issue(m, { conversationId: 'c-ac', services: ['gemini'], department: null }).value.token as string
const usable = (userId: string) => services.keyBroker.get(owner).value.keys.find((k: Json) => k.id === keyId).usableBy.some((u: Json) => u.userId === userId)

/** A relay call whose JSON body arrives in two parts; `between` runs after the first part has been read. */
async function relayWith(token: string, between: () => unknown) {
  const body = (async function* () {
    yield new TextEncoder().encode('{"contents":')
    await between()
    yield new TextEncoder().encode('[]}')
  })()
  return services.brokerRelay.relay({
    service: 'gemini', method: 'POST', pathAndQuery: '/v1beta/models/gemini-2.5-flash:generateContent',
    headers: [['x-goog-api-key', token], ['content-type', 'application/json']], body, signal: new AbortController().signal,
    publicBase: 'https://acb.test',
  })
}

beforeAll(async () => {
  kekDir = makeTempDir('acb-ac-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  process.env.BROKER_KEK_FILE = join(kekDir, 'kek')
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'ac-owner', ts(), ts())
  for (const m of [owner, manager, alice]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, CO, m.role, ts(), ts())
  }
  for (const [id, name] of [['ac-d-sales', '営業部'], ['ac-d-dev', '開発']]) {
    db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, CO, name, name, ts(), ts())
  }
  db.prepare('INSERT INTO department_managers (department_id, user_id, created_at) VALUES (?, ?, ?)').run('ac-d-sales', 'ac-manager', ts())
  db.prepare('INSERT INTO department_managers (department_id, user_id, created_at) VALUES (?, ?, ?)').run('ac-d-dev', 'ac-manager', ts())
  db.prepare('INSERT INTO member_groups (id, company_id, name, name_key, created_at) VALUES (?, ?, ?, ?, ?)').run('ac-g', CO, 'G', 'g', ts())
  for (const u of ['ac-alice', 'ac-manager']) {
    db.prepare('INSERT INTO member_group_members (company_id, group_id, user_id, added_at) VALUES (?, ?, ?, ?)').run(CO, 'ac-g', u, ts())
  }
  const { createServices } = await import('../../src/composition')
  services = createServices(db, undefined, { upstream: fakeUpstream })
  const created = await services.keyBroker.create(owner, {
    service: 'gemini', displayName: 'G の鍵', secret: FAKE,
    audience: { allDepartments: true, departmentIds: [], everyone: false, groupIds: ['ac-g'], addUserIds: [], removeUserIds: ['ac-alice'] },
  })
  expect(created.ok).toBe(true)
  keyId = created.value.keys[0].id
})

afterAll(() => {
  rmSync(kekDir, { recursive: true, force: true })
  delete process.env.BROKER_KEK_FILE
})

describe('widening who may use a company key', () => {
  it('an older admin page renaming a 「グループG − Alice」 key never brings Alice back', () => {
    expect(usable('ac-alice')).toBe(false)
    expect(usable('ac-manager')).toBe(true)
    // What the admin page before 12/12 sends under 指定した人: no lists, no removals.
    const older = { allDepartments: true, departmentIds: [], everyone: false, addUserIds: [], removeUserIds: [] }
    expect(services.keyBroker.update(owner, keyId, { displayName: '名前だけ変えた', audience: older }).ok).toBe(true)
    expect(usable('ac-alice')).toBe(false)
    expect(services.brokerTokens.issue(alice, { conversationId: 'c', services: ['gemini'] }).value.token).toBeNull()
    // A page that knows the lists decides the removals as it sends them.
    const audience = services.keyBroker.get(owner).value.keys.find((k: Json) => k.id === keyId).audience
    expect(audience).toMatchObject({ groupIds: ['ac-g'], removeUserIds: ['ac-alice'] })
  })

  it('an older admin page adding by name someone the lists took off: refused, nothing stored in both lists', () => {
    // Before 12/12 the save kept the stored removal and took the addition too: Alice was added and removed at once (the
    // invariant parseBrokerAudience checks), and the admin's choice was dropped without a word.
    const older = { allDepartments: true, departmentIds: [], everyone: false, addUserIds: ['ac-alice'], removeUserIds: [] }
    const before = services.keyBroker.get(owner).value.keys.find((k: Json) => k.id === keyId).audience
    const r = services.keyBroker.update(owner, keyId, { audience: older })
    expect(r.ok).toBe(false)
    expect((r as { kind: string }).kind).toBe('bad-request')
    const after = services.keyBroker.get(owner).value.keys.find((k: Json) => k.id === keyId).audience
    expect(after).toEqual(before)
    expect(after.addUserIds.filter((u: string) => after.removeUserIds.includes(u))).toEqual([])
    expect(usable('ac-alice')).toBe(false)
  })

  it('a department manager cannot add people to a department whose 所属 gives a company key', () => {
    const addTo = (by: typeof owner, department: string, userIds: string[]) =>
      services.taskSettings.setDepartmentMembers(by, department, { userIds })
    // No key names 開発 yet: the manager adds as before.
    expect(addTo(manager, 'ac-d-dev', ['ac-manager']).ok).toBe(true)
    // A key's people now come from 営業部's 所属 (stopped keys count too: resuming one must not widen it either).
    expect(services.keyBroker.update(owner, keyId, { audience: { allDepartments: true, departmentIds: [], everyone: false, memberDepartmentIds: ['ac-d-sales'], groupIds: [], addUserIds: [], removeUserIds: [] } }).ok).toBe(true)
    services.keyBroker.update(owner, keyId, { status: 'disabled' })
    const refused = addTo(manager, 'ac-d-sales', ['ac-manager'])
    expect(refused).toMatchObject({ ok: false, kind: 'forbidden', body: { code: 'KEY_USERS_OWNER_ONLY' } })
    expect(db.prepare('SELECT COUNT(*) AS n FROM department_members WHERE department_id = ?').get('ac-d-sales').n).toBe(0)
    services.keyBroker.update(owner, keyId, { status: 'active' })
    // The owner may; then the manager may take people off but not put them back.
    expect(addTo(owner, 'ac-d-sales', ['ac-alice', 'ac-manager']).ok).toBe(true)
    expect(addTo(manager, 'ac-d-sales', ['ac-alice']).ok).toBe(true)
    expect(addTo(manager, 'ac-d-sales', ['ac-alice', 'ac-manager'])).toMatchObject({ ok: false, body: { code: 'KEY_USERS_OWNER_ONLY' } })
  })
})

describe('the 所属 dialog (one person, the departments named) holds the same rule', () => {
  const belong = (by: typeof owner, userId: string, add: string[], remove: string[] = [], force?: true) =>
    services.taskSettings.setBelonging(by, userId, { add, remove, ...(force ? { force } : {}) })
  const membersOf = (department: string) => db.prepare('SELECT user_id FROM department_members WHERE department_id = ? ORDER BY user_id').all(department).map((r: Json) => r.user_id)

  it('a manager cannot put anyone in a department whose 所属 gives a company key; off, and other departments, stay theirs', () => {
    expect(membersOf('ac-d-sales')).toEqual(['ac-alice'])
    expect(belong(manager, 'ac-manager', ['ac-d-sales'])).toMatchObject({ ok: false, kind: 'forbidden', body: { code: 'KEY_USERS_OWNER_ONLY' } })
    // All or nothing: 開発 named with it is not written either.
    expect(belong(manager, 'ac-owner', ['ac-d-dev', 'ac-d-sales'])).toMatchObject({ ok: false, body: { code: 'KEY_USERS_OWNER_ONLY' } })
    expect(membersOf('ac-d-dev')).toEqual(['ac-manager'])
    // A department the manager does not manage, and `force`, are owner / admin only.
    db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('ac-d-hr', CO, '人事', '人事', ts(), ts())
    expect(belong(manager, 'ac-alice', ['ac-d-hr'])).toMatchObject({ ok: false, kind: 'forbidden' })
    expect(belong(manager, 'ac-alice', ['ac-d-dev'], [], true)).toMatchObject({ ok: false, body: { code: 'FORCE_NOT_ALLOWED' } })
    // Taking off a department that gives the key, and putting into one that does not: the manager's.
    expect(belong(manager, 'ac-alice', ['ac-d-dev'], ['ac-d-sales']).ok).toBe(true)
    expect(membersOf('ac-d-sales')).toEqual([])
    expect(membersOf('ac-d-dev')).toEqual(['ac-alice', 'ac-manager'])
    // The owner may put people in.
    expect(belong(owner, 'ac-alice', ['ac-d-sales'], ['ac-d-dev']).ok).toBe(true)
    expect(membersOf('ac-d-sales')).toEqual(['ac-alice'])
  })

  it('the memberships answer says, per department the viewer may change, whether they may add and why not', () => {
    expect(services.taskSettings.departmentMemberships(manager).mayChange).toEqual([
      { departmentId: 'ac-d-sales', add: false, why: 'KEY_USERS_OWNER_ONLY' },
      { departmentId: 'ac-d-dev', add: true },
    ])
    expect(services.taskSettings.departmentMemberships(owner).mayChange.every((d: Json) => d.add)).toBe(true)
    expect(services.taskSettings.departmentMemberships(alice).mayChange).toEqual([])
  })
})

describe('the relay decides again right before it forwards', () => {
  it('taken off, token revoked or key stopped while the body arrives: nothing is sent', async () => {
    expect(usable('ac-alice')).toBe(true)
    let other = ''
    const cases: Array<[string, () => unknown, () => unknown]> = [
      ['所属 removed', () => db.prepare('DELETE FROM department_members WHERE department_id = ? AND user_id = ?').run('ac-d-sales', 'ac-alice'),
        () => db.prepare('INSERT INTO department_members (company_id, department_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(CO, 'ac-d-sales', 'ac-alice', ts())],
      ['token revoked', () => services.brokerTokens.revokeAll(CO, 'ac-alice'), () => {}],
      ['key stopped', () => services.keyBroker.update(owner, keyId, { status: 'disabled' }), () => services.keyBroker.update(owner, keyId, { status: 'active' })],
      // Taken off this key while another key of the service is theirs: not silently sent with the other key.
      ['another key now', async () => {
        const made = await services.keyBroker.create(owner, { service: 'gemini', displayName: '全員の鍵', secret: `${FAKE}-2`, audience: { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] } })
        other = made.value.createdKeyId
        db.prepare('DELETE FROM department_members WHERE department_id = ? AND user_id = ?').run('ac-d-sales', 'ac-alice')
      }, () => {
        services.keyBroker.delete(owner, other)
        db.prepare('INSERT INTO department_members (company_id, department_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(CO, 'ac-d-sales', 'ac-alice', ts())
      }],
    ]
    for (const [name, change, undo] of cases) {
      const token = tokenOf(alice)
      expect(token, name).toMatch(/^acb_tok_/)
      const before = sent
      const answer = await relayWith(token, change)
      expect([401, 403], name).toContain(answer.status)
      expect(sent, name).toBe(before)
      await undo()
    }
    // The key's limits narrowed while the body arrives: the limits now decide, not the ones read before.
    const narrowed: Array<[string, () => unknown, () => unknown]> = [
      ['path narrowed', () => services.keyBroker.update(owner, keyId, { destinations: { hosts: ['generativelanguage.googleapis.com'], pathPrefixes: ['/v1beta/files'], models: [] } }),
        () => services.keyBroker.update(owner, keyId, { destinations: { hosts: ['generativelanguage.googleapis.com'], pathPrefixes: [], models: [] } })],
      ['model narrowed', () => services.keyBroker.update(owner, keyId, { destinations: { hosts: ['generativelanguage.googleapis.com'], pathPrefixes: [], models: ['gemini-2.5-pro'] } }),
        () => services.keyBroker.update(owner, keyId, { destinations: { hosts: ['generativelanguage.googleapis.com'], pathPrefixes: [], models: [] } })],
      ['cap lowered', () => services.keyBroker.update(owner, keyId, { caps: { requestsPerMemberPerDay: 1 } }),
        () => services.keyBroker.update(owner, keyId, { caps: { requestsPerMemberPerDay: null } })],
      ['read only', () => services.keyBroker.setReadOnly(owner, 'gemini', { readOnly: true }),
        () => services.keyBroker.setReadOnly(owner, 'gemini', { readOnly: false })],
    ]
    // One call reached the provider today, so a cap of one per member stops the next.
    expect((await relayWith(tokenOf(alice), () => {})).status).toBe(200)
    for (const [name, change, undo] of narrowed) {
      const before = sent
      const answer = await relayWith(tokenOf(alice), change)
      expect([403, 429], name).toContain(answer.status)
      expect(sent, name).toBe(before)
      await undo()
    }
    // Nothing changed meanwhile: it is sent.
    const before = sent
    expect((await relayWith(tokenOf(alice), () => {})).status).toBe(200)
    expect(sent).toBe(before + 1)
  })
})
