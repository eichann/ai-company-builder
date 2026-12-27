/**
 * 大事な知らせを Slack の DM で (stage 3 A3, `.claude/rules/slack-connector.md`
 * "Notice DMs") on the real schema, state engine, notices service, vault,
 * member-oauth and Slack connector, against the fake Slack — wired as in
 * composition.ts (the notices' `outside` hook → services/slack-notices.ts →
 * the company's bot).
 *
 * Guards (each fails when its check is removed):
 * - only a notice whose record now waits for the member (「あなたの番」) becomes
 *   a DM: a result told to the requester, an AI's turn and a final state do not;
 * - the DM carries the title and nothing else of the record (no purpose, note);
 * - the member's own switch (`notices` off) and a member without a grant get none;
 * - the DM goes by the company's own bot to the member's own Slack account.
 */
import { beforeEach, afterEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { randomBytes } from 'crypto'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { sqliteKeyBrokerRepository } from '../../src/adapters/sqlite/key-broker'
import { sqliteSlackData } from '../../src/adapters/sqlite/slack'
import { nodeHmacSigner } from '../../src/adapters/hmac'
import { localSecretCipher } from '../../src/adapters/local-secret-cipher'
import { randomIds, sha256TokenDigest, systemClock } from '../../src/adapters/system'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createExternalRecordWriter, createRecordEngine, type RecordChange, type RecordEngine } from '../../src/services/record-engine'
import { createNotificationService } from '../../src/services/notifications'
import { createBrokerVault } from '../../src/services/broker-vault'
import { createMemberOAuth, type MemberOAuth } from '../../src/services/member-oauth'
import { createSlackClient } from '../../src/services/slack-client'
import { createSlackConnector, type SlackConnector } from '../../src/services/slack-connector'
import { createSlackNotices, noticeDmText, turnsTogetherText } from '../../src/services/slack-notices'
import { parseTypeFile, canonicalTypeJson } from '../../../shared/core/record-types'
import { waitRoundKey, waitsBeforeKey } from '../../../shared/core/type-waits'
import type { NoticesTogether, NotificationRow } from '../../src/ports/notifications'
import type { Member } from '../../src/services/access'
import { createBrowserRunService, type BrowserRunService } from '../../src/services/browser-runs'
import { createFakeSlack, type FakeSlack } from '../fakes/slack/fake-slack'
import { fakeUpstream } from '../helpers/fake-upstream'
import { captureLogOutput, collectLines, type LogOutput } from '../helpers/log-output'

const TS = '2026-11-01T00:00:00.000Z'
// bob signs in to Slack as U0ONE, alice as U0TWO (the fake's seed: one@ / two@div.example).
const EMAILS: Record<string, string> = { 'u-bob': 'one@div.example', 'u-alice': 'two@div.example', 'u-admin': 'admin@div.example' }
const MEMBERS = ['u-alice', 'u-bob', 'u-admin']
const HUMAN = { kind: 'human' as const }

let conn: Database.Database
let source: CompanyDataSource
let engine: RecordEngine
let fake: FakeSlack
let oauth: MemberOAuth
let connector: SlackConnector
let loginWaits: BrowserRunService['loginWaits']
let deliverNow: (rows: NotificationRow[]) => Promise<number>
let pending: Array<Promise<number>>
let notices: ReturnType<typeof createNotificationService>
let outside: ReturnType<typeof createExternalRecordWriter>
let members: string[]
/** Who is absent today, and who takes their turns (`nobody`: that one is absent too). */
let covers: Record<string, string>
/** Whom a turn that reaches nobody is told to. */
let managers: string[]
/** Asked during a pause between two members' messages. */
let onPause: ((ms: number) => void | Promise<unknown>) | null
/** How a DM goes out: the connector's own, unless a test stands in. */
let sendDm: SlackConnector['sendNoticeDm']
let warnings: string[]
let output: LogOutput

const m = (userId: string): Member => ({ companyId: 'c1', userId, role: userId === 'u-admin' ? 'admin' : 'member' })

function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}

beforeEach(async () => {
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('c1', 'c1', 'c1', 'u-admin', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('c1-root', 'c1', '', 'company', ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('c1-root-r', 'c1-root', 'everyone', NULL, 1, 1, ?)").run(TS)
  const records = source.forCompany('c1').records
  records.setEnabled(true, 'u-admin', TS)
  ensureCoreTypes(records, TS)

  output = captureLogOutput()
  fake = createFakeSlack()
  pending = []
  warnings = []
  const slackData = sqliteSlackData(conn)
  const brokerVault = createBrokerVault({ brokerKeys: sqliteKeyBrokerRepository(conn), brokerCipher: { enabled: true, cipher: localSecretCipher(randomBytes(32)) } })
  const accounts = {
    byIds: (ids: string[]) => new Map(ids.filter(i => EMAILS[i]).map(i => [i, { id: i, email: EMAILS[i], name: i, image: null }])),
    bySessionToken: () => null,
  }
  members = [...MEMBERS]
  onPause = null
  covers = {}
  managers = []
  const isMember = (co: string, userId: string) => co === 'c1' && members.includes(userId)
  const roleOf = (co: string, userId: string) => (isMember(co, userId) ? (userId === 'u-admin' ? 'admin' : 'member') : null)
  const operatorStopped = async () => false
  oauth = createMemberOAuth({
    companyData: source, brokerVault, accounts, clock: systemClock, ids: randomIds, tokenDigest: sha256TokenDigest, isMember,
    redirectUri: p => `https://acb.example/api/oauth/${p}/callback`, log: { warn: collectLines(warnings) },
  })
  const client = createSlackClient({
    companyData: source, slackData, brokerVault, upstream: fakeUpstream(fake.app), hmac: nodeHmacSigner, clock: systemClock, isMember,
    operatorStopped, record: () => {}, authorizeOrigin: 'https://slack.com',
  })
  connector = createSlackConnector({
    companyData: source, slackData, brokerVault, slack: client, memberOAuth: oauth, accounts, clock: systemClock, ids: randomIds,
    redirectUri: () => 'https://acb.example/api/oauth/slack/callback', eventsUrl: c => `https://acb.example/api/slack/events/${c}`, operatorStopped, isMember,
  })
  sendDm = connector.sendNoticeDm
  // Its own log is the server's (lib/error-log.ts), captured: 「ログに出るもの」 below reads it.
  const slackNotices = createSlackNotices({ companyData: source, sendNoticeDm: (...a) => sendDm(...a), pause: async ms => { await onPause?.(ms) }, recordlessText: (co, row) => loginWaits.outsideText(co, row) })
  deliverNow = rows => slackNotices.deliver('c1', rows)
  const shared = { companyData: source, transactions: sqliteTransactions(conn), clock: systemClock, ids: randomIds }
  loginWaits = createBrowserRunService({
    ...shared, browserPolicy: () => ({ mode: 'on', sites: [{ host: 'shop.example.com', level: 'write', assetHosts: [] }] }),
    aiStops: () => ({ all: false, tools: [] }), siteGrants: { allows: () => false }, devices: { check: () => { throw new Error('no run starts here') } },
    outside: (co, rows) => { pending.push(slackNotices.deliver(co, rows)) },
  }).loginWaits
  notices = createNotificationService({
    ...shared, roleOf, accounts, push: () => {}, coverOf: (_co, userId) => (covers[userId] === 'nobody' ? { kind: 'stopped' } : covers[userId] ? { kind: 'delegate', delegateId: covers[userId] } : null),
    // composition.ts: the outside hook (fire and forget there; awaited here).
    outside: (co, rows, how) => { pending.push(slackNotices.deliver(co, rows, how)) }, managersOf: () => managers,
  })
  const notify = (co: string, userIds: string[], change?: RecordChange) => { if (change) notices.recordChange(co, userIds, change) }
  engine = createRecordEngine({ ...shared, files: { appendHistoryLine: async () => true, fileAtCommit: async () => true }, managedFolders: () => [], isMember, roleOf, notify })
  outside = createExternalRecordWriter({ ...shared, isMember, roleOf, notify })

  const a = fake.seed.apps[0]
  ok(await connector.saveApp(m('u-admin'), { teamId: a.teamId, clientId: a.clientId, clientSecret: a.clientSecret, signingSecret: a.signingSecret, botToken: a.botToken }))
})

afterEach(() => { output.stop(); conn.close() })

async function allow(userId: string, as: string, features: string[] = ['read', 'notices']) {
  const started = ok(await connector.connect(m(userId), { features }))
  const url = new URL(started.authorizeUrl)
  const code = fake.issueCode({ clientId: url.searchParams.get('client_id')!, userId: as, scopes: url.searchParams.get('user_scope')!.split(','), redirectUri: url.searchParams.get('redirect_uri')! })
  expect((await oauth.callback('slack', { state: url.searchParams.get('state')!, code }))!.granted).toBe(true)
}

/** DMs the bot sent since the start, after the pending deliveries. */
async function dms() {
  await Promise.all(pending)
  return fake.posted.filter(p => p.by === fake.seed.apps[0].botUserId)
}

describe('notice DMs (あなたの番)', () => {
  beforeEach(async () => {
    await allow('u-bob', 'U0ONE')
    await allow('u-alice', 'U0TWO')
  })

  it('a task handed to the member: one DM by the company bot to their own Slack, with the title only', async () => {
    ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '提案書を作る', fields: { assignee: 'u-bob', purpose: 'SECRET-PURPOSE 価格交渉の下限' } }))
    const sent = await dms()
    expect(sent).toEqual([{ teamId: 'T0DIV', by: 'U0BOTDIV', channel: 'D0ONE', text: noticeDmText('提案書を作る', false) }])
    expect(sent[0].text).not.toContain('SECRET-PURPOSE')
  })

  it('a result told to the requester is not their turn: no DM (the bell has it)', async () => {
    const t = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '見積書', fields: { assignee: 'u-bob' } })).record
    await dms()
    fake.posted.length = 0
    ok(await engine.act(m('u-bob'), HUMAN, t.id, 'start', { expectedVersion: 1 }))
    // A due changed (still bob's turn) and the completion are told to alice: neither waits for her.
    ok(await engine.act(m('u-bob'), HUMAN, t.id, 'set_due', { expectedVersion: 2, args: { due: '2026-11-20' } }))
    ok(await engine.act(m('u-bob'), HUMAN, t.id, 'complete', { expectedVersion: 3 }))
    expect(await dms()).toEqual([])
  })

  it('a final state is nobody\'s turn: cancelling the assignee\'s task sends no DM', async () => {
    const t = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '見積書', fields: { assignee: 'u-bob' } })).record
    await dms()
    fake.posted.length = 0
    ok(await engine.act(m('u-alice'), HUMAN, t.id, 'cancel', { expectedVersion: 1, note: '不要になった' }))
    expect(await dms()).toEqual([])
  })

  it('what came back to the requester (受けられない) is their turn: a DM to them', async () => {
    const t = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '見積書', fields: { assignee: 'u-bob' } })).record
    await dms()
    fake.posted.length = 0
    ok(await engine.act(m('u-bob'), HUMAN, t.id, 'decline', { expectedVersion: 1, note: 'NOTE-TEXT 今週は無理' }))
    const sent = await dms()
    expect(sent.map(s => s.channel)).toEqual(['D0TWO'])
    expect(sent[0].text).not.toContain('NOTE-TEXT')
  })

  /** A type whose application waits for its answer: a passed wait is told to who asked. */
  function suppliesType() {
    const t = parseTypeFile('supplies', `---
label: 備品の申請
version: 1
storage: server
fields:
  asker: { label: 頼んだ人, kind: person }
  memo: { label: メモ, kind: text }
states: [applying, approved]
state_labels: { applying: 申請中 }
final: [approved]
actions:
  approve: { label: 承認する, from: [applying], to: approved, who: [anyone] }
waits:
  no_answer: { state: applying, after: { working_hours: 4 }, notify: [asker], say: 承認する人の返事を待っています }
---
`, { rules: true })
    if (!t.ok) throw new Error(t.errors.join())
    source.forCompany('c1').records.insertTypeVersion({ name: 'supplies', version: 1, definition: canonicalTypeJson(t.definition), source: 'plugin', commitSha: null, createdAt: TS })
  }

  it('a passed wait of a business type is not the member\'s turn: said in its own words, and only while it still waits', async () => {
    suppliesType()
    const rec = ok(engine.create(m('u-alice'), HUMAN, { type: 'supplies', title: '会議室のモニター', fields: { asker: 'u-bob', memo: 'SECRET-MEMO' } })).record
    const row: NotificationRow = {
      id: 'n1', userId: 'u-bob', kind: 'state_waiting', recordId: rec.id, recordVersion: 1, action: '', actorId: null, actorKind: null,
      dedupeKey: waitRoundKey({ recordId: rec.id, enteredVersion: 1, wait: 'no_answer' }), createdAt: TS, readAt: null,
    }
    await dms()
    fake.posted.length = 0
    expect(await deliverNow([row])).toBe(1)
    expect(fake.posted).toMatchObject([{ channel: 'D0ONE', text: 'ACB：「会議室のモニター」は、「申請中」のままです。承認する人の返事を待っています\nACB のアプリで開いてください。' }])
    // Many at once: one message a member, none lost to the cap of a batch — and the ones that had passed before in it too.
    const more = Array.from({ length: 24 }, (_, i) => {
      const r = ok(engine.create(m('u-alice'), HUMAN, { type: 'supplies', title: `申請${i}`, fields: { asker: 'u-bob' } })).record
      return { ...row, id: `m${i}`, recordId: r.id, dedupeKey: waitRoundKey({ recordId: r.id, enteredVersion: 1, wait: 'no_answer' }) }
    })
    await dms()
    fake.posted.length = 0
    const before = { ...row, id: 'b', action: '300', dedupeKey: waitsBeforeKey('supplies', 1) }
    expect(await deliverNow([row, ...more, before])).toBe(1)
    expect(fake.posted.map(p => p.text)).toEqual(['ACB：「申請中」のままの記録が25件あります。「会議室のモニター」「申請0」ほか\n「会議室のモニター」など、知らせを始めた時点でもう時間が過ぎていた「備品の申請」が300件あります\nACB のアプリで開いてください。'])
    ok(await engine.act(m('u-alice'), HUMAN, rec.id, 'approve', { expectedVersion: 1 }))
    expect(await deliverNow([row])).toBe(0)
  })

  it('the cap of a batch is for all its members together: 20 turns are told, and every passed wait besides', async () => {
    suppliesType()
    const sent: string[] = []
    const own = createSlackNotices({ companyData: source, sendNoticeDm: async (_c, u) => { sent.push(u); return { ok: true, json: {} } as never }, pause: async () => {} })
    const row = (userId: string, recordId: string, over: Partial<NotificationRow> = {}): NotificationRow =>
      ({ id: userId, userId, kind: 'asked', recordId, recordVersion: 1, action: '', actorId: null, actorKind: null, dedupeKey: null, createdAt: TS, readAt: null, ...over })
    const waits = (userId: string) => {
      const { id } = ok(engine.create(m('u-alice'), HUMAN, { type: 'supplies', title: userId, fields: { asker: 'u-bob' } })).record
      return row(userId, id, { kind: 'state_waiting', dedupeKey: waitRoundKey({ recordId: id, enteredVersion: 1, wait: 'no_answer' }) })
    }
    const turns = Array.from({ length: 21 }, (_, i) => {
      const { id } = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: `仕事${i}`, fields: { assignee: 'u-bob' } })).record
      conn.prepare("UPDATE record_state SET fields = json_set(fields, '$.assignee', ?, '$.next_actor', ?) WHERE company_id = 'c1' AND record_id = ?").run(`turn${i}`, `turn${i}`, id)
      return row(`turn${i}`, id)
    })
    await own.deliver('c1', [waits('wait-first'), ...turns, waits('wait-last')])
    expect(sent).toEqual(['wait-first', ...turns.slice(0, 20).map(t => t.userId), 'wait-last'])
  })

  it('a turn told once is told again by a later notice of the same version (its day comes), not by one of an older version', async () => {
    const { id } = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '提案書', fields: { assignee: 'u-bob' } })).record
    ok(await engine.act(m('u-bob'), HUMAN, id, 'start', { expectedVersion: 1 }))
    const row = (kind: NotificationRow['kind'], recordVersion: number): NotificationRow =>
      ({ id: kind, userId: 'u-bob', kind, recordId: id, recordVersion, action: '', actorId: null, actorKind: null, dedupeKey: null, createdAt: TS, readAt: null })
    await dms()
    fake.posted.length = 0
    expect(await deliverNow([row('asked', 2)])).toBe(1)
    expect(await deliverNow([row('due_tomorrow', 2)])).toBe(1)
    expect(await deliverNow([row('asked', 1)])).toBe(0)
    expect(fake.posted).toHaveLength(2)
  })

  it('a turn that reaches nobody, told to a manager, is not the manager\'s turn: in ACB only', async () => {
    covers = { 'u-admin': 'nobody' }
    managers = ['u-bob']
    ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '受け持つ人がいない仕事', fields: { assignee: 'u-admin' } }))
    expect(source.forCompany('c1').notifications.list('u-bob', 10).map(n => n.kind)).toEqual(['delegate_stopped'])
    expect(await dms()).toEqual([])
  })

  it('the AI\'s turn reaches nobody yet', async () => {
    ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '下調べ', state: 'preparing', fields: { assignee: 'u-bob' } }))
    expect(await dms()).toEqual([])
  })

  it('the member\'s own switch (知らせの DM off) stops it from the next notice; on again sends again', async () => {
    ok(await connector.setFeature(m('u-bob'), { feature: 'notices', on: false }))
    ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '一つ目', fields: { assignee: 'u-bob' } }))
    expect(await dms()).toEqual([])
    ok(await connector.setFeature(m('u-bob'), { feature: 'notices', on: true }))
    ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '二つ目', fields: { assignee: 'u-bob' } }))
    expect((await dms()).map(s => s.text)).toEqual([noticeDmText('二つ目', false)])
  })

  it('a member without a Slack permission, or who stopped it, gets none', async () => {
    await connector.disconnect(m('u-bob'))
    ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '提案書', fields: { assignee: 'u-bob' } }))
    expect(await dms()).toEqual([])
    expect(warnings).toEqual([])
  })

  it('Slack が DM を断っても、やることの件名・目的は全社共通のログに出ない（#1278）— 出るのは会社の id と Slack の理由のコードだけ', async () => {
    const TITLE = '解雇予定者リストの確認ZQX1278'
    const PURPOSE = '人事の内部事情ZQX1278'
    // The company bot's token stops working at Slack (revoked there): the DM is refused.
    fake.seed.apps[0].botToken = 'xoxb-fake-div-bot-revoked'
    output.clear()
    ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: TITLE, fields: { assignee: 'u-bob', purpose: PURPOSE } }))
    expect(await dms()).toEqual([])
    const lines = output.text()
    expect(lines).toMatch(/\[slack\] notice DM not sent company=c1 reason=\S+/)
    for (const marker of [TITLE, PURPOSE, 'ZQX1278', 'xoxb-']) expect(lines, marker).not.toContain(marker)
  })

  it('the company\'s Slack off: none', async () => {
    ok(await connector.setEnabled(m('u-admin'), { enabled: false }))
    ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '提案書', fields: { assignee: 'u-bob' } }))
    expect(await dms()).toEqual([])
  })
})

describe('many brought in by one run (an import)', () => {
  beforeEach(async () => {
    await allow('u-bob', 'U0ONE')
    await allow('u-alice', 'U0TWO')
  })
  /** An outside system's record of a request type, `to`'s turn; `folder`: where it is read. */
  const bring = (title: string, to: string, together?: NoticesTogether, folder: string | null = null, over: { recordId?: string; expectedVersion?: number } = {}) => {
    const r = outside.apply('c1', {
      recordId: null, type: 'task', folder, audience: null, title, fields: { assignee: to, purpose: 'SECRET-PURPOSE' }, links: {}, action: 'x.import', source: 'x', ...(together ? { together } : {}), ...over,
      receipt: { plugin: 'x', pluginVersion: '1.0.0', fingerprint: 'f', mappingVersion: 1, connectionId: 'c', accountId: 'a', object: 'o', outsideId: title, outsideModifiedAt: TS, operationId: null, kind: 'observed' },
    })
    if (!r.ok) throw new Error(r.reason)
    return r.recordId
  }
  const run = (titles: string[], to = 'u-bob') => notices.tellTogether('c1', async together => { for (const t of titles) { bring(t, to, together); await Promise.resolve() } })
  const own = (titles: string[]) => titles.map(title => ({ title, delegate: false }))
  const texts = async () => (await dms()).map(d => [d.channel, d.text])

  it('from four on, one message: how many, three titles and how many more; nothing before the run is over', async () => {
    await notices.tellTogether('c1', async together => {
      for (const t of ['一', '二', '三', '四', '五']) bring(t, 'u-bob', together)
      expect(await dms()).toEqual([])
      expect(source.forCompany('c1').notifications.list('u-bob', 10).length, 'the bell has them at once').toBe(5)
    })
    expect(await texts()).toEqual([['D0ONE', 'ACB：新しくあなたの番になったものが 5 件あります。「一」「二」「三」ほか 2 件\nACB のアプリで開いてください。']])
  })

  it('all of them in an absent member\'s place: said so, as one alone says it', async () => {
    covers = { 'u-alice': 'u-bob' }
    await run(['一', '二', '三', '四', '五'], 'u-alice')
    expect((await texts()).filter(t => t[0] === 'D0ONE')).toEqual([['D0ONE', 'ACB：新しくあなたの番になったものが 5 件あります（不在の人の代わりとして）。「一」「二」「三」ほか 2 件\nACB のアプリで開いてください。']])
  })

  it('some of them in an absent member\'s place: said how many', async () => {
    covers = { 'u-alice': 'u-bob' }
    await notices.tellTogether('c1', async together => {
      for (const t of ['一', '二', '三']) bring(t, 'u-bob', together)
      for (const t of ['あ', 'い']) bring(t, 'u-alice', together)
    })
    expect((await texts()).filter(t => t[0] === 'D0ONE')).toEqual([['D0ONE', 'ACB：新しくあなたの番になったものが 5 件あります（うち 2 件は、不在の人の代わりとして）。「一」「二」「三」ほか 2 件\nACB のアプリで開いてください。']])
  })

  it('a great many: the count is all of them, not the cap of a batch', async () => {
    await run(Array.from({ length: 25 }, (_, i) => `案件${i}`))
    expect((await texts()).map(t => t[1])).toEqual([expect.stringContaining('ものが 25 件あります。「案件0」「案件1」「案件2」ほか 22 件')])
  })

  it('up to three: one each, as before; each member by their own count', async () => {
    await notices.tellTogether('c1', async together => {
      for (const t of ['一', '二', '三']) bring(t, 'u-bob', together)
      for (const t of ['あ', 'い', 'う', 'え']) bring(t, 'u-alice', together)
    })
    expect(await texts()).toEqual([...['一', '二', '三'].map(t => ['D0ONE', noticeDmText(t, false)]), ['D0TWO', turnsTogetherText(own(['あ', 'い', 'う', 'え']))]])
  })

  it('one outside a run, and a run after another, are not mixed: nothing is sent twice', async () => {
    await run(['一', '二', '三', '四'])
    bring('ひとつ', 'u-bob')
    await run(['五'])
    expect((await texts()).map(t => t[1])).toEqual([turnsTogetherText(own(['一', '二', '三', '四'])), noticeDmText('ひとつ', false), noticeDmText('五', false)])
  })

  it('a run that fails halfway still tells what it brought in, once', async () => {
    await expect(notices.tellTogether('c1', async together => { for (const t of ['一', '二', '三', '四']) bring(t, 'u-bob', together); throw new Error('stopped') })).rejects.toThrow('stopped')
    expect((await texts()).length).toBe(1)
  })

  it('a record the member stopped reading before theirs is sent is in neither the count nor the titles', async () => {
    conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('c1-sales', 'c1', '営業部', 'folder', ?)").run(TS)
    conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('c1-sales-r', 'c1-sales', 'everyone', NULL, 1, 1, ?)").run(TS)
    // bob's go while alice's wait: 営業部 is closed to her in the pause between.
    onPause = () => { conn.prepare("UPDATE scope_rules SET can_read = 0, can_write = 0 WHERE id = 'c1-sales-r'").run() }
    await notices.tellTogether('c1', async together => {
      bring('先の人の分', 'u-bob', together)
      bring('秘密の案件', 'u-alice', together, '営業部')
      for (const t of ['あ', 'い', 'う', 'え']) bring(t, 'u-alice', together)
    })
    expect((await texts())[1]).toEqual(['D0TWO', turnsTogetherText(own(['あ', 'い', 'う', 'え']))])
  })

  it('a turn that came to a member while others were told: told by its own message then, not once more in theirs', async () => {
    let id = ''
    // While bob is told, alice's 「あ」 goes to bob and comes back to her.
    onPause = () => {
      onPause = null
      for (const [version, to] of [[1, 'u-bob'], [2, 'u-alice']] as const) bring('あ', to, undefined, null, { recordId: id, expectedVersion: version })
      return Promise.all(pending.slice(1))
    }
    await notices.tellTogether('c1', async together => {
      bring('先の人の分', 'u-bob', together)
      id = bring('あ', 'u-alice', together)
      bring('い', 'u-alice', together)
    })
    expect((await texts()).filter(t => t[0] === 'D0TWO').map(t => t[1])).toEqual([noticeDmText('あ', false), noticeDmText('い', false)])
  })

  it('a message Slack did not take tells nobody: the turn is still told with the run\'s', async () => {
    let id = ''
    onPause = () => {
      onPause = null
      const post = connector.sendNoticeDm
      sendDm = async () => ({ ok: false, reason: 'slack-error' }) as never
      for (const [version, to] of [[1, 'u-bob'], [2, 'u-alice']] as const) bring('あ', to, undefined, null, { recordId: id, expectedVersion: version })
      return Promise.all(pending.slice(1)).then(() => { sendDm = post })
    }
    await notices.tellTogether('c1', async together => {
      bring('先の人の分', 'u-bob', together)
      id = bring('あ', 'u-alice', together)
    })
    expect((await texts()).filter(t => t[0] === 'D0TWO').map(t => t[1])).toEqual([noticeDmText('あ', false)])
  })

  it('what each member reads is asked once for each of them, however many records they have', async () => {
    const asked: string[] = []
    const prepare = conn.prepare.bind(conn)
    await notices.tellTogether('c1', async together => {
      for (let i = 0; i < 12; i++) bring(`案件${i}`, i % 2 ? 'u-bob' : 'u-alice', together)
      conn.prepare = ((sql: string) => { if (/FROM scope_rules|FROM scopes/.test(sql)) asked.push(sql); return prepare(sql) }) as typeof conn.prepare
    })
    await dms()
    conn.prepare = prepare
    expect(asked.length).toBeGreaterThan(0)
    expect(asked.length / new Set(asked).size).toBe(2)
  })

  it('who left the company, or turned the messages off, gets none; the ones after them still do', async () => {
    onPause = () => { members = members.filter(u => u !== 'u-alice') }
    await notices.tellTogether('c1', async together => {
      bring('先の人の分', 'u-bob', together)
      for (const t of ['あ', 'い', 'う', 'え']) bring(t, 'u-alice', together)
    })
    expect((await texts()).map(t => t[0])).toEqual(['D0ONE'])
    fake.posted.length = 0
    ok(await connector.setFeature(m('u-bob'), { feature: 'notices', on: false }))
    await run(['一', '二', '三', '四'])
    expect(await texts()).toEqual([])
  })

  it('more members than a batch\'s cap: none is dropped, a pause between', async () => {
    const rows = Array.from({ length: 25 }, (_, i) => `m${i}`)
    const sent: string[] = []
    const pauses: number[] = []
    const own = createSlackNotices({ companyData: source, sendNoticeDm: async (_c, u) => { sent.push(u); return { ok: true, json: {} } as never }, pause: async ms => { pauses.push(ms) } })
    const all = rows.map(u => ({ id: bring(u, 'u-bob'), u }))
    for (const r of all) conn.prepare("UPDATE record_state SET fields = json_set(fields, '$.assignee', ?) WHERE company_id = 'c1' AND record_id = ?").run(r.u, r.id)
    await own.deliver('c1', all.map((r): NotificationRow => ({ id: r.id, userId: r.u, kind: 'asked', recordId: r.id, recordVersion: 1, action: '', actorId: null, actorKind: null, dedupeKey: null, createdAt: TS, readAt: null })), { readsNow: () => () => true, oneRun: true })
    expect([sent.length, pauses.length]).toEqual([25, 24])
  })
})

describe('a browser run waiting for its member\'s sign-in', () => {
  /** bob's run, stopped at the site's sign-in ten minutes ago. */
  const stopped = () => {
    const id = `bo_${'a'.repeat(32)}`
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
    const runs = source.forCompany('c1').browserRuns
    runs.insert({
      id, userId: 'u-bob', host: 'shop.example.com', deviceId: null, conversationId: 'c-1', state: 'running', reason: null, startedAt: at(11), leaseUntil: at(9),
      endedAt: null, budget: 'standard', steps: 0, frameRunId: null, endsAt: at(1),
    })
    runs.end(id, 'stopped', 'need-login', at(10))
    return id
  }

  it('one DM to that member\'s own account, however often it is asked', async () => {
    await allow('u-bob', 'U0ONE')
    await allow('u-alice', 'U0TWO')
    const id = stopped()
    for (let i = 0; i < 2; i++) ok(loginWaits.tell(m('u-bob'), id))
    expect((await dms()).map(d => [d.channel, d.text])).toEqual([['D0ONE', 'ACB：ブラウザの仕事が、ログインのところで止まりました（サイト：shop.example.com）。\nACB を開いてログインすると、続けられます。時間がたっていたら、もう一度頼んでください。']])
  })

  it('no connection: no DM and no warning; the notice in ACB is there', async () => {
    const id = stopped()
    ok(loginWaits.tell(m('u-bob'), id))
    expect(await dms()).toEqual([])
    expect(warnings).toEqual([])
    expect(output.text()).not.toContain('notice DM')
    expect(source.forCompany('c1').notifications.list('u-bob', 10).map(n => n.kind)).toEqual(['browser_login_waiting'])
  })

  it('with 知らせの DM turned off: none', async () => {
    await allow('u-bob', 'U0ONE')
    ok(await connector.setFeature(m('u-bob'), { feature: 'notices', on: false }))
    ok(loginWaits.tell(m('u-bob'), stopped()))
    expect(await dms()).toEqual([])
  })
})
