/**
 * Approval requests with fixed content end to end (milestone 4 G6,
 * `.claude/rules/approvals.md`): the server's routes and services, the fake
 * HubSpot behind the practice redirect, a session for people and a record
 * token for their AI.
 *
 * Guards (each mutation-checked: remove the guard → this test fails):
 * - the AI cannot approve, send back or withdraw: no record-token route, and a
 *   token on the session routes is not a session;
 * - an old or wrong hash writes nothing (CONTENT_CHANGED); no reason → refused;
 * - HubSpot changed since the request (rawBefore) → stale, nothing written;
 * - only someone who qualifies approves: not the requester of a dept_manager
 *   request, not a manager of another department;
 * - used once: two approvals at the same moment → one PATCH;
 * - precedents and their count only from what the viewer may read;
 * - a request read as a record carries the send-back reason only while sent back (gone once withdrawn);
 * - another company's request id is the same 404 and nothing changes (CROSS);
 * - an absent approver's delegate approves only during the absence and only
 *   what they read themselves; the ledger and the card say 代わりに (本来は X);
 * - before a new deal (plugins.md "Similar records"): the card shows the deals
 *   of the meeting's 相手 (its record, the same company domain) and HubSpot's
 *   search by that company, never one the viewer cannot read; 「同じ」 ends the
 *   request without creating anything, only for the requester or an approver.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import type { AddressInfo } from 'net'
import { serve, type ServerType } from '@hono/node-server'
import { createFakeHubSpot, type FakeHubSpot } from '../fakes/hubspot/fake-hubspot'
import { enableSampleSales, putSampleHub } from '../helpers/plugin-packages'
import { canonicalTypeJson, parseTypeFile } from '../../../shared/core/record-types'
import { PRESSED_REASON } from '../../shared/core/prepared-press'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { openFirstApproval, runPhonePage } from '../helpers/phone-page'
import { vaultDown } from '../helpers/vault-down'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

// `of`: each request's user, fixed at its first read (the answer gate reads it again after the handler; requests overlap here).
const currentUser = vi.hoisted(() => ({ id: null as string | null, of: new WeakMap<Request, string | null>() }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async (req: Request) => {
    if (!currentUser.of.has(req)) currentUser.of.set(req, currentUser.id)
    const id = currentUser.of.get(req)
    return id ? { id: id, email: `${id}@example.com`, name: id, image: null, emailVerified: true } : null
  }),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const KEY = 'pat-fake-NOT-REAL-approvals-0123456789'
const CO = 'ap-co'
const OTHER = 'ap-co2'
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
    "75123001": ap-member
`
const ACK = ['confidence', 'next_step']

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any, services: any, db: any
let fake: FakeHubSpot
const arrival: { on: ((method: string, path: string) => void) | null } = { on: null }
let server: ServerType
let kekDir: string, shelfDir: string
const owner = { companyId: CO, userId: 'ap-owner', role: 'owner' }

async function call(opts: { user?: string; token?: string; method: string; path: string; body?: unknown }) {
  currentUser.id = opts.user ?? null
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`
  const res: Response = await app.request(opts.path, { method: opts.method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const A = `/api/companies/${CO}/approvals`
const person = (user: string, method: string, path: string, body?: unknown) => call({ user, method, path: `${A}${path}`, body })

async function tokenFor(user: string): Promise<string> {
  const r = await call({ user, method: 'POST', path: `/api/companies/${CO}/me/record-tokens`, body: { conversationId: 'conv-ap', agent: 'claude-code', scope: 'act' } })
  if (r.status !== 201) throw new Error(JSON.stringify(r.body))
  return r.body.data.token
}
const recordOf = (externalId: string) => (db.prepare("SELECT record_id FROM plugin_external_links WHERE company_id = ? AND external_id = ? AND object = 'deal'").get(CO, externalId) as Json).record_id as string
const versionOf = (recordId: string) => (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, recordId) as Json).version as number
const stateOf = (recordId: string) => db.prepare('SELECT state, version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, recordId) as Json
const patches = () => fake.requests.filter(r => r.method === 'PATCH').length
/**
 * The approval's settle fails after its operation was stored (another change moved the request's version meanwhile),
 * so the request stays pending; its operation is then left in `state` (pending: the outside took it, the result was
 * never stored). The way a crash after the send leaves it.
 */
function settleFailsOnce(approvalId: string, state: string) {
  const original = services.pluginOperations.executeApproved
  const spy = vi.spyOn(services.pluginOperations, 'executeApproved').mockImplementationOnce(async (...args: Json[]) => {
    const r = await original.apply(services.pluginOperations, args)
    db.prepare('UPDATE record_state SET version = version + 1 WHERE company_id = ? AND record_id = ?').run(CO, approvalId)
    expect(db.prepare('UPDATE plugin_operations SET state = ? WHERE company_id = ? AND approval_id = ?').run(state, CO, approvalId).changes).toBe(1)
    return r
  })
  return spy
}
const fixedRows = (id: string) => db.prepare('SELECT version, hash FROM fixed_payloads WHERE company_id = ? AND owner_kind = ? AND owner_id = ?').all(CO, 'approval', id) as Json[]

/** The member's AI asks to change a deal's amount: an approval request (202). */
async function aiAsksAmount(externalId: string, amount: number, note = '先方が対象を広げたいと言ったため（議事録の引用）') {
  const id = recordOf(externalId)
  await call({ user: 'ap-member', method: 'POST', path: `/api/companies/${CO}/plugins/sample-sales/records/${id}/operations/refresh_deal`, body: {} })
  const r = await call({
    token: await tokenFor('ap-member'), method: 'POST', path: `/api/records-ai/plugins/sample-sales/records/${id}/operations/update_deal`,
    body: { expectedVersion: versionOf(id), fields: { amount }, note },
  })
  expect(r.status).toBe(202)
  return { deal: id, approval: r.body.data.approval as Json, existing: r.body.data.existing as boolean }
}

const printed: string[] = []

beforeAll(async () => {
  fake = createFakeHubSpot()
  fake.addKey(KEY)
  // Each request as it arrives, before the fake answers it (a race test acts there: arrival.on).
  server = serve({ fetch: (req: Request, ...rest: unknown[]) => { arrival.on?.(req.method, new URL(req.url).pathname); return (fake.app.fetch as (...a: unknown[]) => Response | Promise<Response>)(req, ...rest) }, port: 0, hostname: '127.0.0.1' })
  await new Promise(r => setTimeout(r, 50))
  const port = (server.address() as AddressInfo).port
  kekDir = makeTempDir('acb-ap-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  shelfDir = makeTempDir('acb-ap-shelf-')
  putSampleHub(shelfDir)
  Object.assign(process.env, {
    BROKER_KEK_FILE: join(kekDir, 'kek'), PLUGINS_DIR: shelfDir, ACB_ALLOW_FAKE_UPSTREAMS: '1', ACB_FAKE_HUBSPOT_URL: `http://127.0.0.1:${port}`,
  })
  // Kept off the test's output, and read by 「ログに出るもの」 below.
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { printed.push(args.map(String).join(' ')) })
  }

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
  for (const [u, r] of [['ap-owner', 'owner'], ['ap-admin', 'admin'], ['ap-member', 'member'], ['ap-boss', 'member'], ['ap-boss2', 'member'], ['ap-reader', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts(), ts())
  }
  db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('m-ap-x', 'ap-x', OTHER, 'owner', ts(), ts())
  for (const [id, folder] of [['ap-d-sales', '営業部'], ['ap-d-dev', '開発部']]) {
    db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, CO, folder, folder, ts(), ts())
  }
  db.prepare('INSERT INTO department_managers (company_id, department_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(CO, 'ap-d-sales', 'ap-boss', ts())
  db.prepare('INSERT INTO department_managers (company_id, department_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(CO, 'ap-d-dev', 'ap-boss2', ts())
  // 営業部: only the member, the sales manager and the dev manager read it (the dev manager manages another department).
  db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('ap-s-sales', ?, '営業部', 'folder', ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'ap-r1', 'ap-s-sales', 'everyone', NULL, 0, 0, ?)`).run(CO, ts())
  for (const [id, u] of [['ap-r2', 'ap-member'], ['ap-r3', 'ap-boss'], ['ap-r4', 'ap-boss2']]) {
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'ap-s-sales', 'user', ?, 1, 1, ?)`).run(CO, id, u, ts())
  }
  for (const co of [CO, OTHER]) db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(co, ts(), 'x')
  const audience = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }
  const key = (await services.keyBroker.create(owner, { service: 'hubspot', displayName: 'HubSpot', secret: KEY, audience })).value.keys[0].id
  await enableSampleSales(services.plugins, owner)
  expect((await services.plugins.install(owner, 'sample-hub', { version: '0.1.0', keyId: key })).ok).toBe(true)
  expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ACK })).ok).toBe(true)
  expect((await services.plugins.setReadScope(owner, 'sample-hub', { userIds: ['ap-member'] })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: true })).ok).toBe(true)
  expect((await services.pluginImport.run(owner, 'sample-sales')).ok).toBe(true)
})

afterAll(async () => {
  fake.close()
  await new Promise(r => server.close(() => r(null)))
  rmSync(kekDir, { recursive: true, force: true })
  rmSync(shelfDir, { recursive: true, force: true })
  for (const k of ['BROKER_KEK_FILE', 'PLUGINS_DIR', 'ACB_ALLOW_FAKE_UPSTREAMS', 'ACB_FAKE_HUBSPOT_URL']) delete process.env[k]
})

describe('making a request', () => {
  it('the AI\'s amount change becomes a request to the sales manager, with fixed content; nothing is sent; the same request is not made twice', async () => {
    const n = patches()
    const { approval, existing } = await aiAsksAmount('1000000001', 1500000)
    expect(existing).toBe(false)
    expect(approval).toMatchObject({
      state: 'pending', approver: 'ap-boss', approverRule: 'dept_manager', requestedBy: 'ap-member', requestedByAi: true,
      proposedReason: '先方が対象を広げたいと言ったため（議事録の引用）', version: 1, hash: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
      // Not declared money here: not on top, no difference as money.
      changes: [{ field: 'amount', before: 1200000, after: 1500000, changePercent: 25, mark: null, diffShown: null }],
      viewerMayApprove: false, viewerIsRequester: true,
    })
    expect(fixedRows(approval.id)).toEqual([{ version: 1, hash: approval.hash }])
    expect(patches()).toBe(n)
    // The approver's 「あなたの番」.
    const turn = services.records.myTurn({ companyId: CO, userId: 'ap-boss', role: 'member' })
    expect(turn.value.records.map((r: Json) => r.id)).toContain(approval.id)
    // The identical request again: the waiting one is the answer.
    const again = await aiAsksAmount('1000000001', 1500000)
    expect(again).toMatchObject({ existing: true, approval: { id: approval.id } })
  })

  it('お願いと一緒に確かめる物・残す物は、お願いを作るのと同じひとまとまり（断れば・残せなければ、お願いも作らない。前のお願いが答えなら、そのお願いに残す）', async () => {
    const id = recordOf('1000000001')
    const count = () => (db.prepare(`SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'approval'`).get(CO) as Json).n
    const ask = (held: Json) => services.approvals.request({ companyId: CO, userId: 'ap-member', role: 'member' }, { kind: 'human' }, 'sample-sales', id, 'update_deal', { expectedVersion: versionOf(id), fields: { amount: 1777000 }, note: '一緒に残す' }, held)
    const kept: string[] = []
    const n = count()
    const refusal = { ok: false, kind: 'conflict', body: { error: '変わりました', code: 'COMPUTE_CHANGED' } }
    expect(await ask({ check: () => refusal, keep: (t: string) => { kept.push(t) } })).toEqual(refusal)
    expect(await ask({ check: () => null, keep: () => { throw new Error('no room') } })).toMatchObject({ ok: false, body: { code: 'APPROVAL_NOT_RECORDED' } })
    expect([count(), kept]).toEqual([n, []])
    const held = { check: () => null, keep: (t: string) => { kept.push(t) } }
    const made = await ask(held)
    expect(made, JSON.stringify(made)).toMatchObject({ ok: true, value: { existing: false } })
    expect(await ask(held)).toMatchObject({ ok: true, value: { existing: true } })
    expect([count(), kept]).toEqual([n + 1, [made.value.approval.id, made.value.approval.id]])
    // The waiting request is the answer only while what was confirmed still holds, and only with it kept.
    expect(await ask({ check: () => refusal, keep: held.keep })).toEqual(refusal)
    expect(await ask({ check: () => null, keep: () => { throw new Error('no room') } })).toMatchObject({ ok: false, body: { code: 'APPROVAL_NOT_RECORDED' } })
    expect([count(), kept.length]).toEqual([n + 1, 2])
  })

  it('確かめた答えなしで待っているお願いに、同じ人が答えを確かめて同じお願いをしたら、お願いは1つのまま、答えはそのお願いに1行残る（同じ答えは2行にしない）', async () => {
    const { sqliteComputeConfirmations } = await import('../../src/adapters/sqlite/compute-confirmations')
    const confirmations = sqliteComputeConfirmations(db)
    const id = recordOf('1000000001')
    const answered = (discount: number) => ({
      check: () => null,
      keep: (target: string) => confirmations.keep({
        companyId: CO, pluginId: 'sample-sales', pluginVersion: '0.1.0', name: 'discount_approval', input: `{"discount_rate":${discount}}`, answer: '{"needs_approval":true}',
        userId: 'ap-member', op: 'approval', target, targetVersion: null, fields: null, at: new Date().toISOString(),
      }),
    })
    const ask = async (held?: Json) => {
      const r = await services.approvals.request({ companyId: CO, userId: 'ap-member', role: 'member' }, { kind: 'human' }, 'sample-sales', id, 'update_deal', { expectedVersion: versionOf(id), fields: { amount: 1888000 }, note: '後から確かめる' }, held)
      expect(r.ok, JSON.stringify(r)).toBe(true)
      return r.value
    }
    const rows = () => db.prepare('SELECT target, input, user_id FROM compute_confirmations WHERE company_id = ? ORDER BY seq').all(CO)
    const first = await ask()
    expect([first.existing, rows()]).toEqual([false, []])
    const row = (discount: number) => ({ target: first.approval.id, input: `{"discount_rate":${discount}}`, user_id: 'ap-member' })
    for (const again of [await ask(answered(16)), await ask(answered(16))]) expect(again).toMatchObject({ existing: true, approval: { id: first.approval.id } })
    expect(rows()).toEqual([row(16)])
    // Another value confirmed for the same request is another confirmation.
    await ask(answered(20))
    expect(rows()).toEqual([row(16), row(20)])
  })

  it('fixed content is never rewritten (trigger); only its text may be cleared by retention', async () => {
    const { approval } = await aiAsksAmount('1000000001', 1550000)
    expect(() => db.prepare('UPDATE fixed_payloads SET canonical = ? WHERE company_id = ? AND owner_id = ?').run('{}', CO, approval.id)).toThrow(/never rewritten/)
    expect(() => db.prepare('UPDATE fixed_payloads SET hash = ? WHERE company_id = ? AND owner_id = ?').run(`sha256:${'0'.repeat(64)}`, CO, approval.id)).toThrow(/never rewritten/)
    // Retention clears the text; the hash stays, and acting on it is refused (nothing left to act on).
    expect(services.fixedPayloads.clearBodies(CO, 'approval', [approval.id])).toBe(1)
    expect(fixedRows(approval.id)).toEqual([{ version: 1, hash: approval.hash }])
    expect(services.fixedPayloads.matches(CO, 'approval', approval.id, approval.hash)).toEqual({ ok: false, reason: 'body-deleted' })
    expect(() => db.prepare('UPDATE fixed_payloads SET body_deleted_at = ? WHERE company_id = ? AND owner_id = ?').run('2030-01-01', CO, approval.id)).toThrow(/never rewritten/)
    expect(await person('ap-owner', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })).toMatchObject({ status: 409, body: { code: 'CONTENT_CHANGED' } })
  })

  it('the AI emergency stop stops the AI\'s requests (one member\'s stop of a kind that reaches outside too)', async () => {
    const id = recordOf('1000000002')
    const stopped = vi.spyOn(services.agentStops, 'policyFor').mockReturnValue({ all: false, tools: ['mcp-external'] })
    try {
      const r = await services.approvals.request({ companyId: CO, userId: 'ap-member', role: 'member' }, { kind: 'ai', source: 'claude-code' }, 'sample-sales', id, 'update_deal', { expectedVersion: versionOf(id), fields: { amount: 900000 }, note: 'x' })
      expect(r).toMatchObject({ ok: false, body: { code: 'ACB_STOPPED' } })
    } finally { stopped.mockRestore() }
  })
  it('承認して送る途中（つなぎ先の口座を確かめているあいだ）に社員1人の AI を止めても、送らず、お願いは失敗や古いにならず残る（Codex 1回目）', async () => {
    const { approval } = await aiAsksAmount('1000000002', 3100000)
    const n = patches()
    arrival.on = (method, path) => {
      if (method === 'GET' && path.startsWith('/account-info/')) { arrival.on = null; services.agentStops.stop(owner, { userId: 'ap-member' }) }
    }
    try {
      expect(await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '前例どおり' }))
        .toMatchObject({ status: 403, body: { code: 'ACB_STOPPED' } })
      expect(stateOf(approval.id).state).toBe('pending')
      expect(patches()).toBe(n)
    } finally {
      arrival.on = null
      for (const s of services.agentStops.get(owner).value.active) services.agentStops.release(owner, s.id)
    }
    expect((await person('ap-member', 'POST', `/${approval.id}/withdraw`)).status).toBe(200)
  })

  it('社員1人の AI を止めているあいだは、その人の AI が出したお願いを承認しても送らず、お願いは残る（F3）', async () => {
    const { approval } = await aiAsksAmount('1000000002', 2400000)
    const n = patches()
    services.agentStops.stop(owner, { userId: 'ap-member', tool: 'mcp-external' })
    try {
      expect(await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '前例どおり' }))
        .toMatchObject({ status: 403, body: { code: 'ACB_STOPPED', error: '管理者が AI の動きを止めています。再開されるまで使えません。' } })
      expect(stateOf(approval.id).state).toBe('pending')
      expect(patches()).toBe(n)
    } finally {
      for (const s of services.agentStops.get(owner).value.active) services.agentStops.release(owner, s.id)
    }
    // Released: the request is still the requester's to withdraw (not approved here, so no other test's precedents change).
    expect((await person('ap-member', 'POST', `/${approval.id}/withdraw`)).status).toBe(200)
  })
})

describe('who reads and who approves', () => {
  it('requester, approver and owners read it; a manager of another department and others get the same 404 as a missing one', async () => {
    const { approval } = await aiAsksAmount('1000000001', 1500000)
    expect((await person('ap-member', 'GET', `/${approval.id}`)).status).toBe(200)
    expect((await person('ap-boss', 'GET', `/${approval.id}`)).body.data.approval.viewerMayApprove).toBe(true)
    expect((await person('ap-owner', 'GET', `/${approval.id}`)).status).toBe(200)
    const missing = await person('ap-boss2', 'GET', '/approval-0000000000000000')
    for (const u of ['ap-boss2', 'ap-reader']) expect(await person(u, 'GET', `/${approval.id}`)).toEqual(missing)
    expect(missing).toMatchObject({ status: 404, body: { code: 'APPROVAL_NOT_FOUND' } })
    // The AI reads it with its token (read only).
    expect((await call({ token: await tokenFor('ap-member'), method: 'GET', path: `/api/records-ai/approvals/${approval.id}` })).status).toBe(200)
    // Lists: the approver's to-me has it, the requester's mine has it, the dev manager sees nothing.
    expect((await person('ap-boss', 'GET', '?scope=to-me')).body.data.approvals.map((a: Json) => a.id)).toContain(approval.id)
    expect((await person('ap-member', 'GET', '?scope=mine')).body.data.approvals.map((a: Json) => a.id)).toContain(approval.id)
    expect((await person('ap-boss2', 'GET', '?scope=to-me&state=any')).body.data).toEqual({ approvals: [], total: 0 })
  })

  it('the AI cannot approve, send back or withdraw: no route for its token, and its token is no session', async () => {
    const { approval } = await aiAsksAmount('1000000001', 1500000)
    const token = await tokenFor('ap-boss')
    const n = patches()
    for (const action of ['approve', 'send-back', 'withdraw']) {
      const body = { hash: approval.hash, reason: 'AI が承認' }
      expect((await call({ token, method: 'POST', path: `/api/records-ai/approvals/${approval.id}/${action}`, body })).status).toBe(404)
      expect((await call({ token, method: 'POST', path: `${A}/${approval.id}/${action}`, body })).status).toBe(401)
    }
    expect(stateOf(approval.id).state).toBe('pending')
    expect(patches()).toBe(n)
  })

  it('a dept_manager request: not the requester, not a manager of another department; no reason or a wrong hash writes nothing', async () => {
    const { approval } = await aiAsksAmount('1000000001', 1500000)
    const n = patches()
    const body = { hash: approval.hash, reason: '前例どおりの増額' }
    expect(await person('ap-member', 'POST', `/${approval.id}/approve`, body)).toMatchObject({ status: 403, body: { code: 'NOT_APPROVER' } })
    expect((await person('ap-boss2', 'POST', `/${approval.id}/approve`, body)).status).toBe(404)
    expect(await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '  ' })).toMatchObject({ status: 400, body: { code: 'REASON_REQUIRED' } })
    expect(await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: `sha256:${'a'.repeat(64)}`, reason: '前例どおり' }))
      .toMatchObject({ status: 409, body: { code: 'CONTENT_CHANGED', error: '内容が変わりました。もう一度確かめてください' } })
    expect(await person('ap-boss', 'POST', `/${approval.id}/send-back`, { reason: '' })).toMatchObject({ status: 400, body: { code: 'REASON_REQUIRED' } })
    expect(stateOf(approval.id).state).toBe('pending')
    expect(patches()).toBe(n)
  })
})

describe('approving', () => {
  it('a deal in an audience (records.md "Audiences"): the request is in it — an approver inside is asked, nobody outside reads it; nobody inside to ask = refused', async () => {
    const deal = recordOf('1000000001')
    db.prepare("INSERT INTO record_audiences (company_id, id, created_at, created_by) VALUES (?, 'ap-aud', ?, 'x')").run(CO, ts())
    const inside = (u: string) => db.prepare("INSERT INTO record_audience_subjects (company_id, audience_id, subject_type, subject_id, added_at, added_by) VALUES (?, 'ap-aud', 'user', ?, ?, 'x')").run(CO, u, ts())
    inside('ap-member'); inside('ap-boss')
    db.prepare("UPDATE records SET audience_id = 'ap-aud' WHERE company_id = ? AND id = ?").run(CO, deal)
    try {
      const { approval } = await aiAsksAmount('1000000001', 1510000)
      expect(approval.approver).toBe('ap-boss')
      expect(db.prepare('SELECT audience_id FROM records WHERE company_id = ? AND id = ?').get(CO, approval.id)).toEqual({ audience_id: 'ap-aud' })
      // ap-boss2 reads the folder 営業部, and is outside the audience.
      const reads = async (u: string) => (await services.records.get({ companyId: CO, userId: u, role: 'member' }, approval.id)).ok
      expect([await reads('ap-boss'), await reads('ap-member'), await reads('ap-boss2')]).toEqual([true, true, false])
      expect((await person('ap-boss2', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: 'x' })).status).toBe(404)
      // The manager taken out: the next request is not theirs.
      db.prepare("DELETE FROM record_audience_subjects WHERE audience_id = 'ap-aud' AND subject_id = 'ap-boss'").run()
      const next = await aiAsksAmount('1000000001', 1520000)
      expect(['ap-boss', 'ap-boss2']).not.toContain(next.approval.approver)
      for (const a of [approval, next.approval]) db.prepare("UPDATE record_state SET state = 'withdrawn' WHERE company_id = ? AND record_id = ?").run(CO, a.id)
    } finally {
      db.prepare('UPDATE records SET audience_id = NULL WHERE company_id = ? AND id = ?').run(CO, deal)
    }
  })

  it('a deal whose type says who reads it (its 担当): the request goes to someone who reads the deal; the department manager outside it does not see it on any road', async () => {
    const deal = recordOf('1000000001')
    const setAudience = (json: string | null) => db.prepare("UPDATE record_types SET audience = ? WHERE company_id = ? AND name = 'deal'").run(json, CO)
    setAudience('[{"type":"field","id":"assignee"}]')
    try {
      expect(db.prepare('SELECT json_extract(fields, \'$.assignee\') AS a FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, deal)).toEqual({ a: 'ap-member' })
      const { approval } = await aiAsksAmount('1000000001', 1530000)
      // ap-boss manages 営業部 (the dept_manager rule) but is not the 担当: not asked, and the request is not theirs to see.
      expect(approval.approver).not.toBe('ap-boss')
      const boss = { companyId: CO, userId: 'ap-boss', role: 'member' }
      expect((await services.records.get(boss, approval.id)).ok).toBe(false)
      expect((await person('ap-boss', 'GET', `/${approval.id}`)).status).toBe(404)
      expect((await person('ap-boss', 'GET', '?scope=to-me')).body.data.approvals.map((a: Json) => a.id)).not.toContain(approval.id)
      // Those inside read it: the requester (the 担当) and the one asked.
      expect((await person('ap-member', 'GET', `/${approval.id}`)).status).toBe(200)
      expect((await person(approval.approver, 'GET', `/${approval.id}`)).status).toBe(200)
      db.prepare("UPDATE record_state SET state = 'withdrawn' WHERE company_id = ? AND record_id = ?").run(CO, approval.id)
    } finally {
      setAudience(null)
    }
  })

  it('used once: two approvals at the same moment make one PATCH; approved, the operation id, and a decision by the approver', async () => {
    const { approval, deal } = await aiAsksAmount('1000000001', 1500000)
    const decided = vi.spyOn(services.decisions, 'record')
    const n = patches()
    const [a, b] = await Promise.all([
      person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '対象拡大のため妥当' }),
      call({ user: 'ap-owner', method: 'POST', path: `${A}/${approval.id}/approve`, body: { hash: approval.hash, reason: '妥当' } }),
    ])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    expect([a, b].find(r => r.status === 409)!.body.code).toBe('NOT_PENDING')
    expect(patches()).toBe(n + 1)
    expect(fake.deal('1000000001')!.properties.amount).toBe('1500000')
    const won = [a, b].find(r => r.status === 200)!.body.data
    expect(won.approval).toMatchObject({ state: 'approved', outcome: { resultOperationId: won.operation.id } })
    expect(won.operation).toMatchObject({ state: 'applied', approvedBy: expect.any(String) })
    // The ledger of the deal: the requester's AI did it, with the approver's reason.
    const entry = services.recordEngine.history({ companyId: CO, userId: 'ap-member', role: 'member' }, deal).value.entries.at(-1)
    expect(entry).toMatchObject({ actorId: 'ap-member', actorKind: 'ai', isDecision: true, changes: [{ field: 'amount', before: 1200000, after: 1500000 }] })
    expect(decided).toHaveBeenCalledTimes(1)
    const [by, actor, body] = decided.mock.calls[0] as Json[]
    expect(actor).toEqual({ kind: 'human' })
    expect(by.userId).toBe(won.operation.approvedBy)
    // The deal is a まとまり (implements bundle): the decision links it as one, never by the type's name.
    expect(body).toMatchObject({ folder: '営業部', important: true, title: '金額の変更を承認', links: { approval: approval.id, bundle: deal } })
    expect(body.title).not.toContain('サンプル')
    decided.mockRestore()
  })

  it('HubSpot changed since the request: stale, nothing written', async () => {
    const { approval } = await aiAsksAmount('1000000002', 1000000)
    fake.changeDealOutside('1000000002', { amount: '850000' })
    const n = patches()
    const r = await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })
    expect(r).toMatchObject({ status: 409, body: { code: 'CHANGED_OUTSIDE', error: 'HubSpot 側で変わっています。もう一度お願いし直してください', approval: { state: 'stale' } } })
    expect(patches()).toBe(n)
    expect(fake.deal('1000000002')!.properties.amount).toBe('850000')
  })

  it('a stopped plugin refuses at approval time and the request stays pending; it can be approved after resuming', async () => {
    const { approval } = await aiAsksAmount('1000000007', 5000000)
    expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: false })).ok).toBe(true)
    const n = patches()
    expect(await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })).toMatchObject({ status: 409, body: { code: 'PLUGIN_NOT_ACTIVE' } })
    expect(stateOf(approval.id).state).toBe('pending')
    expect(patches()).toBe(n)
    expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: true })).ok).toBe(true)
    expect((await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })).body.data.approval.state).toBe('approved')
  })

  it('sent back with a reason: the requester\'s turn again; they withdraw it', async () => {
    const { approval } = await aiAsksAmount('1000000010', 700000)
    const token = await tokenFor('ap-member')
    const aiRead = () => call({ token, method: 'GET', path: `/api/records-ai/item/${approval.id}` })
    expect((await aiRead()).body.data.sentBack).toBeUndefined()
    const back = await person('ap-boss', 'POST', `/${approval.id}/send-back`, { reason: '見積書の版が古い' })
    expect(back.body.data.approval).toMatchObject({ state: 'sent_back', outcome: { note: '見積書の版が古い', by: 'ap-boss' } })
    const entry = services.recordEngine.history({ companyId: CO, userId: 'ap-member', role: 'member' }, approval.id).value.entries.find((e: Json) => e.action === 'send_back')
    expect((await aiRead()).body.data.sentBack).toEqual({ by: 'ap-boss', at: entry.at, reason: '見積書の版が古い' })
    const turn = services.records.myTurn({ companyId: CO, userId: 'ap-member', role: 'member' })
    expect(turn.value.records.map((r: Json) => r.id)).toContain(approval.id)
    expect(await person('ap-boss', 'POST', `/${approval.id}/withdraw`)).toMatchObject({ status: 403, body: { code: 'NOT_REQUESTER' } })
    expect((await person('ap-member', 'POST', `/${approval.id}/withdraw`)).body.data.approval.state).toBe('withdrawn')
    expect((await aiRead()).body.data.sentBack).toBeUndefined()
  })
})

describe('precedents and materials', () => {
  it('earlier approvals of the same field in the department, only as far as the viewer may read (counts too)', async () => {
    const { approval } = await aiAsksAmount('1000000010', 650000)
    const boss = (await person('ap-boss', 'GET', `/${approval.id}`)).body.data.approval
    // Approved on deals 1 and 7, sent back on 10 (withdrawn later: no longer a precedent) — amount, 営業部.
    expect(boss.precedents.total).toBe(2)
    expect(boss.precedents.items[0]).toMatchObject({ state: 'approved', fields: [{ label: '金額' }], reason: '妥当' })
    expect(boss.materials).toEqual([{ kind: 'record', recordId: recordOf('1000000010'), title: expect.any(String), version: expect.any(Number) }])
    // A place only the manager reads.
    db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('ap-s-secret', ?, '営業部/特別', 'folder', ?)`).run(CO, ts())
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'ap-r5', 'ap-s-secret', 'user', 'ap-member', 0, 0, ?)`).run(CO, ts())
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'ap-r6', 'ap-s-secret', 'user', 'ap-boss', 1, 1, ?)`).run(CO, ts())
    const deal7 = recordOf('1000000007')
    const old7 = (db.prepare("SELECT source_id FROM record_links WHERE company_id = ? AND name = 'bundle' AND target_id = ?").all(CO, deal7) as Json[]).map(r => r.source_id)
    const moveTo = (ids: string[], folder: string) => { for (const id of ids) db.prepare('UPDATE records SET folder = ? WHERE company_id = ? AND id = ?').run(folder, CO, id) }
    const seen = async (user: string) => (await person(user, 'GET', `/${approval.id}`)).body.data.approval.precedents
    // Only the deal it was about moves there: the member no longer sees (or counts) that precedent.
    moveTo([deal7], '営業部/特別')
    expect((await seen('ap-member')).total).toBe(1)
    expect((await seen('ap-member')).items.map((p: Json) => p.approvalId)).not.toEqual(expect.arrayContaining(old7))
    expect((await seen('ap-boss')).total).toBe(2)
    // Only the earlier request itself moves there: the same.
    moveTo([deal7], '営業部')
    moveTo(old7, '営業部/特別')
    expect((await seen('ap-member')).total).toBe(1)
    expect((await seen('ap-boss')).total).toBe(2)
  })
})

describe('the meeting the request named (「元の会議」)', () => {
  it('is kept with the approved change while the requester still reads it', async () => {
    const { createServiceRecordWriter } = await import('../../src/services/record-engine')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
    const { systemClock, randomIds } = await import('../../src/adapters/system')
    const writer = createServiceRecordWriter({
      companyData: sqliteCompanyData(db), transactions: sqliteTransactions(db), clock: systemClock, ids: randomIds,
      isMember: () => true, roleOf: () => 'member', notify: () => {},
    })
    const made = writer.create(CO, { type: 'meeting', title: '予算の打ち合わせ', folder: '営業部', state: 'received', fields: { assignee: 'ap-member' }, actor: { id: 'ap-member', kind: 'human', source: null } })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    const meeting = made.record.id as string
    const id = recordOf('1000000007')
    const r = await call({
      token: await tokenFor('ap-member'), method: 'POST', path: `/api/records-ai/plugins/sample-sales/records/${id}/operations/update_deal`,
      body: { expectedVersion: versionOf(id), fields: { amount: 1234000 }, note: '会議で予算が決まったため', basis: { meetingId: meeting, quote: '予算は決まりました' } },
    })
    expect(r.status, JSON.stringify(r.body)).toBe(202)
    const approval = r.body.data.approval as Json
    expect((await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })).status).toBe(200)
    const decisionNow = () => JSON.parse((db.prepare('SELECT decision FROM record_ledger WHERE company_id = ? AND record_id = ? AND version = ?').get(CO, id, versionOf(id)) as Json).decision)
    expect(decisionNow().materials).toEqual([{ kind: 'record', id: meeting, version: versionOf(meeting) }])

    // Asked again, the requester no longer reads the meeting by the time it is approved: approved without it.
    const again = await call({
      token: await tokenFor('ap-member'), method: 'POST', path: `/api/records-ai/plugins/sample-sales/records/${id}/operations/update_deal`,
      body: { expectedVersion: versionOf(id), fields: { amount: 1250000 }, note: '会議で予算が少し増えたため', basis: { meetingId: meeting, quote: '少し増やせます' } },
    })
    expect(again.status, JSON.stringify(again.body)).toBe(202)
    db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run('ap-owner', CO, meeting)
    try {
      const second = again.body.data.approval as Json
      expect((await person('ap-boss', 'POST', `/${second.id}/approve`, { hash: second.hash, reason: '妥当' })).status).toBe(200)
      expect(decisionNow().materials).toEqual([])
    } finally { db.prepare('UPDATE records SET personal_owner = NULL WHERE company_id = ? AND id = ?').run(CO, meeting) }
  })
})

describe('every other road to a record (security review 2026-12-13 #1, #2, #8)', () => {
  it('someone who reads the folder but is not among a request\'s people finds it on no road: query, count, item, history, the deal\'s links', async () => {
    const { approval, deal } = await aiAsksAmount('1000000001', 1700000)
    // ap-boss2 reads 営業部 (rule r4) but neither asked nor qualifies: the request's own API already says 404.
    expect((await person('ap-boss2', 'GET', `/${approval.id}`)).status).toBe(404)
    const outsider = await tokenFor('ap-boss2')
    const viaAi = await call({ token: outsider, method: 'POST', path: '/api/records-ai/query', body: { type: 'approval' } })
    expect(viaAi.status).toBe(200)
    expect(JSON.stringify(viaAi.body)).not.toContain(approval.id)
    expect(viaAi.body.data.total ?? viaAi.body.data.records.length).toBe(0)
    const missing = await call({ token: outsider, method: 'GET', path: '/api/records-ai/item/approval-0000000000000000' })
    expect(await call({ token: outsider, method: 'GET', path: `/api/records-ai/item/${approval.id}` })).toEqual(missing)
    expect((await call({ token: outsider, method: 'GET', path: `/api/records-ai/item/${approval.id}/history` })).status).toBe(missing.status)
    const viaSession = await call({ user: 'ap-boss2', method: 'POST', path: `/api/companies/${CO}/records/query`, body: { type: 'approval' } })
    expect(JSON.stringify(viaSession.body)).not.toContain(approval.id)
    expect((await call({ user: 'ap-boss2', method: 'GET', path: `/api/companies/${CO}/records/item/${approval.id}` })).status).toBe(404)
    // The deal it is about is read by ap-boss2: its links (an approval's 'bundle' back link) never name the request.
    const dealSeen = await call({ user: 'ap-boss2', method: 'GET', path: `/api/companies/${CO}/records/item/${deal}` })
    expect(dealSeen.status).toBe(200)
    expect(JSON.stringify(dealSeen.body)).not.toContain(approval.id)
    // Its people do find it: the requester's AI and the approver.
    const own = await call({ token: await tokenFor('ap-member'), method: 'POST', path: '/api/records-ai/query', body: { type: 'approval' } })
    expect(JSON.stringify(own.body)).toContain(approval.id)
    expect(JSON.stringify((await call({ user: 'ap-boss', method: 'POST', path: `/api/companies/${CO}/records/query`, body: { type: 'approval' } })).body)).toContain(approval.id)
  })

  it('a card\'s precedents are only requests its viewer may open themselves — not every one in a folder they read (counts too)', async () => {
    const { approval } = await aiAsksAmount('1000000010', 640000)
    const seen = async (user: string) => (await person(user, 'GET', `/${approval.id}`)).body.data.approval.precedents
    const before = await seen('ap-member')
    expect(before.total).toBeGreaterThan(0)
    // One earlier request becomes someone else's (asked by and of the admin): the member reads its folder, not it.
    const other = before.items[0].approvalId as string
    const fieldsBefore = (db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, other) as Json).fields as string
    const theirs = { ...JSON.parse(fieldsBefore), requested_by: 'ap-admin', assignee: 'ap-admin', next_actor: null }
    db.prepare('UPDATE record_state SET fields = ? WHERE company_id = ? AND record_id = ?').run(JSON.stringify(theirs), CO, other)
    try {
      const after = await seen('ap-member')
      expect(after.total).toBe(before.total - 1)
      expect(after.items.map((p: Json) => p.approvalId)).not.toContain(other)
      expect(JSON.stringify(after)).not.toContain(other)
      // 営業部's manager qualifies to approve it and still sees (and counts) it.
      expect((await seen('ap-boss')).items.map((p: Json) => p.approvalId)).toContain(other)
    } finally {
      db.prepare('UPDATE record_state SET fields = ? WHERE company_id = ? AND record_id = ?').run(fieldsBefore, CO, other)
    }
  })

  it('a request whose record its viewer no longer reads shows no values of it (the change is left out)', async () => {
    const { approval, deal } = await aiAsksAmount('1000000002', 2100000)
    expect((await person('ap-member', 'GET', `/${approval.id}`)).body.data.approval.changes).toHaveLength(1)
    db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('ap-s-hidden', ?, '営業部/秘', 'folder', ?)`).run(CO, ts())
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'ap-r7', 'ap-s-hidden', 'user', 'ap-member', 0, 0, ?)`).run(CO, ts())
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'ap-r8', 'ap-s-hidden', 'user', 'ap-boss', 1, 1, ?)`).run(CO, ts())
    const before = (db.prepare('SELECT folder FROM records WHERE company_id = ? AND id = ?').get(CO, deal) as Json).folder
    db.prepare('UPDATE records SET folder = ? WHERE company_id = ? AND id = ?').run('営業部/秘', CO, deal)
    try {
      const card = (await person('ap-member', 'GET', `/${approval.id}`)).body.data.approval
      expect(card.recordId).toBeNull()
      expect(card.changes).toEqual([])
      expect(JSON.stringify(card)).not.toMatch(/2,?100,?000/)
      // Nor in the requester's list line.
      const line = (await person('ap-member', 'GET', '?scope=mine')).body.data.approvals.find((x: Json) => x.id === approval.id)
      expect(line.summary).not.toMatch(/2,?100,?000/)
      // The approver still reads the deal and sees the change.
      expect((await person('ap-boss', 'GET', `/${approval.id}`)).body.data.approval.changes).toHaveLength(1)
      // The approver loses it too: no values, and approving it is refused (what they cannot see they cannot approve).
      db.prepare("UPDATE scope_rules SET can_read = 0, can_write = 0 WHERE company_id = ? AND id = 'ap-r8'").run(CO)
      const blind = (await person('ap-boss', 'GET', `/${approval.id}`)).body.data.approval
      expect(blind.changes).toEqual([])
      const before = patches()
      const refused = await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: blind.hash, reason: '妥当' })
      expect(refused).toMatchObject({ status: 403, body: { code: 'TARGET_UNREADABLE', error: '対象の記録を読めないので、承認できません。依頼した人に確かめてください' } })
      expect(patches()).toBe(before)
      expect(stateOf(approval.id)).toMatchObject({ state: 'pending' })
      // Sending it back stays open.
      expect((await person('ap-boss', 'POST', `/${approval.id}/send-back`, { reason: '中身を確かめられません' })).status).toBe(200)
      expect(stateOf(approval.id)).toMatchObject({ state: 'sent_back' })
    } finally {
      db.prepare('UPDATE records SET folder = ? WHERE company_id = ? AND id = ?').run(before, CO, deal)
    }
  })

  describe('a request to add something to a record (a 商談の記録): its title, quote and draft reason are shown only to who reads that record now', () => {
    const TITLE = '架空商事との値引きの相談'
    const QUOTE = '三月までに決めたいとのこと'
    const DRAFT = '相談で決まったため'
    const ask = async (externalId: string) => {
      const deal = recordOf(externalId)
      const r = await services.approvals.request({ companyId: CO, userId: 'ap-member', role: 'member' }, { kind: 'human' }, 'sample-sales', deal, 'log_meeting',
        { title: TITLE, body: '打ち合わせの中身', at: '2026-12-01T10:00:00+09:00', basis: { meetingId: null, quote: QUOTE }, note: DRAFT })
      expect(r.ok, JSON.stringify(r)).toBe(true)
      return { deal, approval: r.value.approval as Json }
    }
    /** Every road a member (their app, the phone page: the same routes) and their AI read a request by, as one text; plus the list line. */
    const roads = async (user: string, id: string) => {
      const token = await tokenFor(user)
      const lists = await Promise.all(['to-me', 'mine'].flatMap(scope => [
        person(user, 'GET', `?scope=${scope}`), call({ token, method: 'GET', path: `/api/records-ai/approvals?scope=${scope}` }),
      ]))
      const cards = [await person(user, 'GET', `/${id}`), await call({ token, method: 'GET', path: `/api/records-ai/approvals/${id}` })]
      for (const r of [...lists, ...cards]) expect(r.status).toBe(200)
      const others = [
        await call({ user, method: 'GET', path: `/api/companies/${CO}/records/item/${id}` }),
        await call({ token, method: 'GET', path: `/api/records-ai/item/${id}` }),
        await call({ user, method: 'GET', path: `/api/companies/${CO}/records/item/${id}/history` }),
        await call({ user, method: 'GET', path: `/api/companies/${CO}/records/item/${id}/versions/1` }),
        await call({ user, method: 'POST', path: `/api/companies/${CO}/records/query`, body: { type: 'approval' } }),
        await call({ token, method: 'POST', path: '/api/records-ai/query', body: { type: 'approval' } }),
        await call({ token, method: 'GET', path: `/api/records-ai/item/${id}/history` }),
        await call({ user, method: 'GET', path: `/api/companies/${CO}/approval-batches` }),
      ]
      const lines = lists.flatMap(r => r.body.data.approvals as Json[]).filter(x => x.id === id)
      for (const [i, r] of others.entries()) expect(r.status, `road ${i} for ${user}: ${JSON.stringify(r.body)}`).toBe(200)
      return { card: cards[0].body.data.approval as Json, lines, others: others.map(r => JSON.stringify(r.body)), text: JSON.stringify([lines, cards, others]) }
    }
    const seesAll = async (user: string, id: string) => {
      const { card, lines, others } = await roads(user, id)
      // Every road that carries the request's own fields still tells who reads the record (the last is the batch cards).
      expect(others.slice(0, -1).filter(t => !t.includes(DRAFT)).length, user).toBe(0)
      expect([card.create?.title, card.basis.quote, card.proposedReason, card.contentHidden], user).toEqual([TITLE, user === 'ap-member' ? QUOTE : null, DRAFT, undefined]) // The quote names no meeting: who asked only.
      expect(lines.length, user).toBeGreaterThan(0)
      for (const l of lines) expect(l.summary, user).toContain(TITLE)
    }
    const seesNone = async (user: string, id: string) => {
      const { card, lines, text } = await roads(user, id)
      expect(card, user).toMatchObject({ recordId: null, recordTitle: null, changes: [], create: null, basis: { quote: null }, proposedReason: null, contentHidden: true, viewerMayApprove: true })
      expect(card.recordGone, user).toBeUndefined()
      // Still in their list — it can be sent back — with what kind of request it is, and no more.
      expect(lines.length, user).toBeGreaterThan(0)
      for (const l of lines) expect(l, user).toMatchObject({ operationLabel: '商談の記録を残す', recordTitle: null, summary: '商談の記録を残す：' })
      for (const words of [TITLE, QUOTE, DRAFT]) expect(text, user).not.toContain(words)
    }

    /**
     * The phone page itself (server/src/phone/phone.js) on this server, as `user`, with this request opened: what it draws and
     * puts in the reason field. (Its company list is this company and its list is narrowed to this request, so the page opens this one: the card
     * is the server's.)
     */
    const onPhone = async (user: string, id: string) => {
      const { ids } = await runPhonePage(async c => {
        // The company list's route is not mounted here: this company.
        if (c.path === '/api/companies') return { status: 200, json: { success: true, data: [{ id: CO, name: CO }] } }
        const r = await call({ user, method: c.method, path: c.path, ...(c.body !== null ? { body: c.body } : {}) })
        if (c.path.endsWith('/approvals?scope=to-me&state=pending') && r.body?.data?.approvals) r.body.data.approvals = r.body.data.approvals.filter((a: Json) => a.id === id)
        return { status: r.status, json: r.body }
      })
      expect(ids.approvals.children.length, JSON.stringify([user, ids.approvals.text(), ids.notice.textContent])).toBe(1)
      const { li, reason } = await openFirstApproval(ids)
      return { text: li.text(), reason: reason?.value ?? null }
    }

    const narrowed: Array<{ name: string; blind: string[]; sees: string[]; narrow: (deal: string) => void }> = [
      { name: 'an owner-only record', blind: ['ap-boss', 'ap-owner', 'ap-admin'], sees: ['ap-member'],
        narrow: deal => { db.prepare("UPDATE records SET personal_owner = 'ap-member' WHERE company_id = ? AND id = ?").run(CO, deal) } },
      { name: 'a members-only record', blind: ['ap-boss', 'ap-owner', 'ap-admin'], sees: ['ap-member'],
        narrow: deal => {
          db.prepare("UPDATE records SET personal_owner = '@members' WHERE company_id = ? AND id = ?").run(CO, deal)
          db.prepare("INSERT INTO record_viewers (company_id, record_id, user_id, added_at, added_by) VALUES (?, ?, 'ap-member', ?, 'ap-member')").run(CO, deal, ts())
        } },
      { name: 'a record in a folder the department manager does not read', blind: ['ap-boss'], sees: ['ap-member', 'ap-owner'],
        narrow: deal => {
          db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('ap-s-attach', ?, '営業部/別', 'folder', ?)`).run(CO, ts())
          for (const [id, user, read] of [['ap-r-at1', 'ap-boss', 0], ['ap-r-at2', 'ap-member', 1]] as const) {
            db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'ap-s-attach', 'user', ?, ?, ?, ?)`).run(CO, id, user, read, read, ts())
          }
          db.prepare("UPDATE records SET folder = '営業部/別' WHERE company_id = ? AND id = ?").run(CO, deal)
        } },
    ]
    for (const c of narrowed) {
      it(`${c.name}: the card, the list, the AI's tools and the other roads show neither to those who do not read it; approving stays refused, sending back open`, async () => {
        const { deal, approval } = await ask('1000000002')
        const was = db.prepare('SELECT folder, personal_owner FROM records WHERE company_id = ? AND id = ?').get(CO, deal) as Json
        try {
          // While they read the record, whoever may approve sees what would be added.
          for (const u of [...c.blind, ...c.sees]) await seesAll(u, approval.id)
          // The phone page starts the reason with the request's draft for whoever reads the record (#1687's rule)...
          expect(await onPhone('ap-boss', approval.id)).toMatchObject({ reason: DRAFT })
          c.narrow(deal)
          for (const u of c.sees) await seesAll(u, approval.id)
          for (const u of c.blind) await seesNone(u, approval.id)
          // ...and for one who no longer does, an empty field: neither the draft nor the request's words are on the page.
          const blindPhone = await onPhone('ap-boss', approval.id)
          expect(blindPhone.reason).toBe('')
          for (const words of [TITLE, QUOTE, DRAFT]) expect(blindPhone.text).not.toContain(words)
          const refused = await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })
          expect(refused).toMatchObject({ status: 403, body: { code: 'TARGET_UNREADABLE' } })
          expect(stateOf(approval.id)).toMatchObject({ state: 'pending' })
          // Sent back from a card opened before, the draft left as it was: not told as the decider's own words here either.
          const back = await person('ap-boss', 'POST', `/${approval.id}/send-back`, { reason: DRAFT })
          expect(back.status).toBe(200)
          for (const words of [TITLE, DRAFT]) expect(JSON.stringify(back.body)).not.toContain(words)
          const entries = async (user: string) => (await call({ user, method: 'GET', path: `/api/companies/${CO}/records/item/${approval.id}/history` })).body.data.entries as Json[]
          for (const u of c.blind) {
            expect((await entries(u)).find(e => e.action === 'send_back'), u).toMatchObject({ note: '' })
            expect(JSON.stringify(await entries(u)), u).not.toContain(DRAFT)
          }
          for (const u of c.sees) expect((await entries(u)).find(e => e.action === 'send_back'), u).toMatchObject({ note: DRAFT })
        } finally {
          db.prepare('UPDATE records SET folder = ?, personal_owner = ? WHERE company_id = ? AND id = ?').run(was.folder, was.personal_owner, CO, deal)
          db.prepare('DELETE FROM record_viewers WHERE company_id = ? AND record_id = ?').run(CO, deal)
          await person('ap-member', 'POST', `/${approval.id}/withdraw`)
        }
      })
    }

    it('a reason is never searched among requests: asked of them, refused; asked of every type, they are left out', async () => {
      const { approval } = await ask('1000000002')
      const query = (body: Json) => call({ user: 'ap-boss', method: 'POST', path: `/api/companies/${CO}/records/query`, body })
      try {
        expect((await query({ type: 'approval', fields: { reason: DRAFT } })).status).toBe(400)
        const all = await query({ fields: { reason: DRAFT } })
        expect(all.status).toBe(200)
        expect(all.body.data.records.map((x: Json) => x.id)).not.toContain(approval.id)
      } finally {
        await person('ap-member', 'POST', `/${approval.id}/withdraw`)
      }
    })

    it('the decision an approval leaves: the draft left as it was is copied only while the record is read as widely as the department; the approver\'s own words always', async () => {
      const setAudience = (json: string | null) => db.prepare("UPDATE record_types SET audience = ? WHERE company_id = ? AND name = 'deal'").run(json, CO)
      const decided = vi.spyOn(services.decisions, 'record')
      const why = async (by: string, reason: string) => {
        const { approval } = await ask('1000000002')
        const r = await person(by, 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason })
        expect(r.status, JSON.stringify(r.body)).toBe(200)
        return (decided.mock.calls.at(-1)![2] as Json).why as string
      }
      try {
        expect(await why('ap-boss', DRAFT)).toBe(DRAFT)
        setAudience('[{"type":"field","id":"assignee"}]')
        expect(await why('ap-owner', DRAFT)).not.toContain(DRAFT)
        expect(await why('ap-owner', '金額も妥当なため')).toBe('金額も妥当なため')
      } finally {
        setAudience(null)
        decided.mockRestore()
      }
    })

    describe('a request that names a meeting: its quote and the reason an AI wrote are shown only to who reads the meeting now', () => {
      const FROM_MEETING = '値引きは社内でまだ相談中のため'
      let meeting = ''
      const attendeesOnly = (on: boolean) => {
        db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run(on ? '@members' : null, CO, meeting)
        if (on) db.prepare("INSERT OR IGNORE INTO record_viewers (company_id, record_id, user_id, added_at, added_by) VALUES (?, ?, 'ap-member', ?, 'ap-member')").run(CO, meeting, ts())
        else db.prepare('DELETE FROM record_viewers WHERE company_id = ? AND record_id = ?').run(CO, meeting)
      }
      const operate = async (kind: 'ai' | 'human', operation: string, recordId: string | null, body: Json) => {
        const r = await services.approvals.request({ companyId: CO, userId: 'ap-member', role: 'member' }, { kind, ...(kind === 'ai' ? { source: 'claude' } : {}) }, 'sample-sales', recordId, operation,
          { note: FROM_MEETING, basis: { meetingId: meeting, quote: QUOTE }, ...body })
        expect(r.ok, JSON.stringify(r)).toBe(true)
        return r.value.approval as Json
      }
      const amount = (kind: 'ai' | 'human', deal: string, value: number) => operate(kind, 'update_deal', deal, { expectedVersion: versionOf(deal), fields: { amount: value } })
      const cardOf = async (user: string, id: string) => (await person(user, 'GET', `/${id}`)).body.data.approval as Json
      const historyOf = async (user: string, id: string) => {
        const token = await tokenFor(user)
        const both = [await call({ user, method: 'GET', path: `/api/companies/${CO}/records/item/${id}/history` }), await call({ token, method: 'GET', path: `/api/records-ai/item/${id}/history` })]
        for (const r of both) expect(r.status).toBe(200)
        return JSON.stringify(both.map(r => r.body))
      }
      beforeAll(async () => {
        const { ensureCoreTypes } = await import('../../src/services/record-index')
        const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
        ensureCoreTypes(sqliteCompanyData(db).forCompany(CO).records, ts())
        meeting = meetingWith(customerOf('2000000001'))
      })
      beforeEach(() => attendeesOnly(true))
      afterEach(() => attendeesOnly(false))

      it('every road before the press; the values stay in sight, and both come and go with the reading of the meeting', async () => {
        const approval = await amount('ai', recordOf('1000000002'), 1310000)
        try {
          for (const u of ['ap-boss', 'ap-owner', 'ap-admin']) {
            const { card, text } = await roads(u, approval.id)
            expect(card, u).toMatchObject({ basis: { meetingId: null, meetingTitle: null, quote: null }, proposedReason: null, reasonHidden: true, viewerMayApprove: true })
            expect(card.contentHidden, u).toBeUndefined()
            expect(card.changes.map((c: Json) => c.after), u).toEqual([1310000])
            for (const words of [QUOTE, FROM_MEETING]) expect(text, u).not.toContain(words)
          }
          const phone = await onPhone('ap-boss', approval.id)
          expect(phone).toMatchObject({ reason: PRESSED_REASON, text: expect.stringContaining('理由は、頼んだ人に聞いてください') })
          for (const words of [QUOTE, FROM_MEETING]) expect(phone.text).not.toContain(words)
          const shown = async (u: string) => { const c = await cardOf(u, approval.id); return [c.basis.quote, c.proposedReason, c.reasonHidden] }
          expect(await shown('ap-member')).toEqual([QUOTE, FROM_MEETING, undefined])
          attendeesOnly(false)
          expect(await shown('ap-boss')).toEqual([QUOTE, FROM_MEETING, undefined])
          attendeesOnly(true)
          expect(await shown('ap-boss')).toEqual([null, null, true])
          // Who asked keeps what they asked with, though the meeting is no longer theirs to read.
          db.prepare('DELETE FROM record_viewers WHERE company_id = ? AND record_id = ?').run(CO, meeting)
          expect(await shown('ap-member')).toEqual([QUOTE, FROM_MEETING, undefined])
        } finally { await person('ap-member', 'POST', `/${approval.id}/withdraw`) }
      })

      it('a person\'s own reason is theirs to say; the quote still follows the meeting', async () => {
        const approval = await amount('human', recordOf('1000000002'), 1320000)
        try {
          expect(await cardOf('ap-boss', approval.id)).toMatchObject({ basis: { quote: null }, proposedReason: FROM_MEETING, reasonHidden: true })
        } finally { await person('ap-member', 'POST', `/${approval.id}/withdraw`) }
      })

      it('a new record asked from the meeting: the same', async () => {
        const approval = await operate('ai', 'create_deal', null, { title: '会議から作る案件', fields: { next_step: '提案書を送る' } })
        try {
          expect(await cardOf('ap-boss', approval.id)).toMatchObject({ create: { title: '会議から作る案件' }, basis: { quote: null }, proposedReason: null, reasonHidden: true })
        } finally { await person('ap-member', 'POST', `/${approval.id}/withdraw`) }
      })

      it('who is kept from the reason may approve without writing one, and the record says so; anyone shown it, and a send-back, still need one', async () => {
        const deal = recordOf('1000000002')
        const approval = await amount('ai', deal, 1325000)
        const press = (what: string, reason: unknown) => person('ap-boss', 'POST', `/${approval.id}/${what}`, { hash: approval.hash, reason })
        for (const none of ['', PRESSED_REASON]) expect(await press('send-back', none)).toMatchObject({ status: 400, body: { code: 'REASON_REQUIRED' } })
        expect(await press('approve', undefined)).toMatchObject({ status: 400, body: { code: 'REASON_REQUIRED' } })
        attendeesOnly(false)
        expect(await press('approve', '')).toMatchObject({ status: 400, body: { code: 'REASON_REQUIRED' } })
        attendeesOnly(true)
        const r = await press('approve', ' ')
        expect(r, JSON.stringify(r.body)).toMatchObject({ status: 200, body: { data: { approval: { state: 'approved', outcome: { note: PRESSED_REASON } } } } })
        expect(await historyOf('ap-boss', deal)).toContain(PRESSED_REASON)
      })

      it('a quote with no meeting named: only who asked is shown it and the reason, and the 決めたこと does not copy them', async () => {
        attendeesOnly(false)
        const deal = recordOf('1000000002')
        const approval = await operate('ai', 'update_deal', deal, { expectedVersion: versionOf(deal), fields: { amount: 1327000 }, basis: { quote: QUOTE } })
        const shown = async (u: string) => { const c = await cardOf(u, approval.id); return [c.basis.quote, c.proposedReason, c.reasonHidden] }
        expect(await shown('ap-boss')).toEqual([null, null, true])
        expect(await shown('ap-member')).toEqual([QUOTE, FROM_MEETING, undefined])
        const decided = vi.spyOn(services.decisions, 'record')
        try {
          expect((await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: FROM_MEETING })).status).toBe(200)
          expect((decided.mock.calls.at(-1)![2] as Json).why).not.toContain(FROM_MEETING)
        } finally { decided.mockRestore() }
      })

      it('after the press: the deal\'s 経緯, its approval lines, the next request\'s precedents and the 決めたこと keep it from who does not read the meeting', async () => {
        const deal = recordOf('1000000002')
        const decided = vi.spyOn(services.decisions, 'record')
        try {
          const approval = await amount('ai', deal, 1330000)
          // Left as the draft, by who read it while the meeting was theirs to read.
          const r = await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: FROM_MEETING })
          expect(r.status, JSON.stringify(r.body)).toBe(200)
          expect(JSON.stringify(r.body)).not.toContain(FROM_MEETING)
          expect((decided.mock.calls.at(-1)![2] as Json).why).not.toContain(FROM_MEETING)
          const next = await amount('ai', deal, 1340000)
          const lines = (user: string) => JSON.stringify(services.approvals.onRecord({ companyId: CO, userId: user, role: 'member' }, 'sample-sales', ['update_deal'], deal))
          const told = async (user: string) => [
            (await historyOf(user, deal)).includes(FROM_MEETING), (await historyOf(user, approval.id)).includes(FROM_MEETING),
            lines(user).includes(FROM_MEETING), JSON.stringify((await cardOf(user, next.id)).precedents).includes(FROM_MEETING),
          ]
          expect(await told('ap-boss')).toEqual([false, false, false, false])
          expect(await told('ap-member')).toEqual([true, true, true, true])
          attendeesOnly(false)
          expect(await told('ap-boss')).toEqual([true, true, true, true])
          await person('ap-member', 'POST', `/${next.id}/withdraw`)
        } finally { decided.mockRestore() }
      })
    })

    it('a record that is gone: its request shows none of its words and says the record is gone, naming nothing of it', async () => {
      const { deal, approval } = await ask('1000000002')
      const remove = (at: string | null) => db.prepare('UPDATE records SET removed_at = ? WHERE company_id = ? AND id = ?').run(at, CO, deal)
      const card = async (user: string) => (await person(user, 'GET', `/${approval.id}`)).body.data.approval as Json
      try {
        remove(ts())
        for (const u of ['ap-boss', 'ap-member', 'ap-owner']) {
          expect(await card(u), u).toMatchObject({ recordId: null, recordTitle: null, changes: [], create: null, basis: { quote: null }, proposedReason: null, contentHidden: true, recordGone: true })
        }
        expect((await person('ap-boss', 'GET', '?scope=to-me')).body.data.approvals.find((x: Json) => x.id === approval.id).summary).toBe('商談の記録を残す：')
      } finally {
        remove(null)
        await person('ap-member', 'POST', `/${approval.id}/withdraw`)
      }
    })
  })
})

const customerOf = (externalId: string) => (db.prepare("SELECT record_id FROM plugin_external_links WHERE company_id = ? AND external_id = ? AND object = 'company'").get(CO, externalId) as Json).record_id as string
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

/** A sales meeting with a 相手 (as the minutes intake makes it), the member its assignee. */
function meetingWith(counterpart: string, assignee = 'ap-member'): string {
  const made = writer.create(CO, {
    type: 'meeting', title: '初回の打ち合わせ', folder: '営業部', state: 'received', fields: { assignee, external_count: 1 },
    links: { counterpart: [counterpart] }, actor: { id: 'ap-member', kind: 'human', source: null },
  })
  expect(made.ok, JSON.stringify(made)).toBe(true)
  return made.record.id
}

describe('someone the request names leaves the company before it is approved', () => {
  const withOwner = MAPPING.replace('assignee:   { from: hubspot_owner_id, write: false, people: owners }', 'assignee:   { from: hubspot_owner_id, write: true, people: owners }')
    .replace('"75123001": ap-member', '"75123001": ap-member\n    "75123002": ap-reader')
  const writes = () => fake.requests.filter(r => r.method === 'PATCH' || (r.method === 'POST' && r.path.endsWith('/objects/deals'))).length
  const leave = (user = 'ap-reader') => {
    const row = db.prepare('SELECT * FROM memberships WHERE company_id = ? AND user_id = ?').get(CO, user) as Json
    db.prepare('DELETE FROM memberships WHERE company_id = ? AND user_id = ?').run(CO, user)
    return () => db.prepare(`INSERT OR IGNORE INTO memberships (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row))
  }
  const askChange = async () => {
    const id = recordOf('1000000001')
    await call({ user: 'ap-member', method: 'POST', path: `/api/companies/${CO}/plugins/sample-sales/records/${id}/operations/refresh_deal`, body: {} })
    return call({ token: await tokenFor('ap-member'), method: 'POST', path: `/api/records-ai/plugins/sample-sales/records/${id}/operations/update_deal`, body: { expectedVersion: versionOf(id), fields: { assignee: 'ap-reader' }, note: '担当を替えるため' } })
  }
  const askNew = async () => call({
    token: await tokenFor('ap-member'), method: 'POST', path: '/api/records-ai/plugins/sample-sales/create/create_deal',
    body: { title: '担当の人がいなくなる案件', fields: { next_step: '提案書を送る', assignee: 'ap-reader' }, note: '新しい相談があったため', basis: { meetingId: meetingWith(customerOf('2000000001')), quote: '新しい相談' } },
  })

  beforeAll(async () => {
    const saved = await services.plugins.saveMapping(owner, 'sample-sales', { text: withOwner, acknowledgeAuto: ACK })
    expect(saved.ok, JSON.stringify(saved)).toBe(true)
  })
  afterAll(async () => { expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ACK })).ok).toBe(true) })

  for (const [name, ask] of [['a change', askChange], ['a new record', askNew]] as const) {
    it(`${name}: not sent, and the request is stale — ask again`, async () => {
      const asked = await ask()
      expect(asked.status, JSON.stringify(asked.body)).toBe(202)
      const approval = asked.body.data.approval
      const n = writes()
      const back = leave()
      try {
        const r = await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })
        expect(r).toMatchObject({ status: 409, body: { code: 'APPROVAL_STALE', approval: { state: 'stale' } } })
        expect(writes()).toBe(n)
      } finally { back() }
    })
  }

  // The account is the last thing read before a new record goes: only the check right before the send sees this leave.
  for (const [name, ask, read] of [['a change, the record being read', askChange, '/deals/1000000001'], ['a new record, the account being read', askNew, '/account-info/']] as const) it(`they leave while it is being sent (${name}): not sent either`, async () => {
    const asked = await ask()
    expect(asked.status, JSON.stringify(asked.body)).toBe(202)
    const approval = asked.body.data.approval
    const n = writes()
    let back: null | (() => unknown) = null
    arrival.on = (method, path) => { if (method === 'GET' && path.includes(read)) { arrival.on = null; back = leave() } }
    try {
      const r = await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })
      expect(back).not.toBeNull()
      expect(r).toMatchObject({ status: 409, body: { code: 'APPROVAL_STALE' } })
      expect(writes()).toBe(n)
    } finally { arrival.on = null; (back as null | (() => unknown))?.() }
  })

  it('a new record whose approver leaves while the account is read: not sent, the request stays pending', async () => {
    const asked = await askNew()
    const approval = asked.body.data.approval
    const n = writes()
    let back: null | (() => unknown) = null
    arrival.on = (method, path) => { if (method === 'GET' && path.includes('/account-info/')) { arrival.on = null; back = leave('ap-boss') } }
    try {
      await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })
      expect(back).not.toBeNull()
      expect(writes()).toBe(n)
      expect(stateOf(approval.id)).toMatchObject({ state: 'pending' })
    } finally { arrival.on = null; (back as null | (() => unknown))?.() }
  })

  it('still a member: sent as asked', async () => {
    const asked = await askChange()
    const approval = asked.body.data.approval
    try {
      const r = await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      expect(fake.deal('1000000001')!.properties.hubspot_owner_id).toBe('75123002')
    } finally {
      // Back to its own 担当, here too: the tests below ask as them.
      fake.changeDealOutside('1000000001', { hubspot_owner_id: '75123001' })
      const id = recordOf('1000000001')
      expect((await call({ user: 'ap-owner', method: 'POST', path: `/api/companies/${CO}/plugins/sample-sales/records/${id}/operations/refresh_deal`, body: {} })).status).toBe(200)
    }
  })
})

describe('the approver loses the record while it is sent (authorization review follow-up)', () => {
  it('the approval is settled, but its answer carries no operation — no values of a record the approver no longer reads', async () => {
    const { approval, deal } = await aiAsksAmount('1000000002', 2300000)
    db.prepare(`INSERT OR IGNORE INTO scopes (id, company_id, path, kind, created_at) VALUES ('ap-s-gone', ?, '営業部/去', 'folder', ?)`).run(CO, ts())
    db.prepare(`INSERT OR REPLACE INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'ap-r9', 'ap-s-gone', 'user', 'ap-boss', 0, 0, ?)`).run(CO, ts())
    db.prepare(`INSERT OR REPLACE INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'ap-r10', 'ap-s-gone', 'user', 'ap-member', 1, 1, ?)`).run(CO, ts())
    const before = (db.prepare('SELECT folder FROM records WHERE company_id = ? AND id = ?').get(CO, deal) as Json).folder
    arrival.on = method => {
      if (method !== 'PATCH') return
      arrival.on = null
      db.prepare('UPDATE records SET folder = ? WHERE company_id = ? AND id = ?').run('営業部/去', CO, deal)
    }
    try {
      const r = await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })
      expect(fake.deal('1000000002')!.properties.amount).toBe('2300000')
      expect(r.body.data?.operation ?? r.body.operation).toBeUndefined()
      expect(JSON.stringify(r.body)).not.toMatch(/2,?300,?000/)
      expect(stateOf(approval.id).state).not.toBe('pending')
    } finally {
      arrival.on = null
      db.prepare('UPDATE records SET folder = ? WHERE company_id = ? AND id = ?').run(before, CO, deal)
    }
  })

  it('the approver removed from the company while it is sent: no card and no operation (Codex follow-up round 1)', async () => {
    const { approval } = await aiAsksAmount('1000000001', 1700000)
    const row = db.prepare('SELECT * FROM memberships WHERE company_id = ? AND user_id = ?').get(CO, 'ap-boss') as Json
    arrival.on = method => {
      if (method !== 'PATCH') return
      arrival.on = null
      db.prepare('DELETE FROM memberships WHERE company_id = ? AND user_id = ?').run(CO, 'ap-boss')
    }
    try {
      const r = await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })
      expect(JSON.stringify(r.body)).not.toMatch(/1,?700,?000/)
      expect(r.body.data?.approval).toBeUndefined()
    } finally {
      arrival.on = null
      db.prepare(`INSERT OR IGNORE INTO memberships (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row))
    }
  })

  it('the approver removed while the outside record is read before the write: nothing is sent (follow-up round 3)', async () => {
    const { approval } = await aiAsksAmount('1000000001', 1800000)
    const row = db.prepare('SELECT * FROM memberships WHERE company_id = ? AND user_id = ?').get(CO, 'ap-boss') as Json
    const writes = () => fake.requests.filter(r => r.method === 'PATCH').length
    const n = writes()
    let read = false
    arrival.on = (method, path) => {
      if (method !== 'GET' || !path.endsWith('/deals/1000000001')) return
      arrival.on = null
      read = true
      db.prepare('DELETE FROM memberships WHERE company_id = ? AND user_id = ?').run(CO, 'ap-boss')
    }
    try {
      const r = await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })
      expect(read).toBe(true)
      expect(writes()).toBe(n)
      expect(fake.deal('1000000001')!.properties.amount).not.toBe('1800000')
      expect(JSON.stringify(r.body)).not.toMatch(/1,?800,?000/)
    } finally {
      arrival.on = null
      db.prepare(`INSERT OR IGNORE INTO memberships (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row))
    }
  })

  it('its content erased by an operator while it is being approved: not sent, in nobody\'s queue, and asked again it is a new request', async () => {
    const { approval } = await aiAsksAmount('1000000001', 1750000)
    const { createRecordContentErasure } = await import('../../src/services/record-contents')
    const { createServiceRecordWriter } = await import('../../src/services/record-engine')
    const { sqliteRecordContentEraser } = await import('../../src/adapters/sqlite/record-contents')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
    const base = { companyData: sqliteCompanyData(db), transactions: sqliteTransactions(db), clock: { now: ts, nowMs: () => Date.now() } }
    const erasure = createRecordContentErasure({
      ...base, eraser: sqliteRecordContentEraser(db), companyIds: () => [CO],
      writer: createServiceRecordWriter({ ...base, ids: { newId: () => 'x', newToken: () => 'x' }, isMember: () => true, roleOf: () => 'member', notify: () => {} }),
    })
    const writes = () => fake.requests.filter(r => r.method === 'PATCH').length
    const n = writes()
    arrival.on = (method, path) => {
      if (method !== 'GET' || !path.endsWith('/deals/1000000001')) return
      arrival.on = null
      expect(erasure.eraseApproval(CO, approval.id)).toBe(1)
    }
    try { await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' }) } finally { arrival.on = null }
    expect(writes()).toBe(n)
    expect(stateOf(approval.id).state).toBe('stale')
    const turn = services.records.myTurn({ companyId: CO, userId: 'ap-boss', role: 'member' })
    expect(turn.value.records.map((r: Json) => r.id)).not.toContain(approval.id)
    const again = await aiAsksAmount('1000000001', 1750000)
    expect([again.existing, again.approval.id === approval.id]).toEqual([false, false])
  })

  it('the approver removed right before the write leaves: nothing sent, the request stays pending (Codex follow-up round 3)', async () => {
    const { approval } = await aiAsksAmount('1000000001', 1900000)
    const row = db.prepare('SELECT * FROM memberships WHERE company_id = ? AND user_id = ?').get(CO, 'ap-boss') as Json
    const writes = () => fake.requests.filter(r => r.method === 'PATCH').length
    const n = writes()
    // After the outside read and its check: the next plugin read (the send's own check) is followed by the removal.
    let armed = false
    const real = services.plugins.active.bind(services.plugins)
    const spy = vi.spyOn(services.plugins, 'active').mockImplementation(async (...a: Json[]) => {
      const r = await (real as (...x: Json[]) => Promise<Json>)(...a)
      if (armed) { armed = false; db.prepare('DELETE FROM memberships WHERE company_id = ? AND user_id = ?').run(CO, 'ap-boss') }
      return r
    })
    arrival.on = (method, path) => { if (method === 'GET' && path.endsWith('/deals/1000000001')) { arrival.on = null; armed = true } }
    try {
      const r = await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })
      expect(writes()).toBe(n)
      expect(r.status).toBeGreaterThanOrEqual(400)
      expect(stateOf(approval.id).state).toBe('pending')
    } finally {
      arrival.on = null
      spy.mockRestore()
      db.prepare(`INSERT OR IGNORE INTO memberships (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row))
    }
  })

  it('refused by the outside system after it was sent: the refusal carries no operation for an approver who lost the record', async () => {
    const { approval, deal } = await aiAsksAmount('1000000002', 2400000)
    const before = (db.prepare('SELECT folder FROM records WHERE company_id = ? AND id = ?').get(CO, deal) as Json).folder
    arrival.on = method => {
      if (method !== 'PATCH') return
      arrival.on = null
      fake.faults.failNext(1, 400)
      db.prepare('UPDATE records SET folder = ? WHERE company_id = ? AND id = ?').run('営業部/去', CO, deal)
    }
    try {
      const r = await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })
      expect(r.status).toBeGreaterThanOrEqual(400)
      expect(r.body.operation).toBeUndefined()
      expect(JSON.stringify(r.body)).not.toMatch(/2,?400,?000/)
    } finally {
      arrival.on = null
      db.prepare('UPDATE records SET folder = ? WHERE company_id = ? AND id = ?').run(before, CO, deal)
    }
  })
})

describe('another company (CROSS)', () => {
  it('another company\'s request id is the same 404 there, and nothing changes', async () => {
    const { approval } = await aiAsksAmount('1000000001', 1600000)
    const there = (path: string, method = 'GET', body?: unknown) => call({ user: 'ap-x', method, path: `/api/companies/${OTHER}/approvals/${path}`, body })
    const missing = await there('approval-0000000000000000')
    expect(missing).toMatchObject({ status: 404, body: { code: 'APPROVAL_NOT_FOUND' } })
    expect(await there(approval.id)).toEqual(missing)
    expect(await there(`${approval.id}/approve`, 'POST', { hash: approval.hash, reason: 'x' })).toEqual(missing)
    expect(await there(`${approval.id}/send-back`, 'POST', { reason: 'x' })).toEqual(missing)
    expect(await there(`${approval.id}/withdraw`, 'POST')).toEqual(missing)
    expect(stateOf(approval.id)).toMatchObject({ state: 'pending', version: 1 })
  })
})

describe('the approver is absent (代わりの人, records.md "Absence and the delegate")', () => {
  it('the delegate approves with their own login only during the absence and only what they read; the ledger says 代わりに', async () => {
    const today = services.absences.view(owner, 'ap-boss').value.today as string
    const absent = (delegateId: string) => services.absences.create(owner, { userId: 'ap-boss', from: today, until: today, delegateId }).value.absence.id as string
    const { approval } = await aiAsksAmount('1000000001', 2100000)
    const body = { hash: approval.hash, reason: '部長不在のため代わりに確認' }
    // Not absent: the dev manager has no part in it.
    expect((await person('ap-boss2', 'POST', `/${approval.id}/approve`, body)).status).toBe(404)
    // A delegate who cannot read 営業部 still cannot: the same 404.
    let id = absent('ap-reader')
    expect((await person('ap-reader', 'POST', `/${approval.id}/approve`, body)).status).toBe(404)
    expect(services.absences.remove(owner, id).ok).toBe(true)

    id = absent('ap-boss2')
    try {
      expect((await person('ap-boss2', 'GET', '?scope=to-me')).body.data.approvals.map((a: Json) => a.id)).toContain(approval.id)
      const r = await person('ap-boss2', 'POST', `/${approval.id}/approve`, body)
      expect(r.status).toBe(200)
      expect(r.body.data.approval).toMatchObject({ state: 'approved', outcome: { by: 'ap-boss2', onBehalfOf: 'ap-boss' } })
      const entry = services.recordEngine.history(owner, approval.id).value.entries.at(-1)
      expect(entry).toMatchObject({ action: 'approve', actorId: 'ap-boss2', actorKind: 'human', onBehalfOf: 'ap-boss' })
    } finally {
      expect(services.absences.remove(owner, id).ok).toBe(true)
    }
    // Over: the dev manager is no part of the next one.
    const next = await aiAsksAmount('1000000001', 2200000)
    expect((await person('ap-boss2', 'POST', `/${next.approval.id}/approve`, { hash: next.approval.hash, reason: '確認' })).status).toBe(404)
  })
})

describe('similar records before a new deal (plugins.md "Similar records")', () => {
  const dealPosts = () => fake.requests.filter(r => r.method === 'POST' && /\/deals$/.test(r.path)).length
  const searches = () => fake.requests.filter(r => r.method === 'POST' && /\/deals\/search$/.test(r.path))
  /** The member's AI asks for a new deal from the meeting: an approval request (202). */
  async function aiAsksNewDeal(meetingId: string, title: string, fields: Json = {}) {
    const r = await call({
      token: await tokenFor('ap-member'), method: 'POST', path: '/api/records-ai/plugins/sample-sales/create/create_deal',
      body: { title, fields: { next_step: '提案書を送る', ...fields }, note: '議事録で新しい研修の相談があったため', basis: { meetingId, quote: '新しい研修も相談したい' } },
    })
    expect(r.status, JSON.stringify(r.body)).toBe(202)
    return r.body.data.approval as Json
  }

  it('from a meeting seen by its attendees only: the request lives in the deal\'s department (its approver reads it) and does not link the meeting', async () => {
    const made = writer.create(CO, {
      type: 'meeting', title: '出た人だけの打ち合わせ', members: ['ap-member'], state: 'received', fields: { assignee: 'ap-member', external_count: 1 },
      links: { counterpart: [customerOf('2000000001')] }, actor: { id: 'google', kind: 'external', source: 'google' },
    })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    const meetingId = (made as Json).record.id as string
    const approval = await aiAsksNewDeal(meetingId, '出た人だけの会議からの新規案件')
    const row = db.prepare('SELECT folder, personal_owner FROM records WHERE company_id = ? AND id = ?').get(CO, approval.id) as Json
    expect(row.personal_owner).toBeNull()
    expect(row.folder).toBeTruthy()
    expect(db.prepare("SELECT 1 FROM record_links WHERE company_id = ? AND source_id = ? AND name = 'meeting'").get(CO, approval.id)).toBeUndefined()
  })

  it('a person field of the new deal is shown by name on the card, never as an id', async () => {
    // The company writes the deal's 担当 too (as a sales plugin's mapping does).
    const withOwner = MAPPING.replace('assignee:   { from: hubspot_owner_id, write: false, people: owners }', 'assignee:   { from: hubspot_owner_id, write: true, people: owners }')
    const { getUsersByIds } = await import('../../src/lib/auth')
    vi.mocked(getUsersByIds).mockImplementation(((ids: string[]) => new Map(ids.flatMap(id => (id === 'ap-member' ? [[id, { id, name: '見本 太郎' }]] : [])))) as never)
    const saved = await services.plugins.saveMapping(owner, 'sample-sales', { text: withOwner, acknowledgeAuto: ACK })
    expect(saved.ok, JSON.stringify(saved)).toBe(true)
    try {
      const r = await call({
        token: await tokenFor('ap-member'), method: 'POST', path: '/api/records-ai/plugins/sample-sales/create/create_deal',
        body: { title: '担当つきの新規案件', fields: { next_step: '提案書を送る', assignee: 'ap-member' }, note: '議事録で新しい相談があったため', basis: { meetingId: meetingWith(customerOf('2000000001')), quote: '新しい相談' } },
      })
      expect(r.status, JSON.stringify(r.body)).toBe(202)
      const fields = (await person('ap-boss', 'GET', `/${r.body.data.approval.id}`)).body.data.approval.create.fields as Json[]
      expect(fields.find(f => f.label === '担当')?.shown).toBe('見本 太郎')
      expect(JSON.stringify(fields)).not.toContain('ap-member')
    } finally {
      vi.mocked(getUsersByIds).mockReturnValue(new Map())
      expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ACK })).ok).toBe(true)
    }
  })

  it('the card shows the 相手\'s deals (its record, the same domain, HubSpot\'s search by that company) — never one the viewer cannot read', async () => {
    const deal1 = recordOf('1000000001'), deal2 = recordOf('1000000002')
    const sent = searches().length
    const approval = await aiAsksNewDeal(meetingWith(customerOf('2000000001')), '新規開拓プランZ')
    // No word of the title matches: these come from the 相手 alone, the same company first, newest first.
    expect(approval.similar.typeLabel).toBe('案件')
    expect(approval.similar.outside).toBe('checked')
    expect(approval.similar.items.map((x: Json) => x.recordId).sort()).toEqual([deal1, deal2].sort())
    expect(approval.similar.items.find((x: Json) => x.recordId === deal1)).toMatchObject({
      title: '研修導入（株式会社サンプル）', status: 'proposal', assignee: 'ap-member', matchedBy: 'counterpart', updatedAt: expect.any(String),
    })
    // HubSpot was asked (read only), by the company's outside id: a deal ACB holds without its 相手 link is found there.
    expect(searches().length).toBeGreaterThan(sent)
    expect(dealPosts()).toBe(0)
    const unlinked = db.prepare("SELECT * FROM record_links WHERE company_id = ? AND source_id = ? AND name = 'customer'").get(CO, deal2) as Json
    db.prepare("DELETE FROM record_links WHERE company_id = ? AND source_id = ? AND name = 'customer'").run(CO, deal2)
    try {
      const v = (await person('ap-member', 'GET', `/${approval.id}`)).body.data.approval
      expect(v.similar.items.map((x: Json) => [x.recordId, x.matchedBy])).toEqual(expect.arrayContaining([[deal1, 'counterpart'], [deal2, 'outside']]))
    } finally {
      const cols = Object.keys(unlinked)
      db.prepare(`INSERT INTO record_links (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map(k => unlinked[k]))
    }

    // A deal the member cannot read is left out, as if it did not exist.
    db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run('ap-boss', CO, deal2)
    try {
      const v = (await person('ap-member', 'GET', `/${approval.id}`)).body.data.approval
      expect(v.similar.items.map((x: Json) => x.recordId)).toEqual([deal1])
    } finally {
      db.prepare('UPDATE records SET personal_owner = NULL WHERE company_id = ? AND id = ?').run(CO, deal2)
    }
  })

  it('名寄せ: a 相手 record of the same company domain (not imported, no HubSpot id) finds the same deals', async () => {
    // The imported 顧客 says it is a company: a domain stands for a company only (identity.md "Kinds", agy 2026-12-14).
    db.prepare("UPDATE record_state SET fields = json_set(fields, '$.counterpart_kind', 'company') WHERE company_id = ? AND record_id IN (SELECT id FROM records WHERE company_id = ? AND type = 'customer')").run(CO, CO)
    // Another 相手 record with the company's domain, outside any HubSpot link.
    const typeVersion = (db.prepare("SELECT type_version FROM records WHERE company_id = ? AND type = 'customer' LIMIT 1").get(CO) as Json).type_version
    const id = 'customer-apsamedomain00001'
    db.prepare('INSERT INTO records (company_id, id, type, type_version, scope_id, path, folder, personal_owner, title, summary, created_at, updated_at, removed_at) VALUES (?, ?, ?, ?, NULL, NULL, ?, NULL, ?, ?, ?, ?, NULL)')
      .run(CO, id, 'customer', typeVersion, '営業部', 'サンプル社（名刺から）', '', ts(), ts())
    db.prepare('INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES (?, ?, ?, ?, 1, ?)')
      .run(CO, id, 'active', JSON.stringify({ domain: 'a-corp.example', counterpart_kind: 'company' }), ts())
    const approval = await aiAsksNewDeal(meetingWith(id), '新規開拓プランY')
    expect(approval.similar.items.map((x: Json) => x.recordId)).toEqual(expect.arrayContaining([recordOf('1000000001'), recordOf('1000000002')]))
    expect(approval.similar.items.every((x: Json) => x.matchedBy === 'counterpart')).toBe(true)
  })

  it('名寄せ: a 相手 the member cannot read leads to nothing — not its group, not its domain', async () => {
    const typeVersion = (db.prepare("SELECT type_version FROM records WHERE company_id = ? AND type = 'customer' LIMIT 1").get(CO) as Json).type_version
    const id = 'customer-aphiddendomain001'
    db.prepare('INSERT INTO records (company_id, id, type, type_version, scope_id, path, folder, personal_owner, title, summary, created_at, updated_at, removed_at) VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?, NULL)')
      .run(CO, id, 'customer', typeVersion, 'ap-boss', 'サンプル社（社長のメモ）', '', ts(), ts())
    db.prepare('INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES (?, ?, ?, ?, 1, ?)')
      .run(CO, id, 'active', JSON.stringify({ domain: 'a-corp.example', counterpart_kind: 'company' }), ts())
    const approval = await aiAsksNewDeal(meetingWith(id), '新規開拓プランV')
    expect(approval.similar.items.filter((x: Json) => x.matchedBy === 'counterpart')).toEqual([])
  })

  it('the same domain: the first 相手 found are those the member reads — unreadable ones never push a readable one out', async () => {
    const tv = (type: string) => (db.prepare('SELECT type_version FROM records WHERE company_id = ? AND type = ? LIMIT 1').get(CO, type) as Json).type_version
    const insert = (id: string, type: string, owner: string | null, title: string, at: string, fields: Json, state: string) => {
      db.prepare('INSERT INTO records (company_id, id, type, type_version, scope_id, path, folder, personal_owner, title, summary, created_at, updated_at, removed_at) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, NULL)')
        .run(CO, id, type, tv(type), owner ? null : '営業部', owner, title, '', at, at)
      db.prepare('INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES (?, ?, ?, ?, 1, ?)').run(CO, id, state, JSON.stringify(fields), at)
    }
    const domain = { domain: 'z-corp.example', counterpart_kind: 'company' }
    insert('customer-apzcorpfirst001', 'customer', null, 'ゼット社', ts(), domain, 'active')
    // An older 相手 of the same company the member reads, with its deal; then more unreadable ones than one search takes, newer.
    // (Older, but not older than its type: a record made before its type was stored would not carry the type's mark.)
    const older = (db.prepare("SELECT MIN(created_at) AS at FROM record_types WHERE company_id = ? AND name = 'customer'").get(CO) as Json).at as string
    insert('customer-apzcorpolder001', 'customer', null, 'ゼット社（名刺）', older, domain, 'active')
    insert('deal-apzcorpdeal000001', 'deal', null, 'ゼット社の研修', older, { assignee: 'ap-member' }, 'proposal')
    db.prepare('INSERT INTO record_links (company_id, source_id, name, position, target_id, target_path) VALUES (?, ?, ?, 0, ?, NULL)').run(CO, 'deal-apzcorpdeal000001', 'customer', 'customer-apzcorpolder001')
    for (let i = 0; i < 60; i++) insert(`customer-apzcorphidden${String(i).padStart(3, '0')}`, 'customer', 'ap-boss', `ゼット社（社長のメモ ${i}）`, ts(), domain, 'active')
    const approval = await aiAsksNewDeal(meetingWith('customer-apzcorpfirst001'), '新規開拓プランW')
    expect(approval.similar.items.map((x: Json) => [x.recordId, x.matchedBy])).toContainEqual(['deal-apzcorpdeal000001', 'counterpart'])
  })

  it('the same domain never starts from, nor reaches, a 相手 a person split off (held)', async () => {
    const tv = (type: string) => (db.prepare('SELECT type_version FROM records WHERE company_id = ? AND type = ? LIMIT 1').get(CO, type) as Json).type_version
    const insert = (id: string, type: string, fields: Json, state: string) => {
      db.prepare('INSERT INTO records (company_id, id, type, type_version, scope_id, path, folder, personal_owner, title, summary, created_at, updated_at, removed_at) VALUES (?, ?, ?, ?, NULL, NULL, ?, NULL, ?, ?, ?, ?, NULL)')
        .run(CO, id, type, tv(type), '営業部', id, '', ts(), ts())
      db.prepare('INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES (?, ?, ?, ?, 1, ?)').run(CO, id, state, JSON.stringify(fields), ts())
    }
    const hold = (id: string, domain: string) => db.prepare(`INSERT INTO identity_members (company_id, record_id, identity_id, kind, email, domain, held, how, joined_at, joined_by)
      VALUES (?, ?, ?, 'company', NULL, ?, 1, 'split', ?, 'ap-member')`).run(CO, id, `idn-${id}`, domain, ts())
    const withDeal = (customer: string, deal: string) => {
      insert(deal, 'deal', { assignee: 'ap-member' }, 'proposal')
      db.prepare('INSERT INTO record_links (company_id, source_id, name, position, target_id, target_path) VALUES (?, ?, ?, 0, ?, NULL)').run(CO, deal, 'customer', customer)
    }
    // A held 相手 is where the meeting starts: its domain leads nowhere.
    insert('customer-apheldseed00001', 'customer', { domain: 'y-corp.example', counterpart_kind: 'company' }, 'active')
    hold('customer-apheldseed00001', 'y-corp.example')
    insert('customer-apysamedomain001', 'customer', { domain: 'y-corp.example', counterpart_kind: 'company' }, 'active')
    withDeal('customer-apysamedomain001', 'deal-apysamedomain00001')
    const a = await aiAsksNewDeal(meetingWith('customer-apheldseed00001'), '新規開拓プランU')
    expect(a.similar.items.map((x: Json) => x.recordId)).not.toContain('deal-apysamedomain00001')
    // A held 相手 of the same domain is not reached.
    insert('customer-apxcorpseed00001', 'customer', { domain: 'x-corp.example', counterpart_kind: 'company' }, 'active')
    insert('customer-apxcorpheld00001', 'customer', { domain: 'x-corp.example', counterpart_kind: 'company' }, 'active')
    hold('customer-apxcorpheld00001', 'x-corp.example')
    withDeal('customer-apxcorpheld00001', 'deal-apxcorpheld000001')
    const b = await aiAsksNewDeal(meetingWith('customer-apxcorpseed00001'), '新規開拓プランT')
    expect(b.similar.items.map((x: Json) => x.recordId)).not.toContain('deal-apxcorpheld000001')
  })

  it('the same domain reaches only 相手 whose types both carry the mark 「自動でまとめる」 (design 2026-12-13 §9-5)', async () => {
    // A 相手 type without the mark (auto_match: false): its records share a domain without being one.
    const guest = parseTypeFile('guest', '---\nlabel: ゲスト\nversion: 1\nimplements: [actor]\nauto_match: false\nstorage: server\nfields:\n  counterpart_kind: { label: 会社か人か, kind: choice, options: [company, person], source: server }\n  domain: { label: ドメイン, kind: text, source: server }\n  email: { label: メール, kind: text, source: server }\nstates: [active]\n---\n')
    if (!guest.ok) throw new Error(guest.errors.join())
    db.prepare("INSERT INTO record_types (company_id, name, version, definition, source, commit_sha, created_at) VALUES (?, 'guest', 1, ?, 'file', NULL, ?)").run(CO, canonicalTypeJson(guest.definition), ts())
    const tv = (type: string) => type === 'guest' ? 1 : (db.prepare('SELECT type_version FROM records WHERE company_id = ? AND type = ? LIMIT 1').get(CO, type) as Json).type_version
    const insert = (id: string, type: string, fields: Json, state: string) => {
      db.prepare('INSERT INTO records (company_id, id, type, type_version, scope_id, path, folder, personal_owner, title, summary, created_at, updated_at, removed_at) VALUES (?, ?, ?, ?, NULL, NULL, ?, NULL, ?, ?, ?, ?, NULL)')
        .run(CO, id, type, tv(type), '営業部', id, '', ts(), ts())
      db.prepare('INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES (?, ?, ?, ?, 1, ?)').run(CO, id, state, JSON.stringify(fields), ts())
    }
    const withDeal = (actor: string, deal: string) => {
      insert(deal, 'deal', { assignee: 'ap-member' }, 'proposal')
      db.prepare('INSERT INTO record_links (company_id, source_id, name, position, target_id, target_path) VALUES (?, ?, ?, 0, ?, NULL)').run(CO, deal, 'customer', actor)
    }
    const domain = { domain: 'w-corp.example', counterpart_kind: 'company' }
    // From a marked 顧客: an unmarked ゲスト of its domain is not reached, a marked 顧客 is.
    insert('customer-apwcorpseed00001', 'customer', domain, 'active')
    insert('guest-apwcorpguest000001', 'guest', domain, 'active')
    withDeal('guest-apwcorpguest000001', 'deal-apwcorpguest00001')
    insert('customer-apwcorpother0001', 'customer', domain, 'active')
    withDeal('customer-apwcorpother0001', 'deal-apwcorpother00001')
    // A person with the company's domain is not the company (identity.md "Kinds").
    insert('customer-apwcorpperson001', 'customer', { domain: 'w-corp.example', counterpart_kind: 'person' }, 'active')
    withDeal('customer-apwcorpperson001', 'deal-apwcorpperson0001')
    const a = await aiAsksNewDeal(meetingWith('customer-apwcorpseed00001'), '新規開拓プランS')
    const found = a.similar.items.map((x: Json) => x.recordId)
    expect(found).toContain('deal-apwcorpother00001')
    expect(found).not.toContain('deal-apwcorpguest00001')
    expect(found).not.toContain('deal-apwcorpperson0001')
    // While the 顧客 type carries no mark, a 顧客 made then is not reached by its domain; once the mark is back it is
    // (owner 2026-12-14: the mark applies to every record of the type).
    const latest = db.prepare("SELECT version, definition FROM record_types WHERE company_id = ? AND name = 'customer' ORDER BY version DESC LIMIT 1").get(CO) as { version: number; definition: string }
    db.prepare("INSERT INTO record_types (company_id, name, version, definition, source, commit_sha, created_at) VALUES (?, 'customer', ?, ?, 'file', NULL, ?)")
      .run(CO, latest.version + 1, JSON.stringify({ ...JSON.parse(latest.definition), autoMatch: false }), ts())
    insert('customer-apwcorpolder0001', 'customer', domain, 'active')
    withDeal('customer-apwcorpolder0001', 'deal-apwcorpolder00001')
    const off = await aiAsksNewDeal(meetingWith('customer-apwcorpseed00001'), '新規開拓プランP')
    expect(off.similar.items.map((x: Json) => x.recordId)).not.toContain('deal-apwcorpolder00001')
    db.prepare("DELETE FROM record_types WHERE company_id = ? AND name = 'customer' AND version = ?").run(CO, latest.version + 1)
    const c = await aiAsksNewDeal(meetingWith('customer-apwcorpseed00001'), '新規開拓プランQ')
    expect(c.similar.items.map((x: Json) => x.recordId)).toContain('deal-apwcorpolder00001')
    // From the unmarked ゲスト: its own deal only, never the 顧客 of its domain.
    const b = await aiAsksNewDeal(meetingWith('guest-apwcorpguest000001'), '新規開拓プランR')
    const fromGuest = b.similar.items.filter((x: Json) => x.matchedBy === 'counterpart').map((x: Json) => x.recordId)
    expect(fromGuest).toEqual(['deal-apwcorpguest00001'])
  })

  it('名寄せ: two 相手 the member reads, one only through a record they cannot read, are not one (agy 2026-12-14)', async () => {
    const tv = (db.prepare("SELECT type_version FROM records WHERE company_id = ? AND type = 'customer' LIMIT 1").get(CO) as Json).type_version
    const insert = (id: string, owner: string | null, fields: Json) => {
      db.prepare('INSERT INTO records (company_id, id, type, type_version, scope_id, path, folder, personal_owner, title, summary, created_at, updated_at, removed_at) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, NULL)')
        .run(CO, id, 'customer', tv, owner ? null : '営業部', owner, id, '', ts(), ts())
      db.prepare('INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES (?, ?, ?, ?, 1, ?)').run(CO, id, 'active', JSON.stringify(fields), ts())
    }
    // The boss's own record joins first (oldest id): its domain is the seed's, its address the other's.
    insert('customer-apvcorp0hidden01', 'ap-boss', { domain: 'v-corp.example', email: 'ops@v-corp-ops.example', counterpart_kind: 'company' })
    insert('customer-apvcorpseed00001', null, { domain: 'v-corp.example', counterpart_kind: 'company' })
    insert('customer-apvcorpzother001', null, { domain: 'v-corp-ops.example', email: 'ops@v-corp-ops.example', counterpart_kind: 'company' })
    insert('deal-apvcorpother00001', null, { assignee: 'ap-member' })
    db.prepare("UPDATE records SET type = 'deal', type_version = (SELECT type_version FROM records WHERE company_id = ? AND type = 'deal' AND id != 'deal-apvcorpother00001' LIMIT 1) WHERE company_id = ? AND id = 'deal-apvcorpother00001'").run(CO, CO)
    db.prepare("UPDATE record_state SET state = 'proposal' WHERE company_id = ? AND record_id = 'deal-apvcorpother00001'").run(CO)
    db.prepare('INSERT INTO record_links (company_id, source_id, name, position, target_id, target_path) VALUES (?, ?, ?, 0, ?, NULL)').run(CO, 'deal-apvcorpother00001', 'customer', 'customer-apvcorpzother001')
    const a = await aiAsksNewDeal(meetingWith('customer-apvcorpseed00001'), '新規開拓プランV2')
    expect(db.prepare('SELECT COUNT(DISTINCT identity_id) AS n FROM identity_members WHERE company_id = ? AND record_id LIKE ?').get(CO, 'customer-apvcorp%')).toEqual({ n: 1 })
    expect(a.similar.items.map((x: Json) => x.recordId)).not.toContain('deal-apvcorpother00001')
  })

  /** While the approval service awaits its plugin (composition's `plugin`), `meanwhile` happens once. */
  async function duringApprovalPluginRead<T>(meanwhile: () => void, act: () => Promise<T>): Promise<T> {
    const real = services.plugins.active.bind(services.plugins)
    let fired = false
    const spy = vi.spyOn(services.plugins, 'active').mockImplementation(async (...args: Parameters<typeof real>) => {
      if (!fired && args[2]?.collectingFacts && (new Error().stack ?? '').includes('composition.ts')) { fired = true; meanwhile() }
      return real(...args)
    })
    try { return await act() } finally { spy.mockRestore(); expect(fired).toBe(true) }
  }
  const approvalCount = () => (db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'approval'").get(CO) as Json).n

  it('the AI\'s token revoked while the request\'s plugin is read: no request is made (the requester asked again)', async () => {
    const before = approvalCount()
    const token = await tokenFor('ap-member')
    const r = await duringApprovalPluginRead(
      () => db.prepare('UPDATE record_ai_tokens SET revoked_at = ? WHERE company_id = ? AND user_id = ? AND revoked_at IS NULL').run(new Date().toISOString(), CO, 'ap-member'),
      () => call({
        token, method: 'POST', path: '/api/records-ai/plugins/sample-sales/create/create_deal',
        body: { title: '取り消し後の新規', fields: { next_step: '提案書を送る' }, note: '議事録で相談があったため' },
      }))
    expect(r.status).toBe(401)
    expect(approvalCount()).toBe(before)
  })

  it('「同じ」 by a member removed while the plugin is read: nothing changes', async () => {
    const approval = await aiAsksNewDeal(meetingWith(customerOf('2000000001')), '新規開拓プランR')
    const row = db.prepare('SELECT * FROM memberships WHERE company_id = ? AND user_id = ?').get(CO, 'ap-member') as Json
    try {
      const r = await duringApprovalPluginRead(
        () => db.prepare('DELETE FROM memberships WHERE company_id = ? AND user_id = ?').run(CO, 'ap-member'),
        () => person('ap-member', 'POST', `/${approval.id}/same-as`, { recordId: recordOf('1000000001') }))
      expect(r.status).toBe(404)
      expect(stateOf(approval.id)).toMatchObject({ state: 'pending', version: 1 })
    } finally {
      db.prepare('INSERT OR REPLACE INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(row.id, row.user_id, row.company_id, row.role, row.created_at, row.updated_at)
    }
  })

  it('「同じ」: the requester ends the request without creating anything; the meeting now belongs to that deal', async () => {
    const meeting = meetingWith(customerOf('2000000001'))
    const approval = await aiAsksNewDeal(meeting, '新規開拓プランX')
    const deal1 = recordOf('1000000001')
    const n = dealPosts()
    // Someone who is neither the requester nor an approver: the same 404 as a missing request.
    expect((await person('ap-boss2', 'POST', `/${approval.id}/same-as`, { recordId: deal1 })).status).toBe(404)
    // Not a deal (the 相手 itself), or nothing: one answer, nothing changes.
    expect(await person('ap-member', 'POST', `/${approval.id}/same-as`, { recordId: customerOf('2000000001') })).toMatchObject({ status: 400, body: { code: 'BAD_LINK' } })
    expect(await person('ap-member', 'POST', `/${approval.id}/same-as`, { recordId: 'deal-nosuch000000000' })).toMatchObject({ status: 400, body: { code: 'BAD_LINK' } })
    expect(stateOf(approval.id)).toMatchObject({ state: 'pending', version: 1 })

    const r = await person('ap-member', 'POST', `/${approval.id}/same-as`, { recordId: deal1, linkMeeting: true })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.data).toMatchObject({ meeting: 'linked', approval: { state: 'withdrawn', similar: null } })
    expect(dealPosts()).toBe(n)
    const links = (id: string) => db.prepare('SELECT name, target_id FROM record_links WHERE company_id = ? AND source_id = ?').all(CO, id) as Json[]
    expect(links(approval.id)).toEqual(expect.arrayContaining([{ name: 'bundle', target_id: deal1 }]))
    expect(links(meeting)).toEqual(expect.arrayContaining([{ name: 'bundle', target_id: deal1 }]))
    const entry = services.recordEngine.history(owner, approval.id).value.entries.at(-1)
    expect(entry).toMatchObject({ action: 'same_as_existing', actorId: 'ap-member', note: 'すでにある記録と同じため、作りませんでした' })
    // Used: approving it now is refused.
    expect(await person('ap-member', 'POST', `/${approval.id}/same-as`, { recordId: deal1 })).toMatchObject({ status: 409, body: { code: 'NOT_PENDING' } })
    expect((await person('ap-member', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '別の取引' })).body.code).toBe('NOT_PENDING')
  })

  it('新しい案件を作るお願いも、承認して送る途中に社員1人の AI を止めたら送らず、お願いのまま残る（Codex 2回目）', async () => {
    const approval = await aiAsksNewDeal(meetingWith(customerOf('2000000001')), '止めている間の新規案件')
    const n = dealPosts()
    arrival.on = (method, path) => {
      if (method === 'GET' && path.startsWith('/account-info/')) { arrival.on = null; services.agentStops.stop(owner, { userId: 'ap-member' }) }
    }
    try {
      expect(await person('ap-member', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '新しい取引のため' }))
        .toMatchObject({ status: 403, body: { code: 'ACB_STOPPED' } })
      expect(stateOf(approval.id).state).toBe('pending')
      expect(dealPosts()).toBe(n)
    } finally {
      arrival.on = null
      for (const s of services.agentStops.get(owner).value.active) services.agentStops.release(owner, s.id)
    }
    expect((await person('ap-member', 'POST', `/${approval.id}/withdraw`)).status).toBe(200)
  })

  /** `user`'s AI asks for a new deal from the meeting (approvals.md "One pending create per source"). */
  async function asks(user: string, meetingId: string, title: string) {
    const r = await call({
      token: await tokenFor(user), method: 'POST', path: '/api/records-ai/plugins/sample-sales/create/create_deal',
      body: { title, fields: { next_step: '提案書を送る' }, note: '議事録で新しい研修の相談があったため', basis: { meetingId, quote: '新しい研修も相談したい' } },
    })
    expect(r.status, JSON.stringify(r.body)).toBe(202)
    return r.body.data as Json
  }
  const pendingFrom = (meetingId: string) => (db.prepare(`SELECT r.id FROM records r JOIN record_state s ON s.company_id = r.company_id AND s.record_id = r.id
    JOIN fixed_payloads f ON f.company_id = r.company_id AND f.owner_kind = 'approval' AND f.owner_id = r.id
    WHERE r.company_id = ? AND r.type = 'approval' AND s.state = 'pending' AND f.canonical LIKE ?`).all(CO, `%${meetingId}%`) as Json[]).map(r => r.id)

  it('two members ask at the same moment for a new deal from the same meeting: one pending request, the second told who asked', async () => {
    const meeting = meetingWith(customerOf('2000000001'))
    // Hold each request at every await of the plugin until the other one is there too, so both have
    // passed their checks before either writes: only the check inside the insert's transaction holds.
    const active = services.plugins.active.bind(services.plugins)
    let waiting: Array<() => void> = []
    const spy = vi.spyOn(services.plugins, 'active').mockImplementation(async (...args: unknown[]) => {
      await new Promise<void>(resolve => {
        waiting.push(resolve)
        if (waiting.length >= 2) { const all = waiting; waiting = []; all.forEach(r => r()) } else setTimeout(() => { waiting = waiting.filter(r => r !== resolve); resolve() }, 200)
      })
      return active(...args)
    })
    let a: Json, b: Json
    try {
      [a, b] = await Promise.all([asks('ap-member', meeting, '研修の新規案件'), asks('ap-boss2', meeting, '研修の新しい案件（AI の名前）')])
    } finally {
      spy.mockRestore()
    }
    expect(a.approval.id).toBe(b.approval.id)
    expect(pendingFrom(meeting)).toEqual([a.approval.id])
    const [made, merged] = a.existing ? [b, a] : [a, b]
    expect(made.existing).toBe(false)
    expect(merged).toMatchObject({ existing: true, alreadyRequestedBy: made.approval.requestedBy })
    expect(merged.note).toContain('すでに')
    // The one told reads the request it was merged into (the card), but cannot act on it as the requester.
    const asker = made.approval.requestedBy === 'ap-member' ? 'ap-boss2' : 'ap-member'
    expect((await person(asker, 'GET', `/${a.approval.id}`)).status).toBe(200)
    expect((await person(asker, 'POST', `/${a.approval.id}/withdraw`)).status).not.toBe(200)
    expect(stateOf(a.approval.id).state).toBe('pending')
  })

  it('ほかの人の待っているお願いが答えになる時も、同じ中身なら確かめた答えはそのお願いに残り、中身が違えば残さない（そのお願いの答えではないため）', async () => {
    const meeting = meetingWith(customerOf('2000000001'))
    const kept: string[] = []
    const ask = (userId: string, title: string, held?: Json) => services.approvals.request({ companyId: CO, userId, role: 'member' }, { kind: 'human' }, 'sample-sales', null, 'create_deal',
      { title, fields: { next_step: '提案書を送る' }, note: '新しい研修の相談', basis: { meetingId: meeting, quote: null } }, held)
    const held = { check: () => null, keep: (t: string) => { kept.push(t) } }
    const first = await ask('ap-member', '確かめる新規案件')
    expect(first.ok, JSON.stringify(first)).toBe(true)
    const id = first.value.approval.id
    expect(await ask('ap-boss2', '別の名前の案件', held)).toMatchObject({ ok: true, value: { existing: true, approval: { id } } })
    expect(kept).toEqual([])
    expect(await ask('ap-boss2', '確かめる新規案件', held)).toMatchObject({ ok: true, value: { existing: true, approval: { id } } })
    expect(kept).toEqual([id])
  })

  it('a request the requester cannot read is never met nor mentioned: they get their own; the similar list shows only what each may read', async () => {
    const meeting = meetingWith(customerOf('2000000001'))
    const first = await asks('ap-member', meeting, '別の研修案件')
    // A request in a place 田中 (ap-boss2) cannot read (approvals do not take a restricted place yet: made so here).
    db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run('ap-member', CO, first.approval.id)
    try {
      const own = await asks('ap-boss2', meeting, '別の研修案件')
      expect(own.existing).toBe(false)
      expect(own.alreadyRequestedBy).toBeUndefined()
      expect(own.approval.id).not.toBe(first.approval.id)
      expect(JSON.stringify(own)).not.toContain(first.approval.id)
      expect(pendingFrom(meeting).sort()).toEqual([first.approval.id, own.approval.id].sort())
      // 「似ている取引」 lists other pending creates the viewer reads: the member sees ap-boss2's, ap-boss2 never the hidden one.
      const mine = (await person('ap-member', 'GET', `/${first.approval.id}`)).body.data.approval
      expect(mine.similarRequests.map((x: Json) => [x.approvalId, x.sameSource])).toEqual([[own.approval.id, true]])
      const theirs = (await person('ap-boss2', 'GET', `/${own.approval.id}`)).body.data.approval
      expect(theirs.similarRequests.map((x: Json) => x.approvalId)).not.toContain(first.approval.id)
      expect(JSON.stringify(theirs)).not.toContain(first.approval.id)
    } finally {
      db.prepare('UPDATE records SET personal_owner = NULL WHERE company_id = ? AND id = ?').run(CO, first.approval.id)
    }
  })

  it('an approver (here an owner) may say 「同じ」 too; without linkMeeting the meeting is left as it was', async () => {
    const meeting = meetingWith(customerOf('2000000001'))
    const approval = await aiAsksNewDeal(meeting, '新規開拓プランW')
    const r = await person('ap-owner', 'POST', `/${approval.id}/same-as`, { recordId: recordOf('1000000002') })
    expect(r.body.data).toMatchObject({ meeting: 'not-asked', approval: { state: 'withdrawn' } })
    expect((db.prepare("SELECT COUNT(*) AS n FROM record_links WHERE company_id = ? AND source_id = ? AND name = 'bundle'").get(CO, meeting) as Json).n).toBe(0)
  })

  describe('a new deal approved from a meeting is joined to the meeting and its 相手 (owner decision 2026-12-24)', () => {
    const linksOf = (id: string) => Object.fromEntries((db.prepare('SELECT name, target_id FROM record_links WHERE company_id = ? AND source_id = ?').all(CO, id) as Json[]).map(l => [l.name, l.target_id]))
    const cardOf = async (user: string, id: string) => (await person(user, 'GET', `/${id}`)).body.data.approval as Json
    const approve = (user: string, card: Json, join: string | null = card.join.digest) =>
      person(user, 'POST', `/${card.id}/approve`, { hash: card.hash, reason: '新しい研修のため', ...(join ? { join } : {}) })
    const asksDeal = (meeting: string, title: string) => aiAsksNewDeal(meeting, title, { stage: 'proposal', amount: 1200000 })
    const client = () => customerOf('2000000001')
    beforeAll(async () => {
      fake.setSearchIndexDelay(0)
      const { ensureCoreTypes } = await import('../../src/services/record-index')
      const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
      ensureCoreTypes(sqliteCompanyData(db).forCompany(CO).records, ts())
    })

    it('the card says before the press what is joined and who will read it; the press joins exactly that, and the next import keeps the 相手', async () => {
      const meeting = meetingWith(client())
      const { id } = await asksDeal(meeting, 'つなぐ案件A')
      const card = await cardOf('ap-member', id)
      expect(card.join).toMatchObject({ meetingId: meeting, meetingTitle: '初回の打ち合わせ', meeting: 'link', typeLabel: '案件', viewers: { text: expect.any(String), count: expect.any(Number) }, counterpart: { title: expect.any(String) }, digest: expect.any(String) })
      const r = await approve('ap-member', card)
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      const deal = r.body.data.operation.recordId as string
      expect(r.body.data.approval.join).toMatchObject({ meeting: 'linked', viewers: null, digest: null })
      expect(linksOf(meeting)).toMatchObject({ bundle: deal, counterpart: client() })
      expect(linksOf(deal)).toMatchObject({ customer: client() })
      expect(services.recordEngine.history(owner, meeting).value.entries.at(-1)).toMatchObject({ actorId: 'ap-member', actorKind: 'human' })
      const outside = (db.prepare('SELECT external_id FROM plugin_external_links WHERE company_id = ? AND record_id = ?').get(CO, deal) as Json).external_id
      const imported = async (nextStep: string) => {
        fake.changeDealOutside(outside, { hs_next_step: nextStep, pipeline: 'default' })
        expect((await services.pluginImport.run(owner, 'sample-sales')).ok).toBe(true)
        // The import did reach this deal.
        expect(JSON.parse((db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, deal) as Json).fields).next_step).toBe(nextStep)
      }
      // The outside holds no company for the new deal: the import does not empty the 相手 written with it.
      await imported('日程を決める')
      expect(linksOf(deal)).toMatchObject({ customer: client() })
      // What the outside names replaces it, and what it then takes off is taken off.
      const other = (db.prepare("SELECT external_id, record_id FROM plugin_external_links WHERE company_id = ? AND object = 'company' AND external_id != '2000000001'").get(CO) as Json)
      fake.setDealCompaniesOutside(outside, [other.external_id])
      await imported('見積を出す')
      expect(linksOf(deal).customer).toBe(other.record_id)
      fake.setDealCompaniesOutside(outside, [])
      await imported('返事を待つ')
      expect(linksOf(deal).customer).toBeUndefined()
    })

    it('without the digest (an older app, the phone, a set) the deal is made and nothing is joined; the card then says so', async () => {
      const meeting = meetingWith(client())
      const { id } = await asksDeal(meeting, 'つなぐ案件B')
      const r = await approve('ap-member', await cardOf('ap-member', id), null)
      expect(r.body.data.approval).toMatchObject({ state: 'approved', join: { meeting: 'link', digest: null } })
      expect(linksOf(meeting).bundle).toBeUndefined()
      expect(linksOf(r.body.data.operation.recordId).customer).toBeUndefined()
    })

    it('who will read the meeting changed since the card was drawn: nothing is sent, and the new card comes back', async () => {
      const meeting = meetingWith(client())
      const { id } = await asksDeal(meeting, 'つなぐ案件C')
      const card = await cardOf('ap-member', id)
      const n = dealPosts()
      db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'ap-r-join', 'ap-s-sales', 'user', 'ap-reader', 1, 0, ?)`).run(CO, ts())
      try {
        const r = await approve('ap-member', card)
        expect(r).toMatchObject({ status: 409, body: { code: 'JOIN_CHANGED', approval: { state: 'pending', join: { meeting: 'link' } } } })
        expect(r.body.approval.join.digest).not.toBe(card.join.digest)
        expect(dealPosts()).toBe(n)
        expect((await approve('ap-member', r.body.approval)).body.data.approval.join.meeting).toBe('linked')
      } finally {
        db.prepare("DELETE FROM scope_rules WHERE company_id = ? AND id = 'ap-r-join'").run(CO)
      }
    })

    it('someone else begins to read the deals, or the meeting gets its まとまり, while the deal is being sent: made, and the meeting is left as it is', async () => {
      const others = recordOf('1000000002')
      for (const meanwhile of ['readers', 'taken'] as const) {
        const meeting = meetingWith(client())
        const { id } = await asksDeal(meeting, `つなぐ案件D ${meanwhile}`)
        const card = await cardOf('ap-member', id)
        arrival.on = (method, path) => {
          if (method !== 'POST' || !path.endsWith('/deals')) return
          arrival.on = null
          if (meanwhile === 'taken') db.prepare("INSERT INTO record_links (company_id, source_id, name, position, target_id, target_path) VALUES (?, ?, 'bundle', 9, ?, NULL)").run(CO, meeting, others)
          else db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'ap-r-join', 'ap-s-sales', 'user', 'ap-reader', 1, 0, ?)`).run(CO, ts())
        }
        try {
          const r = await approve('ap-member', card)
          expect(r.body.data.approval.state).toBe('approved')
          expect(linksOf(meeting).bundle).toBe(meanwhile === 'taken' ? others : undefined)
        } finally {
          arrival.on = null
          db.prepare("DELETE FROM scope_rules WHERE company_id = ? AND id = 'ap-r-join'").run(CO)
        }
      }
    })

    it('an approver who may not choose for the meeting: the card says so, the 相手 is written, and the meeting stays for its own people', async () => {
      const meeting = meetingWith(client(), 'ap-boss')
      const { id } = await asksDeal(meeting, 'つなぐ案件E')
      const card = await cardOf('ap-member', id)
      expect(card.join).toMatchObject({ meeting: 'not-yours', viewers: null })
      const r = await approve('ap-member', card)
      expect(r.body.data.approval.join).toMatchObject({ meeting: 'not-yours' })
      expect(linksOf(r.body.data.operation.recordId)).toMatchObject({ customer: client() })
      expect(linksOf(meeting).bundle).toBeUndefined()
      expect(services.minutes.bundleQuestion({ companyId: CO, userId: 'ap-boss', role: 'member' }, meeting).value.canChoose).toBe(true)
    })

    it('a meeting the approver does not read is not mentioned; one that already has its まとまり is left alone', async () => {
      const hidden = meetingWith(client())
      const a = await asksDeal(hidden, 'つなぐ案件F')
      db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run('ap-owner', CO, hidden)
      expect((await cardOf('ap-member', a.id)).join).toBeNull()
      const meeting = meetingWith(client())
      const b = await asksDeal(meeting, 'つなぐ案件G')
      expect((await services.minutes.linkBundle(owner, { kind: 'human', source: null }, meeting, { bundleId: recordOf('1000000001') })).ok).toBe(true)
      const card = await cardOf('ap-member', b.id)
      expect(card.join).toMatchObject({ meeting: 'taken', viewers: null })
      await approve('ap-member', card)
      expect(linksOf(meeting).bundle).toBe(recordOf('1000000001'))
    })

    it('a まとまり without a 相手 does not empty the meeting\'s own; the made deal undone, the meeting is asked about again', async () => {
      const meeting = meetingWith(client())
      const { id } = await asksDeal(meeting, 'つなぐ案件H')
      const made = (await approve('ap-member', await cardOf('ap-member', id), null)).body.data.operation
      expect((await services.minutes.linkBundle(owner, { kind: 'human', source: null }, meeting, { bundleId: made.recordId })).ok).toBe(true)
      expect(linksOf(meeting)).toMatchObject({ bundle: made.recordId, counterpart: client() })
      expect(services.minutes.bundleQuestion(owner, meeting).value.canChoose).toBe(false)
      const undone = await call({ user: 'ap-member', method: 'POST', path: `/api/companies/${CO}/plugins/sample-sales/operations/${made.id}/undo` })
      expect(undone.body.data?.operation, JSON.stringify(undone.body)).toMatchObject({ kind: 'undo', state: 'applied' })
      expect(services.minutes.bundleQuestion(owner, meeting).value.canChoose).toBe(true)
      expect((await cardOf('ap-member', id)).join).toBeNull()
    })
  })
})

describe('ログに出るもの（#1278）', () => {
  it('承認の理由と依頼の中身は全社共通のログに出ない（#1278）— 決めたことの記録が失敗しても、出るのは決まった文と会社の id とエラーの種類だけ', async () => {
    const REASON = '承認理由の本文ZQX1278'
    const NOTE = '依頼の経緯の本文ZQX1278'
    const { approval } = await aiAsksAmount('1000000010', 712000, NOTE)
    // The decision record fails the way a write does, its message quoting what it was given.
    const failing = vi.spyOn(services.decisions, 'record').mockRejectedValue(new Error(`could not write 決めたこと: ${REASON} / ${NOTE}`))
    printed.length = 0
    try {
      const r = await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: REASON })
      expect(r.status).toBe(200)
      expect(failing).toHaveBeenCalled()
    } finally {
      failing.mockRestore()
    }
    const lines = printed.join('\n')
    expect(lines).toMatch(/^\[approvals\] The decision of an approval was not recorded: Error company=/m)
    for (const marker of [REASON, NOTE, '決めたこと']) expect(lines, marker).not.toContain(marker)
  })
})

// Last in the file: these approvals would count among the precedents asked about above.
describe('外への書き込みが終わっていない・写せていない時の承認', () => {
  it('届いたか分からない書き込みが同じ相手に残る間は、承認しても送らず、お願いは待ったまま。時間がたてば、もう一度の承認で進む', async () => {
    fake.faults.failNextWrite(1)
    const first = (await aiAsksAmount('1000000002', 610000)).approval
    const lost = (await person('ap-boss', 'POST', `/${first.id}/approve`, { hash: first.hash, reason: '妥当' })).body.data.operation
    expect(lost).toMatchObject({ state: 'sent-unknown' })
    const { approval } = await aiAsksAmount('1000000002', 620000)
    const approve = () => person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })
    const n = patches()
    expect(await approve()).toMatchObject({ status: 409, body: { code: 'WRITE_UNSETTLED' } })
    expect([stateOf(approval.id).state, patches()]).toEqual(['pending', n])
    db.prepare('UPDATE plugin_operations SET created_at = ? WHERE company_id = ? AND id = ?').run(new Date(Date.now() - 12 * 60_000).toISOString(), CO, lost.id)
    expect((await approve()).body.data.approval.state).toBe('approved')
    expect([patches(), fake.deal('1000000002')!.properties.amount]).toEqual([n + 1, '620000'])
  })

  it('外が同じ値を別の書き方で返しても、届いたと読む（「別の値」と閉じない）', async () => {
    fake.faults.failNextWrite(1)
    const { approval } = await aiAsksAmount('1000000002', 625000)
    const lost = (await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })).body.data.operation
    expect(lost).toMatchObject({ state: 'sent-unknown' })
    fake.changeDealOutside('1000000002', { amount: '625000.0' })
    const looked = await call({ user: 'ap-owner', method: 'POST', path: `/api/companies/${CO}/plugins/sample-sales/operations/${lost.id}/reconcile` })
    expect(looked.body.data.operation).toMatchObject({ state: 'observed' })
  })

  it('承認して外には書けたが ACB に写せなかった時、お願いは「失敗」でなく承認済みになる', async () => {
    const { approval } = await aiAsksAmount('1000000002', 630000)
    const records = (enabled: 0 | 1) => db.prepare('UPDATE record_settings SET enabled = ? WHERE company_id = ?').run(enabled, CO)
    // Turned off as the write arrives, on again before the approval is settled; the reading after it fails too (a read is tried again after a 5xx: every try fails).
    arrival.on = method => {
      if (method === 'PATCH') records(0)
      else if (fake.deal('1000000002')!.properties.amount === '630000') { arrival.on = null; records(1); fake.faults.failNext(20) }
    }
    try {
      const r = await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })
      expect(r.body.data).toMatchObject({ approval: { state: 'approved' }, operation: { state: 'external-ok' } })
    } finally {
      arrival.on = null
      records(1)
      fake.faults.reset()
    }
  })
})

describe('how a record\'s requests stand, for a plugin\'s screen (approvals.status)', () => {
  const as = (userId: string, role = 'member') => ({ companyId: CO, userId, role })
  const on = (userId: string, recordId: string, plugin = 'sample-sales', ops = ['update_deal'], role = 'member') => services.approvals.onRecord(as(userId, role), plugin, ops, recordId)

  it('only to whom the core shows the request: what was asked, who it waits for; never another record\'s, plugin\'s or operation\'s', async () => {
    const { deal, approval } = await aiAsksAmount('1000000002', 2100000)
    // Newest first (this deal was asked about before).
    expect(on('ap-member', deal)[0]).toEqual({
      id: approval.id, operation: 'update_deal', state: 'pending', askedAt: expect.any(String), requestedBy: 'ap-member',
      asked: [{ field: 'amount', after: 2100000 }], waitingFor: ['ap-boss'], outcome: null,
    })
    expect(on('ap-boss', deal).map((l: Json) => l.id)).toContain(approval.id)
    expect(on('ap-owner', deal, 'sample-sales', ['update_deal'], 'owner').map((l: Json) => l.id)).toContain(approval.id)
    // The manager of another department reads the deal but is not among the request's people; a member who reads
    // neither sees nothing.
    expect(on('ap-boss2', deal)).toEqual([])
    expect(on('ap-reader', deal)).toEqual([])
    expect(on('ap-member', recordOf('1000000001')).map((l: Json) => l.id)).not.toContain(approval.id)
    expect(on('ap-member', deal, 'sample-hub')).toEqual([])
    expect(on('ap-member', deal, 'sample-sales', ['create_deal'])).toEqual([])
    expect(on('ap-member', deal, 'sample-sales', [])).toEqual([])
    // Sent back: how it ended, and nobody waited for.
    expect((await person('ap-boss', 'POST', `/${approval.id}/send-back`, { reason: '根拠の資料を添えてください' })).status).toBe(200)
    expect(on('ap-member', deal)[0]).toEqual(expect.objectContaining({ id: approval.id, state: 'sent_back', waitingFor: [], outcome: { by: 'ap-boss', at: expect.any(String), note: '根拠の資料を添えてください' } }))
  })
})

// Last in the file: they approve more of the amount field, which the counts above would see.
describe('one approval starts at most one outside operation', () => {
  it('one approval starts at most one outside operation: pressed again, it is answered from the one it started; an unclear one stays unclear', async () => {
    for (const [left, after] of [['pending', 'failed'], ['sent-unknown', 'failed'], ['applied', 'approved']] as const) {
      const { approval } = await aiAsksAmount('1000000001', left === 'applied' ? 1510000 : left === 'pending' ? 1520000 : 1530000)
      const n = patches()
      const spy = settleFailsOnce(approval.id, left)
      try { await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' }) } finally { spy.mockRestore() }
      expect(patches()).toBe(n + 1)
      expect(stateOf(approval.id).state).toBe('pending')
      // Pressed again: answered from the operation it started (the outside holds our own value now), nothing more sent.
      const again = await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })
      expect(patches(), left).toBe(n + 1)
      expect(stateOf(approval.id).state, `${left}: ${JSON.stringify(again.body)}`).toBe(after)
    }
  })

  it('a definite refusal by the outside leaves the approval free to send again', async () => {
    const { approval } = await aiAsksAmount('1000000001', 1540000)
    const was = fake.deal('1000000001')!.properties.amount
    const n = patches()
    const spy = settleFailsOnce(approval.id, 'failed')
    try { await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' }) } finally { spy.mockRestore() }
    expect(stateOf(approval.id).state).toBe('pending')
    // Refused for certain: the outside kept its value.
    fake.changeDealOutside('1000000001', { amount: was! })
    const again = await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })
    expect(again.status, JSON.stringify(again.body)).toBe(200)
    expect(patches()).toBe(n + 2)
  })
})

describe('the screen\'s ［元に戻す］ after a real approval: the button stands for exactly what the undo does', () => {
  const ROLES: Record<string, string> = { 'ap-member': 'member', 'ap-boss': 'member', 'ap-admin': 'admin' }
  const bridgeAs = (user: string, op: string, args: Json) =>
    services.operationsDoor.bridge({ companyId: CO, userId: user, role: ROLES[user] }, { pluginId: 'sample-sales', version: '0.1.0', op, args })
  /** For each person: the history's buttons, then the undo itself (whole, and each field) — the same answer. */
  async function sameAsButton(recordId: string, opId: string, users: string[]) {
    for (const user of users) {
      const h = await bridgeAs(user, 'records.history', { recordId })
      const entry = h.ok ? (h.value.value.entries as Json[]).find(e => e.id === opId) : undefined
      const fields = Object.keys(JSON.parse((db.prepare('SELECT fields FROM plugin_operations WHERE company_id = ? AND id = ?').get(CO, opId) as Json).fields))
      const whole = await bridgeAs(user, 'records.undo', { recordId, operationId: opId })
      expect(whole.ok, `${user} whole: button ${entry?.undoable}, undo ${JSON.stringify(whole)}`).toBe(entry?.undoable ?? false)
      for (const f of fields) {
        const one = await bridgeAs(user, 'records.undo', { recordId, operationId: opId, fields: [f] })
        expect(one.ok, `${user} ${f}: button ${JSON.stringify(entry?.undoableFields)}, undo ${JSON.stringify(one)}`).toBe((entry?.undoableFields ?? []).includes(f))
      }
    }
  }

  it('the AI\'s amount and next action, approved by the department manager: no button and no undo from the screen, for anyone', async () => {
    const id = recordOf('1000000001')
    await call({ user: 'ap-member', method: 'POST', path: `/api/companies/${CO}/plugins/sample-sales/records/${id}/operations/refresh_deal`, body: {} })
    const asked = await call({
      token: await tokenFor('ap-member'), method: 'POST', path: `/api/records-ai/plugins/sample-sales/records/${id}/operations/update_deal`,
      body: { expectedVersion: versionOf(id), fields: { amount: 2200000, next_step: '見積もりを出し直す' }, note: '先方が範囲を広げたため' },
    })
    expect(asked.status, JSON.stringify(asked.body)).toBe(202)
    const approval = asked.body.data.approval as Json
    const done = await person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })
    expect(done.status, JSON.stringify(done.body)).toBe(200)
    const op = done.body.data.operation as Json
    expect(op).toMatchObject({ state: 'applied', approvedBy: 'ap-boss' })
    const before = patches()
    await sameAsButton(id, op.id, ['ap-member', 'ap-boss', 'ap-admin'])
    expect(patches()).toBe(before)
  })
})

describe('the vault that keeps the key goes out of reach while an approval is pressed', () => {
  // When it goes: before anything is asked, once the account is confirmed, and once the record was read (only the write's own opening is left).
  for (const [when, arrives, code, words] of [
    ['from the start', null, 'KEY_VAULT_BUSY', '何も送っていません'],
    ['once the account is confirmed', (path: string) => path.startsWith('/account-info/'), 'OUTSIDE_UNAVAILABLE', '何も変えていません'],
    ['right before the write', (path: string) => path.endsWith('/deals/1000000001'), 'KEY_VAULT_BUSY', '何も送っていません'],
  ] as const) {
    it(`${when}: nothing written, said so, the request neither used nor stale, and the next press writes once`, async () => {
      const { approval } = await aiAsksAmount('1000000001', 2600000 + when.length)
      const n = patches()
      let down: ReturnType<typeof vaultDown> | null = null
      if (arrives) arrival.on = (method, path) => { if (method === 'GET' && arrives(path)) { arrival.on = null; down = vaultDown(services.brokerVault) } }
      else down = vaultDown(services.brokerVault)
      const press = () => person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })
      try {
        const r = await press()
        expect(down).not.toBeNull()
        expect(r).toMatchObject({ status: 503, body: { code, error: expect.stringContaining(words) } })
        expect(patches()).toBe(n)
        expect(stateOf(approval.id).state).toBe('pending')
      } finally {
        arrival.on = null
        ;(down as ReturnType<typeof vaultDown> | null)?.back()
      }
      const again = await press()
      expect(again.body.data?.approval.state, JSON.stringify(again.body)).toBe('approved')
      expect(patches()).toBe(n + 1)
    })
  }

  it('something new made at the outside (a note on a record, a new record) is stopped the same way right before the write', async () => {
    const requester = { companyId: CO, userId: 'ap-member', role: 'member' }
    const note = await services.approvals.request(requester, { kind: 'human' }, 'sample-sales', recordOf('1000000001'), 'log_meeting',
      { title: '金庫で止まる記録', body: '打ち合わせの中身', at: '2026-12-01T10:00:00+09:00', basis: { meetingId: null, quote: '架空の引用' }, note: '相談で決まったため' })
    expect(note.ok, JSON.stringify(note)).toBe(true)
    const deal = await call({
      token: await tokenFor('ap-member'), method: 'POST', path: '/api/records-ai/plugins/sample-sales/create/create_deal',
      body: { title: '金庫で止まる新規案件', fields: { stage: 'first_meeting', next_step: '提案書を送る' }, note: '新しい相談があったため' },
    })
    expect(deal.status, JSON.stringify(deal.body)).toBe(202)
    const made = () => fake.requests.filter(r => r.method === 'POST' && !/\/search$/.test(r.path)).length
    for (const approval of [note.value.approval, deal.body.data.approval] as Json[]) {
      const n = made()
      let down: ReturnType<typeof vaultDown> | null = null
      arrival.on = (method, path) => { if (method === 'GET' && path.startsWith('/account-info/')) { arrival.on = null; down = vaultDown(services.brokerVault) } }
      const press = () => person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })
      try {
        expect(await press()).toMatchObject({ status: 503, body: { code: 'KEY_VAULT_BUSY' } })
        expect(down).not.toBeNull()
        expect([made(), stateOf(approval.id).state]).toEqual([n, 'pending'])
      } finally {
        arrival.on = null
        ;(down as ReturnType<typeof vaultDown> | null)?.back()
      }
      const again = await press()
      expect(again.body.data?.approval.state, JSON.stringify(again.body)).toBe('approved')
      expect(made()).toBe(n + 1)
    }
  })

  it('gone once the write has left and its answer is lost: never 「送っていません」, and never written again', async () => {
    const { approval } = await aiAsksAmount('1000000001', 2700000)
    const n = patches()
    let down: ReturnType<typeof vaultDown> | null = null
    arrival.on = method => { if (method === 'PATCH') { arrival.on = null; fake.faults.failNext(1, 503); down = vaultDown(services.brokerVault) } }
    const press = () => person('ap-boss', 'POST', `/${approval.id}/approve`, { hash: approval.hash, reason: '妥当' })
    try {
      const r = await press()
      expect(down).not.toBeNull()
      expect(JSON.stringify(r.body)).not.toContain('送っていません')
      expect(r.body.code).not.toBe('KEY_VAULT_BUSY')
      expect(db.prepare('SELECT state FROM plugin_operations WHERE company_id = ? AND approval_id = ?').get(CO, approval.id)).toEqual({ state: 'sent-unknown' })
    } finally {
      arrival.on = null
      ;(down as ReturnType<typeof vaultDown> | null)?.back()
    }
    await press()
    expect(patches()).toBe(n + 1)
    // Settled for the tests that write the same record.
    db.prepare("UPDATE plugin_operations SET state = 'failed' WHERE company_id = ? AND approval_id = ?").run(CO, approval.id)
  })
})
