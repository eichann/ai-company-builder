/**
 * End-to-end: typed operations against the fake HubSpot (milestone 3 P6,
 * `.claude/rules/plugins.md` "Typed operations"), the way staging runs it —
 * the server's own routes and services, the fake HubSpot listening on
 * 127.0.0.1 behind the practice redirect, a session for people and a record
 * token for their AI.
 *
 * Guards (each mutation-checked):
 * - the AI writes only what its owner may, gives a reason for a decision, and
 *   cannot undo; Codex's read token cannot write;
 * - a request with a prior / off field (stage included) writes nothing at all;
 * - a change already made in HubSpot is brought in and the request refused;
 * - 「変更前の値を書き戻す」 writes the stored raw value (not re-read through a
 *   changed mapping), and only while HubSpot still holds what ACB wrote;
 * - a lost answer is never re-sent; seeing the intended value makes it
 *   `observed`, never undoable; reading back works while the plugin is off;
 * - one open write per outside object, let go only by a reading (the gate
 *   src/services/plugins/plugin-operation-sending.ts);
 * - every stop acts on the next call; someone who cannot read the record
 *   gets the same 404 as for a missing one; notices carry no content.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import type { AddressInfo } from 'net'
import { serve, type ServerType } from '@hono/node-server'
import { createFakeHubSpot, type FakeHubSpot } from '../fakes/hubspot/fake-hubspot'
import { enableSampleSales, PLUGIN_FIXTURES, putSampleHub } from '../helpers/plugin-packages'
import { parseTypeFile } from '../../../shared/core/record-types'
import { withRecordText } from '../helpers/record-text'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { SIMILAR_MAX } from '../../../shared/types/approvals'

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
const KEY = 'pat-fake-NOT-REAL-operations-0123456789'
const CO = 'op-co'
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
people:
  owners:
    "75123001": op-member
    "75123002": op-other
`
const ACK = ['confidence', 'next_step']

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any, services: any, db: any
let fake: FakeHubSpot
let server: ServerType
let kekDir: string, shelfDir: string
const arrival: { on: ((method: string, path: string) => void | Promise<unknown>) | null; answered: ((method: string, path: string, answer: Response) => void | Promise<unknown>) | null } = { on: null, answered: null }
const owner = { companyId: CO, userId: 'op-owner', role: 'owner' }

async function call(opts: { user?: string; token?: string; method: string; path: string; body?: unknown }) {
  currentUser.id = opts.user ?? null
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`
  const res: Response = await app.request(opts.path, { method: opts.method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const P = `/api/companies/${CO}/plugins/sample-sales`
const person = (user: string, method: string, path: string, body?: unknown) => call({ user, method, path: `${P}${path}`, body })
const ai = (token: string, method: string, path: string, body?: unknown) => call({ token, method, path: `/api/records-ai/plugins/sample-sales${path}`, body })

async function tokenFor(user: string, agent = 'claude-code'): Promise<string> {
  const r = await call({ user, method: 'POST', path: `/api/companies/${CO}/me/record-tokens`, body: { conversationId: 'conv-op', agent, scope: 'act' } })
  if (r.status !== 201) throw new Error(JSON.stringify(r.body))
  return r.body.data.token
}
const recordOf = (externalId: string) => (db.prepare("SELECT record_id FROM plugin_external_links WHERE company_id = ? AND external_id = ? AND object = 'deal'").get(CO, externalId) as Json).record_id as string
const versionOf = (recordId: string) => (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, recordId) as Json).version as number
const patches = () => fake.requests.filter(r => r.method === 'PATCH').length
const update = (recordId: string, fields: Record<string, unknown>, note = '商談で前向きな反応があったため（相談の 3 通目）') =>
  ({ expectedVersion: versionOf(recordId), fields, note })

beforeAll(async () => {
  fake = createFakeHubSpot()
  fake.addKey(KEY)
  // Each request as it arrives, before the fake answers it (a race test acts there: arrival.on), and once it is made but not yet back (arrival.answered).
  server = serve({ fetch: async (req: Request, ...rest: unknown[]) => { const at = [req.method, new URL(req.url).pathname] as const
    await arrival.on?.(...at)
    const answer = await (fake.app.fetch as (...a: unknown[]) => Response | Promise<Response>)(req, ...rest)
    const other = await arrival.answered?.(...at, answer)
    return other instanceof Response ? other : answer
  }, port: 0, hostname: '127.0.0.1' })
  await new Promise(r => setTimeout(r, 50))
  const port = (server.address() as AddressInfo).port
  kekDir = makeTempDir('acb-op-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  shelfDir = makeTempDir('acb-op-shelf-')
  putSampleHub(shelfDir)
  // Staging's way: HubSpot's connections go to the fake on this machine (lib/config.ts).
  Object.assign(process.env, {
    BROKER_KEK_FILE: join(kekDir, 'kek'), PLUGINS_DIR: shelfDir, ACB_ALLOW_FAKE_UPSTREAMS: '1', ACB_FAKE_HUBSPOT_URL: `http://127.0.0.1:${port}`,
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const { Hono } = await import('hono')
  app = new Hono()
  app.route('/api/companies/:companyId', (await import('../../src/routes/plugins')).pluginsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/records')).recordsRoute)
  app.route('/api/records-ai', (await import('../../src/routes/records-ai')).recordsAiRoute)
  await services.pluginShelf.load()

  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'op-owner', ts(), ts())
  for (const [u, r] of [['op-owner', 'owner'], ['op-member', 'member'], ['op-other', 'member'], ['op-reader', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts(), ts())
  }
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  ensureCompanyScope(db, CO)
  db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('op-s-sales', ?, '営業部', 'folder', ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'op-r1', 'op-s-sales', 'everyone', NULL, 0, 0, ?)`).run(CO, ts())
  for (const [id, u] of [['op-r2', 'op-member'], ['op-r3', 'op-other']]) {
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'op-s-sales', 'user', ?, 1, 1, ?)`).run(CO, id, u, ts())
  }
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'op-owner')
  const audience = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }
  const key = (await services.keyBroker.create(owner, { service: 'hubspot', displayName: 'HubSpot', secret: KEY, audience })).value.keys[0].id
  await enableSampleSales(services.plugins, owner)
  expect((await services.plugins.install(owner, 'sample-hub', { version: '0.1.0', keyId: key })).ok).toBe(true)
  expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ACK })).ok).toBe(true)
  expect((await services.plugins.setReadScope(owner, 'sample-hub', { userIds: ['op-member'] })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: true })).ok).toBe(true)
  expect((await person('op-owner', 'POST', '/import')).status).toBe(200)
})

afterAll(async () => {
  fake.close()
  await new Promise(r => server.close(() => r(null)))
  rmSync(kekDir, { recursive: true, force: true })
  rmSync(shelfDir, { recursive: true, force: true })
  for (const k of ['BROKER_KEK_FILE', 'PLUGINS_DIR', 'ACB_ALLOW_FAKE_UPSTREAMS', 'ACB_FAKE_HUBSPOT_URL']) delete process.env[k]
})

describe('the AI updates a deal, a person writes the previous value back', () => {
  it('the AI\'s tools come from the running plugin: Claude gets the update with its writable fields, Codex reads only (P7)', async () => {
    const claude = await call({ token: await tokenFor('op-member'), method: 'GET', path: '/api/records-ai/plugins' })
    expect(claude.status).toBe(200)
    const [hub] = claude.body.data.plugins
    expect(hub).toMatchObject({ id: 'sample-sales', label: expect.any(String) })
    const update = hub.operations.find((o: Json) => o.name === 'update_deal')
    expect(update).toMatchObject({ kind: 'update', recordType: 'deal', decision: true })
    // Written fields with their policy (stage only with approval); fields the mapping does not write are not offered.
    expect(update.fields.map((f: Json) => [f.name, f.policy]).sort()).toEqual([['amount', 'prior'], ['confidence', 'auto'], ['next_step', 'auto'], ['stage', 'prior']])
    expect(update.fields.find((f: Json) => f.name === 'confidence').options).toEqual(expect.arrayContaining(['a', 'b', 'c']))
    // How the options are shown (the type's option_labels), so the AI says 「A（高）」 rather than `a`.
    expect(update.fields.find((f: Json) => f.name === 'confidence').optionLabels).toEqual({ a: 'A（高）', b: 'B（中）', c: 'C（低）' })
    // Creates (milestone 4) with their policy: a meeting on the deal, a new deal (always approved).
    expect(hub.operations.map((o: Json) => o.name).sort()).toEqual(['add_note', 'create_deal', 'log_meeting', 'refresh_deal', 'update_deal'])
    expect(hub.operations.find((o: Json) => o.name === 'log_meeting')).toMatchObject({ kind: 'create', recordType: 'deal', policy: 'prior', content: ['title', 'body', 'at', 'outcome'] })
    const create = hub.operations.find((o: Json) => o.name === 'create_deal')
    expect(create).toMatchObject({ kind: 'create', recordType: 'deal', policy: 'prior', createsRecord: true })
    expect(create.fields.map((f: Json) => f.name).sort()).toEqual(['amount', 'confidence', 'next_step', 'stage'])

    const codex = await call({ user: 'op-member', method: 'POST', path: `/api/companies/${CO}/me/record-tokens`, body: { conversationId: 'c', agent: 'codex', scope: 'act' } })
    const read = await call({ token: codex.body.data.token, method: 'GET', path: '/api/records-ai/plugins' })
    expect(read.body.data.plugins[0].operations.map((o: Json) => o.name)).toEqual(['refresh_deal'])

    // Turned off: no tools from the next turn.
    expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: false })).ok).toBe(true)
    expect((await call({ token: await tokenFor('op-member'), method: 'GET', path: '/api/records-ai/plugins' })).body.data.plugins).toEqual([])
    expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: true })).ok).toBe(true)
  })

  it('the AI (its owner is the assignee) updates two auto fields; HubSpot, the record and the ledger follow', async () => {
    const notify = vi.spyOn(services.push, 'notify')
    // The assignee's app is connected (the records signal goes to connected readers only).
    const opened = services.push.open(CO, 'op-member', { send: () => {} })
    const token = await tokenFor('op-member')
    const id = recordOf('1000000001')
    const r = await ai(token, 'POST', `/records/${id}/operations/update_deal`, update(id, { confidence: 'a', next_step: '11/7 デモ' }))
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.data.operation).toMatchObject({ state: 'applied', undoable: true, undoLabel: '変更前の値を書き戻す' })
    expect(r.body.data.operation.undoNotice).toContain('元に戻りません')
    // What the chat's card shows (P7): each field before → after from the ledger, made by the AI.
    expect(r.body.data.operation).toMatchObject({
      actorKind: 'ai', recordTitle: expect.any(String),
      changes: [{ field: 'confidence', before: 'b', after: 'a' }, { field: 'next_step', before: '資料送付', after: '11/7 デモ' }],
      // The card shows the values by their labels.
      valueLabels: { confidence: { a: 'A（高）', b: 'B（中）', c: 'C（低）' } },
    })
    expect(fake.deal('1000000001')!.properties).toMatchObject({ juchu_kakudo: 'high', hs_next_step: '11/7 デモ' })
    const entry = services.recordEngine.history({ companyId: CO, userId: 'op-member', role: 'member' }, id).value.entries.at(-1)
    expect(entry).toMatchObject({
      action: 'sample-sales.update_deal', actorId: 'op-member', actorKind: 'ai', actorSource: 'claude-code', conversationId: 'conv-op',
      isDecision: true, note: '商談で前向きな反応があったため（相談の 3 通目）', decision: { reason: '商談で前向きな反応があったため（相談の 3 通目）' },
      changes: [{ field: 'confidence', before: 'b', after: 'a' }, { field: 'next_step', before: '資料送付', after: '11/7 デモ' }],
      receipt: { kind: 'written', operationId: r.body.data.operation.id, accountId: '90000001' },
    })
    // The signal reaches the connected reader (the assignee), and says only that something changed.
    expect(notify).toHaveBeenCalled()
    for (const [, users, signal] of notify.mock.calls) {
      expect(users).toEqual(['op-member'])
      expect(Object.keys(signal as object).sort()).toEqual(['kind', 'version'])
    }
    notify.mockRestore()
    if (opened.ok) opened.close()

    // The AI cannot write the previous value back (people do); its owner can.
    expect((await ai(token, 'POST', `/operations/${r.body.data.operation.id}/undo`)).status).toBe(404)
    const before = patches()
    // The card's button: the person's session, with the consultation as informational provenance.
    const back = await person('op-member', 'POST', `/operations/${r.body.data.operation.id}/undo`, { conversationId: 'conv-card' })
    expect(back.status).toBe(200)
    expect(back.body.data.operation).toMatchObject({ actorKind: 'human', changes: [{ field: 'confidence', before: 'a', after: 'b' }, { field: 'next_step', before: '11/7 デモ', after: '資料送付' }] })
    expect(services.recordEngine.history({ companyId: CO, userId: 'op-member', role: 'member' }, id).value.entries.at(-1))
      .toMatchObject({ action: 'sample-sales.undo', actorKind: 'human', conversationId: 'conv-card' })
    expect(back.body.data.operation).toMatchObject({ operation: 'undo', state: 'applied', undoOf: r.body.data.operation.id, undoable: false })
    expect(patches()).toBe(before + 1)
    expect(fake.deal('1000000001')!.properties).toMatchObject({ juchu_kakudo: 'medium', hs_next_step: '資料送付' })
    const again = await person('op-member', 'POST', `/operations/${r.body.data.operation.id}/undo`)
    expect(again).toMatchObject({ status: 409, body: { code: 'NOT_UNDOABLE' } })
  })

  it('外に書いた変更・外から来た変更は、ACB の値だけを戻せない（書き戻しは外の値と一緒に）', async () => {
    const id = recordOf('1000000001')
    const generic = (user: string, version: number) => call({
      user, method: 'POST', path: `/api/companies/${CO}/records/item/${id}/undo`, body: { version, expectedVersion: versionOf(id) },
    })
    const acb = () => services.recordEngine.history(owner, id).value
    const nextStep = () => JSON.parse((db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).fields).next_step
    const outside = () => fake.deal('1000000001')!.properties.hs_next_step
    const start = nextStep()

    // Written by ACB, confirmed by the outside system.
    const w = await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: '見積もりを送る' }))
    expect(w.body.data.operation, JSON.stringify(w.body)).toMatchObject({ state: 'applied' })
    const written = acb().entries.at(-1)
    expect(written.receipt).toMatchObject({ kind: 'written' })
    for (const user of ['op-member', 'op-owner']) {
      expect(await generic(user, written.version), user).toMatchObject({ status: 409, body: { code: 'NOT_UNDOABLE' } })
      expect([nextStep(), outside(), versionOf(id)], user).toEqual(['見積もりを送る', '見積もりを送る', written.version])
    }

    // Its own way back still works, both sides together; that write-back is no ACB-only change either.
    expect((await person('op-member', 'POST', `/operations/${w.body.data.operation.id}/undo`)).body.data.operation).toMatchObject({ state: 'applied' })
    expect([nextStep(), outside()]).toEqual([start, start])
    expect(await generic('op-member', acb().entries.at(-1).version)).toMatchObject({ status: 409, body: { code: 'NOT_UNDOABLE' } })
    expect([nextStep(), outside()]).toEqual([start, start])

    // Changed in the outside system and brought in.
    fake.changeDealOutside('1000000001', { hs_next_step: '外で直した' })
    expect((await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})).status).toBe(200)
    const observed = acb().entries.at(-1)
    expect(observed.receipt).toMatchObject({ kind: 'observed' })
    expect(await generic('op-owner', observed.version)).toMatchObject({ status: 409, body: { code: 'NOT_UNDOABLE' } })
    expect([nextStep(), outside()]).toEqual(['外で直した', '外で直した'])

    fake.changeDealOutside('1000000001', { hs_next_step: start })
    expect((await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})).status).toBe(200)
  })

  it('the AI must give its reason for a decision; nothing is sent without it', async () => {
    const token = await tokenFor('op-member')
    const id = recordOf('1000000001')
    const n = patches()
    const r = await ai(token, 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: 'x' }, '  '))
    expect(r).toMatchObject({ status: 400, body: { code: 'REASON_REQUIRED' } })
    // A person may leave it out.
    const p = await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: '電話する' }, ''))
    expect(p.body.data.operation.state).toBe('applied')
    expect(patches()).toBe(n + 1)
  })

  it('a prior field, stage, or a mix with them writes nothing at all (an approval request is made instead; approvals.md)', async () => {
    const id = recordOf('1000000003')
    const n = patches()
    const mixed = await person('op-other', 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: '見積の再提出', amount: 2600000 }))
    expect(mixed).toMatchObject({ status: 202, body: { data: { outcome: 'approval-requested', approval: { state: 'pending' } } } })
    expect(mixed.body.data.approval.changes.map((c: Json) => c.field)).toEqual(['next_step', 'amount'])
    // Stage: written only after an approval (milestone 4), never directly.
    const stage = await person('op-other', 'POST', `/records/${id}/operations/update_deal`, update(id, { stage: 'final' }))
    expect(stage).toMatchObject({ status: 202, body: { data: { outcome: 'approval-requested', approval: { state: 'pending' } } } })
    const off = await person('op-other', 'POST', `/records/${id}/operations/update_deal`, update(id, { assignee: 'op-member' }))
    expect(off).toMatchObject({ status: 400, body: { code: 'FIELD_NOT_WRITABLE', fields: ['assignee'] } })
    expect(patches()).toBe(n)
    expect(fake.deal('1000000003')!.properties.hs_next_step).toBe('見積の最終確認')
  })

  it('only what its owner may do: not the assignee → refused; cannot read the record → the same 404 as a missing one', async () => {
    const id = recordOf('1000000003') // assignee: op-other
    const n = patches()
    const notMine = await ai(await tokenFor('op-member'), 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: 'x' }))
    expect(notMine).toMatchObject({ status: 403, body: { code: 'NOT_ALLOWED' } })
    const cannotRead = await ai(await tokenFor('op-reader'), 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: 'x' }))
    const missing = await ai(await tokenFor('op-reader'), 'POST', '/records/deal-0000000000000000/operations/update_deal', { expectedVersion: 1, fields: { next_step: 'x' }, note: 'x' })
    expect(cannotRead).toEqual(missing)
    expect(cannotRead.status).toBe(404)
    // Codex reads only.
    const codex = await call({ user: 'op-other', method: 'POST', path: `/api/companies/${CO}/me/record-tokens`, body: { conversationId: 'c', agent: 'codex', scope: 'act' } })
    const codexToken = codex.body.data.token
    expect(await ai(codexToken, 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: 'x' }))).toMatchObject({ status: 403, body: { code: 'READ_ONLY_TOKEN' } })
    expect((await ai(codexToken, 'POST', `/records/${id}/operations/refresh_deal`, {})).status).toBe(200)
    expect(patches()).toBe(n)
  })
})

describe('HubSpot changed meanwhile', () => {
  it('changed before the write: brought in, the request refused, nothing sent', async () => {
    const id = recordOf('1000000005') // assignee 75123003: none; the owner (admin) may
    fake.changeDealOutside('1000000005', { juchu_kakudo: 'high' })
    const n = patches()
    const r = await person('op-owner', 'POST', `/records/${id}/operations/update_deal`, update(id, { confidence: 'c' }))
    expect(r).toMatchObject({ status: 409, body: { code: 'VERSION_CONFLICT', current: { confidence: 'a' } } })
    expect(patches()).toBe(n)
    const last = services.recordEngine.history(owner, id).value.entries.at(-1)
    expect(last).toMatchObject({ actorKind: 'external', changes: [{ field: 'confidence', before: 'b', after: 'a' }] })
  })

  it('changed after the write: not written back', async () => {
    const id = recordOf('1000000005')
    const w = await person('op-owner', 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: 'デモ日程の確定' }))
    expect(w.body.data.operation.state).toBe('applied')
    fake.changeDealOutside('1000000005', { hs_next_step: '上司が書き換えた' })
    const n = patches()
    const back = await person('op-owner', 'POST', `/operations/${w.body.data.operation.id}/undo`)
    expect(back).toMatchObject({ status: 409, body: { code: 'CHANGED_OUTSIDE', current: { next_step: '上司が書き換えた' } } })
    expect(patches()).toBe(n)
  })

  it('a date sent as a day and held outside with a time is the same day: undone, not 「ほかの人が変えました」', async () => {
    const id = recordOf('1000000005')
    const dated = MAPPING.replace('    amount:     {', '    close_date: { from: closedate, write: true }\n    amount:     {')
    const saved = await services.plugins.saveMapping(owner, 'sample-sales', { text: dated, acknowledgeAuto: [...ACK, 'close_date'] })
    expect(saved.ok, JSON.stringify(saved)).toBe(true)
    try {
      expect((await person('op-owner', 'POST', '/import')).status).toBe(200) // the record takes in the field just mapped
      const before = fake.deal('1000000005')!.properties.closedate
      const w = await person('op-owner', 'POST', `/records/${id}/operations/update_deal`, update(id, { close_date: '2027-03-31' }))
      expect(w.status, JSON.stringify(w.body)).toBe(200)
      expect(w.body.data.operation.state).toBe('applied')
      fake.changeDealOutside('1000000005', { closedate: '2027-03-31T00:00:00Z' })
      expect(await person('op-owner', 'POST', `/operations/${w.body.data.operation.id}/undo`)).toMatchObject({ status: 200 })
      expect(fake.deal('1000000005')!.properties.closedate).toBe(before)
      // Another day is another person's change, as before.
      const again = await person('op-owner', 'POST', `/records/${id}/operations/update_deal`, update(id, { close_date: '2027-03-31' }))
      fake.changeDealOutside('1000000005', { closedate: '2027-04-01T00:00:00Z' })
      expect(await person('op-owner', 'POST', `/operations/${again.body.data.operation.id}/undo`)).toMatchObject({ status: 409, body: { code: 'CHANGED_OUTSIDE' } })
    } finally {
      expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ACK })).ok).toBe(true)
    }
  })

  it('the previous value written back is the raw one stored with the operation, not the current mapping\'s reading', async () => {
    const id = recordOf('1000000010') // juchu_kakudo medium, assignee op-member
    const w = await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { confidence: 'a' }))
    expect(fake.deal('1000000010')!.properties.juchu_kakudo).toBe('high')
    // The company now reads 確度 from another HubSpot property.
    const remapped = MAPPING.replace('confidence: { from: juchu_kakudo, write: true, values: { high: a, medium: b, low: c } }',
      'confidence: { from: hs_forecast_probability, write: true, values: { "0.8": a, "0.5": b, "0.2": c } }')
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: remapped, acknowledgeAuto: ['confidence'] })).ok).toBe(true)
    const forecastBefore = fake.deal('1000000010')!.properties.hs_forecast_probability ?? null
    const back = await person('op-member', 'POST', `/operations/${w.body.data.operation.id}/undo`)
    expect(back.status).toBe(200)
    expect(fake.deal('1000000010')!.properties.juchu_kakudo).toBe('medium')
    expect(fake.deal('1000000010')!.properties.hs_forecast_probability ?? null).toBe(forecastBefore)
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ['confidence'] })).ok).toBe(true)
  })

  it('a policy changed while the request waits stops it before the send', async () => {
    const id = recordOf('1000000006') // assignee 75123003: none; the owner may
    const n = patches()
    fake.faults.delayMs = 60
    const pending = person('op-owner', 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: '待っている間に止まる' }))
    await new Promise(r => setTimeout(r, 30))
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING.replace('hs_next_step, write: true', 'hs_next_step, write: false') })).ok).toBe(true)
    const r = await pending
    fake.faults.delayMs = 0
    expect(r.status).not.toBe(200)
    expect(patches()).toBe(n)
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ['next_step'] })).ok).toBe(true)
  })
  it('社員1人の AI の停止が、プラグインの操作の返事を待つあいだに押されても、送る直前に止まる（F3）', async () => {
    const id = recordOf('1000000006')
    const n = patches()
    fake.faults.delayMs = 60
    const pending = services.pluginOperations.run({ companyId: CO, userId: 'op-owner', role: 'owner' }, { kind: 'ai', source: 'claude-code' }, 'sample-sales', id, 'update_deal', update(id, { next_step: '待っている間に止める（AI）' }))
    await new Promise(r => setTimeout(r, 30))
    services.agentStops.stop(owner, { userId: 'op-owner' })
    try {
      const r = await pending
      expect(r.ok).toBe(false)
      expect(patches()).toBe(n)
    } finally {
      fake.faults.delayMs = 0
      for (const s of services.agentStops.get(owner).value.active) services.agentStops.release(owner, s.id)
    }
  })
})

describe('one write per outside object at a time', () => {
  it('two requests made on the same version: one is written, the other refused — HubSpot gets one PATCH', async () => {
    const id = recordOf('1000000007') // assignee op-member
    const n = patches()
    fake.faults.delayMs = 30
    const body = update(id, { next_step: '一つ目' })
    const [a, b] = await Promise.all([
      person('op-member', 'POST', `/records/${id}/operations/update_deal`, body),
      person('op-member', 'POST', `/records/${id}/operations/update_deal`, { ...body, fields: { next_step: '二つ目' } }),
    ])
    fake.faults.delayMs = 0
    expect([a.status, b.status].sort()).toEqual([200, 409])
    expect(patches()).toBe(n + 1)
  })

  it('an approval asked for while another write on the same version goes first is refused, as a direct one is', async () => {
    const id = recordOf('1000000007')
    const member = { companyId: CO, userId: 'op-member', role: 'member' }
    fake.changeDealOutside('1000000007', { dealstage: 'qualifiedtobuy' })
    await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})
    const body = update(id, { next_step: '先に書いたほう' })
    // Asked for while the first write is at work outside: it waits for that one.
    let asked: Promise<Json> | null = null
    arrival.on = () => {
      arrival.on = null
      asked = services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', id, 'update_deal', { expectedVersion: body.expectedVersion, fields: { stage: 'final', next_step: '前の画面のまま' } })
    }
    const first = await person('op-member', 'POST', `/records/${id}/operations/update_deal`, body)
    const refused = await (asked as unknown as Promise<Json>)
    expect([first.status, refused.ok, refused.body?.code]).toEqual([200, false, 'VERSION_CONFLICT'])
  })
})

describe('a value outside that the record does not hold', () => {
  const member = { companyId: CO, userId: 'op-member', role: 'member' }
  const EXT = '1000000007'
  const direct = (fields: Json) => person('op-member', 'POST', `/records/${recordOf(EXT)}/operations/update_deal`, update(recordOf(EXT), fields))
  const prepare = (fields: Json) => services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', recordOf(EXT), 'update_deal', { expectedVersion: versionOf(recordOf(EXT)), fields }) as Promise<Json>
  const approve = (payload: Json) => services.pluginOperations.executeApproved(owner, { userId: 'op-member', actorKind: 'human', conversationId: null }, payload, '確認した') as Promise<Json>
  const mapping = async (text: string) => expect((await services.plugins.saveMapping(owner, 'sample-sales', { text, acknowledgeAuto: ACK })).ok).toBe(true)

  it('is not written over, directly or by an approval; another field of the record still is', async () => {
    // The mapping lists neither what the confidence nor the stage becomes there.
    await mapping(MAPPING.replace('medium: b, ', '').replace('appointmentscheduled: first_meeting, ', ''))
    try {
      fake.changeDealOutside('1000000007', { juchu_kakudo: 'medium', dealstage: 'appointmentscheduled' })
      const n = patches()
      expect(await direct({ confidence: 'a' })).toMatchObject({ status: 409, body: { code: 'OUTSIDE_VALUE_UNKNOWN', fields: ['confidence'] } })
      // What lets it go on: the administrator adds the value to the mapping.
      const stage = await prepare({ stage: 'final' })
      expect(stage).toMatchObject({ ok: false, body: { code: 'OUTSIDE_VALUE_UNKNOWN', fields: ['stage'] } })
      expect(stage.body.error).toBe('HubSpot の「段階」の新しい値を、まだ記録に取り込めていません。上書きしないよう、何も変えていません。管理者に、この値を「読み替え表」に足してもらうと進められます')
      expect(patches()).toBe(n)
      expect((await direct({ next_step: '別の欄は書ける' })).status).toBe(200)
    } finally {
      fake.changeDealOutside('1000000007', { juchu_kakudo: 'high', dealstage: 'qualifiedtobuy' })
      await mapping(MAPPING)
    }
  })

  it('a text too long for the record: not written over, directly, by a request or by one approved already; shortened there, it goes on', async () => {
    await person('op-member', 'POST', `/records/${recordOf(EXT)}/operations/refresh_deal`, {})
    const asked = await prepare({ stage: 'final', next_step: '頼んだ値' })
    expect(asked.ok).toBe(true)
    const long = '長'.repeat(501)
    fake.changeDealOutside(EXT, { hs_next_step: long })
    const n = patches()
    const refused = { code: 'OUTSIDE_VALUE_UNKNOWN', fields: ['next_step'], error: expect.stringContaining('HubSpot で短くするなどしてから') }
    expect(await direct({ next_step: '上書き' })).toMatchObject({ status: 409, body: refused })
    expect(await prepare({ stage: 'final', next_step: '上書き' })).toMatchObject({ ok: false, body: refused })
    // One made on the long text itself, before this was asked.
    const payload = asked.value.payload
    expect(await approve({ ...payload, changes: payload.changes.map((c: Json) => (c.field === 'next_step' ? { ...c, rawBefore: long } : c)) })).toMatchObject({ ok: false, body: refused })
    expect([patches(), fake.deal(EXT)!.properties.hs_next_step]).toEqual([n, long])
    fake.changeDealOutside(EXT, { hs_next_step: '短くした' })
    await person('op-member', 'POST', `/records/${recordOf(EXT)}/operations/refresh_deal`, {})
    expect((await direct({ next_step: '上書きできる' })).status).toBe(200)
  })

  it('a record not written for a number of another one: what changed there with it is not written over', async () => {
    const was = db.prepare("SELECT rowid, definition FROM record_types WHERE company_id = ? AND name = 'deal' ORDER BY version DESC LIMIT 1").get(CO) as Json
    db.prepare('UPDATE record_types SET definition = ? WHERE rowid = ?').run(JSON.stringify({ ...JSON.parse(was.definition), unique: { one_step: { label: '次のアクション', fields: ['next_step'] } } }), was.rowid)
    try {
      fake.changeDealOutside('1000000006', { hs_next_step: '同じ番号' })
      await person('op-owner', 'POST', `/records/${recordOf('1000000006')}/operations/refresh_deal`, {})
      const n = patches()
      fake.changeDealOutside(EXT, { hs_next_step: '同じ番号', juchu_kakudo: 'low' })
      expect(await direct({ confidence: 'b' })).toMatchObject({ status: 409, body: { code: 'OUTSIDE_VALUE_UNKNOWN', fields: ['confidence'], error: expect.stringContaining('番号などが重なっていないか') } })
      expect(await prepare({ stage: 'final', confidence: 'b' })).toMatchObject({ ok: false, body: { code: 'OUTSIDE_VALUE_UNKNOWN', fields: ['confidence'] } })
      expect([patches(), fake.deal(EXT)!.properties.juchu_kakudo]).toEqual([n, 'low'])
      fake.changeDealOutside(EXT, { hs_next_step: '別の番号' })
      await person('op-member', 'POST', `/records/${recordOf(EXT)}/operations/refresh_deal`, {})
      expect((await direct({ confidence: 'b' })).status).toBe(200)
    } finally { db.prepare('UPDATE record_types SET definition = ? WHERE rowid = ?').run(was.definition, was.rowid) }
  })

  it('a text there in another spelling of the same letters, and one emptied there, stop nothing', async () => {
    fake.changeDealOutside(EXT, { hs_next_step: 'ガイドを送る'.normalize('NFD') })
    await person('op-member', 'POST', `/records/${recordOf(EXT)}/operations/refresh_deal`, {})
    expect((await direct({ next_step: '一つ目' })).status).toBe(200)
    fake.changeDealOutside(EXT, { hs_next_step: '' })
    await person('op-member', 'POST', `/records/${recordOf(EXT)}/operations/refresh_deal`, {})
    expect((await direct({ next_step: '二つ目' })).status).toBe(200)
  })
})

describe('外への書き込みが途中で切れた・重なった時も、外と ACB がずれたままにならない', () => {
  const EXT = '1000000002'
  const stateOf = (opId: string) => db.prepare('SELECT state, reason FROM plugin_operations WHERE company_id = ? AND id = ?').get(CO, opId) as Json
  const acbNext = () => JSON.parse((db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, recordOf(EXT)) as Json).fields).next_step
  const outsideNext = () => fake.deal(EXT)!.properties.hs_next_step
  const write = (next_step: string) => person('op-member', 'POST', `/records/${recordOf(EXT)}/operations/update_deal`, update(recordOf(EXT), { next_step }))
  const refresh = () => person('op-member', 'POST', `/records/${recordOf(EXT)}/operations/refresh_deal`, {})
  const records = (enabled: 0 | 1) => db.prepare('UPDATE record_settings SET enabled = ? WHERE company_id = ?').run(enabled, CO)
  /** A write the outside system took while ACB could not write its record. */
  const writtenOutsideOnly = async (value: string) => {
    await refresh()
    const before = (db.prepare('SELECT COUNT(*) AS n FROM plugin_operations WHERE company_id = ?').get(CO) as Json).n
    arrival.on = method => { if (method === 'PATCH') { arrival.on = null; records(0) } }
    await write(value).catch(() => null)
    arrival.on = null
    records(1)
    const op = db.prepare('SELECT id FROM plugin_operations WHERE company_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(CO) as Json
    expect((db.prepare('SELECT COUNT(*) AS n FROM plugin_operations WHERE company_id = ?').get(CO) as Json).n).toBe(before + 1)
    expect([acbNext() === value, outsideNext()]).toEqual([false, value])
    return op.id as string
  }

  it('外には書けて ACB に写せなかった書き込みは「済み」にせず、確かめると外へ送り直さずに写る', async () => {
    const op = await writtenOutsideOnly('外だけ済み')
    expect(stateOf(op)).toMatchObject({ state: 'external-ok' })
    const n = patches()
    expect((await person('op-member', 'POST', `/operations/${op}/reconcile`)).body.data.operation).toMatchObject({ state: 'applied' })
    expect([acbNext(), outsideNext(), patches()]).toEqual(['外だけ済み', '外だけ済み', n])
  })

  it('送っている途中でサーバーが落ちた書き込み（控えは「送る前」のまま）も、確かめると写る', async () => {
    const op = await writtenOutsideOnly('途中で落ちた')
    db.prepare("UPDATE plugin_operations SET state = 'pending', reason = NULL WHERE company_id = ? AND id = ?").run(CO, op)
    const n = patches()
    expect((await person('op-member', 'POST', `/operations/${op}/reconcile`)).body.data.operation).toMatchObject({ state: 'observed' })
    expect([acbNext(), outsideNext(), patches()]).toEqual(['途中で落ちた', '途中で落ちた', n])
  })

  it('取り込みの途中で書いた値を、その前に読んだ古い値で戻さない', async () => {
    await refresh()
    arrival.answered = (method, path) => {
      if (method !== 'POST' || !path.endsWith('/deals/search')) return
      arrival.answered = null
      return write('取り込み中に書いた')
    }
    expect((await services.pluginImport.run(owner, 'sample-sales')).ok).toBe(true)
    expect(arrival.answered, 'the write ran during the import').toBeNull()
    expect([acbNext(), outsideNext()]).toEqual(['取り込み中に書いた', '取り込み中に書いた'])
  })

  const ageOut = (opId: string) => db.prepare('UPDATE plugin_operations SET created_at = ? WHERE company_id = ? AND id = ?').run(new Date(Date.now() - 12 * 60_000).toISOString(), CO, opId)
  const holds = (opId: string) => (db.prepare('SELECT open_on FROM plugin_operations WHERE company_id = ? AND id = ?').get(CO, opId) as Json).open_on !== null
  /** A write whose answer said nothing: unknown, the outside unchanged. */
  const lostWrite = async (value: string) => {
    await refresh()
    fake.faults.failNextWrite(1)
    const op = (await write(value)).body.data.operation
    expect([op.state, holds(op.id)]).toEqual(['sent-unknown', true])
    return op.id as string
  }

  it('届いたか分からない書き込みが残る間は、同じ相手に次を送らない（別の欄でも）。確かめている途中だと、いつまで待つかを伝える', async () => {
    const lost = await lostWrite('届いたか分からない')
    const n = patches()
    const again = await write('次の書き込み')
    expect(again).toMatchObject({ status: 409, body: { code: 'WRITE_UNSETTLED' } })
    expect(again.body.error).toMatch(/^前の変更が HubSpot に届いたかを確かめています（今回の変更は送っていません）。あと(10|11)分ほどたってから、もう一度お試しください$/)
    const id = recordOf(EXT)
    expect(await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { confidence: 'c' }))).toMatchObject({ status: 409, body: { code: 'WRITE_UNSETTLED' } })
    expect([patches(), stateOf(lost).state, holds(lost)]).toEqual([n, 'sent-unknown', true])
  })

  it('10分たっても、外を読めなければ外さない。読めて前の値のままなら次が進む。時間・確かめる・取り込みでは送り直さない', async () => {
    const lost = (db.prepare('SELECT id FROM plugin_operations WHERE company_id = ? AND open_on IS NOT NULL').get(CO) as Json).id
    const start = outsideNext()
    ageOut(lost)
    const n = patches()
    try {
      // The account cannot be asked for; then only the deal cannot be read (a read is tried again: every try fails).
      fake.faults.failNext(20)
      const account = await write('読めない間の書き込み')
      fake.faults.reset()
      arrival.on = (method, path) => { if (method === 'GET' && path.endsWith(`/deals/${EXT}`)) { arrival.on = null; fake.faults.failNext(20) } }
      const deal = await write('読めない間の書き込み')
      for (const r of [account, deal]) {
        expect(r).toMatchObject({ status: 409, body: { code: 'WRITE_UNSETTLED', error: expect.stringContaining('少したってから、もう一度お試しください') } })
      }
    } finally {
      arrival.on = null
      fake.faults.reset()
    }
    expect([holds(lost), stateOf(lost).state]).toEqual([true, 'sent-unknown'])
    expect((await services.pluginImport.run(owner, 'sample-sales')).ok).toBe(true)
    expect((await person('op-member', 'POST', `/operations/${lost}/reconcile`)).body.data.operation).toMatchObject({ state: 'sent-unknown' })
    expect([holds(lost), patches(), outsideNext()]).toEqual([false, n, start])
    expect((await write('次の書き込み')).body.data.operation).toMatchObject({ state: 'applied' })
    expect([acbNext(), outsideNext(), patches()]).toEqual(['次の書き込み', '次の書き込み', n + 1])
    expect(stateOf(lost)).toEqual({ state: 'sent-unknown', reason: 'not-observed' })
  })

  it('書き戻しも、届いたか分からない書き込みが同じ相手に残る間は送らない', async () => {
    await refresh()
    const id = recordOf(EXT)
    const confidence = (value: string) => person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { confidence: value }))
    const now = JSON.parse((db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).fields).confidence
    const done = (await confidence(now === 'b' ? 'c' : 'b')).body.data.operation
    const lost = await lostWrite('書き戻しの前')
    const n = patches()
    expect(await person('op-member', 'POST', `/operations/${done.id}/undo`)).toMatchObject({ status: 409, body: { code: 'WRITE_UNSETTLED' } })
    expect([patches(), holds(lost)]).toEqual([n, true])
    ageOut(lost)
    expect((await person('op-member', 'POST', `/operations/${done.id}/undo`)).body.data.operation).toMatchObject({ kind: 'undo', state: 'applied' })
  })

  it('外は受け付けたが写せず、その後に外が別の値になった書き込みは「済み」にしない。次の書き込みも止めない', async () => {
    const op = await writtenOutsideOnly('受け付けた値')
    fake.changeDealOutside(EXT, { hs_next_step: 'その後の値' })
    expect((await person('op-member', 'POST', `/operations/${op}/reconcile`)).body.data.operation).toMatchObject({ state: 'external-ok' })
    expect([acbNext(), holds(op)]).toEqual(['その後の値', false])
  })

  it('待っている間に別の欄が外で変わっていても、確かめている途中だと伝える', async () => {
    const lost = await lostWrite('まだ分からない')
    fake.changeDealOutside(EXT, { juchu_kakudo: fake.deal(EXT)!.properties.juchu_kakudo === 'high' ? 'low' : 'high' })
    expect(await write('次')).toMatchObject({ status: 409, body: { code: 'WRITE_UNSETTLED' } })
    ageOut(lost)
    // An answer without the value says nothing of the write: not let go, not closed.
    const id = recordOf(EXT)
    arrival.answered = async (method, path, answer) => {
      if (method !== 'GET' || !path.endsWith(`/deals/${EXT}`)) return undefined
      const body = await answer.json() as Json
      delete body.properties.hs_next_step
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    try {
      expect(await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { confidence: 'b' }))).toMatchObject({ status: 409, body: { code: 'WRITE_UNSETTLED' } })
    } finally { arrival.answered = null }
    expect([stateOf(lost).state, holds(lost)]).toEqual(['sent-unknown', true])
  })

  it('すぐ読んだら別の値だった時は、ほかの変更が先だったと伝え、AI の回の鍵では「分からない」のまま（送り直させない）', async () => {
    const lost = (db.prepare('SELECT id FROM plugin_operations WHERE company_id = ? AND open_on IS NOT NULL').get(CO) as Json).id
    ageOut(lost)
    await refresh()
    const id = recordOf(EXT)
    fake.faults.failNextWrite(1)
    let patched = false
    arrival.on = (method, path) => {
      if (method === 'PATCH') patched = true
      else if (patched && method === 'GET' && path.endsWith(`/deals/${EXT}`)) { arrival.on = null; fake.changeDealOutside(EXT, { hs_next_step: '割り込んだ値' }) }
    }
    const r = await services.pluginOperations.run({ companyId: CO, userId: 'op-member', role: 'member' }, { kind: 'human' }, 'sample-sales', id, 'update_deal', update(id, { next_step: '割り込まれた' }))
    arrival.on = null
    expect(r).toMatchObject({ ok: false, body: { reason: 'other-value-observed', error: 'HubSpot 側で先に変わっていました。最新の値を見てからもう一度お試しください' }, effect: { state: 'unknown', ref: { kind: 'plugin-operation' } } })
    // Still unknown, and in the way of the next write until it can no longer arrive.
    const left = r.ok ? '' : String((r.body.operation as Json).id)
    expect([stateOf(left), holds(left)]).toEqual([{ state: 'sent-unknown', reason: 'other-value-observed' }, true])
    ageOut(left)
    expect((await person('op-member', 'POST', `/operations/${left}/reconcile`)).body.data.operation).toMatchObject({ state: 'sent-unknown' })
    expect(holds(left)).toBe(false)
  })

  it('ACB が持つ内容より古い読み取りでは、書かない・片づけない', async () => {
    await refresh()
    const link = db.prepare("SELECT external_updated_at AS at FROM plugin_external_links WHERE company_id = ? AND external_id = ?").get(CO, EXT) as Json
    const newer = (at: string) => db.prepare('UPDATE plugin_external_links SET external_updated_at = ? WHERE company_id = ? AND external_id = ?').run(at, CO, EXT)
    const n = patches()
    try {
      newer(new Date(Date.parse(link.at) + 60_000).toISOString())
      expect(await write('古い読み取りから')).toMatchObject({ status: 503, body: { code: 'OUTSIDE_UNAVAILABLE' } })
    } finally { newer(link.at) }
    expect(patches()).toBe(n)
  })

  it('書いた後の読み直しに失敗しても、それより前に読んだ取り込みで戻らない', async () => {
    await refresh()
    arrival.answered = (method, path) => {
      if (method !== 'POST' || !path.endsWith('/deals/search')) return
      arrival.answered = null
      arrival.on = m => { if (m === 'PATCH') arrival.on = (m2, p2) => { if (m2 === 'GET' && p2.endsWith(`/deals/${EXT}`)) { arrival.on = null; fake.faults.failNext(4) } } }
      return write('読み直せなかった')
    }
    await services.pluginImport.run(owner, 'sample-sales')
    fake.faults.reset()
    expect([arrival.answered, arrival.on]).toEqual([null, null])
    expect([acbNext(), outsideNext()]).toEqual(['読み直せなかった', '読み直せなかった'])
  })

  it('作ったものの取り消しも、それへの届いたか分からない書き込みが残る間は送らない', async () => {
    const deal = '1000000004' // used by no other test: it is archived here
    const repo = (await import('../../src/adapters/sqlite/company-data')).sqliteCompanyData(db).forCompany(CO).plugins
    const base = repo.operation(await lostWrite('取り消しの前'))!
    ageOut(base.id)
    const on = { ...base, externalId: deal, recordId: recordOf(deal), createdAt: ts() }
    repo.insertOperation({ ...on, id: 'op-made', operation: 'create_deal', state: 'applied', written: '{}', previous: '{}', reason: null })
    const outsideNow = fake.deal(deal)!.properties.hs_next_step ?? ''
    expect(repo.insertOpenOperation({ ...on, id: 'op-on-made', previous: JSON.stringify({ hs_next_step: outsideNow }) })).toBe(true)
    const archives = () => fake.requests.filter(q => q.method === 'DELETE').length
    const n = archives()
    const undo = () => call({ user: 'op-owner', method: 'POST', path: `/api/companies/${CO}/plugins/sample-sales/operations/op-made/undo` })
    expect(await undo()).toMatchObject({ status: 409, body: { code: 'WRITE_UNSETTLED' } })
    expect(archives()).toBe(n)
    ageOut('op-on-made')
    expect((await undo()).body.data.operation).toMatchObject({ kind: 'undo', state: 'applied' })
    expect(archives()).toBe(n + 1)
  })

  it('終わっていない書き込みは、同じ相手に1つしか控えに入らない（DB の決まり）', async () => {
    const lost = await lostWrite('1つだけ')
    const repo = (await import('../../src/adapters/sqlite/company-data')).sqliteCompanyData(db).forCompany(CO).plugins
    const row = { ...repo.operation(lost)!, state: 'pending' as const }
    expect(repo.insertOpenOperation({ ...row, id: 'op-second' })).toBe(false)
    expect(repo.operation('op-second')).toBeNull()
    expect(repo.insertOpenOperation({ ...row, id: 'op-elsewhere', externalId: '1000000099' })).toBe(true)
    // Settled by an older server, which leaves the column as it is: no longer in the way.
    db.prepare("UPDATE plugin_operations SET state = 'observed' WHERE company_id = ? AND id = 'op-elsewhere'").run(CO)
    expect(repo.openOperation(row.connectionId, row.object, '1000000099')).toBeNull()
    expect(repo.insertOpenOperation({ ...row, id: 'op-after', externalId: '1000000099' })).toBe(true)
    ageOut(lost)
  })

  it('外が頼んだ値でも前の値でもない時も「分からない」のまま次を送らない。後から届いても上書きされず、届く見込みがなくなってから次はその値から始まる', async () => {
    const lost = await lostWrite('遅れて届くかもしれない')
    fake.changeDealOutside(EXT, { hs_next_step: 'ほかの人が外で書いた' })
    const n = patches()
    expect(await write('その後の書き込み')).toMatchObject({ status: 409, body: { code: 'WRITE_UNSETTLED' } })
    expect([stateOf(lost), holds(lost), patches()]).toEqual([{ state: 'sent-unknown', reason: 'other-value-observed' }, true, n])
    // The lost write arrives late, over the other value: the later write was never sent, so nothing newer is lost.
    fake.changeDealOutside(EXT, { hs_next_step: '遅れて届くかもしれない' })
    expect(await write('その後の書き込み')).toMatchObject({ status: 409 })
    expect([stateOf(lost).state, patches(), outsideNext()]).toEqual(['observed', n, '遅れて届くかもしれない'])
    // Another unknown one, the outside changed by someone else, past the time it could still arrive: the next goes from there.
    const other = await lostWrite('届かなかった')
    fake.changeDealOutside(EXT, { hs_next_step: 'ほかの人が外で書いた' })
    ageOut(other)
    const m = patches()
    expect(await write('その値から')).toMatchObject({ status: 409, body: { code: 'VERSION_CONFLICT' } })
    expect([acbNext(), patches()]).toEqual(['ほかの人が外で書いた', m])
    const next = (await write('その値から')).body.data.operation
    expect(next).toMatchObject({ state: 'applied', changes: [{ field: 'next_step', before: 'ほかの人が外で書いた', after: 'その値から' }] })
    expect([stateOf(other), holds(other), patches()]).toEqual([{ state: 'sent-unknown', reason: 'other-value-observed' }, false, m + 1])
  })

  it('届いたか分からない書き込みが後から届いていたら、次の書き込みの前に読んで写す', async () => {
    const lost = await lostWrite('遅れて届く')
    fake.changeDealOutside(EXT, { hs_next_step: '遅れて届く' })
    const n = patches()
    expect(await write('その次')).toMatchObject({ status: 409, body: { code: 'VERSION_CONFLICT' } })
    expect([acbNext(), patches(), stateOf(lost).state]).toEqual(['遅れて届く', n, 'observed'])
    // Who changed it stays unknown: an outside change, not the member's.
    expect(services.recordEngine.history(owner, recordOf(EXT)).value.entries.at(-1)).toMatchObject({ actorKind: 'external' })
    expect((await write('その次')).body.data.operation).toMatchObject({ state: 'applied' })
  })
})

describe('a lost answer', () => {
  it('is never re-sent; seeing the intended value makes it observed — not ACB\'s confirmed success, not undoable', async () => {
    const id = recordOf('1000000002') // assignee op-member
    fake.faults.dropAnswerAfterWrite(1)
    const n = patches()
    const r = await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: '提案書を送る' }))
    expect(r.status).toBe(200)
    expect(r.body.data.operation).toMatchObject({ state: 'observed', reason: 'observed-actor-unknown', undoable: false })
    expect(fake.requests.filter(q => q.method === 'PATCH').length - n).toBeLessThanOrEqual(1)
    expect(fake.deal('1000000002')!.properties.hs_next_step).toBe('提案書を送る')
    // The record follows as an observed change (the outside system), not as the member's write.
    const last = services.recordEngine.history(owner, id).value.entries.at(-1)
    expect(last).toMatchObject({ actorKind: 'external', changes: [{ field: 'next_step', after: '提案書を送る' }] })
    expect(await person('op-member', 'POST', `/operations/${r.body.data.operation.id}/undo`)).toMatchObject({ status: 409, body: { code: 'NOT_UNDOABLE' } })
  })

  it('a 5xx stays unknown until read back; reading back works while the plugin is off, writing does not', async () => {
    const id = recordOf('1000000002')
    fake.faults.failNextWrite(1, 503)
    const r = await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: '電話' }))
    expect(r.body.data.operation).toMatchObject({ state: 'sent-unknown', reason: 'not-observed' })
    expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: false })).ok).toBe(true)
    const again = await person('op-member', 'POST', `/operations/${r.body.data.operation.id}/reconcile`)
    expect(again).toMatchObject({ status: 200, body: { data: { operation: { state: 'sent-unknown' } } } })
    expect(await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: '電話' })))
      .toMatchObject({ status: 409, body: { code: 'PLUGIN_NOT_ACTIVE', problem: 'connector-stopped' } })
    expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: true })).ok).toBe(true)
    // It arrives after all, and looking again settles it (an unsettled write would hold up the next tests' writes).
    fake.changeDealOutside('1000000002', { hs_next_step: '電話' })
    expect((await person('op-member', 'POST', `/operations/${r.body.data.operation.id}/reconcile`)).body.data.operation).toMatchObject({ state: 'observed' })
  })
})

describe('every stop acts on the next call', () => {
  const attempt = async () => {
    const id = recordOf('1000000002')
    return person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: `試し ${Math.random()}` }))
  }

  it('the operator, the company, the key, the AI, the field, the records switch', async () => {
    const n = patches()
    // The operator stops the connector (every business plugin's use of it) or the business plugin (its own use).
    writeFileSync(join(shelfDir, 'stopped'), 'sample-hub\n')
    expect(await attempt()).toMatchObject({ status: 409, body: { problem: 'connector-stopped' } })
    writeFileSync(join(shelfDir, 'stopped'), 'sample-sales\n')
    expect(await attempt()).toMatchObject({ status: 409, body: { problem: 'stopped' } })
    rmSync(join(shelfDir, 'stopped'))
    // The company turns the business plugin off: its operations stop, the connector stays on.
    expect((await services.plugins.setEnabled(owner, 'sample-sales', { enabled: false })).ok).toBe(true)
    expect(await attempt()).toMatchObject({ status: 409, body: { problem: 'off' } })
    expect((await services.plugins.setEnabled(owner, 'sample-sales', { enabled: true })).ok).toBe(true)

    const keyId = db.prepare("SELECT key_id FROM plugin_installs WHERE company_id = ? AND plugin_id = 'sample-hub'").get(CO).key_id
    await services.keyBroker.update(owner, keyId, { status: 'disabled' })
    expect(await attempt()).toMatchObject({ status: 409, body: { problem: 'key-stopped' } })
    await services.keyBroker.update(owner, keyId, { status: 'active' })

    const token = await tokenFor('op-member')
    services.agentStops.stop(owner, {})
    const id = recordOf('1000000002')
    expect((await ai(token, 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: 'x' }))).status).toBe(403)
    // The service itself refuses the AI too (not only the token's door), and still lets people work.
    const asAi = await services.pluginOperations.run({ companyId: CO, userId: 'op-member', role: 'member' }, { kind: 'ai', source: 'claude-code' }, 'sample-sales', id, 'update_deal', update(id, { next_step: 'x' }))
    expect(asAi).toMatchObject({ ok: false, body: { code: 'ACB_STOPPED' } })
    const stop = services.agentStops.get(owner).value.active[0].id
    services.agentStops.release(owner, stop)

    const off = MAPPING.replace('hs_next_step, write: true', 'hs_next_step, write: false')
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: off })).ok).toBe(true)
    expect(await attempt()).toMatchObject({ status: 400, body: { code: 'FIELD_NOT_WRITABLE' } })
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING })).ok).toBe(true)

    db.prepare('UPDATE record_settings SET enabled = 0 WHERE company_id = ?').run(CO)
    expect(await attempt()).toMatchObject({ status: 404, body: { code: 'RECORDS_DISABLED' } })
    db.prepare('UPDATE record_settings SET enabled = 1 WHERE company_id = ?').run(CO)

    expect(patches()).toBe(n)
    expect((await attempt()).body.data.operation.state).toBe('applied')
  })

  it('社員1人の停止・外へ届く種類の停止も、その人の AI のプラグイン操作を止める。人の操作とほかの人の AI は止めない（F3）', async () => {
    const member = { companyId: CO, userId: 'op-member', role: 'member' }
    const asAi = () => {
      const id = recordOf('1000000002')
      return services.pluginOperations.run(member, { kind: 'ai', source: 'claude-code' }, 'sample-sales', id, 'update_deal', update(id, { next_step: `AI ${Math.random()}` }))
    }
    const releaseAll = () => { for (const s of services.agentStops.get(owner).value.active) services.agentStops.release(owner, s.id) }
    const n = patches()
    for (const scope of [{ userId: 'op-member' }, { userId: 'op-member', tool: 'mcp-external' }, { userId: 'op-member', tool: 'web' }, { tool: 'web' }]) {
      services.agentStops.stop(owner, { ...scope })
      try {
        expect(await asAi(), JSON.stringify(scope)).toMatchObject({ ok: false, body: { code: 'ACB_STOPPED', error: '管理者が AI の動きを止めています。再開されるまで使えません。' } })
        expect(patches()).toBe(n)
      } finally { releaseAll() }
    }
    // A kind stop leaves the AI's record token alone; the operation itself refuses (nothing reaches the outside system).
    const token = await tokenFor('op-member')
    services.agentStops.stop(owner, { userId: 'op-member', tool: 'mcp-external' })
    try {
      const id = recordOf('1000000002')
      expect(await ai(token, 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: 'x' }))).toMatchObject({ status: 403, body: { code: 'ACB_STOPPED' } })
      expect(patches()).toBe(n)
      // The person still works, and so does another member's AI.
      expect((await attempt()).body.data.operation.state).toBe('applied')
    } finally { releaseAll() }
    services.agentStops.stop(owner, { userId: 'op-other' })
    try { expect(await asAi()).toMatchObject({ ok: true }) } finally { releaseAll() }
    // A stop of commands or file writes does not reach the outside system's operations.
    services.agentStops.stop(owner, { userId: 'op-member', tool: 'command' })
    try { expect(await asAi()).toMatchObject({ ok: true }) } finally { releaseAll() }
  })
})

describe('creates (milestone 4): log_meeting on a deal', () => {
  const meetingPosts = () => fake.requests.filter(r => r.method === 'POST' && /\/meetings$/.test(r.path)).length
  const meetingSearches = () => fake.requests.filter(r => r.method === 'POST' && /\/meetings\/search$/.test(r.path)).length
  const meeting = (title: string) => ({ title, body: '先方は前向き。次回デモ。', at: '2026-11-05T15:00:00+09:00', outcome: 'COMPLETED' })
  const autoMeetings = `${MAPPING}policy:\n  log_meeting: auto\n`
  /** The company chose automatic meetings and confirmed no HubSpot workflow starts on them (each test stands alone). */
  const useAutoMeetings = async () => {
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: autoMeetings, acknowledgeAuto: [...ACK, 'log_meeting'] })).ok).toBe(true)
  }
  /** Pretend the create was sent long enough ago for search to see it (HubSpot's indexing delay). */
  const age = (operationId: string) => db.prepare('UPDATE plugin_operations SET created_at = ? WHERE company_id = ? AND id = ?')
    .run(new Date(Date.now() - 2 * 60_000).toISOString(), CO, operationId)

  it('approval by default: an approval request (202) and nothing sent', async () => {
    const id = recordOf('1000000001')
    const n = meetingPosts()
    const r = await ai(await tokenFor('op-member'), 'POST', `/records/${id}/operations/log_meeting`, meeting('初回商談'))
    expect(r).toMatchObject({ status: 202, body: { data: { outcome: 'approval-requested', approval: { state: 'pending' } } } })
    expect(meetingPosts()).toBe(n)
  })

  it('a meeting asked for, then the deal moves on (a step ends, the outside changed): the approved meeting is still sent — judged by its content and its deal, not the deal\'s version', async () => {
    const member = { companyId: CO, userId: 'op-member', role: 'member' }
    const id = recordOf('1000000001')
    const prepared = await services.pluginOperations.prepareApproval(member, { kind: 'ai', source: 'claude-code', conversationId: 'conv-op' }, 'sample-sales', id, 'log_meeting', meeting('動いたあとで送る'))
    expect(prepared.ok, JSON.stringify(prepared)).toBe(true)
    const version = versionOf(id)
    fake.changeDealOutside('1000000001', { hs_next_step: '先に進んだ' })
    expect((await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})).status).toBe(200)
    expect(versionOf(id)).toBeGreaterThan(version)
    const n = meetingPosts()
    const done = await services.pluginOperations.executeApproved(owner, { userId: 'op-member', actorKind: 'ai', conversationId: 'conv-op', source: 'claude-code' }, prepared.value.payload, '中身を確かめた')
    expect(done, JSON.stringify(done)).toMatchObject({ ok: true, value: { kind: 'create', state: 'applied' } })
    expect(meetingPosts()).toBe(n + 1)
    expect(fake.meeting(fake.withOperationId(done.value.id)[0].id)).toMatchObject({ dealIds: ['1000000001'], properties: { hs_meeting_title: '動いたあとで送る' } })
  })

  it('auto needs the acknowledgement: refused on save, and a mapping that has none stops the plugin', async () => {
    const save = await services.plugins.saveMapping(owner, 'sample-sales', { text: autoMeetings, acknowledgeAuto: ACK })
    expect(save).toMatchObject({ ok: false, body: { code: 'AUTO_NEEDS_ACKNOWLEDGEMENT', fields: ['log_meeting'] } })
    // A mapping version stored without one (e.g. restored by hand): the plugin does not run, nothing is sent.
    const version = (db.prepare('SELECT MAX(version) AS v FROM plugin_mappings WHERE company_id = ?').get(CO) as Json).v + 1
    db.prepare('INSERT INTO plugin_mappings (company_id, plugin_id, version, text, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)').run(CO, 'sample-sales', version, autoMeetings, ts(), 'op-owner')
    const before = (db.prepare('SELECT mapping_version FROM plugin_installs WHERE company_id = ?').get(CO) as Json).mapping_version
    db.prepare('UPDATE plugin_installs SET mapping_version = ? WHERE company_id = ?').run(version, CO)
    const id = recordOf('1000000001')
    const n = meetingPosts()
    const r = await person('op-member', 'POST', `/records/${id}/operations/log_meeting`, meeting('確かめていない'))
    expect(r).toMatchObject({ status: 409, body: { code: 'PLUGIN_NOT_ACTIVE', problem: 'auto-not-acknowledged' } })
    expect(meetingPosts()).toBe(n)
    db.prepare('UPDATE plugin_installs SET mapping_version = ? WHERE company_id = ?').run(before, CO)
  })

  it('auto (acknowledged): the AI logs a meeting — one object with ACB\'s correlation value, on the deal; a person archives it', async () => {
    await useAutoMeetings()
    const id = recordOf('1000000001')
    const token = await tokenFor('op-member')
    const other = await ai(token, 'POST', `/records/${id}/operations/log_meeting`, meeting('別の記録'))
    const r = await ai(token, 'POST', `/records/${id}/operations/log_meeting`, meeting('初回商談'))
    expect(r.status).toBe(200)
    const op = r.body.data.operation
    expect(op).toMatchObject({ kind: 'create', state: 'applied', undoable: true, undoLabel: '作ったものを取り消す', actorKind: 'ai', recordId: id,
      fields: { title: '初回商談', at: '2026-11-05T06:00:00.000Z', outcome: 'COMPLETED' } })
    const made = fake.withOperationId(op.id)
    expect(made).toEqual([{ type: 'meetings', id: expect.any(String), archived: false }])
    expect(fake.meeting(made[0].id)).toMatchObject({ dealIds: ['1000000001'], properties: { hs_meeting_title: '初回商談', hs_timestamp: String(Date.parse('2026-11-05T15:00:00+09:00')), acb_operation_id: op.id } })
    // The deal's ledger notes it (no field changes), with the receipt naming the meeting.
    const entry = services.recordEngine.history({ companyId: CO, userId: 'op-member', role: 'member' }, id).value.entries.at(-1)
    expect(entry).toMatchObject({ action: 'sample-sales.log_meeting', actorKind: 'ai', changes: [], receipt: { kind: 'written', object: 'meeting', externalId: made[0].id, operationId: op.id } })
    // The generic undo takes nothing back, though the entry changed no field: the meeting is there.
    expect(await call({ user: 'op-member', method: 'POST', path: `/api/companies/${CO}/records/item/${id}/undo`, body: { version: entry.version, expectedVersion: entry.version } }))
      .toMatchObject({ status: 409, body: { code: 'NOT_UNDOABLE' } })
    expect([versionOf(id), fake.meeting(made[0].id)!.archived]).toEqual([entry.version, false])
    // The AI cannot archive it; its owner can — only that meeting.
    expect((await ai(token, 'POST', `/operations/${op.id}/undo`)).status).toBe(404)
    const back = await person('op-member', 'POST', `/operations/${op.id}/undo`)
    expect(back.body.data.operation).toMatchObject({ kind: 'undo', state: 'applied', undoOf: op.id })
    expect(fake.meeting(made[0].id)!.archived).toBe(true)
    expect(fake.meeting(fake.withOperationId(other.body.data.operation.id)[0].id)!.archived).toBe(false)
    expect(await person('op-member', 'POST', `/operations/${op.id}/undo`)).toMatchObject({ status: 409, body: { code: 'NOT_UNDOABLE' } })
  })

  it('a lost answer is never re-sent: one object, unknown; no search before 60 s; after, found by its correlation value', async () => {
    await useAutoMeetings()
    const id = recordOf('1000000001')
    const posts = meetingPosts()
    const searches = meetingSearches()
    fake.faults.dropAnswerAfterWrite(1)
    const r = await person('op-member', 'POST', `/records/${id}/operations/log_meeting`, meeting('答えが届かない'))
    expect(r.status).toBe(200)
    const op = r.body.data.operation
    expect(op).toMatchObject({ state: 'sent-unknown', reason: 'too-early', undoable: false, recreatable: false })
    expect(meetingPosts()).toBe(posts + 1)
    expect(fake.withOperationId(op.id)).toHaveLength(1)
    // Not yet: no search (HubSpot's search may not see it), still unknown; not undoable.
    expect((await person('op-member', 'POST', `/operations/${op.id}/reconcile`)).body.data.operation).toMatchObject({ state: 'sent-unknown', reason: 'too-early' })
    expect(meetingSearches()).toBe(searches)
    expect(await person('op-member', 'POST', `/operations/${op.id}/undo`)).toMatchObject({ status: 409, body: { code: 'NOT_UNDOABLE' } })
    age(op.id)
    const found = await person('op-member', 'POST', `/operations/${op.id}/reconcile`)
    expect(found.body.data.operation).toMatchObject({ state: 'applied', reason: 'found-by-correlation', undoable: true })
    expect(meetingSearches()).toBe(searches + 1)
    expect(meetingPosts()).toBe(posts + 1)
    expect(fake.withOperationId(op.id)).toHaveLength(1)
  })

  it('not found stays unknown (also while the plugin is off); 「もう一度作る」 only after that, with a warning, as a new operation', async () => {
    await useAutoMeetings()
    const id = recordOf('1000000001')
    fake.faults.failNextWrite(1, 503)
    const r = await person('op-member', 'POST', `/records/${id}/operations/log_meeting`, meeting('作れたか分からない'))
    const op = r.body.data.operation
    expect(op).toMatchObject({ state: 'sent-unknown', recreatable: false })
    expect(await person('op-member', 'POST', `/operations/${op.id}/recreate`, { confirm: true })).toMatchObject({ status: 409, body: { code: 'NOT_RECREATABLE' } })
    age(op.id)
    expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: false })).ok).toBe(true)
    const looked = await person('op-member', 'POST', `/operations/${op.id}/reconcile`)
    expect(looked).toMatchObject({ status: 200, body: { data: { operation: { state: 'sent-unknown', reason: 'not-found', recreatable: true } } } })
    expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: true })).ok).toBe(true)
    const posts = meetingPosts()
    expect(await person('op-member', 'POST', `/operations/${op.id}/recreate`, {})).toMatchObject({ status: 409, body: { code: 'RECREATE_NEEDS_CONFIRMATION', warning: expect.stringContaining('二つになる') } })
    expect(meetingPosts()).toBe(posts)
    // Another member (not its actor, not an admin) may not.
    expect((await person('op-other', 'POST', `/operations/${op.id}/recreate`, { confirm: true })).status).toBe(403)
    const again = await person('op-member', 'POST', `/operations/${op.id}/recreate`, { confirm: true })
    expect(again.body.data.operation).toMatchObject({ kind: 'create', state: 'applied', actorKind: 'human' })
    expect(again.body.data.operation.id).not.toBe(op.id)
    expect(fake.withOperationId(op.id)).toHaveLength(0)
    expect(fake.withOperationId(again.body.data.operation.id)).toHaveLength(1)
    expect((await person('op-member', 'GET', `/operations/${op.id}`)).body.data.operation).toMatchObject({ replacedBy: again.body.data.operation.id, recreatable: false })
    expect(await person('op-member', 'POST', `/operations/${op.id}/recreate`, { confirm: true })).toMatchObject({ status: 409, body: { code: 'NOT_RECREATABLE' } })
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING })).ok).toBe(true)
  })

  it('「もう一度作る」 whose answer is withheld (access taken away while it was sent) still marks the original replaced: never a third create (Codex round 2)', async () => {
    await useAutoMeetings()
    const id = recordOf('1000000001')
    fake.faults.failNextWrite(1, 503)
    const op = (await person('op-member', 'POST', `/records/${id}/operations/log_meeting`, meeting('もう一度作る途中で見えなくなった'))).body.data.operation
    age(op.id)
    expect((await person('op-member', 'POST', `/operations/${op.id}/reconcile`)).body.data.operation).toMatchObject({ reason: 'not-found', recreatable: true })
    const posts = meetingPosts()
    arrival.on = (method, path) => {
      if (method === 'POST' && /\/meetings$/.test(path)) { arrival.on = null; db.prepare("UPDATE scope_rules SET can_read = 0 WHERE company_id = ? AND id = 'op-r2'").run(CO) }
    }
    try {
      const r = await person('op-member', 'POST', `/operations/${op.id}/recreate`, { confirm: true })
      expect(r).toMatchObject({ status: 404, body: { code: 'RECORD_NOT_FOUND' } })
      expect(meetingPosts()).toBe(posts + 1)
    } finally {
      arrival.on = null
      db.prepare("UPDATE scope_rules SET can_read = 1 WHERE company_id = ? AND id = 'op-r2'").run(CO)
    }
    expect(await person('op-member', 'POST', `/operations/${op.id}/recreate`, { confirm: true })).toMatchObject({ status: 409, body: { code: 'NOT_RECREATABLE' } })
    expect(meetingPosts()).toBe(posts + 1)
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING })).ok).toBe(true)
  })
})

describe('creates (milestone 4): create_deal only through an approval', () => {
  it('a field its type says is not given at creation is neither offered to the AI nor taken, whoever asks', async () => {
    // The running plugin's own type, marked for this test alone.
    const running = await services.plugins.active(CO, 'sample-sales')
    expect(running.ok, JSON.stringify(running)).toBe(true)
    const stage = running.plugin.types.deal.fields.stage
    stage.onCreate = 'refuse'
    try {
      const token = await tokenFor('op-member')
      const tools = await call({ token, method: 'GET', path: '/api/records-ai/plugins' })
      const of = (name: string) => tools.body.data.plugins[0].operations.find((o: Json) => o.name === name).fields.map((f: Json) => f.name)
      expect(of('create_deal')).not.toContain('stage')
      expect(of('create_deal')).toContain('next_step')
      expect(of('update_deal')).toContain('stage')
      const approvals = () => (db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'approval'").get(CO) as Json).n
      const before = approvals()
      for (const ask of [(b: Json) => person('op-member', 'POST', '/create/create_deal', b), (b: Json) => ai(token, 'POST', '/create/create_deal', b)]) {
        for (const stage of ['proposal', null]) expect(await ask({ title: '例示の取引', fields: { stage } })).toMatchObject({ status: 400, body: { code: 'FIELD_NOT_ON_CREATE' } })
      }
      expect(approvals()).toBe(before)
      const straight = await services.pluginOperations.createRecord({ companyId: CO, userId: 'op-member', role: 'member' }, { kind: 'human' }, 'sample-sales', 'create_deal', { title: '例示の取引', fields: { stage: 'proposal' } })
      expect(straight).toMatchObject({ ok: false, body: { code: 'FIELD_NOT_ON_CREATE' } })
    } finally { delete stage.onCreate }
  })

  const dealPosts = () => fake.requests.filter(r => r.method === 'POST' && /\/deals$/.test(r.path)).length
  const NEW_DEAL = { title: 'AI 研修（例示製作所）', fields: { stage: 'proposal', amount: 1200000 } }

  it('never runs without approval: the person\'s route, the AI\'s, a read token, a forged policy', async () => {
    const n = dealPosts()
    expect(await person('op-member', 'POST', '/create/create_deal', NEW_DEAL)).toMatchObject({ status: 202, body: { data: { outcome: 'approval-requested', approval: { state: 'pending' } } } })
    expect(await ai(await tokenFor('op-member'), 'POST', '/create/create_deal', NEW_DEAL)).toMatchObject({ status: 202, body: { data: { outcome: 'approval-requested', approval: { state: 'pending' } } } })
    const codex = await call({ user: 'op-member', method: 'POST', path: `/api/companies/${CO}/me/record-tokens`, body: { conversationId: 'c', agent: 'codex', scope: 'act' } })
    expect(await ai(codex.body.data.token, 'POST', '/create/create_deal', NEW_DEAL)).toMatchObject({ status: 403, body: { code: 'READ_ONLY_TOKEN' } })
    // Someone who cannot read where the deal would go.
    expect((await person('op-reader', 'POST', '/create/create_deal', NEW_DEAL)).status).toBe(403)
    // A declaration and mapping that say auto (forged past the parser) still do not send.
    const real = services.plugins.active.bind(services.plugins)
    const spy = vi.spyOn(services.plugins, 'active').mockImplementation(async (...args: Json[]) => {
      const r = await (real as Json)(...args)
      if (!r.ok) return r
      const operations = { ...r.plugin.manifest.operations, create_deal: { ...r.plugin.manifest.operations.create_deal, policy: 'auto' } }
      return { ok: true, plugin: { ...r.plugin, manifest: { ...r.plugin.manifest, operations }, mapping: { ...r.plugin.mapping, policy: { ...r.plugin.mapping.policy, create_deal: 'auto' } } } }
    })
    try {
      expect(await services.pluginOperations.createRecord({ companyId: CO, userId: 'op-member', role: 'member' }, { kind: 'human' }, 'sample-sales', 'create_deal', NEW_DEAL))
        .toMatchObject({ ok: false, body: { code: 'APPROVAL_REQUIRED' } })
    } finally { spy.mockRestore() }
    expect(dealPosts()).toBe(n)
  })

  it('the type\'s create_who holds an operation that makes its record too (type-create.ts)', async () => {
    const real = services.plugins.active.bind(services.plugins)
    const spy = vi.spyOn(services.plugins, 'active').mockImplementation(async (...args: Json[]) => {
      const r = await (real as Json)(...args)
      if (!r.ok) return r
      return { ok: true, plugin: { ...r.plugin, types: { ...r.plugin.types, deal: { ...r.plugin.types.deal, createWho: ['admin'] } } } }
    })
    const n = dealPosts()
    try {
      expect(await services.pluginOperations.createRecord({ companyId: CO, userId: 'op-member', role: 'member' }, { kind: 'human' }, 'sample-sales', 'create_deal', NEW_DEAL))
        .toMatchObject({ ok: false, body: { code: 'CREATE_NOT_ALLOWED' } })
    } finally { spy.mockRestore() }
    expect(dealPosts()).toBe(n)
  })

  it('the type\'s create_who is asked again when the request is approved, and right before the create is sent', async () => {
    const member = { companyId: CO, userId: 'op-member', role: 'member' }
    const role = (r: string) => db.prepare("UPDATE memberships SET role = ? WHERE company_id = ? AND user_id = 'op-member'").run(r, CO)
    const real = services.plugins.active.bind(services.plugins)
    let createWho: string[] | null = null
    const spy = vi.spyOn(services.plugins, 'active').mockImplementation(async (...args: Json[]) => {
      const r = await (real as Json)(...args)
      if (!r.ok || createWho === null) return r
      return { ok: true, plugin: { ...r.plugin, types: { ...r.plugin.types, deal: { ...r.plugin.types.deal, createWho } } } }
    })
    const n = dealPosts()
    try {
      // Asked for while anyone could make a deal; the type says admins only by the time it is approved.
      const asked = await services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', null, 'create_deal', { ...NEW_DEAL, title: '作れる人が変わった案件' })
      expect(asked.ok, JSON.stringify(asked)).toBe(true)
      createWho = ['admin']
      expect(await services.pluginOperations.executeApproved(owner, { userId: 'op-member', actorKind: 'human', conversationId: null }, asked.value.payload, '確認した'))
        .toMatchObject({ ok: false, body: { code: 'NOT_ALLOWED' } })
      // An admin when it is approved, no longer one when it would leave: nothing is sent.
      role('admin')
      const again = await services.pluginOperations.prepareApproval({ ...member, role: 'admin' }, { kind: 'human' }, 'sample-sales', null, 'create_deal', { ...NEW_DEAL, title: '送る前に外れた案件' })
      expect(again.ok, JSON.stringify(again)).toBe(true)
      arrival.on = () => { arrival.on = null; role('member') }
      const sent = await services.pluginOperations.executeApproved(owner, { userId: 'op-member', actorKind: 'human', conversationId: null }, again.value.payload, '確認した')
      expect(sent).toMatchObject({ ok: false, body: { code: 'WRITE_FAILED', reason: 'not-allowed', operation: { state: 'failed' } } })
    } finally {
      arrival.on = null
      role('member')
      spy.mockRestore()
    }
    expect(dealPosts()).toBe(n)
  })

  it('opened by a person: shown at once, read again outside without waiting; the AI waits for the read and is told when it was', async () => {
    const id = recordOf('1000000010')
    const stale = () => db.prepare('UPDATE plugin_external_links SET seen_at = ? WHERE company_id = ? AND record_id = ?').run('2026-01-01T00:00:00.000Z', CO, id)
    const amount = () => JSON.parse((db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).fields).amount
    stale()
    fake.changeDealOutside('1000000010', { amount: '4440000' })
    const release = fake.faults.holdRequests()
    let opened
    try {
      opened = await call({ user: 'op-member', method: 'GET', path: `/api/companies/${CO}/records/item/${id}` })
    } finally {
      release()
    }
    expect(opened.status).toBe(200)
    for (let i = 0; i < 50 && amount() !== 4440000; i++) await new Promise(r => setTimeout(r, 20))
    expect(amount()).toBe(4440000)
    // The AI, on another deal (this one was just read: fresh for both).
    const other = recordOf('1000000007')
    db.prepare('UPDATE plugin_external_links SET seen_at = ? WHERE company_id = ? AND record_id = ?').run('2026-01-01T00:00:00.000Z', CO, other)
    fake.changeDealOutside('1000000007', { amount: '5550000' })
    const read = await call({ token: await tokenFor('op-member'), method: 'GET', path: `/api/records-ai/item/${other}` })
    expect(read.status).toBe(200)
    // Answered after the read: the record already holds it.
    expect(JSON.parse((db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, other) as Json).fields).amount).toBe(5550000)
    expect(Date.now() - Date.parse(read.body.data.outsideReadAt)).toBeLessThan(60_000)
  })

  it('similar deals: only records already imported that the member may read', async () => {
    const r = await services.pluginOperations.similarRecords({ companyId: CO, userId: 'op-member', role: 'member' }, 'sample-sales', 'create_deal', { title: 'リーダー研修（例示製作所）', meetingId: null })
    expect(r.ok).toBe(true)
    expect(r.value.items.map((s: Json) => s.recordId)).toContain(recordOf('1000000009'))
    expect(r.value.items.every((s: Json) => typeof s.title === 'string')).toBe(true)
    expect(r.value.outside).toBe('checked')
    // Cannot read where deals are: nothing is asked outside.
    const asked = fake.requests.length
    expect(await services.pluginOperations.similarRecords({ companyId: CO, userId: 'op-reader', role: 'member' }, 'sample-sales', 'create_deal', { title: 'リーダー研修', meetingId: null })).toMatchObject({ ok: false, body: { code: 'NOT_ALLOWED' } })
    expect(fake.requests.length).toBe(asked)
  })

  it('prepareApproval builds the payload without sending; executeApproved creates the deal as a record, approved by another person', async () => {
    const member = { companyId: CO, userId: 'op-member', role: 'member' }
    const n = dealPosts()
    const prepared = await services.pluginOperations.prepareApproval(member, { kind: 'ai', source: 'claude-code', conversationId: 'conv-op' }, 'sample-sales', null, 'create_deal', NEW_DEAL)
    expect(prepared.ok).toBe(true)
    expect(prepared.value).toMatchObject({
      approver: 'self', folder: '営業部',
      payload: { v: 1, kind: 'plugin_operation', operation: 'create_deal', record: null, externalId: null, accountId: '90000001',
        create: { title: NEW_DEAL.title, properties: { dealname: NEW_DEAL.title, dealstage: 'qualifiedtobuy', amount: '1200000' } } },
    })
    expect(dealPosts()).toBe(n)
    const done = await services.pluginOperations.executeApproved(owner, { userId: 'op-member', actorKind: 'ai', conversationId: 'conv-op', source: 'claude-code' }, prepared.value.payload, '金額と時期を確認した')
    expect(done.ok).toBe(true)
    expect(done.value).toMatchObject({ kind: 'create', state: 'applied', approvedBy: 'op-owner', actorKind: 'ai', undoable: true })
    expect(dealPosts()).toBe(n + 1)
    const made = fake.withOperationId(done.value.id)
    expect(made).toEqual([{ type: 'deals', id: expect.any(String), archived: false }])
    expect(fake.deal(made[0].id)!.properties).toMatchObject({ dealname: NEW_DEAL.title, dealstage: 'qualifiedtobuy', amount: '1200000' })
    // A record of the company map: server only (no file), linked like an import; its entry is the requester's, a decision with the approver's reason.
    const recordId = done.value.recordId
    expect(recordId).toBe(recordOf(made[0].id))
    expect(withRecordText(db, CO, [db.prepare('SELECT id, path, folder, title FROM records WHERE company_id = ? AND id = ?').get(CO, recordId) as Json])[0]).toEqual({ id: recordId, path: null, folder: '営業部', title: NEW_DEAL.title })
    const entry = services.recordEngine.history(member, recordId).value.entries[0]
    expect(entry).toMatchObject({ actorId: 'op-member', actorKind: 'ai', isDecision: true, decision: { reason: '金額と時期を確認した' }, receipt: { kind: 'written', approvedBy: 'op-owner', operationId: done.value.id } })
    // 「作ったものを取り消す」: archived in HubSpot, only that deal.
    const undo = await person('op-member', 'POST', `/operations/${done.value.id}/undo`)
    expect(undo.body.data.operation).toMatchObject({ kind: 'undo', state: 'applied' })
    expect(fake.deal(made[0].id)!.archived).toBe(true)
    expect(fake.deal('1000000009')!.archived).toBe(false)
  })

  it('reconciling a create on no record: an owner demoted while the outside is searched gets the missing answer (Codex round 2)', async () => {
    const member = { companyId: CO, userId: 'op-member', role: 'member' }
    const prepared = await services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', null, 'create_deal', { ...NEW_DEAL, title: '答えの来なかった案件' })
    expect(prepared.ok).toBe(true)
    fake.faults.failNextWrite(1, 503)
    const sent = await services.pluginOperations.executeApproved(owner, { userId: 'op-member', actorKind: 'human', conversationId: null }, prepared.value.payload, '確認した')
    const opId = sent.ok ? sent.value.id : sent.body.operation?.id
    expect(typeof opId).toBe('string')
    db.prepare('UPDATE plugin_operations SET created_at = ? WHERE company_id = ? AND id = ?').run(new Date(Date.now() - 2 * 60_000).toISOString(), CO, opId)
    // Demoted while the outside system is asked (its first request), still a member.
    arrival.on = () => { arrival.on = null; db.prepare("UPDATE memberships SET role = 'member' WHERE company_id = ? AND user_id = 'op-owner'").run(CO) }
    try {
      const r = await services.pluginOperations.reconcile(owner, 'sample-sales', opId)
      expect(r).toMatchObject({ ok: false, body: { code: 'OPERATION_RECORD_NOT_FOUND' } })
    } finally {
      arrival.on = null
      db.prepare("UPDATE memberships SET role = 'owner' WHERE company_id = ? AND user_id = 'op-owner'").run(CO)
    }
    expect(await services.pluginOperations.reconcile(owner, 'sample-sales', opId)).toMatchObject({ ok: true })
  })

  it('対応表を通しても、端数のある金額は外へ送れない：承認済みの作成でも、送る直前の確かめで何も送らない', async () => {
    const member = { companyId: CO, userId: 'op-member', role: 'member' }
    const prepared = await services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', null, 'create_deal', NEW_DEAL)
    expect(prepared.ok).toBe(true)
    // A request kept from before (or made by any other way): its stored outside amount is a fraction.
    const payload = { ...prepared.value.payload, create: { ...prepared.value.payload.create, properties: { ...prepared.value.payload.create.properties, amount: '1200000.5' } } }
    const real = services.plugins.active.bind(services.plugins)
    const spy = vi.spyOn(services.plugins, 'active').mockImplementation(async (...args: Json[]) => {
      const r = await (real as Json)(...args)
      if (!r.ok) return r
      const t = r.plugin.manifest.objects.deal.recordType
      const deal = r.plugin.types[t]
      return { ok: true, plugin: { ...r.plugin, types: { ...r.plugin.types, [t]: { ...deal, fields: { ...deal.fields, amount: { ...deal.fields.amount, money: true } } } } } }
    })
    const n = dealPosts()
    try {
      const sent = await services.pluginOperations.executeApproved(owner, { userId: 'op-member', actorKind: 'human', conversationId: null }, payload, '確認した')
      const row = sent.ok ? sent.value : sent.body.operation
      expect(row).toMatchObject({ state: 'failed' })
      expect(db.prepare('SELECT reason FROM plugin_operations WHERE company_id = ? AND id = ?').get(CO, row.id)).toEqual({ reason: 'not-whole-yen' })
    } finally { spy.mockRestore() }
    expect(dealPosts()).toBe(n)
  })

  it('executeApproved refuses without a reason, and when the requester is no longer a member', async () => {
    const member = { companyId: CO, userId: 'op-member', role: 'member' }
    const prepared = await services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', null, 'create_deal', NEW_DEAL)
    const n = dealPosts()
    expect(await services.pluginOperations.executeApproved(owner, { userId: 'op-member', actorKind: 'human', conversationId: null }, prepared.value.payload, ' '))
      .toMatchObject({ ok: false, body: { code: 'REASON_REQUIRED' } })
    expect(await services.pluginOperations.executeApproved(owner, { userId: 'op-gone', actorKind: 'human', conversationId: null }, prepared.value.payload, '理由'))
      .toMatchObject({ ok: false, body: { code: 'REQUESTER_NOT_MEMBER' } })
    expect(dealPosts()).toBe(n)
  })
})

describe('stage by approval (milestone 4): the approval seam for updates', () => {
  const member = { companyId: CO, userId: 'op-member', role: 'member' }
  const prepare = async (fields: Record<string, unknown>) => {
    const id = recordOf('1000000010') // assignee op-member
    // Bring in what HubSpot holds now (earlier tests change this deal there).
    await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})
    const r = await services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', id, 'update_deal', { expectedVersion: versionOf(id), fields })
    expect(r.ok).toBe(true)
    return r.value
  }
  const execute = (payload: Json, requester: Json = { userId: 'op-member', actorKind: 'human', conversationId: 'conv-op' }) =>
    services.pluginOperations.executeApproved(owner, requester, payload, '提案の段階に進んだことを確認')

  it('a stage change is APPROVAL_REQUIRED (no longer "not writable"); prepareApproval fixes the raw values before and after', async () => {
    const id = recordOf('1000000010')
    await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})
    const n = patches()
    expect(await services.pluginOperations.run(member, { kind: 'human' }, 'sample-sales', id, 'update_deal', update(id, { stage: 'final' })))
      .toMatchObject({ ok: false, body: { code: 'APPROVAL_REQUIRED', fields: ['stage'] } })
    const prepared = await prepare({ stage: 'final' })
    expect(prepared).toMatchObject({
      approver: 'self',
      payload: { operation: 'update_deal', externalId: '1000000010', changes: [{ field: 'stage', property: 'dealstage', after: 'final', rawBefore: 'presentationscheduled', rawAfter: 'decisionmakerboughtin' }] },
    })
    // Every field auto: no approval needed; an off field: refused.
    expect(await services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', id, 'update_deal', { expectedVersion: versionOf(id), fields: { next_step: 'x' } }))
      .toMatchObject({ ok: false, body: { code: 'APPROVAL_NOT_NEEDED' } })
    expect(patches()).toBe(n)
  })

  it('refuses when HubSpot\'s value changed since rawBefore — nothing sent', async () => {
    const prepared = await prepare({ stage: 'final' })
    fake.changeDealOutside('1000000010', { dealstage: 'qualifiedtobuy' })
    const n = patches()
    expect(await execute(prepared.payload)).toMatchObject({ ok: false, body: { code: 'CHANGED_OUTSIDE', current: { stage: 'qualifiedtobuy' } } })
    expect(patches()).toBe(n)
    fake.changeDealOutside('1000000010', { dealstage: 'presentationscheduled' })
  })

  it('refuses when the mapping version or the connection changed, or the field became off — nothing sent', async () => {
    const n = patches()
    const a = await prepare({ stage: 'final' })
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING })).ok).toBe(true)
    expect(await execute(a.payload)).toMatchObject({ ok: false, body: { code: 'APPROVAL_STALE' } })
    const b = await prepare({ stage: 'final' })
    expect(await execute({ ...b.payload, connectionId: 'another-connection' })).toMatchObject({ ok: false, body: { code: 'APPROVAL_STALE' } })
    // The field turned off under the same mapping version (only reachable by a forged plugin; the check holds anyway).
    const real = services.plugins.active.bind(services.plugins)
    const spy = vi.spyOn(services.plugins, 'active').mockImplementation(async (...args: Json[]) => {
      const r = await (real as Json)(...args)
      if (!r.ok) return r
      const deal = r.plugin.mapping.objects.deal
      return { ok: true, plugin: { ...r.plugin, mapping: { ...r.plugin.mapping, objects: { ...r.plugin.mapping.objects, deal: { ...deal, fields: { ...deal.fields, stage: { ...deal.fields.stage, write: false } } } } } } }
    })
    try {
      expect(await execute(b.payload)).toMatchObject({ ok: false, body: { code: 'FIELD_NOT_WRITABLE' } })
    } finally { spy.mockRestore() }
    expect(patches()).toBe(n)
  })

  it('sends exactly the payload\'s raw values (never re-translated); the ledger actor is the requester, a decision with the approver\'s reason', async () => {
    const prepared = await prepare({ stage: 'final' })
    // The fixed content says which raw value goes out; a translation of `after` would give decisionmakerboughtin.
    const payload = { ...prepared.payload, changes: [{ ...prepared.payload.changes[0], rawAfter: 'contractsent' }] }
    const n = patches()
    const done = await execute(payload, { userId: 'op-member', actorKind: 'ai', conversationId: 'conv-op', source: 'claude-code' })
    expect(done.ok).toBe(true)
    expect(done.value).toMatchObject({ kind: 'update', state: 'applied', approvedBy: 'op-owner', actorKind: 'ai' })
    expect(patches()).toBe(n + 1)
    expect(fake.deal('1000000010')!.properties.dealstage).toBe('contractsent')
    const entry = services.recordEngine.history(member, recordOf('1000000010')).value.entries.find((e: Json) => e.receipt?.operationId === done.value.id)
    expect(entry).toMatchObject({ actorId: 'op-member', actorKind: 'ai', isDecision: true, decision: { reason: '提案の段階に進んだことを確認' }, receipt: { approvedBy: 'op-owner' } })
    fake.changeDealOutside('1000000010', { dealstage: 'presentationscheduled' })
  })
})

describe('a write outside that breaks a rule of the record\'s type (shared/core/type-rules.ts): nothing is sent', () => {
  const member = { companyId: CO, userId: 'op-member', role: 'member' }
  const NEEDS = 'need: { next_step: 日程を決める }, say: 次の一歩を決めてください'
  const RULE = { confidence: `{ when: { confidence: a }, ${NEEDS} }`, stage: `{ when: { stage: final }, ${NEEDS} }` }
  const stored = () => (db.prepare("SELECT definition FROM record_types WHERE company_id = ? AND name = 'deal' AND version = 2").get(CO) as Json).definition as string
  const store = (definition: string) => db.prepare("UPDATE record_types SET definition = ? WHERE company_id = ? AND name = 'deal' AND version = 2").run(definition, CO)
  let plain = ''
  /** The deal type in force, as the plugin would have brought it with this rule. */
  function rule(one: string) {
    const text = readFileSync(join(PLUGIN_FIXTURES, 'sample-sales/types/deal.md'), 'utf8').replace('states: [open', `rules:\n  first: ${one}\nstates: [open`)
    const r = parseTypeFile('deal', text, { rules: true })
    if (!r.ok) throw new Error(r.errors.join())
    store(JSON.stringify(r.definition))
  }
  const sent = () => fake.requests.filter(r => r.method === 'PATCH' || r.method === 'POST' && r.path.endsWith('/deals')).length
  const unmet = (here: boolean) => ({ code: 'RULE_NOT_MET', unmet: [{ rule: 'first', missing: [{ field: 'next_step', here }] }] })
  let id = ''

  beforeAll(async () => {
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ACK })).ok).toBe(true)
    plain = stored()
    id = recordOf('1000000010')
    fake.changeDealOutside('1000000010', { juchu_kakudo: 'medium', hs_next_step: '見積もりを送る', dealstage: 'presentationscheduled' })
  })
  beforeEach(async () => {
    store(plain)
    await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})
  })
  afterAll(() => { store(plain); fake.changeDealOutside('1000000010', { juchu_kakudo: 'medium', hs_next_step: '見積もりを送る' }) })

  it('an update, a person\'s and the AI\'s: refused with what the same call may carry; given it, it goes', async () => {
    rule(RULE.confidence)
    const n = sent()
    expect(await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { confidence: 'a' }))).toMatchObject({ status: 409, body: unmet(true) })
    expect(await ai(await tokenFor('op-member'), 'POST', `/records/${id}/operations/update_deal`, update(id, { confidence: 'a' }))).toMatchObject({ status: 409, body: unmet(true) })
    expect(sent()).toBe(n)
    expect((await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { confidence: 'a', next_step: '日程を決める' }))).status).toBe(200)
    expect(sent()).toBe(n + 1)
  })

  it('a rule that needs someone\'s OK (ok_by): the one it names writes it themselves on ACB\'s screen, others are told whose OK', async () => {
    fake.changeDealOutside('1000000010', { juchu_kakudo: 'medium', hs_next_step: '見積もりを送る' })
    await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})
    rule('{ when: { confidence: a }, ok_by: role:sales_manager, say: 確度 A には責任者の OK が要ります }')
    const n = sent()
    const refused = await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { confidence: 'a' }))
    expect(refused).toMatchObject({ status: 409, body: { code: 'RULE_NOT_MET', unmet: [{ rule: 'first', ok: { by: 'role:sales_manager' } }] } })
    expect(await ai(await tokenFor('op-owner'), 'POST', `/records/${id}/operations/update_deal`, update(id, { confidence: 'a' }))).toMatchObject({ status: 409, body: { code: 'RULE_NOT_MET' } })
    expect(sent()).toBe(n)
    expect((await person('op-owner', 'POST', `/records/${id}/operations/update_deal`, update(id, { confidence: 'a' }))).status).toBe(200)
    expect(sent()).toBe(n + 1)
  })

  it('writing back the previous value, when what stands on it would no longer meet the rule', async () => {
    fake.changeDealOutside('1000000010', { juchu_kakudo: 'medium', hs_next_step: '見積もりを送る' })
    await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})
    rule(RULE.confidence)
    const first = await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: '日程を決める' }))
    expect((await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { confidence: 'a' }))).status).toBe(200)
    const n = sent()
    expect(await person('op-member', 'POST', `/operations/${first.body.data.operation.id}/undo`)).toMatchObject({ status: 409, body: unmet(false) })
    expect(sent()).toBe(n)
  })

  it('the rule put in while the outside is read before the write', async () => {
    fake.changeDealOutside('1000000010', { juchu_kakudo: 'medium', hs_next_step: '見積もりを送る' })
    await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})
    const n = sent()
    arrival.on = method => { if (method === 'GET') rule(RULE.confidence) }
    try {
      expect(await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { confidence: 'a' }))).toMatchObject({ status: 409, body: { code: 'RULE_NOT_MET' } })
    } finally { arrival.on = null }
    expect(sent()).toBe(n)
  })

  it('a field that reads the same outside property as the one written', async () => {
    const both = MAPPING.replace('    next_step:', '    purpose:    { from: juchu_kakudo, write: false }\n    next_step:')
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: both, acknowledgeAuto: ACK })).ok).toBe(true)
    try {
      await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})
      rule(`{ when: { purpose: high }, ${NEEDS} }`)
      const n = sent()
      expect(await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { confidence: 'a' }))).toMatchObject({ status: 409, body: { code: 'RULE_NOT_MET' } })
      expect(sent()).toBe(n)
    } finally { expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ACK })).ok).toBe(true) }
  })

  it('a change that needs an approval: refused before the request is made, and again when it is approved', async () => {
    const body = () => ({ expectedVersion: versionOf(id), fields: { stage: 'final' } })
    const prepared = await services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', id, 'update_deal', body())
    expect(prepared.ok).toBe(true)
    rule(RULE.stage)
    const n = sent()
    expect(await person('op-member', 'POST', `/records/${id}/operations/update_deal`, { ...body(), note: '見本' })).toMatchObject({ status: 409, body: unmet(true) })
    expect(await services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', id, 'update_deal', body())).toMatchObject({ ok: false, body: unmet(true) })
    expect(await services.pluginOperations.executeApproved(owner, { userId: 'op-member', actorKind: 'human', conversationId: null }, prepared.value.payload, '確かめた')).toMatchObject({ ok: false, body: unmet(false) })
    expect(sent()).toBe(n)
  })

  it('a record made outside through an approval: the same, at the request and at the approval', async () => {
    const NEW = { title: '見本の新しい案件', fields: { stage: 'final' }, folder: '営業部' }
    const prepared = await services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', null, 'create_deal', NEW)
    expect(prepared).toMatchObject({ ok: true })
    rule(RULE.stage)
    const n = sent()
    expect(await person('op-member', 'POST', '/create/create_deal', NEW)).toMatchObject({ status: 409, body: unmet(true) })
    expect(await services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', null, 'create_deal', NEW)).toMatchObject({ ok: false, body: unmet(true) })
    expect(await services.pluginOperations.executeApproved(owner, { userId: 'op-member', actorKind: 'human', conversationId: null }, prepared.value.payload, '確かめた')).toMatchObject({ ok: false, body: unmet(false) })
    expect(sent()).toBe(n)
  })

  it('a record made outside whose type needs an OK (ok_by): asked for without it; the approver\'s press is the OK only when it names them', async () => {
    const NEW = { title: '見本の OK の要る案件', fields: { stage: 'final' }, folder: '営業部' }
    rule('{ when: { stage: final }, ok_by: dept_manager, say: 決着には部署の責任者の OK が要ります }')
    const n = sent()
    const prepared = await services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', null, 'create_deal', NEW)
    expect(prepared).toMatchObject({ ok: true })
    // An owner's own press is the OK (as on ACB's own writes): it is made outside.
    const made = await services.pluginOperations.executeApproved(owner, { userId: 'op-member', actorKind: 'human', conversationId: null }, prepared.value.payload, '確かめた')
    expect(made.ok, JSON.stringify(made)).toBe(true)
    expect(sent()).toBe(n + 1)
    // The approver no longer has the role they pressed with by the time it would leave: not their OK, nothing sent.
    const again = await services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', null, 'create_deal', { ...NEW, title: '送る前に OK が消えた案件' })
    expect(again).toMatchObject({ ok: true })
    const ownerRole = (r: string) => db.prepare("UPDATE memberships SET role = ? WHERE company_id = ? AND user_id = 'op-owner'").run(r, CO)
    arrival.on = () => { arrival.on = null; ownerRole('member') }
    try {
      const r = await services.pluginOperations.executeApproved(owner, { userId: 'op-member', actorKind: 'human', conversationId: null }, again.value.payload, '確かめた')
      expect(r.ok).toBe(false)
    } finally {
      arrival.on = null
      ownerRole('owner')
    }
    expect(sent()).toBe(n + 1)
    // A change approved the same way: the approver's role is asked again right before the change leaves too.
    fake.changeDealOutside('1000000010', { juchu_kakudo: 'medium' })
    await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})
    const change = await services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', id, 'update_deal', { expectedVersion: versionOf(id), fields: { stage: 'final' } })
    expect(change).toMatchObject({ ok: true })
    // The approver loses the role after the change was judged and while it waits to leave (it is on its way: pending).
    const real = services.plugins.active.bind(services.plugins)
    const spy = vi.spyOn(services.plugins, 'active').mockImplementation(async (...args: Json[]) => {
      if (db.prepare("SELECT 1 FROM plugin_operations WHERE company_id = ? AND record_id = ? AND state = 'pending'").get(CO, id)) ownerRole('member')
      return (real as Json)(...args)
    })
    try {
      expect(await services.pluginOperations.executeApproved(owner, { userId: 'op-member', actorKind: 'human', conversationId: null }, change.value.payload, '確かめた')).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
    } finally {
      spy.mockRestore()
      ownerRole('owner')
    }
    expect(fake.deal('1000000010')!.properties.juchu_kakudo).toBe('medium')
  })

  it('an OK the asker may not give (ok_by: other:…): their own approval sends nothing, someone else\'s does; the one asked is never them', async () => {
    const NEW = (title: string) => ({ title, fields: { stage: 'final' }, folder: '営業部' })
    rule('{ when: { stage: final }, ok_by: other:admin, say: 決着には頼んだ本人のほかの管理者の OK が要ります }')
    const n = sent()
    const own = await services.pluginOperations.prepareApproval(owner, { kind: 'human' }, 'sample-sales', null, 'create_deal', NEW('見本の自分で頼んだ案件'))
    expect(own).toMatchObject({ ok: true })
    expect(await services.pluginOperations.executeApproved(owner, { userId: owner.userId, actorKind: 'human', conversationId: null }, own.value.payload, '確かめた')).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
    expect(sent()).toBe(n)
    const asked = await services.approvals.request(owner, { kind: 'human' }, 'sample-sales', null, 'create_deal', NEW('見本の自分で頼む案件'))
    if (asked.ok) {
      expect(asked.value.approval).toMatchObject({ viewerMayApprove: false })
      expect(asked.value.approval.approver).not.toBe(owner.userId)
    } else expect(asked).toMatchObject({ body: { code: 'NO_APPROVER' } })
    expect((await services.pluginOperations.executeApproved(owner, { userId: 'op-member', actorKind: 'human', conversationId: null }, own.value.payload, '確かめた')).ok).toBe(true)
    expect(sent()).toBe(n + 1)
  })

  it('the record changed while the write waited to leave: asked once more, nothing sent, an approved request stays', async () => {
    fake.changeDealOutside('1000000010', { juchu_kakudo: 'medium', hs_next_step: '見積もりを送る' })
    await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})
    const own = (value: string | null) => db.prepare("UPDATE record_state SET fields = json_set(fields, '$.purpose', ?) WHERE company_id = ? AND record_id = ?").run(value, CO, id)
    const prepared = await services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', id, 'update_deal', { expectedVersion: versionOf(id), fields: { stage: 'final' } })
    expect(prepared.ok).toBe(true)
    // Someone empties the field ACB alone holds once the write is recorded, before it leaves.
    const real = services.plugins.active.bind(services.plugins)
    const spy = vi.spyOn(services.plugins, 'active').mockImplementation(async (...args: Json[]) => {
      if (db.prepare("SELECT 1 FROM plugin_operations WHERE company_id = ? AND record_id = ? AND state = 'pending'").get(CO, id)) own(null)
      return (real as Json)(...args)
    })
    const n = sent()
    try {
      own('研修')
      rule('{ when: { confidence: a }, need: { purpose: { filled: true } }, say: 目的を入れてください }')
      expect(await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { confidence: 'a' }))).toMatchObject({ status: 409, body: { code: 'RULE_NOT_MET', unmet: [{ missing: [{ field: 'purpose', here: false }] }] } })
      own('研修')
      rule('{ when: { stage: final }, need: { purpose: { filled: true } }, say: 目的を入れてください }')
      expect(await services.pluginOperations.executeApproved(owner, { userId: 'op-member', actorKind: 'human', conversationId: null }, prepared.value.payload, '確かめた')).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
    } finally { spy.mockRestore() }
    expect(sent()).toBe(n)
  })

  it('a value the record would not keep does not count as given', async () => {
    rule('{ when: { confidence: a }, need: { purpose: { filled: true }, next_step: { filled: true } }, say: 見本 }')
    const n = sent()
    db.prepare("UPDATE record_state SET fields = json_set(fields, '$.purpose', '研修', '$.next_step', null) WHERE company_id = ? AND record_id = ?").run(CO, id)
    fake.changeDealOutside('1000000010', { hs_next_step: '' })
    expect(await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { confidence: 'a', next_step: 'あ'.repeat(501) }))).toMatchObject({ status: 409, body: unmet(true) })
    expect(sent()).toBe(n)
  })

  it('writing back a previous value ACB cannot read is not taken for the value it replaces', async () => {
    try {
      fake.changeDealOutside('1000000010', { juchu_kakudo: 'medium', hs_next_step: '日程を決める' })
      await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})
      const w = await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { confidence: 'a' }))
      expect(w.status).toBe(200)
      // The mapping no longer lists 「medium」.
      expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING.replace('medium: b, ', ''), acknowledgeAuto: ACK })).ok).toBe(true)
      rule('{ when: { next_step: 日程を決める }, need: { confidence: a }, say: 見本 }')
      const n = sent()
      expect(await person('op-member', 'POST', `/operations/${w.body.data.operation.id}/undo`)).toMatchObject({ status: 409, body: { code: 'RULE_NOT_MET' } })
      expect(sent()).toBe(n)
    } finally { expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ACK })).ok).toBe(true) }
  })

  it('two fields reading one outside property: the record as written and as read back must both meet the rule', async () => {
    const both = MAPPING.replace('    next_step:', '    purpose:    { from: juchu_kakudo, write: false }\n    next_step:')
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: both, acknowledgeAuto: ACK })).ok).toBe(true)
    try {
      fake.changeDealOutside('1000000010', { juchu_kakudo: 'medium', hs_next_step: '見積もりを送る' })
      await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})
      // Met once read back (purpose becomes high with it), not by the record as the write leaves it.
      rule('{ when: { confidence: a }, need: { purpose: high }, say: 見本 }')
      const n = sent()
      expect(await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { confidence: 'a' }))).toMatchObject({ status: 409, body: { code: 'RULE_NOT_MET' } })
      expect(sent()).toBe(n)
    } finally { expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ACK })).ok).toBe(true) }
  })

  it('an approval asked for while the outside already holds what is missing brings it in first', async () => {
    fake.changeDealOutside('1000000010', { juchu_kakudo: 'medium', hs_next_step: '見積もりを送る' })
    await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})
    rule(RULE.stage)
    fake.changeDealOutside('1000000010', { hs_next_step: '日程を決める' })
    const ask = () => services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', id, 'update_deal', { expectedVersion: versionOf(id), fields: { stage: 'final' } })
    expect(await ask()).toMatchObject({ ok: false, body: { code: 'VERSION_CONFLICT' } })
    expect(await ask()).toMatchObject({ ok: true })
  })

  it('a record made outside: a rule put in while it waited to leave stops it, and the request stays', async () => {
    const NEW = { title: '見本のあとから止まる案件', fields: { stage: 'final' }, folder: '営業部' }
    const prepared = await services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', null, 'create_deal', NEW)
    expect(prepared).toMatchObject({ ok: true })
    const real = services.plugins.active.bind(services.plugins)
    const spy = vi.spyOn(services.plugins, 'active').mockImplementation(async (...args: Json[]) => {
      if (db.prepare("SELECT 1 FROM plugin_operations WHERE company_id = ? AND operation = 'create_deal' AND state = 'pending'").get(CO)) rule(RULE.stage)
      return (real as Json)(...args)
    })
    const n = sent()
    try {
      expect(await services.pluginOperations.executeApproved(owner, { userId: 'op-member', actorKind: 'human', conversationId: null }, prepared.value.payload, '確かめた')).toMatchObject({ ok: false, body: unmet(false) })
    } finally { spy.mockRestore() }
    expect(sent()).toBe(n)
  })

  it('what is changed outside is still brought in', async () => {
    rule(RULE.confidence)
    fake.changeDealOutside('1000000010', { juchu_kakudo: 'high', hs_next_step: '見積もりを送る' })
    expect((await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})).status).toBe(200)
    expect(JSON.parse((db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).fields)).toMatchObject({ confidence: 'a' })
  })

  it('a create is asked the rules of all it writes, the value ACB adds to find it again too', async () => {
    const saved = await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING.replace('    assignee:', '    purpose:    { from: acb_operation_id, write: false }\n    assignee:'), acknowledgeAuto: ACK })
    expect(saved.ok, JSON.stringify(saved)).toBe(true)
    try {
      rule(`{ when: { purpose: { ne: なし } }, ${NEEDS} }`)
      const n = fake.requests.filter(r => r.method === 'POST' && /\/deals$/.test(r.path)).length
      const prepared = await services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', null, 'create_deal', { title: '規則の確かめ（例示商事）', fields: { stage: 'proposal' } })
      expect(prepared.ok, JSON.stringify(prepared)).toBe(true)
      expect(await services.pluginOperations.executeApproved(owner, { userId: 'op-member', actorKind: 'human', conversationId: null }, prepared.value.payload, '確かめた')).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
      expect(fake.requests.filter(r => r.method === 'POST' && /\/deals$/.test(r.path)).length).toBe(n)
    } finally {
      expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ACK })).ok).toBe(true)
    }
  })
})

describe('the stage moves by itself except to or from a closing stage; the assignee is told (owner 2026-11-06)', () => {
  const member = { companyId: CO, userId: 'op-member', role: 'member' }
  const other = { companyId: CO, userId: 'op-other', role: 'member' }
  const DEAL = '1000000010' // assignee op-member
  const CLOSING = `${MAPPING}policy:\n  stage: auto\nclosing_stages: [final]\n`
  const noticesOf = (who: Json) => services.notifications.list(who).value.items as Json[]
  const aiChanges = (who: Json) => noticesOf(who).filter(n => n.kind === 'ai_changed')
  const morningText = () => noticesOf(member).find(n => n.kind === 'morning_summary')?.text as string | undefined
  const atQuote = async () => {
    fake.changeDealOutside(DEAL, { dealstage: 'presentationscheduled' })
    await person('op-member', 'POST', `/records/${recordOf(DEAL)}/operations/refresh_deal`, {})
  }

  it('without closing stages the stage cannot be automatic; with them it is saved (acknowledged)', async () => {
    const refused = await services.plugins.saveMapping(owner, 'sample-sales', { text: `${MAPPING}policy:\n  stage: auto\n`, acknowledgeAuto: [...ACK, 'stage'] })
    expect(JSON.stringify(refused)).toContain('closing_stages')
    const saved = await services.plugins.saveMapping(owner, 'sample-sales', { text: CLOSING, acknowledgeAuto: [...ACK, 'stage'] })
    expect(saved.ok, JSON.stringify(saved)).toBe(true)
    // What earlier tests' AI changed is 確かめた here (read), so the counts below are this block's.
    services.notifications.markRead(member, { all: true })
  })

  it("the AI moves the stage between open stages at once; the assignee alone is told what changed and why, and undoes it", async () => {
    await atQuote()
    const id = recordOf(DEAL)
    const before = aiChanges(member).length
    const n = patches()
    const token = await tokenFor('op-member')
    const r = await ai(token, 'POST', `/records/${id}/operations/update_deal`, update(id, { stage: 'proposal' }, '先方が提案からやり直したいと言ったため（議事録 11/6）'))
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.data.operation.state).toBe('applied')
    expect(patches()).toBe(n + 1)
    expect(fake.deal(DEAL)!.properties.dealstage).toBe('qualifiedtobuy')
    // Told although it was their own AI: what changed (by label), the reason, and the way back.
    const notice = aiChanges(member)
    expect(notice.length).toBe(before + 1)
    expect(notice[0]).toMatchObject({ recordId: id, aiChange: { pluginId: 'sample-sales', operationId: r.body.data.operation.id, undone: false } })
    expect(notice[0].text).toContain('段階')
    expect(notice[0].text).toContain('先方が提案からやり直したい')
    // Their own AI is 「AI」 (no name of their own), and each change comes as it is read, for the inbox's line.
    expect(notice[0].text).toMatch(/^AI が「/)
    expect(notice[0].aiChange.shown).toEqual([expect.stringMatching(/^段階 .+ → .+$/)])
    // What it changed and where it wrote, for the inbox's 「1か所直しました（…）」 (by the type's label and the outside's name).
    expect(notice[0].aiChange.changed).toEqual(['段階'])
    expect(typeof notice[0].aiChange.place).toBe('string')
    // Every place, the outside system first; no company spreadsheet is approved here, so it alone (`place` kept for older apps).
    expect(notice[0].aiChange.places).toEqual([notice[0].aiChange.place])
    // Not the assignee: nothing, though they read the deal.
    expect(aiChanges(other).some(x => x.recordId === id)).toBe(false)
    // The morning summary lists it until it is 確かめた.
    const today = (await import('../../src/services/notifications')).companyNow(Date.now(), 'Asia/Tokyo').slice(0, 10)
    db.prepare("INSERT INTO notifications (company_id, id, user_id, kind, record_id, record_version, action, dedupe_key, created_at) VALUES (?, 'op-morning', 'op-member', 'morning_summary', '', 0, '', ?, ?)")
      .run(CO, `morning_summary:${today}`, new Date().toISOString())
    expect(morningText()).toContain('AI が変えた・まだ確かめていない')
    // The assignee writes it back from the notice.
    const undo = await person('op-member', 'POST', `/operations/${r.body.data.operation.id}/undo`)
    expect(undo.body.data.operation.state).toBe('applied')
    expect(fake.deal(DEAL)!.properties.dealstage).toBe('presentationscheduled')
    // Written back: still says where it wrote (the inbox sums up only the changes standing).
    expect(aiChanges(member)[0]).toMatchObject({ aiChange: { undone: true, places: [notice[0].aiChange.place] } })
    expect(morningText()).not.toContain('AI が変えた')
  })

  it("an unread change keeps the morning summary's section; opening the notice (確かめた) clears it", async () => {
    await atQuote()
    const id = recordOf(DEAL)
    const r = await ai(await tokenFor('op-member'), 'POST', `/records/${id}/operations/update_deal`, update(id, { stage: 'first_meeting' }, '初回の打合せをやり直すことになったため'))
    expect(r.body.data.operation.state).toBe('applied')
    expect(morningText()).toContain('AI が変えた・まだ確かめていない 1件')
    const notice = aiChanges(member).find(x => x.aiChange?.operationId === r.body.data.operation.id)
    expect(services.notifications.markRead(member, { ids: [notice.id] }).value.changed).toBe(1)
    expect(morningText()).not.toContain('AI が変えた')
    // Losing access to the deal hides the notice too (checked when read).
    db.prepare("UPDATE scope_rules SET can_read = 0 WHERE company_id = ? AND id = 'op-r2'").run(CO)
    try {
      expect(aiChanges(member).some(x => x.recordId === id)).toBe(false)
      // Nor any place it wrote, under any notice.
      expect(JSON.stringify(noticesOf(member).filter(x => x.recordId === id))).not.toContain('places')
    } finally { db.prepare("UPDATE scope_rules SET can_read = 1 WHERE company_id = ? AND id = 'op-r2'").run(CO) }
    await person('op-member', 'POST', `/operations/${r.body.data.operation.id}/undo`)
  })

  it("someone else's AI changed the deal: its assignee is told and may write it back; another member may not", async () => {
    await atQuote()
    const id = recordOf(DEAL)
    const r = await ai(await tokenFor('op-owner'), 'POST', `/records/${id}/operations/update_deal`, update(id, { stage: 'proposal' }, '責任者として段階を見直したため'))
    expect(r.body.data.operation.state, JSON.stringify(r.body)).toBe('applied')
    expect(aiChanges(member).find(x => x.aiChange?.operationId === r.body.data.operation.id)?.text).toContain('の AIが')
    expect(await person('op-other', 'POST', `/operations/${r.body.data.operation.id}/undo`)).toMatchObject({ status: 403, body: { code: 'NOT_ALLOWED' } })
    const undo = await person('op-member', 'POST', `/operations/${r.body.data.operation.id}/undo`)
    expect(undo.body.data?.operation.state, JSON.stringify(undo.body)).toBe('applied')
    expect(fake.deal(DEAL)!.properties.dealstage).toBe('presentationscheduled')
  })

  it('a move to a closing stage, or away from one, is still an approval request (person route, AI token, the seam), at least a department manager', async () => {
    await atQuote()
    const id = recordOf(DEAL)
    const n = patches()
    const byPerson = await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { stage: 'final' }))
    expect(byPerson, JSON.stringify(byPerson.body)).toMatchObject({ status: 202, body: { data: { outcome: 'approval-requested', approval: { approverRule: 'dept_manager' } } } })
    const byAi = await ai(await tokenFor('op-member'), 'POST', `/records/${id}/operations/update_deal`, update(id, { stage: 'final' }, '先方が発注を決めたため'))
    expect(byAi).toMatchObject({ status: 202, body: { data: { outcome: 'approval-requested' } } })
    const prepared = await services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', id, 'update_deal', { expectedVersion: versionOf(id), fields: { stage: 'final' } })
    expect(prepared).toMatchObject({ ok: true, value: { approver: 'dept_manager' } })
    // An open move needs none.
    expect(await services.pluginOperations.prepareApproval(member, { kind: 'human' }, 'sample-sales', id, 'update_deal', { expectedVersion: versionOf(id), fields: { stage: 'proposal' } }))
      .toMatchObject({ ok: false, body: { code: 'APPROVAL_NOT_NEEDED' } })
    // Away from a closing stage (reopening a won deal) asks too.
    fake.changeDealOutside(DEAL, { dealstage: 'decisionmakerboughtin' })
    await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})
    const reopen = await ai(await tokenFor('op-member'), 'POST', `/records/${id}/operations/update_deal`, update(id, { stage: 'proposal' }, '先方が見直すと言ったため'))
    expect(reopen).toMatchObject({ status: 202, body: { data: { outcome: 'approval-requested' } } })
    expect(patches()).toBe(n)
    await atQuote()
    // Back to the mapping the other tests use.
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ACK })).ok).toBe(true)
  })
})

describe('creates and approvals keep keys and other companies out', () => {
  it('no key value in any operation record or ledger entry', () => {
    const rows = JSON.stringify(db.prepare('SELECT * FROM plugin_operations').all()) + JSON.stringify(db.prepare('SELECT * FROM record_ledger').all())
    expect(rows).not.toContain(KEY)
    expect(rows).not.toContain('pat-fake')
  })
})

describe('access taken away while the outside system answers (second authorization review #3)', () => {
  const takeAway = () => db.prepare("DELETE FROM scope_rules WHERE company_id = ? AND id = 'op-r2'").run(CO)
  const giveBack = () => db.prepare(`INSERT OR IGNORE INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'op-r2', 'op-s-sales', 'user', 'op-member', 1, 1, ?)`).run(CO, ts())
  const dealGets = (externalId: string) => fake.requests.filter(r => r.method === 'GET' && r.path.endsWith(`/deals/${externalId}`)).length

  it('refresh: taken away during the account check or before a retry, nothing more is asked; any time, the ordinary missing-record answer', async () => {
    const id = recordOf('1000000001')
    try {
      // During the account check: nothing more goes out, and the answer is a missing record's.
      const before = dealGets('1000000001')
      arrival.on = (method, path) => { if (!path.includes('/deals/')) { arrival.on = null; takeAway() } }
      const r = await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})
      expect(r).toMatchObject({ status: 404, body: { code: 'RECORD_NOT_FOUND' } })
      expect(dealGets('1000000001')).toBe(before)
      giveBack()
      // During the deal's own read: the answer read for them is not handed out.
      arrival.on = (method, path) => { if (method === 'GET' && path.endsWith('/deals/1000000001')) { arrival.on = null; takeAway() } }
      const r2 = await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})
      expect(r2).toMatchObject({ status: 404, body: { code: 'RECORD_NOT_FOUND' } })
      expect(JSON.stringify(r2.body)).not.toContain('1000000001')
      giveBack()
      // Between a failed read and its retry: the check before each request stops the retry.
      const gets = dealGets('1000000001')
      arrival.on = (method, path) => { if (method === 'GET' && path.endsWith('/deals/1000000001')) { arrival.on = null; fake.faults.failNext(1, 503); takeAway() } }
      const r3 = await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})
      expect(r3).toMatchObject({ status: 404, body: { code: 'RECORD_NOT_FOUND' } })
      expect(dealGets('1000000001')).toBe(gets + 1)
    } finally {
      arrival.on = null
      giveBack()
    }
  })

  it('an update: taken away while HubSpot writes, the answer is the ordinary missing record (no operation, no title, no changes)', async () => {
    const id = recordOf('1000000001')
    try {
      const n = patches()
      arrival.on = (method) => { if (method === 'PATCH') { arrival.on = null; takeAway() } }
      const r = await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: '取り上げられた後の答え' }))
      // The write itself went out before (it was allowed then); what comes back is not shown.
      expect(patches()).toBe(n + 1)
      expect(r).toMatchObject({ status: 404, body: { code: 'RECORD_NOT_FOUND' } })
      expect(r.body.operation).toBeUndefined()
      expect(JSON.stringify(r.body)).not.toContain('取り上げられた後の答え')
      // What was sent is not lost: the refusal carries it apart from the body (a run's key keeps it, so it is never sent twice).
      giveBack()
      arrival.on = (method) => { if (method === 'PATCH') { arrival.on = null; takeAway() } }
      const direct = await services.pluginOperations.run({ companyId: CO, userId: 'op-member', role: 'member' }, { kind: 'human' }, 'sample-sales', id, 'update_deal', update(id, { next_step: 'もう一度だけ' }))
      expect(direct).toMatchObject({ ok: false, body: { code: 'RECORD_NOT_FOUND' }, effect: { state: 'done', ref: { kind: 'plugin-operation', id: expect.any(String) } } })
      expect(Object.keys(direct.body).sort()).toEqual(['code', 'error'])
    } finally {
      arrival.on = null
      giveBack()
    }
  })
  it('the mapping changed right after the plugin was read for the last check: the write is not sent (Codex follow-up round 1)', async () => {
    const id = recordOf('1000000001')
    const mv = () => (db.prepare("SELECT mapping_version AS v FROM plugin_installs WHERE company_id = ? AND plugin_id = 'sample-sales'").get(CO) as Json).v as number
    const kept = mv()
    let armed = false
    const real = services.plugins.active.bind(services.plugins)
    const spy = vi.spyOn(services.plugins, 'active').mockImplementation(async (...a: Json[]) => {
      const r = await (real as (...x: Json[]) => Promise<Json>)(...a)
      if (armed) { armed = false; db.prepare("UPDATE plugin_installs SET mapping_version = mapping_version + 1 WHERE company_id = ? AND plugin_id = 'sample-sales'").run(CO) }
      return r
    })
    const n = patches()
    try {
      // The outside read before the write: from then, the next plugin read is followed at once by a new mapping.
      arrival.on = (method, path) => { if (method === 'GET' && path.endsWith('/deals/1000000001')) { arrival.on = null; armed = true } }
      const r = await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: '読み替え表が変わった後' }))
      expect(patches()).toBe(n)
      expect(r.status).toBeGreaterThanOrEqual(400)
    } finally {
      arrival.on = null
      spy.mockRestore()
      db.prepare("UPDATE plugin_installs SET mapping_version = ? WHERE company_id = ? AND plugin_id = 'sample-sales'").run(kept, CO)
    }
  })

  it('the AI\'s token revoked while the outside system is read before the write: nothing is sent (follow-up round 3)', async () => {
    const id = recordOf('1000000001')
    const token = await tokenFor('op-member')
    const n = patches()
    try {
      arrival.on = (method, path) => {
        if (method === 'GET' && path.endsWith('/deals/1000000001')) { arrival.on = null; db.prepare("UPDATE record_ai_tokens SET revoked_at = ? WHERE company_id = ? AND conversation_id = 'conv-op'").run(ts(), CO) }
      }
      const r = await ai(token, 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: '取り消された後の書き込み' }))
      expect(patches()).toBe(n)
      expect(r.status).toBeGreaterThanOrEqual(400)
      expect(JSON.stringify(r.body)).not.toContain('取り消された後の書き込み')
    } finally {
      arrival.on = null
    }
  })

  it('the AI\'s token revoked while a refresh reads the outside system: nothing of it is written (Codex follow-up round 3)', async () => {
    const id = recordOf('1000000003')
    fake.changeDealOutside('1000000003', { hs_next_step: '取り消し後の取り込み' })
    const token = await tokenFor('op-member')
    const v = versionOf(id)
    try {
      arrival.on = (method, path) => {
        if (method === 'GET' && path.endsWith('/deals/1000000003')) { arrival.on = null; db.prepare("UPDATE record_ai_tokens SET revoked_at = ? WHERE company_id = ? AND conversation_id = 'conv-op'").run(ts(), CO) }
      }
      const r = await ai(token, 'POST', `/records/${id}/operations/refresh_deal`, {})
      expect(r.status).toBeGreaterThanOrEqual(400)
      expect(versionOf(id)).toBe(v)
    } finally {
      arrival.on = null
    }
  })

  it('the connection renewed (or the key replaced) while the outside system is read before the write: nothing is sent on the old one (follow-up round 3)', async () => {
    const id = recordOf('1000000001')
    const connector = (db.prepare("SELECT plugin_id, connection_id FROM plugin_installs WHERE company_id = ? AND plugin_id = 'sample-hub'").get(CO) as Json)
    // Right after the last awaited check read the plugin (as if renewed during the host lookup): only the synchronous
    // part asked after DNS can see it.
    let armed = false
    const real = services.plugins.active.bind(services.plugins)
    const spy = vi.spyOn(services.plugins, 'active').mockImplementation(async (...a: Json[]) => {
      const r = await (real as (...x: Json[]) => Promise<Json>)(...a)
      if (armed) { armed = false; db.prepare('UPDATE plugin_installs SET connection_id = ? WHERE company_id = ? AND plugin_id = ?').run('conn-renewed', CO, connector.plugin_id) }
      return r
    })
    const n = patches()
    try {
      arrival.on = (method, path) => { if (method === 'GET' && path.endsWith('/deals/1000000001')) { arrival.on = null; armed = true } }
      const r = await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: '繋ぎ直しの後の書き込み' }))
      expect(patches()).toBe(n)
      expect(r.status).toBeGreaterThanOrEqual(400)
    } finally {
      arrival.on = null
      spy.mockRestore()
      db.prepare('UPDATE plugin_installs SET connection_id = ? WHERE company_id = ? AND plugin_id = ?').run(connector.connection_id, CO, connector.plugin_id)
    }
  })

  /** A deal someone made in the outside system only (ACB does not have it yet): its id. */
  const dealMadeOutside = async (dealname: string, pipeline = 'default') => {
    const res = await fake.app.request('https://api.hubapi.com/crm/v3/objects/deals', {
      method: 'POST', headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ properties: { dealname, pipeline, dealstage: 'appointmentscheduled' } }),
    })
    expect(res.status).toBe(201)
    return (await res.json() as Json).id as string
  }
  const linked = (externalId: string) => db.prepare("SELECT record_id FROM plugin_external_links WHERE company_id = ? AND object = 'deal' AND external_id = ?").get(CO, externalId) as Json

  it('similar deals: one made only in the outside system is brought in first and shown, so it is not made twice', async () => {
    const opMember = { companyId: CO, userId: 'op-member', role: 'member' as const }
    const outsideId = await dealMadeOutside('ゼミ研修 北の架空大学')
    expect(linked(outsideId)).toBeUndefined()
    const r = await services.pluginOperations.similarRecords(opMember, 'sample-sales', 'create_deal', { title: 'ゼミ研修（北の架空大学）', meetingId: null })
    expect(r.ok).toBe(true)
    const id = linked(outsideId)?.record_id
    expect(id).toBeTruthy()
    expect(r.value.items).toContainEqual(expect.objectContaining({ recordId: id, title: 'ゼミ研修 北の架空大学', matchedBy: 'outside' }))
    // Asked again: it is the record already here (nothing is made twice).
    const again = await services.pluginOperations.similarRecords(opMember, 'sample-sales', 'create_deal', { title: 'ゼミ研修（北の架空大学）', meetingId: null })
    expect(again.value.items.filter((x: Json) => x.recordId === id)).toHaveLength(1)
    expect(db.prepare("SELECT COUNT(*) AS n FROM plugin_external_links WHERE company_id = ? AND object = 'deal' AND external_id = ?").get(CO, outsideId)).toEqual({ n: 1 })
  })

  it('a list reading a create request (決めること\'s sets, `glance`) looks nothing up outside and writes nothing; it says what the card says', async () => {
    const opMember = { companyId: CO, userId: 'op-member', role: 'member' as const }
    const made = await person('op-member', 'POST', '/create/create_deal', { title: 'ゼミ研修（西の架空高校）', fields: { stage: 'proposal' } })
    const id = made.body.data.approval.id as string
    // Made outside after the request was asked: the card would look it up and bring it in; a list must not.
    const outsideId = await dealMadeOutside('ゼミ研修 西の架空高校')
    const outside = fake.requests.length
    const rows = () => db.prepare('SELECT (SELECT COUNT(*) FROM records) + (SELECT COUNT(*) FROM plugin_external_links) AS n').get() as Json
    const before = rows()
    const glance = services.approvals.glance(opMember, id)
    // Anything it started would have reached the outside system by now.
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(fake.requests.length).toBe(outside)
    expect(rows()).toEqual(before)
    expect(linked(outsideId)).toBeUndefined()
    const card = await services.approvals.get(opMember, id)
    const { id: cid, state, pluginId, operation, hash, viewerMayApprove, approver } = card.value.approval
    // Whom it waits for is told by both alike: the list names nobody the card does not.
    expect(approver).toEqual(expect.any(String))
    expect(glance).toEqual({ id: cid, state, pluginId, operation, hash, viewerMayApprove, approver, outcome: null })
    // What the list was kept from: the card did look outside.
    expect(fake.requests.length).toBeGreaterThan(outside)
    // Someone who may not read it gets nothing, as from the card.
    expect(services.approvals.glance({ companyId: CO, userId: 'op-reader', role: 'member' }, id)).toBeNull()
  })

  it('similar deals: taken away while the outside deal is read, nothing of it is brought in or shown', async () => {
    const opMember = { companyId: CO, userId: 'op-member', role: 'member' as const }
    const outsideId = await dealMadeOutside('ゼミ研修 南の架空大学')
    try {
      arrival.on = (method, path) => { if (method === 'GET' && path.endsWith(`/deals/${outsideId}`)) { arrival.on = null; takeAway() } }
      const r = await services.pluginOperations.similarRecords(opMember, 'sample-sales', 'create_deal', { title: 'ゼミ研修（南の架空大学）', meetingId: null })
      expect(linked(outsideId)).toBeUndefined()
      expect(JSON.stringify(r)).not.toContain('南の架空大学')
    } finally {
      arrival.on = null
      giveBack()
    }
  })

  it('similar deals: an outside match that cannot be read now is not said to be checked', async () => {
    const opMember = { companyId: CO, userId: 'op-member', role: 'member' as const }
    const outsideId = await dealMadeOutside('ゼミ研修 中央の架空大学')
    try {
      arrival.on = (method, path) => { if (method === 'GET' && path.endsWith(`/deals/${outsideId}`)) { arrival.on = null; fake.faults.failNext(1, 403) } }
      const r = await services.pluginOperations.similarRecords(opMember, 'sample-sales', 'create_deal', { title: 'ゼミ研修（中央の架空大学）', meetingId: null })
      expect(r.ok).toBe(true)
      expect(linked(outsideId)).toBeUndefined()
      expect(r.value.outside).toBe('unavailable')
    } finally {
      arrival.on = null
      fake.faults.reset()
    }
  })

  it('similar deals: one brought in comes without its links (their records are not written for the person), and costs one read', async () => {
    const opMember = { companyId: CO, userId: 'op-member', role: 'member' as const }
    const res = await fake.app.request('https://api.hubapi.com/crm/v3/objects/deals', {
      method: 'POST', headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ properties: { dealname: 'ゼミ研修 港の架空大学', pipeline: 'default', dealstage: 'appointmentscheduled' }, associations: [{ to: { id: '2000000003' }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 5 }] }] }),
    })
    expect(res.status).toBe(201)
    const outsideId = (await res.json() as Json).id as string
    const asIs = await fake.app.request(`https://api.hubapi.com/crm/v3/objects/deals/${outsideId}?associations=companies`, { headers: { authorization: `Bearer ${KEY}` } })
    expect((await asIs.json() as Json).associations.companies.results).toHaveLength(1)
    const companyGets = () => fake.requests.filter(q => q.method === 'GET' && q.path.includes('/companies/')).length
    const dealGetsNow = () => fake.requests.filter(q => q.method === 'GET' && q.path.endsWith(`/deals/${outsideId}`)).length
    const before = companyGets()
    const dealsBefore = dealGetsNow()
    const r = await services.pluginOperations.similarRecords(opMember, 'sample-sales', 'create_deal', { title: 'ゼミ研修（港の架空大学）', meetingId: null })
    const id = linked(outsideId)?.record_id
    expect(r.value.items.map((x: Json) => x.recordId)).toContain(id)
    expect(companyGets()).toBe(before)
    expect(db.prepare('SELECT COUNT(*) AS n FROM record_links WHERE company_id = ? AND source_id = ?').get(CO, id)).toEqual({ n: 0 })
    expect(dealGetsNow() - dealsBefore).toBe(1)
  })

  it('similar deals: an outside match whose read answers another deal is not brought in as that one', async () => {
    const opMember = { companyId: CO, userId: 'op-member', role: 'member' as const }
    const outsideId = await dealMadeOutside('ゼミ研修 丘の架空大学')
    const other = recordOf('1000000001')
    const otherVersion = versionOf(other)
    fake.faults.answerGetWithOther('deals', outsideId, '1000000001')
    const r = await services.pluginOperations.similarRecords(opMember, 'sample-sales', 'create_deal', { title: 'ゼミ研修（丘の架空大学）', meetingId: null })
    expect(r.ok).toBe(true)
    expect(linked(outsideId)).toBeUndefined()
    expect(versionOf(other)).toBe(otherVersion)
    expect(r.value.outside).toBe('unavailable')
  })

  it('similar deals: at most as many outside deals are brought in as can be shown', async () => {
    const opMember = { companyId: CO, userId: 'op-member', role: 'member' as const }
    const ids: string[] = []
    for (let i = 1; i <= SIMILAR_MAX + 2; i++) ids.push(await dealMadeOutside(`ゼミ合宿 西の架空大学 第${i}回`))
    const r = await services.pluginOperations.similarRecords(opMember, 'sample-sales', 'create_deal', { title: 'ゼミ合宿（西の架空大学）', meetingId: null })
    expect(r.ok).toBe(true)
    expect(ids.filter(id => linked(id))).toHaveLength(SIMILAR_MAX)
    expect(ids.reduce((n, id) => n + fake.requests.filter(q => q.method === 'GET' && q.path.endsWith(`/deals/${id}`)).length, 0)).toBe(SIMILAR_MAX)
  })

  it('similar deals: one in a pipeline the import does not take is not brought in', async () => {
    const opMember = { companyId: CO, userId: 'op-member', role: 'member' as const }
    const outsideId = await dealMadeOutside('ゼミ研修 東の架空大学')
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING.replace('pipelines: [default]', 'pipelines: [presales]'), acknowledgeAuto: ACK })).ok).toBe(true)
    try {
      const r = await services.pluginOperations.similarRecords(opMember, 'sample-sales', 'create_deal', { title: 'ゼミ研修（東の架空大学）', meetingId: null })
      expect(r.ok).toBe(true)
      expect(linked(outsideId)).toBeUndefined()
    } finally {
      expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ACK })).ok).toBe(true)
    }
  })

  it('similar deals and a deal\'s contacts: taken away while the outside system is searched or read, none of it is handed out (Codex round 1)', async () => {
    const opMember = { companyId: CO, userId: 'op-member', role: 'member' as const }
    try {
      arrival.on = (method, path) => { if (method === 'POST' && path.includes('/search')) { arrival.on = null; takeAway() } }
      const r = await services.pluginOperations.similarRecords(opMember, 'sample-sales', 'create_deal', { title: 'リーダー研修（例示製作所）', meetingId: null })
      expect(r.ok && r.value.items.map(s => s.recordId)).not.toContain(recordOf('1000000009'))
      giveBack()
      arrival.on = (method, path) => { if (method === 'GET' && path.endsWith('/deals/1000000001')) { arrival.on = null; takeAway() } }
      expect(await services.pluginImport.recordContacts(opMember, recordOf('1000000001'))).toMatchObject({ ok: false })
    } finally {
      arrival.on = null
      giveBack()
    }
  })

  it('a deal\'s contacts: the connector\'s read taken away while the deal is read, no contact is asked or answered (Codex round 2)', async () => {
    const opMember = { companyId: CO, userId: 'op-member', role: 'member' as const }
    let connectorRead = true
    const spy = vi.spyOn(services.plugins, 'readAllowed').mockImplementation(() => connectorRead)
    try {
      arrival.on = (method, path) => { if (method === 'GET' && path.endsWith('/deals/1000000001')) { arrival.on = null; connectorRead = false } }
      const asked = fake.requests.length
      expect(await services.pluginImport.recordContacts(opMember, recordOf('1000000001'))).toMatchObject({ ok: false })
      expect(fake.requests.slice(asked).filter(r => r.path.includes('/contacts/'))).toHaveLength(0)
    } finally {
      arrival.on = null
      spy.mockRestore()
    }
  })

  it('a deal\'s contacts handed to a caller that awaits something else: once the plugin is turned off, they are no longer offered (follow-up round 3)', async () => {
    const opMember = { companyId: CO, userId: 'op-member', role: 'member' as const }
    const got = await services.pluginImport.recordContacts(opMember, recordOf('1000000001'))
    expect(got.ok).toBe(true)
    expect(got.still()).toBe(true)
    try {
      db.prepare("UPDATE plugin_installs SET enabled = 0 WHERE company_id = ? AND plugin_id = 'sample-sales'").run(CO)
      expect(got.still()).toBe(false)
    } finally {
      db.prepare("UPDATE plugin_installs SET enabled = 1 WHERE company_id = ? AND plugin_id = 'sample-sales'").run(CO)
    }
  })

  it('the AI\'s token revoked while HubSpot writes: the missing-record answer, nothing of the operation (Codex round 2)', async () => {
    const id = recordOf('1000000001')
    const token = await tokenFor('op-member')
    try {
      arrival.on = (method) => { if (method === 'PATCH') { arrival.on = null; db.prepare('UPDATE record_ai_tokens SET revoked_at = ? WHERE company_id = ? AND user_id = ?').run(ts(), CO, 'op-member') } }
      const r = await ai(token, 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: '取り消されたトークンの答え' }))
      expect(r).toMatchObject({ status: 404, body: { code: 'RECORD_NOT_FOUND' } })
      expect(JSON.stringify(r.body)).not.toContain('取り消されたトークンの答え')
    } finally {
      arrival.on = null
    }
  })

  it('an update that changes nothing outside: taken away while HubSpot is read, the missing answer, not the record\'s version (Codex round 2)', async () => {
    const id = recordOf('1000000001')
    const same = await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: '同じ値にする' }))
    expect(same.status, JSON.stringify(same.body)).toBe(200)
    try {
      arrival.on = (method, path) => { if (method === 'GET' && path.endsWith('/deals/1000000001')) { arrival.on = null; takeAway() } }
      const r = await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: '同じ値にする' }))
      expect(r).toMatchObject({ status: 404, body: { code: 'RECORD_NOT_FOUND' } })
    } finally {
      arrival.on = null
      giveBack()
    }
  })

  it('a conflict read from the outside system: taken away meanwhile, the outside values are not named (Codex round 1)', async () => {
    const id = recordOf('1000000001')
    try {
      fake.changeDealOutside('1000000001', { hs_next_step: '外で書き換えた秘密の値' })
      arrival.on = (method, path) => { if (method === 'GET' && path.endsWith('/deals/1000000001')) { arrival.on = null; takeAway() } }
      const r = await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: '書きたい値' }))
      expect(r).toMatchObject({ status: 404, body: { code: 'RECORD_NOT_FOUND' } })
      expect(JSON.stringify(r.body)).not.toContain('外で書き換えた秘密の値')
    } finally {
      arrival.on = null
      giveBack()
    }
  })
})

describe('the meeting a change rests on (「元の会議」) is kept with the decision', () => {
  const materialsAt = (id: string) => JSON.parse((db.prepare('SELECT decision FROM record_ledger WHERE company_id = ? AND record_id = ? AND version = ?').get(CO, id, versionOf(id)) as Json).decision).materials
  // The meeting (as the minutes intake makes it) the member reads; narrowed in a test, put back after each.
  let meeting = ''
  let writer: Json
  const source = () => meeting
  const narrow = (column: 'personal_owner', value: string | null) => db.prepare(`UPDATE records SET ${column} = ? WHERE company_id = ? AND id = ?`).run(value, CO, source())
  beforeAll(async () => {
    const { createServiceRecordWriter } = await import('../../src/services/record-engine')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
    const { systemClock, randomIds } = await import('../../src/adapters/system')
    writer = createServiceRecordWriter({
      companyData: sqliteCompanyData(db), transactions: sqliteTransactions(db), clock: systemClock, ids: randomIds,
      isMember: () => true, roleOf: () => 'member', notify: () => {},
    })
    const made = writer.create(CO, { type: 'meeting', title: '初回の打ち合わせ', folder: '営業部', state: 'received', fields: { assignee: 'op-member' }, actor: { id: 'op-member', kind: 'human', source: null } })
    if (!made.ok) throw new Error(JSON.stringify(made))
    meeting = made.record.id
  })
  afterEach(() => { narrow('personal_owner', null) })
  // Earlier tests leave HubSpot changed outside: bring it in first, so each write here starts from the deal as it is.
  const fresh = async (externalId: string) => {
    const id = recordOf(externalId)
    expect((await person('op-member', 'POST', `/records/${id}/operations/refresh_deal`, {})).status).toBe(200)
    return id
  }

  it('a meeting the actor reads: kept at its version now, for the AI and for a person; another kind of record, not', async () => {
    const id = await fresh('1000000001')
    const r = await ai(await tokenFor('op-member'), 'POST', `/records/${id}/operations/update_deal`, { ...update(id, { next_step: '会議を受けて' }), basis: { meetingId: source(), quote: '来週デモ' } })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(materialsAt(id)).toEqual([{ kind: 'record', id: source(), version: versionOf(source()) }])
    const p = await person('op-member', 'POST', `/records/${id}/operations/update_deal`, { ...update(id, { next_step: '人が会議を受けて' }), basis: { meetingId: source() } })
    expect(p.status, JSON.stringify(p.body)).toBe(200)
    expect(materialsAt(id)).toEqual([{ kind: 'record', id: source(), version: versionOf(source()) }])
    // A deal the member reads is no meeting.
    const deal = await person('op-member', 'POST', `/records/${id}/operations/update_deal`, { ...update(id, { next_step: '別の案件を受けて' }), basis: { meetingId: recordOf('1000000002') } })
    expect(deal.status, JSON.stringify(deal.body)).toBe(200)
    expect(materialsAt(id)).toEqual([])
  })

  it('one the actor cannot read: the change goes through without it', async () => {
    const id = await fresh('1000000001')
    narrow('personal_owner', 'op-owner')
    const r = await person('op-member', 'POST', `/records/${id}/operations/update_deal`, { ...update(id, { next_step: '見えない会議' }), basis: { meetingId: source() } })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(materialsAt(id)).toEqual([])
  })

  it('an owner demoted while it is sent: by the access they hold now', async () => {
    const id = await fresh('1000000001')
    // A meeting in a place nobody but owners / admins reads.
    db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('op-s-board', ?, '営業部/役員', 'folder', ?)`).run(CO, ts())
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'op-r-board', 'op-s-board', 'everyone', NULL, 0, 0, ?)`).run(CO, ts())
    const made = writer.create(CO, { type: 'meeting', title: '役員の打ち合わせ', folder: '営業部/役員', state: 'received', fields: {}, actor: { id: 'op-owner', kind: 'human', source: null } })
    if (!made.ok) throw new Error(JSON.stringify(made))
    const board = made.record.id as string
    const kept = await person('op-owner', 'POST', `/records/${id}/operations/update_deal`, { ...update(id, { next_step: '役員会を受けて' }), basis: { meetingId: board } })
    expect(kept.status, JSON.stringify(kept.body)).toBe(200)
    expect(materialsAt(id)).toEqual([{ kind: 'record', id: board, version: versionOf(board) }])
    arrival.answered = method => { if (method === 'PATCH') { arrival.answered = null; db.prepare("UPDATE memberships SET role = 'member' WHERE company_id = ? AND user_id = 'op-owner'").run(CO) } }
    try {
      const before = versionOf(id)
      // Sent and written all the same (the answer is for whoever reads the deal now: no longer them).
      await person('op-owner', 'POST', `/records/${id}/operations/update_deal`, { ...update(id, { next_step: '役員会をもう一度受けて' }), basis: { meetingId: board } })
      expect(versionOf(id)).toBe(before + 1)
    } finally {
      arrival.answered = null
      db.prepare("UPDATE memberships SET role = 'owner' WHERE company_id = ? AND user_id = 'op-owner'").run(CO)
    }
    expect(materialsAt(id)).toEqual([])
  })

  it('it is asked again when the entry is written (after the send): read no longer, or no member any more, by then — not kept', async () => {
    // Once it has been sent (the answer on its way back), the meeting becomes the owner's alone.
    const id = await fresh('1000000002')
    arrival.answered = method => { if (method === 'PATCH') { arrival.answered = null; narrow('personal_owner', 'op-owner') } }
    try {
      const r = await person('op-member', 'POST', `/records/${id}/operations/update_deal`, { ...update(id, { next_step: '送ったあとに' }), basis: { meetingId: source() } })
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      expect(r.body.data.operation.state).toBe('applied')
    } finally { arrival.answered = null }
    expect(materialsAt(id)).toEqual([])
    narrow('personal_owner', null)
    // The member is removed from the company while it is sent.
    const row = db.prepare('SELECT * FROM memberships WHERE company_id = ? AND user_id = ?').get(CO, 'op-member') as Json
    arrival.answered = method => { if (method === 'PATCH') { arrival.answered = null; db.prepare('DELETE FROM memberships WHERE id = ?').run(row.id) } }
    try {
      const before = versionOf(id)
      await person('op-member', 'POST', `/records/${id}/operations/update_deal`, { ...update(id, { next_step: '外されたあとに' }), basis: { meetingId: source() } })
      // Written all the same (it was sent), as its own entry.
      expect(versionOf(id)).toBe(before + 1)
    } finally {
      arrival.answered = null
      db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(row.id, row.user_id, row.company_id, row.role, row.created_at, row.updated_at)
    }
    const last = db.prepare('SELECT action, decision FROM record_ledger WHERE company_id = ? AND record_id = ? ORDER BY version DESC LIMIT 1').get(CO, id) as Json
    expect(last.action).toBe('sample-sales.update_deal')
    expect(JSON.parse(last.decision).materials).toEqual([])
  })
})

describe('a new connection', () => {
  it('a change made on the old connection is never written back through the new one', async () => {
    const id = recordOf('1000000002')
    const w = await person('op-member', 'POST', `/records/${id}/operations/update_deal`, update(id, { next_step: '古い接続で書いた' }))
    expect(w.body.data.operation.state).toBe('applied')
    expect(services.pluginImport.renewConnection(owner, 'sample-hub').ok).toBe(true)
    const n = patches()
    expect(await person('op-member', 'POST', `/operations/${w.body.data.operation.id}/undo`)).toMatchObject({ status: 409, body: { code: 'ACCOUNT_CHANGED' } })
    expect(patches()).toBe(n)
  })
})
