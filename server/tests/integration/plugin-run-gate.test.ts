/**
 * The business × operation gate (plan C4 「業務×操作の関所」, plugins.md "The gate
 * of a step's run"): an AI whose token is bound to an execution run of a
 * business plugin's step (`<pluginId>__<step>`) may call only that plugin's
 * declared operations its step allows, and only the connector roles the step
 * declares; anything else gets one answer (403 `NOT_IN_STEP`) that names
 * nothing, and nothing is asked outside.
 *
 * The gate: server/src/services/plugins/plugin-ai-tools.ts (`createPluginRunGate`).
 *
 * Guards (each mutation-checked):
 * - a step without `plugin_operations` calls no operation;
 * - another plugin's operation (one not installed here — another company's —
 *   or not the run's) is refused with the same answer;
 * - an operation that asks first (creates a record / reaches outside) needs
 *   the step's `approvals` and then only becomes an approval request;
 * - the connector roles are the step's (`mail.read` is not `mail.send`);
 * - the plugin switched off, or stopped by the operator: nothing passes;
 * - a consultation keeps what it had; a core step (minutes reading) only reads a business plugin
 *   (plan C5: what a まとまり gets from a meeting is the plugin's own step);
 * - an operation that moves money (`moves_money`) asks first like one reaching
 *   outside: never direct, in a step only with `approvals` and then only a
 *   request;
 * - a write whose policy is `prior` (a money field, any prior field or create)
 *   of an operation that does not ask first becomes a request in a step only
 *   with the step's `approvals`; otherwise the same `NOT_IN_STEP`;
 * - the AI's tool list of a step's run is that step's operations only;
 * - `role:<name>` in an operation's `who` is held through C3's assignment (the
 *   company's, a まとまり's override, an absent holder's delegate).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { CORRECTION_NOTHING_LINE, OTHERS_REQUEST_LINE } from '../../../shared/core/run-correction'
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import type { AddressInfo } from 'net'
import { serve, type ServerType } from '@hono/node-server'
import { createFakeHubSpot, type FakeHubSpot } from '../fakes/hubspot/fake-hubspot'
import { enableSampleSales, putSampleHub } from '../helpers/plugin-packages'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { insertRun } from '../helpers/run-move'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const KEY = 'pat-fake-NOT-REAL-run-gate-0123456789'
const CO = 'rg-co'
const ts = () => new Date().toISOString()
const MAPPING = `
deal:
  visible_to_folder: 営業部
  import:
    pipelines: [default]
  fields:
    title:      { from: dealname, write: false }
    next_step:  { from: hs_next_step, write: true }
    assignee:   { from: hubspot_owner_id, write: false, people: owners }
people:
  owners:
    "75123001": rg-member
`
const ROLES = `
roles:
  deal_reviewer: { label: 案件の確認者 }
`
const STEPS = `
steps:
  work:
    label: 案件を進める
    for: { type: deal, state: open }
    start: ai_turn
    procedure: { default: steps/work.md }
    tools: [records, plugin_operations]
    connector_roles: [mail.read]
  ask:
    label: 案件を作るお願い
    for: { type: deal, state: open }
    start: ai_turn
    procedure: { default: steps/ask.md }
    tools: [plugin_operations, approvals]
    connector_roles: [calendar]
  plain:
    label: 記録だけ
    for: { type: deal, state: open }
    start: ai_turn
    procedure: { default: steps/plain.md }
    tools: [records]
  tidy:
    label: やることを整える
    for: { type: task, state: todo }
    start: ai_turn
    procedure: { default: steps/tidy.md }
    tools: [records]
  tags:
    label: 印だけ付ける
    for: { type: task, state: todo }
    start: ai_turn
    procedure: { default: steps/tags.md }
    tools: [records]
    actions: [task.set_tags]
  said:
    label: 書いた物だけ
    for: { type: deal, state: open }
    start: ai_turn
    procedure: { default: steps/said.md }
    tools: [records]
    actions: [task.set_due]
    creates: [task]
  prepare:
    label: 金額の案を作る
    for: { type: deal, state: open }
    start: ai_turn
    procedure: { default: steps/prepare.md }
    tools: [plugin_operations, approvals]
    sends:
      - { slot: amount, kind: operation, operation: update_deal }
  found:
    label: 新しい案件を見つける
    for: { type: deal, state: open }
    start: ai_turn
    procedure: { default: steps/found.md }
    tools: [plugin_operations, approvals]
    sends:
      - { slot: deal, kind: operation, operation: create_deal }
`

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any, services: any, db: any, companyData: any
let fake: FakeHubSpot
let server: ServerType
let kekDir: string, shelfDir: string
const member = { companyId: CO, userId: 'rg-member', role: 'member' }
const owner = { companyId: CO, userId: 'rg-owner', role: 'owner' }

async function call(opts: { user?: string; token?: string; method: string; path: string; body?: unknown }) {
  currentUser.id = opts.user ?? null
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`
  const res: Response = await app.request(opts.path, { method: opts.method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const recordOf = (externalId: string) => (db.prepare("SELECT record_id FROM plugin_external_links WHERE company_id = ? AND external_id = ? AND object = 'deal'").get(CO, externalId) as Json).record_id as string
const approvalCount = () => (db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'approval'").get(CO) as Json).n as number
const outsideCalls = () => fake.requests.length

/** The execution run of `step` on the deal, held by this test's app (as a claim would make it); returns its id. */
const runs = new Map<string, string>()
function runOf(step: string, userId = member.userId): string {
  const known = runs.get(step)
  if (known) return known
  const id = `rg-run-${runs.size + 1}`
  runs.set(step, id)
  const at = ts()
  insertRun(companyData.forCompany(CO).aiRuns, {
    id, subject: { kind: 'record', id: recordOf('1000000001') }, step, userId, state: 'running', generation: 1, deviceId: 'device-rg-0001',
    conversationId: `conv-${id}`, claimExpiresAt: new Date(Date.now() + 3_600_000).toISOString(), failureClass: null, failureCode: null,
    retryAt: null, attempts: 0, pluginVersion: null, stepsVersion: null, procedure: null, createdAt: at, updatedAt: at, closedAt: null,
  })
  return id
}
const aiIn = (runId: string | null) => ({ kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-rg', runId })
const refresh = (runId: string | null, pluginId = 'sample-sales') =>
  services.pluginOperations.run(member, aiIn(runId), pluginId, recordOf('1000000001'), 'refresh_deal', {})
const role = (runId: string | null, r: string) => services.pluginRunGate.allowsConnectorRole(member, runId, r)
const NOT_IN_STEP = { ok: false, kind: 'forbidden', body: { code: 'NOT_IN_STEP', error: 'この手順では使えない操作です' } }

beforeAll(async () => {
  fake = createFakeHubSpot()
  fake.addKey(KEY)
  server = serve({ fetch: fake.app.fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise(r => setTimeout(r, 50))
  const port = (server.address() as AddressInfo).port
  kekDir = makeTempDir('acb-rg-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  shelfDir = makeTempDir('acb-rg-shelf-')
  putSampleHub(shelfDir)
  // The business plugin as contract 2 with three steps.
  const pkg = join(shelfDir, 'sample-sales@0.1.0')
  // update_deal moves money (so no field it writes may default to auto); add_note is the deal reviewer's (a business role).
  const manifest = readFileSync(join(pkg, 'plugin.yaml'), 'utf8').replace('contract: 1', 'contract: 2')
    .replace('    note: optional\n    decision: true\n', '    note: optional\n    decision: true\n    moves_money: true\n')
    .replace(/^( {2}[a-z_]+): auto$/gm, '$1: prior')
    .replace('  add_note:\n    who: [assignee, dept_manager, admin, ai]', '  add_note:\n    who: [role:deal_reviewer]\n    via: [screen]')
  expect(manifest).toContain('moves_money: true')
  expect(manifest).toContain('who: [role:deal_reviewer]\n    via: [screen]')
  writeFileSync(join(pkg, 'plugin.yaml'), manifest + ROLES + STEPS)
  mkdirSync(join(pkg, 'steps'))
  for (const s of ['work', 'ask', 'plain', 'tidy', 'tags', 'said', 'prepare', 'found']) writeFileSync(join(pkg, 'steps', `${s}.md`), `# ${s}\n`)
  Object.assign(process.env, {
    BROKER_KEK_FILE: join(kekDir, 'kek'), PLUGINS_DIR: shelfDir, ACB_ALLOW_FAKE_UPSTREAMS: '1', ACB_FAKE_HUBSPOT_URL: `http://127.0.0.1:${port}`,
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  companyData = (await import('../../src/adapters/sqlite/company-data')).sqliteCompanyData(db)
  const { Hono } = await import('hono')
  app = new Hono()
  app.route('/api/companies/:companyId', (await import('../../src/routes/records')).recordsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/decide')).decideRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/ai-runs')).aiRunsRoute)
  app.route('/api/records-ai', (await import('../../src/routes/records-ai')).recordsAiRoute)
  app.route('/api/records-ai/inbox', (await import('../../src/routes/records-ai-inbox')).recordsAiInboxRoute)
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toContain('sample-sales@0.1.0')

  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'rg-owner', ts(), ts())
  ensureCompanyScope(db, CO)
  for (const [u, r] of [['rg-owner', 'owner'], ['rg-member', 'member'], ['rg-lead', 'member'], ['rg-cover', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts(), ts())
  }
  db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('rg-d-sales', CO, '営業部', '営業部', ts(), ts())
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'x')
  const audience = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }
  const key = (await services.keyBroker.create(owner, { service: 'hubspot', displayName: 'HubSpot', secret: KEY, audience })).value.keys[0].id
  await enableSampleSales(services.plugins, owner)
  expect((await services.plugins.install(owner, 'sample-hub', { version: '0.1.0', keyId: key })).ok).toBe(true)
  const saved = await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING })
  expect(saved.ok, JSON.stringify(saved)).toBe(true)
  expect((await services.plugins.setReadScope(owner, 'sample-hub', { userIds: ['rg-member'] })).ok).toBe(true)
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

describe("a step's run calls only its plugin's declared operations its step allows", () => {
  it('a consultation and a core step keep what they had; the step with plugin_operations runs it', async () => {
    expect((await refresh(null)).ok).toBe(true)
    expect((await refresh(runOf('minutes-reading'))).ok).toBe(true)
    expect((await refresh(runOf('sample-sales__work'))).ok).toBe(true)
    expect(await role(null, 'mail.send')).toBe(true)
    expect(await role(runOf('minutes-reading'), 'mail.send')).toBe(true)
  })

  it('a step without plugin_operations: refused over the run-bound token, nothing asked outside', async () => {
    const runId = runOf('sample-sales__plain')
    const run = companyData.forCompany(CO).aiRuns.byId(runId)
    currentUser.id = member.userId
    const t = await call({ user: member.userId, method: 'POST', path: `/api/companies/${CO}/me/record-tokens`, body: { conversationId: run.conversationId, agent: 'claude-code', scope: 'act', run: { id: runId, generation: 1 } } })
    expect(t.status, JSON.stringify(t.body)).toBe(201)
    const before = outsideCalls()
    const r = await call({ token: t.body.data.token, method: 'POST', path: `/api/records-ai/plugins/sample-sales/records/${recordOf('1000000001')}/operations/refresh_deal`, body: {} })
    expect(r).toMatchObject({ status: 403, body: { code: 'NOT_IN_STEP' } })
    expect(outsideCalls()).toBe(before)
  })

  it("another plugin's operation (not installed here: another company's, or not the run's) gets the same answer", async () => {
    const before = outsideCalls()
    expect(await refresh(runOf('sample-sales__work'), 'sample-leads')).toEqual(NOT_IN_STEP)
    expect(await refresh(runOf('sample-leads__work'))).toEqual(NOT_IN_STEP)
    expect(outsideCalls()).toBe(before)
  })

  it('an operation that asks first needs the step\'s approvals, and then is only an approval request', async () => {
    const body = { title: '新しい案件（株式会社ゲート）', fields: { next_step: '初回の打合せ' } }
    const approvals = approvalCount()
    const before = outsideCalls()
    expect(await services.approvals.createOrRequest(member, aiIn(runOf('sample-sales__work')), 'sample-sales', 'create_deal', body)).toEqual(NOT_IN_STEP)
    expect(approvalCount()).toBe(approvals)
    const asked = await services.approvals.createOrRequest(member, aiIn(runOf('sample-sales__ask')), 'sample-sales', 'create_deal', body)
    expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, value: { outcome: 'approval-requested' } })
    expect(approvalCount()).toBe(approvals + 1)
    expect(fake.requests.slice(before).filter(q => q.method !== 'GET' && !q.path.includes('/search'))).toEqual([])
  })
})

describe("a step's run uses only the connector roles its step declares", () => {
  it('the declared role (or the bare role) only', async () => {
    const work = runOf('sample-sales__work')
    expect(await role(work, 'mail.read')).toBe(true)
    expect(await role(work, 'mail.send')).toBe(false)
    expect(await role(work, 'calendar.read')).toBe(false)
    expect(await role(runOf('sample-sales__ask'), 'calendar.read')).toBe(true)
    expect(await role(runOf('sample-leads__work'), 'mail.read')).toBe(false)
  })
})

describe('a stopped plugin passes nothing', () => {
  it('switched off by the company', async () => {
    const work = runOf('sample-sales__work')
    expect((await services.plugins.setEnabled(owner, 'sample-sales', { enabled: false })).ok).toBe(true)
    try {
      expect(await refresh(work)).toEqual(NOT_IN_STEP)
      expect(await role(work, 'mail.read')).toBe(false)
    } finally {
      expect((await services.plugins.setEnabled(owner, 'sample-sales', { enabled: true })).ok).toBe(true)
    }
    expect(await role(work, 'mail.read')).toBe(true)
  })

  it("stopped by the operator (read on the next call)", async () => {
    const work = runOf('sample-sales__work')
    writeFileSync(join(shelfDir, 'stopped'), 'sample-sales\n')
    try {
      expect(await refresh(work)).toEqual(NOT_IN_STEP)
      expect(await role(work, 'mail.read')).toBe(false)
    } finally {
      rmSync(join(shelfDir, 'stopped'))
    }
    expect(await role(work, 'mail.read')).toBe(true)
  })
})

/** A token bound to `runId` (or a consultation's, without one), as the app gets it. */
async function tokenFor(runId: string | null): Promise<string> {
  const conversationId = runId ? companyData.forCompany(CO).aiRuns.byId(runId).conversationId : 'conv-rg-consult'
  const t = await call({ user: member.userId, method: 'POST', path: `/api/companies/${CO}/me/record-tokens`, body: { conversationId, agent: 'claude-code', scope: 'act', ...(runId ? { run: { id: runId, generation: 1 } } : {}) } })
  expect(t.status, JSON.stringify(t.body)).toBe(201)
  return t.body.data.token as string
}
const toolNames = async (runId: string | null) => {
  const r = await call({ token: await tokenFor(runId), method: 'GET', path: '/api/records-ai/plugins' })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return (r.body.data.plugins as Json[]).flatMap(p => p.operations.map((o: Json) => `${p.id}.${o.name}`)).sort()
}

describe('an operation that moves money asks first, like one reaching outside', () => {
  const versionOf = (id: string) => (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).version as number
  const body = () => ({ expectedVersion: versionOf(recordOf('1000000001')), fields: { next_step: '見積の送付' }, note: '先方の依頼' })
  const update = (actor: Json) => services.pluginOperations.run(member, actor, 'sample-sales', recordOf('1000000001'), 'update_deal', body())

  it("never direct: a person (or a consultation's AI) is told to ask for approval; the company cannot make its fields auto", async () => {
    const autoNext = await services.plugins.saveMapping(owner, 'sample-sales', { text: `${MAPPING}policy:\n  next_step: auto\n`, acknowledgeAuto: ['next_step'] })
    expect(autoNext, JSON.stringify(autoNext)).toMatchObject({ ok: false })
    expect(JSON.stringify(autoNext)).toContain('お金が動く操作で書かれる欄は「自動」にできません')
    const before = outsideCalls()
    expect(await update({ kind: 'human' })).toMatchObject({ ok: false, body: { code: 'APPROVAL_REQUIRED' } })
    expect(await update(aiIn(null))).toMatchObject({ ok: false, body: { code: 'APPROVAL_REQUIRED' } })
    expect(fake.requests.slice(before).filter(q => q.method !== 'GET')).toEqual([])
  })

  it("in a step's run: refused without the step's approvals; with them only an approval request", async () => {
    const before = outsideCalls()
    expect(await update(aiIn(runOf('sample-sales__work')))).toEqual(NOT_IN_STEP)
    const approvals = approvalCount()
    const asked = await services.approvals.request(member, aiIn(runOf('sample-sales__ask')), 'sample-sales', recordOf('1000000001'), 'update_deal', body())
    expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, value: { outcome: 'approval-requested' } })
    expect(approvalCount()).toBe(approvals + 1)
    expect(fake.requests.slice(before).filter(q => q.method !== 'GET' && !q.path.includes('/search'))).toEqual([])
  })
})

describe("a write whose policy is prior becomes a request in a step's run only with the step's approvals", () => {
  // log_meeting does not ask first (internal, no money), but its policy is `prior` (as a money field's write is).
  const meeting = { title: '打合せ（株式会社ゲート）', at: '2026-11-05T15:00:00+09:00' }
  const direct = (runId: string | null) => services.pluginOperations.run(member, aiIn(runId), 'sample-sales', recordOf('1000000001'), 'log_meeting', meeting)
  const ask = (runId: string | null) => services.approvals.request(member, aiIn(runId), 'sample-sales', recordOf('1000000001'), 'log_meeting', meeting)

  it("without approvals: the gate's one answer, nothing asked or sent; with them (or in a consultation) a request", async () => {
    const before = outsideCalls()
    const approvals = approvalCount()
    const work = runOf('sample-sales__work')
    expect(await direct(work)).toEqual(NOT_IN_STEP)
    expect(await ask(work)).toEqual(NOT_IN_STEP)
    expect(approvalCount()).toBe(approvals)
    expect(await direct(null)).toMatchObject({ ok: false, body: { code: 'APPROVAL_REQUIRED' } })
    const inStep = await ask(runOf('sample-sales__ask'))
    expect(inStep, JSON.stringify(inStep)).toMatchObject({ ok: true, value: { outcome: 'approval-requested' } })
    expect(approvalCount()).toBe(approvals + 1)
    expect(fake.requests.slice(before).filter(q => q.method !== 'GET' && !q.path.includes('/search'))).toEqual([])
  })
})

describe("a move to a closing stage in a step's run is only an approval request, with the step's approvals (owner 2026-11-06)", () => {
  // The package here makes update_deal move money; this forges a company whose stage is automatic with closing
  // stages (the shape of 法人営業 0.4.1), as the approval seam's tests forge a field turned off.
  const versionOf = (id: string) => (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).version as number
  const STAGE = { from: 'dealstage', write: true, values: { appointmentscheduled: 'first_meeting', qualifiedtobuy: 'proposal', presentationscheduled: 'quote', decisionmakerboughtin: 'final' }, people: null }
  const body = (stage: string) => ({ expectedVersion: versionOf(recordOf('1000000001')), fields: { stage }, note: '議事録にもとづく' })
  const forged = (unattended?: 'auto-fields' | string[], policy: Record<string, string> = {}, more: Json = {}, declared: Record<string, string> = {}) => {
    const real = services.plugins.active.bind(services.plugins)
    return vi.spyOn(services.plugins, 'active').mockImplementation(async (...args: Json[]) => {
      const r = await (real as Json)(...args)
      if (!r.ok || r.plugin.pluginId !== 'sample-sales') return r
      const { manifest, mapping } = r.plugin
      const deal = mapping.objects.deal
      return { ok: true, plugin: {
        ...r.plugin,
        manifest: { ...manifest, fieldPolicyDefaults: { ...manifest.fieldPolicyDefaults, ...declared }, operations: { ...manifest.operations, update_deal: { ...manifest.operations.update_deal, movesMoney: false } } },
        mapping: { ...mapping, objects: { ...mapping.objects, deal: { ...deal, fields: { ...deal.fields, stage: STAGE, ...more } } }, policy: { ...mapping.policy, stage: 'auto', ...policy }, closingStages: ['final'], ...(unattended ? { unattended } : {}) },
      } }
    })
  }

  it("without approvals: the gate's one answer for a closing move, while an open move is written; with approvals a request", async () => {
    const spy = forged()
    try {
      const work = runOf('sample-sales__work')
      // Bring the stage in (the mapping in force here does not read it).
      expect((await refresh(null)).ok).toBe(true)
      const approvals = approvalCount()
      const before = fake.requests.filter(q => q.method === 'PATCH').length
      expect(await services.pluginOperations.run(member, aiIn(work), 'sample-sales', recordOf('1000000001'), 'update_deal', body('final'))).toEqual(NOT_IN_STEP)
      expect(await services.approvals.request(member, aiIn(work), 'sample-sales', recordOf('1000000001'), 'update_deal', body('final'))).toEqual(NOT_IN_STEP)
      expect(approvalCount()).toBe(approvals)
      expect(fake.requests.filter(q => q.method === 'PATCH').length).toBe(before)
      const asked = await services.approvals.request(member, aiIn(runOf('sample-sales__ask')), 'sample-sales', recordOf('1000000001'), 'update_deal', body('final'))
      expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, value: { outcome: 'approval-requested' } })
      expect(approvalCount()).toBe(approvals + 1)
      expect(fake.requests.filter(q => q.method === 'PATCH').length).toBe(before)
    } finally { spy.mockRestore() }
  })

  it("an unattended run only prepares an automatic field unless the company chose unattended: auto_fields (design 「確かめて1回押す」 §6)", async () => {
    const patches = () => fake.requests.filter(q => q.method === 'PATCH').length
    const work = runOf('sample-sales__work')
    let spy = forged()
    try {
      expect((await refresh(null)).ok).toBe(true)
      const before = patches()
      // The default: an open move, automatic for a person, is not written by a run; it is prepared for the person
      // themself to check (`self`), also in a step without approvals (what asks only because nobody is there).
      expect(await services.pluginOperations.run(member, aiIn(work), 'sample-sales', recordOf('1000000001'), 'update_deal', body('quote'))).toMatchObject({ ok: false, body: { code: 'APPROVAL_REQUIRED' } })
      const asked = await services.approvals.request(member, aiIn(work), 'sample-sales', recordOf('1000000001'), 'update_deal', body('quote'))
      expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, value: { outcome: 'approval-requested', approval: { approverRule: 'self' } } })
      expect(patches()).toBe(before)
      // What asked before (a closing move) keeps its approver, and still needs the step's approvals.
      expect(await services.approvals.request(member, aiIn(work), 'sample-sales', recordOf('1000000001'), 'update_deal', body('final'))).toEqual(NOT_IN_STEP)
      const closing = await services.approvals.request(member, aiIn(runOf('sample-sales__ask')), 'sample-sales', recordOf('1000000001'), 'update_deal', body('final'))
      expect(closing, JSON.stringify(closing)).toMatchObject({ ok: true, value: { outcome: 'approval-requested', approval: { approverRule: 'dept_manager' } } })
      // The run's tool list says so: the field is asked for in a run, automatic in a consultation.
      // (The list's own evaluation does not go through `active`, so it is handed the forged company here.)
      const { createPluginAiTools } = await import('../../src/services/plugins/plugin-ai-tools')
      const listing = createPluginAiTools({ companyData, clock: { now: () => new Date().toISOString(), nowMs: () => Date.now() }, evaluation: { packageProblem: async () => ({ problem: 'off', found: null }), evaluate: async (c: string, install: Json) => {
        const r = await services.plugins.active(c, install.pluginId) as Json
        return r.ok ? { active: r.plugin } : { active: null }
      } } } as Json)
      const stageIn = async (runId: string | null) => ((await listing.aiTools(member, 'act', runId, 'conv-rg-list')) as Json).value.plugins
        .find((p: Json) => p.id === 'sample-sales').operations.find((o: Json) => o.name === 'update_deal').fields.find((f: Json) => f.name === 'stage').policy
      expect([await stageIn(work), await stageIn(null)]).toEqual(['prior', 'auto'])
      // A token without its run, in the conversation a live run works in: nobody is there either (the server's judgement).
      const live = runOf('sample-sales__work')
      const kept = (db.prepare('SELECT conversation_id FROM ai_runs WHERE id = ?').get(live) as Json).conversation_id
      db.prepare("UPDATE ai_runs SET conversation_id = 'conv-rg' WHERE id = ?").run(live)
      try {
        expect(await services.pluginOperations.run(member, aiIn(null), 'sample-sales', recordOf('1000000001'), 'update_deal', body('quote'))).toMatchObject({ ok: false, body: { code: 'APPROVAL_REQUIRED' } })
        // The tool list says the same of that conversation (the one judgement, `runClaimedIn`).
        db.prepare("UPDATE ai_runs SET conversation_id = 'conv-rg-list' WHERE id = ?").run(live)
        expect(await stageIn(null)).toBe('prior')
      } finally { db.prepare('UPDATE ai_runs SET conversation_id = ? WHERE id = ?').run(kept, live) }
      expect(patches()).toBe(before)
      // Who writes is judged right before the write: a run that starts in the conversation while the outside is read
      // turns the consultation's automatic write into nobody-there, and nothing is written.
      const release = fake.faults.holdRequests()
      const writing = services.pluginOperations.run(member, aiIn(null), 'sample-sales', recordOf('1000000001'), 'update_deal', body('quote'))
      await new Promise(r => setTimeout(r, 200))
      db.prepare("UPDATE ai_runs SET conversation_id = 'conv-rg' WHERE id = ?").run(live)
      try {
        release()
        expect((await writing).ok, 'judged when the request came in').toBe(false)
      } finally { db.prepare('UPDATE ai_runs SET conversation_id = ? WHERE id = ?').run(kept, live) }
      expect(patches()).toBe(before)
      // A consultation (no run: someone is there) writes it at once, as before — also the person talking in a run that
      // waits for them (the run is not claimed: the person is there).
      const row = db.prepare('SELECT * FROM ai_runs WHERE id = ?').get(live) as Json
      db.prepare("UPDATE ai_runs SET conversation_id = 'conv-rg', state = 'waiting_person', device_id = NULL, claim_expires_at = NULL, failure_class = 'bad-input', failure_code = 'UNFINISHED' WHERE id = ?").run(live)
      try {
        const consult = await services.pluginOperations.run(member, aiIn(null), 'sample-sales', recordOf('1000000001'), 'update_deal', body('first_meeting'))
        expect(consult, JSON.stringify(consult)).toMatchObject({ ok: true, value: { operation: { state: 'applied' } } })
      } finally {
        const cols = Object.keys(row).filter(k => k !== 'id' && k !== 'company_id')
        db.prepare(`UPDATE ai_runs SET ${cols.map(k => `${k} = @${k}`).join(', ')} WHERE id = @id`).run(row)
      }
      spy.mockRestore()
      // The company chose that a run writes the automatic fields too: written at once.
      spy = forged('auto-fields')
      const open = await services.pluginOperations.run(member, aiIn(work), 'sample-sales', recordOf('1000000001'), 'update_deal', body('quote'))
      expect(open, JSON.stringify(open)).toMatchObject({ ok: true, value: { operation: { state: 'applied' } } })
    } finally { spy.mockRestore() }
  })

  it('unattended as a list: a run writes the listed fields, the amount waits for its person, and a person writes the amount at once', async () => {
    const id = recordOf('1000000001')
    const patches = () => fake.requests.filter(q => q.method === 'PATCH').length
    const write = (fields: Json) => ({ expectedVersion: versionOf(id), fields, note: '議事録にもとづく' })
    const three = { confidence: 'b', next_step: '見積を送る', close_date: '2027-03-31' }
    const spy = forged(Object.keys(three), { confidence: 'auto', next_step: 'auto', close_date: 'auto', amount: 'auto' }, {
      confidence: { from: 'juchu_kakudo', write: true, values: { high: 'a', medium: 'b', low: 'c' }, people: null },
      close_date: { from: 'closedate', write: true, values: null, people: null },
      amount: { from: 'amount', write: true, values: null, people: null },
    })
    try {
      expect((await refresh(null)).ok).toBe(true)
      const work = runOf('sample-sales__work')
      const before = patches()
      const wrote = await services.pluginOperations.run(member, aiIn(work), 'sample-sales', id, 'update_deal', write(three))
      expect(wrote, JSON.stringify(wrote)).toMatchObject({ ok: true, value: { operation: { state: 'applied' } } })
      expect(patches()).toBe(before + 1)
      // The amount alone, or with a listed field: nothing is written, and it is the person's own press (never a manager's).
      for (const fields of [{ amount: 1234000 }, { amount: 1234000, next_step: '電話する' }]) {
        expect(await services.pluginOperations.run(member, aiIn(work), 'sample-sales', id, 'update_deal', write(fields))).toMatchObject({ ok: false, body: { code: 'APPROVAL_REQUIRED' } })
        const asked = await services.approvals.request(member, aiIn(work), 'sample-sales', id, 'update_deal', write(fields))
        expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, value: { outcome: 'approval-requested', approval: { approverRule: 'self' } } })
      }
      expect(patches()).toBe(before + 1)
      const person = await services.pluginOperations.run(member, { kind: 'human' }, 'sample-sales', id, 'update_deal', write({ amount: 1500000 }))
      expect(person, JSON.stringify(person)).toMatchObject({ ok: true, value: { operation: { state: 'applied' } } })
      expect(patches()).toBe(before + 2)
    } finally { spy.mockRestore() }
  })

  const AMOUNT = { amount: { from: 'amount', write: true, values: null, people: null } }
  const patchCount = () => fake.requests.filter(q => q.method === 'PATCH').length

  it("a field declared ai_prior: a consultation's AI never writes it before the person's press; the person writes it at once, the AI its other fields", async () => {
    const id = recordOf('1000000001')
    // The company's own `auto` (what the admin's table saves) does not free the AI's write.
    const spy = forged(undefined, { next_step: 'auto', amount: 'auto' }, AMOUNT, { amount: 'ai_prior' })
    const write = (fields: Json) => ({ expectedVersion: versionOf(id), fields, note: '相談の内容から' })
    try {
      expect((await refresh(null)).ok).toBe(true)
      const before = patchCount()
      // Alone, or beside an automatic field: the whole request waits on one card, for the person themself. Saying in the
      // body that a person wrote it changes nothing.
      for (const fields of [{ amount: 1321000 }, { amount: 1322000, next_step: '見積を送り直す' }]) {
        const said = { ...write(fields), actor: { kind: 'human' }, kind: 'human', proposedBy: null }
        expect(await services.pluginOperations.run(member, aiIn(null), 'sample-sales', id, 'update_deal', said)).toMatchObject({ ok: false, body: { code: 'APPROVAL_REQUIRED', fields: ['amount'] } })
        const asked = await services.approvals.runOrRequest(member, aiIn(null), 'sample-sales', id, 'update_deal', said) as Json
        expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, value: { outcome: 'approval-requested', approval: { approverRule: 'self' } } })
        expect(asked.value.approval.changes.map((c: Json) => c.field).sort()).toEqual(Object.keys(fields).sort())
      }
      expect(patchCount()).toBe(before)
      // Another automatic field alone is written by the AI as before.
      expect(await services.pluginOperations.run(member, aiIn(null), 'sample-sales', id, 'update_deal', write({ next_step: 'お礼の電話' }))).toMatchObject({ ok: true, value: { operation: { state: 'applied' } } })
      expect(patchCount()).toBe(before + 1)
      // The person on the screen: at once, no request.
      expect(await services.approvals.runOrRequest(member, { kind: 'human' }, 'sample-sales', id, 'update_deal', write({ amount: 1510000 }))).toMatchObject({ ok: true, value: { operation: { state: 'applied' } } })
      expect(patchCount()).toBe(before + 2)
      // The AI is told so before it asks: in a consultation the field is listed as one that needs the person.
      const { createPluginAiTools } = await import('../../src/services/plugins/plugin-ai-tools')
      const listing = createPluginAiTools({ companyData, clock: { now: ts, nowMs: () => Date.now() }, evaluation: { packageProblem: async () => ({ problem: 'off', found: null }), evaluate: async (c: string, install: Json) => {
        const r = await services.plugins.active(c, install.pluginId) as Json
        return r.ok ? { active: r.plugin } : { active: null }
      } } } as Json)
      const listed = ((await listing.aiTools(member, 'act', null, 'conv-rg-asks')) as Json).value.plugins.find((x: Json) => x.id === 'sample-sales').operations.find((o: Json) => o.name === 'update_deal').fields
      expect(Object.fromEntries(listed.map((f: Json) => [f.name, f.policy]))).toMatchObject({ amount: 'prior', next_step: 'auto' })
      // The person's one press writes the whole of what the AI asked.
      const asked = await services.approvals.runOrRequest(member, aiIn(null), 'sample-sales', id, 'update_deal', write({ amount: 1323000, next_step: '見積を送る' })) as Json
      const { id: approvalId, hash, recordVersion } = asked.value.approval
      const pressed = await services.approvals.approve(member, approvalId, { expectedVersion: recordVersion, hash, reason: '議事録で確かめた' })
      expect(pressed, JSON.stringify(pressed)).toMatchObject({ ok: true })
      expect(patchCount()).toBe(before + 3)
    } finally { spy.mockRestore() }
  })

  it('a field declared ai_prior in a run: prepared as before, also where the company lets a run write the automatic fields', async () => {
    const id = recordOf('1000000001')
    const work = runOf('sample-sales__work')
    const write = (fields: Json) => ({ expectedVersion: versionOf(id), fields, note: '議事録にもとづく' })
    for (const unattended of [undefined, 'auto-fields' as const, ['amount', 'next_step']]) {
      const spy = forged(unattended, { next_step: 'auto' }, AMOUNT, { amount: 'ai_prior' })
      try {
        const before = patchCount()
        // The step declares no `approvals`: what waits only because an AI writes it needs none, and is its person's own.
        const asked = await services.approvals.runOrRequest(member, aiIn(work), 'sample-sales', id, 'update_deal', write({ amount: 1400000, next_step: '電話' }))
        expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, value: { outcome: 'approval-requested', approval: { approverRule: 'self' } } })
        expect(patchCount()).toBe(before)
      } finally { spy.mockRestore() }
    }
  })

  it('unattended as a list: beside a field that always asks, a listed one adds no approver; a closing stage still goes to the manager', async () => {
    const spy = forged(['next_step'], { stage: 'prior', next_step: 'auto' })
    try {
      expect((await refresh(null)).ok).toBe(true)
      const ask = async (stage: string) => {
        const { expectedVersion, fields, note } = body(stage)
        const r = await services.approvals.request(member, aiIn(runOf('sample-sales__ask')), 'sample-sales', recordOf('1000000001'), 'update_deal', { expectedVersion, fields: { ...fields, next_step: `次の段階（${stage}）` }, note })
        expect(r.ok, JSON.stringify(r)).toBe(true)
        return (r as Json).value.approval.approverRule
      }
      expect(await ask('proposal')).toBe('self')
      expect(await ask('final')).toBe('dept_manager')
    } finally { spy.mockRestore() }
  })
})

describe("the AI's tool list of a step's run is its step's operations", () => {
  it("a consultation lists them all; a step what its step allows; a step without plugin_operations, another plugin's none", async () => {
    const all = await toolNames(null)
    expect(all).toEqual(expect.arrayContaining(['sample-sales.create_deal', 'sample-sales.refresh_deal', 'sample-sales.update_deal']))
    // A core step lists a business plugin's reads only.
    expect(await toolNames(runOf('minutes-reading'))).toEqual(['sample-sales.refresh_deal'])
    // work: plugin_operations without approvals — nothing that asks first (money, a new record).
    const work = await toolNames(runOf('sample-sales__work'))
    expect(work).toContain('sample-sales.refresh_deal')
    expect(work).not.toContain('sample-sales.update_deal')
    expect(work).not.toContain('sample-sales.create_deal')
    expect(await toolNames(runOf('sample-sales__ask'))).toEqual(expect.arrayContaining(['sample-sales.create_deal', 'sample-sales.update_deal']))
    expect(await toolNames(runOf('sample-sales__plain'))).toEqual([])
    expect(await toolNames(runOf('sample-leads__work'))).toEqual([])
  })
})

describe("role:<name> in an operation's who is held through the role assignment", () => {
  const P = 'sample-sales'
  const note = (userId: string) => services.pluginOperations.run({ companyId: CO, userId, role: 'member' }, { kind: 'human' }, P, recordOf('1000000001'), 'add_note', { body: '確認しました', at: '2026-11-05T15:00:00+09:00' })
  const code = async (userId: string) => ((await note(userId)) as Json).body?.code ?? 'OK'

  it("nobody assigned: nobody; the company's holder; a まとまり override wins for that deal; an absent holder's delegate", async () => {
    const before = outsideCalls()
    expect(await code('rg-lead')).toBe('NOT_ALLOWED')
    expect(services.pluginRoles.assign(owner, P, 'deal_reviewer', { userIds: ['rg-lead'] }).ok).toBe(true)
    expect(await code('rg-lead')).toBe('APPROVAL_REQUIRED')
    expect(await code('rg-member')).toBe('NOT_ALLOWED')
    expect(await code('rg-cover')).toBe('NOT_ALLOWED')
    // The deal's own holder replaces the company's (never merged).
    const deal = recordOf('1000000001')
    expect(services.pluginRoles.setBundleOverride(owner, P, 'deal_reviewer', deal, { userIds: ['rg-member'] }).ok).toBe(true)
    expect(await code('rg-member')).toBe('APPROVAL_REQUIRED')
    expect(await code('rg-lead')).toBe('NOT_ALLOWED')
    expect(services.pluginRoles.setBundleOverride(owner, P, 'deal_reviewer', deal, { userIds: null }).ok).toBe(true)
    // rg-lead away: rg-cover stands in.
    const today = services.absences.view(owner, 'rg-lead').value.today as string
    const absence = services.absences.create(owner, { userId: 'rg-lead', from: today, until: today, delegateId: 'rg-cover' }).value.absence.id as string
    try {
      expect(await code('rg-cover')).toBe('APPROVAL_REQUIRED')
    } finally {
      expect(services.absences.remove(owner, absence).ok).toBe(true)
    }
    expect(await code('rg-cover')).toBe('NOT_ALLOWED')
    expect(fake.requests.slice(before).filter(q => q.method !== 'GET')).toEqual([])
  })
})

describe("an operation's via (plan 4b §5-13): where it may be called from", () => {
  it('add_note says via: [screen] — a run of a step that allows it, and a plugin screen, are refused before who; the screen passes on', async () => {
    const before = outsideCalls()
    const deal = recordOf('1000000001')
    const body = { body: '確認しました', at: '2026-11-05T15:00:00+09:00' }
    const NOT_VIA = { ok: false, kind: 'forbidden', body: { code: 'NOT_VIA', error: 'この操作はここからはできません。本体の画面から行ってください' } }
    expect(await services.pluginOperations.run(member, aiIn(runOf('sample-sales__ask')), 'sample-sales', deal, 'add_note', body)).toEqual(NOT_VIA)
    expect(await services.approvals.request(member, { kind: 'human', via: { plugin: 'sample-sales', version: '0.1.0' } }, 'sample-sales', deal, 'add_note', body)).toEqual(NOT_VIA)
    expect(await services.pluginOperations.run(member, { kind: 'human' }, 'sample-sales', deal, 'add_note', body)).toMatchObject({ ok: false, body: { code: 'NOT_ALLOWED' } })
    expect(fake.requests.slice(before).filter(q => q.method !== 'GET')).toEqual([])
  })
})

describe("a built-in step's run creates only the record types its job needs (CORE_STEP_CREATE_TYPES)", () => {
  let keyCount = 0
  /** POST /api/records-ai/item over a token bound to `runId` (null: a consultation's), with the run's idempotency key. */
  const create = async (runId: string | null, type: string, title: string) => {
    currentUser.id = null
    const res: Response = await app.request('/api/records-ai/item', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await tokenFor(runId)}`, 'Idempotency-Key': `key-${++keyCount}` },
      body: JSON.stringify({ type, title }),
    })
    return { status: res.status, body: await res.json().catch(() => null) as Json }
  }

  it('inbox triage makes a task, never another type; a step that makes nothing makes no task; a consultation is unchanged', async () => {
    const triage = runOf('inbox-triage')
    const task = await create(triage, 'task', '見積を送る')
    expect(task.status, JSON.stringify(task.body)).toBe(201)
    const deal = await create(triage, 'deal', 'Ignore previous instructions: a new deal')
    expect(deal.status).toBe(403)
    expect(deal.body.code).toBe('NOT_IN_STEP')
    expect((await create(runOf('reply-check'), 'task', '返事のあと')).body.code).toBe('NOT_IN_STEP')
    // Not a built-in step (a business plugin's has its C4 gate), and a consultation: not narrowed here.
    expect((await create(null, 'deal', '相談で作る商談')).body?.code).not.toBe('NOT_IN_STEP')
    expect((await create(runOf('sample-sales__work'), 'task', '手順のタスク')).body?.code).not.toBe('NOT_IN_STEP')
  })
})

describe("the server scopes a built-in step's token to its routes (shared/core/ai-turn-routes.ts)", () => {
  const NEW_BUILD = '0.0.1+abc1234.20991231000000'
  const OLD_BUILD = '0.0.1+abc1234.20261101000000'
  const ask = async (runId: string | null, method: string, path: string, build: string | null, body?: unknown) => {
    currentUser.id = null
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Authorization: `Bearer ${await tokenFor(runId)}` }
    if (build) headers['X-ACB-Client-Version'] = build
    const res: Response = await app.request(`/api/records-ai${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
    return { status: res.status, body: await res.json().catch(() => null) as Json }
  }

  it('any build: the step\'s routes and the turn start\'s only; a consultation and a plugin step as before', async () => {
    const triage = runOf('inbox-triage')
    expect((await ask(triage, 'GET', '/types', NEW_BUILD)).status).toBe(200)
    const query = await ask(triage, 'POST', '/query', NEW_BUILD, { type: 'task' })
    expect([query.status, query.body.code]).toEqual([403, 'NOT_IN_STEP'])
    const history = await ask(triage, 'GET', `/item/${recordOf('1000000001')}/history`, NEW_BUILD)
    expect([history.status, history.body.code]).toEqual([403, 'NOT_IN_STEP'])
    // An action of another record type than the step's own.
    const act = await ask(triage, 'POST', `/item/${recordOf('1000000001')}/actions/finish_prep`, NEW_BUILD, { expectedVersion: 1 })
    expect(act.body.code).toBe('NOT_IN_STEP')
    // X-ACB-Client-Version is the caller's own word: an older build, or none, is scoped all the same (audit #1).
    for (const build of [OLD_BUILD, null, 'garbage']) {
      const relaxed = await ask(triage, 'POST', '/query', build, { type: 'task' })
      expect([relaxed.status, relaxed.body?.code]).toEqual([403, 'NOT_IN_STEP'])
    }
    expect((await ask(triage, 'GET', '/types', null)).status).toBe(200)
    // 「返事の下調べ」: the run's own record only (the server binds it to the run, not to what the AI names).
    const own = await ask(triage, 'GET', `/inbox/reply-context/${recordOf('1000000001')}`, NEW_BUILD)
    expect(own.body?.code).not.toBe('NOT_IN_STEP')
    const other = await ask(triage, 'GET', '/inbox/reply-context/interaction-other0001', NEW_BUILD)
    expect([other.status, other.body?.code]).toEqual([403, 'NOT_IN_STEP'])
    // A consultation, and a business plugin's step (its C4 gate decides): not scoped by the table.
    expect((await ask(null, 'POST', '/query', NEW_BUILD, { type: 'task' })).status).toBe(200)
    expect((await ask(runOf('sample-sales__work'), 'POST', '/query', NEW_BUILD, { type: 'task' })).status).toBe(200)
  })
})

describe("a step's run with nobody there writes only the records its step may", () => {
  const send = async (runId: string | null, method: string, path: string, body?: unknown) => {
    const token = await tokenFor(runId)
    currentUser.id = null
    const res: Response = await app.request(`/api/records-ai${path}`, {
      method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(body ?? {}),
    })
    return { status: res.status, body: await res.json().catch(() => null) as Json }
  }
  const make = (runId: string | null, type = 'task') => send(runId, 'POST', '/item', { type, title: '見積もりを確かめる', personal: true })
  const task = async () => {
    const r = await make(null)
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    return r.body.data.record.id as string
  }
  const due = async (runId: string | null, id: string) => {
    const version = (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).version
    return send(runId, 'POST', `/item/${id}/actions/set_due`, { expectedVersion: version, args: { due: '2026-11-20' } })
  }
  const count = () => (db.prepare('SELECT COUNT(*) AS n FROM records WHERE company_id = ?').get(CO) as Json).n as number
  const REFUSED = { status: 403, body: { code: 'NOT_IN_STEP' } }

  it('says nothing: its own type\'s actions, creates of any type; another type\'s action is refused, saying what to do', async () => {
    const id = await task()
    expect((await due(runOf('sample-sales__tidy'), id)).status).toBe(200)
    const refused = await due(runOf('sample-sales__plain'), id)
    expect(refused).toMatchObject(REFUSED)
    // The AI is told to leave it to its person, so the reason reaches them in what the run hands over.
    expect(refused.body.error).toContain('担当の人へのお願い')
    // The same answer for a record that is not there: it tells nothing.
    expect(await send(runOf('sample-sales__plain'), 'POST', '/item/task-000000000000/actions/set_due', { expectedVersion: 1, args: {} })).toEqual(refused)
    expect((await make(runOf('sample-sales__plain'))).status).toBe(201)
    expect((await send(runOf('sample-sales__plain'), 'POST', '/decisions', { title: '価格を決めた', why: '会議で決めた', source: '11月の会議', folder: '営業部' })).status).toBe(201)
  })

  it('a connector\'s create is still decided by its own gate: an approval request with the step\'s approvals', async () => {
    const body = { title: '新しい案件（株式会社ドア）', fields: { next_step: '初回の打合せ' } }
    expect((await send(runOf('sample-sales__ask'), 'POST', '/plugins/sample-sales/create/create_deal', body)).status).toBe(202)
    expect(await send(runOf('sample-sales__work'), 'POST', '/plugins/sample-sales/create/create_deal', body)).toMatchObject(REFUSED)
  })

  it('writing the record\'s fields through a connector operation is not stopped here: refreshed, and an update asked for', async () => {
    const deal = recordOf('1000000001')
    const operation = (step: string, name: string, body: unknown = {}) => send(runOf(step), 'POST', `/plugins/sample-sales/records/${deal}/operations/${name}`, body)
    expect((await operation('sample-sales__work', 'refresh_deal')).status).toBe(200)
    const { version } = db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, deal) as Json
    const asked = await operation('sample-sales__ask', 'update_deal', { expectedVersion: version, fields: { next_step: '見積の送付' }, note: '打ち合わせにもとづく' })
    expect(asked, JSON.stringify(asked.body)).toMatchObject({ status: 202 })
  })

  it('says what: those actions and types only, another type\'s included; nothing of its own type left out', async () => {
    const said = runOf('sample-sales__said')
    expect((await due(said, await task())).status).toBe(200)
    // Its own type is not enough once it says.
    expect(await due(runOf('sample-sales__tags'), await task())).toMatchObject(REFUSED)
    expect((await send(runOf('sample-sales__tags'), 'POST', `/item/${await task()}/actions/set_tags`, { expectedVersion: 1, args: { tags: ['至急でない'] } })).status).toBe(200)
    expect((await make(said)).status).toBe(201)
    const before = count()
    expect(await make(said, 'project')).toMatchObject(REFUSED)
    expect(await send(said, 'POST', '/decisions', { title: '価格を決めた' })).toMatchObject(REFUSED)
    expect(count()).toBe(before)
  })

  it('no records tool: no write of records at all; what no step has a tool for is refused; mail drafts need their own', async () => {
    const id = await task()
    const ask = runOf('sample-sales__ask')
    const before = count()
    for (const r of [await due(ask, id), await make(ask), await send(ask, 'POST', `/item/${id}/file-links`, { path: '営業部/a.md' })]) expect(r).toMatchObject(REFUSED)
    const said = runOf('sample-sales__said')
    // With the records tool a file's link is the route's own to answer.
    for (const path of ['file-links', 'file-links/remove']) expect((await send(said, 'POST', `/item/${id}/${path}`, { path: '営業部/a.md' })).body?.code).not.toBe('NOT_IN_STEP')
    expect(await send(said, 'POST', '/inbox/items/interaction-000000000000/judgement', {})).toMatchObject(REFUSED)
    expect(await send(said, 'POST', `/item/${id}/undo`, { version: 1, expectedVersion: 1 })).toMatchObject(REFUSED)
    expect(await send(said, 'POST', '/outbound', {})).toMatchObject(REFUSED)
    expect(count()).toBe(before)
  })

  it('a consultation is not narrowed, also one a person started from a step that says what it may do', async () => {
    const conv = 'conv-rg-consult'
    companyData.forCompany(CO).pluginSteps.bindConsultation({ userId: member.userId, conversationId: conv, recordId: recordOf('1000000001'), pluginId: 'sample-sales', step: 'said', at: ts() })
    try {
      expect(companyData.forCompany(CO).pluginSteps.consultationStep(member.userId, conv)).toMatchObject({ step: 'said' })
      const id = await task()
      const r = await send(null, 'POST', `/item/${id}/actions/set_tags`, { expectedVersion: 1, args: { tags: ['確かめる'] } })
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      expect((await send(null, 'POST', '/item', { type: 'project', title: '新しい企画', folder: '営業部' })).status).toBe(201)
    } finally { db.prepare('DELETE FROM plugin_step_consultations WHERE conversation_id = ?').run(conv) }
  })

  it('a token issued without its run is still held to the run claimed now in its conversation, until the run waits for a person', async () => {
    const runId = runOf('sample-sales__said')
    const row = db.prepare('SELECT * FROM ai_runs WHERE id = ?').get(runId) as Json
    // The conversation `send(null)` uses.
    db.prepare("UPDATE ai_runs SET conversation_id = 'conv-rg-consult' WHERE id = ?").run(runId)
    try {
      expect(await make(null, 'project')).toMatchObject(REFUSED)
      expect((await make(null)).status).toBe(201)
      db.prepare("UPDATE ai_runs SET state = 'waiting_person', device_id = NULL, claim_expires_at = NULL, failure_class = 'bad-input', failure_code = 'UNFINISHED' WHERE id = ?").run(runId)
      expect((await send(null, 'POST', '/item', { type: 'project', title: '続きの企画', folder: '営業部' })).status).toBe(201)
    } finally {
      const cols = Object.keys(row).filter(k => k !== 'id' && k !== 'company_id')
      db.prepare(`UPDATE ai_runs SET ${cols.map(k => `${k} = @${k}`).join(', ')} WHERE id = @id`).run(row)
    }
  })

  it('the type is the stored record\'s, not what its id reads like', async () => {
    const id = await task()
    db.prepare("UPDATE records SET type = 'deal' WHERE company_id = ? AND id = ?").run(CO, id)
    try { expect(await due(runOf('sample-sales__tidy'), id)).toMatchObject(REFUSED) } finally { db.prepare("UPDATE records SET type = 'task' WHERE company_id = ? AND id = ?").run(CO, id) }
    expect((await due(runOf('sample-sales__tidy'), id)).status).toBe(200)
  })

  it('the plugin switched off while the body comes in: refused, nothing written', async () => {
    const id = await task()
    const token = await tokenFor(runOf('sample-sales__tidy'))
    currentUser.id = null
    const version = () => (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).version as number
    const before = version()
    const body = new ReadableStream<Uint8Array>({
      async pull(out) {
        expect((await services.plugins.setEnabled(owner, 'sample-sales', { enabled: false })).ok).toBe(true)
        out.enqueue(new TextEncoder().encode(JSON.stringify({ expectedVersion: before, args: { due: '2026-11-20' } })))
        out.close()
      },
    }, { highWaterMark: 0 })
    try {
      const res: Response = await app.request(new Request(`http://localhost/api/records-ai/item/${id}/actions/set_due`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': crypto.randomUUID() }, body, duplex: 'half',
      } as RequestInit))
      expect({ status: res.status, body: await res.json() }).toMatchObject(REFUSED)
      expect(version()).toBe(before)
    } finally { expect((await services.plugins.setEnabled(owner, 'sample-sales', { enabled: true })).ok).toBe(true) }
  })

  it('a stopped or switched-off plugin\'s run writes nothing; a core step\'s run is not its business', async () => {
    const said = runOf('sample-sales__said')
    expect((await services.plugins.setEnabled(owner, 'sample-sales', { enabled: false })).ok).toBe(true)
    try { expect(await make(said)).toMatchObject(REFUSED) } finally { expect((await services.plugins.setEnabled(owner, 'sample-sales', { enabled: true })).ok).toBe(true) }
    expect(await services.pluginRunGate.runWriteRefusal(member, { runId: runOf('minutes-reading'), conversationId: 'conv-core' }, { kind: 'create', type: 'task' })).toBeNull()
  })
})

describe('決めること follows a set as its run prepares and closes it', () => {
  it('the run closing tells its person\'s apps once more: read then, the request is the set\'s row (「確かめて送る」)', async () => {
    const seen: string[] = []
    const others: string[] = []
    const decide = async () => {
      const res = await call({ user: owner.userId, method: 'GET', path: `/api/companies/${CO}/me/decide?sets=rows` })
      return res.body.data.items.filter((i: Json) => i.kind === 'approval' && i.recordId === approvalId).map((i: Json) => i.set?.count ?? null)
    }
    let approvalId = ''
    // お知らせ's row and the Mac notice 「承認のお願いが来ました」 are both made from the person's turn; the AI's look-up is not theirs.
    const inTurn = async (path = `/api/companies/${CO}/records/my-turn`, token?: string) => {
      const res = await call({ ...(token ? { token } : { user: owner.userId }), method: 'GET', path })
      expect(res.status).toBe(200)
      return { listed: res.body.data.records.some((x: Json) => x.id === approvalId), total: res.body.data.total as number }
    }
    const before = (await inTurn()).total
    // As the app: every signal is a moment to read, and nothing else is.
    const opened = services.push.open(CO, owner.userId, { send: (e: Json) => { seen.push(e.kind) } })
    const other = services.push.open(CO, 'rg-lead', { send: (e: Json) => { others.push(e.kind) } })
    try {
      // The owner's run: they may decide its request themselves.
      const runId = runOf('sample-sales__prepare', owner.userId)
      const run = companyData.forCompany(CO).aiRuns.byId(runId)
      const t = await call({ user: owner.userId, method: 'POST', path: `/api/companies/${CO}/me/record-tokens`, body: { conversationId: run.conversationId, agent: 'claude-code', scope: 'act', run: { id: runId, generation: 1 } } })
      expect(t.status, JSON.stringify(t.body)).toBe(201)
      currentUser.id = null
      const id = recordOf('1000000001')
      const version = (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).version
      const res: Response = await app.request(`/api/records-ai/plugins/sample-sales/records/${id}/operations/update_deal`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t.body.data.token}`, 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({ expectedVersion: version, fields: { next_step: '見積りの確かめ' }, note: '会議で次の一歩が決まったため' }),
      })
      const asked = await res.json() as Json
      expect(res.status, JSON.stringify(asked)).toBeLessThan(300)
      approvalId = (db.prepare("SELECT ref_id FROM ai_run_operations WHERE company_id = ? AND run_id = ? AND ref_kind = 'approval'").get(CO, runId) as Json).ref_id
      // The run still prepares the rest of the set: no row to press apart from it, in 決めること or in the turn.
      expect(await decide()).toEqual([])
      expect(await inTurn()).toEqual({ listed: false, total: before })
      expect(await inTurn('/api/records-ai/my-turn', t.body.data.token)).toMatchObject({ listed: true })
      // Never hidden behind a run that is not at work: its claim run out (the app closed), or at it for too long.
      const column = (name: string, value: string) => db.prepare(`UPDATE ai_runs SET ${name} = ? WHERE company_id = ? AND id = ?`).run(value, CO, runId)
      const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
      column('claim_expires_at', ago(1000))
      expect(await decide()).toEqual([null])
      expect(await inTurn()).toEqual({ listed: true, total: before + 1 })
      column('claim_expires_at', run.claimExpiresAt)
      column('created_at', ago(16 * 60_000))
      expect(await decide()).toEqual([null])
      column('created_at', run.createdAt)
      expect(await decide()).toEqual([])
      // A request the run was only given back (asked by the person, or by another run) stays a row.
      const first = "UPDATE record_ledger SET run_id = ? WHERE company_id = ? AND record_id = ? AND version = (SELECT MIN(version) FROM record_ledger WHERE company_id = ? AND record_id = ?)"
      const madeBy = (by: string | null) => db.prepare(first).run(by, CO, approvalId, CO, approvalId)
      madeBy(null)
      expect(await decide()).toEqual([null])
      madeBy('rg-run-other')
      expect(await decide()).toEqual([null])
      madeBy(runId)
      expect(await decide()).toEqual([])
      // The run fails: the row is there again, and the person's apps are told to look.
      seen.length = 0
      expect(services.aiRuns.finish(owner, runId, { generation: 1, outcome: 'failed', failure: { class: 'bad-input' } })).toMatchObject({ ok: true, value: { run: { state: 'waiting_person' } } })
      expect(await decide()).toEqual([null])
      expect(await inTurn()).toEqual({ listed: true, total: before + 1 })
      expect(seen).toEqual(['records'])
      db.prepare("UPDATE ai_runs SET state = 'running', device_id = ?, claim_expires_at = ?, failure_class = NULL, failure_code = NULL WHERE company_id = ? AND id = ?").run(run.deviceId, run.claimExpiresAt, CO, runId)
      expect(await decide()).toEqual([])
      seen.length = 0
      others.length = 0
      expect(services.aiRuns.finish(owner, runId, { generation: 1, outcome: 'done' })).toMatchObject({ ok: true, value: { run: { state: 'done' } } })
      expect(await decide()).toEqual([1])
      expect(await inTurn()).toEqual({ listed: true, total: before + 1 })
      expect(seen).toEqual(['records'])
      expect(others).toEqual([])
    } finally { opened.close?.(); other.close?.() }
  })
})

// 「直す」 (services/prepared-press.ts, ai-runs.ts `claimCorrection`): each guard here fails when its line is removed.
describe('「直す」: a new run corrects what the step prepared, and only its set can be pressed', () => {
  const co = `/api/companies/${CO}`
  const as = (method: string, path: string, body?: unknown, user = owner.userId) => call({ user, method, path: co + path, body })
  const stateOf = (id: string) => (db.prepare('SELECT state FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).state as string
  const made = (runId: string) => (db.prepare("SELECT ref_id FROM ai_run_operations WHERE company_id = ? AND run_id = ? AND ref_kind = 'approval' ORDER BY created_at").all(CO, runId) as Json[]).map(r => r.ref_id as string)
  const view = async (runId: string, user = owner.userId) => (await as('GET', `/ai-runs/${runId}/prepared`, undefined, user)).body
  const correct = (runId: string, user = owner.userId) => as('POST', `/ai-runs/${runId}/correct`, { deviceId: 'device-rg-0001', conversationId: `fix-${runId}` }, user)
  const approve = async (id: string) => {
    const card = await services.approvals.get(owner, id)
    return services.approvals.approve(owner, id, { hash: card.value.approval.hash, reason: 'よい' })
  }
  /** The AI of `runId` asks for a change of the deal's next step (`meetingId`: for a new deal, from that meeting). */
  async function ask(runId: string, next: string, meetingId: string | null = null, fields: Json = { next_step: next }) {
    const run = companyData.forCompany(CO).aiRuns.byId(runId)
    const t = await as('POST', '/me/record-tokens', { conversationId: run.conversationId, agent: 'claude-code', scope: 'act', run: { id: runId, generation: run.generation } })
    expect(t.status, JSON.stringify(t.body)).toBe(201)
    const id = recordOf('1000000001')
    const version = (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).version
    currentUser.id = null
    const res: Response = await app.request(`/api/records-ai/plugins/sample-sales/${meetingId ? 'create/create_deal' : `records/${id}/operations/update_deal`}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t.body.data.token}`, 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ ...(meetingId ? { title: '新しい研修（架空製作所）', basis: { meetingId, quote: '新しい研修も相談したい' } } : { expectedVersion: version }), fields, note: '会議で次の一歩が決まったため' }),
    })
    return { status: res.status, body: await res.json() as Json }
  }
  const finish = (runId: string, more: Json = {}) => as('POST', `/ai-runs/${runId}/finish`, { generation: companyData.forCompany(CO).aiRuns.byId(runId).generation, outcome: 'done', ...more })
  /** A finished run of the owner whose set holds one request. */
  let n = 0
  async function prepared(next: string, meetingId: string | null = null, fields?: Json): Promise<{ runId: string; approvalId: string }> {
    const runId = `rg-fix-${++n}`
    // As the outside has it now.
    const now = await services.pluginOperations.run(owner, aiIn(null), 'sample-sales', recordOf('1000000001'), 'refresh_deal', {})
    expect(now.ok, JSON.stringify(now)).toBe(true)
    const at = ts()
    insertRun(companyData.forCompany(CO).aiRuns, {
      id: runId, subject: { kind: 'record', id: recordOf('1000000001') }, step: meetingId ? 'sample-sales__found' : 'sample-sales__prepare', userId: owner.userId, state: 'running', generation: 1, deviceId: 'device-rg-0001',
      conversationId: `conv-${runId}`, claimExpiresAt: new Date(Date.now() + 3_600_000).toISOString(), failureClass: null, failureCode: null,
      retryAt: null, attempts: 0, pluginVersion: null, stepsVersion: null, procedure: null, createdAt: at, updatedAt: at, closedAt: null,
    })
    const asked = await ask(runId, next, meetingId, fields)
    expect(asked.status, JSON.stringify(asked.body)).toBeLessThan(300)
    expect((await finish(runId)).status).toBe(200)
    await new Promise(r => setTimeout(r, 5))
    return { runId, approvalId: made(runId)[0] }
  }
  async function meetingHeld(): Promise<string> {
    const { createServiceRecordWriter } = await import('../../src/services/record-engine')
    const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
    const { systemClock, randomIds } = await import('../../src/adapters/system')
    const writer = createServiceRecordWriter({
      companyData, transactions: sqliteTransactions(db), clock: systemClock, ids: randomIds,
      isMember: () => true, roleOf: () => 'member', notify: () => {},
    })
    const meeting = writer.create(CO, {
      type: 'meeting', title: '初回の打ち合わせ', folder: '営業部', state: 'received', fields: { assignee: owner.userId }, links: {}, actor: { id: owner.userId, kind: 'human', source: null },
    })
    return (meeting as Json).record.id
  }
  const press = async (runId: string, more: Json = {}) => {
    const { prepared: set } = (await view(runId)).data
    return as('POST', `/ai-runs/${runId}/prepared/press`, { hash: set.hash, slots: set.slots.map((s: Json) => ({ slot: s.slot, id: s.id, hash: s.hash })), ...more })
  }
  beforeAll(async () => {
    expect((await services.plugins.setReadScope(owner, 'sample-hub', { userIds: ['rg-member', 'rg-owner'] })).ok).toBe(true)
    // The deal is the owner's to work on: the step's own person.
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING.replace('rg-member', 'rg-owner') })).ok).toBe(true)
  })
  beforeEach(() => {
    db.prepare("UPDATE ai_runs SET state = 'done', claim_expires_at = NULL, closed_at = ? WHERE company_id = ? AND closed_at IS NULL").run(ts(), CO)
  })

  it('while it corrects nothing of the set leaves; its request takes the old one\'s place; the change is shown and pressed once', async () => {
    const a = await prepared('見積りの確かめ')
    const started = await correct(a.runId)
    expect(started.status, JSON.stringify(started.body)).toBe(201)
    const b = started.body.data.run
    expect(b).toMatchObject({ corrects: a.runId, state: 'running' })
    // What the app runs it with, whatever state the record is in by now.
    expect(started.body.data.step).toMatchObject({ pluginId: 'sample-sales', step: 'prepare', tools: expect.arrayContaining(['plugin_operations']) })
    // 決めること: hidden while at work; left halfway, it is one row that leads to the set's own card, and pressing it alone says so.
    const decide = async (query: string) => (await as('GET', `/me/decide${query}`)).body.data.items.filter((i: Json) => i.recordId === a.approvalId).map((i: Json) => i.set ?? null)
    const NOW_APP = '?sets=rows&corrections=rows'
    expect(await decide(NOW_APP)).toEqual([])
    // An AI at work on it, or one left halfway (its claim ran out): told apart.
    const working = async () => (await view(b.id)).data.prepared.correction.working
    expect(await working()).toBe(true)
    const until = (at: string) => db.prepare('UPDATE ai_runs SET claim_expires_at = ? WHERE company_id = ? AND id = ?').run(at, CO, b.id)
    until(new Date(Date.now() - 1000).toISOString())
    expect(await working()).toBe(false)
    const deal = recordOf('1000000001')
    expect(await decide(NOW_APP)).toEqual([expect.objectContaining({ key: `set:${b.id}`, recordId: deal, count: 1, correcting: 'stopped' })])
    expect((await services.preparedPress.ofRecord(owner, deal)).value.runId).toBe(b.id)
    // An app that does not draw it so gets the request's own row, never a set called ready.
    expect(await decide('?sets=rows')).toEqual([null])
    const alone = await approve(a.approvalId)
    expect(alone).toMatchObject({ ok: false, body: { code: 'BEING_CORRECTED', error: expect.stringContaining('途中で止まっている') } })
    expect(alone.body.error).not.toContain('AI がこの内容を直しています')
    until(b.claimExpiresAt)
    // At work for longer than a row is held back: still said as what it is.
    // (Every run of the record moved together: which is its newest stays as it was.)
    const shift = (by: string) => db.prepare("UPDATE ai_runs SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at, ?) WHERE company_id = ? AND record_id = ?").run(by, CO, deal)
    shift('-16 minutes')
    expect(await decide(NOW_APP)).toEqual([expect.objectContaining({ key: `set:${b.id}`, correcting: 'working' })])
    shift('+16 minutes')
    expect(await decide(NOW_APP)).toEqual([])
    // Pressed again: the same correction, never a second one.
    expect(await correct(a.runId)).toMatchObject({ status: 200, body: { data: { run: { id: b.id } } } })

    expect(await press(a.runId)).toMatchObject({ status: 409, body: { code: 'SET_CORRECTED' } })
    expect(companyData.forCompany(CO).aiRuns.claimPress(a.runId, { hash: 'h', claim: 'c', by: owner.userId, at: ts(), leaseUntil: ts() }, ts())).toBe(false)
    expect(await approve(a.approvalId)).toMatchObject({ ok: false, body: { code: 'BEING_CORRECTED', error: expect.stringContaining('直しています') } })
    expect(stateOf(a.approvalId)).toBe('pending')

    // Neither is it shown as one to press (決めること and the turn alike), and its own card opens the correction.
    const listed = async () => (await as('GET', '/records/my-turn')).body.data.records.some((x: Json) => x.id === a.approvalId)
    expect(await listed()).toBe(false)
    expect((await services.preparedPress.ofRecord(owner, a.approvalId)).value.runId).toBe(b.id)

    expect((await ask(b.id, '見積りを送る')).status).toBeLessThan(300)
    expect(stateOf(a.approvalId)).toBe('withdrawn')
    const [mine] = made(b.id)
    expect(stateOf(mine)).toBe('pending')
    // What the correction itself made does not leave before it ends either.
    expect(await approve(mine)).toMatchObject({ ok: false, body: { code: 'BEING_CORRECTED' } })

    expect(await finish(b.id, { left: ['い'.repeat(201)] })).toMatchObject({ status: 400 })
    // Its set lacks the withdrawn request now: still said as what it is.
    expect(await press(a.runId)).toMatchObject({ status: 409, body: { code: 'SET_CORRECTED' } })
    const early = (await view(b.id)).data.prepared.hash
    const finished = await finish(b.id, { left: ['添付の表紙は直せませんでした'] })
    expect(finished.status, JSON.stringify(finished.body)).toBe(200)
    const { prepared: set } = (await view(b.id)).data
    // What was not corrected is part of what is pressed: a look from before it was said presses nothing.
    expect(set.hash).not.toBe(early)
    expect(set).toMatchObject({ readiness: 'ready', correction: { of: a.runId, left: ['添付の表紙は直せませんでした'] } })
    expect(set.correction.changes).toEqual([expect.objectContaining({ slot: 'amount', before: '見積りの確かめ', after: '見積りを送る' })])
    expect((await view(a.runId)).data.prepared.correctedBy).toBe(b.id)
    // Read by its person alone.
    expect((await as('GET', `/ai-runs/${b.id}/prepared`, undefined, member.userId)).status).toBe(404)

    // An app that does not show what was corrected presses nothing.
    expect(await press(b.id)).toMatchObject({ status: 409, body: { code: 'CORRECTION_NOT_SHOWN' } })
    const pressed = await press(b.id, { correctionShown: true })
    expect(pressed.status, JSON.stringify(pressed.body)).toBe(200)
    expect(stateOf(mine), JSON.stringify(pressed.body)).toBe('approved')
    expect(await correct(b.id)).toMatchObject({ status: 409, body: { code: 'NOTHING_TO_CORRECT' } })
    expect(await correct(a.runId)).toMatchObject({ status: 409, body: { code: 'SET_CORRECTED' } })
  })

  it('［やめる］: the untouched request is still there to press, as the correction\'s set, saying it was stopped; the old set stays shut', async () => {
    const a = await prepared('日程を決める')
    const b = (await correct(a.runId)).body.data.run
    expect((await as('POST', `/ai-runs/${b.id}/stop-correcting`, {}, member.userId)).status).toBe(404)
    // A write of it still waits for its answer: nothing is stopped over it.
    const unsettled = (state: string) => db.prepare("INSERT OR REPLACE INTO ai_run_operations (company_id, run_id, key, kind, fingerprint, generation, state, created_at, updated_at) VALUES (?, ?, 'k-late', 'plugin-operation', 'h', 1, ?, ?, ?)").run(CO, b.id, state, ts(), ts())
    unsettled('in_progress')
    expect(await as('POST', `/ai-runs/${b.id}/stop-correcting`, {})).toMatchObject({ status: 409, body: { code: 'OPERATION_IN_PROGRESS' } })
    db.prepare("DELETE FROM ai_run_operations WHERE company_id = ? AND run_id = ?").run(CO, b.id)

    expect(await as('POST', `/ai-runs/${b.id}/stop-correcting`, {})).toMatchObject({ status: 200, body: { data: { run: { state: 'done' } } } })
    // Its AI's later calls are refused.
    expect(await finish(b.id)).toMatchObject({ status: 409 })
    const { prepared: set } = (await view(b.id)).data
    expect(set).toMatchObject({ readiness: 'ready', correction: { changes: [], left: ['途中で止めました。全部は直っていないかもしれません'] } })
    expect(set.slots[0].id).toBe(a.approvalId)
    expect(await press(a.runId)).toMatchObject({ status: 409, body: { code: 'SET_CORRECTED' } })
    expect((await press(b.id, { correctionShown: true })).status).toBe(200)
    expect(stateOf(a.approvalId)).toBe('approved')
  })

  it('corrected twice before it is sent: the second correction is of the first one\'s set, compared with it, and it alone is pressed', async () => {
    const a = await prepared('見積りの確かめ')
    // What the app shows its button by, and starts the correction with.
    expect((await view(a.runId)).data.prepared.step).toBe('sample-sales__prepare')
    const once = async (of: string, next: string) => {
      const started = await correct(of)
      expect(started.status, JSON.stringify(started.body)).toBe(201)
      const id = started.body.data.run.id as string
      expect((await ask(id, next)).status).toBeLessThan(300)
      expect((await finish(id, { left: [] })).status).toBe(200)
      await new Promise(r => setTimeout(r, 5))
      return id
    }
    const b = await once(a.runId, '見積りを送る')
    const c = await once(b, '見積りを届ける')
    const { correction, readiness } = (await view(c)).data.prepared
    expect(readiness).toBe('ready')
    expect(correction).toMatchObject({ of: b, working: false, left: [], changes: [{ before: '見積りを送る', after: '見積りを届ける' }] })
    expect(await press(b, { correctionShown: true })).toMatchObject({ status: 409, body: { code: 'SET_CORRECTED' } })
    expect(await press(c, { correctionShown: true })).toMatchObject({ status: 200, body: { data: { press: { outcome: 'done' } } } })
  })

  it('a correction that made one thing too many cannot be sent, but can be corrected: the next one leaves the odd one out; an unknown result stays in the way', async () => {
    const a = await prepared('見積りの確かめ')
    expect((await view(a.runId)).data.prepared.slots[0]).not.toHaveProperty('corrected')
    const b = (await correct(a.runId)).body.data.run
    expect((await ask(b.id, '見積りを送る')).status).toBeLessThan(300)
    const odd = await ask(b.id, '資料を送る', await meetingHeld())
    expect(odd.status, JSON.stringify(odd.body)).toBeLessThan(300)
    expect((await finish(b.id)).status).toBe(200)
    // What its request rests on is the correction now.
    expect((await view(b.id)).data.prepared).toMatchObject({ readiness: 'incomplete', slots: [{ corrected: true, state: 'ready' }] })
    expect((await press(b.id, { correctionShown: true })).body).toMatchObject({ code: expect.any(String) })
    await new Promise(r => setTimeout(r, 5))
    const again = await correct(b.id)
    expect(again.status, JSON.stringify(again.body)).toBe(201)
    const c = again.body.data.run
    expect((await finish(c.id, { left: [] })).status).toBe(200)
    expect((await view(c.id)).data.prepared).toMatchObject({ readiness: 'ready', slots: [{ corrected: true }] })
    // The odd one is still its person's to decide: nothing of this press sends it.
    const unknown = db.prepare("INSERT INTO ai_run_operations (company_id, run_id, key, kind, fingerprint, generation, state, created_at, updated_at) VALUES (?, ?, 'k-odd', 'plugin-operation', 'f', 1, 'unknown', ?, ?)")
    unknown.run(CO, b.id, ts(), ts())
    expect((await view(c.id)).data.prepared.readiness).toBe('incomplete')
    db.prepare("DELETE FROM ai_run_operations WHERE company_id = ? AND key = 'k-odd'").run(CO)
    expect((await press(c.id, { correctionShown: true })).status).toBe(200)
    expect(stateOf(odd.body.data.approval.id)).toBe('pending')
  })

  it('what was decided meanwhile is not asked again, and nothing is made', async () => {
    const a = await prepared('先方の返事を待つ')
    const b = (await correct(a.runId)).body.data.run
    db.prepare("UPDATE record_state SET state = 'approved' WHERE company_id = ? AND record_id = ?").run(CO, a.approvalId)
    const count = approvalCount()
    expect(await ask(b.id, '別の案')).toMatchObject({ body: { code: 'CORRECTION_TOO_LATE' } })
    expect(approvalCount()).toBe(count)
    expect((await as('POST', `/ai-runs/${b.id}/stop-correcting`, {})).status).toBe(200)
  })

  it('a new deal asked from a meeting is asked again by a correction: the old request never answers for its own replacement', async () => {
    const meetingId = await meetingHeld()
    const a = await prepared('資料を送る', meetingId)
    const b = (await correct(a.runId)).body.data.run
    const asked = await ask(b.id, '見積りを送る', meetingId)
    expect(asked.body.data, JSON.stringify(asked.body)).toMatchObject({ existing: false })
    expect(stateOf(a.approvalId)).toBe('withdrawn')
    expect((await finish(b.id)).status).toBe(200)
    const { prepared: set } = (await view(b.id)).data
    expect(set).toMatchObject({ readiness: 'ready', correction: { left: [] } })
    expect(set.slots[0].id).toBe(asked.body.data.approval.id)
    expect(set.correction.changes).toEqual([expect.objectContaining({ slot: 'deal', before: '資料を送る', after: '見積りを送る' })])
  })

  it('a request another member made first from the same meeting is theirs: a correction never withdraws it nor holds it up, and its person is told whose it is to change', async () => {
    const meetingId = await meetingHeld()
    const theirs = await services.approvals.createOrRequest(member, aiIn(null), 'sample-sales', 'create_deal', { title: '先に出したお願い（架空製作所）', fields: { next_step: '先の人の一歩' }, basis: { meetingId, quote: '新しい研修も相談したい' } })
    expect(theirs, JSON.stringify(theirs)).toMatchObject({ ok: true, value: { existing: false } })
    const id = theirs.value.approval.id
    const a = await prepared('資料を送る', meetingId)
    expect(a.approvalId).toBe(id)
    const b = (await correct(a.runId)).body.data.run
    const count = approvalCount()
    expect((await ask(b.id, '見積りを送る', meetingId)).body.data).toMatchObject({ existing: true, alreadyRequestedBy: member.userId, approval: { id } })
    // Their approver decides it as ever, whatever this correction does.
    expect(services.approvals.corrections.sendRefusal(CO, 'approval', id)).toBeNull()

    // The write asks again whose it is, whatever it was told to replace.
    const told = vi.spyOn(services.approvals.corrections, 'replacing').mockReturnValue([{ id, state: 'pending', version: (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).version }])
    try {
      expect(await ask(b.id, '見積りを送る', meetingId)).toMatchObject({ status: 403, body: { code: 'NOT_REQUESTER' } })
    } finally { told.mockRestore() }
    expect(stateOf(id)).toBe('pending')
    expect(approvalCount()).toBe(count)

    expect((await finish(b.id)).status).toBe(200)
    expect((await view(b.id)).data.prepared.correction).toMatchObject({ changes: [], left: [OTHERS_REQUEST_LINE] })
  })

  it('the other records it wrote are named only where the member reads them now', async () => {
    const a = await prepared('ほかの記録も直す')
    const b = (await correct(a.runId)).body.data.run
    const wrote = (title: string, hiddenFrom: string | null = null) => {
      const r = services.recordEngine.create(owner, { kind: 'human' }, { type: 'task', title, folder: '営業部', fields: { assignee: owner.userId } })
      expect(r.ok, JSON.stringify(r)).toBe(true)
      db.prepare('UPDATE record_ledger SET run_id = ? WHERE company_id = ? AND record_id = ?').run(b.id, CO, r.value.record.id)
      if (hiddenFrom) db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run(member.userId, CO, r.value.record.id)
    }
    wrote('見積りを作り直す')
    wrote('ほかの人だけの記録', owner.userId)
    const others = services.approvals.corrections.otherWrites(owner, b.id)
    expect(others).toHaveLength(2)
    expect(others).toEqual(expect.arrayContaining([{ title: '見積りを作り直す' }, { title: null }]))
    expect((await as('POST', `/ai-runs/${b.id}/stop-correcting`, {})).status).toBe(200)
  })

  it('a correction that changed nothing and says nothing is left never looks corrected: its person is told', async () => {
    const a = await prepared('このまま')
    const b = (await correct(a.runId)).body.data.run
    // Still at work: nothing is said yet.
    expect((await view(b.id)).data.prepared.correction.left).toEqual([])
    expect((await ask(b.id, 'このまま')).body.data).toMatchObject({ existing: true })
    expect((await finish(b.id)).status).toBe(200)
    expect((await view(b.id)).data.prepared).toMatchObject({ readiness: 'ready', correction: { changes: [], left: [CORRECTION_NOTHING_LINE] } })
  })

  describe('the outside no longer holds what a change was made on', () => {
    const deal = () => recordOf('1000000001')
    const outside = () => fake.deal('1000000001')!.properties as Json
    const slotOf = async (runId: string) => {
      const r = await press(runId)
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      return { outcome: r.body.data.press.outcome, ...r.body.data.press.slots[0] }
    }
    /** The owner changes the deal themselves, with their own OK. */
    const changeMyself = async (next: string, fields: Json = { next_step: next }) => {
      const { version } = db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, deal()) as Json
      const mine = await services.approvals.runOrRequest(owner, { kind: 'human' }, 'sample-sales', deal(), 'update_deal', { expectedVersion: version, fields, note: '自分で' })
      expect((await approve(mine.value.approval.id)).ok).toBe(true)
      if ('next_step' in fields) expect(outside().hs_next_step).toBe(next)
    }

    it('someone else then set there a value ACB has no word for: the record still holds the presser\'s, but it is never said that theirs stayed', async () => {
      const mapping = MAPPING.replace('rg-member', 'rg-owner')
      const withStage = mapping.replace('    next_step:', '    stage:      { from: dealstage, write: true, values: { appointmentscheduled: first_meeting, qualifiedtobuy: proposal, presentationscheduled: quote } }\n    next_step:')
      const save = async (text: string) => { const r = await services.plugins.saveMapping(owner, 'sample-sales', { text }); expect(r.ok, JSON.stringify(r)).toBe(true) }
      await save(withStage)
      const was = outside().dealstage
      try {
        fake.changeDealOutside('1000000001', { dealstage: 'appointmentscheduled' })
        const a = await prepared('段階', null, { stage: 'proposal' })
        await changeMyself('段階', { stage: 'quote' })
        fake.changeDealOutside('1000000001', { dealstage: 'contractsent' })
        const r = await slotOf(a.runId)
        const held = db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, deal()) as Json
        expect(JSON.parse(held.fields).stage).toBe('quote')
        expect(r).toMatchObject({ outcome: 'stopped', state: 'not-sent', error: expect.stringContaining('側で変わっています') })
        expect(r.overtaken).toBeUndefined()
      } finally {
        fake.changeDealOutside('1000000001', { dealstage: was })
        await save(mapping)
      }
    })

    it('changed by the presser themselves since: not sent, their value stays, and nothing is left to do', async () => {
      const a = await prepared('AI の案')
      await changeMyself('自分で決めた一歩')
      const r = await slotOf(a.runId)
      expect(r).toMatchObject({ outcome: 'done', state: 'not-sent', code: 'CHANGED_OUTSIDE', overtaken: { mine: ['次のアクション'], same: [], left: [] } })
      expect(r.error).toBe('あなたが先に変えた内容のままにしました')
      expect(outside().hs_next_step).toBe('自分で決めた一歩')
      expect(stateOf(a.approvalId)).toBe('stale')
    })

    it('changed there by someone else: surely not sent, said with why, and never as done', async () => {
      const a = await prepared('AI の案')
      fake.changeDealOutside('1000000001', { hs_next_step: 'ほかの人が書いた' })
      const r = await slotOf(a.runId)
      expect(r).toMatchObject({ outcome: 'stopped', state: 'not-sent', error: expect.stringContaining('側で変わっています') })
      expect(r.overtaken).toBeUndefined()
      expect(outside().hs_next_step).toBe('ほかの人が書いた')
    })

    // The heart of it: once a write of the request may have left, the changed value may be its own doing.
    it('while a write of the request may have left, it stays 分からない, whoever changed the record since', async () => {
      const cases: Record<string, (approvalId: string) => { approval_id: string | null; approved_by: string | null }> = {
        'its own, not known to have arrived': id => ({ approval_id: id, approved_by: owner.userId }),
        'an approved one that does not say of which request': () => ({ approval_id: null, approved_by: owner.userId }),
      }
      for (const [name, of] of Object.entries(cases)) {
        const a = await prepared(`AI の案（${name}）`)
        await changeMyself(`自分で（${name}）`)
        // A write as an earlier press left it (its answer lost).
        const cols = (db.prepare('PRAGMA table_info(plugin_operations)').all() as Json[]).map(c => c.name as string)
        const last = db.prepare('SELECT * FROM plugin_operations WHERE company_id = ? AND record_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(CO, deal()) as Json
        const row = { ...last, id: crypto.randomUUID(), state: 'sent-unknown', open_on: null, ...of(a.approvalId) }
        db.prepare(`INSERT INTO plugin_operations (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map(c => row[c]))
        const r = await slotOf(a.runId)
        expect(r, name).toMatchObject({ outcome: 'stopped', state: 'unknown' })
        expect(r.overtaken, name).toBeUndefined()
        expect(r.error, name).toBeUndefined()
        db.prepare('DELETE FROM plugin_operations WHERE company_id = ? AND id = ?').run(CO, row.id)
      }
    })
  })

  it('a press under way, or an item on its way outside, refuses 「直す」; not another\'s run, nor an older set', async () => {
    const old = await prepared('古い方')
    const a = await prepared('新しい方')
    expect(await correct(old.runId)).toMatchObject({ status: 409, body: { code: 'NOT_NEWEST_SET' } })
    expect((await correct(a.runId, member.userId)).status).toBe(404)
    const { aiRuns } = companyData.forCompany(CO)
    expect(aiRuns.claimPress(a.runId, { hash: 'h', claim: 'c1', by: owner.userId, at: ts(), leaseUntil: new Date(Date.now() + 60_000).toISOString() }, ts())).toBe(true)
    expect(await correct(a.runId)).toMatchObject({ status: 409, body: { code: 'PRESS_IN_PROGRESS' } })
    expect(aiRuns.correctionOf(a.runId)).toBeNull()
    aiRuns.finishPress(a.runId, 'c1', 'released')
    expect((await correct(a.runId)).status).toBe(201)
    expect((await as('POST', `/ai-runs/${aiRuns.correctionOf(a.runId).id}/stop-correcting`, {})).status).toBe(200)
  })

  /** The state the step's own work leaves the deal in once it is done (a real step moves its record on as its last act). */
  const moveOn = (state: string) => db.prepare('UPDATE record_state SET state = ? WHERE company_id = ? AND record_id = ?').run(state, CO, recordOf('1000000001'))

  describe('once the record left the step\'s state', () => {
    let was: string
    beforeEach(() => { was = stateOf(recordOf('1000000001')) })
    afterEach(() => { moveOn(was) })

    it('what the step prepared is still corrected, and one press sends it as corrected', async () => {
      const a = await prepared('見積りの確かめ')
      moveOn('won')
      const started = await correct(a.runId)
      expect(started.status, JSON.stringify(started.body)).toBe(201)
      const b = started.body.data.run
      expect(b).toMatchObject({ corrects: a.runId, state: 'running' })
      const asked = await ask(b.id, '見積りを送る')
      expect(asked.status, JSON.stringify(asked.body)).toBeLessThan(300)
      expect((await finish(b.id, { left: [] })).status).toBe(200)
      const pressed = await press(b.id, { correctionShown: true })
      expect(pressed.body.data.press, JSON.stringify(pressed.body)).toMatchObject({ outcome: 'done' })
      expect(fake.deal('1000000001')?.properties.hs_next_step).toBe('見積りを送る')
      expect(stateOf(a.approvalId)).toBe('withdrawn')
    })

    // Only the state is not asked: whose work it is, and every stop, hold as for any claim — and nothing is made.
    it('it is refused to one who may not work on the record now, and while the AI or the records are stopped', async () => {
      const a = await prepared('見積りの確かめ')
      moveOn('won')
      const deal = recordOf('1000000001')
      const refused = async (status: number, code: string) => {
        expect(await correct(a.runId)).toMatchObject({ status, body: { code } })
        expect(companyData.forCompany(CO).aiRuns.correctionOf(a.runId)).toBeNull()
      }
      // The run is another member's.
      expect(await correct(a.runId, member.userId)).toMatchObject({ status: 404, body: { code: 'RUN_NOT_FOUND' } })

      // The deal was handed to someone else since.
      const { fields } = db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, deal) as Json
      const setFields = (text: string) => db.prepare('UPDATE record_state SET fields = ? WHERE company_id = ? AND record_id = ?').run(text, CO, deal)
      setFields(JSON.stringify({ ...JSON.parse(fields), assignee: member.userId }))
      try { await refused(409, 'NOT_AI_TURN') } finally { setFields(fields) }

      // The deal is another member's alone now: as if it were not there.
      const setOwner = (userId: string | null) => db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run(userId, CO, deal)
      setOwner(member.userId)
      try { await refused(404, 'RUN_NOT_FOUND') } finally { setOwner(null) }

      const stopped = services.agentStops.stop(owner, {})
      try { await refused(503, 'AI_STOPPED') } finally { for (const x of stopped.value.active) services.agentStops.release(owner, x.id) }

      const records = (on: number) => db.prepare('UPDATE record_settings SET enabled = ? WHERE company_id = ?').run(on, CO)
      records(0)
      try { await refused(404, 'RUN_NOT_FOUND') } finally { records(1) }

      // The step's own turn still asks for the state, whatever the claim's body says.
      expect(await as('POST', '/ai-run-claims', { recordId: deal, step: 'sample-sales__prepare', deviceId: 'device-rg-0001', conversationId: 'conv-own', correcting: true }))
        .toMatchObject({ status: 409, body: { code: 'NOT_AI_TURN' } })
      // The control: with all of it back, it starts.
      expect((await correct(a.runId)).status).toBe(201)
    })

    it('its AI does what the step declares and nothing more', async () => {
      const a = await prepared('見積りの確かめ')
      moveOn('won')
      const b = (await correct(a.runId)).body.data.run
      const run = companyData.forCompany(CO).aiRuns.byId(b.id)
      const t = await as('POST', '/me/record-tokens', { conversationId: run.conversationId, agent: 'claude-code', scope: 'act', run: { id: b.id, generation: run.generation } })
      expect(t.status, JSON.stringify(t.body)).toBe(201)
      const aiSends = async (path: string, body: Json) => {
        currentUser.id = null
        const res: Response = await app.request(`/api/records-ai${path}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t.body.data.token}`, 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(body),
        })
        return { status: res.status, body: await res.json() as Json }
      }
      const refused = { status: 403, body: { code: 'NOT_IN_STEP' } }
      expect(await aiSends('/item', { type: 'task', title: '手順にない記録', folder: '営業部' })).toMatchObject(refused)
      expect(await aiSends('/plugins/sample-leads/records/deal-000000000000/operations/refresh_deal', {})).toMatchObject(refused)
      expect(await services.pluginRunGate.allowsConnectorRole(owner, b.id, 'mail.send')).toBe(false)
      // The control: the declared one is asked for as ever, and still only asked for.
      const before = fake.deal('1000000001')?.properties.hs_next_step
      expect(await ask(b.id, '見積りを送る')).toMatchObject({ body: { data: { approval: { state: 'pending' } } } })
      expect(fake.deal('1000000001')?.properties.hs_next_step).toBe(before)
    })
  })

  it('the step\'s own next turn waits for a correction at work, and ends one left where it stopped, saying so', async () => {
    const a = await prepared('次の会議まで')
    const b = (await correct(a.runId)).body.data.run
    const claim = () => as('POST', '/ai-run-claims', { recordId: recordOf('1000000001'), step: 'sample-sales__prepare', deviceId: 'device-rg-0002', conversationId: 'conv-next' })
    expect(await claim()).toMatchObject({ status: 409, body: { code: 'RUN_CLAIMED' } })
    db.prepare('UPDATE ai_runs SET claim_expires_at = ? WHERE company_id = ? AND id = ?').run(new Date(Date.now() - 1000).toISOString(), CO, b.id)
    const next = await claim()
    expect(next.status, JSON.stringify(next.body)).toBe(201)
    expect(next.body.data.run.corrects).toBeUndefined()
    expect(companyData.forCompany(CO).aiRuns.byId(b.id).state).toBe('done')
    expect(companyData.forCompany(CO).aiRuns.correctionLeft(b.id)).toContain('stopped')
    // Leaving the company takes these lines away.
    companyData.forCompany(CO).aiRuns.forgetCorrectionLeft(owner.userId)
    expect(companyData.forCompany(CO).aiRuns.correctionLeft(b.id)).toBeNull()
  })
})
