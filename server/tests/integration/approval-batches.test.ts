/**
 * 「見込みの金額はまとめて承認」 end to end (owner decisions 2026-12-17 and 2026-12-20): the server's routes and services,
 * the fake HubSpot behind the practice redirect, a session for people and a record token for their AI. The deal's
 * amount is a money field here (`money: true`, as corporate-sales 0.4.4 declares it), so every change of it is an
 * approval request; a company may let the small ones be approved together, one card per approver and window.
 *
 * Guards (each broken once on purpose — see the PR):
 * - nothing reaches HubSpot before the approval, from any road that writes the amount (person, AI, records route);
 * - a change at or over the threshold is never approved from a card (asked again right before each item);
 * - each item is approved with its own shown hash through the one approve (approved-content gate);
 * - an answer lost after the write leaves the item 分からない and nothing sends it again;
 * - only owners / admins change the setting, only for a money field of an installed business plugin.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import type { AddressInfo } from 'net'
import { serve, type ServerType } from '@hono/node-server'
import { createFakeHubSpot, type FakeHubSpot } from '../fakes/hubspot/fake-hubspot'
import { enableSampleSales, putSampleHub, SAMPLE_SALES } from '../helpers/plugin-packages'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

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
const KEY = 'pat-fake-NOT-REAL-batches-0123456789'
const CO = 'mb-co'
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
    "75123001": mb-member
`

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any, services: any, db: any
let fake: FakeHubSpot
let server: ServerType
const arrival: { on: ((method: string, path: string) => void) | null } = { on: null }
let kekDir: string, shelfDir: string
const owner = { companyId: CO, userId: 'mb-owner', role: 'owner' }

async function call(opts: { user?: string; token?: string; method: string; path: string; body?: unknown }) {
  currentUser.id = opts.user ?? null
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`
  const res: Response = await app.request(opts.path, { method: opts.method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const C = `/api/companies/${CO}`
const person = (user: string, method: string, path: string, body?: unknown) => call({ user, method, path: `${C}${path}`, body })
const setBatch = (user: string, body: unknown) => person(user, 'PUT', '/plugins/sample-sales/money-batches/amount', body)
const cards = async (user = 'mb-boss') => (await person(user, 'GET', '/approval-batches')).body.data.cards as Json[]

async function tokenFor(user: string): Promise<string> {
  const r = await call({ user, method: 'POST', path: `${C}/me/record-tokens`, body: { conversationId: 'conv-mb', agent: 'claude-code', scope: 'act' } })
  if (r.status !== 201) throw new Error(JSON.stringify(r.body))
  return r.body.data.token
}
const recordOf = (externalId: string) => (db.prepare("SELECT record_id FROM plugin_external_links WHERE company_id = ? AND external_id = ? AND object = 'deal'").get(CO, externalId) as Json).record_id as string
const versionOf = (recordId: string) => (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, recordId) as Json).version as number
const stateOf = (recordId: string) => (db.prepare('SELECT state FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, recordId) as Json).state as string
const patches = () => fake.requests.filter(r => r.method === 'PATCH').length

/** The member's AI asks to change a deal's amount: always an approval request (202), never a write. */
async function aiAsksAmount(externalId: string, amount: number, note = '見積を出し直したため') {
  const id = recordOf(externalId)
  await call({ user: 'mb-member', method: 'POST', path: `${C}/plugins/sample-sales/records/${id}/operations/refresh_deal`, body: {} })
  const r = await call({
    token: await tokenFor('mb-member'), method: 'POST', path: `/api/records-ai/plugins/sample-sales/records/${id}/operations/update_deal`,
    body: { expectedVersion: versionOf(id), fields: { amount }, note },
  })
  expect(r.status).toBe(202)
  return r.body.data.approval as Json
}

/** Withdraw every request still pending, so each test starts with empty cards. */
async function clearPending() {
  const r = await person('mb-member', 'GET', '/approvals?scope=mine&state=pending')
  for (const a of r.body.data.approvals) await person('mb-member', 'POST', `/approvals/${a.id}/withdraw`)
}

beforeAll(async () => {
  fake = createFakeHubSpot()
  fake.addKey(KEY)
  server = serve({ fetch: (req: Request, ...rest: unknown[]) => { arrival.on?.(req.method, new URL(req.url).pathname); return (fake.app.fetch as (...a: unknown[]) => Response | Promise<Response>)(req, ...rest) }, port: 0, hostname: '127.0.0.1' })
  await new Promise(r => setTimeout(r, 50))
  const port = (server.address() as AddressInfo).port
  kekDir = makeTempDir('acb-mb-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  shelfDir = makeTempDir('acb-mb-shelf-')
  putSampleHub(shelfDir)
  // The deal's amount as corporate-sales 0.4.4 declares it: money.
  const dealType = join(shelfDir, `sample-sales@${SAMPLE_SALES.version}`, 'types', 'deal.md')
  writeFileSync(dealType, readFileSync(dealType, 'utf8').replace('amount:     { label: 金額, kind: number, source: server }', 'amount:     { label: 金額, kind: number, source: server, money: true }'))
  expect(readFileSync(dealType, 'utf8')).toContain('money: true')
  Object.assign(process.env, {
    BROKER_KEK_FILE: join(kekDir, 'kek'), PLUGINS_DIR: shelfDir, ACB_ALLOW_FAKE_UPSTREAMS: '1', ACB_FAKE_HUBSPOT_URL: `http://127.0.0.1:${port}`,
  })
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})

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
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, `${CO}-x`, ts(), ts())
  ensureCompanyScope(db, CO)
  for (const [u, r] of [['mb-owner', 'owner'], ['mb-admin', 'admin'], ['mb-member', 'member'], ['mb-boss', 'member'], ['mb-other', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts(), ts())
  }
  db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('mb-d-sales', CO, '営業部', '営業部', ts(), ts())
  db.prepare('INSERT INTO department_managers (company_id, department_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(CO, 'mb-d-sales', 'mb-boss', ts())
  for (const co of [CO]) db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(co, ts(), 'x')
  const audience = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }
  const key = (await services.keyBroker.create(owner, { service: 'hubspot', displayName: 'HubSpot', secret: KEY, audience })).value.keys[0].id
  await enableSampleSales(services.plugins, owner)
  expect((await services.plugins.install(owner, 'sample-hub', { version: '0.1.0', keyId: key })).ok).toBe(true)
  expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ['confidence', 'next_step'] })).ok).toBe(true)
  expect((await services.plugins.setReadScope(owner, 'sample-hub', { userIds: ['mb-member'] })).ok).toBe(true)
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

describe('会社の設定（金額の欄ごとのしきい値とまとめる単位）', () => {
  it('オーナーと管理者だけが決められ、決めたことは業務の記録に残る', async () => {
    expect((await setBatch('mb-member', { thresholdYen: 1000000, window: 'day' })).status).toBe(403)
    expect((await person('mb-member', 'GET', '/plugins/sample-sales/money-batches')).status).toBe(403)
    const got = await person('mb-owner', 'GET', '/plugins/sample-sales/money-batches')
    expect(got.body.data.fields).toEqual([expect.objectContaining({ field: 'amount', label: '金額', typeLabel: '案件', setting: null })])
    const set = await setBatch('mb-admin', { thresholdYen: 1000000, window: 'day' })
    expect(set.status).toBe(200)
    expect(set.body.data.fields[0]).toMatchObject({ setting: { thresholdYen: 1000000, window: 'day' }, updatedBy: 'mb-admin' })
    const history = db.prepare("SELECT change FROM plugin_history WHERE company_id = ? AND plugin_id = 'sample-sales' AND action = 'money-batch'").all(CO) as Json[]
    expect(history.map(h => JSON.parse(h.change).words)).toContain('1,000,000円未満を1日ごとにまとめる')
  })

  it('金額の欄でない欄、円の整数でない金額、知らない単位は決められない', async () => {
    expect((await person('mb-owner', 'PUT', '/plugins/sample-sales/money-batches/next_step', { thresholdYen: 1000, window: 'day' })).body.code).toBe('MONEY_FIELD_NOT_FOUND')
    for (const body of [{ thresholdYen: '1000000', window: 'day' }, { thresholdYen: 1000.5, window: 'day' }, { thresholdYen: 0, window: 'day' }, { thresholdYen: 1000, window: 'month' }]) {
      expect((await setBatch('mb-owner', body)).body.code).toBe('BAD_VALUE')
    }
    expect((await person('mb-owner', 'GET', '/plugins/sample-hub/money-batches')).status).toBe(404)
  })
})

describe('まとめて承認', () => {
  it('承認するまで、HubSpot には書き戻さない（人の直接の変更も、AI の変更も、お願いになるだけ）', async () => {
    await clearPending()
    expect((await setBatch('mb-owner', { thresholdYen: 1000000, window: 'day' })).status).toBe(200)
    const n = patches()
    await aiAsksAmount('1000000002', 850000)
    const id = recordOf('1000000010')
    const direct = await person('mb-member', 'POST', `/plugins/sample-sales/records/${id}/operations/update_deal`, { expectedVersion: versionOf(id), fields: { amount: 650000 } })
    expect(direct.status).toBe(202)
    expect(patches()).toBe(n)
    expect(fake.deal('1000000002')!.properties.amount).toBe('800000')
    expect(fake.deal('1000000010')!.properties.amount).toBe('600000')
  })

  it('しきい値より小さい見込みの変更は、まとめて1回で承認できる（1件ずつ、見せた中身のとおりに送り、結果を記録する）', async () => {
    await clearPending()
    const a1 = await aiAsksAmount('1000000002', 850000, '先方の人数が増えたため')
    const a2 = await aiAsksAmount('1000000010', 650000)
    const [card, ...more] = await cards()
    expect(more).toEqual([])
    expect(card.key).toMatch(/^day:\d{4}-\d{2}-\d{2}$/)
    expect(card.title).toMatch(/^\d+月\d+日の分$/)
    expect(card.items.map((i: Json) => i.approvalId).sort()).toEqual([a1.id, a2.id].sort())
    expect(card.items.find((i: Json) => i.approvalId === a1.id)).toMatchObject({
      requestedBy: 'mb-member', requestedByAi: true, proposedReason: '先方の人数が増えたため', hash: a1.hash,
      // Money: on top of a card, with its difference as money.
      changes: [{ field: 'amount', before: 800000, after: 850000, beforeShown: '800,000円', afterShown: '850,000円', mark: 'money', diffShown: '+50,000円' }],
    })
    // The requester has no card (only the approver decides).
    expect(await cards('mb-member')).toEqual([])
    const n = patches()
    const r = await person('mb-boss', 'POST', `/approval-batches/${card.key}/approve`, { items: card.items.map((i: Json) => ({ id: i.approvalId, hash: i.hash })), reason: '見込みの見直しとして妥当' })
    expect(r.status).toBe(200)
    expect(r.body.data.results).toEqual(expect.arrayContaining([
      { approvalId: a1.id, result: 'approved', send: 'sent', error: null },
      { approvalId: a2.id, result: 'approved', send: 'sent', error: null },
    ]))
    expect(patches()).toBe(n + 2)
    expect(fake.deal('1000000002')!.properties.amount).toBe('850000')
    expect(fake.deal('1000000010')!.properties.amount).toBe('650000')
    expect([stateOf(a1.id), stateOf(a2.id)]).toEqual(['approved', 'approved'])
    // Each approval names the operation that ran it (the send's outcome per item).
    const ops = db.prepare("SELECT state FROM plugin_operations WHERE company_id = ? AND approved_by = 'mb-boss' ORDER BY created_at DESC LIMIT 2").all(CO) as Json[]
    expect(ops.map(o => o.state)).toEqual(['applied', 'applied'])
    expect(await cards()).toEqual([])
  })

  it('型の決まりの OK も要るお願い（承認する人の押しがその OK になる）は、小さい変更でもカードに入らない', async () => {
    await clearPending()
    const { parseTypeFile } = await import('../../../shared/core/record-types')
    const row = db.prepare("SELECT version, definition FROM record_types WHERE company_id = ? AND name = 'deal' ORDER BY version DESC LIMIT 1").get(CO) as Json
    const store = (definition: string) => db.prepare("UPDATE record_types SET definition = ? WHERE company_id = ? AND name = 'deal' AND version = ?").run(definition, CO, row.version)
    const text = readFileSync(join(shelfDir, `sample-sales@${SAMPLE_SALES.version}`, 'types', 'deal.md'), 'utf8')
      .replace('states: [open', 'rules:\n  amount_ok: { when: { amount: { gte: 1 } }, ok_by: dept_manager, say: 金額には部署の管理役の OK が要ります }\nstates: [open')
    const parsed = parseTypeFile('deal', text, { rules: true })
    if (!parsed.ok) throw new Error(parsed.errors.join())
    try {
      store(JSON.stringify({ ...JSON.parse(row.definition), rules: parsed.definition.rules }))
      const a = await aiAsksAmount('1000000002', 870000)
      expect(JSON.stringify(await cards())).not.toContain(a.id)
    } finally {
      store(row.definition)
      await clearPending()
    }
  })

  it('しきい値を超える変更は1件ずつ（カードに入らず、まとめての承認では送らない）', async () => {
    await clearPending()
    const small = await aiAsksAmount('1000000002', 900000)
    const big = await aiAsksAmount('1000000001', 1300000)
    const [card] = await cards()
    expect(card.items.map((i: Json) => i.approvalId)).toEqual([small.id])
    const n = patches()
    const r = await person('mb-boss', 'POST', `/approval-batches/${card.key}/approve`, { items: [{ id: big.id, hash: big.hash }], reason: 'まとめて' })
    // Not this card's: nothing done here, and while it waits another approval of it could be sending — never 「送れていない」.
    expect(r.body.data.results).toEqual([{ approvalId: big.id, result: 'not-in-batch', send: 'unknown', error: null }])
    expect(patches()).toBe(n)
    expect(stateOf(big.id)).toBe('pending')
    // On its own card it is approved as always.
    const one = await person('mb-boss', 'POST', `/approvals/${big.id}/approve`, { hash: big.hash, reason: '受注額の見直し' })
    expect(one.status).toBe(200)
    expect(patches()).toBe(n + 1)
  })

  it('しきい値ちょうどの金額や、しきい値を超えていた金額からの変更も1件ずつ', async () => {
    await clearPending()
    // Deal 1 holds 1,300,000円: lowering it under the threshold is still a change of a big amount.
    const down = await aiAsksAmount('1000000001', 900000)
    const exactly = await aiAsksAmount('1000000002', 1000000)
    const ids = (await cards()).flatMap((c: Json) => c.items.map((i: Json) => i.approvalId))
    expect(ids).not.toContain(down.id)
    expect(ids).not.toContain(exactly.id)
  })

  it('一部だけ承認して、残りは理由を添えて差し戻せる', async () => {
    await clearPending()
    const a1 = await aiAsksAmount('1000000002', 950000)
    const a2 = await aiAsksAmount('1000000010', 700000)
    const [card] = await cards()
    const n = patches()
    const ok = await person('mb-boss', 'POST', `/approval-batches/${card.key}/approve`, { items: [{ id: a1.id, hash: a1.hash }], reason: '妥当' })
    expect(ok.body.data.results).toEqual([{ approvalId: a1.id, result: 'approved', send: 'sent', error: null }])
    const back = await person('mb-boss', 'POST', `/approval-batches/${card.key}/send-back`, { ids: [a2.id], reason: '根拠の見積を添えてください' })
    expect(back.body.data.results).toEqual([{ approvalId: a2.id, result: 'sent-back', send: 'not-sent', error: null }])
    expect(patches()).toBe(n + 1)
    expect(stateOf(a2.id)).toBe('sent_back')
  })

  it('OK が要る決まりのある項目は、まとめての承認では承認しない（カードに理由が出ないため）', async () => {
    await clearPending()
    const { parseTypeFile } = await import('../../../shared/core/record-types')
    const row = db.prepare("SELECT version, definition FROM record_types WHERE company_id = ? AND name = 'deal' ORDER BY version DESC LIMIT 1").get(CO) as Json
    const store = (definition: string) => db.prepare("UPDATE record_types SET definition = ? WHERE company_id = ? AND name = 'deal' AND version = ?").run(definition, CO, row.version)
    const text = readFileSync(join(shelfDir, `sample-sales@${SAMPLE_SALES.version}`, 'types', 'deal.md'), 'utf8')
      .replace('states: [open', 'rules:\n  first: { when: { amount: { gte: 1 } }, ok_by: dept_manager, say: 金額には OK が要ります }\nstates: [open')
    const parsed = parseTypeFile('deal', text, { rules: true })
    if (!parsed.ok) throw new Error(parsed.errors.join())
    try {
      // On the card while no OK was needed; the rule comes before the press. A batch card shows no OK's reasons.
      const a1 = await aiAsksAmount('1000000002', 920000)
      const [card] = await cards()
      store(JSON.stringify({ ...JSON.parse(row.definition), rules: parsed.definition.rules }))
      const n = patches()
      const r = await person('mb-boss', 'POST', `/approval-batches/${card.key}/approve`, { items: [{ id: a1.id, hash: a1.hash }], reason: '妥当' })
      // The batch's own check takes it off the card before any approve (the approve would refuse it too: OK_NEEDS_APP).
      expect(r.body.data.results, JSON.stringify(r.body)).toEqual([{ approvalId: a1.id, result: 'not-in-batch', send: 'unknown', error: null }])
      expect(patches()).toBe(n)
      expect(stateOf(a1.id)).toBe('pending')
    } finally { store(row.definition) }
  })

  it('見せたものと中身が違う（古いハッシュの）項目は承認しない', async () => {
    await clearPending()
    const a1 = await aiAsksAmount('1000000002', 910000)
    const [card] = await cards()
    const n = patches()
    const r = await person('mb-boss', 'POST', `/approval-batches/${card.key}/approve`, { items: [{ id: a1.id, hash: `sha256:${'0'.repeat(64)}` }], reason: '妥当' })
    expect(r.body.data.results).toEqual([expect.objectContaining({ approvalId: a1.id, result: 'refused', send: 'not-sent' })])
    expect(patches()).toBe(n)
    expect(stateOf(a1.id)).toBe('pending')
  })

  it('承認する人でない人には、カードが出ず、まとめて承認もできない', async () => {
    await clearPending()
    const a1 = await aiAsksAmount('1000000002', 920000)
    const [card] = await cards()
    expect(await cards('mb-other')).toEqual([])
    for (const user of ['mb-other', 'mb-member']) {
      const r = await person(user, 'POST', `/approval-batches/${card.key}/approve`, { items: [{ id: a1.id, hash: a1.hash }], reason: '妥当' })
      expect(r.body.data.results).toEqual([{ approvalId: a1.id, result: 'not-in-batch', send: 'unknown', error: null }])
    }
    expect(stateOf(a1.id)).toBe('pending')
  })

  it('設定を外したり、しきい値を下げたりすると、その場で1件ずつに戻る（承認する直前にもう一度確かめる）', async () => {
    await clearPending()
    const a1 = await aiAsksAmount('1000000002', 930000)
    const [card] = await cards()
    expect((await setBatch('mb-owner', { thresholdYen: 900000, window: 'day' })).status).toBe(200)
    const n = patches()
    const r = await person('mb-boss', 'POST', `/approval-batches/${card.key}/approve`, { items: [{ id: a1.id, hash: a1.hash }], reason: '妥当' })
    expect(r.body.data.results[0].result).toBe('not-in-batch')
    expect(await cards()).toEqual([])
    expect((await setBatch('mb-owner', { thresholdYen: 1000000, window: 'day' })).status).toBe(200)
    expect((await cards()).length).toBe(1)
    // A setting made while the field was on another record type (an earlier version of the plugin) does not count.
    db.prepare("UPDATE plugin_money_batches SET record_type = 'order' WHERE company_id = ? AND plugin_id = 'sample-sales'").run(CO)
    expect(await cards()).toEqual([])
    expect((await setBatch('mb-owner', { setting: null })).status).toBe(200)
    expect(await cards()).toEqual([])
    expect(patches()).toBe(n)
    expect((await setBatch('mb-owner', { thresholdYen: 1000000, window: 'week' })).status).toBe(200)
    const [week] = await cards()
    expect(week.key).toMatch(/^week:/)
    expect(week.title).toMatch(/からの週の分$/)
    expect((await setBatch('mb-owner', { thresholdYen: 1000000, window: 'day' })).status).toBe(200)
  })

  it('送れたか分からないものは「分からない」と記録し、もう一度まとめて承認しても送らない', async () => {
    await clearPending()
    const a1 = await aiAsksAmount('1000000002', 940000)
    const [card] = await cards()
    const n = patches()
    fake.faults.dropAnswerAfterWrite(1)
    const r = await person('mb-boss', 'POST', `/approval-batches/${card.key}/approve`, { items: [{ id: a1.id, hash: a1.hash }], reason: '妥当' })
    expect(r.body.data.results).toEqual([expect.objectContaining({ approvalId: a1.id, result: 'failed', send: 'unknown' })])
    expect(patches()).toBe(n + 1)
    expect(stateOf(a1.id)).toBe('failed')
    const again = await person('mb-boss', 'POST', `/approval-batches/${card.key}/approve`, { items: [{ id: a1.id, hash: a1.hash }], reason: '妥当' })
    // Not in the card any more, and still 「分からない」: never reported as not sent.
    expect(again.body.data.results).toEqual([expect.objectContaining({ approvalId: a1.id, result: 'not-in-batch', send: 'unknown' })])
    expect(patches()).toBe(n + 1)
  })

  it('承認している途中（外を読み直しているあいだ）にしきい値を下げると、その項目は送らずに残る', async () => {
    await clearPending()
    const a1 = await aiAsksAmount('1000000010', 720000)
    const [card] = await cards()
    const n = patches()
    arrival.on = (method) => {
      if (method === 'GET') { arrival.on = null; services.pluginMoneyBatches.update(owner, 'sample-sales', 'amount', { thresholdYen: 700000, window: 'day' }) }
    }
    try {
      const r = await person('mb-boss', 'POST', `/approval-batches/${card.key}/approve`, { items: [{ id: a1.id, hash: a1.hash }], reason: '妥当' })
      expect(r.body.data.results).toEqual([expect.objectContaining({ approvalId: a1.id, result: 'refused', send: 'not-sent' })])
    } finally {
      arrival.on = null
      expect((await setBatch('mb-owner', { thresholdYen: 1000000, window: 'day' })).status).toBe(200)
    }
    expect(patches()).toBe(n)
    expect(stateOf(a1.id)).toBe('pending')
  })

  it('同じものを2回選んだり、知らないカードを指したり、51件以上を選んだりはできない', async () => {
    expect((await person('mb-boss', 'POST', '/approval-batches/day:2026-12-20/approve', { items: [{ id: 'approval-x', hash: 'h' }, { id: 'approval-x', hash: 'h' }], reason: 'x' })).body.code).toBe('BAD_INPUT')
    expect((await person('mb-boss', 'POST', '/approval-batches/month:2026-12/approve', { items: [{ id: 'approval-x', hash: 'h' }], reason: 'x' })).status).toBe(404)
    expect((await person('mb-boss', 'POST', '/approval-batches/week:2026-12-20/approve', { items: [{ id: 'approval-x', hash: 'h' }], reason: 'x' })).status).toBe(404)
    const many = Array.from({ length: 51 }, (_, i) => ({ id: `approval-${i}`, hash: 'h' }))
    expect((await person('mb-boss', 'POST', '/approval-batches/day:2026-12-20/approve', { items: many, reason: 'x' })).body.code).toBe('BAD_INPUT')
  })
})
