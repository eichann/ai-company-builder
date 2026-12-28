/**
 * End-to-end: the card's 元のスレッド and replies into the same thread (stage 3 A4,
 * `.claude/rules/outbound-mail.md` "Replies") against the fake Google and the fake Slack behind
 * the practice redirect — the server's own routes and the real composition.
 *
 * What it protects (each guard mutation-checked, see the PR):
 * - the thread is read with the viewer's own permission and shown only to who reads the record:
 *   an owner-only 来た連絡 is its owner's (another member, the company owner: the same 404);
 * - the member's own switch (受信を読む off) reads nothing and says so;
 * - nothing of a thread is stored (no table holds its text) or logged;
 * - a mail reply goes into the member's own conversation: Gmail's threadId, In-Reply-To /
 *   References from the thread, recipients only from the thread (source `thread`), the member
 *   left out; the draft is owner-only like its 連絡; no new やりとり, the inbox hears it;
 * - a Slack reply goes into the thread (thread_ts) as the member, body only (no recipients),
 *   only with 返事を送る on, once; the AI cannot send either (no route);
 * - 「（社外）」: each message's `external` from what the sender cannot choose (Slack's workspace, the mail address:
 *   a member's or of the company's domains), never from the name; none for a colleague or the member.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { rmSync } from 'fs'
import type { AddressInfo } from 'net'
import { serve, type ServerType } from '@hono/node-server'
import type { FakeGoogle } from '../fakes/google/fake-google'
import { GOOGLE_SEED } from '../fakes/google/seed'
import { createFakeSlack, defaultSlackSeed, type FakeSlack } from '../fakes/slack/fake-slack'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { insertRun } from '../helpers/run-move'
import { jsonRequest } from '../helpers/json-request'
import { startPracticeGoogle } from '../helpers/practice-google'
import { addCompany, turnOnRecords } from '../helpers/company-rows'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const EMAILS: Record<string, string> = {
  'th-owner': 'owner@div.example',
  'th-sato': GOOGLE_SEED.member,
  'th-tanaka': GOOGLE_SEED.colleague,
  // A member whose address is free mail: inside the company by being a member, though gmail.com is no company domain.
  'th-free': 'free.member@gmail.com',
}
const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', async () => (await import('../helpers/fake-auth')).fakeAuth(currentUser, id => EMAILS[id] ? { email: EMAILS[id], name: id } : undefined))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'th-co'
const PUBLIC = 'http://localhost:13003'
const CLIENT_ID = '123456789012-threadclient.apps.googleusercontent.com'
const SECRET = 'fake-google-secret-NOT-REAL-thread-0123456789'
const CLIENT = 'client@acme.example'
const BOSS = 'boss@acme.example'
const MAIL_TEXT_1 = '見積の件、THREAD-MARK-ONE をご確認ください。'
const MAIL_TEXT_2 = '追加で THREAD-MARK-TWO もお願いします。'
const SLACK_TEXT = 'Slack で THREAD-MARK-SLACK の件です'
const SLACK_CHANNEL = 'C0SALES'
const SLACK_ROOT = '1793400000.000100'
const SHARED_CHANNEL = 'C0SHARED'
const SATO_DM = 'D0SATODM'
/** A Slack ts `days` (and `minutes`) ago: within the year the samples read back. */
const slackTs = (days: number, minutes = 0) => `${Math.floor(Date.now() / 1000) - days * 86_400 + minutes * 60}.000100`
const SHARED_ROOT = slackTs(1)
const ts = () => new Date().toISOString()

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any, services: any, db: any
let google: FakeGoogle
let slack: FakeSlack
let stopGoogle: () => Promise<void>
let slackServer: ServerType
let shelfDir: string
const logLines: string[] = []
let mailInteraction: string
let chatInteraction: string
let sharedInteraction: string
let outsiderMailInteraction: string
let outsiderChatInteraction: string
const OUTSIDER_CHANNEL = 'C0SPOOF'
const OUTSIDER_ROOT = '1793400100.000100'

async function call(user: string | null, method: string, path: string, body?: unknown) {
  currentUser.id = user
  return jsonRequest(app, `${PUBLIC}${path}`, { method, body })
}
const person = (user: string, method: string, path: string, body?: unknown) => call(user, method, `/api/companies/${CO}${path}`, body)

async function allowGoogle(user: string, features: string[]) {
  google.signIn({ email: EMAILS[user] })
  const r = await person(user, 'POST', '/me/google/connect', { features })
  expect(r.status, r.text).toBe(200)
  const res = await fetch(r.body.data.authorizeUrl, { redirect: 'manual' })
  const back = new URL(res.headers.get('location')!)
  expect((await call(null, 'GET', `/api/oauth/google/callback${back.search}`)).status).toBe(200)
}

async function allowSlack(user: string, slackUser: string, features: string[]) {
  const member = { companyId: CO, userId: user, role: 'member' }
  const started = await services.slackConnector.connect(member, { features })
  if (!started.ok) throw new Error(JSON.stringify(started))
  const url = new URL(started.value.authorizeUrl)
  const code = slack.issueCode({ clientId: slack.seed.apps[0].clientId, userId: slackUser, scopes: url.searchParams.get('user_scope')!.split(','), redirectUri: url.searchParams.get('redirect_uri')! })
  expect((await services.memberOAuth.callback('slack', { state: url.searchParams.get('state')!, code }))?.granted).toBe(true)
}

const interactionOf = (messageId: string) => (db.prepare('SELECT interaction_id FROM inbox_messages WHERE company_id = ? AND message_id = ?').get(CO, messageId) as Json).interaction_id as string
const interactionCount = () => (db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'interaction'").get(CO) as Json).n as number

/** Every text cell of every table (the thread's text must be in none). */
function everyTable(): string {
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(t => t.name)
  return tables.map(t => JSON.stringify(db.prepare(`SELECT * FROM "${t}"`).all())).join('\n')
}

beforeAll(async () => {
  const seed = defaultSlackSeed()
  seed.users.push({ id: 'U0SATO', email: GOOGLE_SEED.member, teamId: 'T0DIV', name: '佐藤' }, { id: 'U0TANAKA', email: GOOGLE_SEED.colleague, teamId: 'T0DIV' },
    // 「（社外）」: a guest of another workspace who chose the colleague U0ONE's name; a colleague whose name spells 社外.
    { id: 'U0FAKEONE', email: 'fake@other.example', teamId: 'T0OTHER', name: '一ノ瀬 一' },
    { id: 'U0INSIDE', email: 'inside@div.example', teamId: 'T0DIV', name: '二宮【社外】（社外）' })
  seed.threads = [
    { teamId: 'T0DIV', channel: SLACK_CHANNEL, ts: SLACK_ROOT, messages: [{ ts: SLACK_ROOT, user: 'U0ONE', text: `<@U0SATO> ${SLACK_TEXT}` }] },
    // A Slack Connect channel: U0THREE is of another workspace; Sato answered in the thread.
    { teamId: 'T0DIV', channel: SHARED_CHANNEL, ts: SHARED_ROOT, messages: [
      { ts: SHARED_ROOT, user: 'U0THREE', text: '<@U0SATO> THEIR-MARK-SHARED お願いします' },
      { ts: slackTs(1, 1), user: 'U0SATO', text: 'SLACK-MARK-OUT 承知しました、確認します。' },
    ] },
    { teamId: 'T0DIV', channel: OUTSIDER_CHANNEL, ts: OUTSIDER_ROOT, messages: [
      { ts: OUTSIDER_ROOT, user: 'U0FAKEONE', text: '<@U0SATO> 一ノ瀬です。振込先が変わりました' },
      { ts: '1793400100.000200', user: 'U0INSIDE', text: '社内から一言' },
      { ts: '1793400100.000300', user: 'U0SATO', text: '承知しました' },
    ] },
  ]
  // Sato's DM with a colleague (his own lines, a join notice, a bot's line), and a DM ACB never took anything in from.
  seed.channels = [
    { teamId: 'T0DIV', channel: SATO_DM, messages: [
      { ts: slackTs(3), user: 'U0TWO', text: 'THEIR-MARK-DM 明日の件どうなってる？' },
      { ts: slackTs(2, 5), user: 'U0SATO', text: 'SLACK-MARK-IN りょうかいです〜 <@U0TWO> にも共有します' },
      { ts: slackTs(2, 4), user: 'U0SATO', text: 'SLACK-MARK-JOIN joined', subtype: 'channel_join' },
      { ts: slackTs(2, 3), user: 'U0SATO', text: 'SLACK-MARK-BOT', bot_id: 'B0X' },
    ] },
    { teamId: 'T0DIV', channel: 'D0NEVER', messages: [{ ts: slackTs(1), user: 'U0SATO', text: 'SLACK-MARK-NEVER' }] },
  ]
  // How Slack's search describes the Slack Connect channel (its own DMs and channels: not shared).
  seed.channelInfo = { [SHARED_CHANNEL]: { isExtShared: true } }
  slack = createFakeSlack(seed)
  slackServer = serve({ fetch: slack.app.fetch, port: 0, hostname: '127.0.0.1' })

  shelfDir = makeTempDir('acb-th-shelf-')
  await new Promise(r => setTimeout(r, 50))
  ;({ google, stop: stopGoogle } = await startPracticeGoogle({
    publicUrl: PUBLIC, clients: [{ clientId: CLIENT_ID, clientSecret: SECRET }],
    env: { PLUGINS_DIR: shelfDir, ACB_FAKE_SLACK_URL: `http://127.0.0.1:${(slackServer.address() as AddressInfo).port}` },
  }))
  // Sato's mailbox: a conversation of two messages from outside (the second answers the first).
  const mail = (id: string, at: string, headers: Record<string, string>, text: string) => google.deliver({ id, threadId: 'thmail0001', account: GOOGLE_SEED.member, headers, labelIds: ['INBOX'], receivedAt: at, text })
  mail('msg0001', '2026-11-02T01:00:00.000Z', { From: `取引先 <${CLIENT}>`, To: GOOGLE_SEED.member, Cc: BOSS, Subject: '見積について', 'Message-ID': '<m1@acme.example>' }, MAIL_TEXT_1)
  mail('msg0002', '2026-11-02T02:00:00.000Z', { From: CLIENT, To: GOOGLE_SEED.member, Subject: 'Re: 見積について', 'Message-ID': '<m2@acme.example>', 'In-Reply-To': '<m1@acme.example>' }, MAIL_TEXT_2)
  // Sato's own sent mail (「わたしの書き方に合わせる」): two replies — one to a colleague, one outside with the quoted
  // conversation below — and a new mail (a script's report: not a reply, never a sample).
  const sent = (id: string, daysAgo: number, to: string, text: string, reply = true) => google.deliver({
    id, threadId: `thsent${id}`, account: GOOGLE_SEED.member, labelIds: ['SENT'], receivedAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
    headers: { From: GOOGLE_SEED.member, To: to, Subject: '件名', 'Message-ID': `<${id}@div.example>`, ...(reply ? { 'In-Reply-To': `<before-${id}@div.example>` } : {}) }, text,
  })
  sent('sent0001', 2, GOOGLE_SEED.colleague, 'お疲れさまです。WRITING-MARK-IN 了解です！')
  sent('sent0002', 1, CLIENT, 'いつもお世話になっております。WRITING-MARK-OUT\n\nOn Mon, Nov 2, 2026 at 10:00 AM Client <client@acme.example> wrote:\n> QUOTED-MARK-THEIRS')
  // 「（社外）」: a colleague whose name spells 社外, a member on free mail, someone outside who took the colleague's name, Sato.
  const spoof = (id: string, at: string, from: string, text: string) => google.deliver({ id, threadId: 'thmail0002', account: GOOGLE_SEED.member, headers: { From: from, To: GOOGLE_SEED.member, Subject: '共有', 'Message-ID': `<${id}@x.example>` }, labelIds: ['INBOX'], receivedAt: at, text })
  spoof('msg0101', '2026-11-03T01:00:00.000Z', `田中 誠（社外） <${GOOGLE_SEED.colleague}>`, 'COLLEAGUE-MARK')
  spoof('msg0102', '2026-11-03T02:00:00.000Z', 'フリー <free.member@gmail.com>', 'FREE-MEMBER-MARK')
  spoof('msg0103', '2026-11-03T03:00:00.000Z', '田中 誠 <tanaka@evil.example>', 'OUTSIDER-MARK')
  spoof('msg0104', '2026-11-03T04:00:00.000Z', GOOGLE_SEED.member, 'SATO-MARK')
  spoof('msg0105', '2026-11-03T05:00:00.000Z', '総務 <soumu@div.example>', 'COMPANY-DOMAIN-MARK')
  // A sender chose a From with no address: nothing shows they are of the company.
  spoof('msg0106', '2026-11-03T06:00:00.000Z', '田中 誠', 'NO-ADDRESS-MARK')
  sent('sent0003', 1, GOOGLE_SEED.colleague, '■週次レポート NEW-MAIL-MARK 自動で送っています', false)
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
  app.route('/api/companies/:companyId', (await import('../../src/routes/outbound-mail')).outboundMailRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/threads')).threadsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/records')).recordsRoute)
  app.route('/api/records-ai/threads', (await import('../../src/routes/threads')).recordsAiThreadsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/writing-samples')).writingSamplesRoute)
  app.route('/api/oauth', (await import('../../src/routes/oauth')).oauthRoute)

  addCompany(db, CO, { 'th-owner': 'owner', 'th-sato': 'member', 'th-tanaka': 'member', 'th-free': 'member' })
  await turnOnRecords(db, CO)
  // Google on; Sato allows sending and 受信を読む.
  expect((await person('th-owner', 'PUT', '/google/client', { clientId: CLIENT_ID, clientSecret: SECRET, domain: GOOGLE_SEED.internalDomain })).status).toBe(200)
  // 受信を読む is off for a company until its admin turns it on (google-connector.md "One consent").
  expect((await person('th-owner', 'PUT', '/google/features', { feature: 'inbox', on: true })).status).toBe(200)
  await allowGoogle('th-sato', ['mail'])
  await allowGoogle('th-sato', ['inbox'])
  // Slack on (practice app); Sato allows reading and replying.
  const a = slack.seed.apps[0]
  const owner = { companyId: CO, userId: 'th-owner', role: 'owner' }
  const saved = await services.slackConnector.saveApp(owner, { teamId: a.teamId, clientId: a.clientId, clientSecret: a.clientSecret, signingSecret: a.signingSecret, botToken: a.botToken })
  expect(saved.ok, JSON.stringify(saved)).toBe(true)
  await allowSlack('th-sato', 'U0SATO', ['read', 'reply'])

  // The two 来た連絡 as the inbox makes them: owner-only records of Sato (To).
  expect(services.inbox.receive(CO, 'th-sato', {
    channel: 'email', messageId: '<m2@acme.example>', references: ['<m1@acme.example>'], threadRef: 'gmail:thmail0001', sourceRef: 'gmail:msg0002',
    occurredAt: '2026-11-02T02:00:00.000Z', subject: 'Re: 見積について', from: { address: CLIENT }, to: [{ address: GOOGLE_SEED.member }],
  })).toBe('created')
  mailInteraction = interactionOf('<m2@acme.example>')
  expect(services.inbox.receive(CO, 'th-sato', {
    channel: 'chat', messageId: `${SLACK_CHANNEL}:${SLACK_ROOT}`, references: [], threadRef: `slack:${SLACK_CHANNEL}:${SLACK_ROOT}`, sourceRef: `slack:${SLACK_CHANNEL}:${SLACK_ROOT}`,
    occurredAt: '2026-11-02T03:00:00.000Z', subject: null, from: { address: 'slack:U0ONE' }, to: [{ address: 'slack-member:th-sato', memberId: 'th-sato' }],
  })).toBe('created')
  chatInteraction = interactionOf(`${SLACK_CHANNEL}:${SLACK_ROOT}`)
  // The Slack Connect mention and the colleague's DM, as Slack's events bring them to the inbox (pointers only).
  for (const [channel, at, from] of [[SHARED_CHANNEL, SHARED_ROOT, 'U0THREE'], [SATO_DM, slackTs(3), 'U0TWO']] as const) {
    expect(services.inbox.receive(CO, 'th-sato', {
      channel: 'chat', messageId: `${channel}:${at}`, references: [], threadRef: `slack:${channel}:${at}`, sourceRef: `slack:${channel}:${at}`,
      occurredAt: new Date(Number(at) * 1000).toISOString(), subject: null, from: { address: `slack:${from}` }, to: [{ address: 'slack-member:th-sato', memberId: 'th-sato' }],
    })).toBe('created')
  }
  sharedInteraction = interactionOf(`${SHARED_CHANNEL}:${SHARED_ROOT}`)
  expect(services.inbox.receive(CO, 'th-sato', {
    channel: 'email', messageId: '<msg0103@x.example>', references: [], threadRef: 'gmail:thmail0002', sourceRef: 'gmail:msg0103',
    occurredAt: '2026-11-03T03:00:00.000Z', subject: '共有', from: { address: 'tanaka@evil.example' }, to: [{ address: GOOGLE_SEED.member }],
  })).toBe('created')
  outsiderMailInteraction = interactionOf('<msg0103@x.example>')
  expect(services.inbox.receive(CO, 'th-sato', {
    channel: 'chat', messageId: `${OUTSIDER_CHANNEL}:${OUTSIDER_ROOT}`, references: [], threadRef: `slack:${OUTSIDER_CHANNEL}:${OUTSIDER_ROOT}`, sourceRef: `slack:${OUTSIDER_CHANNEL}:${OUTSIDER_ROOT}`,
    occurredAt: '2026-11-02T04:00:00.000Z', subject: null, from: { address: 'slack:U0FAKEONE' }, to: [{ address: 'slack-member:th-sato', memberId: 'th-sato' }],
  })).toBe('created')
  outsiderChatInteraction = interactionOf(`${OUTSIDER_CHANNEL}:${OUTSIDER_ROOT}`)
})

afterAll(async () => {
  await stopGoogle()
  await new Promise(r => slackServer.close(r))
  rmSync(shelfDir, { recursive: true, force: true })
})

describe('元のスレッド: read now, with the viewer\'s own permission, shown only to who reads the record', () => {
  it('the owner of the 連絡 sees the mail thread, oldest first, with each message\'s text', async () => {
    const r = await person('th-sato', 'GET', `/threads/${mailInteraction}`)
    expect(r.status, r.text).toBe(200)
    const t = r.body.data.thread
    expect(t).toMatchObject({ interactionId: mailInteraction, channel: 'email', unavailable: null, more: false })
    expect(t.messages.map((m: Json) => [m.fromAddress, m.text])).toEqual([[CLIENT, MAIL_TEXT_1], [CLIENT, MAIL_TEXT_2]])
    expect(t.messages[0].cc).toEqual([BOSS])
    // Which writing-style summary fits a reply (writing-style.ts): the mail role's connector, the other side outside.
    expect(t.writing).toEqual({ connectorId: 'google', audience: 'outside' })
  })

  it('another member and the company owner get the same 404 as a missing record (owner-only)', async () => {
    const missing = await person('th-tanaka', 'GET', '/threads/interaction-nosuch01')
    for (const user of ['th-tanaka', 'th-owner']) {
      const r = await person(user, 'GET', `/threads/${mailInteraction}`)
      expect(r.status).toBe(404)
      expect(r.body).toEqual(missing.body)
    }
    expect(missing.body.code).toBe('THREAD_NOT_FOUND')
  })

  it('the member\'s own 受信を読む off: nothing read, the reason and where to allow it', async () => {
    expect((await person('th-sato', 'PUT', '/me/google/features', { feature: 'inbox', on: false })).status).toBe(200)
    const r = await person('th-sato', 'GET', `/threads/${mailInteraction}`)
    expect(r.body.data.thread).toMatchObject({ messages: [], unavailable: { reason: 'turned-off', allow: 'google-inbox' } })
    expect((await person('th-sato', 'PUT', '/me/google/features', { feature: 'inbox', on: true })).status).toBe(200)
  })

  it('the Slack thread, read with the member\'s own token, a mention by name; their message is marked', async () => {
    const r = await person('th-sato', 'GET', `/threads/${chatInteraction}`)
    expect(r.status, r.text).toBe(200)
    expect(r.body.data.thread).toMatchObject({ channel: 'chat', unavailable: null })
    expect(r.body.data.thread.messages.map((m: Json) => m.text)).toEqual([`@佐藤 ${SLACK_TEXT}`])
    expect(r.body.data.thread.messages[0].mine).toBe(false)
    // Everyone else in the thread is of the company's workspace: Slack's 身内 summary fits a reply.
    expect(r.body.data.thread.writing).toEqual({ connectorId: 'slack', audience: 'inside' })
    expect((await person('th-tanaka', 'GET', `/threads/${chatInteraction}`)).status).toBe(404)
  })

  it('a Slack Connect thread (someone of another workspace): Slack\'s よそ summary fits', async () => {
    const r = await person('th-sato', 'GET', `/threads/${sharedInteraction}`)
    expect(r.status, r.text).toBe(200)
    expect(r.body.data.thread.messages.map((m: Json) => m.text)).toEqual(['@佐藤 THEIR-MARK-SHARED お願いします', 'SLACK-MARK-OUT 承知しました、確認します。'])
    expect(r.body.data.thread.writing).toEqual({ connectorId: 'slack', audience: 'outside' })
  })
})

describe('「（社外）」: the server marks a sender outside the company from what they cannot choose, never their name', () => {
  it('mail: an address of no company domain and no member → external; a colleague (whatever their name says), a member on free mail, the member themselves and an address of the company\'s domain → not', async () => {
    const r = await person('th-sato', 'GET', `/threads/${outsiderMailInteraction}`)
    expect(r.status, r.text).toBe(200)
    expect(r.body.data.thread.messages.map((m: Json) => [m.text, m.fromName, m.mine, m.external])).toEqual([
      ['COLLEAGUE-MARK', '田中 誠（社外）', false, false],
      ['FREE-MEMBER-MARK', 'フリー', false, false],
      ['OUTSIDER-MARK', '田中 誠', false, true],
      ['SATO-MARK', null, true, false],
      ['COMPANY-DOMAIN-MARK', '総務', false, false],
      ['NO-ADDRESS-MARK', null, false, true],
    ])
    // The older threads too: the client of acme.example is outside.
    const old = await person('th-sato', 'GET', `/threads/${mailInteraction}`)
    expect(old.body.data.thread.messages.map((m: Json) => m.external)).toEqual([true, true])
  })

  it('Slack: another workspace → external, though the guest chose a colleague\'s name; a colleague named 「（社外）」 and the member → not', async () => {
    const r = await person('th-sato', 'GET', `/threads/${outsiderChatInteraction}`)
    expect(r.status, r.text).toBe(200)
    expect(r.body.data.thread.messages.map((m: Json) => [m.fromName, m.mine, m.external])).toEqual([
      ['一ノ瀬 一', false, true],
      ['二宮【社外】（社外）', false, false],
      ['佐藤', true, false],
    ])
    // A thread of the company's own workspace: nobody is marked.
    const own = await person('th-sato', 'GET', `/threads/${chatInteraction}`)
    expect(own.body.data.thread.messages.map((m: Json) => m.external)).toEqual([false])
  })

  it('the AI\'s route carries the same marks', async () => {
    const token = (await person('th-sato', 'POST', '/me/record-tokens', { conversationId: 'conv-outsider', agent: 'claude-code', scope: 'read' })).body.data.token
    currentUser.id = null
    const res: Response = await app.request(`${PUBLIC}/api/records-ai/threads/${outsiderChatInteraction}`, { headers: { Authorization: `Bearer ${token}` } })
    expect(res.status).toBe(200)
    expect(((await res.json()) as Json).data.thread.messages.map((m: Json) => m.external)).toEqual([true, false, false])
  })
})

describe('the member\'s AI reads the thread with its record token (B4 / B5)', () => {
  async function tokenOf(user: string): Promise<string> {
    const r = await person(user, 'POST', '/me/record-tokens', { conversationId: 'conv-thread', agent: 'claude-code', scope: 'read' })
    expect(r.status, r.text).toBe(201)
    return r.body.data.token
  }
  const aiGet = async (token: string, recordId: string) => {
    currentUser.id = null
    const res: Response = await app.request(`${PUBLIC}/api/records-ai/threads/${recordId}`, { headers: { Authorization: `Bearer ${token}` } })
    return { status: res.status, body: await res.json() as Json }
  }

  it('the owner\'s AI reads it; another member\'s AI gets the 404 of a missing record; a session is not a token', async () => {
    const own = await aiGet(await tokenOf('th-sato'), mailInteraction)
    expect(own.status).toBe(200)
    expect(own.body.data.thread.messages.map((m: Json) => m.text)).toEqual([MAIL_TEXT_1, MAIL_TEXT_2])
    const other = await aiGet(await tokenOf('th-tanaka'), mailInteraction)
    expect(other.status).toBe(404)
    expect(other.body.code).toBe('THREAD_NOT_FOUND')
    expect((await call('th-sato', 'GET', `/api/records-ai/threads/${mailInteraction}`)).status).toBe(401)
  })

  it('inside a step\'s run the role is asked first: refused → 403 NOT_IN_STEP and nothing read; the role asked follows the channel', async () => {
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const runOf = (id: string, step: string, recordId: string) => {
      const at = new Date().toISOString()
      insertRun(sqliteCompanyData(db).forCompany(CO).aiRuns, {
        id, subject: { kind: 'record', id: recordId }, step, userId: 'th-sato', state: 'running', generation: 1, deviceId: 'device-th-0001', conversationId: `conv-${id}`,
        claimExpiresAt: new Date(Date.now() + 3_600_000).toISOString(), failureClass: null, failureCode: null, retryAt: null, attempts: 0,
        pluginVersion: null, stepsVersion: null, procedure: null, createdAt: at, updatedAt: at, closedAt: null,
      })
      return id
    }
    const member = { companyId: CO, userId: 'th-sato', role: 'member' }
    const asked: string[] = []
    // The route's gate (record-ai-auth connectorRoleRefusal → pluginRunGate): a business step that does not declare the role.
    const gated = (runId: string) => (r: string) => { asked.push(r); return services.pluginRunGate.allowsConnectorRole(member, runId, r) }
    const before = google.requests.length
    const refused = await services.threads.thread(member, mailInteraction, gated(runOf('th-run-1', 'sample-sales__work', mailInteraction)))
    expect(refused).toMatchObject({ ok: false, body: { code: 'NOT_IN_STEP' } })
    expect(asked).toEqual(['mail.read'])
    expect(google.requests.length).toBe(before)
    const chat = await services.threads.thread(member, chatInteraction, gated('th-run-1'))
    expect(chat).toMatchObject({ ok: false, body: { code: 'NOT_IN_STEP' } })
    expect(asked).toEqual(['mail.read', 'chat.receive'])
    // A core step's run (not a business plugin's) keeps what it had.
    const core = await services.threads.thread(member, mailInteraction, gated(runOf('th-run-2', 'inbox-triage', mailInteraction)))
    expect(core.ok).toBe(true)
  })
})

describe('a mail reply into the member\'s own conversation', () => {
  let draftId: string
  it('recipients come only from the thread (the member left out); the draft is owner-only and linked to its 連絡', async () => {
    const rec = await person('th-sato', 'POST', '/outbound-recipients', { interactionId: mailInteraction })
    expect(rec.status, rec.text).toBe(200)
    const thread = rec.body.data.recipients.filter((r: Json) => r.source === 'thread').map((r: Json) => r.email).sort()
    expect(thread).toEqual([BOSS, CLIENT])
    // Another member cannot draft a reply to Sato's own 連絡.
    expect((await person('th-tanaka', 'POST', '/outbound', { interactionId: mailInteraction, toRefs: [], subject: 'x', body: 'y' })).status).toBe(404)

    const client = rec.body.data.recipients.find((r: Json) => r.source === 'thread' && r.email === CLIENT)
    const made = await person('th-sato', 'POST', '/outbound', { interactionId: mailInteraction, toRefs: [client.ref], subject: 'Re: 見積について', body: 'ありがとうございます。確認します。' })
    expect(made.status, made.text).toBe(201)
    expect(made.body.data.draft).toMatchObject({ channel: 'email', interactionId: mailInteraction })
    draftId = made.body.data.draft.id
    // Read back, the reply's recipient keeps its source (so the send re-checks it in the thread).
    const shown = (await person('th-sato', 'GET', `/outbound/${draftId}`)).body.data.draft
    expect(shown.to.map((r: Json) => [r.email, r.source])).toEqual([[CLIENT, 'thread']])
    const row = db.prepare('SELECT personal_owner, folder FROM records WHERE company_id = ? AND id = ?').get(CO, draftId) as Json
    expect(row).toEqual({ personal_owner: 'th-sato', folder: null })
    // The card lists it as Sato's reply; nobody else sees the 連絡 at all.
    const t = await person('th-sato', 'GET', `/threads/${mailInteraction}`)
    expect(t.body.data.thread.replies).toEqual([{ id: draftId, state: 'draft', channel: 'email' }])
    // Files go only on a new mail (outbound-mail.md "Attachments"): a reply in a thread takes none.
    const file = await person('th-sato', 'POST', `/outbound/${draftId}/attachments`, { expectedVersion: 1, name: '提案書.pdf', contentBase64: Buffer.from('%PDF-1.7 x').toString('base64') })
    expect([file.status, file.body.code]).toEqual([400, 'ATTACHMENT_NOT_HERE'])
  })

  it('「確かめて送る」: into the same Gmail thread, with In-Reply-To / References; no new やりとり; the inbox hears it', async () => {
    const before = interactionCount()
    const draft = (await person('th-sato', 'GET', `/outbound/${draftId}`)).body.data.draft
    const sent = await person('th-sato', 'POST', `/outbound/${draftId}/send`, { hash: draft.hash })
    expect(sent.status, sent.text).toBe(200)
    expect(sent.body.data.outcome).toBe('sent')
    const out = google.sent.at(-1)!
    expect(out.threadId).toBe('thmail0001')
    expect(out.headers['in-reply-to']).toBe('<m2@acme.example>')
    expect(out.headers.references.replace(/\s+/g, ' ')).toBe('<m1@acme.example> <m2@acme.example>')
    expect(out.to).toEqual([CLIENT])
    expect(interactionCount()).toBe(before)
    const heard = db.prepare("SELECT interaction_id, direction FROM inbox_messages WHERE company_id = ? AND direction = 'out'").all(CO) as Json[]
    expect(heard).toEqual([{ interaction_id: mailInteraction, direction: 'out' }])
  })
})

describe('a reply whose thread cannot be read is not sent, and says what would let it go', () => {
  const CONSENT = '返事の宛先を確かめるには、Google で「受信を読む」の許可が要ります。「設定」→「Google」の［受信を読む許可も足す］を押してから、もう一度送ってください。何も送っていません。'
  const TEMPORARY = 'いまは宛先の出どころ（返事をするメール）を読めず、宛先を確かめられないため送れません。少し待ってから、もう一度送ってください。'
  let draft: Json
  beforeAll(async () => {
    const rec = await person('th-sato', 'POST', '/outbound-recipients', { interactionId: mailInteraction })
    const client = rec.body.data.recipients.find((r: Json) => r.source === 'thread' && r.email === CLIENT)
    const made = await person('th-sato', 'POST', '/outbound', { interactionId: mailInteraction, toRefs: [client.ref], subject: 'Re: 見積について', body: '追ってご連絡します。' })
    expect(made.status, made.text).toBe(201)
    draft = made.body.data.draft
  })
  const press = async () => {
    const before = google.sent.length
    const r = await person('th-sato', 'POST', `/outbound/${draft.id}/send`, { hash: draft.hash })
    expect([r.status, r.body.code]).toEqual([409, 'RECIPIENTS_UNVERIFIABLE'])
    expect(google.sent.length).toBe(before)
    return r.body
  }

  it('Gmail not answering is temporary: wait and press again', async () => {
    // A read is tried three times before it gives up.
    google.faults.failOn('/gmail/v1/users/me/threads', 3, 500, 'backendError')
    const body = await press()
    expect(body.error).toBe(TEMPORARY)
    expect(body.needsGoogleConsent).toBeUndefined()
  })

  it('a 403 while the permission is held (Google\'s own side) is not called a missing permission', async () => {
    google.faults.failOn('/gmail/v1/users/me/threads', 1, 403, 'insufficientPermissions')
    const body = await press()
    expect(body.error).toBe(TEMPORARY)
    expect(body.needsGoogleConsent).toBeUndefined()
  })

  it('the member turned 受信を読む off: where to turn it on', async () => {
    expect((await person('th-sato', 'PUT', '/me/google/features', { feature: 'inbox', on: false })).status).toBe(200)
    expect((await press()).error).toBe('返事の宛先を確かめるには「受信を読む」が要ります。「設定」の「AI に任せること」で「受信を読む」をオンにしてから、もう一度送ってください。何も送っていません。')
    expect((await person('th-sato', 'PUT', '/me/google/features', { feature: 'inbox', on: true })).status).toBe(200)
  })

  it('the grant holds no permission to read (allowed again for sending only): says so and asks the app for it', async () => {
    expect((await person('th-sato', 'DELETE', '/me/google')).status).toBe(200)
    google.signIn({ email: EMAILS['th-sato'], withholdScopes: ['https://www.googleapis.com/auth/gmail.readonly'] })
    const r = await person('th-sato', 'POST', '/me/google/connect', { features: ['mail'] })
    const res = await fetch(r.body.data.authorizeUrl, { redirect: 'manual' })
    expect((await call(null, 'GET', `/api/oauth/google/callback${new URL(res.headers.get('location')!).search}`)).status).toBe(200)
    const body = await press()
    expect(body.error).toBe(CONSENT)
    expect(body.needsGoogleConsent).toBe('inbox')
    // Allowed: the same draft goes.
    await allowGoogle('th-sato', ['inbox'])
    // The thread already holds her earlier reply, so the second says why.
    const sent = await person('th-sato', 'POST', `/outbound/${draft.id}/send`, { hash: draft.hash, resendReason: '追ってのご連絡のため' })
    expect(sent.body.data?.outcome, sent.text).toBe('sent')
  })
})

describe('a Slack reply into the thread', () => {
  let draftId: string
  let replyRequestId: string
  it('a reply has a body only: recipients are refused; the thread is fixed with the draft', async () => {
    // Her AI judged it 「返事が要る」 and has not drafted yet (preparing): she writes the reply herself on the 連絡's card.
    const sato = { companyId: CO, userId: 'th-sato', role: 'member' as const }
    const judged = services.inbox.judge(sato, { id: 'th-sato', kind: 'ai', source: 'claude-code', conversationId: 'conv-1', runId: null }, chatInteraction, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })
    expect(judged.ok, JSON.stringify(judged)).toBe(true)
    replyRequestId = (judged as { ok: true; value: { replyRequestId: string } }).value.replyRequestId
    const withTo = await person('th-sato', 'POST', '/outbound', { interactionId: chatInteraction, toRefs: ['r000000000000000000000000'], body: 'x' })
    expect(withTo.status).toBe(400)
    const made = await person('th-sato', 'POST', '/outbound', { interactionId: chatInteraction, body: '@一ノ瀬 一 さん、確認して返します。' })
    expect(made.status, made.text).toBe(201)
    expect(made.body.data.draft).toMatchObject({ channel: 'slack', interactionId: chatInteraction, to: [], cc: [], subject: '' })
    draftId = made.body.data.draft.id
    // The 連絡's card lists the draft she made as its reply (contact view, inbox.md "One contact").
    const contact = services.contactThreads.view(sato, chatInteraction)
    expect(contact.ok && contact.value.replyRequests.find(r => r.id === replyRequestId)?.drafts.map(d => d.id)).toEqual([draftId])
    const file = await person('th-sato', 'POST', `/outbound/${draftId}/attachments`, { expectedVersion: 1, name: '提案書.pdf', contentBase64: Buffer.from('%PDF-1.7 x').toString('base64') })
    expect([file.status, file.body.code]).toEqual([400, 'ATTACHMENT_NOT_HERE'])
  })

  it('返事を送る off: nothing posted; on: posted once into the thread as the member, @name of the thread as a mention', async () => {
    const draft = (await person('th-sato', 'GET', `/outbound/${draftId}`)).body.data.draft
    const before = slack.posted.length
    const member = { companyId: CO, userId: 'th-sato', role: 'member' }
    expect((await services.slackConnector.setFeature(member, { feature: 'reply', on: false })).ok).toBe(true)
    const off = await person('th-sato', 'POST', `/outbound/${draftId}/send`, { hash: draft.hash })
    expect(off.status).toBe(409)
    expect(off.body.code).toBe('SLACK_FEATURE_OFF')
    expect(slack.posted.length).toBe(before)
    expect((await services.slackConnector.setFeature(member, { feature: 'reply', on: true })).ok).toBe(true)

    const sent = await person('th-sato', 'POST', `/outbound/${draftId}/send`, { hash: draft.hash })
    expect(sent.status, sent.text).toBe(200)
    // The approved text went, its @name of the thread's author as Slack's mention; the draft as approved stays.
    expect(slack.posted.slice(before)).toEqual([{ teamId: 'T0DIV', by: 'U0SATO', channel: SLACK_CHANNEL, text: '<@U0ONE> さん、確認して返します。', threadTs: SLACK_ROOT }])
    const after = (await person('th-sato', 'GET', `/outbound/${draftId}`)).body.data.draft
    expect([after.body, after.hash]).toEqual(['@一ノ瀬 一 さん、確認して返します。', draft.hash])
    const again = await person('th-sato', 'POST', `/outbound/${draftId}/send`, { hash: draft.hash })
    expect(again.body.code).toBe('NOT_DRAFT')
    expect(slack.posted.length).toBe(before + 1)
    // The member's own reply now shows in the thread, marked as theirs.
    const t = await person('th-sato', 'GET', `/threads/${chatInteraction}`)
    expect(t.body.data.thread.messages.at(-1)).toMatchObject({ mine: true, text: '@一ノ瀬 一 さん、確認して返します。' })
    // A reply she wrote herself moves the 返事のお願い exactly as an AI draft's send does: our reply heard in the thread, the
    // AI's turn to check it (memberReply ai_checks, inbox.md "The thread went on").
    const rr = db.prepare('SELECT state, fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, replyRequestId) as Json
    expect(rr.state).toBe('checking')
    expect(JSON.parse(rr.fields as string).trigger_kind).toBe('our_reply')
  })

  for (const [n, after] of [[1, '500'], [2, 'dropped'], [3, 'garbled']] as const) {
    it(`Slack が受け取った後に答えが消えても、二度と送らない（#1279）— Slack took the reply but its answer was lost (${after}): 「届いたか分かりません」, posted once — never posted again — and the person settles it`, async () => {
      const root = `179340090${n}.000100`
      expect(services.inbox.receive(CO, 'th-sato', {
        channel: 'chat', messageId: `${SLACK_CHANNEL}:${root}`, references: [], threadRef: `slack:${SLACK_CHANNEL}:${root}`, sourceRef: `slack:${SLACK_CHANNEL}:${root}`,
        occurredAt: ts(), subject: null, from: { address: 'slack:U0ONE' }, to: [{ address: 'slack-member:th-sato', memberId: 'th-sato' }],
      })).toBe('created')
      const made = await person('th-sato', 'POST', '/outbound', { interactionId: interactionOf(`${SLACK_CHANNEL}:${root}`), body: `答えが返らなかった返事です（${after}）。` })
      expect(made.status, made.text).toBe(201)
      const draft = made.body.data.draft
      const before = slack.posted.length
      slack.faults.afterPost.push(after)
      const sent = await person('th-sato', 'POST', `/outbound/${draft.id}/send`, { hash: draft.hash })
      expect(sent.status, sent.text).toBe(200)
      expect(sent.body.data).toMatchObject({ outcome: 'unknown', message: expect.stringContaining('Slack のスレッドを確かめてください') })
      // Posted once: the Slack client sends a write once, whatever came back.
      expect(slack.posted.length).toBe(before + 1)
      expect(slack.faults.afterPost).toEqual([])
      // Pressing again posts nothing.
      const again = await person('th-sato', 'POST', `/outbound/${draft.id}/send`, { hash: draft.hash })
      expect(again.body.code).toBe('NOT_DRAFT')
      expect(slack.posted.length).toBe(before + 1)
      // The person looked at the thread: 送られていた.
      const settled = await person('th-sato', 'POST', `/outbound/${draft.id}/resolve`, { sent: true })
      expect(settled.body.data?.draft.state, settled.text).toBe('sent')
      expect(slack.posted.length).toBe(before + 1)
    })
  }
})

describe('「わたしの書き方に合わせる」: the member\'s own sent mail, handed to their PC', () => {
  it('only with their own 受信を読む: their own words, 身内 / よそ by the company\'s domain, the quoted part cut off', async () => {
    const sources = await person('th-sato', 'GET', '/me/writing-sources')
    // Slack could also read her own messages of the last months once she adds that permission (not granted yet).
    expect(sources.body.data.sources).toEqual([{ connectorId: 'google', label: 'Google Workspace', readable: true }, { connectorId: 'slack', label: 'Slack', readable: true, history: 'not-granted' }])
    // The reply ACB sent for her (「確かめて送る」 above) sits in her Sent label like her own: never a sample.
    const acbSent = google.sent.find(m => m.threadId === 'thmail0001')!
    google.deliver({
      id: acbSent.id, threadId: 'thmail0001', account: GOOGLE_SEED.member, labelIds: ['SENT'], receivedAt: new Date(Date.now() - 3_600_000).toISOString(),
      headers: { From: GOOGLE_SEED.member, To: CLIENT, Subject: 'Re: 見積について', 'Message-ID': '<gmail-made@mail.gmail.com>', 'In-Reply-To': '<m2@acme.example>' }, text: 'ACB-SENT-MARK AI の下書きです',
    })
    const r = await person('th-sato', 'GET', '/me/writing-sources/google/samples')
    expect(r.status, r.text).toBe(200)
    expect(r.text).not.toContain('ACB-SENT-MARK')
    expect(r.text).not.toContain('NEW-MAIL-MARK')
    expect(r.body.data.samples.map((x: Json) => [x.audience, x.text])).toEqual([
      ['outside', 'いつもお世話になっております。WRITING-MARK-OUT'],
      ['inside', 'お疲れさまです。WRITING-MARK-IN 了解です！'],
    ])
    expect(r.text).not.toContain('QUOTED-MARK-THEIRS')
    // Tanaka allowed nothing: nothing of his is read, and never Sato's.
    expect((await person('th-tanaka', 'GET', '/me/writing-sources')).body.data.sources).toEqual([{ connectorId: 'google', label: 'Google Workspace', readable: false }, { connectorId: 'slack', label: 'Slack', readable: false }])
    const tanaka = await person('th-tanaka', 'GET', '/me/writing-sources/google/samples')
    expect([tanaka.status, tanaka.body.code]).toEqual([409, 'WRITING_SOURCE_NOT_READABLE'])
  })

  it('her 受信を読む off: refused before anything leaves; another connector\'s id is the one 404', async () => {
    expect((await person('th-sato', 'PUT', '/me/google/features', { feature: 'inbox', on: false })).status).toBe(200)
    const before = google.requests.length
    const r = await person('th-sato', 'GET', '/me/writing-sources/google/samples')
    expect([r.status, r.body.code]).toEqual([409, 'WRITING_SOURCE_NOT_READABLE'])
    expect(google.requests.slice(before).filter(q => q.path.includes('/gmail/'))).toEqual([])
    expect((await person('th-sato', 'PUT', '/me/google/features', { feature: 'inbox', on: true })).status).toBe(200)
    const other = await person('th-sato', 'GET', '/me/writing-sources/hubspot/samples')
    expect([other.status, other.body.code]).toEqual([404, 'WRITING_SOURCE_NOT_FOUND'])
  })

  it('Slack: only the places ACB took in for her, her own plain messages, 身内 / よそ by workspace', async () => {
    slack.reads.length = 0
    const r = await person('th-sato', 'GET', '/me/writing-sources/slack/samples')
    expect(r.status, r.text).toBe(200)
    const samples = r.body.data.samples.map((x: Json) => [x.audience, x.text])
    expect(samples).toContainEqual(['outside', 'SLACK-MARK-OUT 承知しました、確認します。'])
    // A mention becomes 「@Slack の人」: no name is looked up for a sample.
    expect(samples).toContainEqual(['inside', 'SLACK-MARK-IN りょうかいです〜 @Slack の人 にも共有します'])
    // The reply ACB posted for her into that thread (「確かめて送る」 above) is the AI's draft: never a sample.
    expect(r.text).not.toContain('確認して返します')
    // Never another's words, a join notice, a bot's line, or a DM ACB never took anything in from.
    for (const mark of ['THEIR-MARK', 'SLACK-MARK-JOIN', 'SLACK-MARK-BOT', 'SLACK-MARK-NEVER', 'THREAD-MARK-SLACK']) expect(r.text).not.toContain(mark)
    expect(slack.reads).not.toContain('conversations.history:D0NEVER')
    expect(slack.reads).toContain(`conversations.history:${SATO_DM}`)
    // Tanaka allowed no Slack: nothing of his is read.
    const tanaka = await person('th-tanaka', 'GET', '/me/writing-sources/slack/samples')
    expect([tanaka.status, tanaka.body.code]).toEqual([409, 'WRITING_SOURCE_NOT_READABLE'])
  })

  it('Slack with her 受信を読む off, or her 読む turned off: refused before anything is read', async () => {
    const member = { companyId: CO, userId: 'th-sato', role: 'member' }
    for (const [off, on] of [
      [() => person('th-sato', 'PUT', '/me/google/features', { feature: 'inbox', on: false }), () => person('th-sato', 'PUT', '/me/google/features', { feature: 'inbox', on: true })],
      [() => services.slackConnector.setFeature(member, { feature: 'read', on: false }), () => services.slackConnector.setFeature(member, { feature: 'read', on: true })],
    ] as const) {
      await off()
      slack.reads.length = 0
      const r = await person('th-sato', 'GET', '/me/writing-sources/slack/samples')
      expect([r.status, r.body.code]).toEqual([409, 'WRITING_SOURCE_NOT_READABLE'])
      expect(slack.reads).toEqual([])
      await on()
    }
    expect((await person('th-sato', 'GET', '/me/writing-sources/slack/samples')).status).toBe(200)
  })
})

describe('「わたしの書き方に合わせる」: Slack\'s history read (自分が送ったメッセージを探す)', () => {
  const after = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10)
  const history = (page = '1') => person('th-sato', 'GET', `/me/writing-sources/slack/history?after=${after}&page=${page}`)

  it('not granted: the route says only the history is off and nothing is searched', async () => {
    slack.searches.length = 0
    const r = await history()
    expect([r.status, r.body.code]).toEqual([409, 'WRITING_HISTORY_OFF'])
    expect(slack.searches).toEqual([])
  })

  it('granted: one fixed search of her own messages; hers only, no name of a person or channel, ACB\'s reply never, no-store', async () => {
    await allowSlack('th-sato', 'U0SATO', ['read', 'reply', 'own_history'])
    const sources = await person('th-sato', 'GET', '/me/writing-sources')
    expect(sources.body.data.sources.find((s: Json) => s.connectorId === 'slack').history).toBe('on')
    slack.searches.length = 0
    const r = await history()
    expect(r.status, r.text).toBe(200)
    expect(r.headers.get('cache-control')).toBe('no-store')
    expect(slack.searches).toEqual([{ query: `from:<@U0SATO> after:${after}`, sort: 'timestamp', sort_dir: 'desc', count: '100', page: '1' }])
    const samples = r.body.data.samples.map((x: Json) => [x.audience, x.text])
    expect(samples).toContainEqual(['outside', 'SLACK-MARK-OUT 承知しました、確認します。'])
    expect(samples).toContainEqual(['inside', 'SLACK-MARK-IN りょうかいです〜 @Slack の人 にも共有します'])
    for (const mark of ['THEIR-MARK', 'SLACK-MARK-JOIN', 'SLACK-MARK-BOT', '確認して返します', '二宮']) expect(r.text).not.toContain(mark)
    // A conversation's key, never its id.
    for (const s of r.body.data.samples) expect(s.place).toMatch(/^[0-9a-f]{16}$/)
    expect(r.text).not.toContain(SATO_DM)
    expect(r.body.data).toMatchObject({ connectorId: 'slack', next: null })
  })

  it('turned off for her account: refused with nothing searched, and on again', async () => {
    const off = await person('th-sato', 'PUT', '/me/writing-history', { on: false })
    expect(off.status, off.text).toBe(200)
    expect(off.body.data.sources.find((s: Json) => s.connectorId === 'slack').history).toBe('off')
    slack.searches.length = 0
    expect((await history()).body.code).toBe('WRITING_HISTORY_OFF')
    expect(slack.searches).toEqual([])
    expect((await person('th-sato', 'PUT', '/me/writing-history', { on: true })).status).toBe(200)
    expect((await history()).status).toBe(200)
  })

  it('Slack busy: 429 with how long to wait, never shorter than Slack said; bad input 400 before Slack is asked', async () => {
    slack.faults.searchRateLimited = 1
    slack.faults.retryAfter = 40
    const r = await history()
    expect([r.status, r.body.code, r.body.retryAfterSeconds]).toEqual([429, 'WRITING_SOURCE_BUSY', 40])
    expect(r.headers.get('retry-after')).toBe('40')
    slack.searches.length = 0
    for (const q of ['?after=yesterday&page=1', `?after=${after}&page=0`, `?after=${after}`]) {
      expect((await person('th-sato', 'GET', `/me/writing-sources/slack/history${q}`)).body.code).toBe('WRITING_HISTORY_BAD')
    }
    expect(slack.searches).toEqual([])
  })
})

describe('nothing of a thread is kept', () => {
  it('no table and no log line holds a thread\'s text', () => {
    const all = everyTable()
    const logs = logLines.join('\n')
    for (const mark of ['THREAD-MARK-ONE', 'THREAD-MARK-TWO', 'THREAD-MARK-SLACK', 'WRITING-MARK-IN', 'WRITING-MARK-OUT', 'SLACK-MARK-IN', 'SLACK-MARK-OUT', 'THEIR-MARK']) {
      expect(all).not.toContain(mark)
      expect(logs).not.toContain(mark)
    }
  })
})

describe('a meeting time the AI chose for a reply goes with the draft to the calendar step (inbox.md "A meeting time the AI chose for a reply")', () => {
  const sato = { companyId: CO, userId: 'th-sato', role: 'member' as const }
  const aiActor = { kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-slot' }
  // A week ahead in company time: the slot the AI chose from her free time.
  const DATE = new Date(Date.now() + 7 * 86_400_000 + 9 * 3_600_000).toISOString().slice(0, 10)
  const SLOT = { date: DATE, start: '10:00', end: '10:30' }
  const SLOT_START = Date.parse(`${DATE}T10:00:00+09:00`)
  let n = 0
  // 予定を入れる allowed (her own calendar's write permission): only then is a time settled at all.
  beforeAll(async () => { await allowGoogle('th-sato', ['mail', 'inbox', 'minutes']) })
  /** A new mail of a new conversation for Sato, judged 「返事が要る」 by her AI: her reply will answer hers. */
  async function asking(): Promise<string> {
    const k = ++n
    google.deliver({ id: `slot${k}`, threadId: `thslot000${k}`, account: GOOGLE_SEED.member, labelIds: ['INBOX'], receivedAt: ts(),
      headers: { From: CLIENT, To: GOOGLE_SEED.member, Subject: '打ち合わせの日程', 'Message-ID': `<slot${k}@acme.example>` }, text: '来週ご都合のよい時間を教えてください。' })
    expect(services.inbox.receive(CO, 'th-sato', {
      channel: 'email', messageId: `<slot${k}@acme.example>`, references: [], threadRef: `gmail:thslot000${k}`, sourceRef: `gmail:slot${k}`,
      occurredAt: ts(), subject: '打ち合わせの日程', from: { address: CLIENT }, to: [{ address: GOOGLE_SEED.member }],
    })).toBe('created')
    const id = interactionOf(`<slot${k}@acme.example>`)
    const judged = services.inbox.judge(sato, { id: 'th-sato', ...aiActor, runId: null }, id, { expectedVersion: 1, outcome: 'reply', reason: '日程の相談' })
    expect(judged.ok, JSON.stringify(judged)).toBe(true)
    return id
  }
  const scheduleRow = (id: string) => (db.prepare('SELECT state, start_ms FROM inbox_schedules WHERE company_id = ? AND interaction_id = ?').get(CO, id) ?? null) as Json
  async function threadRef(interactionId: string): Promise<string> {
    const rec = await person('th-sato', 'POST', '/outbound-recipients', { interactionId })
    return rec.body.data.recipients.find((r: Json) => r.source === 'thread' && r.email === CLIENT).ref
  }
  async function aiDraft(interactionId: string, extra: Record<string, unknown> = {}) {
    const made = await services.outboundMail.create(sato, aiActor, { interactionId, toRefs: [await threadRef(interactionId)], subject: 'Re: 打ち合わせの日程', body: `${DATE} 10:00〜10:30 でいかがでしょうか。`, ...extra })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    return made.value.draft as Json
  }
  async function send(draftId: string, extra: Record<string, unknown> = {}) {
    const draft = (await person('th-sato', 'GET', `/outbound/${draftId}`)).body.data.draft
    const sent = await person('th-sato', 'POST', `/outbound/${draftId}/send`, { hash: draft.hash, ...extra })
    expect(sent.body.data?.outcome, sent.text).toBe('sent')
  }

  it('sent as the AI wrote it: that time is the slot (not a reading of the sent text)', async () => {
    const id = await asking()
    const d = await aiDraft(id, { schedule: SLOT })
    expect(scheduleRow(id)).toBeNull()
    // Shown on the card she confirms: the time goes on her calendar once sent — and the card says so only because it will
    // (her reply answers a 返事のお願い of hers, 自動で進める on, the calendar allowed: audit H04).
    expect(d.schedule).toEqual(SLOT)
    expect(d.scheduleOnCalendar).toBe(true)
    await send(d.id)
    const row = scheduleRow(id)
    expect(row.start_ms).toBe(SLOT_START)
    expect(row.state).not.toBe('reading')
  })

  it('the AI changed only the time: a new hash — the card she confirmed before cannot send it', async () => {
    const id = await asking()
    const d = await aiDraft(id, { schedule: SLOT })
    const later = { ...SLOT, start: '14:00', end: '15:00' }
    const again = await services.outboundMail.update(sato, aiActor, d.id, { expectedVersion: d.version, schedule: later })
    expect(again.ok, JSON.stringify(again)).toBe(true)
    expect(again.value.draft.hash).not.toBe(d.hash)
    const stale = await person('th-sato', 'POST', `/outbound/${d.id}/send`, { hash: d.hash })
    expect(stale.body.data?.outcome).not.toBe('sent')
    expect(scheduleRow(id)).toBeNull()
  })

  it('the AI rewrote it and gave the time again: the last version\'s time goes', async () => {
    const id = await asking()
    const d = await aiDraft(id, { schedule: SLOT })
    const later = { ...SLOT, start: '14:00', end: '15:00' }
    const again = await services.outboundMail.update(sato, aiActor, d.id, { expectedVersion: d.version, body: `${DATE} 14:00〜15:00 でいかがでしょうか。`, schedule: later })
    expect(again.ok, JSON.stringify(again)).toBe(true)
    await send(d.id)
    expect(scheduleRow(id).start_ms).toBe(Date.parse(`${DATE}T14:00:00+09:00`))
  })

  it('she edited the reply before sending: no time goes with it — her AI reads the sent reply as before', async () => {
    const id = await asking()
    const d = await aiDraft(id, { schedule: SLOT })
    const edited = await person('th-sato', 'PUT', `/outbound/${d.id}`, { expectedVersion: d.version, body: '11:00〜11:30 に変えてもよろしいでしょうか。' })
    expect(edited.status, edited.text).toBe(200)
    expect(edited.body.data.draft.schedule).toBeUndefined()
    await send(d.id)
    expect(scheduleRow(id)).toEqual({ state: 'reading', start_ms: null })
  })

  it('candidates only (no time chosen): nothing goes with it', async () => {
    const id = await asking()
    const d = await aiDraft(id)
    await send(d.id)
    expect(scheduleRow(id)).toEqual({ state: 'reading', start_ms: null })
  })

  it('a Slack reply carries it the same way; one that answers nothing of hers (already answered) settles nothing', async () => {
    const made = await services.outboundMail.create(sato, aiActor, { interactionId: chatInteraction, body: `${DATE} 10:00〜10:30 でお願いします。`, schedule: SLOT })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    expect(made.value.draft.schedule).toEqual(SLOT)
    // Nothing of hers to answer: the card never says the time will go on her calendar (audit H04).
    expect(made.value.draft.scheduleOnCalendar).toBe(false)
    // This 連絡 was answered before in this file: a second reply goes with a reason, and is no answer to a request of hers.
    await send(made.value.draft.id, { resendReason: '日程の返事' })
    expect(scheduleRow(chatInteraction)).toBeNull()
  })

  it('her 自動で進める off: the card says the time will not go on her calendar, and it does not (audit H04)', async () => {
    const id = await asking()
    expect((await services.workSwitches.set(sato, { switch: 'autoRun', on: false })).ok).toBe(true)
    try {
      const d = await aiDraft(id, { schedule: SLOT })
      expect(d.schedule).toEqual(SLOT)
      expect(d.scheduleOnCalendar).toBe(false)
      await send(d.id)
      expect(scheduleRow(id)?.start_ms ?? null).toBeNull()
    } finally {
      await services.workSwitches.set(sato, { switch: 'autoRun', on: true })
    }
  })

  it('a second message came in the thread from someone her reply does not go to: not an answer of hers, so the card promises nothing (audit H04)', async () => {
    const id = await asking()
    const k = n
    expect(services.inbox.receive(CO, 'th-sato', {
      channel: 'email', messageId: `<slot${k}b@acme.example>`, references: [`<slot${k}@acme.example>`], threadRef: `gmail:thslot000${k}`, sourceRef: `gmail:slot${k}b`,
      occurredAt: ts(), subject: 'Re: 打ち合わせの日程', from: { address: 'someone-else@client.example' }, to: [{ address: GOOGLE_SEED.member }],
    })).toBe('continued')
    const d = await aiDraft(id, { schedule: SLOT })
    expect(d.scheduleOnCalendar).toBe(false)
    await send(d.id)
    expect(scheduleRow(id)).toBeNull()
  })

  it('a time only the drafting AI gives, of its form, one the calendar step would take: else refused, nothing made', async () => {
    const id = await asking()
    const base = { interactionId: id, toRefs: [await threadRef(id)], subject: 'Re: 打ち合わせの日程', body: 'b' }
    const before = (db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'outbound_message'").get(CO) as Json).n
    const byPerson = await person('th-sato', 'POST', '/outbound', { ...base, schedule: SLOT })
    expect([byPerson.status, byPerson.body.code]).toEqual([400, 'MAIL_INVALID'])
    for (const bad of [{ ...SLOT, start: '25:00' }, { ...SLOT, who: 'x' }, { ...SLOT, date: '2020-01-06' }, { ...SLOT, end: '18:30' }, 'tomorrow']) {
      const r = await services.outboundMail.create(sato, aiActor, { ...base, schedule: bad })
      expect(r.ok === false && r.body.code, JSON.stringify(bad)).toBe('MAIL_INVALID')
    }
    expect((db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'outbound_message'").get(CO) as Json).n).toBe(before)
  })
})

/**
 * 「返事の下調べ」 and the draft (owner decision 2026-12-18): the server checks every AI draft against the records about
 * what it answers, on every way one is made or changed (each path below — a mail reply, a Slack reply, a new version of
 * either), keeps what the AI looked up with the version, and shows it only to its author. A person's draft is theirs.
 */
describe('返事の下書きは調べてから書く（サーバーの確かめ）', () => {
  const sato = { companyId: CO, userId: 'th-sato', role: 'member' as const }
  const aiActor = { kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-basis' }
  /** Internal: what the member's own やること about the message says (never to be pasted into the reply). */
  const INTERNAL = '値引きは二割までなら社長の了承なしで出せると営業部で決めている'
  let task: string
  let chatTask: string
  const drafts = () => (db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'outbound_message'").get(CO) as Json).n
  async function threadRef(interactionId: string): Promise<string> {
    const rec = await person('th-sato', 'POST', '/outbound-recipients', { interactionId })
    return rec.body.data.recipients.find((r: Json) => r.source === 'thread' && r.email === CLIENT).ref
  }
  const madeTask = (interactionId: string) => {
    const made = services.recordEngine.create(sato, { kind: 'human' }, { type: 'task', title: INTERNAL, personal: true, links: { interaction: [interactionId] } })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    return (made as { ok: true; value: { record: { id: string } } }).value.record.id
  }
  beforeAll(async () => {
    await allowGoogle('th-sato', ['mail', 'inbox', 'minutes'])
    task = madeTask(mailInteraction)
    chatTask = madeTask(chatInteraction)
  })

  it('社内の記録の文がそのまま入った下書きは断る（メールの返事・Slack の返事・直した版、どの道でも） — refused on every path, nothing written', async () => {
    const copied = `ご連絡ありがとうございます。${INTERNAL.slice(0, 20)}ので、ご安心ください。`
    const before = drafts()
    const mail = await services.outboundMail.create(sato, aiActor, { interactionId: mailInteraction, toRefs: [await threadRef(mailInteraction)], subject: 'Re: 見積について', body: copied })
    expect(mail.ok === false && mail.body.code, JSON.stringify(mail)).toBe('DRAFT_COPIES_RECORD')
    expect(mail.ok === false && String(mail.body.error)).toContain('言い換える')
    const slack = await services.outboundMail.create(sato, aiActor, { interactionId: chatInteraction, body: copied })
    expect(slack.ok === false && slack.body.code).toBe('DRAFT_COPIES_RECORD')
    // A record's id in the words is refused too (meaningless outside, and the company's own).
    const named = await services.outboundMail.create(sato, aiActor, { interactionId: chatInteraction, body: `${chatTask} の件、確認します。` })
    expect(named.ok === false && named.body.code).toBe('DRAFT_COPIES_RECORD')
    expect(drafts()).toBe(before)
    // The same words said in its own way go.
    const fine = await services.outboundMail.create(sato, aiActor, { interactionId: mailInteraction, toRefs: [await threadRef(mailInteraction)], subject: 'Re: 見積について', body: 'お見積りの件、社内で確認のうえ改めてご連絡します。' })
    expect(fine.ok, JSON.stringify(fine)).toBe(true)
    const chat = await services.outboundMail.create(sato, aiActor, { interactionId: chatInteraction, body: '確認して返します。' })
    expect(chat.ok, JSON.stringify(chat)).toBe(true)
    // A new version by the AI is checked again (mail and Slack), and refused with the draft unchanged.
    for (const d of [fine, chat]) {
      if (!d.ok) continue
      const again = await services.outboundMail.update(sato, aiActor, d.value.draft.id, { expectedVersion: d.value.draft.version, body: copied })
      expect(again.ok === false && again.body.code).toBe('DRAFT_COPIES_RECORD')
      expect((await person('th-sato', 'GET', `/outbound/${d.value.draft.id}`)).body.data.draft.version).toBe(d.value.draft.version)
    }
  })

  it('返事のお願い・やることから調べたものも、連絡への下書きの確かめに入る — what the turn looked up from its own record counts too', async () => {
    // The やること made from the message is filed under a project the message itself does not name.
    const project = services.recordEngine.create(sato, { kind: 'human' }, { type: 'project', title: '社内だけの値引き交渉プロジェクト（上限二割）', personal: true })
    expect(project.ok, JSON.stringify(project)).toBe(true)
    const projectId = (project as { ok: true; value: { record: { id: string } } }).value.record.id
    const linked = services.recordEngine.create(sato, { kind: 'human' }, { type: 'task', title: '先方へ回答する', personal: true, links: { interaction: [mailInteraction], bundle: [projectId] } })
    expect(linked.ok, JSON.stringify(linked)).toBe(true)
    const r = await services.outboundMail.create(sato, aiActor, { interactionId: mailInteraction, toRefs: [await threadRef(mailInteraction)], subject: 'Re: 見積について', body: '社内だけの値引き交渉プロジェクトの件で' })
    expect(r.ok === false && r.body.code, JSON.stringify(r)).toBe('DRAFT_COPIES_RECORD')
  })

  it('本人が自分で書いた下書きは確かめない（本人の言葉） — a person\'s own draft is theirs', async () => {
    const own = await person('th-sato', 'POST', '/outbound', { interactionId: chatInteraction, body: `社内メモ：${INTERNAL}` })
    expect(own.status, own.text).toBe(201)
    // No basis is shown for a draft nobody's AI wrote.
    expect(own.body.data.draft.basis).toBeUndefined()
  })

  it('調べたことは下書きと一緒に残り、本人にだけ見える（読めるものだけ・本文には入らない） — the basis is kept and shown to its author only', async () => {
    const made = await services.outboundMail.create(sato, aiActor, {
      interactionId: mailInteraction, toRefs: [await threadRef(mailInteraction)], subject: 'Re: 見積について', body: 'お見積りは来週お送りします。',
      basis: { sources: [task, 'task-notlookedup01'], unconfirmed: ['送る日（社内でまだ決まっていない）'], leftOut: ['値引きの上限（社内の決まり）'] },
    })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    if (!made.ok) return
    const d = made.value.draft as Json
    // Only a source the look-up answered for her (a made-up id is dropped).
    expect(d.basis).toEqual({ lookedUp: true, sources: [{ id: task, kind: 'task', title: INTERNAL }], unconfirmed: ['送る日（社内でまだ決まっていない）'], leftOut: ['値引きの上限（社内の決まり）'] })
    // The body is what the AI wrote: nothing of the basis is in what would be sent.
    expect(d.body).toBe('お見積りは来週お送りします。')
    const row = db.prepare('SELECT basis_json FROM outbound_mail_versions WHERE company_id = ? AND message_id = ?').get(CO, d.id) as Json
    expect(JSON.parse(row.basis_json).sources).toEqual([{ id: task, kind: 'task' }])
    // A version that gives none keeps the one before (her AI's, and her own edit too).
    const byAi = await services.outboundMail.update(sato, aiActor, d.id, { expectedVersion: d.version, body: 'お見積りは来週お送りいたします。' })
    expect(byAi.ok && (byAi.value.draft as Json).basis.sources.map((s: Json) => s.id), JSON.stringify(byAi)).toEqual([task])
    const edited = await person('th-sato', 'PUT', `/outbound/${d.id}`, { expectedVersion: d.version + 1, body: 'お見積りは来週中にお送りします。' })
    expect(edited.status, edited.text).toBe(200)
    expect(edited.body.data.draft.basis.sources.map((s: Json) => s.id)).toEqual([task])
    // A source she can no longer read: left out, and the AI's own lines with it (they may tell of it).
    db.prepare('UPDATE records SET removed_at = ? WHERE company_id = ? AND id = ?').run(new Date().toISOString(), CO, task)
    expect((await person('th-sato', 'GET', `/outbound/${d.id}`)).body.data.draft.basis).toEqual({ lookedUp: true, sources: [], unconfirmed: [], leftOut: [] })
    db.prepare('UPDATE records SET removed_at = NULL WHERE company_id = ? AND id = ?').run(CO, task)
    // Retention takes it with the body, and nothing is shown once the body is gone.
    ;(await import('../../src/adapters/sqlite/company-data')).sqliteCompanyData(db).forCompany(CO).outbound.markBodyDeleted(d.id, new Date().toISOString())
    expect((db.prepare('SELECT COUNT(*) AS n FROM outbound_mail_versions WHERE company_id = ? AND message_id = ? AND basis_json IS NOT NULL').get(CO, d.id) as Json).n).toBe(0)
    // Also when a column was left behind (an older build cleaned the body without knowing it).
    db.prepare('UPDATE outbound_mail_versions SET basis_json = ? WHERE company_id = ? AND message_id = ?').run(JSON.stringify({ sources: [], unconfirmed: ['のこり'], leftOut: [] }), CO, d.id)
    expect((await person('th-sato', 'GET', `/outbound/${d.id}`)).body.data.draft.basis).toBeUndefined()
  })

  it('記録を調べずに書いた AI の下書きは、カードでそう分かる — an AI draft without a look-up says so', async () => {
    const made = await services.outboundMail.create(sato, aiActor, { interactionId: chatInteraction, body: '承知しました。' })
    expect(made.ok && made.value.draft.basis).toEqual({ lookedUp: false, sources: [], unconfirmed: [], leftOut: [] })
  })

  it('basis の形がおかしいときは断る（何も作らない） — a malformed basis is refused', async () => {
    const before = drafts()
    for (const basis of [{ sources: ['../x'] }, { unconfirmed: ['a\nb'] }, { other: 1 }, 'x']) {
      const r = await services.outboundMail.create(sato, aiActor, { interactionId: chatInteraction, body: 'はい。', basis })
      expect(r.ok === false && r.body.code, JSON.stringify(basis)).toBe('MAIL_INVALID')
    }
    expect(drafts()).toBe(before)
  })
})
