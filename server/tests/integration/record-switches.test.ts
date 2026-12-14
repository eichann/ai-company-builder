/**
 * Integration test: 「使う記録」 and 頼まれごと over the real application (`src/app.ts`), as an app calls them.
 *
 * - a member's switch is saved and read back as theirs; the company's 最初の値 is the owners' and admins' to set;
 * - switched off, 「やること」 changes nothing on the server: the records stay readable;
 * - `GET /me/decide` gives 頼まれごと only for `?include=handed`; any other query answers what no query does;
 * - another type's work that first came to the member only to an app that reads 頼まれています (`?include=handed`, or
 *   `X-ACB-Client-Reads: decide-handed`); any other app gets what it always got.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/auth', async () => {
  const Database = (await import('better-sqlite3')).default
  const { join } = await import('path')
  return {
    authDb: new Database(join(process.env.DATA_DIR!, 'auth.sqlite')),
    getUserFromRequest: vi.fn().mockImplementation(async (req: Request) => {
      const id = req.headers.get('x-user')
      return id ? { id, email: `${id}@example.com`, name: id, image: null, emailVerified: true } : null
    }),
    getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id }]))),
    auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
  }
})

import { db, initDatabase } from '../../src/db'
import { app } from '../../src/app'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { services } from '../../src/composition'
import { ensureCoreTypes } from '../../src/services/record-index'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { createServiceRecordWriter } from '../../src/services/record-engine'
import { MEETING_READ_REQUEST_ACTION } from '../../../shared/core/minutes'
import { canonicalTypeJson, parseTypeFile } from '../../../shared/core/record-types'
import { CLIENT_READS_HEADER, READS_DECIDE_HANDED, READS_INTERFACE_ALIASES } from '../../../shared/core/client-version'

const CO = 'rs-co'
const BASE = `/api/companies/${CO}`
const TS = '2026-12-11T00:00:00.000Z'
const ROLE: Record<string, string> = { 'rs-owner': 'owner', 'rs-alice': 'member', 'rs-bob': 'member' }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(user: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: any }> {
  const res = await app.request(`${BASE}${path}`, {
    method, headers: { 'x-user': user, ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const json = await res.json().catch(() => null) as { data?: unknown } | null
  return { status: res.status, data: json?.data }
}

beforeAll(() => {
  initDatabase()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'rs-owner', TS, TS)
  for (const [u, r] of Object.entries(ROLE)) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, TS, TS)
  }
  db.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('rs-root', ?, '', 'company', ?)").run(CO, TS)
  db.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'rs-root-r', 'rs-root', 'everyone', NULL, 1, 1, ?)").run(CO, TS)
  const records = sqliteCompanyData(db).forCompany(CO).records
  records.setEnabled(true, 'rs-owner', TS)
  ensureCoreTypes(records, TS)
})

describe('「使う記録」', () => {
  it('a member sets their own; the company\'s value is the owners\' and admins\' and reaches who never chose', async () => {
    expect((await call('rs-alice', 'PUT', '/me/record-switches', { switch: 'tasks', value: 'on' })).status).toBe(200)
    expect((await call('rs-alice', 'PUT', '/record-switch-defaults', { switch: 'tasks', value: 'off' })).status).toBe(403)
    expect((await call('rs-owner', 'PUT', '/record-switch-defaults', { switch: 'tasks', value: 'off' })).data).toMatchObject({ defaults: { tasks: 'off', meetings: 'on' }, updatedBy: 'rs-owner' })
    expect((await call('rs-alice', 'GET', '/me/record-switches')).data.switches.tasks).toEqual({ value: 'on', show: true, runs: true, chosen: 'on', companyDefault: 'off' })
    expect((await call('rs-bob', 'GET', '/me/record-switches')).data.switches.tasks).toEqual({ value: 'off', show: false, runs: false, chosen: null, companyDefault: 'off' })
    expect((await call('rs-bob', 'GET', '/record-switch-defaults')).data).toMatchObject({ defaults: { tasks: 'off' }, canEdit: false })
  })
})

describe('「使う機能」: one kind\'s choice is one operation (PUT /record-use)', () => {
  it('turns the feature on and sets the 最初の値 together; 使わない turns it off and keeps the 最初の値; owners and admins only', async () => {
    await call('rs-owner', 'PUT', '/features', { feature: 'meetings', on: false })
    expect((await call('rs-alice', 'PUT', '/record-use', { switch: 'meetings', use: 'hidden' })).status).toBe(403)
    expect((await call('rs-owner', 'PUT', '/record-use', { switch: 'meetings', use: 'sometimes' })).status).toBe(400)
    expect((await call('rs-owner', 'PUT', '/record-use', { switch: 'tasks', use: 'hidden' })).status).toBe(400)
    const chosen = await call('rs-owner', 'PUT', '/record-use', { switch: 'meetings', use: 'hidden' })
    expect(chosen.status).toBe(200)
    expect(chosen.data.features.features.meetings).toBe(true)
    expect(chosen.data.defaults.defaults.meetings).toBe('hidden')
    const unused = await call('rs-owner', 'PUT', '/record-use', { switch: 'meetings', use: 'unused' })
    expect(unused.data.features.features.meetings).toBe(false)
    expect(unused.data.defaults.defaults.meetings).toBe('hidden')
  })

  it('a 最初の値 that cannot be written leaves the feature as it was (never on with the old 最初の値)', async () => {
    await call('rs-owner', 'PUT', '/features', { feature: 'projects', on: false })
    const spy = vi.spyOn(services.recordSwitches, 'setDefault').mockImplementation(() => { throw new Error('disk full') })
    try {
      expect((await call('rs-owner', 'PUT', '/record-use', { switch: 'projects', use: 'off' })).status).toBe(500)
    } finally {
      spy.mockRestore()
    }
    expect((await call('rs-owner', 'GET', '/features')).data.features.projects).toBe(false)
    expect((await call('rs-owner', 'GET', '/record-switch-defaults')).data.defaults.projects).toBe('on')
  })
})

describe('頼まれごと', () => {
  it('a request to someone with やること off comes with ?include=handed, with its due; any other query answers as before', async () => {
    await call('rs-bob', 'PUT', '/me/record-switches', { switch: 'tasks', value: 'off' })
    const made = await call('rs-alice', 'POST', '/records/item', { type: 'task', title: '見積を送る', fields: { assignee: 'rs-bob', due: '2026-12-20' } })
    expect(made.status, JSON.stringify(made)).toBeLessThan(300)
    const id = (db.prepare("SELECT id FROM records WHERE company_id = ? AND type = 'task'").get(CO) as { id: string }).id
    // As the company's setting accepts it by itself: an ordinary to-do of Bob's.
    db.prepare("UPDATE record_state SET state = 'todo' WHERE company_id = ? AND record_id = ?").run(CO, id)

    const plain = (await call('rs-bob', 'GET', '/me/decide')).data
    expect(plain.items).toEqual([])
    expect(Object.keys(plain).sort()).toEqual(['available', 'checkedAt', 'coverage', 'items', 'total'])
    const other = (await call('rs-bob', 'GET', '/me/decide?include=something&handed=1')).data
    expect({ ...other, checkedAt: '' }).toEqual({ ...plain, checkedAt: '' })

    const asked = (await call('rs-bob', 'GET', '/me/decide?include=handed')).data
    expect(asked.items).toMatchObject([{ recordId: id, kind: 'asked', detail: 'handed', title: '見積を送る', due: '2026-12-20' }])
    expect(asked.handed).toEqual({ total: 1 })
    expect((await call('rs-alice', 'GET', '/me/decide?include=handed')).data.items).toEqual([])
    expect((await call('rs-bob', 'GET', `/records/item/${id}`)).status).toBe(200)
  })
})

describe('another type\'s work that first came to the member (design 型の型の入れ替え §9-4)', () => {
  it('only to an app that reads 頼まれています: ?include=handed or the app saying so; any other app gets what it always got', async () => {
    const t = parseTypeFile('rs_deal_task', `---
label: 商談のやること
version: 1
storage: server
implements: [request]
fields:
  requested_by: { label: 始めた人, kind: person, source: server }
  assignee:     { label: 担当, kind: person, source: server }
  next_actor:   { label: 次に動く人, kind: person, source: server }
  waiting_on:   { label: 待っているもの, kind: text, source: server }
  due:          { label: 期限, kind: date, source: server }
states: [open, done]
initial: open
final: [done]
actions:
  close: { label: 終える, from: [open], to: done, who: [assignee] }
---
`)
    if (!t.ok) throw new Error(t.errors.join())
    const records = sqliteCompanyData(db).forCompany(CO).records
    records.insertTypeVersion({ name: 'rs_deal_task', version: 1, definition: canonicalTypeJson(t.definition), source: 'plugin', commitSha: null, createdAt: TS })
    const id = 'rs_deal_task-abc123'
    db.prepare('INSERT INTO records (company_id, id, type, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, id, 'rs_deal_task', '見積の確認', TS, TS)
    db.prepare('INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES (?, ?, ?, ?, 1, ?)').run(CO, id, 'open', JSON.stringify({ assignee: 'rs-alice' }), TS)
    db.prepare("INSERT INTO record_ledger (company_id, record_id, version, action, from_state, to_state, actor_id, actor_kind, at, changes) VALUES (?, ?, 1, 'create', NULL, 'open', 'rs-bob', 'human', ?, ?)")
      .run(CO, id, TS, JSON.stringify([{ field: 'state', before: null, after: 'open' }, { field: 'assignee', before: null, after: 'rs-alice' }]))

    const mine = (a: { items: Array<{ recordId: string }> }) => a.items.filter(i => i.recordId === id)
    expect(mine((await call('rs-alice', 'GET', '/me/decide')).data)).toEqual([])
    expect(mine((await call('rs-alice', 'GET', '/me/decide', undefined, { [CLIENT_READS_HEADER]: READS_INTERFACE_ALIASES })).data)).toEqual([])
    expect(mine((await call('rs-alice', 'GET', '/me/decide', undefined, { [CLIENT_READS_HEADER]: `${READS_INTERFACE_ALIASES}, ${READS_DECIDE_HANDED}` })).data))
      .toMatchObject([{ kind: 'asked', detail: 'handed', recordType: 'rs_deal_task', title: '見積の確認' }])
    expect(mine((await call('rs-alice', 'GET', '/me/decide?include=handed')).data)).toMatchObject([{ kind: 'asked', detail: 'handed' }])
    // Bob, who asked, has nothing to decide about it.
    expect(mine((await call('rs-bob', 'GET', '/me/decide', undefined, { [CLIENT_READS_HEADER]: READS_DECIDE_HANDED })).data)).toEqual([])
  })
})

describe('what the app and the member\'s own AI get', () => {
  const alice = { companyId: CO, userId: 'rs-alice', role: 'member' }
  const set = (which: string, value: string) => call('rs-alice', 'PUT', '/me/record-switches', { switch: which, value })
  const types = () => services.records.types(alice) as { ok: true; value: { onlyWhenAsked?: string[] } }

  it('the kinds the AI makes only when asked, and nothing new when none is off', async () => {
    await set('tasks', 'on')
    expect(types().value).not.toHaveProperty('onlyWhenAsked')
    for (const which of ['decisions', 'meetings', 'messages']) await set(which, 'off')
    expect(types().value.onlyWhenAsked).toEqual(['decisions'])
  })

  it('決めたこと off: their AI, by itself, records none; in a consultation it does', async () => {
    db.pragma('foreign_keys = OFF')
    sqliteCompanyData(db).forCompany(CO).aiRuns.insert({
      id: 'rs-run', subject: { kind: 'record', id: 'task-none' }, step: 'minutes-reading', userId: 'rs-alice', state: 'running', generation: 1, deviceId: 'device-pc-0001', conversationId: 'conv-rs',
      claimExpiresAt: TS, failureClass: null, failureCode: null, retryAt: null, attempts: 0, pluginVersion: null, stepsVersion: null, procedure: null, createdAt: TS, updatedAt: TS, closedAt: null,
    })
    db.pragma('foreign_keys = ON')
    const record = async (runId: string | null) => {
      const r = await services.decisions.record(alice, { kind: 'ai', source: 'claude-code', conversationId: 'conv-rs', runId }, { title: '値上げする', why: 'w', source: 's', folder: '営業部' })
      return r.ok ? 'made' : (r.body as { code?: string }).code
    }
    await set('decisions', 'off')
    expect(await record('rs-run')).toBe('RECORD_SWITCH_OFF')
    expect(await record(null)).not.toBe('RECORD_SWITCH_OFF')
    await set('decisions', 'on')
    expect(await record('rs-run')).not.toBe('RECORD_SWITCH_OFF')
  })
})

describe('「AI の番」 and a meeting the member\'s 会議 does not read by itself', () => {
  const alice = { companyId: CO, userId: 'rs-alice', role: 'member' }
  const set = (which: string, value: string) => call('rs-alice', 'PUT', '/me/record-switches', { switch: which, value })
  const listed = () => {
    const r = services.records.aiTurn(alice)
    return r.ok ? r.value.records.map(x => x.id) : []
  }

  it('the list and the claim agree: left out while 会議 is off, in again once on or once they press ［AI に読ませる］', async () => {
    const companyData = sqliteCompanyData(db)
    const writer = createServiceRecordWriter({
      companyData, transactions: sqliteTransactions(db), clock: { now: () => TS, nowMs: () => Date.parse(TS) },
      ids: { newId: () => crypto.randomUUID(), newToken: () => crypto.randomUUID().replace(/-/g, '') },
      isMember: (_c: string, u: string) => u in ROLE, roleOf: (_c: string, u: string) => ROLE[u] ?? null, notify: () => {},
    })
    const meeting = (state: string) => {
      const made = writer.create(CO, { type: 'meeting', title: '定例', folder: null, members: ['rs-alice'], state, fields: { assignee: 'rs-alice' }, actor: { id: 'google', kind: 'external', source: 'google' } } as never)
      if (!made.ok) throw new Error(made.reason)
      return made.record.id
    }
    const id = meeting('received')

    // An earlier test in this file sets 会議 to 使わない (view only): use it again first.
    expect((await call('rs-owner', 'PUT', '/features', { feature: 'meetings', on: true })).status).toBe(200)
    await set('meetings', 'on')
    expect(listed()).toContain(id)
    expect(services.records.aiTurnOf(alice, id, 'minutes-reading')).toBe('yes')

    await set('meetings', 'off')
    expect(listed()).not.toContain(id)
    expect(services.records.aiTurnOf(alice, id, 'minutes-reading')).toBe('not-ai-turn')

    // Their own press (［AI に読ませる］): read once, in the list and the claim alike.
    const pressed = meeting('arrived')
    const r = writer.transition(CO, {
      recordId: pressed, action: MEETING_READ_REQUEST_ACTION, expectedVersion: 1, to: 'received', fields: { assignee: 'rs-alice' },
      actor: { id: 'rs-alice', kind: 'human' }, quiet: true,
    } as never)
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(listed()).toContain(pressed)
    expect(listed()).not.toContain(id)
    expect(services.records.aiTurnOf(alice, pressed, 'minutes-reading')).toBe('yes')
  })
})
