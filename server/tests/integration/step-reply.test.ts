/**
 * A business plugin's step started by the answer to a mail (`when: { mail_reply }`), from the mail a person sends in ACB to
 * the run on their PC — the composition's own wiring and the fake Google, with two businesses that have nothing in common (a
 * visit's day, the papers missing from an entry): what differs is the declaration in their fixture folders, no code.
 *
 * Guards (each mutation-checked):
 * - it starts for the answer to a mail the record's assignee sent from ACB about that record, in their own mailbox, from one
 *   it went to — not for another mail of theirs, one from someone else, an automatic one, or a mail about another thing;
 * - once per answer, however often the mailbox is read; not once the person answered or took it up themselves;
 * - its run reads that one answer and the mail it answers, now, from its reader's mailbox, and nothing once it no longer holds;
 * - its draft is the reply to that answer, to those the first mail went to; it sends nothing;
 * - the member's own AI leaves the answer alone only while the step may really begin; with a draft made it is the person's
 *   turn, with none it is an ordinary message again;
 * - nobody but its sender hears of it, and nothing of what it says is stored or logged.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cpSync, readdirSync } from 'fs'
import { join } from 'path'
import type { FakeGoogle } from '../fakes/google/fake-google'
import { GOOGLE_SEED } from '../fakes/google/seed'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { ASKED, stepAsks } from '../helpers/step-asks'
import { startPracticeGoogle } from '../helpers/practice-google'
import { addCompany } from '../helpers/company-rows'
import { MAIL_REPLY_APP_VERSION } from '../../../shared/core/triggers'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })
const EMAILS: Record<string, string> = { 'sr-owner': 'owner@div.example', 'sr-sato': GOOGLE_SEED.member, 'sr-tanaka': GOOGLE_SEED.colleague }
const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', async () => (await import('../helpers/fake-auth')).fakeAuth(currentUser, id => EMAILS[id] ? { email: EMAILS[id], name: id } : undefined))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'sr-co'
const FIXTURES = join(__dirname, '../fixtures/plugins-replies')
const PUBLIC = 'http://localhost:13001'
const CLIENT_ID = '123456789012-fakeclient.apps.googleusercontent.com'
const SECRET = 'fake-google-secret-NOT-REAL-co-0123456789'
const owner = { companyId: CO, userId: 'sr-owner', role: 'owner' }
const sato = { companyId: CO, userId: 'sr-sato', role: 'member' }
const tanaka = { companyId: CO, userId: 'sr-tanaka', role: 'member' }
const CUSTOMER = 'customer@outside.example'
const HOUR = 3_600_000
const START = Date.UTC(2026, 11, 1, 1, 0, 0)
const WORDS = '来週の水曜なら大丈夫です'

const VISIT = { plugin: 'reply-visits', step: 'read_day', type: 'visit', write: 'note_day', args: { wished_on: '2026-12-16' }, over: 'fix' }
const ENTRY = { plugin: 'reply-entries', step: 'answer', type: 'entry', write: 'note_missing', args: { missing: 'letter' }, over: 'accept' }
type Case = { plugin: string; step: string; type: string; write: string; args: Json; over: string }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any, db: any, app: any
let google: FakeGoogle, stopGoogle: () => Promise<void>
let n = 0
/** Runs once, while the fake answers the next read of a whole mail. */
let whileRead: (() => void) | null = null
let otherMail = false
const logged: string[] = []
const ts = () => new Date().toISOString()
const later = (ms = 60_000) => vi.setSystemTime(Date.now() + ms)
async function call(user: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  currentUser.id = user
  const res = await app.request(`${PUBLIC}${path}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const co = (path: string) => `/api/companies/${CO}${path}`
async function good(user: string, method: string, path: string, body?: unknown): Promise<Json> {
  const r = await call(user, method, co(path), body)
  expect(r.status, `${method} ${path} ${JSON.stringify(r.body)}`).toBeLessThan(300)
  return r.body.data
}
const versionOf = (id: string) => (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).version as number
const stateOf = (id: string) => (db.prepare('SELECT state FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).state as string
const fieldsOf = (id: string) => JSON.parse((db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).fields) as Json
/** `alone`: as a step that begins by itself opens one — its person's, nobody else's to read. */
const recordOf = async (type: string, assignee: string | null = sato.userId, alone = false) => {
  const r = await services.recordEngine.create(alone ? sato : owner, { kind: 'human' }, { type, title: `見本 ${++n}`, fields: { ...(assignee ? { assignee } : {}) } }, alone ? { alone: true } : undefined)
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return r.value.record.id as string
}
/** The person writes to the customer about the record in ACB and sends it. Answers the number the mail went out with. */
async function mailed(recordId: string, to = [CUSTOMER], awaited = false): Promise<{ id: string; number: string }> {
  later()
  const colleague = (await good(sato.userId, 'POST', '/outbound-recipients', { bundleId: recordId })).recipients.find((r: Json) => r.email === EMAILS['sr-tanaka'])
  const draft = (await good(sato.userId, 'POST', '/outbound', { bundleId: recordId, toRefs: [colleague.ref], subject: `お伺い ${++n}`, body: 'ご都合はいかがでしょうか' })).draft
  const refs: string[] = []
  for (const email of to) refs.push((await good(sato.userId, 'POST', `/outbound/${draft.id}/recipients`, { email })).recipient.ref)
  const ready = (await good(sato.userId, 'PUT', `/outbound/${draft.id}`, { expectedVersion: draft.version, toRefs: refs })).draft
  expect(ready.answerRead).toBe(true)
  const sent = await good(sato.userId, 'POST', `/outbound/${draft.id}/send`, { hash: ready.hash, ...(awaited ? { awaitReply: { until: ready.awaitReply.defaultUntil } } : {}) })
  expect(sent.outcome).toBe('sent')
  const raw = google.sent.at(-1)!.raw
  return { id: draft.id, number: /^Message-ID:\s*(<[^>]+>)/im.exec(raw)![1] }
}
const poll = (ms = 5 * 60_000) => { later(ms); return services.serverClock.runOnce() }
/** A mail in Sato's mailbox, read in by the clock. */
async function comes(references: string[], more: Json = {}): Promise<string> {
  later()
  const id = `srmail${String(++n).padStart(4, '0')}`
  google.deliver({
    id, threadId: more.threadId ?? `srthread${n}`, account: more.account ?? GOOGLE_SEED.member, labelIds: more.labelIds ?? ['INBOX'], receivedAt: more.receivedAt ?? ts(),
    headers: {
      From: `"架空 客" <${more.from ?? CUSTOMER}>`, To: more.to ?? more.account ?? GOOGLE_SEED.member, Subject: 'Re: お伺い', 'Message-ID': `<${id}@outside.example>`,
      ...(references.length > 0 ? { 'In-Reply-To': references.at(-1)!, References: references.join(' ') } : {}), ...(more.headers ?? {}),
    },
    text: more.text ?? WORDS,
  })
  await poll(more.readAfter)
  return id
}
/** Those of this test: an earlier one's stay, so that its mail read again starts nothing here. */
let before = 0
const rows = () => db.prepare('SELECT * FROM step_arrivals WHERE company_id = ? AND rowid > ? ORDER BY rowid').all(CO, before) as Json[]
const waits = () => rows().map(r => [r.record_id, r.state, r.reason])
const repliesOf = async (user = sato.userId) => (await good(user, 'GET', '/me/plugin-step-turns')).replies as Json[]
const messageOf = (mailId: string) => (db.prepare('SELECT interaction_id FROM inbox_messages WHERE company_id = ? AND source_ref = ?').get(CO, `gmail:${mailId}`) as Json)?.interaction_id as string
/** Whether the member's own AI may take the message up now. */
const theirAi = async (interactionId: string) => (await call(sato.userId, 'POST', co('/ai-run-claims'), { recordId: interactionId, step: 'inbox-triage', deviceId: 'device-sr-0002', conversationId: `conv-own-${++n}` })).status
const appIs = (version: string, user = sato.userId) => db.prepare(`INSERT INTO client_activity (user_id, company_id, client_version, last_seen_at, updated_at) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT DO UPDATE SET client_version = excluded.client_version`).run(user, CO, version, ts(), ts())
async function begin(id = rows().at(-1)!.id as string) {
  const claimed = await call(sato.userId, 'POST', co('/step-arrival-claims'), { arrivalId: id, deviceId: 'device-sr-0001', conversationId: `conv-sr-${id}` })
  expect(claimed.status, JSON.stringify(claimed.body)).toBe(201)
  const run = claimed.body.data.run
  const token = await good(sato.userId, 'POST', '/me/record-tokens', { conversationId: `conv-sr-${id}`, agent: 'claude-code', scope: 'act', run: { id: run.id, generation: run.generation } })
  const ai = (method: string, path: string, body?: unknown) => call('nobody', method, `/api/records-ai${path}`, body, { Authorization: `Bearer ${token.token}`, 'Idempotency-Key': `sr-${++n}` })
  return { run, ai, finish: (outcome: Json = { outcome: 'done' }) => call(sato.userId, 'POST', co(`/ai-runs/${run.id}/finish`), { generation: run.generation, ...outcome }) }
}
/** A record, the mail about it, and the answer that came. */
async function answeredOnce(x: Case, more: Json = {}) {
  const record = await recordOf(x.type)
  const mail = await mailed(record)
  const came = await comes([mail.number], more)
  return { record, mail, came, message: messageOf(came) }
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: START })
  const shelfDir = makeTempDir('acb-sr-shelf-')
  for (const id of readdirSync(FIXTURES)) cpSync(join(FIXTURES, id), join(shelfDir, `${id}@1.0.0`), { recursive: true })
  ;({ google, stop: stopGoogle } = await startPracticeGoogle({ publicUrl: PUBLIC, clients: [{ clientId: CLIENT_ID, clientSecret: SECRET }], env: { PLUGINS_DIR: shelfDir }, fake: { now: () => Date.now() } as Json,
    around: async (req, answer) => { const r = await answer(); if (whileRead && /\/(messages|threads)\/[^/?]+/.test(req.url)) { whileRead(); whileRead = null } return otherMail && /\/messages\//.test(req.url) ? new Response((await r.text()).replaceAll('<srmail', '<other'), r) : r } }))
  for (const level of ['log', 'warn', 'error', 'info'] as const) vi.spyOn(console, level).mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(' ')) })
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  app = (await import('../../src/app')).app
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded.length, JSON.stringify(loaded.refused)).toBe(2)
  addCompany(db, CO, { 'sr-owner': 'owner', 'sr-sato': 'member', 'sr-tanaka': 'member' })
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  ensureCompanyScope(db, CO)
  expect(services.records.updateSettings(owner, { enabled: true }).ok).toBe(true)
  await good(owner.userId, 'PUT', '/google/client', { clientId: CLIENT_ID, clientSecret: SECRET, domain: GOOGLE_SEED.internalDomain })
  for (const feature of ['inbox', 'mail']) await good(owner.userId, 'PUT', '/google/features', { feature, on: true })
  for (const m of [sato, tanaka]) {
    google.signIn({ email: EMAILS[m.userId] })
    const { authorizeUrl } = await good(m.userId, 'POST', '/me/google/connect', { features: ['inbox', 'mail'] })
    const res = await fetch(authorizeUrl, { redirect: 'manual' })
    expect((await app.request(`${PUBLIC}/api/oauth/google/callback${new URL(res.headers.get('location')!).search}`)).status).toBeLessThan(400)
  }
  for (const id of readdirSync(FIXTURES)) {
    const put = await services.plugins.install(owner, id, { version: '1.0.0', keyId: null })
    expect(put.ok, JSON.stringify(put)).toBe(true)
    expect((await services.plugins.setEnabled(owner, id, { enabled: true })).ok).toBe(true)
  }
  await poll()
})
let day = 0
beforeEach(() => {
  vi.setSystemTime(START + ++day * 24 * HOUR)
  before = (db.prepare('SELECT COALESCE(MAX(rowid), 0) AS n FROM step_arrivals').get() as Json).n
  appIs(MAIL_REPLY_APP_VERSION)
})
afterEach(() => { currentUser.id = null })
afterAll(async () => { vi.useRealTimers(); vi.restoreAllMocks(); await stopGoogle() })

describe('when it starts', () => {
  for (const x of [VISIT, ENTRY] as Case[]) {
    it(`${x.plugin}: the answer to the assignee's mail, for them alone, once; what it says is written on the record`, async () => {
      const { record, message } = await answeredOnce(x)
      expect(waits()).toEqual([[record, 'waiting', null]])
      await poll()
      const answer = await good(sato.userId, 'GET', '/me/plugin-step-turns')
      // Under a key of its own: an app that knows only the others is given nothing.
      expect([rows().length, answer.arrivals, answer.settled, answer.replies.map((t: Json) => [t.recordId, t.pluginId, t.step]), await repliesOf(tanaka.userId)]).toEqual([1, [], [], [[record, x.plugin, x.step]], []])
      const b = await begin()
      const read = await b.ai('GET', '/arrival')
      expect(read.body.data, JSON.stringify(read.body)).toMatchObject({ recordId: record, sent: { text: 'ご都合はいかがでしょうか' }, reply: { from: '架空 客', text: WORDS, truncated: false }, made: [] })
      const wrote = await b.ai('POST', `/item/${record}/actions/${x.write}`, { expectedVersion: versionOf(record), args: x.args })
      expect(wrote.status, JSON.stringify(wrote.body)).toBe(200)
      expect((await b.finish()).status).toBe(200)
      expect([fieldsOf(record), waits(), await repliesOf()]).toMatchObject([x.args, [[record, 'done', null]], []])
      // No draft was made: it is an ordinary message of theirs again.
      expect([stateOf(message), await theirAi(message)]).toEqual(['received', 201])
    })
  }
})

describe('a mail service that gives what was sent a number of its own', () => {
  it('the answer names that number alone: it starts all the same', async () => {
    google.sentCopies.renumbered = true
    try {
      const record = await recordOf(VISIT.type)
      await mailed(record)
      const real = `<renumbered-${google.sent.at(-1)!.id}@mail.example>`
      await vi.waitFor(() => expect(db.prepare('SELECT 1 FROM outbound_sends WHERE company_id = ? AND sent_number = ?').get(CO, real)).toBeTruthy(), { timeout: 10_000 })
      await comes([real])
      expect((await repliesOf()).map(t => t.recordId)).toEqual([record])
    } finally { google.sentCopies.renumbered = false }
  })
})

describe('what is not such an answer', () => {
  it('a new mail, one from somebody it did not go to, an automatic one, a list\'s: ordinary messages', async () => {
    const record = await recordOf(VISIT.type)
    const { number } = await mailed(record)
    await comes([])
    await comes([number], { from: 'someone@else.example' })
    await comes([number], { headers: { 'Auto-Submitted': 'auto-replied' } })
    await comes([number], { headers: { 'List-Id': '<news.outside.example>', 'List-Unsubscribe': '<mailto:off@outside.example>' } })
    await comes(['<acb.not-a-send@div.example>'])
    // Written to a mail the person sent from elsewhere, in the exchange one from ACB began.
    await comes([number, '<not-from-acb@div.example>'])
    // A number made up around a send that is real.
    await comes([number.replace(/@.*>/, '@else.example>')])
    expect(rows()).toEqual([])
    await comes([number])
    expect(waits()).toEqual([[record, 'waiting', null]])
  })

  it('the copy in a colleague\'s mailbox starts nothing; an answer to a later mail of the same exchange does', async () => {
    const record = await recordOf(VISIT.type)
    const first = await mailed(record, [CUSTOMER, GOOGLE_SEED.colleague])
    await comes([first.number], { account: GOOGLE_SEED.colleague })
    expect(rows().map(r => r.source_id)).toEqual([])
    const second = await mailed(record)
    await comes(['<their-own@outside.example>', first.number, second.number])
    expect(JSON.parse(rows()[0].source_id)[0]).toBe((db.prepare('SELECT id FROM outbound_sends WHERE company_id = ? AND message_id = ?').get(CO, second.id) as Json).id)
  })

  it('the card of a mail says its answer is read only where it is: the assignee\'s own, and their app is new enough', async () => {
    const recordId = await recordOf(VISIT.type)
    const says = async (user: string) => {
      const refs = (await good(user, 'POST', '/outbound-recipients', { bundleId: recordId })).recipients
      return (await good(user, 'POST', '/outbound', { bundleId: recordId, toRefs: [refs[0].ref], subject: `お伺い ${++n}`, body: 'x' })).draft.answerRead
    }
    appIs(MAIL_REPLY_APP_VERSION, tanaka.userId)
    expect([await says(sato.userId), await says(tanaka.userId)]).toEqual([true, undefined])
    appIs('0.12.0')
    expect(await says(sato.userId)).toBeUndefined()
  })

  it('the same answer under another name of the mailbox: once', async () => {
    const { number } = await mailed(await recordOf(VISIT.type))
    for (let i = 0; i < 2; i++) await comes([number], { headers: { 'Message-ID': '<same-answer@outside.example>' } })
    expect(rows().length).toBe(1)
  })

  it('the same answer again past two hundred arrivals of the record: once', async () => {
    const record = await recordOf(VISIT.type)
    const { id, number } = await mailed(record)
    const messageId = '<same-old-answer@outside.example>'
    await comes([number], { headers: { 'Message-ID': messageId } })
    expect(rows().length).toBe(1)
    const sendId = (db.prepare('SELECT id FROM outbound_sends WHERE company_id = ? AND message_id = ?').get(CO, id) as Json).id as string
    const stamp = ++n
    for (let i = 0; i < 200; i++) {
      const at = new Date(Date.now() + (i + 1) * 1000).toISOString()
      db.prepare(`INSERT INTO step_arrivals (company_id, id, plugin_id, step, kind, source_id, record_id, occurred_at, received_at, state, reason, ended_at)
        VALUES (?, ?, ?, ?, 'mail_reply', ?, ?, ?, ?, 'done', NULL, ?)`)
        .run(CO, `filler-${stamp}-${i}`, VISIT.plugin, VISIT.step, JSON.stringify([sendId, `old-pointer-${stamp}-${i}`, `<filler-${stamp}-${i}@outside.example>`]), record, at, at, at)
    }
    await comes([number], { headers: { 'Message-ID': messageId } })
    expect(rows().length).toBe(201)
  })

  it('a mail sent before the business had the step: its answer starts nothing', async () => {
    const record = await recordOf(VISIT.type)
    const { number } = await mailed(record)
    later()
    for (const enabled of [false, true]) { later(); expect((await services.plugins.setEnabled(owner, VISIT.plugin, { enabled })).ok).toBe(true) }
    await comes([number])
    expect(rows()).toEqual([])
  })

  it('a record that is over, or has another person now: not theirs to run', async () => {
    const { record } = await answeredOnce(VISIT)
    await good(sato.userId, 'POST', `/records/item/${record}/actions/${VISIT.over}`, { expectedVersion: versionOf(record), args: {} })
    await poll()
    const other = await answeredOnce(VISIT)
    db.prepare("UPDATE record_state SET fields = json_set(fields, '$.assignee', ?) WHERE company_id = ? AND record_id = ?").run(tanaka.userId, CO, other.record)
    expect([await repliesOf(), await repliesOf(tanaka.userId)]).toEqual([[], []])
    await poll()
    expect(waits().map(w => w[2])).toEqual(['RECORD_CHANGED', 'ASSIGNEE_CHANGED'])
  })

  it('answered by the person meanwhile, or taken up by them: over, with no notice to anybody', async () => {
    const a = await answeredOnce(VISIT, { threadId: 'srthread-a' })
    google.deliver({
      id: 'srown0001', threadId: 'srthread-a', account: GOOGLE_SEED.member, labelIds: ['SENT'], receivedAt: ts(),
      headers: { From: GOOGLE_SEED.member, To: CUSTOMER, Subject: 'Re: お伺い', 'Message-ID': '<own-0001@div.example>', 'In-Reply-To': `<${a.came}@outside.example>`, References: `<${a.came}@outside.example>` }, text: '承知しました',
    })
    await poll()
    const b = await answeredOnce(VISIT)
    appIs('0.12.0')
    expect(await theirAi(b.message)).toBe(201)
    appIs(MAIL_REPLY_APP_VERSION)
    expect(await repliesOf()).toEqual([])
    await poll()
    expect(waits().map(w => w[2])).toEqual(['ANSWERED', 'TAKEN_UP'])
    expect(db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE company_id = ? AND kind = 'step_not_started'").get(CO)).toEqual({ n: 0 })
    // Owners and admins see how many, not whose or which.
    expect((await good(owner.userId, 'GET', `/plugins/${VISIT.plugin}/step-arrivals`)).stopped.map((x: Json) => [x.step, x.reason, x.count])).toEqual(expect.arrayContaining([[VISIT.step, 'ANSWERED', 1], [VISIT.step, 'TAKEN_UP', 1]]))
  })

  it('what the person themselves answered, though the mail went to them too: starts nothing', async () => {
    const mail = await mailed(await recordOf(VISIT.type), [CUSTOMER, GOOGLE_SEED.member])
    const came = await comes([mail.number], { threadId: 'srthread-own' })
    await comes([mail.number, `<${came}@outside.example>`], { threadId: 'srthread-own', from: GOOGLE_SEED.member, to: CUSTOMER, labelIds: ['SENT'] })
    await poll()
    expect(waits().map(w => w[2])).toEqual(['ANSWERED'])
  })
})

describe('another mail of theirs in the same exchange', () => {
  const nothingWritten = async (record: string, message: string) => {
    expect(fieldsOf(record).wished_on).toBeUndefined()
    // The member's own AI reads the whole exchange, as before there were such steps.
    expect([stateOf(message), await theirAi(message)]).toEqual(['received', 201])
  }
  it('before it begins, another that answers the person\'s mail or their own: it does not begin on either', async () => {
    for (const references of [(m: string) => [m], (m: string, first: string) => [m, `<${first}@outside.example>`]]) {
      const threadId = `srthread-two${++n}`
      const { record, mail, came, message } = await answeredOnce(VISIT, { threadId })
      expect((await repliesOf()).length).toBe(1)
      const second = await comes(references(mail.number, came), { threadId, text: 'やっぱり木曜でお願いします' })
      expect(messageOf(second)).toBe(message)
      expect(await repliesOf()).toEqual([])
      await poll()
      expect(rows().filter(r => r.record_id === record).every(r => r.state === 'stopped' && r.reason === 'NEWER'), JSON.stringify(waits())).toBe(true)
      await nothingWritten(record, message)
    }
  })

  it('while it is at work: it writes no more, what it drafted is put away, and the exchange is the own AI\'s — also when it finishes first', async () => {
    const stopped: Json[] = []
    for (const asked of [true, false]) {
      const threadId = `srthread-mid${++n}`
      const { record, came, message } = await answeredOnce(ENTRY, { threadId })
      const b = await begin()
      const wrote = asked ? {} : ENTRY.args
      if (!asked) expect((await b.ai('POST', `/item/${record}/actions/${ENTRY.write}`, { expectedVersion: versionOf(record), args: wrote })).status).toBe(200)
      const [to] = (await b.ai('POST', '/outbound-recipients', {})).body.data.recipients
      const { draft } = (await b.ai('POST', '/outbound', { toRefs: [to.ref], subject: 'Re: お伺い', body: '承りました。' })).body.data
      later(4 * 60_000)
      expect((await call(sato.userId, 'POST', co(`/ai-runs/${b.run.id}/renew`), { generation: b.run.generation })).status).toBe(200)
      await comes([`<${came}@outside.example>`], { threadId, text: 'やっぱり推薦状は要りません', readAfter: 60_000 })
      if (asked) expect((await b.ai('POST', `/item/${record}/actions/${ENTRY.write}`, { expectedVersion: versionOf(record), args: ENTRY.args })).status).toBeGreaterThanOrEqual(400)
      const done = await b.finish()
      expect([done.status, waits()], JSON.stringify(done.body)).toEqual([200, [...stopped, [record, 'stopped', 'NEWER']]])
      stopped.push([record, 'stopped', 'NEWER'])
      expect(stateOf(draft.id)).toBe('discarded')
      expect(fieldsOf(record)).toMatchObject(wrote)
      if (asked) expect(fieldsOf(record).missing).toBeUndefined()
      expect([stateOf(message), await theirAi(message)]).toEqual(['received', 201])
    }
  })

  it('one this step was done with, or the person answered since: the next is read as the first was', async () => {
    const threadId = 'srthread-next'
    const { record, mail } = await answeredOnce(VISIT, { threadId })
    await (await begin()).finish()
    await comes([mail.number], { threadId })
    expect((await repliesOf()).map(t => t.recordId)).toEqual([record])
    await (await begin()).finish()
    expect(waits()).toEqual([[record, 'done', null], [record, 'done', null]])
  })
})

describe('the member\'s own AI', () => {
  it('leaves the answer alone only while the step may begin on their PC', async () => {
    const { message } = await answeredOnce(VISIT)
    expect(await theirAi(message)).toBe(409)
    const listed = async () => JSON.stringify(await good(sato.userId, 'GET', '/records/ai-turn')).includes(message)
    expect(await listed()).toBe(false)
    // An app that does not know it, the step switched off, the plugin off, a day later: each gives it back.
    appIs('0.12.0')
    expect(await listed()).toBe(true)
    appIs(MAIL_REPLY_APP_VERSION)
    expect((await services.plugins.setEnabled(owner, VISIT.plugin, { enabled: false })).ok).toBe(true)
    expect(await listed()).toBe(true)
    expect((await services.plugins.setEnabled(owner, VISIT.plugin, { enabled: true })).ok).toBe(true)
    expect(await listed()).toBe(false)
    later(25 * HOUR)
    expect(await listed()).toBe(true)
  })
})

describe('its draft', () => {
  it('is the reply to that answer, to those the first mail went to; it is the person\'s turn then, and they send it', async () => {
    const { record, came, message } = await answeredOnce(ENTRY, { threadId: 'srthread-d' })
    const b = await begin()
    // One that came meanwhile, with somebody else on it, is not what it answers.
    google.deliver({
      id: 'srlater0001', threadId: 'srthread-d', account: GOOGLE_SEED.member, labelIds: ['INBOX'], receivedAt: ts(),
      headers: { From: `<${CUSTOMER}>`, To: `${GOOGLE_SEED.member}, new@else.example`, Subject: 'Re: お伺い', 'Message-ID': '<srlater0001@outside.example>', References: `<${came}@outside.example>` }, text: '追伸です',
    })
    const offered = await b.ai('POST', '/outbound-recipients', {})
    expect(offered.body.data?.recipients.map((r: Json) => r.email), JSON.stringify(offered.body)).toEqual([CUSTOMER])
    for (const other of [{ taskId: 'x' }, { toMember: tanaka.userId }, { interactionId: 'x' }, { bundleId: 'x' }]) expect((await b.ai('POST', '/outbound', { ...other, toRefs: [offered.body.data.recipients[0].ref], subject: 'x', body: 'x' })).status, JSON.stringify(other)).toBe(403)
    const made = await b.ai('POST', '/outbound', { toRefs: [offered.body.data.recipients[0].ref], subject: 'Re: お伺い', body: 'ありがとうございます。推薦状をお送りください。' })
    expect(made.status, JSON.stringify(made.body)).toBeLessThan(300)
    const { draft } = made.body.data
    expect(draft).toMatchObject({ interactionId: message, bundleId: record, to: [{ email: CUSTOMER }] })
    expect((await b.ai('GET', `/outbound/${draft.id}`)).status).toBe(200)
    // Somebody the person adds is the person's to write to: the run may not.
    const added = (await good(sato.userId, 'POST', `/outbound/${draft.id}/recipients`, { email: 'new@else.example' })).recipient
    expect((await b.ai('PUT', `/outbound/${draft.id}`, { expectedVersion: draft.version, toRefs: [added.ref] })).body.code).toBe('RECIPIENT_NOT_OFFERED')
    expect([(await b.finish()).status, waits(), stateOf(message)]).toEqual([200, [[record, 'done', null]], 'handled'])
    const [request] = db.prepare(`SELECT l.source_id AS id FROM record_links l JOIN records r ON r.company_id = l.company_id AND r.id = l.source_id
      WHERE l.company_id = ? AND l.name = 'interaction' AND l.target_id = ? AND r.type = 'reply_request'`).all(CO, message) as Json[]
    expect(stateOf(request.id)).toBe('open')
    expect(await theirAi(message)).toBe(409)
    const sent = await good(sato.userId, 'POST', `/outbound/${draft.id}/send`, { hash: (await good(sato.userId, 'GET', `/outbound/${draft.id}`)).draft.hash })
    expect(sent.outcome).toBe('sent')
    expect(/^In-Reply-To:\s*(\S+)/im.exec(google.sent.at(-1)!.raw)![1]).toBe(`<${came}@outside.example>`)
  })

  it('an answer the person had asked to be told of: the same request is theirs to look at once the step drafted, and one alone', async () => {
    const { number } = await mailed(await recordOf(ENTRY.type), [CUSTOMER], true)
    const requests = () => db.prepare("SELECT s.record_id AS id, s.state FROM record_state s JOIN records r ON r.company_id = s.company_id AND r.id = s.record_id WHERE s.company_id = ? AND r.type = 'reply_request' ORDER BY r.rowid").all(CO) as Json[]
    const mine = requests().at(-1)!
    expect(mine.state).toBe('waiting_reply')
    await comes([number], { threadId: google.sent.at(-1)!.threadId })
    expect(requests().at(-1)).toEqual({ id: mine.id, state: 'checking' })
    const b = await begin()
    const [to] = (await b.ai('POST', '/outbound-recipients', {})).body.data.recipients
    expect((await b.ai('POST', '/outbound', { toRefs: [to.ref], subject: 'Re: お伺い', body: 'お送りください。' })).status).toBeLessThan(300)
    await b.finish()
    expect(requests().at(-1)).toEqual({ id: mine.id, state: 'open' })
  })

  it('one for one answer, though its AI asks twice at once; and the one an earlier answer had is not the next run\'s', async () => {
    const { mail } = await answeredOnce(ENTRY)
    const b = await begin()
    const [to] = (await b.ai('POST', '/outbound-recipients', {})).body.data.recipients
    const drafts = () => (db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'outbound_message'").get(CO) as Json).n as number
    const was = drafts()
    const both = await Promise.all([1, 2].map(() => b.ai('POST', '/outbound', { toRefs: [to.ref], subject: 'Re: お伺い', body: 'お送りください。' })))
    expect(drafts() - was, JSON.stringify(both.map(x => x.body))).toBe(1)
    const made = both.find(x => x.body.data)!.body.data.draft
    await b.finish()
    await comes([mail.number])
    const next = await begin()
    expect((await next.ai('GET', `/outbound/${made.id}`)).status).toBeGreaterThanOrEqual(400)
    expect((await next.ai('PUT', `/outbound/${made.id}`, { expectedVersion: made.version, body: '別の返事' })).status).toBeGreaterThanOrEqual(400)
  })

  it('the record another\'s while its readers are looked up: none is offered', async () => {
    const { record } = await answeredOnce(ENTRY)
    const b = await begin()
    whileRead = () => { db.prepare("UPDATE record_state SET fields = json_set(fields, '$.assignee', ?) WHERE company_id = ? AND record_id = ?").run(tanaka.userId, CO, record) }
    const asked = await b.ai('POST', '/outbound-recipients', {})
    expect([asked.body.data, whileRead], JSON.stringify(asked.body)).toEqual([undefined, null])
  })
})

describe('its AI asks a person', () => {
  it.each([['a visit', VISIT], ['an entry', ENTRY]] as const)('%s: it goes on with the answer and the same draft; another mail of theirs meanwhile, and nobody is asked', async (_, x) => {
    const q = stepAsks({ call: (user, method, path, body) => call(user, method, path, body), db, company: CO, to: tanaka.userId })
    const threadId = `srthread-ask${++n}`
    const { record, mail } = await answeredOnce(x, { threadId })
    const b = await begin()
    // Of the two, the one whose step writes mails.
    const drafts = async (ai: (method: string, path: string, body?: unknown) => Promise<{ body: Json }>, body: string) => {
      if (x !== ENTRY) return null
      const [to] = (await ai('POST', '/outbound-recipients', {})).body.data.recipients
      return (await ai('POST', '/outbound', { toRefs: [to.ref], subject: 'Re: お伺い', body })).body.data.draft.id as string
    }
    const drafted = await drafts(b.ai, 'ありがとうございます。確かめます。')
    const asked = await q.ask(sato.userId, b.run)
    expect(asked.status).toBe(201)
    await q.press(sato.userId, asked.id)
    later(50 * HOUR)
    day += 3
    await poll()
    expect([await repliesOf(), waits()]).toEqual([[], [[record, 'waiting', null]]])
    expect(await q.answer(asked.id, 'はい、その日で大丈夫です')).toBe(true)
    const [row] = await repliesOf()
    expect(row).toMatchObject({ recordId: record, goesOnFrom: expect.any(String) })
    const on = await q.claim(sato.userId, row.arrivalId)
    expect(on).toMatchObject({ status: 200, body: { data: { run: { id: b.run.id, generation: 2 }, continues: { answers: [{ answer: 'はい、その日で大丈夫です' }] } } } })
    const token = await good(sato.userId, 'POST', '/me/record-tokens', { conversationId: `conv-goes-on-${row.arrivalId}`, agent: 'claude-code', scope: 'act', run: { id: b.run.id, generation: 2 } })
    const ai = (method: string, path: string, body?: unknown) => call('nobody', method, `/api/records-ai${path}`, body, { Authorization: `Bearer ${token.token}`, 'Idempotency-Key': `sr-${++n}` })
    expect([await drafts(ai, 'その日でお待ちしています。'), drafted === null]).toEqual([drafted, x !== ENTRY])

    const more = await q.ask(sato.userId, on.body.data.run)
    await q.press(sato.userId, more.id)
    expect((await q.withThem()).length).toBe(1)
    await comes([mail.number], { threadId })
    // The mailbox's read-in is one look; what it brought is weighed on the next.
    await poll()
    expect([await q.withThem(), waits()[0]]).toEqual([[], [record, 'stopped', 'NEWER']])
  })

  it('taken back after it drafted: the draft is the person\'s to look at, and their own AI writes no other', async () => {
    const q = stepAsks({ call, db, company: CO, to: tanaka.userId })
    const { message } = await answeredOnce(ENTRY)
    const b = await begin()
    const [to] = (await b.ai('POST', '/outbound-recipients', {})).body.data.recipients
    expect((await b.ai('POST', '/outbound', { toRefs: [to.ref], subject: 'Re: お伺い', body: 'お送りください。' })).status).toBeLessThan(300)
    const asked = await q.ask(sato.userId, b.run)
    expect(await q.takeBack(sato.userId, asked.id)).toBe(200)
    expect([waits().at(-1)?.slice(1), stateOf(message), await theirAi(message)]).toEqual([['stopped', 'TAKEN_BACK'], 'handled', 409])
  })

  it('what its AI wrote and nobody sent is its mailbox\'s reader\'s alone: whoever stands in for them does not read it', async () => {
    const q = stepAsks({ call, db, company: CO, to: owner.userId })
    const { record } = await answeredOnce(VISIT)
    const b = await begin()
    const asked = await q.ask(sato.userId, b.run)
    expect(asked.status).toBe(201)
    const day = (n: number) => new Date(Date.now() + n * 24 * HOUR).toISOString().slice(0, 10)
    db.prepare('INSERT INTO member_absences (company_id, id, user_id, from_day, until_day, delegate_id, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(CO, `away-${++n}`, sato.userId, day(-1), day(1), tanaka.userId, sato.userId, ts())
    const theirs = async (user: typeof sato.userId) => ((await good(user, 'GET', '/run-questions')).waiting as Json[]).find(w => w.recordId === record)
    expect((await theirs(sato.userId))?.question).toBe(ASKED)
    const stoodIn = await theirs(tanaka.userId)
    // Nor is it offered to them as something the AI goes on with once taken back: what started it is over then.
    expect([stoodIn?.question, stoodIn?.canSend, stoodIn?.soFar, stoodIn?.aiGoesOn], JSON.stringify(stoodIn)).toEqual([null, false, null, false])
    expect(await q.takeBack(tanaka.userId, asked.id)).toBe(200)
    expect([waits().at(-1)?.slice(1), await repliesOf()]).toEqual([['stopped', 'TAKEN_BACK'], []])
  })
})

describe('while its run is at work', () => {
  it('it reads nothing of the mailbox but that answer, and no more once the record is another\'s', async () => {
    const { record, mail } = await answeredOnce(ENTRY)
    const another = await mailed(await recordOf(ENTRY.type))
    const b = await begin()
    expect((await b.ai('GET', `/outbound/${another.id}`)).status).toBeGreaterThanOrEqual(400)
    expect((await b.ai('GET', `/outbound/${mail.id}`)).status).toBeGreaterThanOrEqual(400)
    expect((await b.ai('GET', '/arrival')).status).toBe(200)
    db.prepare("UPDATE record_state SET fields = json_set(fields, '$.assignee', ?) WHERE company_id = ? AND record_id = ?").run(tanaka.userId, CO, record)
    expect((await b.ai('GET', '/arrival')).body.data).toBeUndefined()
    expect((await b.ai('POST', `/item/${record}/actions/${ENTRY.write}`, { expectedVersion: versionOf(record), args: ENTRY.args })).status).toBeGreaterThanOrEqual(400)
  })

  it('writes what its step declares on its own record, and nothing else', async () => {
    const { record, message } = await answeredOnce(ENTRY)
    const other = await recordOf(ENTRY.type)
    const b = await begin()
    const write = (id: string, action: string, args: Json) => b.ai('POST', `/item/${id}/actions/${action}`, { expectedVersion: versionOf(id), args })
    for (const [id, action, args] of [[record, ENTRY.over, {}], [other, ENTRY.write, ENTRY.args], [message, 'judge', {}]] as Array<[string, string, Json]>) expect((await write(id, action, args)).status, action).toBeGreaterThanOrEqual(400)
    expect((await b.ai('POST', '/records', { type: 'task', title: 'x', fields: {} })).status).toBeGreaterThanOrEqual(400)
    expect((await b.ai('GET', `/item/${other}`)).status).toBeGreaterThanOrEqual(400)
    expect((await write(record, ENTRY.write, ENTRY.args)).status).toBe(200)
  })

  it('its words go on no record another reads: it is told where they may go, and goes on without them; on its person\'s own record they are written', async () => {
    const words = '水曜の午後。実は入院していて'
    const { record } = await answeredOnce(VISIT)
    const b = await begin()
    const write = (id: string, body: Json) => b.ai('POST', `/item/${id}/actions/${VISIT.write}`, { expectedVersion: versionOf(id), ...body })
    for (const body of [{ args: { ...VISIT.args, wished_memo: words } }, { args: VISIT.args, note: words }]) {
      const was = versionOf(record)
      const refused = await write(record, body)
      expect([refused.status, refused.body.code]).toEqual([403, 'WORDS_TO_OTHERS'])
      expect(refused.body.error).toMatch(body.note ? /「メモ」.*まだ何も書いていません.*返事の下書きか、最後の報告/ : /「希望のメモ」.*まだ何も書いていません.*返事の下書きか、最後の報告/)
      expect(refused.body.error).not.toContain('入院')
      expect([versionOf(record), fieldsOf(record).wished_on]).toEqual([was, undefined])
    }
    expect((await write(record, { args: VISIT.args })).status).toBe(200)
    expect([(await b.finish()).status, fieldsOf(record).wished_on, waits()]).toEqual([200, VISIT.args.wished_on, [[record, 'done', null]]])

    const own = await recordOf(VISIT.type, sato.userId, true)
    await comes([(await mailed(own)).number])
    const alone = await begin()
    const wrote = await alone.ai('POST', `/item/${own}/actions/${VISIT.write}`, { expectedVersion: versionOf(own), args: { ...VISIT.args, wished_memo: words } })
    expect([wrote.status, fieldsOf(own).wished_memo], JSON.stringify(wrote.body)).toEqual([200, words])
    expect((await alone.finish()).status).toBe(200)
  })

  it('the type in force is newer than what the package was checked against, and its action does more: nothing is written', async () => {
    const stored = db.prepare('SELECT definition FROM record_types WHERE company_id = ? AND name = ?').get(CO, VISIT.type) as { definition: string }
    const newer = (change: (def: Json) => void) => {
      const def = JSON.parse(stored.definition) as Json
      change(def)
      db.prepare('UPDATE record_types SET definition = ? WHERE company_id = ? AND name = ?').run(JSON.stringify(def), CO, VISIT.type)
    }
    const { record } = await answeredOnce(VISIT)
    const b = await begin()
    const write = (body: Json) => b.ai('POST', `/item/${record}/actions/${VISIT.write}`, { expectedVersion: versionOf(record), ...body })
    const was = [versionOf(record), fieldsOf(record)]
    try {
      for (const [change, body] of [
        // A person written: who reads the record may follow from it, and no sentence has to be in this write for that.
        [(d: Json) => { d.actions.note_day.args.owner = 'person' }, { args: { ...VISIT.args, owner: sato.userId } }],
        [(d: Json) => { d.links.related = { label: '関係', target: VISIT.type, targetIsInterface: false, cardinality: 'many' }; d.actions.note_day.links = ['related'] }, { args: VISIT.args, links: { related: [record] } }],
      ] as Array<[(d: Json) => void, Json]>) {
        newer(change)
        const refused = await write(body)
        expect([refused.status, refused.body.code], JSON.stringify(refused.body)).toEqual([403, 'NOT_FROM_ANSWER'])
        expect(refused.body.error).toMatch(/まだ何も書いていません/)
        expect([versionOf(record), fieldsOf(record)]).toEqual(was)
      }
    } finally {
      db.prepare('UPDATE record_types SET definition = ? WHERE company_id = ? AND name = ?').run(stored.definition, CO, VISIT.type)
    }
    expect((await write({ args: VISIT.args })).status).toBe(200)
    expect((await b.finish()).status).toBe(200)
  })

  it('a person did it themselves: it does not begin over that, nor write over it', async () => {
    const byHand = (id: string) => good(sato.userId, 'POST', `/records/item/${id}/actions/${VISIT.write}`, { expectedVersion: versionOf(id), args: { ...VISIT.args, wished_memo: '電話で聞いた' } })
    const a = await answeredOnce(VISIT)
    later()
    await byHand(a.record)
    expect(await repliesOf()).toEqual([])
    // Read in their mailbox and acted on before ACB looked there.
    const e = await recordOf(VISIT.type)
    const { number } = await mailed(e)
    later()
    const cameAt = ts()
    later()
    await byHand(e)
    await comes([number], { receivedAt: cameAt })
    expect(await repliesOf()).toEqual([])
    const c = await answeredOnce(VISIT)
    const b = await begin()
    later()
    await byHand(c.record)
    expect((await b.ai('POST', `/item/${c.record}/actions/${VISIT.write}`, { expectedVersion: versionOf(c.record), args: VISIT.args })).status).toBeGreaterThanOrEqual(400)
    expect([fieldsOf(a.record).wished_memo, fieldsOf(c.record).wished_memo]).toEqual(['電話で聞いた', '電話で聞いた'])
  })

  it('the record another\'s while the mailbox is asked, or the mailbox answering another mail: nothing of it is given', async () => {
    const { record } = await answeredOnce(VISIT)
    const b = await begin()
    const assign = (to: string) => db.prepare("UPDATE record_state SET fields = json_set(fields, '$.assignee', ?) WHERE company_id = ? AND record_id = ?").run(to, CO, record)
    whileRead = () => { assign(tanaka.userId) }
    expect((await b.ai('GET', '/arrival')).body.data).toBeUndefined()
    assign(sato.userId)
    // The mailbox answers another mail under that name.
    otherMail = true
    expect((await b.ai('GET', '/arrival')).body.data).toBeUndefined()
    otherMail = false
    expect((await b.ai('GET', '/arrival')).status).toBe(200)
  })

  it('the mailbox not readable: says so, and starts no guess', async () => {
    await answeredOnce(VISIT)
    const b = await begin()
    await good(sato.userId, 'PUT', '/me/google/features', { feature: 'inbox', on: false })
    expect((await b.ai('GET', '/arrival')).status).toBe(409)
    await good(sato.userId, 'PUT', '/me/google/features', { feature: 'inbox', on: true })
  })

  it('nothing the answer says is stored or logged by ACB', async () => {
    const words = '合言葉は青い傘です'
    await answeredOnce(VISIT, { text: words })
    const b = await begin()
    expect((await b.ai('GET', '/arrival')).body.data.reply.text).toBe(words)
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Json[]).map(t => t.name)
    expect(tables.filter(t => JSON.stringify(db.prepare(`SELECT * FROM "${t}"`).all()).includes(words))).toEqual([])
    expect(logged.filter(l => l.includes(words) || l.includes(CUSTOMER))).toEqual([])
  })
})
