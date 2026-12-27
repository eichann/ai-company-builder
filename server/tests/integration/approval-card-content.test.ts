/**
 * Integration Test: an approval card has every value its press sends to the outside system (services/approvals.ts `view`),
 * whatever kind of value the operation declares. On the real services, with the fake HubSpot behind the practice redirect.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chmodSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import type { AddressInfo } from 'net'
import { serve, type ServerType } from '@hono/node-server'
import { createFakeHubSpot, type FakeHubSpot } from '../fakes/hubspot/fake-hubspot'
import { enableSampleSales, putSampleHub } from '../helpers/plugin-packages'
import { makeTempDir } from '../../shared/testing/temp-dirs'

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
const CO = 'acc-co'
const OTHER = 'acc-co2'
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

const recordOf = (externalId: string) => (db.prepare("SELECT record_id FROM plugin_external_links WHERE company_id = ? AND external_id = ? AND object = 'deal'").get(CO, externalId) as Json).record_id as string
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


/** What a request sends to the outside system, as fixed when it was asked. */
const sentOf = (id: string): Record<string, string> => JSON.parse((db.prepare("SELECT canonical FROM fixed_payloads WHERE company_id = ? AND owner_kind = 'approval' AND owner_id = ? ORDER BY version DESC LIMIT 1").get(CO, id) as Json).canonical).create.properties
const member = { companyId: CO, userId: 'ap-member', role: 'member' }
const BODY = '導入は来月から。\n値引きは 30% で合意。\n次回は見積書を持っていく。'
const cardOf = async (user: string, id: string): Promise<Json> => (await person(user, 'GET', `/${id}`)).body.data.approval
const askOn = async (operation: string, input: Json): Promise<string> => {
  const r = await services.approvals.request(member, { kind: 'human' }, 'sample-sales', recordOf('1000000002'), operation, { ...input, note: '商談で決まったため' })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return r.value.approval.id
}
const OPERATIONS: Array<[string, Json]> = [
  ['log_meeting', { title: '見本の打ち合わせ', body: BODY, at: '2026-12-01T10:00:00+09:00', outcome: 'COMPLETED' }],
  ['add_note', { body: BODY, at: '2026-12-01T10:00:00+09:00' }],
]

describe('an approval card has everything its press sends', () => {
  it.each(OPERATIONS)('%s: the card has one line for each value sent, the text whole', async (operation, input) => {
    const id = await askOn(operation, input)
    const card = await cardOf('ap-boss', id)
    const lines = [...(card.create.title ? [card.create.title] : []), ...card.create.fields.map((f: Json) => f.shown)] as string[]
    expect(lines).toHaveLength(Object.keys(sentOf(id)).length)
    expect(lines).toContain(BODY)
  })

  it('what the outside system gets is what the card had', async () => {
    const id = await askOn(...OPERATIONS[0])
    const card = await cardOf('ap-boss', id)
    const r = await person('ap-boss', 'POST', `/${id}/approve`, { hash: card.hash, reason: '確かめました' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const got = fake.meeting(fake.withOperationId(r.body.data.operation.id)[0].id)!.properties
    expect(got).toMatchObject(sentOf(id))
    expect(JSON.stringify(card.create)).toContain(JSON.stringify(got.hs_meeting_body).slice(1, -1))
  })
})

describe('who is shown the words of something added to a record', () => {
  const readsBody = async (user: string, id: string) => {
    const { create } = await cardOf(user, id)
    const [text] = [JSON.stringify(create)]
    // Never silent: whoever is not shown it is told it is there.
    if (!text.includes('値引きは 30%')) expect(create.fields).toEqual([{ label: '本文', shown: expect.stringContaining('ここには出していません') }])
    return text.includes('値引きは 30%')
  }
  /** Through the token a person's AI reads with. */
  const aiReads = async (user: string, id: string) => {
    const made = await call({ user, method: 'POST', path: `/api/companies/${CO}/me/record-tokens`, body: { conversationId: 'conv-acc', agent: 'claude-code', scope: 'act' } })
    const r = await call({ token: made.body.data.token, method: 'GET', path: `/api/records-ai/approvals/${id}` })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    return JSON.stringify(r.body).includes('値引きは 30%')
  }

  it('while it waits: who asked and who may approve; taken back: who asked alone', async () => {
    const id = await askOn(...OPERATIONS[0])
    expect([await readsBody('ap-member', id), await readsBody('ap-boss', id), await readsBody('ap-owner', id)]).toEqual([true, true, true])
    expect([await aiReads('ap-member', id), await aiReads('ap-boss', id)]).toEqual([true, true])
    expect((await person('ap-member', 'POST', `/${id}/withdraw`, {})).status).toBe(200)
    expect([await readsBody('ap-member', id), await readsBody('ap-boss', id), await readsBody('ap-owner', id)]).toEqual([true, false, false])
    expect([await aiReads('ap-member', id), await aiReads('ap-boss', id)]).toEqual([true, false])
  })

  it('once it was sent: whoever opens the card', async () => {
    const id = await askOn('log_meeting', { ...OPERATIONS[0][1], title: '送ったもの' })
    const { hash } = await cardOf('ap-boss', id)
    expect((await person('ap-boss', 'POST', `/${id}/approve`, { hash, reason: '確かめました' })).status).toBe(200)
    expect([await readsBody('ap-member', id), await readsBody('ap-owner', id)]).toEqual([true, true])
  })
})
