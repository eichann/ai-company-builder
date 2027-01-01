/**
 * End-to-end: outbound mail (milestone 4 G8, `.claude/rules/outbound-mail.md`) against the fake
 * Google and the fake HubSpot behind the practice redirect, the way staging runs it — the
 * server's own routes, a session for the member and a record token for their AI.
 *
 * What it protects (each guard mutation-checked, see the PR):
 * - the AI drafts but can never send: no records-ai path sends, resolves, discards or adds an
 *   address; the session routes refuse a record token; the generic record action refuses it;
 * - recipients are verified: the AI passes refs only; a ref no source offers is refused;
 * - the hash on screen must be the current version's, or nothing is sent (the fake has 0 mails);
 * - every recipient is re-read at its source right before sending: an attendee removed from the
 *   calendar since drafting → nothing sent; a source that cannot be read → nothing sent;
 * - the send is never retried: a lost answer is `unknown` with exactly one mail in Gmail;
 * - no header injection through the subject or a typed address;
 * - another company's draft id (or another member's) answers the same 404 and changes nothing;
 * - the body is gone 30 days after sending (fake clock), the hash / subject / Gmail id stay;
 * - a draft unchanged for 90 days loses its files' copies (only its own, only its company's), says
 *   so in plain words, and a send of it stops with nothing sent;
 * - no access or refresh token in any answer, log line or table; no subject, body or address
 *   in any log line.
 */
import { openChatReplyToSend, openMailToSend, type ChatReplyToSend, type MailToSend } from '../../src/services/approved-content'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { rmSync } from 'fs'
import { createHash, randomBytes } from 'crypto'
import type { AddressInfo } from 'net'
import { serve, type ServerType } from '@hono/node-server'
import type { FakeGoogle } from '../fakes/google/fake-google'
import { GOOGLE_SEED, defaultGoogleSeed } from '../fakes/google/seed'
import { createFakeHubSpot, type FakeHubSpot } from '../fakes/hubspot/fake-hubspot'
import { enableSampleSales, putSampleHub } from '../helpers/plugin-packages'
import { withRecordText } from '../helpers/record-text'
import { holdPoints } from '../helpers/hold'
import { vaultDown } from '../helpers/vault-down'
import { KekUnavailableError } from '../../src/ports/secret-cipher'
import { sendOutcomeOf } from '../../../shared/core/send-outcome'
import { ALREADY_SENT_OLD_APP_TEXT, awaitReplyDefault } from '../../../shared/core/mail'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { jsonRequest } from '../helpers/json-request'
import { startPracticeGoogle } from '../helpers/practice-google'
import { addCompany, turnOnRecords } from '../helpers/company-rows'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const EMAILS: Record<string, string> = {
  'm-owner': 'owner@div.example',
  'm-sato': GOOGLE_SEED.member,
  'm-tanaka': GOOGLE_SEED.colleague,
  'm-other-owner': 'boss@other.example',
  'm-kato': 'kato@div.example',
}
const NAMES: Record<string, string> = { 'm-owner': '阿部', 'm-sato': '佐藤 健', 'm-tanaka': '田中', 'm-other-owner': '他社', 'm-kato': '加藤' }
// `of`: each request's user, fixed at its first read (the answer gate reads it again after the handler; requests overlap here).
const currentUser = vi.hoisted(() => ({ id: null as string | null, of: new WeakMap<Request, string | null>() }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async (req: Request) => {
    if (!currentUser.of.has(req)) currentUser.of.set(req, currentUser.id)
    const id = currentUser.of.get(req)
    return id ? { id: id, email: `${id}@x`, name: id, image: null, emailVerified: true } : null
  }),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) =>
    new Map(ids.filter(id => EMAILS[id]).map(id => [id, { email: EMAILS[id], name: NAMES[id] }]))),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'mail-co'
const OTHER = 'mail-other'
const PUBLIC = 'http://localhost:13002'
const CLIENT_ID = '123456789012-mailclient.apps.googleusercontent.com'
const SECRET = 'fake-google-secret-NOT-REAL-mail-0123456789'
const HUB_KEY = 'pat-fake-NOT-REAL-mail-0123456789'
const MAPPING = `
deal:
  visible_to_folder: 営業部
  import:
    pipelines: [default]
  fields:
    title:      { from: dealname, write: false }
    next_step:  { from: hs_next_step, write: true }
policy:
  next_step: auto
`
const ts = () => new Date().toISOString()

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any, services: any, db: any
let google: FakeGoogle
let hub: FakeHubSpot
let stopGoogle: () => Promise<void>
let hubServer: ServerType
let shelfDir: string
const logLines: string[] = []
const answers: string[] = []
const owner = { companyId: CO, userId: 'm-owner', role: 'owner' }
let bundleId: string
let meetingId: string

async function call(opts: { user?: string | null; token?: string; method: string; path: string; body?: unknown }) {
  currentUser.id = opts.user ?? null
  const r = await jsonRequest(app, `${PUBLIC}${opts.path}`, opts)
  answers.push(r.text)
  return r
}
const C = (co = CO) => `/api/companies/${co}`
const person = (user: string, method: string, path: string, body?: unknown) => call({ user, method, path: `${C()}${path}`, body })
const ai = (token: string, method: string, path: string, body?: unknown) => call({ token, method, path: `/api/records-ai${path}`, body })

async function tokenFor(user: string): Promise<string> {
  const r = await call({ user, method: 'POST', path: `${C()}/me/record-tokens`, body: { conversationId: 'conv-mail', agent: 'claude-code', scope: 'act' } })
  if (r.status !== 201) throw new Error(JSON.stringify(r.body))
  return r.body.data.token
}

/** 「Google で許可」 all the way through the fake. */
async function allow(user: string, features: string[]) {
  google.signIn({ email: EMAILS[user] })
  const r = await call({ user, method: 'POST', path: `${C()}/me/google/connect`, body: { features } })
  expect(r.status, r.text).toBe(200)
  const res = await fetch(r.body.data.authorizeUrl, { redirect: 'manual' })
  const back = new URL(res.headers.get('location')!)
  const page = await call({ method: 'GET', path: `/api/oauth/google/callback${back.search}` })
  expect(page.status, page.text).toBe(200)
}

const sentCount = () => google.sent.length
const stateOf = (id: string) => (db.prepare('SELECT state, fields, version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json)
const pick = (recipients: Json[], source: string, email: string) => recipients.find(r => r.source === source && r.email === email)

beforeAll(async () => {
  const seed = defaultGoogleSeed()
  // 加藤: a third member of the meeting (who reads a sent mail).
  seed.users.push({ email: 'kato@div.example', sub: '110000000000000000009', name: '加藤', givenName: '', familyName: '加藤', hd: 'div.example' })
  hub = createFakeHubSpot()
  hub.addKey(HUB_KEY)
  hubServer = serve({ fetch: hub.app.fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise(r => setTimeout(r, 50))
  shelfDir = makeTempDir('acb-mail-shelf-')
  putSampleHub(shelfDir)
  ;({ google, stop: stopGoogle } = await startPracticeGoogle({
    publicUrl: PUBLIC, clients: [{ clientId: CLIENT_ID, clientSecret: SECRET }], fake: { seed },
    env: { PLUGINS_DIR: shelfDir, ACB_FAKE_HUBSPOT_URL: `http://127.0.0.1:${(hubServer.address() as AddressInfo).port}` },
  }))
  for (const level of ['log', 'warn', 'error', 'info'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logLines.push(args.map(String).join(' ')) })
  }
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const { Hono } = await import('hono')
  const { requestLog } = await import('../../src/lib/request-log')
  app = new Hono()
  app.use('*', requestLog())
  app.route('/api/companies/:companyId', (await import('../../src/routes/google')).googleRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/records')).recordsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/plugins')).pluginsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/outbound-mail')).outboundMailRoute)
  app.route('/api/records-ai', (await import('../../src/routes/records-ai')).recordsAiRoute)
  app.route('/api/oauth', (await import('../../src/routes/oauth')).oauthRoute)
  await services.pluginShelf.load()

  addCompany(db, CO, { 'm-owner': 'owner', 'm-sato': 'member', 'm-tanaka': 'member' })
  addCompany(db, OTHER, { 'm-other-owner': 'owner' })
  const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
  for (const co of [CO, OTHER]) {
    await turnOnRecords(db, co)
  }
  // Google: the company's client, on.
  expect((await person('m-owner', 'PUT', '/google/client', { clientId: CLIENT_ID, clientSecret: SECRET, domain: GOOGLE_SEED.internalDomain })).status).toBe(200)
  // HubSpot: the plugin on, read scope 佐藤, deals imported.
  const audience = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }
  const key = (await services.keyBroker.create(owner, { service: 'hubspot', displayName: 'HubSpot', secret: HUB_KEY, audience })).value.keys[0].id
  await enableSampleSales(services.plugins, owner)
  expect((await services.plugins.install(owner, 'sample-hub', { version: '0.1.0', keyId: key })).ok).toBe(true)
  const saved = await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ['next_step'] })
  expect(saved.ok, JSON.stringify(saved)).toBe(true)
  expect((await services.plugins.setReadScope(owner, 'sample-hub', { userIds: ['m-sato'] })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: true })).ok).toBe(true)
  expect((await person('m-owner', 'POST', '/plugins/sample-sales/import')).status).toBe(200)
  bundleId = (db.prepare("SELECT record_id FROM plugin_external_links WHERE company_id = ? AND external_id = '1000000001' AND object = 'deal'").get(CO) as Json).record_id
  // The minutes of the sales meeting (made by the minutes service in G7; here through the service writer).
  const { createServiceRecordWriter } = await import('../../src/services/record-engine')
  const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
  const { systemClock, randomIds } = await import('../../src/adapters/system')
  const writer = createServiceRecordWriter({
    companyData: sqliteCompanyData(db), transactions: sqliteTransactions(db), clock: systemClock, ids: randomIds,
    isMember: () => true, roleOf: () => 'member', notify: () => {},
  })
  const made = writer.create(CO, {
    type: 'meeting', title: '商談', folder: '営業部', state: 'received',
    fields: { assignee: 'm-sato', source_ref: JSON.stringify({ conference: GOOGLE_SEED.salesConference, event: GOOGLE_SEED.salesEvent, docs: [] }), external_count: 2 },
    links: { bundle: [bundleId] }, actor: { id: 'm-sato', kind: 'human', source: null },
  })
  expect(made.ok, JSON.stringify(made)).toBe(true)
  meetingId = (made as Json).record.id
})

afterAll(async () => {
  await stopGoogle()
  hub.close()
  await new Promise(r => hubServer.close(r))
  rmSync(shelfDir, { recursive: true, force: true })
})

/** The Japanese date `offset` days from now: a date to wait until is never written down, it would pass. */
const day = (offset: number) => new Date(Date.now() + offset * 24 * 3600_000 + 9 * 3600_000).toISOString().slice(0, 10)

describe('outbound mail', () => {
  let token: string
  let draft: Json
  let recipients: Json[]

  it('the verified recipients: external calendar attendees, the deal\'s HubSpot contacts, members; refs are stable', async () => {
    await allow('m-sato', ['minutes'])
    token = await tokenFor('m-sato')
    const r = await ai(token, 'POST', '/outbound-recipients', { meetingId })
    expect(r.status, r.text).toBe(200)
    recipients = r.body.data.recipients
    expect(r.body.data.unreadable).toEqual([])
    const rows = recipients.map((x: Json) => `${x.source}:${x.email}`).sort()
    expect(rows).toEqual([
      `calendar:${GOOGLE_SEED.customerSuzuki}`, `calendar:${GOOGLE_SEED.customerYamaguchi}`,
      `hubspot:${GOOGLE_SEED.customerSuzuki}`, `hubspot:${GOOGLE_SEED.customerYamaguchi}`,
      `member:${EMAILS['m-owner']}`, `member:${EMAILS['m-tanaka']}`,
    ])
    // The member's own address and the internal attendee are not offered; nobody has been written to yet.
    expect(recipients.every((x: Json) => x.ref.match(/^r[0-9a-f]{24}$/))).toBe(true)
    expect(pick(recipients, 'calendar', GOOGLE_SEED.customerSuzuki).firstTime).toBe(true)
    expect(pick(recipients, 'member', EMAILS['m-tanaka']).firstTime).toBe(false)
    const again = await ai(token, 'POST', '/outbound-recipients', { meetingId })
    expect(again.body.data.recipients.map((x: Json) => x.ref)).toEqual(recipients.map((x: Json) => x.ref))
  })

  it('the meeting stops being theirs while the calendar is read: no calendar address is handed out (authorization review follow-up)', async () => {
    const seen = google.requests.length
    google.faults.delayMs = 300
    const fieldsNow = () => (db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, meetingId) as Json).fields as string
    const kept = fieldsNow()
    try {
      const pending = ai(token, 'POST', '/outbound-recipients', { meetingId })
      for (let i = 0; i < 200 && google.requests.length === seen; i++) await new Promise(r => setTimeout(r, 10))
      // Still readable (営業部), no longer its assignee or an attendee: the calendar's right is gone.
      db.prepare('UPDATE record_state SET fields = ? WHERE company_id = ? AND record_id = ?').run(JSON.stringify({ ...JSON.parse(kept), assignee: 'm-tanaka' }), CO, meetingId)
      const r = await pending
      expect(r.status, r.text).toBe(200)
      expect(r.body.data.recipients.filter((x: Json) => x.source === 'calendar')).toEqual([])
      expect(r.body.data.unreadable).toContain('calendar')
    } finally {
      google.faults.delayMs = 0
      db.prepare('UPDATE record_state SET fields = ? WHERE company_id = ? AND record_id = ?').run(kept, CO, meetingId)
    }
  })

  it('the member\'s calendar permission revoked while the calendar is read: no calendar address is handed out (follow-up round 3)', async () => {
    const seen = google.requests.length
    google.faults.delayMs = 300
    const grant = db.prepare("SELECT status, refresh_token_sealed AS sealed FROM connector_grants WHERE company_id = ? AND provider = 'google' AND user_id = 'm-sato'").get(CO) as Json
    try {
      const pending = ai(token, 'POST', '/outbound-recipients', { meetingId })
      for (let i = 0; i < 200 && google.requests.length === seen; i++) await new Promise(r => setTimeout(r, 10))
      db.prepare("UPDATE connector_grants SET status = 'revoked', refresh_token_sealed = NULL WHERE company_id = ? AND provider = 'google' AND user_id = 'm-sato'").run(CO)
      const r = await pending
      expect(r.status, r.text).toBe(200)
      expect(r.body.data.recipients.filter((x: Json) => x.source === 'calendar')).toEqual([])
      expect(r.body.data.unreadable).toContain('calendar')
    } finally {
      google.faults.delayMs = 0
      db.prepare("UPDATE connector_grants SET status = ?, refresh_token_sealed = ? WHERE company_id = ? AND provider = 'google' AND user_id = 'm-sato'").run(grant.status, grant.sealed, CO)
    }
    expect((await ai(token, 'POST', '/outbound-recipients', { meetingId })).body.data.recipients.some((x: Json) => x.source === 'calendar')).toBe(true)
  })

  it('the AI\'s token revoked while the calendar is read: 401, no address handed out (the answer gate, Codex follow-up round 3)', async () => {
    const own = await tokenFor('m-sato')
    const seen = google.requests.length
    google.faults.delayMs = 300
    try {
      const pending = ai(own, 'POST', '/outbound-recipients', { meetingId })
      for (let i = 0; i < 200 && google.requests.length === seen; i++) await new Promise(r => setTimeout(r, 10))
      db.prepare('UPDATE record_ai_tokens SET revoked_at = ? WHERE company_id = ? AND user_id = ? AND revoked_at IS NULL').run(ts(), CO, 'm-sato')
      const r = await pending
      expect(r.status).toBe(401)
      expect(r.text).not.toContain(GOOGLE_SEED.customerSuzuki)
    } finally {
      google.faults.delayMs = 0
      token = await tokenFor('m-sato')
    }
  })

  it('the meeting made owner-only while the recipients are read: the draft is placed as the meeting is now (its owner only)', async () => {
    const refs = (await ai(token, 'POST', '/outbound-recipients', { meetingId })).body.data.recipients
    const to = [pick(refs, 'calendar', GOOGLE_SEED.customerSuzuki).ref]
    const seen = google.requests.length
    google.faults.delayMs = 300
    const kept = db.prepare('SELECT personal_owner FROM records WHERE company_id = ? AND id = ?').get(CO, meetingId) as Json
    try {
      const pending = ai(token, 'POST', '/outbound', { meetingId, toRefs: to, subject: '狭まった会議', body: '本文' })
      for (let i = 0; i < 200 && google.requests.length === seen; i++) await new Promise(r => setTimeout(r, 10))
      db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run('m-sato', CO, meetingId)
      const r = await pending
      expect(r.status, r.text).toBe(201)
      expect((db.prepare('SELECT personal_owner FROM records WHERE company_id = ? AND id = ?').get(CO, r.body.data.draft.id) as Json).personal_owner).toBe('m-sato')
    } finally {
      google.faults.delayMs = 0
      db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run(kept.personal_owner, CO, meetingId)
    }
  })

  it('the recipients read while the member is removed from the company: nothing is handed out (second authorization review #3, Codex round 1)', async () => {
    const seen = google.requests.length
    google.faults.delayMs = 300
    const row = db.prepare('SELECT * FROM memberships WHERE company_id = ? AND user_id = ?').get(CO, 'm-sato') as Json
    try {
      const pending = ai(token, 'POST', '/outbound-recipients', { meetingId })
      for (let i = 0; i < 200 && google.requests.length === seen; i++) await new Promise(r => setTimeout(r, 10))
      db.prepare('DELETE FROM memberships WHERE company_id = ? AND user_id = ?').run(CO, 'm-sato')
      const r = await pending
      expect(r.status).toBe(404)
      expect(r.text).not.toContain(GOOGLE_SEED.customerSuzuki)
    } finally {
      google.faults.delayMs = 0
      db.prepare('INSERT OR IGNORE INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(row.id, row.user_id, row.company_id, row.role, row.created_at, row.updated_at)
    }
    expect((await ai(token, 'POST', '/outbound-recipients', { meetingId })).status).toBe(200)
  })

  it('the AI drafts with refs; an address no source offers cannot be added by the AI (no route, no field)', async () => {
    const to = [pick(recipients, 'calendar', GOOGLE_SEED.customerSuzuki).ref, pick(recipients, 'hubspot', GOOGLE_SEED.customerYamaguchi).ref]
    const cc = [pick(recipients, 'member', EMAILS['m-tanaka']).ref]
    const forged = `r${'0'.repeat(24)}`
    const refused = await ai(token, 'POST', '/outbound', { meetingId, toRefs: [forged], subject: '件名', body: '本文' })
    expect([refused.status, refused.body.code]).toEqual([400, 'RECIPIENT_NOT_OFFERED'])
    // An address in the body of the request is not a recipient (refs only); a raw address as a ref is refused.
    const raw = await ai(token, 'POST', '/outbound', { meetingId, toRefs: ['evil@attacker.example'], to: ['evil@attacker.example'], subject: '件名', body: '本文' })
    expect(raw.status).toBe(400)

    const made = await ai(token, 'POST', '/outbound', {
      meetingId, toRefs: to, ccRefs: cc, to: ['evil@attacker.example'],
      subject: '本日はありがとうございました', body: '鈴木様\n\n本日はありがとうございました。\n資料: https://example.com/doc\n',
    })
    expect(made.status, made.text).toBe(201)
    draft = made.body.data.draft
    expect(draft).toMatchObject({ state: 'draft', version: 1, from: GOOGLE_SEED.member, linkCount: 1, bundleId, meetingId, lastChangedBy: 'ai' })
    expect(draft.hash).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(draft.to.map((x: Json) => [x.source, x.email])).toEqual([['calendar', GOOGLE_SEED.customerSuzuki], ['hubspot', GOOGLE_SEED.customerYamaguchi]])
    expect(draft.cc.map((x: Json) => [x.source, x.email])).toEqual([['member', EMAILS['m-tanaka']]])
    expect(JSON.stringify(draft)).not.toContain('attacker')
    // The record is the AI's (the credential decided) and holds the hash, not the body.
    const s = stateOf(draft.id)
    expect(JSON.parse(s.fields)).toMatchObject({ payload_hash: draft.hash, payload_version: 1, requested_by: 'm-sato', channel: 'email' })
    expect(s.fields).not.toContain('ありがとうございました。')
    const ledger = db.prepare('SELECT actor_kind FROM record_ledger WHERE company_id = ? AND record_id = ?').get(CO, draft.id) as Json
    expect(ledger.actor_kind).toBe('ai')
    // The AI has no way to add a typed address.
    expect((await ai(token, 'POST', `/outbound/${draft.id}/recipients`, { email: 'evil@attacker.example' })).status).toBe(404)
  })

  it('an AI token reaches no send path; nothing is sent', async () => {
    for (const [method, path] of [
      ['POST', `/outbound/${draft.id}/send`], ['POST', `/outbound/${draft.id}/resolve`], ['POST', `/outbound/${draft.id}/discard`],
      ['POST', `/outbound/${draft.id}`], ['PUT', `/outbound/${draft.id}/send`], ['POST', '/outbound/send'],
    ]) {
      const r = await ai(token, method, path, { hash: draft.hash, sent: true })
      expect(r.status, `${method} ${path}`).toBe(404)
    }
    // The session routes do not take a record token.
    const viaToken = await call({ token, method: 'POST', path: `${C()}/outbound/${draft.id}/send`, body: { hash: draft.hash } })
    expect(viaToken.status).toBe(401)
    // The generic record routes refuse to change a mail's state, for the AI and the person alike.
    const action = await ai(token, 'POST', `/item/${draft.id}/actions/send`, { expectedVersion: stateOf(draft.id).version })
    expect(action.status).toBe(403)
    expect(sentCount()).toBe(0)
    expect(stateOf(draft.id).state).toBe('draft')
  })

  it('the AI makes a new version; a stale version is refused', async () => {
    const stale = await ai(token, 'PUT', `/outbound/${draft.id}`, { expectedVersion: 0, body: 'x' })
    expect([stale.status, stale.body.code]).toEqual([409, 'VERSION_CONFLICT'])
    const v2 = await ai(token, 'PUT', `/outbound/${draft.id}`, { expectedVersion: 1, body: '鈴木様\n\n本日はありがとうございました。\n' })
    expect(v2.status, v2.text).toBe(200)
    expect(v2.body.data.draft).toMatchObject({ version: 2, linkCount: 0 })
    expect(v2.body.data.draft.hash).not.toBe(draft.hash)
    expect(v2.body.data.draft.to).toEqual(draft.to)
  })

  it('sending needs the member\'s permission to send mail (needsGoogleConsent: mail)', async () => {
    const now = (await person('m-sato', 'GET', `/outbound/${draft.id}`)).body.data.draft
    const r = await person('m-sato', 'POST', `/outbound/${draft.id}/send`, { hash: now.hash })
    expect([r.status, r.body.code, r.body.needsGoogleConsent]).toEqual([409, 'GOOGLE_CONSENT_NEEDED', 'mail'])
    expect(sentCount()).toBe(0)
    await allow('m-sato', ['mail'])
  })

  it('the hash shown must be the current version\'s: an old or malformed hash sends nothing', async () => {
    const old = await person('m-sato', 'POST', `/outbound/${draft.id}/send`, { hash: draft.hash })
    expect([old.status, old.body.code]).toEqual([409, 'CONTENT_CHANGED'])
    expect(old.body.draft.version).toBe(2)
    expect((await person('m-sato', 'POST', `/outbound/${draft.id}/send`, { hash: 'sha256:abc' })).status).toBe(400)
    expect((await person('m-sato', 'POST', `/outbound/${draft.id}/send`, {})).status).toBe(400)
    expect(sentCount()).toBe(0)
  })

  it('another company\'s draft id, or another member\'s, answers the same 404 and changes nothing', async () => {
    const missing = await call({ user: 'm-other-owner', method: 'GET', path: `${C(OTHER)}/outbound/outbound_message-0000000000000000` })
    const before = stateOf(draft.id)
    for (const [method, suffix, body] of [
      ['GET', '', undefined], ['PUT', '', { expectedVersion: 2, body: 'x' }], ['POST', '/send', { hash: `sha256:${'0'.repeat(64)}` }],
      ['POST', '/resolve', { sent: true }], ['POST', '/discard', {}], ['POST', '/recipients', { email: 'a@b.example' }], ['GET', '/recipients', undefined],
    ] as Array<[string, string, unknown]>) {
      const cross = await call({ user: 'm-other-owner', method, path: `${C(OTHER)}/outbound/${draft.id}${suffix}`, body })
      expect([cross.status, cross.body], `${method} ${suffix}`).toEqual([404, missing.body])
      const colleague = await person('m-tanaka', method, `/outbound/${draft.id}${suffix}`, body)
      expect(colleague.status, `colleague ${method} ${suffix}`).toBe(404)
    }
    expect(stateOf(draft.id)).toEqual(before)
    expect(db.prepare('SELECT COUNT(*) AS n FROM outbound_typed_recipients').get().n).toBe(0)
    expect(sentCount()).toBe(0)
    // Nor on any other road while it is a draft (security review 2026-12-13 #7): its subject is the author's alone.
    const theirs = await person('m-tanaka', 'POST', '/records/query', { type: 'outbound_message' })
    expect(theirs.status).toBe(200)
    expect(JSON.stringify(theirs.body)).not.toContain(draft.id)
    expect(JSON.stringify(theirs.body)).not.toContain('本日はありがとうございました')
    expect((await person('m-tanaka', 'GET', `/records/item/${draft.id}`)).status).toBe(404)
    expect(JSON.stringify((await person('m-sato', 'POST', '/records/query', { type: 'outbound_message' })).body)).toContain(draft.id)
  })

  it('no header injection: a subject with a line break or a typed address with another header is refused', async () => {
    const now = (await person('m-sato', 'GET', `/outbound/${draft.id}`)).body.data.draft
    const subj = await person('m-sato', 'PUT', `/outbound/${draft.id}`, { expectedVersion: now.version, subject: 'お礼\r\nBcc: spy@attacker.example' })
    expect([subj.status, subj.body.code]).toEqual([400, 'MAIL_INVALID'])
    for (const email of ['a@b.example\r\nBcc: spy@attacker.example', 'a@b.example, spy@attacker.example', '"x" <spy@attacker.example>', 'a@b.example\nCc:x@y.example']) {
      const typed = await person('m-sato', 'POST', `/outbound/${draft.id}/recipients`, { email })
      expect([typed.status, typed.body.code], email).toEqual([400, 'BAD_ADDRESS'])
    }
    const name = await person('m-sato', 'POST', `/outbound/${draft.id}/recipients`, { email: 'ok@b.example', name: 'x\r\nBcc: spy@attacker.example' })
    expect(name.status).toBe(400)
    expect(sentCount()).toBe(0)
  })

  it('a person types an address (「あなたが入力」) and uses it; the AI cannot pick it by guessing', async () => {
    const typed = await person('m-sato', 'POST', `/outbound/${draft.id}/recipients`, { email: 'Partner@Third.Example', name: '外部 太郎' })
    expect(typed.status, typed.text).toBe(200)
    expect(typed.body.data.recipient).toMatchObject({ email: 'partner@third.example', source: 'typed', firstTime: true })
    const listed = await person('m-sato', 'GET', `/outbound/${draft.id}/recipients`)
    expect(pick(listed.body.data.recipients, 'typed', 'partner@third.example').ref).toBe(typed.body.data.recipient.ref)
    // Not offered for another draft's context (refs are per draft).
    const ctx = await ai(token, 'POST', '/outbound-recipients', { meetingId })
    expect(ctx.body.data.recipients.some((x: Json) => x.source === 'typed')).toBe(false)
  })

  it('an attendee removed from the calendar since drafting: nothing is sent', async () => {
    // A second draft to the calendar address (the first keeps the HubSpot one for the successful send).
    const made = await person('m-sato', 'POST', '/outbound', {
      meetingId, toRefs: [pick(recipients, 'calendar', GOOGLE_SEED.customerYamaguchi).ref], subject: 'ご連絡', body: '本文',
    })
    expect(made.status, made.text).toBe(201)
    google.changeEvent(GOOGLE_SEED.salesEvent, { removeAttendee: GOOGLE_SEED.customerYamaguchi })
    const r = await person('m-sato', 'POST', `/outbound/${made.body.data.draft.id}/send`, { hash: made.body.data.draft.hash })
    expect([r.status, r.body.code]).toEqual([409, 'RECIPIENT_GONE'])
    // The connector that can provide contacts is named by its display name (D13): word for word as before.
    expect(r.body.error).toBe('宛先の中に、もう出どころ（カレンダーの参加者・HubSpot の連絡先など）にない人がいます。宛先を直してから、もう一度確かめてください。')
    expect(r.body.goneRefs).toEqual([pick(recipients, 'calendar', GOOGLE_SEED.customerYamaguchi).ref])
    expect(sentCount()).toBe(0)
    expect(stateOf(made.body.data.draft.id).state).toBe('draft')
  })

  it('the calendar cannot be read for want of the permission: says which, and asks the app for it', async () => {
    const made = await person('m-sato', 'POST', '/outbound', { meetingId, toRefs: [pick(recipients, 'calendar', GOOGLE_SEED.customerSuzuki).ref], subject: 'ご連絡', body: '本文' })
    expect([200, 201], made.text).toContain(made.status)
    const before = sentCount()
    // Connected again without 予定と議事録を読む (a grant that ended, then allowed for sending alone).
    await services.memberOAuth.disconnect('google', { companyId: CO, userId: 'm-sato', role: 'member' })
    await allow('m-sato', ['mail'])
    const r = await person('m-sato', 'POST', `/outbound/${made.body.data.draft.id}/send`, { hash: made.body.data.draft.hash })
    expect([r.status, r.body.code, r.body.needsGoogleConsent]).toEqual([409, 'RECIPIENTS_UNVERIFIABLE', 'minutes'])
    expect(r.body.error).toBe('宛先を確かめるには、Google で「予定と議事録を読む」の許可が要ります。許可してから、もう一度送ってください。何も送っていません。')
    expect(sentCount()).toBe(before)
    await allow('m-sato', ['minutes', 'mail'])
    // Turned off by the member: allowing again would not turn it back on, so nothing is asked for.
    expect((await person('m-sato', 'PUT', '/me/google/features', { feature: 'minutes', on: false })).status).toBe(200)
    const off = await person('m-sato', 'POST', `/outbound/${made.body.data.draft.id}/send`, { hash: made.body.data.draft.hash })
    expect([off.status, off.body.code, off.body.needsGoogleConsent]).toEqual([409, 'RECIPIENTS_UNVERIFIABLE', undefined])
    expect(sentCount()).toBe(before)
    expect((await person('m-sato', 'PUT', '/me/google/features', { feature: 'minutes', on: true })).status).toBe(200)
  })

  it('a source that cannot be read right now: 「確かめられないため送れません」, nothing sent', async () => {
    expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: false })).ok).toBe(true)
    const now = (await person('m-sato', 'GET', `/outbound/${draft.id}`)).body.data.draft
    const r = await person('m-sato', 'POST', `/outbound/${draft.id}/send`, { hash: now.hash })
    expect([r.status, r.body.code]).toEqual([409, 'RECIPIENTS_UNVERIFIABLE'])
    expect(r.body.error).toBe('いまは宛先の出どころ（HubSpot）を読めず、宛先を確かめられないため送れません。少し待ってから、もう一度送ってください。')
    expect(sentCount()).toBe(0)
    expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: true })).ok).toBe(true)
  })

  it('「この内容で送る」: the shown hash, sent once from the member\'s Gmail; the deal gets a 「やりとり」', async () => {
    // Suzuki is still in the calendar and in HubSpot.
    const now = (await person('m-sato', 'GET', `/outbound/${draft.id}`)).body.data.draft
    const r = await person('m-sato', 'POST', `/outbound/${draft.id}/send`, { hash: now.hash })
    expect(r.status, r.text).toBe(200)
    expect(r.body.data.outcome).toBe('sent')
    expect(sentCount()).toBe(1)
    const mail = google.sent[0]
    expect(mail.account).toBe(GOOGLE_SEED.member)
    expect(mail.to).toEqual([GOOGLE_SEED.customerSuzuki, GOOGLE_SEED.customerYamaguchi])
    expect(mail.cc).toEqual([EMAILS['m-tanaka']])
    expect(mail.bcc).toEqual([])
    expect(mail.subject).toBe('本日はありがとうございました')
    expect(mail.body).toBe('鈴木様\n\n本日はありがとうございました。\n')
    expect(r.body.data.draft).toMatchObject({ state: 'sent', providerMessageId: mail.id })
    expect(JSON.parse(stateOf(draft.id).fields)).toMatchObject({ provider_message_id: mail.id, sent_at: expect.any(String) })
    // The interaction: channel email, the subject, domains only, Gmail's id; linked to the deal.
    const [interaction] = withRecordText(db, CO, db.prepare("SELECT r.id, r.title, s.fields FROM records r JOIN record_state s ON s.company_id = r.company_id AND s.record_id = r.id WHERE r.company_id = ? AND r.type = 'interaction'").all(CO) as Json[])
    expect(interaction.title).toBe('本日はありがとうございました')
    expect(JSON.parse(interaction.fields)).toMatchObject({ channel: 'email', counterpart_text: 'a-corp.example, div.example', source_ref: `gmail:${mail.id}` })
    expect(interaction.fields).not.toContain('suzuki')
    const link = db.prepare("SELECT target_id FROM record_links WHERE company_id = ? AND source_id = ? AND name = 'bundle'").get(CO, interaction.id) as Json
    expect(link.target_id).toBe(bundleId)
    // And the まとまり's 相手 (the deal's customer, a type implementing counterpart).
    const customer = db.prepare("SELECT target_id FROM record_links WHERE company_id = ? AND source_id = ? AND name = 'customer'").get(CO, bundleId) as Json | undefined
    const counterpart = db.prepare("SELECT target_id FROM record_links WHERE company_id = ? AND source_id = ? AND name = 'counterpart'").get(CO, interaction.id) as Json | undefined
    expect(counterpart?.target_id ?? null).toBe(customer?.target_id ?? null)
    // Sent, it is read at its place again (「すでに〇〇さんが送りました」 opens it for a colleague).
    expect(JSON.stringify((await person('m-tanaka', 'POST', '/records/query', { type: 'outbound_message' })).body)).toContain(draft.id)
    // By the send ledger, the same sends that notice names (Codex round 1 on #1203): a send that went out whose record
    // still says draft (its move failed) — or a draft put away after an unknown send — still opens for a colleague.
    const sentState = stateOf(draft.id).state
    for (const state of ['draft', 'discarded']) {
      db.prepare('UPDATE record_state SET state = ? WHERE company_id = ? AND record_id = ?').run(state, CO, draft.id)
      expect((await person('m-tanaka', 'GET', `/records/item/${draft.id}`)).status, state).toBe(200)
    }
    db.prepare('UPDATE record_state SET state = ? WHERE company_id = ? AND record_id = ?').run(sentState, CO, draft.id)
    // Never twice.
    const again = await person('m-sato', 'POST', `/outbound/${draft.id}/send`, { hash: now.hash })
    expect([again.status, again.body.code]).toEqual([409, 'NOT_DRAFT'])
    expect(sentCount()).toBe(1)
    // The domain is no longer new.
    const after = await ai(token, 'POST', '/outbound-recipients', { meetingId })
    expect(pick(after.body.data.recipients, 'hubspot', GOOGLE_SEED.customerSuzuki).firstTime).toBe(false)
  })

  it('a lost answer: `unknown`, exactly one mail in Gmail, never re-sent; the person settles it', async () => {
    const made = await person('m-sato', 'POST', '/outbound', {
      bundleId, toRefs: [(await ai(token, 'POST', '/outbound-recipients', { bundleId })).body.data.recipients.find((x: Json) => x.source === 'hubspot').ref],
      subject: '追ってのご連絡', body: '本文です',
    })
    expect(made.status, made.text).toBe(201)
    const d = made.body.data.draft
    google.faults.dropAnswerAfterSend(1)
    const r = await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: d.hash })
    expect(r.status, r.text).toBe(200)
    expect(r.body.data).toMatchObject({ outcome: 'unknown', message: '届いたか分かりません。Gmail の送信済みを確かめてください。' })
    expect(sentCount()).toBe(2)
    expect(stateOf(d.id).state).toBe('unknown')
    // Pressing again sends nothing.
    const again = await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: d.hash })
    expect([again.status, again.body.code]).toEqual([409, 'NOT_DRAFT'])
    expect(sentCount()).toBe(2)
    // 「送られていなかった」 → back to draft (sending again is a new この内容で送る).
    const back = await person('m-sato', 'POST', `/outbound/${d.id}/resolve`, { sent: false })
    expect(back.status, back.text).toBe(200)
    expect(back.body.data.draft.state).toBe('draft')
    expect(sentCount()).toBe(2)
    expect((await person('m-sato', 'POST', `/outbound/${d.id}/discard`, {})).body.data.draft.state).toBe('discarded')
  })

  it('a plugin screen\'s mails about the deal (v3 段15): its author\'s own, sent or a draft, never one thrown away or a colleague\'s', async () => {
    const sato = { companyId: CO, userId: 'm-sato', role: 'member' }
    const tanaka = { companyId: CO, userId: 'm-tanaka', role: 'member' }
    const discarded = (db.prepare("SELECT r.id FROM records r JOIN record_state s ON s.company_id = r.company_id AND s.record_id = r.id WHERE r.company_id = ? AND r.type = 'outbound_message' AND s.state = 'discarded'").all(CO) as Json[]).map(r => r.id)
    expect(discarded.length).toBeGreaterThan(0)
    const mine = services.outboundMail.ownMailsAbout(sato, bundleId)
    expect(mine.map((m: Json) => m.id)).toContain(draft.id)
    expect(mine.find((m: Json) => m.id === draft.id).state).toBe('sent')
    expect(mine.some((m: Json) => discarded.includes(m.id))).toBe(false)
    // A colleague who reads the deal and the sent mail does not get it here: the screen lists its author's alone.
    expect((await person('m-tanaka', 'GET', `/outbound/${draft.id}`)).status).toBe(200)
    expect(services.outboundMail.ownMailsAbout(tanaka, bundleId)).toEqual([])
    // Only mails whose まとまり it is: the meeting is not one.
    expect(services.outboundMail.ownMailsAbout(sato, meetingId)).toEqual([])
  })

  it('the meeting\'s mail is made once: reading again with the same subject returns the earlier one; another subject is a new draft', async () => {
    const to = [pick(recipients, 'calendar', GOOGLE_SEED.customerSuzuki).ref]
    const before = (db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'outbound_message'").get(CO) as Json).n
    const again = await ai(token, 'POST', '/outbound', { meetingId, toRefs: to, subject: '本日は ありがとうございました。', body: '別の本文' })
    expect(again.status, again.text).toBe(200)
    expect([again.body.data.draft.id, again.body.data.reused]).toEqual([draft.id, true])
    expect((db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'outbound_message'").get(CO) as Json).n).toBe(before)
    const other = await ai(token, 'POST', '/outbound', { meetingId, toRefs: to, subject: '資料のご送付', body: '本文' })
    expect(other.status, other.text).toBe(201)
    expect(other.body.data.draft.id).not.toBe(draft.id)
  })

  it('no access or refresh token in any answer, log line or table; no subject, body or address in a log line', async () => {
    const haystack = [...answers, ...logLines].join('\n')
    for (const prefix of ['ya29.fake-', '1//fake-']) expect(haystack).not.toContain(prefix)
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Json[]) {
      const dump = JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all())
      expect(dump, name).not.toContain('ya29.fake-')
      expect(dump, name).not.toContain('1//fake-')
    }
    const logs = logLines.join('\n')
    for (const secret of ['本日はありがとうございました', 'suzuki@', 'yamaguchi@', 'partner@third', '追ってのご連絡']) expect(logs).not.toContain(secret)
  })
})

describe('retention (fake clock)', () => {
  it('the body is deleted 30 days after sent / discarded; the hash, recipients, subject and Gmail id stay', async () => {
    const { createOutboundMailService } = await import('../../src/services/mail/outbound-mail')
    const { createFixedPayloads } = await import('../../src/services/fixed-payloads')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
    const companyData = sqliteCompanyData(db)
    const sent = db.prepare("SELECT message_id, finished_at FROM outbound_mails WHERE company_id = ? AND finished_at IS NOT NULL ORDER BY finished_at").all(CO) as Json[]
    expect(sent.length).toBe(2)
    let nowMs = Date.parse(sent[1].finished_at)
    const service = createOutboundMailService({
      corrections: { sendRefusal: () => null, standsFor: (_co, id) => id, chainOf: (_co, runId) => [runId] },
      dailySendLimit: 300,
      companyData, transactions: sqliteTransactions(db),
      clock: { nowMs: () => nowMs, now: () => new Date(nowMs).toISOString() },
      ids: { newId: () => 'x', newToken: () => 'x' },
      writer: null as never, digest: () => '', members: () => [], meetingAttendees: async () => null,
      dealContacts: async () => ({ ok: false, reason: 'x' }), mail: { senderAccount: async () => ({ ok: false, reason: 'unavailable' }), send: async () => ({ ok: false, kind: 'not-sent', reason: 'x' }) },
      companyIds: () => [CO, OTHER],
      payloads: createFixedPayloads({ companyData, clock: { nowMs: () => nowMs, now: () => new Date(nowMs).toISOString() } }),
    })
    const bodies = () => db.prepare("SELECT COUNT(*) AS n FROM fixed_payloads WHERE company_id = ? AND canonical IS NOT NULL AND owner_id IN (?, ?)").get(CO, sent[0].message_id, sent[1].message_id).n
    const before = bodies()
    expect(before).toBeGreaterThan(0)
    nowMs += 29 * 24 * 3600_000
    expect(service.cleanupBodies().deleted).toBe(0)
    expect(bodies()).toBe(before)
    nowMs += 2 * 24 * 3600_000
    expect(service.cleanupBodies().deleted).toBe(2)
    expect(bodies()).toBe(0)
    expect(service.cleanupBodies().deleted).toBe(0)
    // What stays: the hashes, the record's subject and Gmail id, the recipients.
    const kept = (await person('m-sato', 'GET', `/outbound/${sent[0].message_id}`)).body.data.draft
    expect(kept).toMatchObject({ body: null, bodyDeleted: true, subject: expect.any(String), hash: expect.stringMatching(/^sha256:/) })
    expect(kept.to.length).toBeGreaterThan(0)
    const sentOne = [kept, (await person('m-sato', 'GET', `/outbound/${sent[1].message_id}`)).body.data.draft].find((x: Json) => x.state === 'sent')
    expect(sentOne.providerMessageId).toBe(google.sent[0].id)
    // A draft that is still a draft keeps its body.
    expect(db.prepare("SELECT COUNT(*) AS n FROM fixed_payloads WHERE company_id = ? AND canonical IS NULL AND owner_id NOT IN (?, ?)").get(CO, sent[0].message_id, sent[1].message_id).n).toBe(0)
  })
})

describe('a send left half-done (outbound-mail.md "A send left half-done")', () => {
  let token: string
  beforeAll(async () => { token = await tokenFor('m-sato') })

  it('something in its set comes before it: its card says so, and a send on its own is refused until that is settled', async () => {
    const made = await person('m-sato', 'POST', '/outbound', {
      bundleId, toRefs: [(await ai(token, 'POST', '/outbound-recipients', { bundleId })).body.data.recipients.find((x: Json) => x.source === 'hubspot').ref],
      subject: '金額の後に送る', body: '本文です',
    })
    const d = made.body.data.draft
    const sent = sentCount()
    const before = vi.spyOn(services.preparedPress, 'openBefore').mockResolvedValue({ recordId: bundleId, approver: 'm-tanaka' })
    try {
      // Only someone else's OK is left: whose, by name; no one person asked, or no longer a member: no name.
      expect((await person('m-sato', 'GET', `/outbound/${d.id}`)).body.data.draft.first).toEqual({ recordId: bundleId, waitsFor: NAMES['m-tanaka'] })
      for (const approver of [null, 'm-gone']) {
        before.mockResolvedValueOnce({ recordId: bundleId, approver })
        expect((await person('m-sato', 'GET', `/outbound/${d.id}`)).body.data.draft.first).toEqual({ recordId: bundleId, waitsFor: null })
      }
      before.mockClear()
      before.mockResolvedValue({ recordId: bundleId })
      expect((await person('m-sato', 'GET', `/outbound/${d.id}`)).body.data.draft.first).toEqual({ recordId: bundleId })
      const r = await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: d.hash })
      expect(r).toMatchObject({ status: 409, body: { code: 'SET_FIRST', draft: { id: d.id, state: 'draft', first: { recordId: bundleId } } } })
      expect(before.mock.calls[0]).toEqual([expect.objectContaining({ userId: 'm-sato' }), d.id])
    } finally { before.mockRestore() }
    expect(sentCount()).toBe(sent)
    expect(db.prepare('SELECT COUNT(*) AS n FROM outbound_sends WHERE message_id = ?').get(d.id)).toEqual({ n: 0 })
    expect((await person('m-sato', 'GET', `/outbound/${d.id}`)).body.data.draft.first).toBeUndefined()
    expect((await person('m-sato', 'POST', `/outbound/${d.id}/discard`, {})).status).toBe(200)
  })

  it('a send left `sending` by a stopped process: the clock makes it `unknown` after 15 minutes, never re-sent; the person settles it', async () => {
    const made = await person('m-sato', 'POST', '/outbound', {
      bundleId, toRefs: [(await ai(token, 'POST', '/outbound-recipients', { bundleId })).body.data.recipients.find((x: Json) => x.source === 'hubspot').ref],
      subject: '途中で止まった送信', body: '本文です',
    })
    expect(made.status, made.text).toBe(201)
    const d = made.body.data.draft
    const fresh = await person('m-sato', 'POST', '/outbound', {
      bundleId, toRefs: [(await ai(token, 'POST', '/outbound-recipients', { bundleId })).body.data.recipients.find((x: Json) => x.source === 'hubspot').ref],
      subject: 'いま送っている途中', body: '本文です',
    })
    const f = fresh.body.data.draft
    // The process stopped right after the send row (outbound-mail.md step 5): nothing reached Gmail's answer.
    const sent = sentCount()
    const leftAt = new Date(Date.now() - 16 * 60_000).toISOString()
    const insert = db.prepare("INSERT INTO outbound_sends (company_id, id, message_id, version, hash, by_user, started_at, outcome) VALUES (?, ?, ?, 1, ?, 'm-sato', ?, 'sending')")
    insert.run(CO, 'send-left-behind', d.id, d.hash, leftAt)
    insert.run(CO, 'send-still-going', f.id, f.hash, new Date(Date.now() - 60_000).toISOString())
    // One nobody can answer for (its draft was thrown away since): it must not stay in the way of newer ones.
    const gone = (await person('m-sato', 'POST', '/outbound', {
      bundleId, toRefs: [(await ai(token, 'POST', '/outbound-recipients', { bundleId })).body.data.recipients.find((x: Json) => x.source === 'hubspot').ref],
      subject: '捨てた下書き', body: '本文です',
    })).body.data.draft
    expect((await person('m-sato', 'POST', `/outbound/${gone.id}/discard`, {})).body.data.draft.state).toBe('discarded')
    insert.run(CO, 'send-orphaned', gone.id, gone.hash, new Date(Date.now() - 20 * 60_000).toISOString())
    // Its author's card says it is on its way, so it offers no press.
    expect((await person('m-sato', 'GET', `/outbound/${f.id}`)).body.data.draft).toMatchObject({ state: 'draft', sending: true })
    // Before: no way out — sending again is refused, and the person's answer wants `unknown`.
    expect((await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: d.hash })).body.code).toBe('SEND_IN_PROGRESS')
    expect((await person('m-sato', 'POST', `/outbound/${d.id}/resolve`, { sent: true })).body.code).toBe('NOT_UNKNOWN')
    // The server clock's pass (wired in composition.ts).
    const run = await services.serverClock.runOnce()
    expect(run.interrupted).toBe(2)
    expect(db.prepare('SELECT outcome FROM outbound_sends WHERE company_id = ? AND id = ?').get(CO, 'send-orphaned')).toEqual({ outcome: 'unknown' })
    expect(stateOf(gone.id).state).toBe('discarded')
    expect(stateOf(d.id).state).toBe('unknown')
    expect(db.prepare('SELECT outcome, reason FROM outbound_sends WHERE company_id = ? AND id = ?').get(CO, 'send-left-behind')).toEqual({ outcome: 'unknown', reason: 'interrupted' })
    const entry = db.prepare("SELECT action, actor_id FROM record_ledger WHERE company_id = ? AND record_id = ? ORDER BY version DESC LIMIT 1").get(CO, d.id) as Json
    expect(entry).toEqual({ action: 'send_unknown', actor_id: 'acb:clock' })
    // One still within the bound is left alone (it may still be on its way).
    expect(stateOf(f.id).state).toBe('draft')
    expect((db.prepare('SELECT outcome FROM outbound_sends WHERE company_id = ? AND id = ?').get(CO, 'send-still-going') as Json).outcome).toBe('sending')
    // Nothing was sent by it; a second pass changes nothing more.
    expect(sentCount()).toBe(sent)
    expect(services.outboundMail.settleInterrupted(CO)).toBe(0)
    // The card shows 「届いたか分かりません」; pressing send again still sends nothing.
    expect((await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: d.hash })).body.code).toBe('NOT_DRAFT')
    expect(sentCount()).toBe(sent)
    // The person answers: 「送られていた」.
    const settled = await person('m-sato', 'POST', `/outbound/${d.id}/resolve`, { sent: true })
    expect(settled.status, settled.text).toBe(200)
    expect(settled.body.data.draft.state).toBe('sent')
    expect(sentCount()).toBe(sent)
  })

  it('the vault out of reach before the mail leaves: 「何も送っていません」, still a draft, sent once by the next press; a lost answer stays 分からない', async () => {
    // To a colleague: a recipient read from the outside would itself need the vault, and stop the send before it began.
    const compose = async (subject: string) => (await person('m-sato', 'POST', '/outbound', {
      bundleId, toRefs: [(await ai(token, 'POST', '/outbound-recipients', { bundleId })).body.data.recipients.find((x: Json) => x.source === 'member' && x.email === EMAILS['m-tanaka']).ref], subject, body: '本文です',
    })).body.data.draft
    const d = await compose('金庫につながらない')
    const lost = await compose('金庫につながらず、答えも返らない')
    const sent = sentCount()
    const press = (m: Json) => person('m-sato', 'POST', `/outbound/${m.id}/send`, { hash: m.hash })
    // No access token at hand: this send needs the vault.
    services.googleClient.forget(CO, 'm-sato')
    let vault = vaultDown(services.brokerVault)
    try {
      const r = await press(d)
      expect([r.status, r.body.reason]).toEqual([503, 'vault-unavailable'])
      expect(r.body.error).toContain('何も送っていません')
      expect(sentCount()).toBe(sent)
      expect(stateOf(d.id).state).toBe('draft')
    } finally { vault.back() }
    expect((await press(d)).body.data.outcome).toBe('sent')
    expect(sentCount()).toBe(sent + 1)
    // The boundary: the token is at hand, so the mail leaves with the vault down; its answer is lost.
    vault = vaultDown(services.brokerVault)
    try {
      google.faults.dropAnswerAfterSend(1)
      expect((await press(lost)).body.data.outcome).toBe('unknown')
      expect(sentCount()).toBe(sent + 2)
      expect((await press(lost)).body.code).toBe('NOT_DRAFT')
    } finally { vault.back() }
    expect((await person('m-sato', 'POST', `/outbound/${lost.id}/resolve`, { sent: true })).status).toBe(200)
  })

  it('an answer that comes after the clock made the send `unknown` changes nothing: no sent state, no やりとり; the person decides', async () => {
    const made = await person('m-sato', 'POST', '/outbound', {
      bundleId, toRefs: [(await ai(token, 'POST', '/outbound-recipients', { bundleId })).body.data.recipients.find((x: Json) => x.source === 'hubspot').ref],
      subject: '遅れて返ってきた答え', body: '本文です',
    })
    expect(made.status, made.text).toBe(201)
    const d = made.body.data.draft
    const interactions = () => (db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'interaction'").get(CO) as Json).n
    const before = interactions()
    const sending = () => db.prepare("SELECT id FROM outbound_sends WHERE company_id = ? AND message_id = ? AND outcome = 'sending'").get(CO, d.id) as Json
    const sent = sentCount()
    google.faults.delayMs = 1000
    try {
      const pending = person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: d.hash })
      // The send row is written and the message has left (the access token is cached from the sends before);
      // Gmail has not answered yet. The clock finds it (as if 16 minutes had passed).
      for (let i = 0; i < 200 && !sending(); i++) await new Promise(r => setTimeout(r, 25))
      expect(sending()).toBeTruthy()
      await new Promise(r => setTimeout(r, 300))
      db.prepare('UPDATE outbound_sends SET started_at = ? WHERE company_id = ? AND id = ?').run(new Date(Date.now() - 16 * 60_000).toISOString(), CO, sending().id)
      expect(services.outboundMail.settleInterrupted(CO)).toBe(1)
      const r = await pending
      expect(r.status, r.text).toBe(200)
      expect(r.body.data.outcome).toBe('unknown')
    } finally {
      google.faults.delayMs = 0
    }
    // Gmail did take it, but ACB records nothing as sent on its own: the record stays unknown, no receipt is made.
    expect(sentCount()).toBe(sent + 1)
    expect(stateOf(d.id).state).toBe('unknown')
    expect(interactions()).toBe(before)
    expect(db.prepare('SELECT outcome, reason FROM outbound_sends WHERE company_id = ? AND message_id = ?').all(CO, d.id)).toEqual([{ outcome: 'unknown', reason: 'interrupted' }])
    expect((await person('m-sato', 'POST', `/outbound/${d.id}/resolve`, { sent: true })).body.data.draft.state).toBe('sent')
  })

  it('cut off before the message left (the token\'s refresh hung past the bound): it never leaves afterwards', async () => {
    const made = await person('m-sato', 'POST', '/outbound', {
      bundleId, toRefs: [(await ai(token, 'POST', '/outbound-recipients', { bundleId })).body.data.recipients.find((x: Json) => x.source === 'hubspot').ref],
      subject: 'トークンの更新で止まった', body: '本文です',
    })
    const d = made.body.data.draft
    const sending = () => db.prepare("SELECT id FROM outbound_sends WHERE company_id = ? AND message_id = ? AND outcome = 'sending'").get(CO, d.id) as Json
    const sent = sentCount()
    // A fresh access token is needed: the refresh at Google is slow, the send row already written.
    services.googleClient.forget(CO, 'm-sato')
    google.faults.delayMs = 600
    try {
      const pending = person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: d.hash })
      for (let i = 0; i < 200 && !sending(); i++) await new Promise(r => setTimeout(r, 10))
      expect(sending()).toBeTruthy()
      db.prepare('UPDATE outbound_sends SET started_at = ? WHERE company_id = ? AND id = ?').run(new Date(Date.now() - 16 * 60_000).toISOString(), CO, sending().id)
      expect(services.outboundMail.settleInterrupted(CO)).toBe(1)
      const r = await pending
      expect(r.body.data?.outcome, r.text).toBe('unknown')
    } finally {
      google.faults.delayMs = 0
    }
    // The clock said 「分からない」 before it left: so it does not leave at all.
    expect(sentCount()).toBe(sent)
    expect(stateOf(d.id).state).toBe('unknown')
    expect((await person('m-sato', 'POST', `/outbound/${d.id}/resolve`, { sent: false })).body.data.draft.state).toBe('draft')
  })
})

describe('返事を待つ: a new mail we send first waits for their answer (outbound-mail.md "Waiting for their answer")', () => {
  let token: string
  let hubRef: string
  /** The 返事のお願い made for the interaction of a sent mail, if any. */
  const waitingFor = (interactionId: string) => db.prepare(`
    SELECT r.id, s.state, s.fields FROM records r JOIN record_state s ON s.company_id = r.company_id AND s.record_id = r.id
    JOIN record_links l ON l.company_id = r.company_id AND l.source_id = r.id AND l.name = 'interaction' AND l.target_id = ?
    WHERE r.company_id = ? AND r.type = 'reply_request'`).all(interactionId, CO) as Json[]
  const requestCount = () => (db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'reply_request'").get(CO) as Json).n
  /** The interaction of the mail Gmail sent last (found by the Message-ID ACB gave it). */
  function interactionOfLastSent(): { id: string; messageId: string; fields: Json } {
    const messageId = google.sent[google.sent.length - 1].headers['message-id']
    const rows = db.prepare("SELECT r.id, s.fields FROM records r JOIN record_state s ON s.company_id = r.company_id AND s.record_id = r.id WHERE r.company_id = ? AND r.type = 'interaction'").all(CO) as Json[]
    const row = rows.find(r => JSON.parse(r.fields).message_id === messageId)
    return { id: row?.id, messageId, fields: row ? JSON.parse(row.fields) : null }
  }
  async function draft(extra: Record<string, unknown> = {}) {
    const made = await ai(token, 'POST', '/outbound', { bundleId, toRefs: [hubRef], subject: `お見積りのご送付 ${Math.random()}`, body: '見積書をお送りします。ご確認ください。', ...extra })
    expect(made.status, made.text).toBe(201)
    return made.body.data.draft as Json
  }

  beforeAll(async () => {
    token = await tokenFor('m-sato')
    hubRef = (await ai(token, 'POST', '/outbound-recipients', { bundleId })).body.data.recipients.find((x: Json) => x.source === 'hubspot' && x.email === GOOGLE_SEED.customerSuzuki).ref
  })

  it('a meeting time settles only a reply (inbox.md "A meeting time the AI chose for a reply"): a new mail carrying one is refused, nothing made', async () => {
    const date = new Date(Date.now() + 7 * 86_400_000 + 9 * 3_600_000).toISOString().slice(0, 10)
    const r = await ai(token, 'POST', '/outbound', { bundleId, toRefs: [hubRef], subject: '打ち合わせ', body: 'b', schedule: { date, start: '10:00', end: '10:30' } })
    expect([r.status, r.body.code]).toEqual([400, 'MAIL_INVALID'])
  })

  it('the card is offered the box: pre-ticked when the AI marked the draft, unticked for a draft without the mark (an older app)', async () => {
    const marked = await draft({ expectsReply: true })
    expect(marked.awaitReply).toEqual({ expected: true, defaultUntil: awaitReplyDefault(new Date(), []), chosenUntil: null })
    const plain = await draft()
    expect(plain.awaitReply).toMatchObject({ expected: false, chosenUntil: null })
    // The AI may change its mark; a value that is not a yes / no is refused.
    const unmarked = await ai(token, 'PUT', `/outbound/${marked.id}`, { expectedVersion: 1, expectsReply: false })
    expect(unmarked.body.data.draft.awaitReply.expected).toBe(false)
    expect((await ai(token, 'POST', '/outbound', { bundleId, toRefs: [hubRef], subject: 's', body: 'b', expectsReply: 'yes' })).status).toBe(400)
  })

  it('a day in the past or too far ahead is refused before anything is sent', async () => {
    const d = await draft({ expectsReply: true })
    const sentBefore = sentCount()
    for (const until of [day(-2), day(400), 'tomorrow']) {
      const r = await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: d.hash, awaitReply: { until } })
      expect([r.status, r.body.code], until).toEqual([400, 'AWAIT_REPLY_DATE'])
    }
    expect(sentCount()).toBe(sentBefore)
    expect(stateOf(d.id).state).toBe('draft')
  })

  it('Gmail が送信を断っても、件名・本文・宛先は全社共通のログに出ない（#1278）— 出るのは決まった文と id とコードだけ', async () => {
    const SUBJECT = '値上げのご相談ZQX1278'
    const BODY = '社外秘の見積もり本文ZQX1278'
    const d = await draft({ subject: SUBJECT, body: BODY })
    const from = logLines.length
    const sentBefore = sentCount()
    google.faults.failOn('/gmail/v1/users', 1, 403, 'insufficientPermissions')
    await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: d.hash })
    expect(sentCount()).toBe(sentBefore)
    const lines = logLines.slice(from).join('\n')
    expect(lines).toMatch(/\[google\] call refused: no error object .*status=403 reason=insufficientPermissions/)
    for (const marker of [SUBJECT, BODY, GOOGLE_SEED.customerSuzuki, 'suzuki@']) expect(lines, marker).not.toContain(marker)
  })

  it('nothing waits when the send fails', async () => {
    const d = await draft({ expectsReply: true })
    const before = requestCount()
    expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: false })).ok).toBe(true)
    const r = await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: d.hash, awaitReply: { until: day(5) } })
    expect([r.status, r.body.code]).toEqual([409, 'RECIPIENTS_UNVERIFIABLE'])
    expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: true })).ok).toBe(true)
    expect(requestCount()).toBe(before)
    expect(JSON.parse(stateOf(d.id).fields).reply_wait_until).toBeUndefined()
  })

  it('unticked: sent as before, nothing waits', async () => {
    const d = await draft({ expectsReply: true })
    const before = requestCount()
    const r = await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: d.hash })
    expect(r.body.data?.outcome, r.text).toBe('sent')
    expect(requestCount()).toBe(before)
    expect(r.body.data.draft.awaitReply.chosenUntil).toBeNull()
  })

  it('ticked: a 返事のお願い in 返事待ち until that morning, the sender\'s, linked to the mail\'s やりとり and the task; their reply moves it to the AI\'s check', async () => {
    const task = await person('m-sato', 'POST', '/records/item', { type: 'task', title: '見積を送って返事をもらう', fields: { assignee: 'm-sato' } })
    expect(task.status, task.text).toBe(201)
    const taskId = task.body.data.record.id as string
    const d = await draft({ expectsReply: true, taskId })
    const until = day(5)
    const r = await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: d.hash, awaitReply: { until } })
    expect(r.body.data?.outcome, r.text).toBe('sent')
    expect(r.body.data.draft.awaitReply.chosenUntil).toBe(until)
    const interaction = interactionOfLastSent()
    expect(interaction.fields).toMatchObject({ message_id: interaction.messageId, assignee: 'm-sato', thread_ref: `gmail:${google.sent[google.sent.length - 1].threadId}` })
    const [rr] = waitingFor(interaction.id)
    expect(rr.state).toBe('waiting_reply')
    expect(JSON.parse(rr.fields)).toMatchObject({ assignee: 'm-sato', wait_until: `${until}T09:00`, waiting_on: expect.stringContaining('からの返事') })
    const task2 = db.prepare("SELECT target_id FROM record_links WHERE company_id = ? AND source_id = ? AND name = 'task'").get(CO, rr.id) as Json
    expect(task2.target_id).toBe(taskId)
    // Their reply in the same thread (their mail references ours): the AI's turn to check it.
    const answered = services.inbox.receive(CO, 'm-sato', {
      channel: 'email', messageId: '<answer-1@a-corp.example>', references: [interaction.messageId], sourceRef: 'gmail:answer1',
      occurredAt: new Date().toISOString(), subject: 'Re: お見積り', from: { address: GOOGLE_SEED.customerSuzuki }, to: [{ address: GOOGLE_SEED.member }],
    })
    expect(answered).toBe('continued')
    expect(waitingFor(interaction.id)[0].state).toBe('checking')
  })

  describe('the number the sent mail really has is read after the send (sent-numbers.ts)', () => {
    const readsOf = (id: string) => google.requests.filter(r => r.method === 'GET' && r.path.endsWith(`/messages/${id}`)).length
    const numberOf = (d: Json) => (db.prepare('SELECT outcome, sent_number FROM outbound_sends WHERE company_id = ? AND message_id = ?').get(CO, d.id) as Json)
    const send = async (d: Json) => person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: d.hash, awaitReply: { until: day(5) } })
    beforeAll(async () => {
      await allow('m-sato', ['minutes', 'mail', 'inbox'])
      services.inbox.connect(CO, 'm-sato', 'email')
      google.sentCopies.renumbered = true
    })
    afterAll(() => {
      google.sentCopies.renumbered = false
      google.sentCopies.unreadable = false
      db.prepare("DELETE FROM inbox_connections WHERE company_id = ? AND user_id = 'm-sato'").run(CO)
    })

    it('one more request per mail, after it: their answer names only the service\'s number and still ends the wait', async () => {
      const d = await draft({ expectsReply: true })
      // The copy answers only once the send has been answered: the send never waits for it.
      let answer: () => void = () => {}
      google.sentCopies.held = new Promise(resolve => { answer = resolve })
      const r = await send(d)
      expect(r.body.data?.outcome, r.text).toBe('sent')
      expect(numberOf(d)).toEqual({ outcome: 'sent', sent_number: null })
      answer()
      google.sentCopies.held = null
      const { id } = google.sent[google.sent.length - 1]
      const real = `<renumbered-${id}@mail.example>`
      await vi.waitFor(() => expect(numberOf(d)).toEqual({ outcome: 'sent', sent_number: real }), { timeout: 10_000 })
      expect(readsOf(id)).toBe(1)
      expect(services.inbox.receive(CO, 'm-sato', {
        channel: 'email', messageId: `<answer-${id}@a-corp.example>`, references: [real], sourceRef: `gmail:answer-${id}`,
        occurredAt: new Date().toISOString(), subject: 'Re: お見積り', from: { address: GOOGLE_SEED.customerSuzuki }, to: [{ address: GOOGLE_SEED.member }],
      })).toBe('continued')
      expect(waitingFor(interactionOfLastSent().id)[0].state).toBe('checking')
      expect(logLines.join('\n')).not.toContain(real)
    })

    it('the copy cannot be read: the mail is 「送れた」 all the same, and nothing of the answer says otherwise', async () => {
      const first = await draft({ expectsReply: true })
      const ok = await send(first)
      const d = await draft({ expectsReply: true })
      await vi.waitFor(() => expect(numberOf(first).sent_number).not.toBeNull(), { timeout: 10_000 })
      google.sentCopies.unreadable = true
      const r = await send(d)
      expect([r.status, r.body.data?.outcome], r.text).toEqual([200, 'sent'])
      expect(Object.keys(r.body.data).sort()).toEqual(Object.keys(ok.body.data).sort())
      const { id } = google.sent[google.sent.length - 1]
      await vi.waitFor(() => expect(readsOf(id)).toBeGreaterThan(0), { timeout: 10_000 })
      expect(numberOf(d)).toEqual({ outcome: 'sent', sent_number: null })
      expect(stateOf(d.id).state).toBe('sent')
    })
  })

  it('a department task\'s mail outside any まとまり: its やりとり stays in that department, never company-wide (audit B-M2)', async () => {
    const task = await person('m-sato', 'POST', '/records/item', { type: 'task', title: '社内に共有する', folder: '営業部', fields: { assignee: 'm-sato' } })
    expect(task.status, task.text).toBe(201)
    const taskId = task.body.data.record.id as string
    const refs = (await ai(token, 'POST', '/outbound-recipients', { taskId })).body.data.recipients as Json[]
    const to = refs.find(x => x.source === 'member' && x.email === EMAILS['m-tanaka']).ref
    const made = await ai(token, 'POST', '/outbound', { taskId, toRefs: [to], subject: `共有 ${Math.random()}`, body: 'ご確認ください。' })
    expect(made.status, made.text).toBe(201)
    const d = made.body.data.draft as Json
    const before = new Set((db.prepare("SELECT id FROM records WHERE company_id = ? AND type = 'interaction'").all(CO) as Json[]).map(r => r.id))
    // Unticked (no 返事を待つ): the receipt is still placed like the mail.
    const r = await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: d.hash })
    expect(r.body.data?.outcome, r.text).toBe('sent')
    const made2 = (db.prepare("SELECT id, folder FROM records WHERE company_id = ? AND type = 'interaction'").all(CO) as Json[]).filter(x => !before.has(x.id))
    expect(made2).toHaveLength(1)
    expect(made2[0].folder).toBe('営業部')
    expect(made2[0].folder).toBe((db.prepare('SELECT folder FROM records WHERE company_id = ? AND id = ?').get(CO, d.id) as Json).folder)
  })

  it('a lost answer, then 「送られていた」: the waiting chosen at the send starts then', async () => {
    const d = await draft({ expectsReply: true })
    const until = day(3)
    google.faults.dropAnswerAfterSend(1)
    const r = await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: d.hash, awaitReply: { until } })
    expect(r.body.data?.outcome, r.text).toBe('unknown')
    const before = requestCount()
    const resolved = await person('m-sato', 'POST', `/outbound/${d.id}/resolve`, { sent: true })
    expect(resolved.status, resolved.text).toBe(200)
    expect(requestCount()).toBe(before + 1)
    const interaction = interactionOfLastSent()
    expect(JSON.parse(waitingFor(interaction.id)[0].fields).wait_until).toBe(`${until}T09:00`)
  })
})

describe('attachments: a PDF fixed with the version (outbound-mail.md "Attachments", plan §14-1)', () => {
  let token: string
  let hubRef: string
  const pdf = (size: number, seed = 'x') => Buffer.concat([Buffer.from(`%PDF-1.7\n%${seed}\n`), randomBytes(size)]).subarray(0, size)
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
  const NAME = '提案書（株式会社サンプル様）.pdf'
  const attach = (as: { token?: string; user?: string }, id: string, expectedVersion: number, bytes: Buffer, name = NAME) => {
    const body = { expectedVersion, name, contentBase64: bytes.toString('base64') }
    return as.token ? ai(as.token, 'POST', `/outbound/${id}/attachments`, body) : person(as.user!, 'POST', `/outbound/${id}/attachments`, body)
  }
  async function download(user: string | null, path: string, token?: string) {
    currentUser.id = user
    const res: Response = await app.request(`${PUBLIC}${path}`, { method: 'GET', headers: token ? { Authorization: `Bearer ${token}` } : {} })
    return { status: res.status, headers: res.headers, bytes: Buffer.from(await res.arrayBuffer()) }
  }
  async function draft() {
    const made = await ai(token, 'POST', '/outbound', { bundleId, toRefs: [hubRef], subject: `提案書のご送付 ${Math.random()}`, body: '提案書をお送りします。' })
    expect(made.status, made.text).toBe(201)
    return made.body.data.draft as Json
  }
  const versions = (id: string) => (db.prepare('SELECT COUNT(*) AS n FROM outbound_mail_versions WHERE company_id = ? AND message_id = ?').get(CO, id) as Json).n
  const bytesOf = (id: string, sha256: string) => (db.prepare('SELECT bytes FROM outbound_mail_attachments WHERE company_id = ? AND message_id = ? AND sha256 = ?').get(CO, id, sha256) as Json)?.bytes ?? null

  beforeAll(async () => {
    token = await tokenFor('m-sato')
    hubRef = (await ai(token, 'POST', '/outbound-recipients', { bundleId })).body.data.recipients.find((x: Json) => x.source === 'hubspot' && x.email === GOOGLE_SEED.customerSuzuki).ref
  })

  it('the AI attaches the Skill\'s PDF: a new version naming it (name, size, sha256); the same bytes again change nothing', async () => {
    const d = await draft()
    expect(d.attachments).toEqual([])
    const file = pdf(50_000)
    // The tool sends the path's last segment only; a folder in the name is dropped by the server too.
    const r = await attach({ token }, d.id, 1, file, `営業部/.personal/提案書/2026-11-06_サンプル/${NAME}`)
    expect(r.status, r.text).toBe(200)
    const v2 = r.body.data.draft
    expect(v2).toMatchObject({ version: 2, lastChangedBy: 'ai', attachments: [{ name: NAME, size: file.byteLength, sha256: sha(file), bytesDeleted: false }] })
    expect(v2.hash).not.toBe(d.hash)
    expect(JSON.stringify(v2)).not.toContain('.personal')
    const same = await attach({ token }, d.id, 2, file)
    expect(same.body.data.draft.version).toBe(2)
    expect(versions(d.id)).toBe(2)
    // An edit of the text keeps the file (the hash still covers it).
    const v3 = await ai(token, 'PUT', `/outbound/${d.id}`, { expectedVersion: 2, body: '提案書をお送りします。ご確認ください。' })
    expect(v3.body.data.draft.attachments.map((a: Json) => a.sha256)).toEqual([sha(file)])
  })

  it('a file from a folder only some members read keeps that mark in its version and through edits; the content\'s hash does not carry it', async () => {
    const d = await draft()
    const file = pdf(1000, 'origin')
    const send = (expectedVersion: number, bytes: Buffer, origin?: unknown) => ai(token, 'POST', `/outbound/${d.id}/attachments`, { expectedVersion, name: NAME, contentBase64: bytes.toString('base64'), ...(origin === undefined ? {} : { origin }) })
    // Only the two marks: anything else (a folder's name) is refused, not kept.
    expect((await send(1, file, '人事部/評価')).body.code).toBe('ATTACHMENT_INVALID')
    const plain = (await send(1, file)).body.data.draft
    expect(plain.attachments[0].origin).toBeUndefined()
    const marked = (await send(2, file, 'private')).body.data.draft
    expect(marked).toMatchObject({ version: 3, hash: plain.hash, attachments: [{ sha256: sha(file), origin: 'private' }] })
    // Said less carefully later (or by an older app): the mark stays, and nothing new is written.
    expect((await send(3, file, 'unknown')).body.data.draft).toMatchObject({ version: 3, attachments: [{ origin: 'private' }] })
    expect((await send(3, file)).body.data.draft).toMatchObject({ version: 3, attachments: [{ origin: 'private' }] })
    const edited = await ai(token, 'PUT', `/outbound/${d.id}`, { expectedVersion: 3, body: '本文を直しました。' })
    expect(edited.body.data.draft.attachments[0].origin).toBe('private')
    expect((await person('m-sato', 'GET', `/outbound/${d.id}`)).body.data.draft.attachments[0].origin).toBe('private')
  })

  it('a record\'s document is asked for on the same route, by the person or their AI: none there → said so, and the draft is as it was', async () => {
    const d = await draft()
    for (const ask of [person.bind(null, 'm-sato'), ai.bind(null, token)]) {
      const r = await ask('POST', `/outbound/${d.id}/attachments`, { ask: { recordId: bundleId } })
      expect([r.status, r.body.code]).toEqual([404, 'DOCUMENT_NOT_FOUND'])
    }
    expect((await person('m-tanaka', 'POST', `/outbound/${d.id}/attachments`, { ask: { recordId: bundleId } })).body.code).toBe('MAIL_NOT_FOUND')
    expect(versions(d.id)).toBe(1)
  })

  it('a file put in the place of another is one new version, the others and the order as they were — also when the draft is full', async () => {
    const d = await draft()
    const [a, b, c, a2] = ['a', 'b', 'c', 'a2'].map(seed => pdf(1000, seed))
    for (const [i, file] of [a, b, c].entries()) expect((await attach({ token }, d.id, i + 1, file, `${i}.pdf`)).status).toBe(200)
    const swap = (expectedVersion: number, replaces: unknown) => person('m-sato', 'POST', `/outbound/${d.id}/attachments`, { expectedVersion, name: '0.pdf', contentBase64: a2.toString('base64'), origin: 'private', replaces })
    expect((await swap(4, '../0.pdf')).body.code).toBe('ATTACHMENT_INVALID')
    expect((await swap(4, 'd'.repeat(64))).status).toBe(404)
    expect((await swap(3, sha(a))).body.code).toBe('VERSION_CONFLICT')
    expect(versions(d.id)).toBe(4)
    const now = (await swap(4, sha(a))).body.data.draft
    // Swapped with the person's session, but they changed nothing: still the AI's draft.
    expect(now).toMatchObject({ version: 5, lastChangedBy: 'ai', attachments: [{ name: '0.pdf', sha256: sha(a2), origin: 'private' }, { sha256: sha(b) }, { sha256: sha(c) }] })
    // The new bytes are on the draft already, unmarked: one file is left, and it says the more careful of the two.
    const same = await person('m-sato', 'POST', `/outbound/${d.id}/attachments`, { expectedVersion: 5, name: '0.pdf', contentBase64: b.toString('base64'), origin: 'private', replaces: sha(a2) })
    expect(same.body.data.draft).toMatchObject({ version: 6, attachments: [{ sha256: sha(b), origin: 'private' }, { sha256: sha(c) }] })
    // The person's own version stays theirs; the AI's swap after it is the AI's.
    expect((await person('m-sato', 'PUT', `/outbound/${d.id}`, { expectedVersion: 6, subject: '直した件名' })).body.data.draft.lastChangedBy).toBe('human')
    const next = (file: Buffer, expectedVersion: number, replaces: string) => ({ expectedVersion, name: '0.pdf', contentBase64: file.toString('base64'), replaces })
    expect((await person('m-sato', 'POST', `/outbound/${d.id}/attachments`, next(a, 7, sha(b)))).body.data.draft).toMatchObject({ version: 8, lastChangedBy: 'human' })
    expect((await ai(token, 'POST', `/outbound/${d.id}/attachments`, next(b, 8, sha(a)))).body.data.draft).toMatchObject({ version: 9, lastChangedBy: 'ai' })
    // What was shown before is not what would be sent: refused.
    const old = await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: d.hash, attachmentsShown: [sha(a), sha(b), sha(c)] })
    expect(old.body.code).toBe('CONTENT_CHANGED')
  })

  // 「直す」 (services/prepared-press.ts): the mail's own card is a door of the set too, and its 前 is what it said then.
  it('a mail of a set being corrected is not sent from its own card until the correction ends; its lines then and now', async () => {
    const d = await draft()
    const { insertRun } = await import('../helpers/run-move')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const { aiRuns } = sqliteCompanyData(db).forCompany(CO)
    const at = ts()
    const run = (id: string, more: Json) => insertRun(aiRuns, {
      id, subject: { kind: 'record', id: bundleId }, step: 'sample-sales__prepare', userId: 'm-sato', state: 'running', generation: 1, deviceId: 'device-mail-01', conversationId: id,
      claimExpiresAt: new Date(Date.now() + 3_600_000).toISOString(), failureClass: null, failureCode: null, retryAt: null, attempts: 0, pluginVersion: null, stepsVersion: null, procedure: null,
      createdAt: at, updatedAt: at, closedAt: null, ...more,
    })
    const close = (id: string) => db.prepare("UPDATE ai_runs SET state = 'done', device_id = NULL, claim_expires_at = NULL, closed_at = ? WHERE company_id = ? AND id = ?").run(ts(), CO, id)
    run('run-first', {})
    db.prepare("INSERT INTO ai_run_operations (company_id, run_id, key, kind, fingerprint, generation, state, ref_kind, ref_id, created_at, updated_at) VALUES (?, 'run-first', 'k', 'mail-draft', 'f', 1, 'done', 'outbound', ?, ?, ?)").run(CO, d.id, at, at)
    close('run-first')
    // Corrected twice over: the mail the first run made is held by the newest correction.
    run('run-second', { revises: 'run-first' })
    close('run-second')
    run('run-third', { revises: 'run-second' })
    const sent = sentCount()
    expect(await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: d.hash })).toMatchObject({ status: 409, body: { code: 'BEING_CORRECTED' } })
    expect(sentCount()).toBe(sent)

    const then = new Date().toISOString()
    await new Promise(r => setTimeout(r, 5))
    const file = pdf(2_000)
    expect((await attach({ token }, d.id, 1, file)).status).toBe(200)
    const lines = (asOf: string | null) => services.outboundMail.lines({ companyId: CO, userId: 'm-sato', role: 'member' }, d.id, asOf)
    expect(lines(then).map((l: Json) => l.label)).toEqual(['件名', '宛先', '本文'])
    expect(lines(null)).toEqual([...lines(then), { label: '添付', text: NAME, same: `${NAME}\n${sha(file)}` }])
    // Nobody else's.
    expect(services.outboundMail.lines({ companyId: CO, userId: 'm-tanaka', role: 'member' }, d.id, null)).toEqual([])

    close('run-third')
    const now = (await person('m-sato', 'GET', `/outbound/${d.id}`)).body.data.draft
    const ok = await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: now.hash, attachmentsShown: true })
    expect(ok.body.code, ok.text).not.toBe('BEING_CORRECTED')
  })

  it('only PDFs, 3 at most, 10 MB together, a name ending in .pdf; a stale version refused — nothing written', async () => {
    const d = await draft()
    const notPdf = await attach({ token }, d.id, 1, Buffer.concat([Buffer.from('MZ'), randomBytes(100)]))
    expect([notPdf.status, notPdf.body.code]).toEqual([400, 'ATTACHMENT_INVALID'])
    const badName = await attach({ token }, d.id, 1, pdf(100), 'proposal.exe')
    expect([badName.status, badName.body.code]).toEqual([400, 'ATTACHMENT_INVALID'])
    const stale = await attach({ token }, d.id, 0, pdf(100))
    expect([stale.status, stale.body.code]).toEqual([409, 'VERSION_CONFLICT'])
    expect(versions(d.id)).toBe(1)
    let v = 1
    for (const seed of ['a', 'b', 'c']) {
      const ok = await attach({ token }, d.id, v, pdf(1000, seed), `${seed}.pdf`)
      expect(ok.status, ok.text).toBe(200)
      v = ok.body.data.draft.version
    }
    const fourth = await attach({ token }, d.id, v, pdf(1000, 'd'), 'd.pdf')
    expect([fourth.status, fourth.body.code]).toEqual([400, 'ATTACHMENT_INVALID'])
    const big = await draft()
    const six = await attach({ token }, big.id, 1, pdf(6 * 1024 * 1024, 'six'))
    expect(six.status, six.text).toBe(200)
    const tooMuch = await attach({ token }, big.id, 2, pdf(5 * 1024 * 1024, 'five'), 'five.pdf')
    expect([tooMuch.status, tooMuch.body.code]).toEqual([400, 'ATTACHMENT_INVALID'])
    const oneTooBig = await attach({ user: 'm-sato' }, (await draft()).id, 1, pdf(10 * 1024 * 1024 + 1, 'big'))
    expect([400, 413]).toContain(oneTooBig.status)
    expect(oneTooBig.body.code).toBe('ATTACHMENT_INVALID')
    expect(db.prepare('SELECT COUNT(*) AS n FROM outbound_mail_attachments WHERE company_id = ? AND size > ?').get(CO, 10 * 1024 * 1024).n).toBe(0)
  })

  it('only the author: another member, another company\'s id and the AI\'s download get nothing; the person downloads exactly the bytes', async () => {
    const d = await draft()
    const file = pdf(4000)
    expect((await attach({ token }, d.id, 1, file)).status).toBe(200)
    const path = `/outbound/${d.id}/attachments/${sha(file)}`
    const mine = await download('m-sato', `${C()}${path}`)
    expect(mine.status).toBe(200)
    expect(mine.bytes.equals(file)).toBe(true)
    expect(mine.headers.get('content-type')).toBe('application/pdf')
    expect(mine.headers.get('cache-control')).toBe('no-store')
    expect(mine.headers.get('content-disposition')).toContain(encodeURIComponent(NAME))
    // The AI cannot download (no route) nor use the session's route.
    expect((await download(null, `/api/records-ai${path}`, token)).status).toBe(404)
    expect((await download(null, `${C()}${path}`, token)).status).toBe(401)
    // A colleague and another company: the same 404 as a missing draft, for download, upload and removal alike.
    const missing = await call({ user: 'm-other-owner', method: 'GET', path: `${C(OTHER)}/outbound/outbound_message-0000000000000000` })
    for (const [user, co] of [['m-tanaka', CO], ['m-other-owner', OTHER]]) {
      const got = await download(user, `${C(co)}${path}`)
      expect(got.status).toBe(404)
      expect(JSON.parse(got.bytes.toString())).toEqual(missing.body)
      const up = await call({ user, method: 'POST', path: `${C(co)}/outbound/${d.id}/attachments`, body: { expectedVersion: 2, name: 'x.pdf', contentBase64: pdf(10).toString('base64') } })
      expect([up.status, up.body]).toEqual([404, missing.body])
      const del = await call({ user, method: 'DELETE', path: `${C(co)}${path}?expectedVersion=2` })
      expect([del.status, del.body]).toEqual([404, missing.body])
    }
    expect(versions(d.id)).toBe(2)
    // A file the version does not name.
    expect((await download('m-sato', `${C()}/outbound/${d.id}/attachments/${'0'.repeat(64)}`)).status).toBe(404)
  })

  it('an app that does not show files (sends the hash only) cannot send them; a changed file after confirming stops the send', async () => {
    const d = await draft()
    const first = pdf(3000, 'first')
    const shown = (await attach({ token }, d.id, 1, first)).body.data.draft
    const before = sentCount()
    // A released app: only the hash.
    const old = await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: shown.hash })
    expect([old.status, old.body.code]).toEqual([409, 'ATTACHMENTS_NOT_SHOWN'])
    expect(old.body.error).toContain('アプリを新しく')
    // Naming another file than the version's is no better.
    const wrong = await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: shown.hash, attachmentsShown: ['0'.repeat(64)] })
    expect(wrong.body.code).toBe('ATTACHMENTS_NOT_SHOWN')
    // The AI swaps the file after the person looked: the shown version is no longer the current one.
    const second = pdf(3000, 'second')
    const removed = await ai(token, 'DELETE', `/outbound/${d.id}/attachments/${sha(first)}?expectedVersion=2`)
    expect(removed.status, removed.text).toBe(200)
    expect((await attach({ token }, d.id, 3, second)).status).toBe(200)
    const changed = await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: shown.hash, attachmentsShown: [sha(first)] })
    expect([changed.status, changed.body.code]).toEqual([409, 'CONTENT_CHANGED'])
    expect(changed.body.draft.attachments.map((a: Json) => a.sha256)).toEqual([sha(second)])
    expect(sentCount()).toBe(before)
    expect(stateOf(d.id).state).toBe('draft')
  })

  it('the stored bytes are checked before anything leaves: other bytes under the same name → ATTACHMENT_CHANGED, nothing sent', async () => {
    const d = await draft()
    const file = pdf(3000, 'kept')
    const v = (await attach({ token }, d.id, 1, file)).body.data.draft
    const before = sentCount()
    const tampered = Buffer.from(file)
    tampered[tampered.length - 1] ^= 0xff
    db.prepare('UPDATE outbound_mail_attachments SET bytes = ? WHERE company_id = ? AND message_id = ?').run(tampered, CO, d.id)
    const r = await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: v.hash, attachmentsShown: [sha(file)] })
    expect([r.status, r.body.code]).toEqual([409, 'ATTACHMENT_CHANGED'])
    expect(sentCount()).toBe(before)
    expect(db.prepare('SELECT COUNT(*) AS n FROM outbound_sends WHERE company_id = ? AND message_id = ?').get(CO, d.id).n).toBe(0)
    expect(stateOf(d.id).state).toBe('draft')
  })

  it('sent through Gmail\'s upload as multipart/mixed: the text as written, each PDF with its Japanese name; a mail without files keeps the plain send', async () => {
    const d = await draft()
    const a = pdf(70_001, 'one')
    const b = pdf(2_000, 'two')
    expect((await attach({ user: 'm-sato' }, d.id, 1, a)).status).toBe(200)
    const v = (await attach({ token }, d.id, 2, b, '別紙_見積.pdf')).body.data.draft
    const before = google.sent.length
    const r = await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: v.hash, attachmentsShown: [sha(b), sha(a)] })
    expect(r.body.data?.outcome, r.text).toBe('sent')
    expect(google.sent.length).toBe(before + 1)
    const mail = google.sent[google.sent.length - 1]
    expect(mail.via).toBe('upload')
    expect(mail.headers['content-type']).toMatch(/^multipart\/mixed; boundary="acb-mixed-[0-9a-f]{32}"$/)
    expect(mail.to).toEqual([GOOGLE_SEED.customerSuzuki])
    expect(mail.body).toBe('提案書をお送りします。')
    expect(mail.attachments.map(f => [f.filename, f.contentType])).toEqual([[NAME, 'application/pdf'], ['別紙_見積.pdf', 'application/pdf']])
    expect(mail.attachments[0].bytes.equals(a)).toBe(true)
    expect(mail.attachments[1].bytes.equals(b)).toBe(true)
    expect(r.body.data.draft).toMatchObject({ state: 'sent', providerMessageId: mail.id })
    // Every mail sent without files went the plain way (the upload is only for files).
    expect(google.sent.filter(m => m.via === 'upload')).toHaveLength(1)
    expect(google.sent.filter(m => m.attachments.length === 0).every(m => m.via === 'raw')).toBe(true)
    // The Google client's one guard lets exactly this upload through.
    const { gmailCallAllowed, GOOGLE_SCOPE } = await import('../../../shared/core/google')
    const up = { api: 'gmail', method: 'POST', path: '/upload/gmail/v1/users/me/messages/send', scope: GOOGLE_SCOPE.gmailSend, query: { uploadType: 'media' }, rawContentType: 'message/rfc822' }
    expect(gmailCallAllowed(up)).toBe(true)
    for (const bad of [
      { ...up, query: { uploadType: 'multipart' } }, { ...up, query: { uploadType: 'media', alt: 'json' } }, { ...up, query: {} },
      { ...up, rawContentType: 'multipart/related' }, { ...up, scope: GOOGLE_SCOPE.gmailModify }, { ...up, method: 'PUT' },
      { ...up, path: '/upload/gmail/v1/users/me/drafts' }, { ...up, path: '/upload/gmail/v1/users/someone@else.example/messages/send' },
      { ...up, path: '/upload/gmail/v1/users/me/messages/import' }, { ...up, api: 'drive' },
    ]) expect(gmailCallAllowed(bad), JSON.stringify(bad)).toBe(false)
  })

  it('the mark is the author\'s alone: a colleague who opens the sent mail gets its files without it', async () => {
    const d = await draft()
    const file = pdf(1000, 'origin-sent')
    const marked = (await ai(token, 'POST', `/outbound/${d.id}/attachments`, { expectedVersion: 1, name: NAME, contentBase64: file.toString('base64'), origin: 'private' })).body.data.draft
    // The colleague is on CC, so the sent mail opens for them in full.
    const typed = await person('m-sato', 'POST', `/outbound/${d.id}/recipients`, { email: EMAILS['m-tanaka'] })
    const v = (await person('m-sato', 'PUT', `/outbound/${d.id}`, { expectedVersion: marked.version, ccRefs: [typed.body.data.recipient.ref] })).body.data.draft
    expect(v.cc.map((r: Json) => r.email)).toEqual([EMAILS['m-tanaka']])
    const sent = await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: v.hash, attachmentsShown: [sha(file)] })
    expect(sent.body.data?.outcome, sent.text).toBe('sent')
    const files = async (user: string) => (await person(user, 'GET', `/outbound/${d.id}`)).body.data.draft.attachments
    expect(await files('m-sato')).toMatchObject([{ sha256: sha(file), origin: 'private' }])
    expect(await files('m-tanaka')).toEqual([{ name: NAME, size: file.byteLength, sha256: sha(file), bytesDeleted: false }])
    // The same once the file itself is gone (the other way a file is listed).
    db.prepare('UPDATE outbound_mail_attachments SET bytes = NULL, bytes_deleted_at = ? WHERE company_id = ? AND message_id = ?').run(new Date().toISOString(), CO, d.id)
    expect(await files('m-sato')).toMatchObject([{ bytesDeleted: true, origin: 'private' }])
    expect((await files('m-tanaka')).map((a: Json) => [a.bytesDeleted, 'origin' in a])).toEqual([[true, false]])
  })

  it('a person takes a file off (a new version); the bytes of files no longer in it go when the draft is discarded, the rest 30 days after', async () => {
    const d = await draft()
    const keep = pdf(1000, 'keep')
    const drop = pdf(1000, 'drop')
    expect((await attach({ token }, d.id, 1, keep)).status).toBe(200)
    expect((await attach({ token }, d.id, 2, drop, 'drop.pdf')).status).toBe(200)
    const off = await call({ user: 'm-sato', method: 'DELETE', path: `${C()}/outbound/${d.id}/attachments/${sha(drop)}?expectedVersion=3` })
    expect(off.status, off.text).toBe(200)
    expect(off.body.data.draft).toMatchObject({ version: 4, lastChangedBy: 'human' })
    expect(off.body.data.draft.attachments.map((a: Json) => a.name)).toEqual([NAME])
    const notThere = await call({ user: 'm-sato', method: 'DELETE', path: `${C()}/outbound/${d.id}/attachments/${sha(drop)}?expectedVersion=4` })
    expect([notThere.status, notThere.body.code]).toEqual([404, 'ATTACHMENT_NOT_FOUND'])
    // Still a draft: both kept (an earlier version names the one taken off).
    expect(bytesOf(d.id, sha(drop))).not.toBeNull()
    expect((await person('m-sato', 'POST', `/outbound/${d.id}/discard`, {})).body.data.draft.state).toBe('discarded')
    expect(bytesOf(d.id, sha(drop))).toBeNull()
    expect(bytesOf(d.id, sha(keep))).not.toBeNull()
    // 30 days later the rest goes with the body; the name, size and sha256 stay.
    const { createOutboundMailService } = await import('../../src/services/mail/outbound-mail')
    const { createFixedPayloads } = await import('../../src/services/fixed-payloads')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
    const companyData = sqliteCompanyData(db)
    const nowMs = Date.now() + 31 * 24 * 3600_000
    const clock = { nowMs: () => nowMs, now: () => new Date(nowMs).toISOString() }
    const service = createOutboundMailService({
      corrections: { sendRefusal: () => null, standsFor: (_co, id) => id, chainOf: (_co, runId) => [runId] },
      dailySendLimit: 300,
      companyData, transactions: sqliteTransactions(db), clock, ids: { newId: () => 'x', newToken: () => 'x' },
      writer: null as never, digest: () => '', members: () => [], meetingAttendees: async () => null,
      bundleContacts: async () => ({ ok: false, reason: 'x' }), mail: { senderAccount: async () => ({ ok: false, reason: 'unavailable' }), send: async () => ({ ok: false, kind: 'not-sent', reason: 'x' }) },
      companyIds: () => [CO, OTHER], payloads: createFixedPayloads({ companyData, clock }),
    })
    service.cleanupBodies()
    expect(bytesOf(d.id, sha(keep))).toBeNull()
    const kept = (await person('m-sato', 'GET', `/outbound/${d.id}`)).body.data.draft
    expect(kept.attachments).toEqual([{ name: NAME, size: 1000, sha256: sha(keep), bytesDeleted: true, bytesDeletedText: expect.stringContaining('下書きを捨ててから30日') }])
    const gone = await download('m-sato', `${C()}/outbound/${d.id}/attachments/${sha(keep)}`)
    expect(gone.status).toBe(410)
    // Sent mails lose their files' bytes the same way.
    const sentWithFiles = db.prepare('SELECT COUNT(*) AS n FROM outbound_mail_attachments a JOIN outbound_mails m ON m.company_id = a.company_id AND m.message_id = a.message_id WHERE a.company_id = ? AND m.finished_at IS NOT NULL AND a.bytes IS NOT NULL').get(CO).n
    expect(sentWithFiles).toBe(0)
  })

  describe('a draft nobody changed for 90 days loses its files\' copies (outbound-mail.md "Retention", owner decision 2026-12-14)', () => {
    const DAY = 24 * 3600_000
    const backdate = (id: string, days: number) =>
      db.prepare('UPDATE outbound_mail_versions SET created_at = ? WHERE company_id = ? AND message_id = ?').run(new Date(Date.now() - days * DAY).toISOString(), CO, id)
    const deletedAt = (co: string, id: string) => (db.prepare('SELECT bytes_deleted_at FROM outbound_mail_attachments WHERE company_id = ? AND message_id = ?').all(co, id) as Json[]).map(r => r.bytes_deleted_at)
    async function retentionAt(nowMs: number) {
      const { createOutboundMailService } = await import('../../src/services/mail/outbound-mail')
      const { createFixedPayloads } = await import('../../src/services/fixed-payloads')
      const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
      const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
      const companyData = sqliteCompanyData(db)
      const clock = { nowMs: () => nowMs, now: () => new Date(nowMs).toISOString() }
      return createOutboundMailService({
      corrections: { sendRefusal: () => null, standsFor: (_co, id) => id, chainOf: (_co, runId) => [runId] },
        companyData, transactions: sqliteTransactions(db), clock, ids: { newId: () => 'x', newToken: () => 'x' },
        writer: null as never, digest: () => '', members: () => [], meetingAttendees: async () => null,
        bundleContacts: async () => ({ ok: false, reason: 'x' }), mail: { senderAccount: async () => ({ ok: false, reason: 'unavailable' }), send: async () => ({ ok: false, kind: 'not-sent', reason: 'x' }) },
        companyIds: () => [CO, OTHER], payloads: createFixedPayloads({ companyData, clock }),
      })
    }
    const shared = pdf(2000, 'shared-90')
    const young = pdf(2000, 'young-90')
    let idle: Json
    let sameFileLater: Json
    let almost: Json
    let discardedToday: Json
    const discardedFile = pdf(2000, 'discarded-90')
    // Old drafts whose send is under way / unknown (kept: the person still decides), or came back not sent (removed),
    // and one discarded after its copy was removed (still told the idle rule, never 「送ってから」).
    const sendFixtures: Record<'sending' | 'unknown' | 'sentUnfinished' | 'notSent' | 'discardedAfter', { id: string; file: Buffer }> = {} as never
    const now = Date.now()

    beforeAll(async () => {
      idle = await draft()
      expect((await attach({ token }, idle.id, 1, shared)).status).toBe(200)
      sameFileLater = await draft()
      expect((await attach({ token }, sameFileLater.id, 1, shared)).status).toBe(200)
      almost = await draft()
      expect((await attach({ token }, almost.id, 1, young)).status).toBe(200)
      backdate(idle.id, 91)
      backdate(almost.id, 89)
      // Drafted long ago, discarded today: the 30-day rule of a finished mail decides, not the idle one.
      discardedToday = await draft()
      expect((await attach({ token }, discardedToday.id, 1, discardedFile)).status).toBe(200)
      expect((await person('m-sato', 'POST', `/outbound/${discardedToday.id}/discard`, {})).body.data.draft.state).toBe('discarded')
      backdate(discardedToday.id, 120)
      const { sqliteCompanyData: data } = await import('../../src/adapters/sqlite/company-data')
      const outbound = data(db).forCompany(CO).outbound
      // `sentUnfinished`: the send row says sent, the mail not marked finished yet (a stop between the two writes).
      for (const kind of ['sending', 'unknown', 'sentUnfinished', 'notSent', 'discardedAfter'] as const) {
        const d = await draft()
        const file = pdf(2000, `fixture-${kind}`)
        const v = (await attach({ token }, d.id, 1, file)).body.data.draft
        backdate(d.id, 91)
        if (kind !== 'discardedAfter') {
          expect(outbound.startSend({ id: `send-${kind}-${d.id}`, messageId: d.id, version: v.version, hash: v.hash, by: 'm-sato', startedAt: new Date(now - 91 * DAY).toISOString() })).toBe(true)
          if (kind === 'unknown') expect(outbound.interruptSend(`send-${kind}-${d.id}`, new Date(now - 90 * DAY).toISOString())).toBe(true)
          if (kind === 'sentUnfinished') expect(outbound.finishSend(`send-${kind}-${d.id}`, sendOutcomeOf({ ok: true }), null, 'gm-x', new Date(now - DAY).toISOString())).toBe(true)
          if (kind === 'notSent') expect(outbound.finishSend(`send-${kind}-${d.id}`, sendOutcomeOf({ ok: false, kind: 'not-sent' }), 'x', null, new Date(now - 91 * DAY).toISOString())).toBe(true)
        }
        sendFixtures[kind] = { id: d.id, file }
      }
      // Another company holds a draft of the same id and file, changed today (the handle keeps them apart).
      const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
      const other = sqliteCompanyData(db).forCompany(OTHER).outbound
      const at = new Date(now).toISOString()
      other.insertMail({ messageId: idle.id, authorId: 'm-other-owner', fromEmail: 'owner@other.example', meetingId: null, bundleId: null, createdAt: at, finishedAt: null, bodyDeletedAt: null })
      other.insertVersion({ messageId: idle.id, version: 1, to: [], cc: [], attachments: [{ name: NAME, size: shared.byteLength, sha256: sha(shared) }], actorKind: 'human', createdAt: at })
      other.putAttachment({ messageId: idle.id, sha256: sha(shared), name: NAME, size: shared.byteLength, bytes: shared, addedBy: 'm-other-owner', addedAt: at })
      backdate(idle.id, 91) // (CO only)
    })

    it('removes the copy of a draft unchanged for more than 90 days; keeps one changed 89 days ago, the same file in a draft changed today, another company\'s, a mail discarded today and a send under way or unknown; a second run changes nothing', async () => {
      const service = await retentionAt(now)
      expect(service.cleanupBodies()).toEqual({ deleted: 0, draftFiles: 3 })
      expect(bytesOf(idle.id, sha(shared))).toBeNull()
      expect(bytesOf(sameFileLater.id, sha(shared))).not.toBeNull()
      expect(bytesOf(almost.id, sha(young))).not.toBeNull()
      expect(bytesOf(discardedToday.id, sha(discardedFile))).not.toBeNull()
      expect(bytesOf(sendFixtures.sending.id, sha(sendFixtures.sending.file))).not.toBeNull()
      expect(bytesOf(sendFixtures.unknown.id, sha(sendFixtures.unknown.file))).not.toBeNull()
      expect(bytesOf(sendFixtures.sentUnfinished.id, sha(sendFixtures.sentUnfinished.file))).not.toBeNull()
      expect(bytesOf(sendFixtures.notSent.id, sha(sendFixtures.notSent.file))).toBeNull()
      expect(bytesOf(sendFixtures.discardedAfter.id, sha(sendFixtures.discardedAfter.file))).toBeNull()
      const otherRow = db.prepare('SELECT bytes, bytes_deleted_at FROM outbound_mail_attachments WHERE company_id = ? AND message_id = ?').get(OTHER, idle.id) as Json
      expect(otherRow.bytes).not.toBeNull()
      expect(otherRow.bytes_deleted_at).toBeNull()
      // Idempotent: nothing more to do, the time it was removed stays the first run's.
      const first = deletedAt(CO, idle.id)
      expect(first).toEqual([expect.any(String)])
      expect((await retentionAt(now + 3600_000)).cleanupBodies()).toEqual({ deleted: 0, draftFiles: 0 })
      expect(deletedAt(CO, idle.id)).toEqual(first)
      // The draft itself, its text and the file's name, size and sha256 stay.
      expect(stateOf(idle.id).state).toBe('draft')
    })

    it('the draft says so in plain words to the member and the AI; opening or sending it answers that sentence, nothing sent', async () => {
      const view = (await person('m-sato', 'GET', `/outbound/${idle.id}`)).body.data.draft
      expect(view.body).toBe('提案書をお送りします。')
      expect(view.attachments).toEqual([{ name: NAME, size: shared.byteLength, sha256: sha(shared), bytesDeleted: true, bytesDeletedText: expect.stringContaining('下書きが90日変わらなかった') }])
      const forAi = await ai(token, 'GET', `/outbound/${idle.id}`)
      expect(forAi.status, forAi.text).toBe(200)
      expect(forAi.body.data.draft.attachments[0].bytesDeletedText).toContain('もう一度付けて')
      const opened = await download('m-sato', `${C()}/outbound/${idle.id}/attachments/${sha(shared)}`)
      expect(opened.status).toBe(410)
      expect(JSON.parse(opened.bytes.toString())).toMatchObject({ code: 'ATTACHMENT_GONE', error: expect.stringContaining('下書きが90日変わらなかった') })
      const before = sentCount()
      const sent = await person('m-sato', 'POST', `/outbound/${idle.id}/send`, { hash: view.hash, attachmentsShown: [sha(shared)] })
      expect([sent.status, sent.body.code]).toEqual([409, 'ATTACHMENT_GONE'])
      // Asked before a set's press starts anything: the same answer, and none about a mail that is not theirs.
      const askedBy = (userId: string) => services.outboundMail.filesRefusal({ companyId: CO, userId, role: 'member' }, idle.id)
      expect(await askedBy('m-sato')).toMatchObject({ ok: false, body: { code: 'ATTACHMENT_GONE', error: sent.body.error } })
      expect(await askedBy('m-tanaka')).toBeNull()
      expect(sent.body.error).toContain('何も送っていません')
      expect(sentCount()).toBe(before)
      expect((db.prepare('SELECT COUNT(*) AS n FROM outbound_sends WHERE company_id = ? AND message_id = ?').get(CO, idle.id) as Json).n).toBe(0)
      // Discarded after its copy was removed: still the idle draft's reason (never 「送ってから…Gmail に残っています」).
      const after = sendFixtures.discardedAfter.id
      expect((await person('m-sato', 'POST', `/outbound/${after}/discard`, {})).body.data.draft.state).toBe('discarded')
      const read = (await person('m-sato', 'GET', `/outbound/${after}`)).body.data.draft
      expect(read.attachments[0].bytesDeletedText).toContain('下書きが90日変わらなかった')
      const openedAfter = await download('m-sato', `${C()}/outbound/${after}/attachments/${sha(sendFixtures.discardedAfter.file)}`)
      expect(JSON.parse(openedAfter.bytes.toString()).error).toContain('下書きが90日変わらなかった')
      expect(stateOf(idle.id).state).toBe('draft')
    })

    it('attaching the same file again keeps it again with a new version, so the 90 days start over', async () => {
      const again = await attach({ token }, idle.id, 2, shared)
      expect(again.status, again.text).toBe(200)
      expect(again.body.data.draft).toMatchObject({ version: 3, attachments: [{ sha256: sha(shared), bytesDeleted: false }] })
      expect(bytesOf(idle.id, sha(shared))).not.toBeNull()
      expect((await retentionAt(Date.now())).cleanupBodies().draftFiles).toBe(0)
      expect(bytesOf(idle.id, sha(shared))).not.toBeNull()
    })
  })

  it('no file name or bytes in any log line', () => {
    const logs = logLines.join('\n')
    for (const word of ['提案書（株式会社サンプル様）', '別紙_見積', '%PDF-', encodeURIComponent('提案書')]) expect(logs).not.toContain(word)
  })
})

describe('one send per source: what was already sent is shown, a reason lets it go (outbound-mail.md "One send per source")', () => {
  let writer: Json
  let satoToken: string, tanakaToken: string
  const sendRow = (messageId: string) => db.prepare('SELECT source_key, resend_reason, outcome FROM outbound_sends WHERE company_id = ? AND message_id = ? ORDER BY started_at DESC LIMIT 1').get(CO, messageId) as Json

  /** A sales meeting of the company (both members read 営業部), no まとまり: its source is the meeting. */
  function meeting(title: string): string {
    const made = writer.create(CO, {
      type: 'meeting', title, folder: '営業部', state: 'received', fields: { assignee: 'm-sato', external_count: 1 },
      links: {}, actor: { id: 'm-sato', kind: 'human', source: null },
    })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    return made.record.id
  }
  /** The member's AI drafts a mail about `context` to 阿部 (a member: no calendar or HubSpot read is needed to send it). */
  async function drafted(token: string, context: Record<string, unknown>) {
    const refs = (await ai(token, 'POST', '/outbound-recipients', context)).body.data.recipients as Json[]
    const to = refs.find(x => x.source === 'member' && x.email === EMAILS['m-owner']).ref
    const made = await ai(token, 'POST', '/outbound', { ...context, toRefs: [to], subject: `本日のお礼 ${Math.random()}`, body: '本日はありがとうございました。' })
    expect(made.status, made.text).toBe(201)
    return made.body.data as Json
  }
  const send = (user: string, d: Json, extra: Record<string, unknown> = {}) => person(user, 'POST', `/outbound/${d.id}/send`, { hash: d.hash, ...extra })

  beforeAll(async () => {
    const { createServiceRecordWriter } = await import('../../src/services/record-engine')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
    const { systemClock, randomIds } = await import('../../src/adapters/system')
    writer = createServiceRecordWriter({
      companyData: sqliteCompanyData(db), transactions: sqliteTransactions(db), clock: systemClock, ids: randomIds,
      isMember: () => true, roleOf: () => 'member', notify: () => {},
    })
    await allow('m-sato', ['mail'])
    await allow('m-tanaka', ['mail'])
    satoToken = await tokenFor('m-sato')
    tanakaToken = await tokenFor('m-tanaka')
  })

  describe('a mail made before its meeting belonged to a まとまり, asked for again after', () => {
    const mailRow = (id: string) => db.prepare('SELECT folder, personal_owner FROM records WHERE company_id = ? AND id = ?').get(CO, id) as Json
    const tiedTo = (id: string) => (db.prepare('SELECT deal_id FROM outbound_mails WHERE company_id = ? AND message_id = ?').get(CO, id) as Json).deal_id
    const listed = (userId: string) => services.outboundMail.ownMailsAbout({ companyId: CO, userId, role: 'member' }, bundleId).map((m: Json) => m.id) as string[]
    /** What the person's choice of the まとまり leaves on the meeting. */
    const belongs = (m: string) => {
      const version = stateOf(m).version
      const moved = writer.transition(CO, { recordId: m, action: 'link_bundle', expectedVersion: version, to: null, links: { bundle: [bundleId] }, actor: { id: 'm-sato', kind: 'human', source: null } })
      expect(moved.ok, JSON.stringify(moved)).toBe(true)
    }
    const again = async (token: string, m: string, d: Json) => {
      const refs = (await ai(token, 'POST', '/outbound-recipients', { meetingId: m })).body.data.recipients as Json[]
      const r = await ai(token, 'POST', '/outbound', { meetingId: m, toRefs: [pick(refs, 'member', EMAILS['m-owner']).ref], subject: d.subject, body: '別の本文' })
      expect([r.status, r.body.data?.reused], r.text).toEqual([200, true])
      return r.body.data.draft as Json
    }

    it('the author\'s draft is on the まとまり\'s screen from the moment the meeting belongs to it, with nothing written; it leaves with the meeting', async () => {
      const m = meeting('議事録を読んだ時にお礼を書いた商談')
      const { draft } = await drafted(satoToken, { meetingId: m })
      const before = [stateOf(draft.id).version, stateOf(bundleId).version, mailRow(draft.id)]
      expect(listed('m-sato')).not.toContain(draft.id)
      belongs(m)
      expect(listed('m-sato')).toContain(draft.id)
      // 田中 reads the まとまり and the meeting, and still sees no draft of 佐藤's.
      expect(listed('m-tanaka')).not.toContain(draft.id)
      expect((await person('m-tanaka', 'GET', `/outbound/${draft.id}`)).status).toBe(404)
      expect([stateOf(draft.id).version, stateOf(bundleId).version, mailRow(draft.id)]).toEqual(before)
      // A meeting its author no longer reads says nothing of where it belongs.
      db.prepare('UPDATE records SET folder = NULL, personal_owner = ? WHERE company_id = ? AND id = ?').run('m-tanaka', CO, m)
      expect(listed('m-sato')).not.toContain(draft.id)
      db.prepare('UPDATE records SET folder = ?, personal_owner = NULL WHERE company_id = ? AND id = ?').run('営業部', CO, m)
      expect(listed('m-sato')).toContain(draft.id)
      const moved = writer.transition(CO, { recordId: m, action: 'link_bundle', expectedVersion: stateOf(m).version, to: null, links: { bundle: [] }, actor: { id: 'm-sato', kind: 'human', source: null } })
      expect(moved.ok, JSON.stringify(moved)).toBe(true)
      expect(listed('m-sato')).not.toContain(draft.id)
    })

    it('the author\'s draft is tied to the まとまり, so its screen lists it — same place, same words, nobody else sees it', async () => {
      const m = meeting('先にお礼を書いた商談')
      const { draft } = await drafted(satoToken, { meetingId: m })
      const place = mailRow(draft.id)
      expect(draft.bundleId).toBeNull()
      belongs(m)
      expect(tiedTo(draft.id)).toBeNull()

      // 田中's AI asks about the same meeting first: 佐藤's draft is not theirs, so it is neither returned nor tied.
      const own = await drafted(tanakaToken, { meetingId: m })
      expect(own.draft.id).not.toBe(draft.id)
      expect(tiedTo(draft.id)).toBeNull()

      const got = await again(satoToken, m, draft)
      expect(got).toMatchObject({ id: draft.id, bundleId, state: 'draft', version: draft.version, hash: draft.hash })
      expect(listed('m-sato')).toContain(draft.id)
      expect(mailRow(draft.id)).toEqual(place)
      expect(listed('m-tanaka')).not.toContain(draft.id)
      expect((await person('m-tanaka', 'GET', `/outbound/${draft.id}`)).status).toBe(404)
      // Asked once more: nothing more is written.
      const { version } = stateOf(draft.id)
      await again(satoToken, m, draft)
      expect(stateOf(draft.id).version).toBe(version)
      // The form's list still names the draft's recipient by the ref the draft holds (its tick is found by it).
      const offered = (await person('m-sato', 'GET', `/outbound/${draft.id}/recipients`)).body.data.recipients as Json[]
      expect(pick(offered, 'member', EMAILS['m-owner']).ref).toBe(draft.to[0].ref)
      // And it still goes out as shown.
      const went = await send('m-sato', got)
      expect(went.body.data?.outcome, went.text).toBe('sent')
    })

    it('a まとまり the AI names that is not the meeting\'s own: the draft comes back, tied to nothing', async () => {
      const m = meeting('別の案件を名指しされた商談')
      const { draft } = await drafted(satoToken, { meetingId: m })
      const naming = async () => {
        const refs = (await ai(satoToken, 'POST', '/outbound-recipients', { meetingId: m, bundleId })).body.data.recipients as Json[]
        const r = await ai(satoToken, 'POST', '/outbound', { meetingId: m, bundleId, toRefs: [pick(refs, 'member', EMAILS['m-owner']).ref], subject: draft.subject, body: '別の本文' })
        expect([r.status, r.body.data?.draft.id, r.body.data?.draft.bundleId], r.text).toEqual([200, draft.id, null])
      }
      // The meeting belongs to none; then to another one.
      await naming()
      const other = services.recordEngine.create({ companyId: CO, userId: 'm-sato', role: 'member' }, { kind: 'human' }, { type: 'project', title: '会議の本当のまとまり', personal: true })
      expect(other.ok, JSON.stringify(other)).toBe(true)
      const otherId = (db.prepare("SELECT id FROM records WHERE company_id = ? AND type = 'project' ORDER BY created_at DESC LIMIT 1").get(CO) as Json).id as string
      const moved = writer.transition(CO, { recordId: m, action: 'link_bundle', expectedVersion: stateOf(m).version, to: null, links: { bundle: [otherId] }, actor: { id: 'm-sato', kind: 'human', source: null } })
      expect(moved.ok, JSON.stringify(moved)).toBe(true)
      await naming()
      expect(listed('m-sato')).not.toContain(draft.id)
    })

    it('one already sent is listed as sent; one whose send is under way is left alone', async () => {
      const m = meeting('先に送った商談')
      const { draft } = await drafted(satoToken, { meetingId: m })
      expect((await send('m-sato', draft)).body.data?.outcome).toBe('sent')
      belongs(m)
      db.prepare("UPDATE outbound_sends SET outcome = 'sending' WHERE company_id = ? AND message_id = ?").run(CO, draft.id)
      db.prepare("UPDATE record_state SET state = 'draft' WHERE company_id = ? AND record_id = ?").run(CO, draft.id)
      const { version } = stateOf(draft.id)
      await again(satoToken, m, draft)
      expect([stateOf(draft.id).version, tiedTo(draft.id)]).toEqual([version, null])
      db.prepare("UPDATE outbound_sends SET outcome = 'sent' WHERE company_id = ? AND message_id = ?").run(CO, draft.id)
      db.prepare("UPDATE record_state SET state = 'sent' WHERE company_id = ? AND record_id = ?").run(CO, draft.id)
      expect((await again(satoToken, m, draft)).state).toBe('sent')
      expect(listed('m-sato')).toContain(draft.id)
    })

    it('a draft placed for more people than the まとまり is not tied to it', async () => {
      const m = meeting('広い場所の商談')
      const { draft } = await drafted(satoToken, { meetingId: m })
      belongs(m)
      const { folder } = mailRow(bundleId)
      db.prepare("INSERT OR IGNORE INTO scopes (id, company_id, path, kind, created_at) VALUES ('om-s-few', ?, '営業部/少人数', 'folder', ?)").run(CO, ts())
      db.prepare("INSERT OR IGNORE INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'om-r-few0', 'om-s-few', 'everyone', NULL, 0, 0, ?), (?, 'om-r-few', 'om-s-few', 'user', 'm-sato', 1, 1, ?)").run(CO, ts(), CO, ts())
      db.prepare('UPDATE records SET folder = ? WHERE company_id = ? AND id = ?').run('営業部/少人数', CO, bundleId)
      try {
        expect((await again(satoToken, m, draft)).bundleId).toBeNull()
      } finally {
        db.prepare('UPDATE records SET folder = ? WHERE company_id = ? AND id = ?').run(folder, CO, bundleId)
      }
      expect(tiedTo(draft.id)).toBeNull()
    })
  })

  it('the second sender sees who sent and when, and passes only with a reason (kept in the ledger and the send row)', async () => {
    const m = meeting('お礼を送る商談')
    const first = (await drafted(satoToken, { meetingId: m })).draft
    expect((await send('m-sato', first)).body.data?.outcome).toBe('sent')
    expect(sendRow(first.id).source_key).toBe(`meeting:${m}`)

    // 田中's AI is not stopped from drafting; it is told 佐藤 sent one (it can read that mail).
    const made = await drafted(tanakaToken, { meetingId: m })
    expect(made.alreadySent).toMatchObject({ messageId: first.id, by: 'm-sato', byName: '佐藤 健', kind: 'meeting' })
    const second = made.draft
    const sent = sentCount()
    const r = await send('m-tanaka', second)
    expect([r.status, r.body.code]).toEqual([409, 'ALREADY_SENT_FOR_SOURCE'])
    expect(r.body.alreadySent).toMatchObject({ messageId: first.id, by: 'm-sato', byName: '佐藤 健', kind: 'meeting' })
    expect(r.body.alreadySent.message).toMatch(/^この会議のお礼メールは佐藤 健さんが \d\d\/\d\d \d\d:\d\d に送りました$/)
    expect(sentCount()).toBe(sent)
    expect(stateOf(second.id).state).toBe('draft')
    // Not a reason: refused before anything leaves.
    for (const bad of ['', '   ', 'x'.repeat(201), '一行目\n二行目', 42]) {
      expect((await send('m-tanaka', second, { resendReason: bad })).body.code, String(bad)).toBe('RESEND_REASON_INVALID')
    }
    expect(sentCount()).toBe(sent)

    const reason = '先方の別の担当者にも送ってほしいと言われたため'
    const passed = await send('m-tanaka', second, { resendReason: reason })
    expect(passed.body.data?.outcome, passed.text).toBe('sent')
    expect(sentCount()).toBe(sent + 1)
    expect(sendRow(second.id)).toMatchObject({ source_key: `meeting:${m}`, resend_reason: reason, outcome: 'sent' })
    const entry = services.recordEngine.history(owner, second.id).value.entries.at(-1)
    expect(entry).toMatchObject({ action: 'send', actorId: 'm-tanaka' })
    expect(entry.note).toContain(reason)
  })

  it('a proposal (案) its mail was prepared for is put away once the mail is sent — its author\'s own, still a proposal, with nothing else prepared', async () => {
    const m = meeting('お礼の案が残る商談')
    const { draft } = await drafted(satoToken, { meetingId: m })
    const other = (await drafted(satoToken, { meetingId: m })).draft
    // As the reading's AI makes its homework: a proposal of the meeting.
    const task = async (title: string, prepared: string[], assignee = 'm-sato') => {
      const made = await ai(satoToken, 'POST', '/item', { type: 'task', title, folder: '営業部', fields: { assignee }, links: { meeting: [m], prepared } })
      expect(made.status, made.text).toBe(201)
      expect(stateOf(made.body.data.record.id).state).toBe('proposed')
      return made.body.data.record.id as string
    }
    const thanks = await task('先方にお礼のメールを送る', [draft.id])
    const both = await task('お礼と、別のご案内を送る', [draft.id, other.id])
    const kept = { accepted: await task('引き受けたお礼の連絡', [draft.id]), colleague: await task('田中さんが送る分', [draft.id], 'm-tanaka'), unrelated: await task('見積もりを送る', []) }
    const adopted = await services.recordEngine.act({ companyId: CO, userId: 'm-sato', role: 'member' }, { kind: 'human' }, kept.accepted, 'adopt', { expectedVersion: stateOf(kept.accepted).version })
    expect(adopted.ok, JSON.stringify(adopted)).toBe(true)

    const refused = await person('m-sato', 'POST', `/outbound/${draft.id}/send`, { hash: 'not-the-one-shown' })
    expect(refused.status).not.toBe(200)
    expect(stateOf(thanks).state).toBe('proposed')

    expect((await send('m-sato', draft)).body.data?.outcome).toBe('sent')
    expect(stateOf(thanks).state).toBe('dismissed')
    expect(services.recordEngine.history(owner, thanks).value.entries.at(-1)).toMatchObject({ action: 'dismiss', actorId: 'acb:mail-sent', note: '用意していたメールを送ったので、しまいました' })
    expect([stateOf(both).state, stateOf(kept.accepted).state, stateOf(kept.colleague).state, stateOf(kept.unrelated).state]).toEqual(['proposed', 'todo', 'proposed', 'proposed'])

    // The other mail goes out too: now everything prepared for it has been sent.
    expect((await send('m-sato', other, { resendReason: '別のご案内のため' })).body.data?.outcome).toBe('sent')
    expect(stateOf(both).state).toBe('dismissed')
    // Put away too much: its person brings it back, and it stays back.
    const back = await services.recordEngine.act({ companyId: CO, userId: 'm-sato', role: 'member' }, { kind: 'human' }, thanks, 'propose_again', { expectedVersion: stateOf(thanks).version })
    expect(back.ok, JSON.stringify(back)).toBe(true)
    expect(stateOf(thanks).state).toBe('proposed')
  })

  it('the やること an automatic run made for its mail is done once every mail it prepared is sent — not one a person wrote on, nor one of unknown outcome; 「やり直す」 brings it back', async () => {
    const sato = { companyId: CO, userId: 'm-sato', role: 'member' }
    const m = meeting('提案書を送る商談')
    /** As a run makes it: the AI's やること with the mails it prepared, its first entry the run's. */
    const runTask = async (title: string, prepared: string[], fields: Record<string, unknown> = {}) => {
      const made = await ai(satoToken, 'POST', '/item', { type: 'task', title, folder: '営業部', fields: { assignee: 'm-sato', requested_by: 'm-sato', ...fields }, links: { prepared } })
      expect(made.status, made.text).toBe(201)
      const id = made.body.data.record.id as string
      db.prepare('UPDATE record_ledger SET run_id = ? WHERE company_id = ? AND record_id = ? AND version = 1').run(`run-${id}`, CO, id)
      return id
    }
    const one = (await drafted(satoToken, { meetingId: m })).draft
    const a = (await drafted(satoToken, { meetingId: m })).draft
    const b = (await drafted(satoToken, { meetingId: m })).draft
    const touched = (await drafted(satoToken, { meetingId: m })).draft
    const checked = (await drafted(satoToken, { meetingId: m })).draft
    const consult = (await drafted(satoToken, { meetingId: m })).draft
    const task = await runTask('提案書をお送りする', [one.id])
    const two = await runTask('お礼とご提案を送る', [a.id, b.id])
    const written = await runTask('本人が直したやること', [touched.id])
    expect((await services.recordEngine.act(sato, { kind: 'human' }, written, 'start', { expectedVersion: stateOf(written).version })).ok).toBe(true)
    const toCheck = await runTask('確かめてから終えるやること', [checked.id], { when_done: 'check' })
    // Made in a consultation (no run): its person's to finish.
    const consulted = await ai(satoToken, 'POST', '/item', { type: 'task', title: '相談で作ったやること', folder: '営業部', fields: { assignee: 'm-sato' }, links: { prepared: [consult.id] } })
    const fromConsultation = consulted.body.data.record.id as string
    const before = { two: stateOf(two).state, written: stateOf(written).state, toCheck: stateOf(toCheck).state, fromConsultation: stateOf(fromConsultation).state }

    expect((await send('m-sato', one)).body.data?.outcome).toBe('sent')
    expect(stateOf(task).state).toBe('done')
    expect(services.recordEngine.history(owner, task).value.entries.at(-1)).toMatchObject({ action: 'complete', actorId: 'acb:mail-sent', note: '用意していたメールを送ったので、完了にしました' })
    // One of two sent: not yet.
    expect((await send('m-sato', a, { resendReason: '別の用件のため' })).body.data?.outcome).toBe('sent')
    expect(stateOf(two).state).toBe(before.two)
    for (const [d, reason] of [[touched, '本人の分'], [checked, '確かめる分'], [consult, '相談の分']] as const) {
      expect((await send('m-sato', d, { resendReason: reason })).body.data?.outcome).toBe('sent')
    }
    expect([stateOf(written).state, stateOf(toCheck).state, stateOf(fromConsultation).state]).toEqual([before.written, before.toCheck, before.fromConsultation])
    // The other one too: now it is done.
    expect((await send('m-sato', b, { resendReason: '提案書の分' })).body.data?.outcome).toBe('sent')
    expect(stateOf(two).state).toBe('done')

    // Something else it prepared is not carried out yet (an approval still asked): it stays.
    const asked = writer.create(CO, { type: 'approval', title: '金額の承認', folder: '営業部', state: 'pending', fields: {}, links: {}, actor: { id: 'm-sato', kind: 'human', source: null } })
    expect(asked.ok, JSON.stringify(asked)).toBe(true)
    const withApproval = (await drafted(satoToken, { meetingId: m })).draft
    const mixed = await runTask('承認と提案書のやること', [withApproval.id, asked.record.id])
    expect((await send('m-sato', withApproval, { resendReason: '承認待ちの分' })).body.data?.outcome).toBe('sent')
    expect(stateOf(mixed).state).toBe('todo')

    const { insertRun } = await import('../helpers/run-move')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    // 「直す」: the request it prepared was withdrawn by a correction, which asked anew. The やること follows the new one: it
    // stays while that one waits, and is done once it is approved and the mail sent.
    const askedBy = (runId: string, state: string) => {
      const r = writer.create(CO, { type: 'approval', title: '金額の承認', folder: '営業部', state: 'pending', fields: { operation: 'p.update_deal' }, links: {}, actor: { id: 'm-sato', kind: 'ai', source: null, runId } }) as Json
      expect(r.ok, JSON.stringify(r)).toBe(true)
      db.prepare("INSERT INTO ai_run_operations (company_id, run_id, key, kind, fingerprint, generation, state, ref_kind, ref_id, created_at, updated_at) VALUES (?, ?, ?, 'plugin-operation', 'h', 1, 'done', 'approval', ?, ?, ?)").run(CO, runId, r.record.id, r.record.id, ts(), ts())
      db.prepare('UPDATE record_state SET state = ? WHERE company_id = ? AND record_id = ?').run(state, CO, r.record.id)
      return r.record.id as string
    }
    for (const [state, done] of [['pending', 'todo'], ['approved', 'done']] as const) {
      const [first, fix] = [`run-first-${state}`, `run-fix-${state}`]
      for (const [id, revises] of [[first, null], [fix, first]] as const) {
        insertRun(sqliteCompanyData(db).forCompany(CO).aiRuns, {
          id, ...(revises ? { revises } : {}), subject: { kind: 'record', id: m }, step: 'p__prepare', userId: 'm-sato', state: 'done', generation: 1, deviceId: 'device-0001',
          conversationId: `conv-${id}`, claimExpiresAt: null, failureClass: null, failureCode: null, retryAt: null, attempts: 0, pluginVersion: null, stepsVersion: null, procedure: null, createdAt: ts(), updatedAt: ts(), closedAt: ts(),
        })
      }
      const old = askedBy(first, 'pending')
      askedBy(fix, state)
      const corrected = (await drafted(satoToken, { meetingId: m })).draft
      const work = await runTask(`直した内容で送るやること（${state}）`, [corrected.id, old])
      expect(writer.transition(CO, { recordId: old, action: 'withdraw', expectedVersion: 1, to: 'withdrawn', quiet: true, actor: { id: 'm-sato', kind: 'ai', source: null, runId: fix } }).ok).toBe(true)
      expect((await send('m-sato', corrected, { resendReason: '直した分' })).body.data?.outcome).toBe('sent')
      expect(stateOf(work).state).toBe(done)
    }

    // Each sent on its own, the mail first: done once the approval it also prepared is approved (not while it is asked).
    const later = writer.create(CO, { type: 'approval', title: '後から決まる承認', folder: '営業部', state: 'pending', fields: {}, links: {}, actor: { id: 'm-sato', kind: 'human', source: null } })
    const mailFirst = (await drafted(satoToken, { meetingId: m })).draft
    const reversed = await runTask('先にメールを送るやること', [mailFirst.id, later.record.id])
    expect((await send('m-sato', mailFirst, { resendReason: '先に送る分' })).body.data?.outcome).toBe('sent')
    expect(stateOf(reversed).state).toBe('todo')
    const { createServiceRecordWriter } = await import('../../src/services/record-engine')
    const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
    const { systemClock, randomIds } = await import('../../src/adapters/system')
    const wired = createServiceRecordWriter({
      companyData: sqliteCompanyData(db), transactions: sqliteTransactions(db), clock: systemClock, ids: randomIds, isMember: () => true, roleOf: () => 'member', notify: () => {},
      recordWritten: services.outboundMail.recordWritten,
    })
    expect(wired.transition(CO, { recordId: later.record.id, action: 'approve', expectedVersion: 1, to: 'approved', quiet: true, actor: { id: 'm-tanaka', kind: 'human', source: null } })).toMatchObject({ ok: true })
    expect(stateOf(reversed).state).toBe('done')

    // Unknown outcome (the provider did not answer): not sent, the やること stays.
    const unsure = (await drafted(satoToken, { meetingId: m })).draft
    const waiting = await runTask('届いたか分からないメールのやること', [unsure.id])
    google.faults.dropAnswerAfterSend(1)
    expect((await send('m-sato', unsure, { resendReason: '届いたか分からない分' })).body.data?.outcome).toBe('unknown')
    expect(stateOf(waiting).state).toBe('todo')

    // Done too soon: its person brings it back from the やること, and it stays back.
    const back = await services.recordEngine.act(sato, { kind: 'human' }, task, 'reopen', { expectedVersion: stateOf(task).version })
    expect(back.ok, JSON.stringify(back)).toBe(true)
    expect(stateOf(task).state).toBe('in_progress')
  })

  it('the やること a run made first and then drafted its mail for (`taskId`, as a step that writes the files first does) is done once that run\'s mail is sent — not a mail of the deal only, nor one drafted in a consultation or by another run, nor before every mail for it is sent or the run is over; not a nudge, a send that waits for an answer, or a waiting やること', async () => {
    // As a step does (7th trial, 12/24): the やること on the deal, the files it wrote linked to it, then the mail drafted for it.
    const runTask = async (title: string) => {
      const made = await ai(satoToken, 'POST', '/item', { type: 'task', title, folder: '営業部', fields: { assignee: 'm-sato', requested_by: 'm-sato', prep_summary: '先方にお渡しする提案書を用意しました' }, links: { bundle: [bundleId] } })
      expect(made.status, made.text).toBe(201)
      const id = made.body.data.record.id as string
      db.prepare('UPDATE record_ledger SET run_id = ? WHERE company_id = ? AND record_id = ? AND version = 1').run(`run-${id}`, CO, id)
      return id
    }
    /** A mail drafted for the やること, by its run (`run`: whose run made it; null: a consultation). */
    const forTask = async (taskId: string, run: string | null = `run-${taskId}`, context: Record<string, unknown> = { bundleId }) => {
      const d = (await drafted(satoToken, { ...context, taskId })).draft
      if (run) db.prepare('UPDATE record_ledger SET run_id = ? WHERE company_id = ? AND record_id = ? AND version = 1').run(run, CO, d.id)
      return d
    }
    const proposal = await runTask('提案書を用意する：架空商事')
    for (const path of ['営業部/提案書.md', '営業部/提案書.html']) {
      const linked = await ai(satoToken, 'POST', `/item/${proposal}/file-links`, { path, expectedVersion: stateOf(proposal).version })
      expect(linked.status, linked.text).toBe(200)
    }
    // A mail of the deal only (the 7th trial's shape): nothing says it was this やること's, so it stays.
    expect((await send('m-sato', (await drafted(satoToken, { bundleId })).draft)).body.data?.outcome).toBe('sent')
    expect(stateOf(proposal).state).toBe('todo')
    // Drafted in a consultation about it (①: 先方に確かめるメール), or by another run: about it, not its end.
    expect((await send('m-sato', await forTask(proposal, null))).body.data?.outcome).toBe('sent')
    expect((await send('m-sato', await forTask(proposal, 'run-another'))).body.data?.outcome).toBe('sent')
    expect(stateOf(proposal).state).toBe('todo')
    // Its run's two mails, the run still open when the first goes: not yet (the second may be still to come).
    db.prepare(`INSERT INTO ai_runs (company_id, id, subject_kind, record_id, step, user_id, state, generation, created_at, updated_at) VALUES (?, ?, 'record', ?, 'prep', 'm-sato', 'open', 1, ?, ?)`)
      .run(CO, `run-${proposal}`, bundleId, '2026-12-24T10:00:00.000Z', '2026-12-24T10:00:00.000Z')
    const first = await forTask(proposal)
    expect((await send('m-sato', first)).body.data?.outcome).toBe('sent')
    expect(stateOf(proposal).state).toBe('todo')
    db.prepare(`UPDATE ai_runs SET state = 'done', closed_at = ? WHERE company_id = ? AND id = ?`).run('2026-12-24T10:05:00.000Z', CO, `run-${proposal}`)
    const second = await forTask(proposal)
    const third = await forTask(proposal)
    expect((await send('m-sato', second)).body.data?.outcome).toBe('sent')
    expect(stateOf(proposal).state).toBe('todo')
    expect((await send('m-sato', third)).body.data?.outcome).toBe('sent')
    expect(stateOf(proposal).state).toBe('done')
    expect(services.recordEngine.history(owner, proposal).value.entries.at(-1)).toMatchObject({ action: 'complete', actorId: 'acb:mail-sent' })

    // ② Sent waiting for an answer (返事を待つ): what it waits for is still to come.
    const asked = await runTask('先方に日程を聞く')
    const ask = await forTask(asked)
    const awaited = await send('m-sato', ask, { awaitReply: { until: day(7) } })
    expect(awaited.body.data?.outcome, awaited.text).toBe('sent')
    expect(stateOf(asked).state).toBe('todo')

    // ③ A waiting やること: a mail before its day (not a nudge yet) is not what it waits for, and after the day a nudge neither.
    const waited = await runTask('先方の返事をもらう')
    const wait = await ai(satoToken, 'POST', `/item/${waited}/actions/wait`, { expectedVersion: stateOf(waited).version, args: { waiting_on: '先方', wait_until: day(4) } })
    expect(wait.status, wait.text).toBe(200)
    const early = await forTask(waited)
    expect(sendRow(early.id)?.source_key ?? null).toBeNull()
    expect((await send('m-sato', early)).body.data?.outcome).toBe('sent')
    expect(stateOf(waited).state).toBe('waiting')
    const { CLOCK_ACTOR, WAIT_OVER_ACTION } = await import('../../../shared/core/core-types')
    expect(writer.transition(CO, { recordId: waited, action: WAIT_OVER_ACTION, expectedVersion: stateOf(waited).version, to: 'todo', actor: CLOCK_ACTOR }).ok).toBe(true)
    const nudge = await forTask(waited, `run-${waited}`, {})
    expect((await send('m-sato', nudge)).body.data?.outcome).toBe('sent')
    expect(sendRow(nudge.id).source_key).toMatch(/^follow-up:/)
    expect(stateOf(waited).state).toBe('todo')
  })

  it('an app that knows no 「それでも送る」 sends nothing a second time: it gets the 409 with a sentence asking to update', async () => {
    const m = meeting('古いアプリの商談')
    const first = (await drafted(satoToken, { meetingId: m })).draft
    expect((await send('m-sato', first)).body.data?.outcome).toBe('sent')
    const second = (await drafted(tanakaToken, { meetingId: m })).draft
    const sent = sentCount()
    // A released app sends `{ hash }` (and maybe the files shown), never a reason.
    const r = await send('m-tanaka', second)
    expect(r.status).toBe(409)
    expect(r.body.error).toContain('アプリを新しくして')
    expect(r.body.error).toContain('何も送っていません')
    expect(sentCount()).toBe(sent)
  })

  it('two people pressing 「この内容で送る」 at the same moment: exactly one mail leaves', async () => {
    const m = meeting('同時に押した商談')
    const a = (await drafted(satoToken, { meetingId: m })).draft
    const b = (await drafted(tanakaToken, { meetingId: m })).draft
    const sent = sentCount()
    const results = await Promise.all([send('m-sato', a), send('m-tanaka', b)])
    expect(results.map(x => x.body.data?.outcome ?? x.body.code).sort()).toEqual(['ALREADY_SENT_FOR_SOURCE', 'sent'])
    expect(sentCount()).toBe(sent + 1)
  })

  it('a sender who cannot read the earlier mail is neither told nor stopped (owner decision B)', async () => {
    const m = meeting('自分だけのやることから送った商談')
    // 佐藤's own task (あなただけ): his mail for it stays his alone, whatever the meeting.
    const task = await person('m-sato', 'POST', '/records/item', { type: 'task', title: '自分の段取り', personal: true, fields: { assignee: 'm-sato' } })
    expect(task.status, task.text).toBe(201)
    const hidden = (await drafted(satoToken, { meetingId: m, taskId: task.body.data.record.id })).draft
    expect((db.prepare('SELECT personal_owner FROM records WHERE company_id = ? AND id = ?').get(CO, hidden.id) as Json).personal_owner).toBe('m-sato')
    expect((await send('m-sato', hidden)).body.data?.outcome).toBe('sent')

    const made = await drafted(tanakaToken, { meetingId: m })
    expect(made.alreadySent).toBeUndefined()
    const r = await send('m-tanaka', made.draft)
    expect(r.body.data?.outcome, r.text).toBe('sent')
    expect(JSON.stringify(r.body)).not.toContain(hidden.id)
  })

  it('a mail of a まとまり only has no source: two people send on the same deal, no reason asked (owner decision: one deal, many different mails)', async () => {
    const first = (await drafted(satoToken, { bundleId })).draft
    const second = (await drafted(tanakaToken, { bundleId })).draft
    expect(first.meetingId).toBeNull()
    expect((await send('m-sato', first)).body.data?.outcome).toBe('sent')
    const sent = sentCount()
    const r = await send('m-tanaka', second)
    expect(r.body.data?.outcome, r.text).toBe('sent')
    expect(sentCount()).toBe(sent + 1)
    expect(sendRow(first.id).source_key).toBeNull()
    expect(sendRow(second.id)).toMatchObject({ source_key: null, resend_reason: null })
  })

  it('a nudge (催促) is its own source: it never meets the thank-you mail of the meeting, and one nudge per round', async () => {
    const m = meeting('催促する商談')
    const thanks = (await drafted(satoToken, { meetingId: m })).draft
    expect((await send('m-sato', thanks)).body.data?.outcome).toBe('sent')
    // 佐藤's task waits for their answer; the clock gives it back (返事の見込みを過ぎた).
    const task = await person('m-sato', 'POST', '/records/item', { type: 'task', title: '返事をもらう', folder: '営業部', fields: { assignee: 'm-sato' } })
    expect(task.status, task.text).toBe(201)
    const taskId = task.body.data.record.id as string
    const waited = await person('m-sato', 'POST', `/records/item/${taskId}/actions/wait`, { expectedVersion: stateOf(taskId).version, args: { waiting_on: '先方', wait_until: '2026-01-05' } })
    expect(waited.status, waited.text).toBe(200)
    const { CLOCK_ACTOR, WAIT_OVER_ACTION } = await import('../../../shared/core/core-types')
    const over = writer.transition(CO, { recordId: taskId, action: WAIT_OVER_ACTION, expectedVersion: stateOf(taskId).version, to: 'todo', actor: CLOCK_ACTOR })
    expect(over.ok, JSON.stringify(over)).toBe(true)

    const nudge = (await drafted(satoToken, { meetingId: m, taskId })).draft
    const r = await send('m-sato', nudge)
    expect(r.body.data?.outcome, r.text).toBe('sent')
    expect(sendRow(nudge.id).source_key).toMatch(new RegExp(`^follow-up:${taskId}@\\d+$`))
    // A second nudge in the same round: the soft gate, in its own words.
    const again = (await drafted(satoToken, { meetingId: m, taskId })).draft
    const twice = await send('m-sato', again)
    expect([twice.status, twice.body.code]).toEqual([409, 'ALREADY_SENT_FOR_SOURCE'])
    expect(twice.body.alreadySent).toMatchObject({ messageId: nudge.id, kind: 'follow-up', byName: null })
    expect(twice.body.alreadySent.message).toMatch(/^この件の催促はあなたが/)
  })

  describe('a send whose result is unknown counts too, in its own words (owner decision 2026-11-24)', () => {
    /** 佐藤 sends on the meeting and Gmail's answer is lost: his mail is `unknown`. */
    async function unknownSend(m: string) {
      const d = (await drafted(satoToken, { meetingId: m })).draft
      google.faults.dropAnswerAfterSend(1)
      const r = await send('m-sato', d)
      expect(r.body.data?.outcome, r.text).toBe('unknown')
      expect(sendRow(d.id)).toMatchObject({ source_key: `meeting:${m}`, outcome: 'unknown' })
      return d
    }
    const UNKNOWN_SENTENCE = /^この会議のお礼メールは佐藤 健さんが \d\d\/\d\d \d\d:\d\d に送ろうとしました（届いたか分かりません）$/

    it('another member is stopped with 「送ろうとしました（届いたか分かりません）」, and goes with a reason', async () => {
      const m = meeting('届いたか分からない商談')
      const first = await unknownSend(m)
      const made = await drafted(tanakaToken, { meetingId: m })
      expect(made.alreadySent).toMatchObject({ messageId: first.id, by: 'm-sato', kind: 'meeting', unknown: true })
      expect(made.alreadySent.message).toMatch(UNKNOWN_SENTENCE)
      const sent = sentCount()
      const r = await send('m-tanaka', made.draft)
      expect([r.status, r.body.code]).toEqual([409, 'ALREADY_SENT_FOR_SOURCE'])
      expect(r.body.alreadySent).toMatchObject({ messageId: first.id, by: 'm-sato', byName: '佐藤 健', kind: 'meeting', unknown: true })
      expect(r.body.alreadySent.message).toMatch(UNKNOWN_SENTENCE)
      // A released app shows `error` as is: the truthful sentence, then 「アプリを新しくして…何も送っていません」.
      expect(r.body.error).toMatch(/送ろうとしました（届いたか分かりません）。それでも送るときは、アプリを新しくして/)
      expect(r.body.error).not.toMatch(/に送りました/)
      expect(sentCount()).toBe(sent)
      expect(stateOf(made.draft.id).state).toBe('draft')

      const reason = '佐藤さんの分が届いていないと先方から聞いたため'
      const passed = await send('m-tanaka', made.draft, { resendReason: reason })
      expect(passed.body.data?.outcome, passed.text).toBe('sent')
      expect(sentCount()).toBe(sent + 1)
      expect(sendRow(made.draft.id)).toMatchObject({ resend_reason: reason, outcome: 'sent' })
    })

    it('settled 「送られていなかった」 → it no longer counts; settled 「送られていた」 → 送りました', async () => {
      const notSent = meeting('送られていなかった商談')
      const a = await unknownSend(notSent)
      expect((await person('m-sato', 'POST', `/outbound/${a.id}/resolve`, { sent: false })).body.data.draft.state).toBe('draft')
      const free = await drafted(tanakaToken, { meetingId: notSent })
      expect(free.alreadySent).toBeUndefined()
      expect((await send('m-tanaka', free.draft)).body.data?.outcome).toBe('sent')

      const wasSent = meeting('送られていた商談')
      const b = await unknownSend(wasSent)
      // The time told is when it was sent, not when the answer was lost or someone settled it.
      db.prepare("UPDATE outbound_sends SET started_at = '2026-01-05T01:00:00.000Z' WHERE company_id = ? AND message_id = ?").run(CO, b.id)
      const before = await drafted(tanakaToken, { meetingId: wasSent })
      expect(before.alreadySent.message).toBe('この会議のお礼メールは佐藤 健さんが 01/05 10:00 に送ろうとしました（届いたか分かりません）')
      expect((await person('m-sato', 'POST', `/outbound/${b.id}/resolve`, { sent: true })).body.data.draft.state).toBe('sent')
      const r = await send('m-tanaka', before.draft)
      expect([r.status, r.body.code]).toEqual([409, 'ALREADY_SENT_FOR_SOURCE'])
      expect(r.body.alreadySent.unknown).toBeUndefined()
      expect(r.body.alreadySent.message).toBe('この会議のお礼メールは佐藤 健さんが 01/05 10:00 に送りました')
    })

    it('a send that went out is named before an unknown one on the same source', async () => {
      const m = meeting('両方ある商談')
      await unknownSend(m)
      // 田中 sends with a reason; then 阿部's AI would draft a third: the sent one is what he is told.
      const tanaka = (await drafted(tanakaToken, { meetingId: m })).draft
      expect((await send('m-tanaka', tanaka, { resendReason: '念のため' })).body.data?.outcome).toBe('sent')
      const third = (await drafted(satoToken, { meetingId: m })).draft
      const r = await send('m-sato', third)
      expect([r.status, r.body.code]).toEqual([409, 'ALREADY_SENT_FOR_SOURCE'])
      expect(r.body.alreadySent).toMatchObject({ messageId: tanaka.id, by: 'm-tanaka' })
      expect(r.body.alreadySent.unknown).toBeUndefined()
      expect(r.body.alreadySent.message).toMatch(/に送りました$/)
    })

    it('a sender who cannot read the unknown mail is neither told nor stopped (owner decision B)', async () => {
      const m = meeting('自分だけのやることから送ろうとした商談')
      const task = await person('m-sato', 'POST', '/records/item', { type: 'task', title: '自分だけの段取り', personal: true, fields: { assignee: 'm-sato' } })
      expect(task.status, task.text).toBe(201)
      const hidden = (await drafted(satoToken, { meetingId: m, taskId: task.body.data.record.id })).draft
      google.faults.dropAnswerAfterSend(1)
      expect((await send('m-sato', hidden)).body.data?.outcome).toBe('unknown')

      const made = await drafted(tanakaToken, { meetingId: m })
      expect(made.alreadySent).toBeUndefined()
      const r = await send('m-tanaka', made.draft)
      expect(r.body.data?.outcome, r.text).toBe('sent')
      expect(JSON.stringify(r.body)).not.toContain(hidden.id)
    })
  })

  describe('a reply in a thread: done with once someone it was written to writes back', () => {
    const CLIENT = 'client@acme.example'
    const BOSS = 'boss@acme.example'
    let conversations = 0

    beforeAll(async () => {
      expect((await person('m-owner', 'PUT', '/google/features', { feature: 'inbox', on: true })).status).toBe(200)
      await allow('m-sato', ['inbox'])
    })
    afterAll(async () => {
      expect((await person('m-owner', 'PUT', '/google/features', { feature: 'inbox', on: false })).status).toBe(200)
    })

    /** 来た連絡 of 佐藤's own: the client wrote (Cc their boss). `arrives` brings one more mail of the thread in, written now. */
    async function conversation() {
      const n = ++conversations
      const threadId = `threply000${n}`
      const ids: string[] = []
      const arrives = async (from: string, writtenAt?: string, outcome: 'created' | 'continued' | 'skipped' = ids.length === 0 ? 'created' : 'continued', more: Json = {}) => {
        // The clock is in milliseconds: what is written here is strictly after a send before it and before one after it.
        await new Promise(r => setTimeout(r, 5))
        const at = writtenAt ?? new Date().toISOString()
        const id = `reply${n}msg${ids.length}`
        const messageId = `<${id}@acme.example>`
        const headers = { From: from, To: GOOGLE_SEED.member, Subject: '見積について', 'Message-ID': messageId, ...(ids.length === 0 ? { Cc: BOSS } : { 'In-Reply-To': ids.at(-1)! }) }
        google.deliver({ id, threadId, account: GOOGLE_SEED.member, headers, labelIds: ['INBOX'], receivedAt: at, text: 'よろしくお願いします。' })
        expect(services.inbox.receive(CO, 'm-sato', {
          channel: 'email', messageId, references: [...ids], threadRef: `gmail:${threadId}`, sourceRef: `gmail:${id}`,
          occurredAt: at, subject: '見積について', from: { address: from }, to: [{ address: GOOGLE_SEED.member }], ...more,
        })).toBe(outcome)
        ids.push(messageId)
        await new Promise(r => setTimeout(r, 5))
      }
      await arrives(CLIENT)
      const interactionId = (db.prepare('SELECT interaction_id FROM inbox_messages WHERE company_id = ? AND message_id = ?').get(CO, ids[0]) as Json).interaction_id as string
      /** 佐藤's AI drafts a reply to the client, their boss in Cc. */
      const reply = async () => {
        const refs = (await ai(satoToken, 'POST', '/outbound-recipients', { interactionId })).body.data.recipients as Json[]
        const made = await ai(satoToken, 'POST', '/outbound', {
          interactionId, toRefs: [pick(refs, 'thread', CLIENT).ref], ccRefs: [pick(refs, 'thread', BOSS).ref], subject: 'Re: 見積について', body: '承知しました。',
        })
        expect(made.status, made.text).toBe(201)
        return made.body.data as Json
      }
      const sentReply = async () => {
        const made = await reply()
        const r = await send('m-sato', made.draft)
        expect(r.body.data?.outcome, r.text).toBe('sent')
        return made.draft as Json
      }
      return { interactionId, arrives, reply, sentReply }
    }

    /** The next reply is warned about `first`, and nothing goes without a reason. */
    async function stillWarns(c: Awaited<ReturnType<typeof conversation>>, first: Json) {
      const made = await c.reply()
      expect(made.alreadySent).toMatchObject({ messageId: first.id, kind: 'thread' })
      const before = sentCount()
      const r = await send('m-sato', made.draft)
      expect([r.status, r.body.code], r.text).toEqual([409, 'ALREADY_SENT_FOR_SOURCE'])
      expect(sentCount()).toBe(before)
    }

    it('the addressee wrote again: the next reply shows nothing and goes without a reason; it then counts itself', async () => {
      const c = await conversation()
      await c.sentReply()
      await c.arrives(CLIENT)
      const next = await c.reply()
      expect(next.alreadySent).toBeUndefined()
      const r = await send('m-sato', next.draft)
      expect(r.body.data?.outcome, r.text).toBe('sent')
      expect(sendRow(next.draft.id)).toMatchObject({ source_key: `thread:${c.interactionId}`, resend_reason: null })
      await stillWarns(c, next.draft)
    })

    it('nothing new from the addressee: warned, and stopped without a reason', async () => {
      const c = await conversation()
      await stillWarns(c, await c.sentReply())
    })

    it('a mail of someone the reply was not addressed to (Cc, a third person, a colleague) changes nothing', async () => {
      const c = await conversation()
      const first = await c.sentReply()
      await c.arrives(BOSS)
      await c.arrives('someone.else@acme.example')
      // A member's mail in another's mailbox is not taken in at all (inbox-intake.ts: a From naming a member proves nothing).
      await c.arrives(GOOGLE_SEED.colleague, undefined, 'skipped')
      await stillWarns(c, first)
    })

    it('an automatic reply of the addressee, or a list mail from their address, changes nothing', async () => {
      const c = await conversation()
      const first = await c.sentReply()
      await c.arrives(CLIENT, undefined, 'continued', { automated: true })
      await c.arrives(CLIENT, undefined, 'continued', { bulk: true })
      await stillWarns(c, first)
    })

    it('the addressee\'s mail written before the send, reported only after it, changes nothing', async () => {
      const c = await conversation()
      const earlier = new Date().toISOString()
      await new Promise(r => setTimeout(r, 5))
      const first = await c.sentReply()
      await c.arrives(CLIENT, earlier)
      await stillWarns(c, first)
    })

    it('a mail whose writer was not kept (rows from before) changes nothing', async () => {
      const c = await conversation()
      const first = await c.sentReply()
      await c.arrives(CLIENT)
      db.prepare("UPDATE inbox_messages SET from_digest = NULL WHERE company_id = ? AND interaction_id = ? AND direction = 'in'").run(CO, c.interactionId)
      await stillWarns(c, first)
    })

    it('the address the send went from is never an addressee who can answer it', async () => {
      const c = await conversation()
      const first = await c.sentReply()
      const row = db.prepare('SELECT to_json FROM outbound_mail_versions WHERE company_id = ? AND message_id = ?').get(CO, first.id) as Json
      const to = JSON.parse(row.to_json) as Json[]
      db.prepare('UPDATE outbound_mail_versions SET to_json = ? WHERE company_id = ? AND message_id = ?').run(JSON.stringify([...to, { ...to[0], email: GOOGLE_SEED.member }]), CO, first.id)
      // A mail from that address is not taken in as 佐藤's own here (he is a member), so the writer is set on a third one's.
      await c.arrives('someone.else@acme.example')
      const { writerKey } = await import('../../src/services/mail/writer-key')
      db.prepare("UPDATE inbox_messages SET from_digest = ? WHERE company_id = ? AND interaction_id = ? AND direction = 'in'").run(writerKey(GOOGLE_SEED.member), CO, c.interactionId)
      await stillWarns(c, first)
    })

    it('a send still going counts, though the addressee has written since', async () => {
      const c = await conversation()
      const first = await c.sentReply()
      await c.arrives(CLIENT)
      db.prepare("UPDATE outbound_sends SET outcome = 'sending' WHERE company_id = ? AND message_id = ?").run(CO, first.id)
      await stillWarns(c, first)
      db.prepare("UPDATE outbound_sends SET outcome = 'sent' WHERE company_id = ? AND message_id = ?").run(CO, first.id)
    })

    it('a send whose result is unknown is done with the same way', async () => {
      const c = await conversation()
      const made = await c.reply()
      google.faults.dropAnswerAfterSend(1)
      expect((await send('m-sato', made.draft)).body.data?.outcome).toBe('unknown')
      await stillWarns(c, made.draft)
      await c.arrives(CLIENT)
      const next = await c.reply()
      expect(next.alreadySent).toBeUndefined()
      expect((await send('m-sato', next.draft)).body.data?.outcome).toBe('sent')
    })

    it('any number of answered sends never hides a newer one nobody answered', async () => {
      const c = await conversation()
      const first = await c.sentReply()
      const copy = db.prepare(`INSERT INTO outbound_sends (company_id, id, message_id, version, hash, by_user, started_at, outcome, source_key)
        SELECT company_id, id || ?, message_id, version, hash, by_user, started_at, outcome, source_key FROM outbound_sends WHERE company_id = ? AND message_id = ? LIMIT 1`)
      for (let i = 0; i < 50; i++) copy.run(`-${i}`, CO, first.id)
      await c.arrives(CLIENT)
      await stillWarns(c, await c.sentReply())
    })
  })
})

describe('SEND-1: the draft as confirmed, or nothing — changes while the send awaits its checks', () => {
  // The service with its awaits (the sender's account, the recipients' source, Gmail) held open on
  // purpose, on the same database as the routes: each race happens in a fixed order. Every point stops
  // before its port answers (tests/helpers/hold.ts `stopBefore` / `pass`).
  const { held, pass, stopBefore } = holdPoints<'sender' | 'contacts' | 'send' | 'replier' | 'post' | 'answer' | 'posted'>()
  const posted: string[] = []
  /** How Slack answers the next posts (a lost answer posts, then says nothing; `throws` too); none left = posted, answered. */
  const chatAnswers: Array<'unknown' | 'server-error' | 'throws' | 'throws-vault' | 'refused' | 'not-sent' | 'vault' | 'rate-limited'> = []
  const sent: string[] = []
  let service: Json
  const sato = { companyId: CO, userId: 'm-sato', role: 'member' }
  const human = { kind: 'human' as const }
  const CONTACTS = [{ email: 'race-a@a-corp.example', name: 'A' }, { email: 'race-b@a-corp.example', name: 'B' }]
  /** What the contacts' `still` answers (the right they were read with, asked again after the last await). */
  const contactsRight = { now: true }
  /** The sender's role and the company's other members as `roleOf` / `members` answer them now (follow-up round 3). */
  const world = { role: 'member' as string | null, tanaka: true, person: 'U0TANAKA' as string | null, afterSend: null as (() => void) | null, tanakaName: NAMES['m-tanaka'] as string | null , third: false}
  /** The service's clock: the real one unless a test sets `at` (the daily send limit's days). */
  const clockAt = { ms: null as number | null }
  const clock = { nowMs: () => clockAt.ms ?? Date.now(), now: () => new Date(clockAt.ms ?? Date.now()).toISOString() }
  /** The service's fixed content (承認した中身の版), for a test that writes a version past the service's own checks. */
  const store = { fixed: null as Json, writer: null as Json }

  beforeAll(async () => {
    const { createOutboundMailService } = await import('../../src/services/mail/outbound-mail')
    const { createFixedPayloads } = await import('../../src/services/fixed-payloads')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
    const { createServiceRecordWriter } = await import('../../src/services/record-engine')
    const { systemClock, randomIds } = await import('../../src/adapters/system')
    const companyData = sqliteCompanyData(db)
    const transactions = sqliteTransactions(db)
    const writer = createServiceRecordWriter({
      companyData, transactions, clock: systemClock, ids: randomIds, isMember: () => true, roleOf: () => 'member', notify: () => {},
    })
    const { concernedOver } = await import('../helpers/concerned')
    store.writer = writer
    service = createOutboundMailService({
      corrections: { sendRefusal: () => null, standsFor: (_co, id) => id, chainOf: (_co, runId) => [runId] },
      dailySendLimit: 300,
      companyData, concerned: concernedOver(companyData), transactions, clock, ids: randomIds, writer, roleOf: () => world.role,
      payloads: (store.fixed = createFixedPayloads({ companyData, clock: systemClock })),
      digest: text => createHash('sha256').update(text).digest('hex'),
      members: () => [
        { userId: 'm-sato', email: EMAILS['m-sato'], name: NAMES['m-sato'] },
        ...(world.tanaka ? [{ userId: 'm-tanaka', email: EMAILS['m-tanaka'], name: world.tanakaName }] : []),
        ...(world.third ? [{ userId: 'm-owner', email: EMAILS['m-owner'], name: NAMES['m-owner'] }] : []),
      ],
      meetingAttendees: async () => null,
      bundleContacts: stopBefore('contacts', async () => ({ ok: true, contacts: CONTACTS, still: () => contactsRight.now })),
      mail: {
        senderAccount: stopBefore('sender', async () => ({ ok: true, account: EMAILS['m-sato'] })),
        send: async (co: string, _user: string, mail: MailToSend, options?: { beforeSend?: () => boolean }) => {
          const { raw } = openMailToSend(mail, co)
          await pass('send')
          // As Gmail's adapter does: asked right before it leaves, after the token's refresh.
          if (options?.beforeSend && !options.beforeSend()) return { ok: false, kind: 'not-sent', reason: 'call-not-allowed' }
          sent.push(Buffer.from(raw, 'base64url').toString('utf8'))
          world.afterSend?.()
          return { ok: true, json: { id: `g${sent.length}`, threadId: 't' } }
        },
      },
      chat: {
        findPerson: async () => (world.person ? { ok: true, person: world.person } : { ok: false, reason: 'not-found' }),
        replierAccount: stopBefore('replier', async () => ({ ok: true, account: EMAILS['m-sato'] })),
        reply: async (co: string, _user: string, reply: ChatReplyToSend, options?: { beforeSend?: () => boolean }) => {
          const opened = openChatReplyToSend(reply, co)
          const text = opened.ref === undefined ? `${opened.person}：${opened.text}` : opened.text
          await pass('post')
          // As Slack's adapter does: asked right before it leaves, after the mentions and the token.
          if (options?.beforeSend && !options.beforeSend()) return { ok: false, kind: 'not-sent', reason: 'call-not-allowed' }
          // Past the last check: Slack has the request and is about to answer.
          await pass('answer')
          const how = chatAnswers.shift()
          if (how === 'vault') return { ok: false, kind: 'not-sent', reason: 'vault-unavailable' }
          if (how === 'refused' || how === 'not-sent' || how === 'rate-limited') return { ok: false, kind: how, reason: how === 'not-sent' ? 'no-grant' : how }
          posted.push(text)
          await pass('posted')
          if (how === 'throws') throw new Error('socket hang up')
          if (how === 'throws-vault') throw new KekUnavailableError('KEK_UNREACHABLE')
          if (how === 'unknown' || how === 'server-error') return { ok: false, kind: how, reason: how }
          return { ok: true, ts: `${1700000000 + posted.length}.000100`, ...(opened.ref === undefined ? { channelId: 'D0TANAKA' } : {}) }
        },
      },
      companyIds: () => [CO],
    })
  })

  async function draft(subject: string, emails = CONTACTS.map(c => c.email)) {
    const offered = await service.recipients(sato, { bundleId })
    expect(offered.ok, JSON.stringify(offered)).toBe(true)
    const made = await service.create(sato, human, { bundleId, toRefs: emails.map(e => refOf(offered, e)), subject, body: '本文です' })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    return made.value.draft
  }
  const refOf = (offered: Json, email: string) => offered.value.recipients.find((r: Json) => r.email === email).ref
  const sendsOf = (id: string) => db.prepare('SELECT outcome FROM outbound_sends WHERE company_id = ? AND message_id = ?').all(CO, id) as Json[]
  const mailsTo = (email: string) => sent.filter(m => m.includes(email)).length

  it('a draft read while its send is still being checked, before the send has a row, says it is on its way', async () => {
    const d = await draft('確かめている途中')
    const at = held('sender')
    const send = service.send(sato, d.id, { hash: d.hash })
    await at.arrived
    expect(sendsOf(d.id)).toEqual([])
    expect((await service.shown(sato, d.id)).value.draft).toMatchObject({ state: 'draft', sending: true })
    // A second press refused at once does not end the first one's.
    expect((await service.send(sato, d.id, { hash: `sha256:${'0'.repeat(64)}` })).ok).toBe(false)
    expect((await service.shown(sato, d.id)).value.draft.sending).toBe(true)
    // Changed before it left: nothing went, and it is a draft like any other again.
    expect((await service.update(sato, human, d.id, { expectedVersion: d.version, body: '直した本文です' })).ok).toBe(true)
    at.release()
    expect((await send).ok).toBe(false)
    expect((await service.shown(sato, d.id)).value.draft.sending).toBeUndefined()
  })

  describe('rights asked again after the last await (follow-up round 3)', () => {
    const TANAKA = EMAILS['m-tanaka']
    const aiActor = (held: { now: boolean }) => ({ kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-held', runId: null, runGeneration: null, held: () => held.now })
    const drafts = () => (db.prepare("SELECT COUNT(*) AS n FROM outbound_mails WHERE company_id = ?").get(CO) as Json).n as number

    it('a member removed while the outside sources are read is not offered (members are read after the awaits)', async () => {
      const at = held('contacts')
      const pending = service.recipients(sato, { bundleId })
      await at.arrived
      world.tanaka = false
      try {
        at.release()
        const r = await pending
        expect(r.ok, JSON.stringify(r)).toBe(true)
        expect(r.value.recipients.map((x: Json) => x.email)).not.toContain(TANAKA)
      } finally { world.tanaka = true }
    })

    it('a mail to a member removed while the send awaits Gmail\'s token is not sent', async () => {
      const offered = await service.recipients(sato, { bundleId })
      const made = await service.create(sato, human, { bundleId, toRefs: [refOf(offered, TANAKA)], subject: '外れた人へ', body: '本文です' })
      expect(made.ok, JSON.stringify(made)).toBe(true)
      const d = made.value.draft
      const before = mailsTo(TANAKA)
      const at = held('send')
      const pending = service.send(sato, d.id, { hash: d.hash })
      await at.arrived
      world.tanaka = false
      try {
        at.release()
        const r = await pending
        expect(r).toMatchObject({ ok: false, body: { code: 'RECIPIENT_GONE' } })
        expect(mailsTo(TANAKA)).toBe(before)
      } finally { world.tanaka = true }
    })

    it('a draft whose token was revoked while its recipients were read is not written (create and update)', async () => {
      const token = { now: true }
      const offered = await service.recipients(sato, { bundleId })
      const n = drafts()
      let at = held('contacts')
      let pending = service.create(sato, aiActor(token), { bundleId, toRefs: [refOf(offered, CONTACTS[0].email)], subject: '取り消された相談', body: '本文です' })
      await at.arrived
      token.now = false
      at.release()
      expect(await pending).toMatchObject({ ok: false, kind: 'unauthorized' })
      expect(drafts()).toBe(n)

      token.now = true
      const made = await service.create(sato, aiActor(token), { bundleId, toRefs: [refOf(offered, CONTACTS[0].email)], subject: '直す前', body: '本文です' })
      expect(made.ok, JSON.stringify(made)).toBe(true)
      const d = made.value.draft
      at = held('contacts')
      pending = service.update(sato, aiActor(token), d.id, { expectedVersion: d.version, toRefs: [refOf(offered, CONTACTS[1].email)], subject: '直した後', body: '本文です' })
      await at.arrived
      token.now = false
      at.release()
      expect(await pending).toMatchObject({ ok: false, kind: 'unauthorized' })
      expect(JSON.stringify(service.get(sato, d.id))).not.toContain('直した後')
    })

    it('a sender removed while Gmail answers: sent and recorded, but the draft is not answered (Codex follow-up round 3)', async () => {
      const d = await draft('送った後に外れた', [CONTACTS[0].email])
      const before = sent.length
      world.afterSend = () => { world.role = null }
      try {
        const r = await service.send(sato, d.id, { hash: d.hash })
        expect(sent.length).toBe(before + 1)
        expect(r.ok).toBe(false)
        expect(JSON.stringify(r)).not.toContain('本文です')
        expect(sendsOf(d.id)).toEqual([{ outcome: 'sent' }])
      } finally { world.afterSend = null; world.role = 'member' }
    })

    it('a draft whose writer left the company while its recipients were read is not written', async () => {
      const offered = await service.recipients(sato, { bundleId })
      const n = drafts()
      const at = held('contacts')
      const pending = service.create(sato, human, { bundleId, toRefs: [refOf(offered, CONTACTS[0].email)], subject: '外れた人の下書き', body: '本文です' })
      await at.arrived
      world.role = null
      try {
        at.release()
        expect((await pending).ok).toBe(false)
        expect(drafts()).toBe(n)
      } finally { world.role = 'member' }
    })
  })

  it('a source whose right is gone by the end of the reads offers nothing (authorization review follow-up)', async () => {
    contactsRight.now = false
    try {
      const r = await service.recipients(sato, { bundleId })
      expect(r.ok, JSON.stringify(r)).toBe(true)
      expect(r.value.recipients.filter((x: Json) => x.source === 'hubspot')).toEqual([])
      expect(r.value.unreadable).toContain('hubspot')
    } finally {
      contactsRight.now = true
    }
  })

  it('a draft\'s candidates: what it is about no longer read once the sources answered → the missing answer (authorization review follow-up)', async () => {
    const d = await draft('候補を読む競争')
    const at = held('contacts')
    const pending = service.draftRecipients(sato, d.id)
    await at.arrived
    const folder = (db.prepare('SELECT folder FROM records WHERE company_id = ? AND id = ?').get(CO, bundleId) as Json).folder
    db.prepare(`INSERT OR IGNORE INTO scopes (id, company_id, path, kind, created_at) VALUES ('om-s-gone', ?, '営業部/去', 'folder', ?)`).run(CO, new Date().toISOString())
    db.prepare(`INSERT OR REPLACE INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'om-r-gone', 'om-s-gone', 'user', 'm-sato', 0, 0, ?)`).run(CO, new Date().toISOString())
    db.prepare('UPDATE records SET folder = ? WHERE company_id = ? AND id = ?').run('営業部/去', CO, bundleId)
    try {
      at.release()
      const r = await pending
      expect(r.ok).toBe(false)
      expect(r.kind).toBe('not-found')
      expect(JSON.stringify(r)).not.toContain(CONTACTS[0].email)
    } finally {
      db.prepare('UPDATE records SET folder = ? WHERE company_id = ? AND id = ?').run(folder, CO, bundleId)
    }
  })

  it('a draft\'s candidates: the draft itself no longer read once the sources answered → the missing answer (Codex follow-up round 1)', async () => {
    const d = await draft('下書きそのものを読めなくなる')
    const at = held('contacts')
    const pending = service.draftRecipients(sato, d.id)
    await at.arrived
    const row = db.prepare('SELECT folder, personal_owner FROM records WHERE company_id = ? AND id = ?').get(CO, d.id) as Json
    db.prepare(`INSERT OR IGNORE INTO scopes (id, company_id, path, kind, created_at) VALUES ('om-s-gone', ?, '営業部/去', 'folder', ?)`).run(CO, new Date().toISOString())
    db.prepare(`INSERT OR REPLACE INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'om-r-gone', 'om-s-gone', 'user', 'm-sato', 0, 0, ?)`).run(CO, new Date().toISOString())
    db.prepare('UPDATE records SET folder = ?, personal_owner = NULL WHERE company_id = ? AND id = ?').run('営業部/去', CO, d.id)
    try {
      at.release()
      const r = await pending
      expect(r.ok).toBe(false)
      expect(r.kind).toBe('not-found')
    } finally {
      db.prepare('UPDATE records SET folder = ?, personal_owner = ? WHERE company_id = ? AND id = ?').run(row.folder, row.personal_owner, CO, d.id)
    }
  })

  it('a recipient taken off while the sender\'s account is checked: CONTENT_CHANGED with the current draft, nothing sent, no send row', async () => {
    const d = await draft('宛先を直す競争')
    const before = sent.length
    const at = held('sender')
    const pending = service.send(sato, d.id, { hash: d.hash })
    await at.arrived
    const edited = await service.update(sato, human, d.id, { expectedVersion: d.version, toRefs: [d.to[0].ref] })
    expect(edited.ok, JSON.stringify(edited)).toBe(true)
    at.release()
    const r = await pending
    expect(r.ok).toBe(false)
    expect(r.body.code).toBe('CONTENT_CHANGED')
    expect(r.body.draft.to.map((x: Json) => x.email)).toEqual([CONTACTS[0].email])
    expect(sent.length).toBe(before)
    expect(sendsOf(d.id)).toEqual([])
    expect(stateOf(d.id).state).toBe('draft')
  })

  it('an edit while the recipients\' source is read again: CONTENT_CHANGED, nothing sent', async () => {
    const d = await draft('本文を直す競争')
    const before = sent.length
    const at = held('contacts')
    const pending = service.send(sato, d.id, { hash: d.hash })
    await at.arrived
    const edited = await service.update(sato, human, d.id, { expectedVersion: d.version, body: '直した本文です' })
    expect(edited.ok, JSON.stringify(edited)).toBe(true)
    at.release()
    expect((await pending).body.code).toBe('CONTENT_CHANGED')
    expect(sent.length).toBe(before)
    expect(sendsOf(d.id)).toEqual([])
  })

  it('discarded during either await: NOT_DRAFT, nothing sent, the draft stays discarded', async () => {
    for (const kind of ['sender', 'contacts'] as const) {
      const d = await draft(`捨てる競争 ${kind}`)
      const before = sent.length
      const at = held(kind)
      const pending = service.send(sato, d.id, { hash: d.hash })
      await at.arrived
      expect(service.discard(sato, d.id).ok).toBe(true)
      at.release()
      expect((await pending).body.code).toBe('NOT_DRAFT')
      expect(sent.length).toBe(before)
      expect(sendsOf(d.id)).toEqual([])
      expect(stateOf(d.id).state).toBe('discarded')
    }
  })

  it('an edit that began before the send and finishes after the send was accepted is refused; the confirmed version is what left', async () => {
    const d = await draft('受付後の直し', [CONTACTS[0].email])
    const offered = await service.recipients(sato, { bundleId })
    const before = sent.length
    // The edit adds B: a ref outside the current version, so it reads the source — and waits there.
    const editAt = held('contacts')
    const editing = service.update(sato, human, d.id, { expectedVersion: d.version, toRefs: [refOf(offered, CONTACTS[0].email), refOf(offered, CONTACTS[1].email)] })
    await editAt.arrived
    // Meanwhile the person sends; it passes, claims its row and leaves while the edit still waits.
    const r = await service.send(sato, d.id, { hash: d.hash })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(r.value.outcome).toBe('sent')
    editAt.release()
    const edited = await editing
    expect(edited.ok).toBe(false)
    expect(edited.body.code).toBe('NOT_DRAFT')
    expect(sent.length).toBe(before + 1)
    expect(mailsTo(CONTACTS[1].email)).toBe(0)
    expect(stateOf(d.id).state).toBe('sent')
    expect(JSON.parse(stateOf(d.id).fields).payload_hash).toBe(d.hash)
  })

  it('once the send row is written, an edit is refused, and a discard while it is sending', async () => {
    const d = await draft('送っている途中')
    const at = held('send')
    const sending = service.send(sato, d.id, { hash: d.hash })
    await at.arrived
    expect(sendsOf(d.id)).toEqual([{ outcome: 'sending' }])
    expect((await service.update(sato, human, d.id, { expectedVersion: d.version, body: '途中の直し' })).body.code).toBe('SEND_IN_PROGRESS')
    expect(service.discard(sato, d.id).body.code).toBe('SEND_IN_PROGRESS')
    at.release()
    expect((await sending).value.outcome).toBe('sent')
    expect(JSON.parse(stateOf(d.id).fields).payload_hash).toBe(d.hash)
  })

  it('a record left 「下書き」 beside a sent / unknown send (its move failed): no edit, no second send, but 「捨てる」 puts it away and the send row stays', async () => {
    for (const outcome of ['sent', 'unknown'] as const) {
      const d = await draft(`取り残された下書き ${outcome}`)
      expect((await service.send(sato, d.id, { hash: d.hash })).value.outcome).toBe('sent')
      const before = sent.length
      // As if the record's move after Gmail's answer had failed (SEND-3's gap).
      db.prepare("UPDATE record_state SET state = 'draft' WHERE company_id = ? AND record_id = ?").run(CO, d.id)
      db.prepare('UPDATE outbound_sends SET outcome = ? WHERE company_id = ? AND message_id = ?').run(outcome, CO, d.id)
      const edit = await service.update(sato, human, d.id, { expectedVersion: d.version, body: '送った後の直し' })
      expect(edit.body.code).toBe('NOT_DRAFT')
      expect(edit.body.error).toContain('捨てる')
      expect((await service.send(sato, d.id, { hash: d.hash })).body.code).toBe('SEND_IN_PROGRESS')
      const put = service.discard(sato, d.id)
      expect(put.ok, JSON.stringify(put)).toBe(true)
      expect(stateOf(d.id).state).toBe('discarded')
      expect(sendsOf(d.id)).toEqual([{ outcome }])
      expect(sent.length).toBe(before)
    }
  })

  it('a record and its send both `unknown` (届いたか分かりません): 「捨てる」 is still the person\'s choice', async () => {
    const d = await draft('分からないまま捨てる')
    expect((await service.send(sato, d.id, { hash: d.hash })).value.outcome).toBe('sent')
    db.prepare("UPDATE record_state SET state = 'unknown' WHERE company_id = ? AND record_id = ?").run(CO, d.id)
    db.prepare("UPDATE outbound_sends SET outcome = 'unknown' WHERE company_id = ? AND message_id = ?").run(CO, d.id)
    const put = service.discard(sato, d.id)
    expect(put.ok, JSON.stringify(put)).toBe(true)
    expect(stateOf(d.id).state).toBe('discarded')
    expect(sendsOf(d.id)).toEqual([{ outcome: 'unknown' }])
  })

  it('the content erased while the send awaits (the hash stays, the body is gone): nothing sent', async () => {
    const d = await draft('消えた本文')
    const before = sent.length
    const at = held('contacts')
    const pending = service.send(sato, d.id, { hash: d.hash })
    await at.arrived
    db.prepare('UPDATE fixed_payloads SET canonical = NULL, body_deleted_at = ? WHERE company_id = ? AND owner_id = ?').run(ts(), CO, d.id)
    at.release()
    const r = await pending
    expect(r.ok).toBe(false)
    expect(r.body.code).toBe('MAIL_NOT_FOUND')
    expect(sent.length).toBe(before)
    expect(sendsOf(d.id)).toEqual([])
  })

  describe('承認した中身（approved-content.ts）: 承認した版だけが出ていき、出ていった版は後からたどれる', () => {
    it('承認の後に下書きを直したら、送る前に止まって承認をやり直す — 送信の行の後に別の道が新しい版を書いても、送る直前の再確認で何も出ていかない', async () => {
      const d = await draft('承認の後の直し')
      const before = sent.length
      const at = held('send')
      const sending = service.send(sato, d.id, { hash: d.hash })
      await at.arrived
      // A road that forgot the send row's lock writes a new version while the token refreshes (the service refuses edits;
      // this goes past it on purpose): the approved version is no longer the newest.
      expect(store.fixed.fix(CO, 'outbound_message', d.id, JSON.stringify({ from: EMAILS['m-sato'], to: [CONTACTS[0].email], cc: [], subject: '別の中身', body: '承認していない本文' }))).not.toBeNull()
      at.release()
      const r = await sending
      expect(r.ok).toBe(false)
      expect(r.body.code).toBe('CONTENT_CHANGED')
      expect(sent.length).toBe(before)
      expect(sendsOf(d.id)).toEqual([{ outcome: 'not-sent' }])
      expect(stateOf(d.id).state).toBe('draft')
    })

    it('「（要確認：…）」 left in the text: refused with nothing sent, by any app; sent only with the second yes, or once it is filled in', async () => {
      const d = await draft('次回の（要確認：日程）')
      const before = sent.length
      for (const leaveUnfilled of [undefined, 'yes']) {
        const r = await service.send(sato, d.id, { hash: d.hash, leaveUnfilled })
        expect([r.ok, r.body?.code, r.body?.error]).toEqual([false, 'UNFILLED_LEFT', '「要確認」の印（日程）が残っています。書き直してから送ってください。何も送っていません。'])
      }
      expect([sent.length, sendsOf(d.id), stateOf(d.id).state]).toEqual([before, [], 'draft'])
      expect((await service.send(sato, d.id, { hash: d.hash, leaveUnfilled: true })).ok).toBe(true)
      expect(sent.length).toBe(before + 1)

      const e = await draft('本文に残った印')
      const marked = (await service.update(sato, human, e.id, { expectedVersion: e.version, body: '【お時間：要確認】ほどいただけますか' })).value.draft
      expect((await service.send(sato, e.id, { hash: marked.hash })).body.code).toBe('UNFILLED_LEFT')
      const filled = (await service.update(sato, human, e.id, { expectedVersion: marked.version, body: '30分ほどいただけますか' })).value.draft
      expect((await service.send(sato, e.id, { hash: filled.hash })).ok).toBe(true)
    })

    it('送った版は後からたどれる — 直してから送ると、送信の記録は送った版と指紋を指し、その版の中身が実際に出たものと同じ', async () => {
      const d = await draft('版をたどる')
      const edited = await service.update(sato, human, d.id, { expectedVersion: d.version, body: '直した後の本文です' })
      expect(edited.ok, JSON.stringify(edited)).toBe(true)
      const v2 = edited.value.draft
      expect(v2.version).toBeGreaterThan(d.version)
      // The old version's hash is no longer approvable…
      expect((await service.send(sato, d.id, { hash: d.hash })).body.code).toBe('CONTENT_CHANGED')
      // …the new one goes.
      const before = sent.length
      expect((await service.send(sato, d.id, { hash: v2.hash })).value.outcome).toBe('sent')
      const row = db.prepare("SELECT version, hash, outcome FROM outbound_sends WHERE company_id = ? AND message_id = ? AND outcome = 'sent'").get(CO, d.id) as Json
      expect(row).toEqual({ version: v2.version, hash: v2.hash, outcome: 'sent' })
      const leftVersion = db.prepare("SELECT canonical, hash FROM fixed_payloads WHERE company_id = ? AND owner_kind = 'outbound_message' AND owner_id = ? AND version = ?").get(CO, d.id, row.version) as Json
      expect(leftVersion.hash).toBe(row.hash)
      expect(JSON.parse(leftVersion.canonical).body).toBe('直した後の本文です')
      expect(sent.length).toBe(before + 1)
      const message = sent[sent.length - 1]
      const bodyPart = message.split('\r\n\r\n').slice(1).join('')
      expect(Buffer.from(bodyPart.replace(/\r\n/g, ''), 'base64').toString('utf8')).toBe('直した後の本文です'.replace(/\n/g, '\r\n'))
    })
  })

  it('a vault failure thrown out of the send itself, the mail gone: 分からない, never 「送っていません」, and not sent again', async () => {
    const d = await draft('送信の途中で金庫の例外')
    const before = sent.length
    world.afterSend = () => { throw new KekUnavailableError('KEK_UNREACHABLE') }
    try {
      const r = await service.send(sato, d.id, { hash: d.hash })
      expect(r.ok && r.value.outcome, JSON.stringify(r)).toBe('unknown')
    } finally { world.afterSend = null }
    expect([stateOf(d.id).state, sendsOf(d.id)]).toEqual(['unknown', [{ outcome: 'unknown' }]])
    expect((await service.send(sato, d.id, { hash: d.hash })).body.code).toBe('NOT_DRAFT')
    expect(sent.length).toBe(before + 1)
    expect((await service.resolve(sato, d.id, { sent: false })).ok).toBe(true)
    expect(service.discard(sato, d.id).ok).toBe(true)
  })

  it('a Slack reply edited while 返事を送る is checked: CONTENT_CHANGED, nothing posted; unchanged, it posts once', async () => {
    const thread = `C0RACE:${Math.floor(Date.now() / 1000)}.000200`
    expect(services.inbox.receive(CO, 'm-sato', {
      channel: 'chat', messageId: thread, references: [], threadRef: `slack:${thread}`, sourceRef: `slack:${thread}`,
      occurredAt: new Date().toISOString(), subject: null, from: { address: 'slack:U0ONE' }, to: [{ address: 'slack-member:m-sato', memberId: 'm-sato' }],
    })).toBe('created')
    const interactionId = (db.prepare('SELECT interaction_id FROM inbox_messages WHERE company_id = ? AND message_id = ?').get(CO, thread) as Json).interaction_id
    const made = await service.create(sato, human, { interactionId, body: '確認して返します。' })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    const d = made.value.draft
    expect(d.channel).toBe('slack')
    const at = held('replier')
    const pending = service.send(sato, d.id, { hash: d.hash })
    await at.arrived
    const edited = await service.update(sato, human, d.id, { expectedVersion: d.version, body: '直した返事です。' })
    expect(edited.ok, JSON.stringify(edited)).toBe(true)
    at.release()
    expect((await pending).body.code).toBe('CONTENT_CHANGED')
    expect(posted).toEqual([])
    expect(sendsOf(d.id)).toEqual([])
    const now = edited.value.draft
    const r = await service.send(sato, d.id, { hash: now.hash })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(posted).toEqual(['直した返事です。'])
  })

  it('Slack の返事も、承認の後に別の道で中身が変わったら、投稿の直前に止まって何も出ていかない', async () => {
    const thread = `C0LATE:${Math.floor(Date.now() / 1000)}.000300`
    expect(services.inbox.receive(CO, 'm-sato', {
      channel: 'chat', messageId: thread, references: [], threadRef: `slack:${thread}`, sourceRef: `slack:${thread}`,
      occurredAt: new Date().toISOString(), subject: null, from: { address: 'slack:U0ONE' }, to: [{ address: 'slack-member:m-sato', memberId: 'm-sato' }],
    })).toBe('created')
    const interactionId = (db.prepare('SELECT interaction_id FROM inbox_messages WHERE company_id = ? AND message_id = ?').get(CO, thread) as Json).interaction_id
    const made = await service.create(sato, human, { interactionId, body: '承認した返事です。' })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    const d = made.value.draft
    const before = posted.length
    const at = held('post')
    const pending = service.send(sato, d.id, { hash: d.hash })
    await at.arrived
    // Past the send row's lock on purpose (a road that forgot it), while the mentions and the token are awaited.
    expect(store.fixed.fix(CO, 'outbound_message', d.id, JSON.stringify({ from: EMAILS['m-sato'], thread: { channel: 'C0LATE', ts: '1.000300' }, body: '承認していない返事' }))).not.toBeNull()
    at.release()
    const r = await pending
    expect(r.body.code).toBe('CONTENT_CHANGED')
    expect(posted.length).toBe(before)
    expect(sendsOf(d.id)).toEqual([{ outcome: 'not-sent' }])
  })

  describe('a half-sent chat reply is never posted twice nor left stuck — the same rule as mail (outbound-mail.md "A send left half-done")', () => {
    // Every way a Slack reply's post can end. The service's own outcome per kind: what the person is told, and the
    // send row's and the draft's state after it.
    const replies: Array<{ id: string; ts: string }> = []
    let n = 0
    beforeAll(() => { service.onReplySent((r: Json) => { replies.push({ id: r.interactionId, ts: r.messageId }) }) })
    /** A Slack reply to a thread of its own (one reply per thread: each test's draft is the only one on its source). */
    async function slackDraft(body: string) {
      const thread = `C0HALF${++n}:${Math.floor(Date.now() / 1000)}.000${String(400 + n)}`
      expect(services.inbox.receive(CO, 'm-sato', {
        channel: 'chat', messageId: thread, references: [], threadRef: `slack:${thread}`, sourceRef: `slack:${thread}`,
        occurredAt: new Date().toISOString(), subject: null, from: { address: 'slack:U0ONE' }, to: [{ address: 'slack-member:m-sato', memberId: 'm-sato' }],
      })).toBe('created')
      const interactionId = (db.prepare('SELECT interaction_id FROM inbox_messages WHERE company_id = ? AND message_id = ?').get(CO, thread) as Json).interaction_id
      const made = await service.create(sato, human, { interactionId, body })
      expect(made.ok, JSON.stringify(made)).toBe(true)
      expect(made.value.draft.channel).toBe('slack')
      return made.value.draft
    }
    const rowsOf = (id: string) => db.prepare('SELECT outcome, reason FROM outbound_sends WHERE company_id = ? AND message_id = ? ORDER BY started_at').all(CO, id) as Json[]
    const postsOf = (body: string) => posted.filter(p => p === body).length

    it('「（要確認：…）」 left in a chat reply: nothing posted without the second yes', async () => {
      const text = '（要確認：金額）でお願いします。'
      const d = await slackDraft(text)
      const r = await service.send(sato, d.id, { hash: d.hash })
      expect([r.ok, r.body?.code, postsOf(text), rowsOf(d.id)]).toEqual([false, 'UNFILLED_LEFT', 0, []])
      expect((await service.send(sato, d.id, { hash: d.hash, leaveUnfilled: true })).ok).toBe(true)
      expect(postsOf(text)).toBe(1)
    })

    it('a double press posts the reply once', async () => {
      const d = await slackDraft('二度押しの返事です。')
      const at = held('replier')
      const first = service.send(sato, d.id, { hash: d.hash })
      await at.arrived
      const second = await service.send(sato, d.id, { hash: d.hash })
      expect(second.ok, JSON.stringify(second)).toBe(true)
      at.release()
      const late = await first
      expect(late.ok).toBe(false)
      expect(late.body.code).toMatch(/^(SEND_IN_PROGRESS|NOT_DRAFT)$/)
      expect(postsOf('二度押しの返事です。')).toBe(1)
      expect(rowsOf(d.id)).toEqual([{ outcome: 'sent', reason: null }])
      expect(stateOf(d.id).state).toBe('sent')
    })

    it('a press while the post is under way posts nothing more: 「送っている途中」', async () => {
      const d = await slackDraft('送っている途中の返事です。')
      const at = held('post')
      const first = service.send(sato, d.id, { hash: d.hash })
      await at.arrived
      const again = await service.send(sato, d.id, { hash: d.hash })
      expect(again.body.code).toBe('SEND_IN_PROGRESS')
      at.release()
      expect((await first).ok).toBe(true)
      expect(postsOf('送っている途中の返事です。')).toBe(1)
    })

    for (const kind of ['unknown', 'server-error', 'throws', 'throws-vault'] as const) {
      it(`Slack の答えが分からない時は送り直さない。「送られていなかった」と確かめた時だけもう一度送れる（#1279）— Slack's answer lost after posting (${kind}): 「届いたか分かりません」, posted once, not again by a press or by another reply on the thread; only 「送られていなかった」 lets it go again`, async () => {
        const body = `答えが返らなかった返事（${kind}）`
        const d = await slackDraft(body)
        const heard = replies.length
        chatAnswers.push(kind)
        const r = await service.send(sato, d.id, { hash: d.hash })
        expect(r.ok, JSON.stringify(r)).toBe(true)
        expect(r.value).toMatchObject({ outcome: 'unknown', message: expect.stringContaining('Slack のスレッドを確かめてください') })
        expect(stateOf(d.id).state).toBe('unknown')
        expect(rowsOf(d.id).map(x => x.outcome)).toEqual(['unknown'])
        // Pressing again posts nothing (not a retry, not a second claim).
        const again = await service.send(sato, d.id, { hash: d.hash })
        expect(again.body.code).toBe('NOT_DRAFT')
        expect(postsOf(body)).toBe(1)
        // Nothing is decided as sent behind the person's back: the inbox hears no reply.
        expect(replies.length).toBe(heard)
        // Another reply on the same thread is stopped while this one may have gone (one reply per thread).
        const other = await service.create(sato, human, { interactionId: d.interactionId, body: `${body}（もう一通）` })
        expect(other.ok, JSON.stringify(other)).toBe(true)
        const second = await service.send(sato, other.value.draft.id, { hash: other.value.draft.hash })
        expect(second.body?.code, JSON.stringify(second)).toBe('ALREADY_SENT_FOR_SOURCE')
        expect(second.body.alreadySent).toMatchObject({ unknown: true })
        expect(posted.filter(p => p.startsWith(body)).length).toBe(1)
        expect(service.discard(sato, other.value.draft.id).ok).toBe(true)
        // Not stuck: 「送られていなかった」 → a draft again, sent by a new press (once); 「送られていた」 → sent.
        const back = await service.resolve(sato, d.id, { sent: false })
        expect(back.ok, JSON.stringify(back)).toBe(true)
        expect(back.value.draft.state).toBe('draft')
        expect(postsOf(body)).toBe(1)
        const resent = await service.send(sato, d.id, { hash: d.hash })
        expect(resent.ok && resent.value.outcome, JSON.stringify(resent)).toBe('sent')
        expect(postsOf(body)).toBe(2)
        // The first send's row settled 送られていなかった (it no longer counts), the second one sent.
        expect(rowsOf(d.id).map(x => x.outcome)).toEqual(['not-sent', 'sent'])
      })
    }

    for (const kind of ['refused', 'not-sent', 'rate-limited'] as const) {
      it(`Slack did not take it (${kind}): nothing posted, the draft stays a draft and the next press posts it once`, async () => {
        const body = `受け付けられなかった返事（${kind}）`
        const d = await slackDraft(body)
        chatAnswers.push(kind)
        const r = await service.send(sato, d.id, { hash: d.hash })
        expect(r.ok).toBe(false)
        expect(postsOf(body)).toBe(0)
        expect(stateOf(d.id).state).toBe('draft')
        // The row is settled, never left `sending` in the way of the next press.
        expect(rowsOf(d.id).map(x => x.outcome)).toEqual([kind === 'not-sent' ? 'not-sent' : 'refused'])
        const again = await service.send(sato, d.id, { hash: d.hash })
        expect(again.ok && again.value.outcome, JSON.stringify(again)).toBe('sent')
        expect(postsOf(body)).toBe(1)
      })
    }

    it('the vault out of reach before a reply is posted: 「何も送っていません」, still a draft, posted once by the next press', async () => {
      const d = await slackDraft('金庫で止まった返事です。')
      chatAnswers.push('vault')
      const r = await service.send(sato, d.id, { hash: d.hash })
      expect(r.body).toMatchObject({ error: expect.stringContaining('何も送っていません'), reason: 'vault-unavailable' })
      expect([stateOf(d.id).state, rowsOf(d.id).map(x => x.outcome)]).toEqual(['draft', ['not-sent']])
      expect((await service.send(sato, d.id, { hash: d.hash })).value.outcome).toBe('sent')
      expect(postsOf('金庫で止まった返事です。')).toBe(1)
    })

    it('a reply left `sending` by a stopped process: the clock makes it `unknown` after 15 minutes, never posts it; the person settles it', async () => {
      const body = '止まったときの返事です。'
      const d = await slackDraft(body)
      const fresh = await slackDraft('まだ送っている返事です。')
      const insert = db.prepare("INSERT INTO outbound_sends (company_id, id, message_id, version, hash, by_user, started_at, outcome) VALUES (?, ?, ?, 1, ?, 'm-sato', ?, 'sending')")
      insert.run(CO, `slack-left-${d.id}`, d.id, d.hash, new Date(Date.now() - 16 * 60_000).toISOString())
      insert.run(CO, `slack-going-${fresh.id}`, fresh.id, fresh.hash, new Date(Date.now() - 60_000).toISOString())
      const before = posted.length
      // Before the clock: no way out — sending again and the person's answer are both refused.
      expect((await service.send(sato, d.id, { hash: d.hash })).body.code).toBe('SEND_IN_PROGRESS')
      expect((await service.resolve(sato, d.id, { sent: true })).body.code).toBe('NOT_UNKNOWN')
      expect(service.settleInterrupted(CO)).toBeGreaterThanOrEqual(1)
      expect(stateOf(d.id).state).toBe('unknown')
      expect(rowsOf(d.id)).toEqual([{ outcome: 'unknown', reason: 'interrupted' }])
      // One still within the bound is left alone (it may still be on its way).
      expect(stateOf(fresh.id).state).toBe('draft')
      expect(rowsOf(fresh.id)).toEqual([{ outcome: 'sending', reason: null }])
      expect(posted.length).toBe(before)
      expect((await service.send(sato, d.id, { hash: d.hash })).body.code).toBe('NOT_DRAFT')
      expect(posted.length).toBe(before)
      expect((await service.resolve(sato, d.id, { sent: true })).value.draft.state).toBe('sent')
      expect(posted.length).toBe(before)
      db.prepare('DELETE FROM outbound_sends WHERE company_id = ? AND id = ?').run(CO, `slack-going-${fresh.id}`)
    })

    for (const late of ['posted', 'refused'] as const) {
      it(`Slack's answer (${late}) arriving after the clock made the reply \`unknown\` changes nothing: no sent or draft state, no reply heard; the person decides`, async () => {
        const body = `遅れて答えが来た返事です（${late}）。`
        const d = await slackDraft(body)
        const heard = replies.length
        // Posted, Slack's answer still on its way — or Slack about to refuse it.
        const at = held(late === 'posted' ? 'posted' : 'answer')
        if (late === 'refused') chatAnswers.push('refused')
        const pending = service.send(sato, d.id, { hash: d.hash })
        await at.arrived
        // The process looks stopped to the clock (as if 16 minutes had passed while Slack was asked).
        const row = db.prepare("SELECT id FROM outbound_sends WHERE company_id = ? AND message_id = ? AND outcome = 'sending'").get(CO, d.id) as Json
        db.prepare('UPDATE outbound_sends SET started_at = ? WHERE company_id = ? AND id = ?').run(new Date(Date.now() - 16 * 60_000).toISOString(), CO, row.id)
        expect(service.settleInterrupted(CO)).toBe(1)
        at.release()
        const r = await pending
        expect(r.ok && r.value.outcome, JSON.stringify(r)).toBe('unknown')
        // ACB records nothing on its own after the clock: neither sent nor back to a draft.
        expect(postsOf(body)).toBe(late === 'posted' ? 1 : 0)
        expect(stateOf(d.id).state).toBe('unknown')
        expect(rowsOf(d.id)).toEqual([{ outcome: 'unknown', reason: 'interrupted' }])
        expect(replies.length).toBe(heard)
        expect((await service.send(sato, d.id, { hash: d.hash })).body.code).toBe('NOT_DRAFT')
        expect(postsOf(body)).toBe(late === 'posted' ? 1 : 0)
        expect((await service.resolve(sato, d.id, { sent: late === 'posted' })).value.draft.state).toBe(late === 'posted' ? 'sent' : 'draft')
      })
    }
  })

  describe('a first Slack message to one colleague (社内の1人への最初の1通): the same press, send row and 「分からない」 as a reply', () => {
    const TANAKA = EMAILS['m-tanaka']
    const start = (body: string, more: Json = {}) => service.create(sato, human, { bundleId, toMember: 'm-tanaka', body, ...more })
    async function startDraft(body: string) {
      const made = await start(body)
      expect(made.ok, JSON.stringify(made)).toBe(true)
      return made.value.draft
    }
    const press = (d: Json, earlierShown: unknown = d.earlierToSame?.sendId ?? null) => service.send(sato, d.id, { hash: d.hash, recipientsShown: [TANAKA], earlierShown })
    const postsOf = (body: string) => posted.filter(p => p === `U0TANAKA：${body}`).length

    it('drafted, shown with the colleague, edited, sent once to them; the conversation it opened is kept', async () => {
      const d0 = await startDraft('確認をお願いできますか。')
      expect(d0).toMatchObject({ channel: 'slack', state: 'draft', subject: '', interactionId: null, to: [{ email: TANAKA, name: NAMES['m-tanaka'], source: 'member' }] })
      expect(stateOf(d0.id).state).toBe('draft')
      const edited = await service.update(sato, human, d0.id, { expectedVersion: d0.version, body: '木曜までに確認をお願いできますか。' })
      const d = edited.value.draft
      expect(d.to[0].email).toBe(TANAKA)
      expect((await press(d0)).body.code).toBe('CONTENT_CHANGED')
      const [first, second] = await Promise.all([press(d), press(d)])
      expect([first.ok, second.ok].filter(Boolean)).toHaveLength(1)
      expect(postsOf('木曜までに確認をお願いできますか。')).toBe(1)
      const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
      const kept = JSON.parse(sqliteCompanyData(db).forCompany(CO).records.states([d.id])[0].fields)
      expect(kept.slack_thread).toBe(`D0TANAKA:${kept.provider_message_id}`)
    })

    it('the vault out of reach before it is posted: 「何も送っていません」, still a draft, posted once by the next press', async () => {
      const d = await startDraft('金庫で止まった最初の1通です。')
      chatAnswers.push('vault')
      expect((await press(d)).body).toMatchObject({ error: expect.stringContaining('何も送っていません'), reason: 'vault-unavailable' })
      expect([stateOf(d.id).state, postsOf('金庫で止まった最初の1通です。')]).toEqual(['draft', 0])
      expect((await press(d)).value.outcome).toBe('sent')
      expect(postsOf('金庫で止まった最初の1通です。')).toBe(1)
    })

    it('題名は本文とアドレスが消えた後も残るので、名前の無い相手でもアドレスを入れない', async () => {
      const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
      const titleOf = async () => sqliteCompanyData(db).forCompany(CO).records.find((await startDraft('題名を確かめる1通')).id)?.title
      expect(await titleOf()).toBe('田中への Slack')
      try {
        for (const name of [null, ' ']) { world.tanakaName = name; expect(await titleOf()).toBe('メンバーへの Slack') }
      } finally { world.tanakaName = NAMES['m-tanaka'] }
    })

    it('相手を表示できない古いアプリの押しでは送らない：the press names whom it was shown', async () => {
      const d = await startDraft('相手の見えない1通')
      for (const shown of [undefined, [], ['other@div.example'], [TANAKA, 'other@div.example']]) {
        expect((await service.send(sato, d.id, { hash: d.hash, recipientsShown: shown })).body.code).toBe('RECIPIENT_NOT_SHOWN')
      }
      expect(sendsOf(d.id)).toEqual([])
      expect(postsOf('相手の見えない1通')).toBe(0)
    })

    it('only another member of the company, about a やること or a まとまり: not oneself, a stranger, an address or more', async () => {
      for (const toMember of ['m-sato', 'm-stranger', TANAKA, ['m-tanaka']]) expect((await start('x', { toMember })).body.code, String(toMember)).toBe('CHAT_PERSON_REFUSED')
      expect((await start('x', { bundleId: undefined })).body.code).toBe('MAIL_CONTEXT_REQUIRED')
      expect((await start('x', { toRefs: ['r1'] })).body.code).toBe('MAIL_INVALID')
      world.person = null
      try { expect((await start('x')).body.code).toBe('CHAT_PERSON_NOT_FOUND') } finally { world.person = 'U0TANAKA' }
    })

    it('下書きの後で相手が別の人になった・会社を抜けた時は送らない（投稿の直前にも確かめる）', async () => {
      const d = await startDraft('抜けた人への1通')
      world.person = 'U0OTHER'
      try { expect((await press(d)).body.code).toBe('RECIPIENT_GONE') } finally { world.person = 'U0TANAKA' }
      expect(sendsOf(d.id)).toEqual([])
      const at = held('post')
      const pending = press(d)
      await at.arrived
      world.tanaka = false
      try {
        at.release()
        expect((await pending).body.code).toBe('RECIPIENT_GONE')
      } finally { world.tanaka = true }
      expect(postsOf('抜けた人への1通')).toBe(0)
      expect(sendsOf(d.id)).toEqual([{ outcome: 'not-sent' }])
    })

    it('結果が分からない時は送り直さない。「送られていなかった」と本人が答えた時だけ、もう一度押せる', async () => {
      const d = await startDraft('答えの返らない1通')
      chatAnswers.push('unknown')
      const r = await press(d)
      expect(r.value).toMatchObject({ outcome: 'unknown', message: '届いたか分かりません。Slack で、この相手とのやりとりを確かめてください。' })
      expect((await press(d)).body.code).toBe('NOT_DRAFT')
      expect(postsOf('答えの返らない1通')).toBe(1)
      expect((await service.resolve(sato, d.id, { sent: false })).value.draft.state).toBe('draft')
      expect((await press(d)).value.outcome).toBe('sent')
      expect(postsOf('答えの返らない1通')).toBe(2)
    })

    it('ふだんのやることには何通でも送れる。返事待ちの期限が過ぎた回の催促は、理由なしでは1回だけ', async () => {
      const made = await person('m-sato', 'POST', '/records/item', { type: 'task', title: '返事を待つ件', folder: '営業部', fields: { assignee: 'm-sato' } })
      const taskId = made.body.data.record.id as string
      const nudge = async (body: string) => press((await start(body, { bundleId: undefined, taskId })).value.draft)
      for (const body of ['1通目です', '2通目です']) expect((await nudge(body)).ok).toBe(true)
      const waited = await person('m-sato', 'POST', `/records/item/${taskId}/actions/wait`, { expectedVersion: stateOf(taskId).version, args: { waiting_on: '社内の確認', wait_until: '2026-01-05' } })
      expect(waited.status, waited.text).toBe(200)
      const { CLOCK_ACTOR, WAIT_OVER_ACTION } = await import('../../../shared/core/core-types')
      expect(store.writer.transition(CO, { recordId: taskId, action: WAIT_OVER_ACTION, expectedVersion: stateOf(taskId).version, to: 'todo', actor: CLOCK_ACTOR }).ok).toBe(true)
      expect((await nudge('催促です')).ok).toBe(true)
      expect((await nudge('もう一度の催促です')).body.code).toBe('ALREADY_SENT_FOR_SOURCE')
      expect(postsOf('もう一度の催促です')).toBe(0)
    })

    describe('one unsent AI draft per やること and colleague, and an earlier message shown before the next one goes', () => {
      const aiIn = (runId: string | null) => ({ kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-nudge', runId })
      const drafts = () => (db.prepare('SELECT COUNT(*) AS n FROM outbound_mails WHERE company_id = ?').get(CO) as Json).n as number
      const newTask = async (title: string, folder = '営業部') => (await person('m-sato', 'POST', '/records/item', { type: 'task', title, folder, fields: { assignee: 'm-sato' } })).body.data.record.id as string
      const aiDraft = (runId: string | null, about: Json, body: string, toMember = 'm-tanaka') => service.create(sato, aiIn(runId), { ...about, toMember, body })
      const read = (d: Json) => service.get(sato, d.id).value.draft

      it('同じやること・同じ相手なら、手順でも相談でも、同時でも、下書きは1つのまま直る', async () => {
        const taskId = await newTask('下書きは1つ')
        const before = drafts()
        const first = await aiDraft('run-n1', { taskId }, '最初の文')
        expect(first.ok, JSON.stringify(first)).toBe(true)
        const again = await aiDraft('run-n1', { taskId }, '作り直した文')
        expect(again.value).toMatchObject({ reused: true, note: expect.stringContaining('新しくは作っていません'), draft: { id: first.value.draft.id, version: 2, body: '作り直した文' } })
        // Another run, and a consultation: the やること is what they share.
        for (const run of ['run-n2', null]) expect((await aiDraft(run, { taskId }, `${run} の文`)).value.draft.id).toBe(first.value.draft.id)
        expect(drafts()).toBe(before + 1)
        const both = await newTask('同時に2つ')
        const [a, b] = await Promise.all([aiDraft(null, { taskId: both }, '一つ目'), aiDraft('run-n3', { taskId: both }, '二つ目')])
        expect([a.ok, b.ok, a.value.draft.id === b.value.draft.id]).toEqual([true, true, true])
        expect(drafts()).toBe(before + 2)
      })

      it('本人が直した・書いた下書きは変えない。新しくも作らず、そう伝える', async () => {
        for (const byPerson of ['edited', 'written'] as const) {
          const taskId = await newTask(`本人の文 ${byPerson}`)
          let d = (byPerson === 'written' ? await start('本人の文', { bundleId: undefined, taskId }) : await aiDraft(null, { taskId }, 'AI の文')).value.draft
          if (byPerson === 'edited') d = (await service.update(sato, human, d.id, { expectedVersion: 1, body: '本人の文' })).value.draft
          const before = drafts()
          const r = await aiDraft(null, { taskId }, 'AI がまた書いた文')
          expect(r.body).toMatchObject({ code: 'RUN_DRAFT_KEPT', error: expect.stringContaining('変えていません') })
          expect([drafts(), read(d).body, read(d).version]).toEqual([before, '本人の文', d.version])
        }
        // The member's own second draft is theirs to make.
        const taskId = await newTask('本人がもう1つ')
        const [a, b] = [await start('一つ目', { bundleId: undefined, taskId }), await start('二つ目', { bundleId: undefined, taskId })]
        expect(a.value.draft.id).not.toBe(b.value.draft.id)
      })

      it('同じやることでも、相手が違えば別の下書き。前の1通の知らせも、その相手の分だけ', async () => {
        const taskId = await newTask('相手が2人')
        world.third = true
        try {
          const a = (await aiDraft('run-n6', { taskId }, '田中さんへ')).value.draft
          const b = (await aiDraft('run-n6', { taskId }, 'もう1人へ', 'm-owner')).value.draft
          expect([b.id === a.id, a.to[0].email, b.to[0].email, read(a).body]).toEqual([false, TANAKA, EMAILS['m-owner'], '田中さんへ'])
          expect((await press(a)).value.outcome).toBe('sent')
          expect(read(b).earlierToSame).toBeUndefined()
        } finally { world.third = false }
      })

      it('案件だけの別の用件は別の下書き。同じ手順の作り直しだけが前の1つを直す。別のやることも別', async () => {
        const [a, b] = [await aiDraft(null, { bundleId }, '用件その一'), await aiDraft('run-n4', { bundleId }, '用件その二')]
        expect(a.value.draft.id).not.toBe(b.value.draft.id)
        expect((await aiDraft('run-n4', { bundleId }, '用件その二の直し')).value.draft).toMatchObject({ id: b.value.draft.id, body: '用件その二の直し' })
        const [t1, t2] = [await newTask('件一'), await newTask('件二')]
        expect((await aiDraft(null, { taskId: t1 }, 'x')).value.draft.id).not.toBe((await aiDraft(null, { taskId: t2 }, 'x')).value.draft.id)
        // A まとまり's earlier message is told of on none.
        expect((await press(a.value.draft)).ok).toBe(true)
        expect(read(b.value.draft).earlierToSame).toBeUndefined()
      })

      it('送った後（送っている途中も）に同じ手順が作り直しても、2通目はできない。相談で頼まれた時だけ、前の1通を見せた新しい下書きになる', async () => {
        const taskId = await newTask('送った後の作り直し')
        const d = (await aiDraft('run-n5', { taskId }, '一度だけ送る文')).value.draft
        const before = drafts()
        const at = held('post')
        const going = press(d)
        await at.arrived
        expect((await aiDraft('run-n5', { taskId }, '途中の作り直し')).body.code).toBe('RUN_MESSAGE_SENT')
        expect((await aiDraft(null, { taskId }, '途中の相談')).body.code).toBe('SEND_IN_PROGRESS')
        at.release()
        expect((await going).value.outcome).toBe('sent')
        expect((await aiDraft('run-n5', { taskId }, '後の作り直し')).body).toMatchObject({ code: 'RUN_MESSAGE_SENT', error: expect.stringContaining('もう1通は作っていません') })
        expect(drafts()).toBe(before)
        const asked = await aiDraft(null, { taskId }, 'もう一度の催促')
        expect(asked.value.reused).toBeUndefined()
        expect(asked.value.draft.earlierToSame).toMatchObject({ messageId: d.id, message: expect.stringMatching(/^\d\d\/\d\d \d\d:\d\d に、この件で同じ相手へ送っています$/) })
        expect(asked.value.draft.basis).toBeUndefined()
      })

      it('相談や別の手順が作った下書きを直した手順も、それが送られた後に2通目を作らない', async () => {
        for (const by of [null, 'run-n7']) {
          const taskId = await newTask(`引き継いだ下書き ${by}`)
          const first = (await aiDraft(by, { taskId }, '前の文')).value.draft
          const d = (await aiDraft('run-n8', { taskId }, '引き継いで直した文')).value.draft
          expect(d.id).toBe(first.id)
          expect((await press(d)).value.outcome).toBe('sent')
          expect((await aiDraft('run-n8', { taskId }, 'もう一度')).body?.code).toBe('RUN_MESSAGE_SENT')
        }
      })

      it('前の1通を見せていない押しでは送らない：2つ開いて順に押すと、後の1つは1回止まり、見せた後は1押しで行く', async () => {
        const taskId = await newTask('順に押す')
        const [a, b, c] = [await start('甲の文', { bundleId: undefined, taskId }), await start('乙の文', { bundleId: undefined, taskId }), await start('丙の文', { bundleId: undefined, taskId })].map(r => r.value.draft)
        expect((await press(a)).value.outcome).toBe('sent')
        const stopped = await press(b)
        expect(stopped.body).toMatchObject({ code: 'EARLIER_SEND_NOT_SHOWN', error: expect.stringContaining('何も送っていません'), draft: { id: b.id, earlierToSame: { messageId: a.id } } })
        expect([sendsOf(b.id), postsOf('乙の文')]).toEqual([[], 0])
        const seenOnC = read(c)
        expect((await press(stopped.body.draft)).value.outcome).toBe('sent')
        // Another one went after the notice C showed.
        expect((await press(seenOnC)).body).toMatchObject({ code: 'EARLIER_SEND_NOT_SHOWN', draft: { earlierToSame: { messageId: b.id } } })
        expect(postsOf('丙の文')).toBe(0)
        expect((await press(read(c))).value.outcome).toBe('sent')
      })

      it('それを知らない古いアプリ：1通目は今までどおり、2通目は「アプリを新しくして」で送らない', async () => {
        const taskId = await newTask('古いアプリ')
        const old = (d: Json) => service.send(sato, d.id, { hash: d.hash, recipientsShown: [TANAKA] })
        const [a, b] = [(await start('古い一通目', { bundleId: undefined, taskId })).value.draft, (await start('古い二通目', { bundleId: undefined, taskId })).value.draft]
        expect((await old(a)).value.outcome).toBe('sent')
        expect((await old(b)).body).toMatchObject({ code: 'EARLIER_SEND_NOT_SHOWN', error: expect.stringContaining('アプリを新しくして') })
        expect(postsOf('古い二通目')).toBe(0)
      })

      it('分からない1通は「送ろうとしました」。送られていなかったと答えた後は何も言わない。本文が消えた後も言う', async () => {
        const taskId = await newTask('分からない1通')
        const [a, b] = [(await start('答えの無い文', { bundleId: undefined, taskId })).value.draft, (await start('次の文', { bundleId: undefined, taskId })).value.draft]
        chatAnswers.push('unknown')
        expect((await press(a)).value.outcome).toBe('unknown')
        expect(read(b).earlierToSame.message).toMatch(/この件で同じ相手へ送ろうとしました（届いたか分かりません）$/)
        expect((await service.resolve(sato, a.id, { sent: false })).ok).toBe(true)
        expect(read(b).earlierToSame).toBeUndefined()
        expect((await press(a)).value.outcome).toBe('sent')
        db.prepare('UPDATE fixed_payloads SET canonical = NULL, body_deleted_at = ? WHERE company_id = ? AND owner_id = ?').run(ts(), CO, a.id)
        expect(read(b).earlierToSame).toMatchObject({ messageId: a.id })
      })

      it('任せた催促がもう送った1通も「前の1通」：見せていない押しでは送らない。ほかの人が任せた催促・ほかの相手・送れなかった回は言わない', async () => {
        const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
        const reminders = sqliteCompanyData(db).forCompany(CO).entrustedReminders
        const reminded = (id: string, userId: string, recordId: string, to: string, state: 'sent' | 'not_sent' | 'unknown' | null) => {
          const at = ts()
          expect(reminders.insert({ id, userId, pressId: `p-${id}`, recordId, hash: `sha256:${'0'.repeat(64)}`, subject: null, entrustedAt: at, content: '{}', texts: 1 }, [{ from: at, until: at }], [{ step: 1, member: to }])).toBe(true)
          reminders.seeTurns(id, [{ step: 1, member: to, since: at }])
          expect(reminders.claimSend(id, { round: 1, to, step: 1, turnNo: 1, nth: 1, lookId: 'look', at })).toBe(true)
          if (state) expect(reminders.settleSend(id, 1, to, { state, reason: null, sentRef: null, at })).toBe(true)
        }
        const taskId = await newTask('任せた催促の件')
        const d = (await aiDraft(null, { taskId }, '催促の文')).value.draft
        expect(d.earlierToSame).toBeUndefined()
        reminded('er-mine', 'm-sato', taskId, 'm-tanaka', 'sent')
        const stopped = await press(d)
        expect(stopped.body).toMatchObject({ code: 'EARLIER_SEND_NOT_SHOWN', draft: { earlierToSame: { sendId: 'er-mine:1', messageId: taskId, message: expect.stringMatching(/に、この件で同じ相手へ送っています$/) } } })
        expect([sendsOf(d.id), postsOf('催促の文')]).toEqual([[], 0])
        expect((await press(stopped.body.draft)).value.outcome).toBe('sent')
        for (const [id, by, to, state, said] of [
          ['er-other', 'm-owner', 'm-tanaka', 'sent', undefined], ['er-to', 'm-sato', 'm-owner', 'sent', undefined], ['er-not', 'm-sato', 'm-tanaka', 'not_sent', undefined],
          ['er-unknown', 'm-sato', 'm-tanaka', 'unknown', expect.stringContaining('届いたか分かりません')], ['er-going', 'm-sato', 'm-tanaka', null, expect.any(String)],
        ] as const) {
          const about = await newTask(`催促 ${id}`)
          const next = (await aiDraft(null, { taskId: about }, id)).value.draft
          reminded(id, by, about, to, state)
          expect(read(next).earlierToSame?.message, id).toEqual(said)
        }
      })

      it('下書きの後で、やることを見られる人が少なくなったら、直した文もその人たちだけの場所へ移る。広がることはない', async () => {
        const placeOf = (id: string) => db.prepare('SELECT folder, personal_owner FROM records WHERE company_id = ? AND id = ?').get(CO, id) as Json
        const move = (id: string, folder: string | null, owner: string | null = null) => db.prepare('UPDATE records SET folder = ?, personal_owner = ? WHERE company_id = ? AND id = ?').run(folder, owner, CO, id)
        const scope = (id: string, path: string, reader: string) => {
          db.prepare("INSERT OR IGNORE INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, ?, 'folder', ?)").run(id, CO, path, ts())
          db.prepare("INSERT OR IGNORE INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, ?, 'everyone', NULL, 0, 0, ?), (?, ?, ?, 'user', ?, 1, 1, ?)").run(CO, `${id}-0`, id, ts(), CO, `${id}-1`, id, reader, ts())
        }
        scope('om-s-narrow', '催促の少人数', 'm-sato')
        scope('om-s-away', '催促のよその部屋', 'm-tanaka')
        try {
          for (const [to, owner, now] of [
            ['催促の少人数', null, { folder: '催促の少人数', personal_owner: null }],
            [null, 'm-sato', { folder: null, personal_owner: 'm-sato' }],
            // The author reads the やること no more: their words stay theirs alone.
            ['催促のよその部屋', null, { folder: null, personal_owner: 'm-sato' }],
          ] as const) {
            const taskId = await newTask(`移るやること ${to}`)
            const d = (await start('元の文', { bundleId: undefined, taskId })).value.draft
            expect(placeOf(d.id)).toEqual({ folder: '営業部', personal_owner: null })
            move(taskId, to, owner)
            const edited = await service.update(sato, human, d.id, { expectedVersion: 1, body: '直した文' })
            expect(edited.ok, JSON.stringify(edited)).toBe(true)
            expect([placeOf(d.id), read(d).body], String(to)).toEqual([now, '直した文'])
            // Moved back where more people read: the draft is never shown to more.
            move(taskId, '営業部')
            expect((await service.update(sato, human, d.id, { expectedVersion: 2, body: 'また直した文' })).ok).toBe(true)
            expect(placeOf(d.id)).toEqual(now)
          }
          // The AI's own draft written again, the same.
          const taskId = await newTask('AI が直す移ったやること')
          const d = (await aiDraft(null, { taskId }, '元の文')).value.draft
          move(taskId, '催促の少人数')
          expect((await aiDraft(null, { taskId }, 'AI が直した文')).value.draft.id).toBe(d.id)
          expect(placeOf(d.id).folder).toBe('催促の少人数')
          // The writer itself moves a record to fewer readers only, and never to anyone new.
          const asked = (noWiderThan: Json) => store.writer.transition(CO, { recordId: d.id, action: 'edit', expectedVersion: stateOf(d.id).version, to: null, noWiderThan, actor: { id: 'm-sato', kind: 'human', source: null } })
          expect(asked({ folder: '営業部' }).ok).toBe(true)
          expect(placeOf(d.id)).toEqual({ folder: '催促の少人数', personal_owner: null })
          for (const other of [{ folder: '催促のよその部屋' }, { personalOwner: 'm-tanaka' }, { members: ['m-sato', 'm-tanaka'] }]) {
            move(d.id, '催促の少人数')
            expect(asked(other).ok).toBe(true)
            expect(placeOf(d.id), JSON.stringify(other)).toEqual({ folder: null, personal_owner: 'm-sato' })
          }
          // Another's own, and one the actor does not read where it stands: refused.
          for (const [folder, by] of [[null, 'm-tanaka'], ['催促のよその部屋', null]] as const) {
            move(d.id, folder, by)
            expect(asked({ personalOwner: 'm-sato' }), String(folder)).toMatchObject({ ok: false, reason: 'bad-place' })
          }
          // The author still corrects a draft standing there: it stays.
          expect((await service.update(sato, human, d.id, { expectedVersion: 2, body: '本人が直した文' })).ok).toBe(true)
          expect(placeOf(d.id)).toEqual({ folder: '催促のよその部屋', personal_owner: null })
        } finally {
          for (const id of ['om-s-narrow', 'om-s-away']) { db.prepare('DELETE FROM scope_rules WHERE company_id = ? AND scope_id = ?').run(CO, id); db.prepare('DELETE FROM scopes WHERE company_id = ? AND id = ?').run(CO, id) }
        }
      })

      it('ほかの人が送った1通は、本人が全部読める時だけ言う。読めない時は、あることも言わず、止めもしない', async () => {
        const taskId = await newTask('ほかの人の1通')
        const [a, b] = [(await start('ほかの人の文', { bundleId: undefined, taskId })).value.draft, (await start('自分の文', { bundleId: undefined, taskId })).value.draft]
        expect((await press(a)).value.outcome).toBe('sent')
        // As if the owner had written and sent it.
        db.prepare("UPDATE outbound_mails SET author_id = 'm-owner' WHERE company_id = ? AND message_id = ?").run(CO, a.id)
        db.prepare("UPDATE outbound_sends SET by_user = 'm-owner' WHERE company_id = ? AND message_id = ?").run(CO, a.id)
        db.prepare("UPDATE record_state SET fields = json_set(fields, '$.requested_by', 'm-owner', '$.assignee', 'm-owner') WHERE company_id = ? AND record_id = ?").run(CO, a.id)
        const level = (v: string) => db.prepare('INSERT INTO mail_visibility_settings (company_id, level, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(company_id) DO UPDATE SET level = excluded.level').run(CO, v, ts(), 'x')
        const kept = db.prepare('SELECT level FROM mail_visibility_settings WHERE company_id = ?').get(CO) as Json
        try {
          level('place')
          expect(read(b).earlierToSame).toMatchObject({ messageId: a.id, message: expect.stringMatching(/が \d\d\/\d\d/) })
          // 「送ったことだけ」 and nothing at all: neither is reading it in full.
          for (const v of ['parties_notice', 'parties']) { level(v); expect(read(b).earlierToSame, v).toBeUndefined() }
          expect((await press(b)).value.outcome).toBe('sent')
        } finally {
          if (kept) level(kept.level); else db.prepare('DELETE FROM mail_visibility_settings WHERE company_id = ?').run(CO)
        }
      })
    })
  })

  describe('the daily send limit: 300 sends per member per company day (outbound-mail.md "Daily send limit", owner decision 2026-12-14)', () => {
    // 2099-03-10 12:00 in Japan (far ahead, so the file's real-clock sends never fall on it); that day began
    // 2099-03-09T15:00Z and ends 2099-03-10T15:00Z.
    const NOON = Date.parse('2099-03-10T03:00:00Z')
    const DAY_START = Date.parse('2099-03-09T15:00:00Z')
    const DAY_END = Date.parse('2099-03-10T15:00:00Z')
    let seeded = 0
    async function seed(co: string, user: string, n: number, atMs: number) {
      const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
      const outbound = sqliteCompanyData(db).forCompany(co).outbound
      const at = new Date(atMs).toISOString()
      for (let i = 0; i < n; i++) {
        const id = `outbound_message-seed${String(seeded++).padStart(10, '0')}`
        outbound.insertMail({ messageId: id, authorId: user, fromEmail: 'seed@a-corp.example', meetingId: null, bundleId: null, createdAt: at, finishedAt: at, bodyDeletedAt: null })
        expect(outbound.startSend({ id: `seed-${id}`, messageId: id, version: 1, hash: `sha256:${'0'.repeat(64)}`, by: user, startedAt: at })).toBe(true)
        if (i % 3 === 1) outbound.finishSend(`seed-${id}`, sendOutcomeOf({ ok: false, kind: 'not-sent' }), 'x', null, at)
        if (i % 3 === 2) outbound.finishSend(`seed-${id}`, sendOutcomeOf({ ok: true }), null, `gseed${i}`, at)
      }
    }
    let refusedDraft: Json

    beforeAll(async () => {
      clockAt.ms = NOON
      // 佐藤's 299 sends today (any outcome counts: each was an attempt), 5 just before the day began; 田中's 400 today;
      // the same user id's 400 in another company today — only the 299 from 0:00 on are 佐藤's in this company today.
      await seed(CO, 'm-sato', 1, DAY_START) // exactly 0:00 counts
      await seed(CO, 'm-sato', 298, DAY_START + 60_000)
      await seed(CO, 'm-sato', 5, DAY_START - 60_000)
      await seed(CO, 'm-tanaka', 400, NOON - 3600_000)
      await seed(OTHER, 'm-sato', 400, NOON - 3600_000)
    })
    afterAll(() => {
      clockAt.ms = null
      for (const co of [CO, OTHER]) {
        db.prepare("DELETE FROM outbound_sends WHERE company_id = ? AND id LIKE 'seed-%'").run(co)
        db.prepare("DELETE FROM outbound_mails WHERE company_id = ? AND message_id LIKE 'outbound_message-seed%'").run(co)
      }
    })

    it('the 300th send of the day goes; the 301st is refused in plain words with nothing sent; other members, companies and yesterday do not count', async () => {
      const d300 = await draft('300通目')
      const before = sent.length
      const ok300 = await service.send(sato, d300.id, { hash: d300.hash })
      expect(ok300.ok, JSON.stringify(ok300)).toBe(true)
      expect(sent.length).toBe(before + 1)
      refusedDraft = await draft('301通目')
      const r = await service.send(sato, refusedDraft.id, { hash: refusedDraft.hash })
      expect(r.ok).toBe(false)
      expect(r.kind).toBe('rate-limited')
      expect(r.body).toMatchObject({ code: 'DAILY_SEND_LIMIT', limit: 300, sentToday: 300, resetsAt: new Date(DAY_END).toISOString(), retryAfterSeconds: (DAY_END - NOON) / 1000 })
      expect(r.body.error).toBe('今日は 300 回送ろうとしました（届かなかったものも数えます）。1日に送れる回数を超えるため、明日 0:00 からまた送れます。何も送っていません。')
      expect(sent.length).toBe(before + 1)
      expect(sendsOf(refusedDraft.id)).toEqual([])
      expect(stateOf(refusedDraft.id).state).toBe('draft')
      // A second press while a draft's send is still going answers 「送っている途中」, not the limit (the client then reads
      // the draft again instead of saying nothing was sent).
      const pressed = await draft('送っている途中')
      const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
      expect(sqliteCompanyData(db).forCompany(CO).outbound.startSend({ id: 'seed-live', messageId: pressed.id, version: pressed.version, hash: pressed.hash, by: 'm-sato', startedAt: new Date(NOON).toISOString() })).toBe(true)
      expect((await service.send(sato, pressed.id, { hash: pressed.hash })).body?.code).toBe('SEND_IN_PROGRESS')
    })

    it('a Slack reply goes through the same count: refused at the limit, nothing posted', async () => {
      const thread = `C0CAP:${Math.floor(NOON / 1000)}.000300`
      expect(services.inbox.receive(CO, 'm-sato', {
        channel: 'chat', messageId: thread, references: [], threadRef: `slack:${thread}`, sourceRef: `slack:${thread}`,
        occurredAt: new Date(NOON).toISOString(), subject: null, from: { address: 'slack:U0ONE' }, to: [{ address: 'slack-member:m-sato', memberId: 'm-sato' }],
      })).toBe('created')
      const interactionId = (db.prepare('SELECT interaction_id FROM inbox_messages WHERE company_id = ? AND message_id = ?').get(CO, thread) as Json).interaction_id
      const made = await service.create(sato, human, { interactionId, body: '上限の日の返事です。' })
      expect(made.ok, JSON.stringify(made)).toBe(true)
      const before = posted.length
      const r = await service.send(sato, made.value.draft.id, { hash: made.value.draft.hash })
      expect(r.body?.code).toBe('DAILY_SEND_LIMIT')
      expect(posted.length).toBe(before)
      expect(sendsOf(made.value.draft.id)).toEqual([])
    })

    it('opens again when the company day turns (0:00 in Japan), counted from the stored rows', async () => {
      clockAt.ms = DAY_END - 1000
      expect((await service.send(sato, refusedDraft.id, { hash: refusedDraft.hash })).body?.code).toBe('DAILY_SEND_LIMIT')
      clockAt.ms = DAY_END
      const r = await service.send(sato, refusedDraft.id, { hash: refusedDraft.hash })
      expect(r.ok, JSON.stringify(r)).toBe(true)
      expect(sendsOf(refusedDraft.id)).toEqual([{ outcome: 'sent' }])
    })
  })

  it('the normal path sends once to both; a double press sends exactly one mail', async () => {
    const d = await draft('二度押し')
    const before = sent.length
    const at = held('sender')
    const first = service.send(sato, d.id, { hash: d.hash })
    await at.arrived
    const second = await service.send(sato, d.id, { hash: d.hash })
    expect(second.ok, JSON.stringify(second)).toBe(true)
    at.release()
    const late = await first
    expect(late.ok).toBe(false)
    expect(late.body.code).toMatch(/^(SEND_IN_PROGRESS|NOT_DRAFT)$/)
    expect(sent.length).toBe(before + 1)
    expect(mailsTo(CONTACTS[0].email)).toBeGreaterThan(0)
    expect(sent.at(-1)).toContain(CONTACTS[1].email)
    expect(sendsOf(d.id)).toEqual([{ outcome: 'sent' }])
    expect(stateOf(d.id).state).toBe('sent')
  })
})

describe('who reads a sent mail: 案件のメンバー全員 / 当事者だけ（送ったことだけ） / 当事者だけ (outbound-mail.md "Who reads a sent mail")', () => {
  // A members-only meeting of 佐藤, 田中 and 加藤: its mail is placed on that list. 佐藤 sends it To 阿部 (the owner, not on
  // the list: To / CC never opens a place) and CC 田中. So: sender 佐藤, CC member 田中, other reader of the place 加藤,
  // non-reader 阿部.
  let writer: Json
  let satoToken: string, katoToken: string
  let meeting: string, mail: Json, receipt: string, subjectWord: string
  const viewers = { sender: 'm-sato', cc: 'm-tanaka', other: 'm-kato', nonReader: 'm-owner' } as const
  const roleOf = (u: string) => (u === 'm-owner' ? 'owner' : 'member')
  const memberOf = (u: string) => ({ companyId: CO, userId: u, role: roleOf(u) })
  const setLevel = (level: string) => {
    const r = services.mailVisibility.update(owner, { level, confirmWiden: true })
    expect(r.ok, JSON.stringify(r)).toBe(true)
  }
  /** Every road, for one viewer: what each shows of the mail and its 「やりとり」. 'full' | 'stub' | 'none'. */
  async function roads(user: string, token: string | null) {
    const seen = (text: string, id: string) => (!text.includes(id) ? 'none' : text.includes(subjectWord) ? 'full' : 'stub')
    const itemOf = async (id: string) => {
      const r = await person(user, 'GET', `/records/item/${id}`)
      return r.status === 404 ? 'none' : seen(r.text, id)
    }
    const search = await person(user, 'POST', '/records/query', { type: 'outbound_message', text: subjectWord })
    const byType = await person(user, 'POST', '/records/query', { type: 'outbound_message' })
    const count = await person(user, 'POST', '/records/query', { ids: [mail.id, receipt], countOnly: true })
    const history = services.recordEngine.history(memberOf(user), mail.id)
    const historyShown = !history.ok ? 'none' : JSON.stringify(history.value).includes(subjectWord) ? 'full' : 'stub'
    db.prepare('INSERT INTO notifications (company_id, id, user_id, kind, record_id, record_version, action, actor_id, actor_kind, dedupe_key, created_at, read_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, NULL)')
      .run(CO, `n-${user}-${Math.random()}`, user, 'request_done', mail.id, 1, 'send', ts())
    const notices = services.notifications.list(memberOf(user))
    const card = services.contactThreads.view(memberOf(user), receipt)
    const ai = token ? await call({ token, method: 'GET', path: `/api/records-ai/item/${mail.id}` }) : null
    const aiQuery = token ? await call({ token, method: 'POST', path: '/api/records-ai/query', body: { type: 'outbound_message' } }) : null
    return {
      item: await itemOf(mail.id), receipt: await itemOf(receipt),
      search: seen(search.text, mail.id), byType: seen(byType.text, mail.id), count: count.body.data.total,
      history: historyShown,
      notice: notices.ok && JSON.stringify(notices.value).includes(mail.id) ? 'shown' : 'none',
      card: card.ok ? (JSON.stringify(card.value).includes(subjectWord) ? 'full' : 'stub') : 'none',
      ai: ai ? (ai.status === 404 ? 'none' : seen(ai.text, mail.id)) : null,
      aiQuery: aiQuery ? seen(aiQuery.text, mail.id) : null,
    }
  }

  beforeAll(async () => {
    const { createServiceRecordWriter } = await import('../../src/services/record-engine')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
    const { systemClock, randomIds } = await import('../../src/adapters/system')
    writer = createServiceRecordWriter({
      companyData: sqliteCompanyData(db), transactions: sqliteTransactions(db), clock: systemClock, ids: randomIds,
      isMember: () => true, roleOf: () => 'member', notify: () => {},
    })
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('m-m-kato', 'm-kato', CO, 'member', ts(), ts())
    await allow('m-sato', ['mail'])
    await allow('m-kato', ['mail'])
    satoToken = await tokenFor('m-sato')
    katoToken = await tokenFor('m-kato')
    const made = writer.create(CO, {
      type: 'meeting', title: '三人の打ち合わせ', members: ['m-sato', 'm-tanaka', 'm-kato'], state: 'received', fields: { assignee: 'm-sato', external_count: 1 },
      links: {}, actor: { id: 'm-sato', kind: 'human', source: null },
    })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    meeting = made.record.id
    const refs = (await ai(satoToken, 'POST', '/outbound-recipients', { meetingId: meeting })).body.data.recipients as Json[]
    subjectWord = `極秘の値引き${Math.random().toString(36).slice(2, 8)}`
    const created = await ai(satoToken, 'POST', '/outbound', {
      meetingId: meeting, toRefs: [pick(refs, 'member', EMAILS['m-owner']).ref], ccRefs: [pick(refs, 'member', EMAILS['m-tanaka']).ref],
      subject: `${subjectWord}のご案内`, body: '本文です。',
    })
    expect(created.status, created.text).toBe(201)
    mail = created.body.data.draft
    const sent = await person('m-sato', 'POST', `/outbound/${mail.id}/send`, { hash: mail.hash })
    expect(sent.body.data?.outcome, sent.text).toBe('sent')
    receipt = (db.prepare('SELECT receipt_id FROM outbound_mails WHERE company_id = ? AND message_id = ?').get(CO, mail.id) as Json).receipt_id
    expect(receipt).toMatch(/^interaction-/)
  })

  it('B is the default: no row, and a company made before the setting reads B', () => {
    expect(db.prepare('SELECT COUNT(*) AS n FROM mail_visibility_settings WHERE company_id = ?').get(CO)).toEqual({ n: 0 })
    expect(services.mailVisibility.get(owner).value).toEqual({ level: 'parties_notice', updatedAt: null, updatedByName: null })
  })

  it('each level × each viewer on every road: search, item, count, history, notice, contact card, the AI\'s item and query', async () => {
    const full = { item: 'full', receipt: 'full', search: 'full', byType: 'full', count: 2, history: 'full', notice: 'shown', card: 'full' }
    const none = { item: 'none', receipt: 'none', search: 'none', byType: 'none', count: 0, history: 'none', notice: 'none', card: 'none' }
    // 「送ったことだけ」: found and counted (not by its words), opened reduced; no notice or card (they show the subject).
    const stub = { item: 'stub', receipt: 'stub', search: 'none', byType: 'stub', count: 2, history: 'stub', notice: 'none', card: 'none' }
    const expected: Record<string, Record<string, object>> = {
      place: { sender: full, cc: full, other: full, nonReader: none },
      parties_notice: { sender: full, cc: full, other: stub, nonReader: none },
      parties: { sender: full, cc: full, other: none, nonReader: none },
    }
    for (const level of ['parties_notice', 'parties', 'place'] as const) {
      setLevel(level)
      for (const [who, user] of Object.entries(viewers)) {
        const token = user === 'm-sato' ? satoToken : user === 'm-kato' ? katoToken : null
        const got = await roads(user, token)
        const want = expected[level][who] as Record<string, unknown>
        expect({ ...got, ai: undefined, aiQuery: undefined }, `${level} / ${who}`).toEqual({ ...want, ai: undefined, aiQuery: undefined })
        if (token) expect({ ai: got.ai, aiQuery: got.aiQuery }, `${level} / ${who} (AI)`).toEqual({ ai: want.item, aiQuery: want.byType })
      }
    }
  })

  it('a stub says who sent it and when, never the subject, an address or the reason', async () => {
    setLevel('parties_notice')
    const r = await person('m-kato', 'GET', `/records/item/${mail.id}`)
    expect(r.body.data.record).toMatchObject({ reduced: true, title: 'メールを送りました', summary: '', fields: { requested_by: 'm-sato', sent_at: expect.any(String) } })
    for (const hidden of [subjectWord, EMAILS['m-owner'], EMAILS['m-tanaka'], 'payload_hash', 'provider_message_id']) expect(r.text).not.toContain(hidden)
    const rr = await person('m-kato', 'GET', `/records/item/${receipt}`)
    expect(rr.body.data.record).toMatchObject({ reduced: true, title: 'メールを送りました' })
    expect(rr.text).not.toContain('div.example')
    // A field it does not show finds nothing (subject), one it shows does.
    expect((await person('m-kato', 'POST', '/records/query', { type: 'outbound_message', fields: { subject: `${subjectWord}のご案内` } })).body.data.total).toBe(0)
    expect((await person('m-kato', 'POST', '/records/query', { type: 'outbound_message', fields: { requested_by: 'm-sato' } })).text).toContain(mail.id)
  })

  it('the mail\'s own API follows the setting: a party opens the sent mail in full (read-only); others and drafts stay closed', async () => {
    const open = async (user: string) => (await person(user, 'GET', `/outbound/${mail.id}`)).status
    const expected: Record<string, Record<string, number>> = {
      place: { sender: 200, cc: 200, other: 200, nonReader: 404 },
      parties_notice: { sender: 200, cc: 200, other: 404, nonReader: 404 },
      parties: { sender: 200, cc: 200, other: 404, nonReader: 404 },
    }
    for (const level of ['parties_notice', 'parties', 'place'] as const) {
      setLevel(level)
      const got = Object.fromEntries(await Promise.all(Object.entries(viewers).map(async ([who, user]) => [who, await open(user)] as const)))
      expect(got, level).toEqual(expected[level])
    }
    setLevel('parties')
    const cc = await person('m-tanaka', 'GET', `/outbound/${mail.id}`)
    expect(cc.body.data.draft).toMatchObject({ id: mail.id, subject: `${subjectWord}のご案内`, body: '本文です。', state: 'sent' })
    // Not theirs: the view says so, so their AI is never told they sent it (audit 2026-12-17 H01); the sender's says it is.
    expect(cc.body.data.draft.byMe).toBe(false)
    expect((await person('m-sato', 'GET', `/outbound/${mail.id}`)).body.data.draft.byMe).toBe(true)
    // Read-only: no write of a mail that is not theirs.
    expect((await person('m-tanaka', 'PUT', `/outbound/${mail.id}`, { expectedVersion: 1, subject: 'x' })).status).toBe(404)
    expect((await person('m-tanaka', 'POST', `/outbound/${mail.id}/discard`)).status).toBe(404)
    // The AI of a stub reader opens nothing either.
    setLevel('parties_notice')
    expect((await call({ token: katoToken, method: 'GET', path: `/api/records-ai/outbound/${mail.id}` })).status).toBe(404)
    // A draft stays its author's alone, whoever is on its To / CC.
    const other = writer.create(CO, {
      type: 'meeting', title: '別の打ち合わせ', members: ['m-sato', 'm-tanaka', 'm-kato'], state: 'received', fields: { assignee: 'm-sato', external_count: 1 },
      links: {}, actor: { id: 'm-sato', kind: 'human', source: null },
    })
    expect(other.ok, JSON.stringify(other)).toBe(true)
    const refs = (await ai(satoToken, 'POST', '/outbound-recipients', { meetingId: other.record.id })).body.data.recipients as Json[]
    const created = await ai(satoToken, 'POST', '/outbound', { meetingId: other.record.id, toRefs: [pick(refs, 'member', EMAILS['m-tanaka']).ref], subject: '下書き', body: '本文' })
    expect(created.status, created.text).toBe(201)
    const draftId = created.body.data.draft.id as string
    for (const level of ['place', 'parties_notice', 'parties']) {
      setLevel(level)
      expect((await person('m-tanaka', 'GET', `/outbound/${draftId}`)).status, level).toBe(404)
      expect((await person('m-sato', 'GET', `/outbound/${draftId}`)).status, level).toBe(200)
    }
  })

  it('one send per source without a leak: B names who sent it; C stops the second sender with the anonymous sentence only', async () => {
    const send = (user: string, d: Json, extra: Record<string, unknown> = {}) => person(user, 'POST', `/outbound/${d.id}/send`, { hash: d.hash, ...extra })
    const draftOf = async () => {
      const refs = (await ai(katoToken, 'POST', '/outbound-recipients', { meetingId: meeting })).body.data.recipients as Json[]
      const made = await ai(katoToken, 'POST', '/outbound', { meetingId: meeting, toRefs: [pick(refs, 'member', EMAILS['m-sato']).ref], subject: '別のお礼', body: '本文' })
      expect([200, 201], made.text).toContain(made.status)
      return made.body.data as Json
    }
    // 加藤 drafts a second thank-you on the same meeting (made once, then reused).
    const d = await draftOf()
    setLevel('parties_notice')
    const rb = await send('m-kato', d.draft)
    expect([rb.status, rb.body.code], rb.text).toEqual([409, 'ALREADY_SENT_FOR_SOURCE'])
    expect(rb.body.alreadySent).toMatchObject({ messageId: mail.id, by: 'm-sato', byName: '佐藤 健' })

    setLevel('parties')
    const hidden = { messageId: null, by: null, byName: null, at: null, kind: 'meeting', hidden: true, message: 'この会議のお礼メールは、すでにほかのメンバーが送っています（だれが・いつ・何を送ったかは表示できません）' }
    expect((await draftOf()).alreadySent ?? hidden).toEqual(hidden)
    const sentBefore = sentCount()
    const rc = await send('m-kato', d.draft)
    expect([rc.status, rc.body.code]).toEqual([409, 'ALREADY_SENT_FOR_SOURCE'])
    expect(rc.body.alreadySent).toEqual(hidden)
    for (const leak of [mail.id, 'm-sato', '佐藤', subjectWord]) expect(rc.text).not.toContain(leak)
    // A released app (its parser wants a record id) reads no earlier send and shows `error` as is: a refusal in plain
    // words that says nothing went and to update the app — never a crash, never a send.
    expect(rc.body.error).toBe(`${hidden.message}。${ALREADY_SENT_OLD_APP_TEXT}`)
    expect(sentCount()).toBe(sentBefore)
    // A reason still lets it go (not a hard block).
    expect((await send('m-kato', d.draft, { resendReason: '先方に頼まれたため' })).body.data?.outcome).toBe('sent')
  })

  it('a sent mail without its 「やりとり」 tied (before the column, an older build, a crash) is tied again at every startup', async () => {
    const { migrateMailVisibility } = await import('../../src/db')
    const receiptOf = () => (db.prepare('SELECT receipt_id FROM outbound_mails WHERE company_id = ? AND message_id = ?').get(CO, mail.id) as Json).receipt_id
    db.exec('DROP INDEX IF EXISTS idx_outbound_mails_receipt; ALTER TABLE outbound_mails DROP COLUMN receipt_id')
    migrateMailVisibility(db)
    expect(receiptOf()).toBe(receipt)
    // The column already there and the tie lost (a crash between the receipt and its tie, an older build's send): found
    // at the next start too — and until then the receipt is read at its place, so it must be.
    db.prepare('UPDATE outbound_mails SET receipt_id = NULL WHERE company_id = ? AND message_id = ?').run(CO, mail.id)
    expect(migrateMailVisibility(db)).toBe(1)
    expect(receiptOf()).toBe(receipt)
    // A second start changes nothing more; a receipt already another mail's is never taken twice.
    expect(migrateMailVisibility(db)).toBe(0)
    expect((db.prepare('SELECT COUNT(*) AS n FROM outbound_mails WHERE company_id = ? AND receipt_id = ?').get(CO, receipt) as Json).n).toBe(1)
  })

  it('the receipt and its tie are written together: a failed tie leaves no receipt readable at its place', async () => {
    const before = (db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'interaction'").get(CO) as Json).n
    db.exec(`CREATE TEMP TRIGGER fail_receipt_tie BEFORE UPDATE OF receipt_id ON outbound_mails WHEN NEW.receipt_id IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'tie failed'); END`)
    try {
      const refs = (await ai(satoToken, 'POST', '/outbound-recipients', { meetingId: meeting })).body.data.recipients as Json[]
      const made = await ai(satoToken, 'POST', '/outbound', { meetingId: meeting, toRefs: [pick(refs, 'member', EMAILS['m-tanaka']).ref], subject: `${subjectWord} 追伸`, body: '本文' })
      expect([200, 201], made.text).toContain(made.status)
      const d = (made.body.data.draft ?? made.body.data) as Json
      const r = await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: d.hash, resendReason: '追伸のため' })
      expect(r.body.data?.outcome, r.text).toBe('sent')
    } finally {
      db.exec('DROP TRIGGER IF EXISTS temp.fail_receipt_tie')
    }
    expect((db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'interaction'").get(CO) as Json).n).toBe(before)
  })

  describe('what is made from a sent mail, their reply, and 「初めての相手」', () => {
    let rr: string, receipt2: string, ownId: string
    beforeAll(async () => {
      setLevel('parties_notice')
      const refs = (await ai(satoToken, 'POST', '/outbound-recipients', { meetingId: meeting })).body.data.recipients as Json[]
      const made = await ai(satoToken, 'POST', '/outbound', {
        meetingId: meeting, toRefs: [pick(refs, 'member', EMAILS['m-owner']).ref], ccRefs: [pick(refs, 'member', EMAILS['m-tanaka']).ref],
        subject: `${subjectWord}のお返事のお願い`, body: 'ご確認ください。', expectsReply: true,
      })
      expect([200, 201], made.text).toContain(made.status)
      const d = (made.body.data.draft ?? made.body.data) as Json
      const until = new Date(Date.now() + 5 * 24 * 3600_000 + 9 * 3600_000).toISOString().slice(0, 10)
      const r = await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: d.hash, awaitReply: { until }, resendReason: '返事が要るため' })
      expect(r.body.data?.outcome, r.text).toBe('sent')
      receipt2 = (db.prepare('SELECT receipt_id FROM outbound_mails WHERE company_id = ? AND message_id = ?').get(CO, d.id) as Json).receipt_id
      ownId = JSON.parse((db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, receipt2) as Json).fields).message_id
      rr = (db.prepare("SELECT source_id FROM record_links WHERE company_id = ? AND name = 'interaction' AND target_id = ?").get(CO, receipt2) as Json).source_id
      expect(rr).toMatch(/^reply_request-/)
    })
    const shown = async (user: string, id: string) => {
      const r = await person(user, 'GET', `/records/item/${id}`)
      return r.status === 404 ? 'none' : r.text.includes(subjectWord) ? 'full' : 'stub'
    }

    it('its 返事待ち (the sent subject in its title) reads as the mail: in full by the parties, 「送ったメールの返事のお願い」 or nothing for others', async () => {
      const expected: Record<string, Record<string, string>> = {
        place: { sender: 'full', cc: 'full', other: 'full' },
        parties_notice: { sender: 'full', cc: 'full', other: 'stub' },
        parties: { sender: 'full', cc: 'full', other: 'none' },
      }
      for (const level of ['parties_notice', 'parties', 'place'] as const) {
        setLevel(level)
        const got: Record<string, string> = {}
        for (const who of ['sender', 'cc', 'other'] as const) got[who] = await shown(viewers[who], rr)
        expect(got, level).toEqual(expected[level])
        // Listing and searching never give its title to whom the mail is kept from.
        const listed = await person('m-kato', 'POST', '/records/query', { type: 'reply_request' })
        expect(listed.text.includes(subjectWord), level).toBe(level === 'place')
      }
      setLevel('parties_notice')
      const stub = await person('m-kato', 'GET', `/records/item/${rr}`)
      expect(stub.body.data.record).toMatchObject({ reduced: true, title: '送ったメールの返事のお願い', summary: '' })
    })

    it('their reply adding another member: that member reads the reply (received mail is never narrowed by the setting)', async () => {
      setLevel('parties')
      expect(await shown('m-kato', receipt2)).toBe('none')
      const answered = services.inbox.receive(CO, 'm-sato', {
        channel: 'email', messageId: `<answer-${Math.random()}@a-corp.example>`, references: [ownId], sourceRef: 'gmail:answer-vis',
        occurredAt: new Date().toISOString(), subject: `Re: ${subjectWord}のお返事のお願い`, from: { address: GOOGLE_SEED.customerSuzuki },
        to: [{ address: EMAILS['m-sato'] }], cc: [{ address: EMAILS['m-kato'] }],
      })
      expect(answered).toBe('continued')
      for (const level of ['parties', 'parties_notice'] as const) {
        setLevel(level)
        expect(await shown('m-kato', receipt2), level).toBe('full')
        // The other reader of the place it did not reach: still as the setting says.
        expect(await shown('m-owner', receipt2), level).toBe('none')
      }
      // The first mail's 「やりとり」 (no reply to 加藤) stays as the setting says.
      setLevel('parties')
      expect(await shown('m-kato', receipt)).toBe('none')
    })

    it('返事の中身は、それが届いた人だけが読める。届いていない当事者には「送ったこと」まで（#1270 F01）— their reply is its recipients\' alone (F01): a party it did not reach reads at most that it was sent, under every level, its 返事待ち too', async () => {
      // Their reply reaches 佐藤 (its reporter) and 加藤 (its CC); 田中 was on the sent mail's CC only. Its own message, so
      // the test does not lean on the one above (a second reply of the same people changes nothing there).
      const answered = services.inbox.receive(CO, 'm-sato', {
        channel: 'email', messageId: `<answer-${Math.random()}@a-corp.example>`, references: [ownId], sourceRef: 'gmail:answer-f01',
        occurredAt: new Date().toISOString(), subject: `Re: ${subjectWord}のお返事のお願い`, from: { address: GOOGLE_SEED.customerSuzuki },
        to: [{ address: EMAILS['m-sato'] }], cc: [{ address: EMAILS['m-kato'] }],
      })
      expect(answered).toBe('continued')
      for (const level of ['place', 'parties_notice', 'parties'] as const) {
        setLevel(level)
        for (const id of [receipt2, rr]) {
          expect(await shown('m-sato', id), `${level} / sender`).toBe('full')
          expect(await shown('m-kato', id), `${level} / reached`).toBe('full')
          expect(await shown('m-tanaka', id), `${level} / party not reached`).toBe('stub')
        }
        // Listing and searching never give her the reply's words either.
        for (const type of ['interaction', 'reply_request']) {
          const listed = await person('m-tanaka', 'POST', '/records/query', { type })
          expect(listed.text.includes(`${subjectWord}のお返事のお願い`), `${level} / ${type}`).toBe(false)
        }
      }
      // A sent mail with no reply on it is read as before (the parties in full).
      setLevel('parties')
      expect(await shown('m-tanaka', receipt)).toBe('full')
    })

    it('送った人に届いていない返事は、その人には「やりとり」の見出しだけ（#1270 F01）— a reply that did not reach the sender: the 「やりとり」 is a stub for them, their own 返事待ち stays theirs to finish (F01, Codex review)', async () => {
      setLevel('parties_notice')
      const refs = (await ai(satoToken, 'POST', '/outbound-recipients', { meetingId: meeting })).body.data.recipients as Json[]
      const made = await ai(satoToken, 'POST', '/outbound', {
        meetingId: meeting, toRefs: [pick(refs, 'member', EMAILS['m-kato']).ref], subject: `${subjectWord}の再確認`, body: 'ご確認ください。', expectsReply: true,
      })
      expect([200, 201], made.text).toContain(made.status)
      const d = (made.body.data.draft ?? made.body.data) as Json
      const until = new Date(Date.now() + 5 * 24 * 3600_000 + 9 * 3600_000).toISOString().slice(0, 10)
      const r = await person('m-sato', 'POST', `/outbound/${d.id}/send`, { hash: d.hash, awaitReply: { until }, resendReason: '再確認のため' })
      expect(r.body.data?.outcome, r.text).toBe('sent')
      const receipt3 = (db.prepare('SELECT receipt_id FROM outbound_mails WHERE company_id = ? AND message_id = ?').get(CO, d.id) as Json).receipt_id as string
      const own3 = JSON.parse((db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, receipt3) as Json).fields).message_id
      const rr3 = (db.prepare("SELECT source_id FROM record_links WHERE company_id = ? AND name = 'interaction' AND target_id = ?").get(CO, receipt3) as Json).source_id as string
      // Their reply, to 加藤 alone (reported from his mailbox).
      expect(services.inbox.receive(CO, 'm-kato', {
        channel: 'email', messageId: `<answer-${Math.random()}@a-corp.example>`, references: [own3], sourceRef: 'gmail:answer-kato',
        occurredAt: new Date().toISOString(), subject: `Re: ${subjectWord}の再確認`, from: { address: GOOGLE_SEED.customerSuzuki },
        to: [{ address: EMAILS['m-kato'] }],
      })).toBe('continued')
      expect(await shown('m-kato', receipt3)).toBe('full')
      // (Its own linked mail is his in full; the 「やりとり」 itself is reduced.)
      const his = await person('m-sato', 'GET', `/records/item/${receipt3}`)
      expect(his.body.data.record).toMatchObject({ reduced: true, title: 'メールを送りました' })
      expect(await shown('m-sato', rr3)).toBe('full')
      expect(await shown('m-tanaka', rr3)).toBe('stub')
    })

    it('返信が合流しても、受け取っていない人には本文が見えない（#1270 F01）— 田中, a party their reply did not reach: the card, the thread, the inbox and the record answer give her nothing of it, and no log line names it', async () => {
      setLevel('parties_notice')
      // Their reply joins the sent mail's 「やりとり」: it reaches 佐藤 (its reporter) and 加藤 (its CC), not 田中 (on the sent
      // mail's CC only). Its own message, so the test stands alone.
      expect(services.inbox.receive(CO, 'm-sato', {
        channel: 'email', messageId: `<answer-${Math.random()}@a-corp.example>`, references: [ownId], sourceRef: 'gmail:answer-joined',
        occurredAt: new Date().toISOString(), subject: `Re: ${subjectWord}のお返事のお願い`, from: { address: GOOGLE_SEED.customerSuzuki },
        to: [{ address: EMAILS['m-sato'] }], cc: [{ address: EMAILS['m-kato'] }],
      })).toBe('continued')
      const tanaka = memberOf('m-tanaka')
      const logsBefore = logLines.length
      // The 「連絡」 card, the inbox's item and the original thread: the same answer as a record that does not exist.
      expect(services.contactThreads.view(tanaka, receipt2).ok).toBe(false)
      expect(services.contactThreads.view(tanaka, rr).ok).toBe(false)
      const inboxItem = services.inbox.item(tanaka, receipt2)
      expect(inboxItem.ok).toBe(false)
      expect(JSON.stringify(inboxItem)).not.toContain(subjectWord)
      const thread = await services.threads.thread(tanaka, receipt2)
      expect(thread.ok === false && thread.body.code).toBe('THREAD_NOT_FOUND')
      // The record answer is the who-and-when-only row: exactly the allowed keys and fields, nothing of their words.
      const item = await person('m-tanaka', 'GET', `/records/item/${receipt2}`)
      expect(item.status, item.text).toBe(200)
      const shown = item.body.data.record
      expect(shown).toMatchObject({ reduced: true, title: 'メールを送りました', summary: '', path: null })
      expect(Object.keys(shown.fields).every((k: string) => ['requested_by', 'assignee', 'sent_at', 'channel', 'occurred_at'].includes(k)), JSON.stringify(shown.fields)).toBe(true)
      for (const text of [item.text, JSON.stringify(thread), JSON.stringify(services.contactThreads.view(tanaka, receipt2))]) {
        expect(text).not.toContain(subjectWord)
        expect(text).not.toContain(GOOGLE_SEED.customerSuzuki)
      }
      // Nothing of it reached a log line while she asked.
      const logs = logLines.slice(logsBefore).join('\n')
      expect(logs).not.toContain(subjectWord)
      expect(logs).not.toContain(GOOGLE_SEED.customerSuzuki)
      // Who it reached reads the card and finds the thread (the same roads, not a refusal of everything).
      const kato = services.contactThreads.view(memberOf('m-kato'), receipt2)
      expect(kato.ok, JSON.stringify(kato)).toBe(true)
      expect(JSON.stringify(kato)).toContain(subjectWord)
      const katoThread = await services.threads.thread(memberOf('m-kato'), receipt2)
      expect(katoThread.ok, JSON.stringify(katoThread)).toBe(true)
    })

    it('「初めての相手」 counts only the sends the asker reads in full: a hidden send never shows through', async () => {
      // 佐藤's first mail also went to a partner's address (only he and 田中 read it under B / C).
      const v = db.prepare('SELECT version, to_json FROM outbound_mail_versions WHERE company_id = ? AND message_id = ? ORDER BY version DESC LIMIT 1').get(CO, mail.id) as Json
      const to = JSON.parse(v.to_json) as Json[]
      db.prepare('UPDATE outbound_mail_versions SET to_json = ? WHERE company_id = ? AND message_id = ? AND version = ?')
        .run(JSON.stringify([...to, { ...to[0], ref: 'r-hidden', email: 'boss@hidden-partner.example', name: null, source: 'typed' }]), CO, mail.id, v.version)
      try {
        const firstTime = async (user: string, token: string) => {
          const refs = (await ai(token, 'POST', '/outbound-recipients', { meetingId: meeting })).body.data.recipients as Json[]
          const made = await ai(token, 'POST', '/outbound', { meetingId: meeting, toRefs: [pick(refs, 'member', EMAILS['m-tanaka']).ref], subject: '確認', body: '本文' })
          expect([200, 201], made.text).toContain(made.status)
          const d = (made.body.data.draft ?? made.body.data) as Json
          const typed = await person(user, 'POST', `/outbound/${d.id}/recipients`, { email: 'someone@hidden-partner.example' })
          expect(typed.status, typed.text).toBe(200)
          const listed = await person(user, 'GET', `/outbound/${d.id}/recipients`)
          return [typed.body.data.recipient.firstTime, pick(listed.body.data.recipients, 'typed', 'someone@hidden-partner.example').firstTime]
        }
        const expected: Record<string, boolean> = { place: false, parties_notice: true, parties: true }
        for (const level of ['parties', 'parties_notice', 'place'] as const) {
          setLevel(level)
          expect(await firstTime('m-kato', katoToken), `${level} / other`).toEqual([expected[level], expected[level]])
          expect(await firstTime('m-sato', satoToken), `${level} / sender`).toEqual([false, false])
        }
      } finally {
        db.prepare('UPDATE outbound_mail_versions SET to_json = ? WHERE company_id = ? AND message_id = ? AND version = ?').run(v.to_json, CO, mail.id, v.version)
      }
    })
  })

  it('only owners / admins change it; widening needs confirmWiden; every change is in permission_history', () => {
    setLevel('parties')
    expect(services.mailVisibility.update(memberOf('m-sato'), { level: 'place' }).ok).toBe(false)
    const before = db.prepare("SELECT COUNT(*) AS n FROM permission_history WHERE company_id = ? AND action = 'mail-visibility'").get(CO) as Json
    for (const level of ['parties_notice', 'place']) {
      const refused = services.mailVisibility.update(owner, { level })
      expect(refused.ok === false && refused.body.code, level).toBe('MAIL_VISIBILITY_CONFIRM_WIDEN')
      expect(services.mailVisibility.levelOf(CO)).toBe('parties')
    }
    expect(services.mailVisibility.update(owner, { level: 'parties_notice', confirmWiden: true }).ok).toBe(true)
    // Narrowing needs nothing.
    expect(services.mailVisibility.update(owner, { level: 'parties' }).ok).toBe(true)
    const rows = db.prepare("SELECT detail, by_user FROM permission_history WHERE company_id = ? AND action = 'mail-visibility' ORDER BY seq DESC LIMIT 2").all(CO) as Json[]
    expect(rows.map(r => [JSON.parse(r.detail), r.by_user])).toEqual([[{ from: 'parties_notice', to: 'parties' }, 'm-owner'], [{ from: 'parties', to: 'parties_notice' }, 'm-owner']])
    expect((db.prepare("SELECT COUNT(*) AS n FROM permission_history WHERE company_id = ? AND action = 'mail-visibility'").get(CO) as Json).n).toBe(before.n + 2)
  })
})

describe('the one mail of a run drafted again, and the addresses a まとまり without contacts already wrote to', () => {
  // The service on the same database, its outside sources and the run's steps answered here.
  let service: Json
  const sato = { companyId: CO, userId: 'm-sato', role: 'member' }
  const ATTENDEE = { email: 'redraft-attendee@a-corp.example', name: '架空 先方' }
  /** The run's keyed writes, as ai-runs.ts records them (what each answer named). */
  const ops: Array<{ runId: string; kind: string; refKind: string | null; refId: string | null }> = []
  /** 「直す」: a run → the run it corrects, and when it began (prepared-press.ts `chainOf`). */
  const corrects = new Map<string, { of: string; at: string }>()
  const world = {
    oneMail: true,
    contacts: { ok: true, contacts: [] as Array<{ email: string; name: string }>, still: () => true } as Json,
  }
  const aiIn = (runId: string) => ({ kind: 'ai' as const, source: 'claude-code', conversationId: `conv-${runId}`, runId })
  const human = { kind: 'human' as const }
  const sentMails: string[] = []
  /** A meeting of the まとまり of its own (the file's shared one already had its thank-you sent). */
  let ownMeeting: string
  let newMeeting: (title: string) => string

  beforeAll(async () => {
    const { createOutboundMailService } = await import('../../src/services/mail/outbound-mail')
    const { createFixedPayloads } = await import('../../src/services/fixed-payloads')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
    const { createServiceRecordWriter } = await import('../../src/services/record-engine')
    const { systemClock, randomIds } = await import('../../src/adapters/system')
    const { concernedOver } = await import('../helpers/concerned')
    const real = sqliteCompanyData(db)
    const companyData = { ...real, forCompany: (c: string) => ({ ...real.forCompany(c), aiRuns: {
      operations: (runId: string) => ops.filter(o => o.runId === runId),
      byId: (runId: string) => { const c = corrects.get(runId); return { revises: c?.of ?? null, createdAt: c?.at ?? '' } },
    } }) } as Json
    const transactions = sqliteTransactions(db)
    const writer = createServiceRecordWriter({ companyData: real, transactions, clock: systemClock, ids: randomIds, isMember: () => true, roleOf: () => 'member', notify: () => {} })
    service = createOutboundMailService({
      corrections: { sendRefusal: () => null, standsFor: (_co, id) => id, chainOf: (_co, runId) => { const ids = [runId]; for (let c = corrects.get(runId); c; c = corrects.get(c.of)) ids.push(c.of); return ids } },
      dailySendLimit: 300, companyData, concerned: concernedOver(real), transactions, clock: systemClock, ids: randomIds, writer, roleOf: () => 'member',
      payloads: createFixedPayloads({ companyData: real, clock: systemClock }),
      digest: text => createHash('sha256').update(text).digest('hex'),
      digestBytes: (b: Uint8Array) => createHash('sha256').update(b).digest('hex'),
      members: () => [{ userId: 'm-sato', email: EMAILS['m-sato'], name: NAMES['m-sato'] }, { userId: 'm-tanaka', email: EMAILS['m-tanaka'], name: NAMES['m-tanaka'] }],
      meetingAttendees: async () => ({ attendees: [ATTENDEE], still: () => true }),
      bundleContacts: async () => world.contacts,
      oneMailOfRun: async () => world.oneMail,
      mail: {
        senderAccount: async () => ({ ok: true, account: EMAILS['m-sato'] }),
        send: async (co: string, _user: string, mail: MailToSend) => { sentMails.push(Buffer.from(openMailToSend(mail, co).raw, 'base64url').toString('utf8')); return { ok: true, json: { id: `r${sentMails.length}`, threadId: 't' } } },
      },
      companyIds: () => [CO],
    })
    newMeeting = (title: string) => {
      const m = writer.create(CO, { type: 'meeting', title, folder: '営業部', state: 'received', fields: { assignee: 'm-sato' }, links: {}, actor: { id: 'm-sato', kind: 'human', source: null } })
      expect(m.ok, JSON.stringify(m)).toBe(true)
      return (m as Json).record.id as string
    }
    const made = writer.create(CO, {
      type: 'meeting', title: '宛先の候補を確かめる商談', folder: '営業部', state: 'received', fields: { assignee: 'm-sato' },
      links: { bundle: [bundleId] }, actor: { id: 'm-sato', kind: 'human', source: null },
    })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    ownMeeting = (made as Json).record.id
  })

  const drafts = () => (db.prepare('SELECT COUNT(*) AS n FROM outbound_mails WHERE company_id = ?').get(CO) as Json).n as number
  const ref = (offered: Json, email: string, source?: string) => offered.value.recipients.find((r: Json) => r.email === email && (!source || r.source === source))?.ref
  /** The run's AI drafts a mail to a colleague, keyed as the run's write. */
  async function aiDrafts(runId: string, subject: string, body: string, about: Record<string, unknown> = { bundleId }, extra: Record<string, unknown> = {}) {
    const offered = await service.recipients(sato, about)
    const made = await service.create(sato, aiIn(runId), { ...about, toRefs: [ref(offered, EMAILS['m-tanaka'])], subject, body, ...extra })
    if (made.ok) ops.push({ runId, kind: 'mail-draft', refKind: 'outbound', refId: made.value.draft.id })
    return made
  }

  it('drafted again by the same run with other words: its one draft is revised, no second draft', async () => {
    const first = await aiDrafts('run-redraft-1', 'ご提案のご送付', '本文の一つ目です')
    expect(first.ok, JSON.stringify(first)).toBe(true)
    const before = drafts()
    const again = await aiDrafts('run-redraft-1', 'ご提案書のご送付', '本文を書き直しました')
    expect(again.ok, JSON.stringify(again)).toBe(true)
    expect(drafts()).toBe(before)
    expect([again.value.draft.id, again.value.draft.version, again.value.draft.subject, again.value.draft.body]).toEqual([first.value.draft.id, 2, 'ご提案書のご送付', '本文を書き直しました'])
    expect(again.value).toMatchObject({ reused: true })
    expect(again.value.note).toMatch(/前に作った下書きを、今回の内容に直しました/)
  })

  it('同じ回が先に社内あての Slack を下書きしていても、メールは別に作れて、作り直しも1つのまま', async () => {
    const slack = (await aiDrafts('run-slack-then-mail', '後で Slack になる1通', '社内あて')).value.draft
    // As the run's message to a colleague on the same matter stands in its record.
    db.prepare("UPDATE record_state SET fields = json_set(fields, '$.channel', 'slack') WHERE company_id = ? AND record_id = ?").run(CO, slack.id)
    const mail = await aiDrafts('run-slack-then-mail', 'ご提案', '社外あて')
    expect(mail.ok, JSON.stringify(mail)).toBe(true)
    expect(mail.value.draft.id).not.toBe(slack.id)
    expect((await aiDrafts('run-slack-then-mail', 'ご提案', '社外あての直し')).value.draft).toMatchObject({ id: mail.value.draft.id, version: 2 })
  })

  it('a draft the person wrote on is never written over: it is kept as it is, and still no second draft', async () => {
    const first = await aiDrafts('run-redraft-2', '日程のご連絡', 'AI の本文')
    const d = first.value.draft
    const edited = await service.update(sato, human, d.id, { expectedVersion: d.version, body: '本人が直した本文' })
    expect(edited.ok, JSON.stringify(edited)).toBe(true)
    const before = drafts()
    // Refused (with why), so the app attaches nothing to it after.
    const again = await aiDrafts('run-redraft-2', '日程のご連絡', 'AI がもう一度書いた本文')
    expect(drafts()).toBe(before)
    expect(again).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'RUN_DRAFT_KEPT' } })
    expect(again.body.error).toMatch(/本人が直しているので、そのまま残しました/)
    const still = await service.get(sato, d.id)
    expect([still.value.draft.body, still.value.draft.version]).toEqual(['本人が直した本文', 2])
  })

  it('a correction (「直す」) that drafts anew revises the set\'s one mail, and never what the person wrote on it', async () => {
    const d = (await aiDrafts('run-set-1', '日程のご連絡', 'AI の本文')).value.draft
    corrects.set('run-fix-1', { of: 'run-set-1', at: ts() })
    const before = drafts()
    // Said to be about the meeting this time: never a second mail beside the set's.
    expect(await aiDrafts('run-fix-1', '日程のご連絡', '別の下書き', { meetingId: ownMeeting, bundleId })).toMatchObject({ ok: false, body: { code: 'CORRECTION_SAME_MAIL', draftId: d.id } })
    const fixed = await aiDrafts('run-fix-1', '日程のご連絡', '頼まれた所を直した本文')
    expect(fixed.ok, JSON.stringify(fixed)).toBe(true)
    expect([fixed.value.draft.id, fixed.value.draft.body]).toEqual([d.id, '頼まれた所を直した本文'])
    expect((await service.update(sato, human, d.id, { expectedVersion: 2, body: '本人が直した本文' })).ok).toBe(true)
    const kept = await aiDrafts('run-fix-1', '日程のご連絡', 'さらに直した本文')
    expect(kept).toMatchObject({ ok: false, body: { code: 'RUN_DRAFT_KEPT' } })
    expect(kept.body.error).toMatch(/直っていない所として本人に伝えて/)
    expect((await service.get(sato, d.id)).value.draft.body).toBe('本人が直した本文')
    expect(drafts()).toBe(before)
  })

  it('a correction makes no second mail once the set\'s one was sent', async () => {
    const d = (await aiDrafts('run-set-2', '御礼のご連絡', 'AI の本文')).value.draft
    expect(await service.send(sato, d.id, { hash: d.hash })).toMatchObject({ ok: true, value: { outcome: 'sent' } })
    corrects.set('run-fix-2', { of: 'run-set-2', at: ts() })
    const before = drafts()
    expect(await aiDrafts('run-fix-2', '御礼のご連絡', '直した本文')).toMatchObject({ ok: false, body: { code: 'CORRECTION_TOO_LATE' } })
    expect(drafts()).toBe(before)
  })

  /** The run's mail with a proposal PDF on it (version 2). */
  async function withProposal(runId: string) {
    const first = await aiDrafts(runId, '提案書のご送付', '提案書を添付します。')
    expect(first.ok, JSON.stringify(first)).toBe(true)
    const pdf = Buffer.from(`%PDF-1.7\n%提案書 ${runId}\n`)
    const on = service.attach(sato, aiIn(runId), first.value.draft.id, { expectedVersion: first.value.draft.version, name: '提案書.pdf', contentBase64: pdf.toString('base64') })
    expect(on.ok, JSON.stringify(on)).toBe(true)
    return on.value.draft
  }

  it('drafted again by an app that attaches after (filesAfter): its files stay until the app has put this call\'s on', async () => {
    const d = await withProposal('run-redraft-files-after')
    const again = await aiDrafts('run-redraft-files-after', '提案書のご送付', '二つ目', { bundleId }, { filesAfter: true })
    expect(again.ok, JSON.stringify(again)).toBe(true)
    expect([again.value.draft.id, again.value.draft.body, again.value.draft.attachments.map((a: Json) => a.name), again.value.replaceFiles]).toEqual([d.id, '二つ目', ['提案書.pdf'], true])
  })

  it('drafted again by an older app: its files of before come off with the new words, in one version (a document made again is never there twice)', async () => {
    const d = await withProposal('run-redraft-files')
    const again = await aiDrafts('run-redraft-files', '提案書のご送付', '二つ目')
    expect(again.ok, JSON.stringify(again)).toBe(true)
    expect([again.value.draft.id, again.value.draft.body, again.value.draft.attachments ?? [], again.value.draft.version]).toEqual([d.id, '二つ目', [], d.version + 1])
    expect(again.value.note).toMatch(/前に付けたファイルは外した/)
  })

  it('a redraft refused (an unknown recipient, an empty body or subject, too long): nothing changed — the words and the files stay', async () => {
    const d = await withProposal('run-redraft-refused')
    const offered = await service.recipients(sato, { bundleId })
    for (const wrong of [
      { toRefs: [`r${'9'.repeat(24)}`], subject: '提案書のご送付', body: '二つ目' },
      { toRefs: [ref(offered, EMAILS['m-tanaka'])], subject: '提案書のご送付', body: '' },
      { toRefs: [ref(offered, EMAILS['m-tanaka'])], subject: '', body: '二つ目' },
      { toRefs: [ref(offered, EMAILS['m-tanaka'])], subject: '提案書のご送付', body: 'あ'.repeat(200_001) },
    ]) {
      const r = await service.create(sato, aiIn('run-redraft-refused'), { bundleId, ...wrong })
      expect(r.ok, JSON.stringify(wrong).slice(0, 80)).toBe(false)
      const now = (await service.get(sato, d.id)).value.draft
      expect([now.version, now.body, now.attachments.map((a: Json) => a.name)]).toEqual([d.version, '提案書を添付します。', ['提案書.pdf']])
    }
  })

  it('a mail the create only gave back (the meeting\'s thank-you made by another run) is not this run\'s to revise', async () => {
    const m = newMeeting('お礼が先にある会議')
    const theirs = await aiDrafts('run-redraft-other', '本日のお礼', '別の回のお礼', { meetingId: m })
    expect(theirs.ok, JSON.stringify(theirs)).toBe(true)
    const given = await aiDrafts('run-redraft-mine', '本日のお礼', 'この回のお礼', { meetingId: m })
    expect([given.value.draft.id, given.value.reused]).toEqual([theirs.value.draft.id, true])
    const mine = await aiDrafts('run-redraft-mine', 'ご提案のご案内', 'この回の提案', { meetingId: m })
    expect(mine.value.draft.id).not.toBe(theirs.value.draft.id)
    expect((await service.get(sato, theirs.value.draft.id)).value.draft.body).toBe('別の回のお礼')
  })

  it('different mails stay different: a step that sends more than one mail, another run, another subject of the mail, or a draft already sent', async () => {
    // The step does not send exactly one mail: a thank-you and a proposal of one run are two drafts.
    world.oneMail = false
    try {
      const a = await aiDrafts('run-redraft-3', 'お礼', 'お礼の本文')
      const b = await aiDrafts('run-redraft-3', 'ご提案', '提案の本文')
      expect(b.value.draft.id).not.toBe(a.value.draft.id)
    } finally { world.oneMail = true }
    // Another run's draft is never this run's.
    const other = await aiDrafts('run-redraft-4a', '別の回', '本文')
    const mine = await aiDrafts('run-redraft-4b', '別の回', '本文')
    expect(mine.value.draft.id).not.toBe(other.value.draft.id)
    // The same run about something else (a meeting, not the まとまり): its own mail.
    const onBundle = await aiDrafts('run-redraft-5', 'まとまりのメール', '本文')
    const onMeeting = await aiDrafts('run-redraft-5', '会議のメール', '本文', { meetingId })
    expect(onMeeting.value.draft.id).not.toBe(onBundle.value.draft.id)
    // A draft only revised by the run (the reading's thank-you) is not the run's to take.
    const thanks = await service.create(sato, human, { bundleId, toRefs: [ref(await service.recipients(sato, { bundleId }), EMAILS['m-tanaka'])], subject: '別の回のお礼', body: '本文' })
    ops.push({ runId: 'run-redraft-6', kind: 'mail-draft-version', refKind: 'outbound', refId: thanks.value.draft.id })
    const proposal = await aiDrafts('run-redraft-6', 'ご提案', '本文')
    expect(proposal.value.draft.id).not.toBe(thanks.value.draft.id)
    // Sent already: a new draft (never a sent mail written again).
    const went = await aiDrafts('run-redraft-7', '送ったメール', '本文')
    expect((await service.send(sato, went.value.draft.id, { hash: went.value.draft.hash })).ok).toBe(true)
    const next = await aiDrafts('run-redraft-7', '送ったメール', '本文その2')
    expect(next.value.draft.id).not.toBe(went.value.draft.id)
  })

  it('a まとまり with no contact offers the meeting attendees the member already wrote to — not counted as the meeting\'s thank-you', async () => {
    const onBundle = async () => (await service.recipients(sato, { bundleId })).value.recipients.filter((r: Json) => r.email === ATTENDEE.email).map((r: Json) => r.source)
    // Nothing sent to them yet: not offered.
    expect(await onBundle()).toEqual([])
    // The thank-you of the まとまり's meeting, sent to the attendee.
    const offered = await service.recipients(sato, { meetingId: ownMeeting })
    const thanks = await service.create(sato, human, { meetingId: ownMeeting, toRefs: [ref(offered, ATTENDEE.email, 'calendar')], subject: '本日のお礼（宛先の候補）', body: '本日はありがとうございました。' })
    expect(thanks.ok, JSON.stringify(thanks)).toBe(true)
    expect(await onBundle()).toEqual([])
    expect((await service.send(sato, thanks.value.draft.id, { hash: thanks.value.draft.hash })).value.outcome).toBe('sent')
    expect(await onBundle()).toEqual(['calendar'])
    // Tied to no outside record: offered too. Contacts there, or unreadable: not.
    world.contacts = { ok: false, reason: 'not-linked' }
    expect(await onBundle()).toEqual(['calendar'])
    world.contacts = { ok: false, reason: 'error' }
    expect(await onBundle()).toEqual([])
    world.contacts = { ok: true, contacts: [{ email: 'contact@a-corp.example', name: '連絡先' }], still: () => true }
    expect(await onBundle()).toEqual([])
    world.contacts = { ok: true, contacts: [], still: () => true }
    // A mail to them about the まとまり names no meeting: the thank-you's one-send guard neither stops nor counts it.
    const r = await service.recipients(sato, { bundleId })
    const proposal = await service.create(sato, human, { bundleId, toRefs: [ref(r, ATTENDEE.email)], subject: 'ご提案書のご送付', body: '提案書をお送りします。' })
    expect(proposal.ok, JSON.stringify(proposal)).toBe(true)
    expect([proposal.value.draft.meetingId, proposal.value.alreadySent]).toEqual([null, undefined])
    // And it goes: the send reads the contacts again to offer them (its own check of whom it may send to).
    expect((await service.send(sato, proposal.value.draft.id, { hash: proposal.value.draft.hash })).value?.outcome).toBe('sent')
    expect(sentMails.at(-1)).toContain(ATTENDEE.email)
    // A second thank-you of the meeting is still told the first went.
    const again = await service.create(sato, human, { meetingId: ownMeeting, toRefs: [ref(offered, ATTENDEE.email, 'calendar')], subject: 'もう一度のお礼', body: '本日はありがとうございました。' })
    expect(again.value.alreadySent).toBeDefined()
  })
})

describe('「議事録を確認する」 finished by the meeting\'s thank-you sent (owner decision 2026-12-24)', () => {
  let service: Json
  let writer: Json
  const sato = { companyId: CO, userId: 'm-sato', role: 'member' }
  const tanaka = { companyId: CO, userId: 'm-tanaka', role: 'member' }
  const human = { kind: 'human' as const }
  const ATTENDEE = { email: 'review-attendee@a-corp.example', name: '架空 先方' }
  const world = { awaited: false as boolean | undefined }

  beforeAll(async () => {
    const { createOutboundMailService } = await import('../../src/services/mail/outbound-mail')
    const { createFixedPayloads } = await import('../../src/services/fixed-payloads')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
    const { createServiceRecordWriter } = await import('../../src/services/record-engine')
    const { systemClock, randomIds } = await import('../../src/adapters/system')
    const { concernedOver } = await import('../helpers/concerned')
    const companyData = sqliteCompanyData(db)
    const transactions = sqliteTransactions(db)
    writer = createServiceRecordWriter({ companyData, transactions, clock: systemClock, ids: randomIds, isMember: () => true, roleOf: () => 'member', notify: () => {} })
    service = createOutboundMailService({
      corrections: { sendRefusal: () => null, standsFor: (_co, id) => id, chainOf: (_co, runId) => [runId] },
      dailySendLimit: 300, companyData, concerned: concernedOver(companyData), transactions, clock: systemClock, ids: randomIds, writer, roleOf: () => 'member',
      payloads: createFixedPayloads({ companyData, clock: systemClock }),
      digest: text => createHash('sha256').update(text).digest('hex'),
      members: () => [{ userId: 'm-sato', email: EMAILS['m-sato'], name: NAMES['m-sato'] }, { userId: 'm-tanaka', email: EMAILS['m-tanaka'], name: NAMES['m-tanaka'] }],
      meetingAttendees: async () => ({ attendees: [ATTENDEE], still: () => true }),
      bundleContacts: async () => ({ ok: true, contacts: [], still: () => true }),
      reviewDoneAwaited: world.awaited === undefined ? undefined : () => world.awaited === true,
      mail: {
        senderAccount: async (_co: string, user: string) => ({ ok: true, account: EMAILS[user] }),
        send: async () => ({ ok: true, json: { id: `rv${Math.random()}`, threadId: 't' } }),
      },
      companyIds: () => [CO],
    })
  })

  const by = { id: 'm-sato', kind: 'human' as const, source: null }
  function meetingWithReview(title: string): { meeting: string; review: string } {
    const m = writer.create(CO, { type: 'meeting', title, folder: '営業部', state: 'received', fields: { assignee: 'm-sato' }, links: {}, actor: by })
    expect(m.ok, JSON.stringify(m)).toBe(true)
    const r = writer.create(CO, {
      type: 'task', title: `議事録を確認する：${title}`, folder: '営業部', fields: { assignee: 'm-sato', requested_by: 'm-sato', task_kind: 'minutes_review' },
      links: { meeting: [m.record.id] }, actor: { id: 'acb:minutes', kind: 'external', source: 'ACB の議事録の受付' },
    })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    return { meeting: m.record.id, review: r.record.id }
  }
  /** The member writes the meeting's thank-you to `whom` (the attendee, or a colleague) and sends it. */
  async function thanks(who: Json, meetingId: string, whom: 'outside' | 'colleague') {
    const offered = (await service.recipients(who, { meetingId })).value.recipients as Json[]
    const ref = whom === 'outside' ? offered.find(r => r.email === ATTENDEE.email).ref : offered.find(r => r.source === 'member' && r.email !== EMAILS[who.userId]).ref
    const made = await service.create(who, human, { meetingId, toRefs: [ref], subject: `本日のお礼 ${Math.random()}`, body: '本日はありがとうございました。' })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    const sent = await service.send(who, made.value.draft.id, { hash: made.value.draft.hash })
    expect(sent.value?.outcome, JSON.stringify(sent)).toBe('sent')
  }

  it('sent to the attendee with no 案 left: done by the app, and 「やり直す」 brings it back (the person can still finish it)', async () => {
    const { meeting, review } = meetingWithReview('案の無い会議')
    await thanks(sato, meeting, 'outside')
    expect(stateOf(review).state).toBe('done')
    expect(services.recordEngine.history(owner, review).value.entries.at(-1)).toMatchObject({ action: 'complete', actorId: 'acb:mail-sent', note: 'この会議のお礼を送り、案も残っていないので、確認も終わりにしました' })
    const back = await services.recordEngine.act(sato, human, review, 'reopen', { expectedVersion: stateOf(review).version })
    expect(back.ok, JSON.stringify(back)).toBe(true)
    expect((await services.recordEngine.act(sato, human, review, 'complete', { expectedVersion: stateOf(review).version })).ok).toBe(true)
  })

  /** A 案 of the meeting, as the reading's AI leaves its homework. */
  function proposalOf(meetingId: string, title: string): string {
    const p = writer.create(CO, { type: 'task', title, folder: '営業部', fields: { assignee: 'm-sato', requested_by: 'm-sato' }, links: { meeting: [meetingId] }, actor: by })
    expect(p.ok, JSON.stringify(p)).toBe(true)
    db.prepare("UPDATE record_state SET state = 'proposed' WHERE company_id = ? AND record_id = ?").run(CO, p.record.id)
    return p.record.id
  }
  const decide = async (id: string, action: 'adopt' | 'dismiss') => {
    const r = await services.recordEngine.act(sato, human, id, action, { expectedVersion: stateOf(id).version })
    expect(r.ok, JSON.stringify(r)).toBe(true)
  }

  it('the 案 decided after the thank-you: done with the last one, added or put away — not before the thank-you, nor again once brought back', async () => {
    for (const last of ['adopt', 'dismiss'] as const) {
      const { meeting, review } = meetingWithReview(`案が後から決まる会議 ${last}`)
      const [first, second] = [proposalOf(meeting, '資料を送る'), proposalOf(meeting, '日程を決める')]
      await thanks(sato, meeting, 'outside')
      await decide(first, 'adopt')
      expect(stateOf(review).state).toBe('todo')
      await decide(second, last)
      expect(stateOf(review).state).toBe('done')
      expect(services.recordEngine.history(owner, review).value.entries.at(-1)).toMatchObject({ action: 'complete', actorId: 'acb:mail-sent' })
      // Brought back by its person: theirs from now on, whatever is decided next.
      expect((await services.recordEngine.act(sato, human, review, 'reopen', { expectedVersion: stateOf(review).version })).ok).toBe(true)
      const another = proposalOf(meeting, 'もう1つの宿題')
      await decide(another, 'dismiss')
      expect(stateOf(review).state).not.toBe('done')
    }
    // No thank-you sent (or only among members): the last 案 decided finishes nothing.
    const quiet = meetingWithReview('お礼を送っていない会議')
    await decide(proposalOf(quiet.meeting, '資料を送る'), 'adopt')
    const internal = meetingWithReview('社内だけに送り、案が後から決まる会議')
    const theirs = proposalOf(internal.meeting, '資料を送る')
    await thanks(sato, internal.meeting, 'colleague')
    await decide(theirs, 'adopt')
    expect([stateOf(quiet.review).state, stateOf(internal.review).state]).toEqual(['todo', 'todo'])
  })

  it('kept for its person: a 案 left, a colleague sent it, a mail among members only, or a job of theirs waiting for them to finish it', async () => {
    const withProposal = meetingWithReview('案が残る会議')
    // As the reading's AI leaves its homework: a 案 of the meeting.
    const proposal = writer.create(CO, { type: 'task', title: '資料を送る', folder: '営業部', fields: { assignee: 'm-sato' }, links: { meeting: [withProposal.meeting] }, actor: by })
    expect(proposal.ok, JSON.stringify(proposal)).toBe(true)
    db.prepare("UPDATE record_state SET state = 'proposed' WHERE company_id = ? AND record_id = ?").run(CO, proposal.record.id)
    await thanks(sato, withProposal.meeting, 'outside')
    const byColleague = meetingWithReview('同僚が送る会議')
    await thanks(tanaka, byColleague.meeting, 'outside')
    const internal = meetingWithReview('社内だけに送った会議')
    await thanks(sato, internal.meeting, 'colleague')
    world.awaited = true
    try {
      const awaited = meetingWithReview('自動の仕事が待つ会議')
      await thanks(sato, awaited.meeting, 'outside')
      expect(stateOf(awaited.review).state).toBe('todo')
    } finally { world.awaited = false }
    expect([stateOf(withProposal.review).state, stateOf(byColleague.review).state, stateOf(internal.review).state]).toEqual(['todo', 'todo', 'todo'])
  })
})

describe('a person\'s words stay theirs: a run gives files, never writes over them', () => {
  let service: Json
  const sato = { companyId: CO, userId: 'm-sato', role: 'member' }
  const human = { kind: 'human' as const }
  const run = { kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-words-run', runId: 'run-words' }
  const consultation = { kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-words', runId: null }

  beforeAll(async () => {
    const { createOutboundMailService } = await import('../../src/services/mail/outbound-mail')
    const { createFixedPayloads } = await import('../../src/services/fixed-payloads')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
    const { createServiceRecordWriter } = await import('../../src/services/record-engine')
    const { systemClock, randomIds } = await import('../../src/adapters/system')
    const { concernedOver } = await import('../helpers/concerned')
    const companyData = sqliteCompanyData(db)
    const transactions = sqliteTransactions(db)
    const writer = createServiceRecordWriter({ companyData, transactions, clock: systemClock, ids: randomIds, isMember: () => true, roleOf: () => 'member', notify: () => {} })
    service = createOutboundMailService({
      dailySendLimit: 300, companyData, concerned: concernedOver(companyData), transactions, clock: systemClock, ids: randomIds, writer, roleOf: () => 'member',
      payloads: createFixedPayloads({ companyData, clock: systemClock }),
      digest: text => createHash('sha256').update(text).digest('hex'),
      digestBytes: (b: Uint8Array) => createHash('sha256').update(b).digest('hex'),
      members: () => [{ userId: 'm-sato', email: EMAILS['m-sato'], name: NAMES['m-sato'] }, { userId: 'm-tanaka', email: EMAILS['m-tanaka'], name: NAMES['m-tanaka'] }],
      meetingAttendees: async () => null,
      bundleContacts: async () => ({ ok: true, contacts: [], still: () => true }),
      mail: { senderAccount: async () => ({ ok: true, account: EMAILS['m-sato'] }), send: async () => ({ ok: true, json: { id: 'w1', threadId: 't' } }) },
      companyIds: () => [CO],
    })
  })

  it('a person edits → a run attaches only → the run rewrites: refused, the words kept; the person\'s AI in a consultation may', async () => {
    const offered = (await service.recipients(sato, { bundleId })).value.recipients as Json[]
    const tanaka = offered.find(r => r.source === 'member' && r.email === EMAILS['m-tanaka']).ref
    const made = await service.create(sato, run, { bundleId, toRefs: [tanaka], subject: 'ご提案のご送付', body: 'AI の本文' })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    const id = made.value.draft.id
    expect(made.value.draft.wordsBy).toBe('ai')
    // While the words are the AI's, the run may rewrite them.
    const own = await service.update(sato, run, id, { expectedVersion: 1, body: 'AI がもう一度書いた本文' })
    expect(own.ok, JSON.stringify(own)).toBe(true)
    const edited = await service.update(sato, human, id, { expectedVersion: 2, body: '本人が直した本文' })
    expect(edited.value.draft).toMatchObject({ lastChangedBy: 'human', wordsBy: 'human' })
    // The run attaches the proposal: the latest version is the AI's, its words still the person's.
    const pdf = Buffer.from('%PDF-1.7\n%提案書\n')
    const on = service.attach(sato, run, id, { expectedVersion: 3, name: '提案書.pdf', contentBase64: pdf.toString('base64') })
    expect(on.ok, JSON.stringify(on)).toBe(true)
    expect(on.value.draft).toMatchObject({ lastChangedBy: 'ai', wordsBy: 'human' })
    // Run again: its rewrite of the body, the subject or the recipients is refused, and nothing is written.
    for (const change of [{ body: 'AI が書き直した本文' }, { subject: '別の件名' }, { ccRefs: [tanaka] }]) {
      const again = await service.update(sato, run, id, { expectedVersion: 4, ...change })
      expect(again, JSON.stringify(change)).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'PERSON_WORDS_KEPT' } })
      expect(again.body.error).toMatch(/今回のファイルも付けていません.*添付と調べたことだけで/)
    }
    expect((await service.get(sato, id)).value.draft).toMatchObject({ version: 4, body: '本人が直した本文', subject: 'ご提案のご送付' })
    // The same words given again (the card's way) change nothing of theirs: not refused.
    expect((await service.update(sato, run, id, { expectedVersion: 4, body: '本人が直した本文' })).ok).toBe(true)
    // The person asked their AI to change it: written.
    const asked = await service.update(sato, consultation, id, { expectedVersion: 5, body: '相談で AI が直した本文' })
    expect(asked.ok, JSON.stringify(asked)).toBe(true)
    expect(asked.value.draft.wordsBy).toBe('ai')
  })
})
