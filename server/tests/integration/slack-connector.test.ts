/**
 * The Slack connection (stage 3 A2, `.claude/rules/slack-connector.md`) on the
 * real schema, vault and member-oauth, against the fake Slack:
 * - a member's 「Slack で許可」 stores a grant only for their own address in the
 *   company's workspace (anything else stores nothing and revokes the token);
 * - every stop (admin, company switch, operator, 「許可をやめる」, すべての鍵を止める)
 *   works from the next call — calls and events alike;
 * - one company never reaches another's grants, events or Slack accounts;
 * - an event is taken only with the company's own signature (fresh, exact body);
 * - a member whose own 受信を読む is off gets no signal (work-switches.ts);
 * - an @channel / @here / @everyone alone is not taken in; a signal carries the sender's name only;
 * - a thread reads as plain text: mentions by name, links by label, nothing of Slack's markup;
 * - no secret and no message text is ever in a table, an answer or a log line;
 * - a member's token calls only what each method may rely on (never a scope the caller names), and the search
 *   permission (`own_history`) is used for one search only: the member's own messages of the last 92 days, paced for
 *   the workspace and the member, Slack's own wait honoured; released apps never see the new feature in the list.
 */
import { approvedReply, approvedStart } from '../helpers/approved'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { randomBytes } from 'crypto'
import { initDatabase } from '../../src/db'
import { initSlackSchema } from '../../src/db/schema/slack'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteKeyBrokerRepository } from '../../src/adapters/sqlite/key-broker'
import { sqliteSlackData } from '../../src/adapters/sqlite/slack'
import { nodeHmacSigner } from '../../src/adapters/hmac'
import { localSecretCipher } from '../../src/adapters/local-secret-cipher'
import { randomIds, sha256TokenDigest, systemClock } from '../../src/adapters/system'
import { createBrokerVault } from '../../src/services/broker-vault'
import { vaultDown } from '../helpers/vault-down'
import { createMemberOAuth, type MemberOAuth } from '../../src/services/member-oauth'
import { createSlackClient, type SlackClient } from '../../src/services/slack-client'
import { createSlackConnector, type SlackConnector } from '../../src/services/slack-connector'
import { createSlackEvents, type SlackSignal } from '../../src/services/slack-events'
import { createSlackNames, SLACK_NAME_TTL_MS, type SlackNames } from '../../src/services/slack-names'
import { createSlackChat, SLACK_MENTION_LOOKUP_MS, slackEscape, slackMentionsOf, slackPlainText } from '../../src/services/slack-chat'
import { createSlackRoute } from '../../src/routes/slack'
import { endlessBody } from '../helpers/endless-body'
import { SLACK_EVENT_MAX_BYTES } from '../../src/services/slack-events'
import { createConnectorRoles } from '../../src/services/connector-roles'
import { createFakeSlack, signEvent, type FakeSlack } from '../fakes/slack/fake-slack'
import { fakeUpstream } from '../helpers/fake-upstream'
import { collectLines } from '../helpers/log-output'

const TS = '2026-11-01T00:00:00.000Z'
const EMAILS: Record<string, string> = { u1: 'one@div.example', u2: 'two@div.example', u3: 'three@other.example', a1: 'admin@div.example', a3: 'admin@other.example' }
const MEMBERS: Record<string, string[]> = { c1: ['u1', 'u2', 'a1'], c2: ['u3', 'a3'] }
const ROLES: Record<string, string> = { a1: 'admin', a3: 'admin' }
const REDIRECT = 'https://acb.example/api/oauth/slack/callback'

let conn: Database.Database
let fake: FakeSlack
let oauth: MemberOAuth
let client: SlackClient
let connector: SlackConnector
let signals: SlackSignal[]
let wrote: Array<{ companyId: string; channelId: string; senderSlackUserId: string }>
let operatorStop: boolean
let warnings: string[]
/** `<company>/<user>` whose own 受信を読む is off. */
let readingOff: Set<string>
let route: ReturnType<typeof createSlackRoute>
let names: SlackNames
let clockMs: number
let vault: ReturnType<typeof createBrokerVault>

const member = (companyId: string, userId: string) => ({ companyId, userId, role: ROLES[userId] ?? 'member' })

beforeEach(async () => {
  conn = new Database(':memory:')
  initDatabase(conn)
  initSlackSchema(conn)
  for (const id of ['c1', 'c2']) {
    conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, id, 'u', TS, TS)
  }
  fake = createFakeSlack()
  signals = []
  wrote = []
  warnings = []
  readingOff = new Set()
  operatorStop = false
  const companyData = sqliteCompanyData(conn)
  const slackData = sqliteSlackData(conn)
  const brokerVault = vault = createBrokerVault({ brokerKeys: sqliteKeyBrokerRepository(conn), brokerCipher: { enabled: true, cipher: localSecretCipher(randomBytes(32)) } })
  const accounts = {
    byIds: (ids: string[]) => new Map(ids.filter(i => EMAILS[i]).map(i => [i, { id: i, email: EMAILS[i], name: i, image: null }])),
    bySessionToken: () => null,
  }
  const isMember = (companyId: string, userId: string) => (MEMBERS[companyId] ?? []).includes(userId)
  const operatorStopped = async () => operatorStop
  oauth = createMemberOAuth({
    companyData, brokerVault, accounts, clock: systemClock, ids: randomIds, tokenDigest: sha256TokenDigest, isMember,
    redirectUri: p => `https://acb.example/api/oauth/${p}/callback`, log: { warn: collectLines(warnings) },
  })
  clientShiftMs = 0
  const clientClock = { nowMs: () => Date.now() + clientShiftMs, now: () => new Date(Date.now() + clientShiftMs).toISOString() }
  client = createSlackClient({
    companyData, slackData, brokerVault, upstream: fakeUpstream(fake.app), hmac: nodeHmacSigner, clock: clientClock, isMember,
    operatorStopped, record: () => {}, authorizeOrigin: 'https://slack.com',
  })
  connector = createSlackConnector({
    companyData, slackData, brokerVault, slack: client, memberOAuth: oauth, accounts, clock: systemClock, ids: randomIds,
    redirectUri: () => REDIRECT, eventsUrl: c => `https://acb.example/api/slack/events/${c}`, operatorStopped, isMember,
  })
  clockMs = Date.now()
  names = createSlackNames({ slack: client, clock: { nowMs: () => clockMs } })
  const events = createSlackEvents({
    companyData, slackData, slack: client, clock: systemClock, isMember, operatorStopped,
    vaultEnabled: () => brokerVault.status().enabled, readsIncoming: (co, userId) => !readingOff.has(`${co}/${userId}`),
    onSignal: s => signals.push(s), onWrote: w => wrote.push(w), log: { warn: collectLines(warnings) }, names,
  })
  route = createSlackRoute(events)
  await registerApp('c1', 'a1', 0)
  await registerApp('c2', 'a3', 1)
})

afterEach(() => conn.close())

async function registerApp(companyId: string, admin: string, index: number) {
  const a = fake.seed.apps[index]
  const saved = await connector.saveApp(member(companyId, admin), {
    teamId: a.teamId, clientId: a.clientId, clientSecret: a.clientSecret, signingSecret: a.signingSecret, botToken: a.botToken,
  })
  expect(saved.ok).toBe(true)
}

/** A member's 「Slack で許可」 end to end; `as` is the Slack account that signs in. Returns the callback page. */
async function allow(companyId: string, userId: string, as: string, features: string[] = ['read', 'reply']) {
  const started = await connector.connect(member(companyId, userId), { features })
  if (!started.ok) throw new Error(JSON.stringify(started))
  const url = new URL(started.value.authorizeUrl)
  const code = fake.issueCode({ clientId: url.searchParams.get('client_id')!, userId: as, scopes: url.searchParams.get('user_scope')!.split(','), redirectUri: url.searchParams.get('redirect_uri')! })
  return (await oauth.callback('slack', { state: url.searchParams.get('state')!, code }))!
}

/** The Slack client's clock runs this far ahead of the real one (the search's daily pace). */
let clientShiftMs = 0

const grantOf = (companyId: string, userId: string) => sqliteCompanyData(conn).forCompany(companyId).connectors.grant('slack', userId)
const read = (companyId: string, userId: string) => client.userCall(companyId, userId, {
  method: 'conversations.replies', params: { channel: 'C0GENERAL', ts: '1.0' }, write: false, scope: 'channels:history', operation: 'conversations.replies',
})

/** Posts an event as Slack would, signed with `secret` (default: the company's own). */
async function postEvent(companyId: string, body: unknown, opts: { secret?: string; timestamp?: number; tamper?: boolean } = {}) {
  const raw = JSON.stringify(body)
  const ts = opts.timestamp ?? Math.floor(Date.now() / 1000)
  const secret = opts.secret ?? fake.seed.apps[companyId === 'c1' ? 0 : 1].signingSecret
  return route.request(`/events/${companyId}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-slack-request-timestamp': String(ts), 'x-slack-signature': signEvent(secret, ts, raw) },
    body: opts.tamper ? raw.replace('}', ',"x":1}') : raw,
  })
}

let eventSeq = 0
function message(team: string, event: Record<string, unknown>, authorizedUser = 'U0ONE') {
  return {
    type: 'event_callback', team_id: team, api_app_id: 'A0FAKE', event_id: `Ev${++eventSeq}`, event_time: 1,
    authorizations: [{ team_id: team, user_id: authorizedUser, is_bot: false }],
    event: { type: 'message', channel: 'C0GENERAL', ts: `17935.${eventSeq}`, user: 'U0TWO', text: 'hello', ...event },
  }
}

describe('a member\'s 「Slack で許可」', () => {
  it('asks only the user scopes of the features, for the company\'s workspace, and stores the grant of the member\'s own address', async () => {
    const started = await connector.connect(member('c1', 'u1'), { features: ['read'] })
    expect(started.ok).toBe(true)
    const url = new URL(started.ok ? started.value.authorizeUrl : '')
    expect(url.origin + url.pathname).toBe('https://slack.com/oauth/v2/authorize')
    expect(url.searchParams.get('team')).toBe('T0DIV')
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT)
    expect(url.searchParams.get('scope')).toBeNull()
    expect(url.searchParams.get('user_scope')!.split(',').sort()).toEqual(['channels:history', 'groups:history', 'im:history', 'mpim:history', 'users:read', 'users:read.email'])

    const page = await allow('c1', 'u1', 'U0ONE')
    expect(page.granted).toBe(true)
    expect(grantOf('c1', 'u1')).toMatchObject({ status: 'active', accountEmail: 'one@div.example' })
    expect((await connector.my(member('c1', 'u1')))).toMatchObject({ ok: true, value: { connected: true, features: ['read', 'reply', 'notices'] } })
    expect((await read('c1', 'u1')).ok).toBe(true)
  })

  it('another Slack account than the member\'s own address stores nothing and revokes the token', async () => {
    const page = await allow('c1', 'u1', 'U0OUT')
    expect(page.granted).toBe(false)
    expect(grantOf('c1', 'u1')).toBeNull()
    expect(fake.revokedTokens).toHaveLength(1)
    expect((await read('c1', 'u1'))).toMatchObject({ ok: false, reason: 'no-grant' })
  })

  it('an account of another workspace stores nothing and revokes the token (even with the member\'s own address)', async () => {
    const page = await allow('c1', 'u1', 'U0ONEX')
    expect(page.granted).toBe(false)
    expect(grantOf('c1', 'u1')).toBeNull()
    expect(fake.revokedTokens).toHaveLength(1)
  })

  it('a call needs the scope of its feature', async () => {
    expect((await allow('c1', 'u2', 'U0TWO', ['reply'])).granted).toBe(true)
    expect(await read('c1', 'u2')).toMatchObject({ ok: false, kind: 'not-sent', reason: 'scope-not-granted' })
  })

  it('an app with token rotation on is refused (no expiring token is kept as if it lasted)', async () => {
    fake.seed.apps[0].rotation = true
    const page = await allow('c1', 'u1', 'U0ONE')
    expect(page.granted).toBe(false)
    expect(grantOf('c1', 'u1')).toBeNull()
  })

  it('only owners and admins manage the app; a bot token of another workspace is not saved', async () => {
    expect(await connector.saveApp(member('c1', 'u1'), {})).toMatchObject({ ok: false, kind: 'forbidden' })
    expect(await connector.setEnabled(member('c1', 'u1'), { enabled: false })).toMatchObject({ ok: false, kind: 'forbidden' })
    const other = await connector.saveApp(member('c1', 'a1'), { teamId: 'T0DIV', clientId: '1111.2222', botToken: fake.seed.apps[1].botToken })
    expect(other).toMatchObject({ ok: false, body: { code: 'BOT_TOKEN_REJECTED' } })
  })

  it('「仕事の道具をつなぐ」 offers Slack once: seen is the member\'s own, in their company only', async () => {
    expect(await connector.my(member('c1', 'u2'))).toMatchObject({ ok: true, value: { seen: [] } })
    expect(await connector.markSeen(member('c1', 'u2'))).toMatchObject({ ok: true, value: { seen: ['read', 'notices'] } })
    expect(await connector.my(member('c1', 'u1'))).toMatchObject({ ok: true, value: { seen: [] } })
    expect(await connector.my(member('c2', 'u2'))).toMatchObject({ ok: true, value: { seen: [] } })
  })

  // 「Slack で開く」 in the desktop app (owner FB 2026-12-02) names the workspace: always the member's own company's.
  it('a member\'s own view names their company\'s workspace, never another company\'s', async () => {
    const [one, two] = [fake.seed.apps[0].teamId, fake.seed.apps[1].teamId]
    expect(one).not.toBe(two)
    expect(await connector.my(member('c1', 'u2'))).toMatchObject({ ok: true, value: { teamId: one } })
    expect(await connector.my(member('c2', 'u2'))).toMatchObject({ ok: true, value: { teamId: two } })
    // Turned off: no workspace, so the app opens the web page (the connector is not usable then).
    await connector.setEnabled(member('c1', 'a1'), { enabled: false })
    expect(await connector.my(member('c1', 'u2'))).toMatchObject({ ok: true, value: { available: false, teamId: null } })
    expect(await connector.my(member('c2', 'u2'))).toMatchObject({ ok: true, value: { teamId: two } })
  })
})

describe('the search permission (自分が送ったメッセージを探す, `search:read`): one fixed search only', () => {
  const day = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10)
  const own = (params: Partial<Record<string, string>> = {}, scope = 'search:read', method = 'search.messages', userId = 'u1') => client.userCall('c1', userId, {
    method, write: false, operation: 'search.messages.own', scope,
    params: Object.fromEntries(Object.entries({ query: `from:<@U0ONE> after:${day(30)}`, sort: 'timestamp', sort_dir: 'desc', count: '100', page: '1', ...params }).filter(([, v]) => v !== undefined)) as Record<string, string>,
  })

  it('asked only when the member adds it; released apps never see it in the feature list; a re-consent keeps it', async () => {
    const plain = await connector.connect(member('c1', 'u1'), { features: ['read'] })
    expect(new URL(plain.ok ? plain.value.authorizeUrl : '').searchParams.get('user_scope')!.split(',')).not.toContain('search:read')
    expect((await allow('c1', 'u1', 'U0ONE', ['read', 'own_history'])).granted).toBe(true)
    const my = await connector.my(member('c1', 'u1'))
    expect(my).toMatchObject({ ok: true, value: { features: ['read', 'notices'], featuresOff: [], ownHistory: { granted: true, on: true } } })
    // An older app's re-consent (read and reply) asks for what was granted too.
    const again = await connector.connect(member('c1', 'u1'), { features: ['reply'] })
    expect(new URL(again.ok ? again.value.authorizeUrl : '').searchParams.get('user_scope')!.split(',')).toContain('search:read')
    // Turned off for the account: still never listed.
    expect((await connector.setFeature(member('c1', 'u1'), { feature: 'own_history', on: false }))).toMatchObject({ ok: true, value: { featuresOff: [], ownHistory: { granted: true, on: false } } })
    expect(await connector.my(member('c1', 'u2'))).toMatchObject({ ok: true, value: { ownHistory: { granted: false, on: false } } })
  })

  it('the member\'s own messages after a day within 92 days go; anything else is refused with nothing sent', async () => {
    await allow('c1', 'u1', 'U0ONE', ['read', 'own_history'])
    expect(await own()).toMatchObject({ ok: true })
    expect(fake.searches).toHaveLength(1)
    for (const bad of [
      { query: `from:<@U0TWO> after:${day(30)}` },              // someone else's
      { query: `from:<@U0ONE> after:${day(93)}` },              // older than 92 days
      { query: `from:<@U0ONE> after:${day(-2)}` },              // a day to come
      { query: `from:<@U0ONE> after:${day(30)} in:#general` },  // more than the one search
      { query: `契約 from:<@U0ONE> after:${day(30)}` },
      { query: 'from:<@U0ONE> after:2026-02-30' },
      { query: undefined },
      { highlight: 'true' },                                     // a parameter not allowed
      { sort: 'score' }, { sort_dir: 'asc' }, { count: '1000' }, { page: '21' }, { page: '0' },
    ]) {
      expect(await own(bad), JSON.stringify(bad)).toMatchObject({ ok: false, kind: 'not-sent', reason: 'bad-search' })
    }
    expect(fake.searches).toHaveLength(1)
  })

  it('the method decides the scope: a search labelled with another granted scope, another search method or an unknown method never goes', async () => {
    await allow('c1', 'u1', 'U0ONE', ['read', 'reply', 'own_history'])
    for (const scope of ['users:read', 'channels:history', 'chat:write', 'im:history']) {
      expect(await own({}, scope), scope).toMatchObject({ ok: false, kind: 'not-sent', reason: 'bad-method' })
    }
    for (const method of ['search.all', 'search.files', 'conversations.list', 'users.list']) {
      expect(await own({}, 'search:read', method), method).toMatchObject({ ok: false, kind: 'not-sent', reason: 'bad-method' })
      expect(await own({}, 'channels:history', method), method).toMatchObject({ ok: false, kind: 'not-sent', reason: 'bad-method' })
    }
    // users.info may not rely on a history scope either.
    expect(await client.userCall('c1', 'u1', { method: 'users.info', params: { user: 'U0TWO' }, write: false, operation: 'users.info', scope: 'channels:history' }))
      .toMatchObject({ ok: false, reason: 'bad-method' })
    expect(fake.searches).toHaveLength(0)
  })

  it('without the permission, or with it turned off, nothing is searched', async () => {
    await allow('c1', 'u1', 'U0ONE', ['read'])
    expect(await own()).toMatchObject({ ok: false, kind: 'not-sent', reason: 'scope-not-granted' })
    await allow('c1', 'u1', 'U0ONE', ['read', 'own_history'])
    expect((await connector.setFeature(member('c1', 'u1'), { feature: 'own_history', on: false })).ok).toBe(true)
    expect(await own()).toMatchObject({ ok: false, kind: 'not-sent', reason: 'feature-off' })
    expect(fake.searches).toHaveLength(0)
  })

  it('paced for the whole workspace and per member; Slack\'s own wait holds for everyone, never shortened', async () => {
    await allow('c1', 'u1', 'U0ONE', ['read', 'own_history'])
    await allow('c1', 'u2', 'U0TWO', ['read', 'own_history'])
    const two = () => own({ query: `from:<@U0TWO> after:${day(30)}` }, 'search:read', 'search.messages', 'u2')
    for (let i = 0; i < 6; i++) { expect((await own()).ok).toBe(true); expect((await two()).ok).toBe(true) }
    // The 13th in the minute, whoever asks: refused before Slack is asked.
    const over = await two()
    expect(over).toMatchObject({ ok: false, kind: 'rate-limited' })
    expect((over as { retryAfterSeconds?: number }).retryAfterSeconds).toBeGreaterThan(0)
    expect(fake.searches).toHaveLength(12)
    // Slack's 429: its Retry-After for every member of the workspace.
    clientShiftMs += 61_000
    fake.faults.searchRateLimited = 1
    fake.faults.retryAfter = 45
    expect(await own()).toMatchObject({ ok: false, kind: 'rate-limited', retryAfterSeconds: 45 })
    const blocked = await two()
    expect(blocked).toMatchObject({ ok: false, kind: 'rate-limited' })
    expect((blocked as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThan(40)
    expect(fake.searches).toHaveLength(13)
    // A member's day: 40 searches at most.
    clientShiftMs += 46_000
    let sent = 7
    for (let minute = 0; sent < 40; minute++) {
      clientShiftMs += 61_000
      for (let i = 0; i < 12 && sent < 40; i++, sent++) expect((await own()).ok).toBe(true)
    }
    clientShiftMs += 61_000
    expect(await own()).toMatchObject({ ok: false, kind: 'rate-limited' })
    expect((await two()).ok).toBe(true)
  })

  it('two answers at once: the longer wait holds, a shorter one never ends it early', async () => {
    await allow('c1', 'u1', 'U0ONE', ['read', 'own_history'])
    await allow('c1', 'u2', 'U0TWO', ['read', 'own_history'])
    fake.faults.searchRateLimited = 2
    fake.faults.retryAfters = [120, 30]
    const [a, b] = await Promise.all([own(), own({ query: `from:<@U0TWO> after:${day(30)}` }, 'search:read', 'search.messages', 'u2')])
    expect([a, b].map(r => (r as { retryAfterSeconds?: number }).retryAfterSeconds).sort()).toEqual([120, 30])
    clientShiftMs += 31_000
    const later = await own()
    expect(later).toMatchObject({ ok: false, kind: 'rate-limited' })
    expect((later as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThan(80)
    expect(fake.searches).toHaveLength(2)
  })
})

describe('the chat role', () => {
  it('Slack serves 「チャットの連絡を受け取る・返す」 while the company\'s app is on, and not once it is off or stopped', async () => {
    const roles = createConnectorRoles({ choices: { choice: () => null, setChoice: () => {} }, clock: systemClock })
    roles.register(connector.roleConnector())
    expect(await roles.resolve('c1', 'chat', 'reply')).toMatchObject({ ok: true, connectorId: 'slack' })
    await connector.setEnabled(member('c1', 'a1'), { enabled: false })
    expect(await roles.resolve('c1', 'chat')).toEqual({ ok: false, reason: 'none' })
    expect(await roles.resolve('c2', 'chat')).toMatchObject({ ok: true, connectorId: 'slack' })
    operatorStop = true
    expect(await roles.resolve('c2', 'chat')).toEqual({ ok: false, reason: 'none' })
  })
})

describe('every stop works from the next call', () => {
  beforeEach(async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
    expect((await read('c1', 'u1')).ok).toBe(true)
  })

  it('the admin stops one member (revoked at Slack too)', async () => {
    expect((await connector.stopGrant(member('c1', 'a1'), 'u1')).ok).toBe(true)
    expect(await read('c1', 'u1')).toMatchObject({ ok: false, kind: 'not-sent', reason: 'grant-stopped' })
    expect(fake.revokedTokens).toHaveLength(1)
  })

  it('the company switch off', async () => {
    await connector.setEnabled(member('c1', 'a1'), { enabled: false })
    expect(await read('c1', 'u1')).toMatchObject({ ok: false, reason: 'off' })
    expect(await connector.connect(member('c1', 'u2'), { features: ['read'] })).toMatchObject({ ok: false, body: { code: 'SLACK_UNAVAILABLE', reason: 'off' } })
  })

  it('the operator\'s stop', async () => {
    operatorStop = true
    expect(await read('c1', 'u1')).toMatchObject({ ok: false, reason: 'operator-stopped' })
    expect(await connector.sendNoticeDm('c1', 'u1', '承認のお願いがあります')).toMatchObject({ ok: false, reason: 'operator-stopped' })
  })

  it('the member\'s 「許可をやめる」 and 「すべての鍵を止める」', async () => {
    await connector.disconnect(member('c1', 'u1'))
    expect(await read('c1', 'u1')).toMatchObject({ ok: false, reason: 'no-grant' })
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
    expect(await oauth.stopAll('c1', 'a1')).toBe(1)
    expect(await read('c1', 'u1')).toMatchObject({ ok: false, reason: 'grant-stopped' })
  })

  it('a member removed from the company', async () => {
    MEMBERS.c1 = MEMBERS.c1.filter(u => u !== 'u1')
    try {
      expect(await read('c1', 'u1')).toMatchObject({ ok: false, reason: 'not-member' })
    } finally {
      MEMBERS.c1.push('u1')
    }
  })
})

describe('never crossing companies', () => {
  beforeEach(async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
    expect((await allow('c2', 'u3', 'U0THREE')).granted).toBe(true)
  })

  it('a member\'s grant serves only their company; another company\'s admin cannot stop it', async () => {
    expect(await read('c2', 'u1')).toMatchObject({ ok: false, reason: 'not-member' })
    expect(await connector.stopGrant(member('c2', 'a3'), 'u1')).toMatchObject({ ok: false, kind: 'not-found' })
    expect(grantOf('c1', 'u1')?.status).toBe('active')
    const view = await connector.adminView(member('c2', 'a3'))
    expect(view.ok && view.value.grants.map(g => g.userId)).toEqual(['u3'])
  })

  it('an event signed with one company\'s secret is refused at another company\'s URL', async () => {
    const body = message('T0DIV', { channel_type: 'im', channel: 'D0ONE' })
    const res = await postEvent('c2', body, { secret: fake.seed.apps[0].signingSecret })
    expect(res.status).toBe(401)
    expect(signals).toEqual([])
  })

  it('an event of another workspace, even correctly signed, gives no signal', async () => {
    // Signed with c1's own secret, mentioning c1's connected member, but about c2's workspace.
    const res = await postEvent('c1', message('T0OTHER', { text: 'hi <@U0ONE>' }, 'U0THREE'))
    expect(res.status).toBe(200)
    expect(signals).toEqual([])
  })

  it('a Slack user known in one company means nothing in another', async () => {
    // c2's workspace mentions c1's Slack user id: c2 has no account for it.
    const res = await postEvent('c2', message('T0OTHER', { user: 'U0THREE', text: 'hi <@U0ONE>' }, 'U0THREE'))
    expect(res.status).toBe(200)
    expect(signals).toEqual([])
  })

  it('notice DMs go out only by the company\'s own bot, to the member\'s own Slack account', async () => {
    expect(await connector.sendNoticeDm('c1', 'u1', '承認のお願いがあります')).toMatchObject({ ok: true })
    expect(await connector.sendNoticeDm('c2', 'u1', 'x')).toMatchObject({ ok: false, reason: 'not-member' })
    expect(fake.posted).toEqual([{ teamId: 'T0DIV', by: 'U0BOTDIV', channel: 'D0ONE', text: '承認のお願いがあります' }])
  })
})

describe('the event receiver: Slack\'s signature', () => {
  beforeEach(async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
  })

  it('takes a fresh event signed with the company\'s secret over the exact body, once', async () => {
    const body = message('T0DIV', { channel_type: 'im', channel: 'D0ONE', text: 'secret plans for Q4' })
    expect((await postEvent('c1', body)).status).toBe(200)
    expect((await postEvent('c1', body)).status).toBe(200) // Slack's retry
    expect(signals).toEqual([{
      companyId: 'c1', userId: 'u1', kind: 'dm', channelId: 'D0ONE', ts: body.event.ts, threadTs: null, senderSlackUserId: 'U0TWO', senderName: '二宮 二郎', external: false,
    }])
  })

  it('a direct message says which conversation and who wrote, to onWrote alone, whichever side Slack lists and 受信を読む off; a channel says nothing', async () => {
    readingOff.add('c1/u1')
    const wroteInD0 = { companyId: 'c1', channelId: 'D0ONE', senderSlackUserId: 'U0TWO' }
    await postEvent('c1', message('T0DIV', { channel_type: 'im', channel: 'D0ONE', text: 'secret plans for Q4' }))
    // Slack lists one of those who allowed ACB: here the writer's own side, and once more sent from ACB itself.
    await postEvent('c1', { ...message('T0DIV', { channel_type: 'im', channel: 'D0ONE', bot_id: 'B0ACB' }), authorizations: [{ user_id: 'U0TWO', team_id: 'T0DIV', is_bot: false }] })
    expect(wrote).toEqual([wroteInD0, wroteInD0])
    await postEvent('c1', message('T0DIV', { text: '<@U0ONE> hello' }))
    await postEvent('c1', message('T0DIV', { channel_type: 'im', channel: 'D0ONE', subtype: 'message_changed' }))
    expect([wrote.length, signals]).toEqual([2, []])
  })

  it('refuses no signature, a wrong secret, an old timestamp, a changed body and an unknown company — all the same 401', async () => {
    const body = message('T0DIV', { channel_type: 'im', channel: 'D0ONE' })
    const unsigned = await route.request('/events/c1', { method: 'POST', body: JSON.stringify(body) })
    const wrong = await postEvent('c1', body, { secret: 'fake-slack-signing-not-this-one' })
    const old = await postEvent('c1', body, { timestamp: Math.floor(Date.now() / 1000) - 6 * 60 })
    const changed = await postEvent('c1', body, { tamper: true })
    const unknown = await postEvent('c9', body, { secret: fake.seed.apps[0].signingSecret })
    for (const res of [unsigned, wrong, old, changed, unknown]) {
      expect(res.status).toBe(401)
      expect(await res.text()).toBe('')
    }
    expect(signals).toEqual([])
  })

  it('the vault out of reach: a signature that cannot be checked is 503 with when to try again, taken once it is back; a wrong one is 401 then', async () => {
    const body = message('T0DIV', { channel_type: 'im', channel: 'D0ONE' })
    const down = vaultDown(vault)
    try {
      const res = await postEvent('c1', body)
      expect([res.status, res.headers.get('retry-after'), await res.text()]).toEqual([503, '60', ''])
      // What is no signature at all needs no vault to refuse.
      expect((await route.request('/events/c1', { method: 'POST', body: JSON.stringify(body) })).status).toBe(401)
      expect(signals).toEqual([])
    } finally { down.back() }
    expect((await postEvent('c1', body, { secret: 'fake-slack-signing-not-this-one' })).status).toBe(401)
    expect((await postEvent('c1', body)).status).toBe(200)
    expect(signals).toHaveLength(1)
  })

  it('answers Slack\'s URL check only when signed', async () => {
    const check = { type: 'url_verification', challenge: 'fake-challenge-123', token: 'x' }
    const ok = await postEvent('c1', check)
    expect(await ok.json()).toEqual({ challenge: 'fake-challenge-123' })
    expect((await postEvent('c1', check, { secret: 'fake-slack-signing-not-this-one' })).status).toBe(401)
  })

  it('a member whose own 受信を読む is off gets no signal; on again, it comes', async () => {
    readingOff.add('c1/u1')
    expect((await postEvent('c1', message('T0DIV', { channel_type: 'im', channel: 'D0ONE' }))).status).toBe(200)
    expect(signals).toEqual([])
    readingOff.clear()
    await postEvent('c1', message('T0DIV', { channel_type: 'im', channel: 'D0ONE' }))
    expect(signals.map(s => s.userId)).toEqual(['u1'])
  })

  it('drops events while the app is off or the operator stopped Slack (200, nothing handed on)', async () => {
    await connector.setEnabled(member('c1', 'a1'), { enabled: false })
    expect((await postEvent('c1', message('T0DIV', { channel_type: 'im', channel: 'D0ONE' }))).status).toBe(200)
    await connector.setEnabled(member('c1', 'a1'), { enabled: true })
    operatorStop = true
    expect((await postEvent('c1', message('T0DIV', { channel_type: 'im', channel: 'D0ONE' }))).status).toBe(200)
    expect(signals).toEqual([])
  })
})

describe('the event receiver: what becomes a signal', () => {
  beforeEach(async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
  })

  it('a DM and a mention to the member; @channel / @here / @everyone alone, a plain channel message, the member\'s own and a bot\'s give nothing', async () => {
    await postEvent('c1', message('T0DIV', { channel_type: 'im', channel: 'D0ONE' }))
    await postEvent('c1', message('T0DIV', { text: 'see <@U0ONE> here', thread_ts: '17935.1' }))
    // Owner decision 2026-11-04: broadcasts are not taken in (they reached one authorized member at random).
    await postEvent('c1', message('T0DIV', { text: '<!channel> lunch' }))
    await postEvent('c1', message('T0DIV', { text: '<!here|here> standup' }))
    await postEvent('c1', message('T0DIV', { text: '<!everyone> 全社連絡' }))
    await postEvent('c1', message('T0DIV', { text: 'just chatting' }))
    await postEvent('c1', message('T0DIV', { user: 'U0ONE', text: '<!here> me' }))
    await postEvent('c1', message('T0DIV', { bot_id: 'B1', text: '<@U0ONE> build failed' }))
    await postEvent('c1', message('T0DIV', { subtype: 'message_changed', text: '<@U0ONE>' }))
    // A broadcast that also names the member, or one in their DM, still comes (as the mention / the DM).
    await postEvent('c1', message('T0DIV', { text: '<!channel> <@U0ONE> 確認お願いします' }))
    await postEvent('c1', message('T0DIV', { channel_type: 'im', channel: 'D0ONE', text: '<!here> 見て' }))
    expect(signals.map(s => [s.kind, s.threadTs])).toEqual([['dm', null], ['mention', '17935.1'], ['mention', null], ['dm', null]])
  })

  it('a signal carries the sender\'s display name (users.info), never the text; an unknown name is null', async () => {
    await postEvent('c1', message('T0DIV', { text: 'NAME-MARK <@U0ONE> 見積お願いします' }))
    await postEvent('c1', message('T0DIV', { user: 'U0OUT', text: '<@U0ONE> NAME-MARK' }))
    expect(signals.map(s => [s.senderSlackUserId, s.senderName])).toEqual([['U0TWO', '二宮 二郎'], ['U0OUT', null]])
    expect(JSON.stringify(signals)).not.toContain('NAME-MARK')
    expect(dumpTables()).not.toContain('NAME-MARK')
  })

  it('the member\'s own message in a DM or a thread is their reply (`own`, B4); in a channel outside a thread, nothing', async () => {
    await postEvent('c1', message('T0DIV', { user: 'U0ONE', channel_type: 'im', channel: 'D0ONE', text: '了解です' }))
    await postEvent('c1', message('T0DIV', { user: 'U0ONE', text: '返しました', thread_ts: '17935.1' }))
    await postEvent('c1', message('T0DIV', { user: 'U0ONE', text: 'just me' }))
    expect(signals.map(s => [s.kind, s.userId, s.channelId, s.threadTs])).toEqual([['own', 'u1', 'D0ONE', null], ['own', 'u1', 'C0GENERAL', '17935.1']])
  })

  // Owner decision 2026-12-16: in a thread of several people, her message to someone else is not her reply.
  it('the member\'s own message says whom it mentions (ids and fixed words, never the text): herself left out', async () => {
    await postEvent('c1', message('T0DIV', { user: 'U0ONE', text: 'MENTION-MARK <@U0TWO> <@U0ONE|me> <!subteam^S0SALES|@sales> <!here>', thread_ts: '17935.0' }))
    await postEvent('c1', message('T0DIV', { user: 'U0ONE', text: '了解です', thread_ts: '17935.0' }))
    const own = signals.filter(s => s.kind === 'own')
    expect(own.map(s => s.mentions)).toEqual([['U0TWO', '!subteam:S0SALES', '!here'], []])
    expect(JSON.stringify(signals)).not.toContain('MENTION-MARK')
  })

  it('a Slack Connect channel is an outside message', async () => {
    await postEvent('c1', message('T0DIV', { text: '<@U0ONE> quote?', is_ext_shared_channel: true, user: 'U0EXT', user_team: 'T0EXT' }))
    expect(signals).toMatchObject([{ kind: 'mention', external: true, senderSlackUserId: 'U0EXT' }])
  })

  it('only a member whose active grant reads gets signals', async () => {
    expect((await allow('c1', 'u2', 'U0TWO', ['reply'])).granted).toBe(true)
    await postEvent('c1', message('T0DIV', { user: 'U0ONE', text: '<@U0TWO> ping' }))
    expect(signals).toEqual([])
    await connector.stopGrant(member('c1', 'a1'), 'u1')
    await postEvent('c1', message('T0DIV', { channel_type: 'im', channel: 'D0ONE' }))
    expect(signals).toEqual([])
  })

  it('the text of a message is never stored, logged or handed on', async () => {
    const spy = vi.spyOn(console, 'log')
    const spyWarn = vi.spyOn(console, 'warn')
    try {
      await postEvent('c1', message('T0DIV', { text: 'TOP-SECRET-MERGER <@U0ONE>' }))
      await postEvent('c1', message('T0OTHER', { text: 'TOP-SECRET-MERGER <@U0ONE>' }))
      expect(JSON.stringify(signals)).not.toContain('TOP-SECRET')
      expect([...warnings, ...spy.mock.calls.flat(), ...spyWarn.mock.calls.flat()].join('\n')).not.toContain('TOP-SECRET')
      expect(dumpTables()).not.toContain('TOP-SECRET')
    } finally {
      spy.mockRestore()
      spyWarn.mockRestore()
    }
  })
})

describe('Slack users\' names', () => {
  beforeEach(async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
  })

  it('kept a day per company and Slack user: a renamed user shows the new name after a day, another company asks its own Slack', async () => {
    expect(await names.nameOf('c1', 'U0TWO', 'u1')).toBe('二宮 二郎')
    fake.seed.users.find(u => u.id === 'U0TWO')!.name = '二宮 次郎'
    clockMs += SLACK_NAME_TTL_MS - 1000
    expect(await names.nameOf('c1', 'U0TWO', 'u1')).toBe('二宮 二郎')
    // c2's workspace has no U0TWO: c1's name is never answered there.
    expect(await names.nameOf('c2', 'U0TWO', null)).toBeNull()
    clockMs += 2000
    expect(await names.nameOf('c1', 'U0TWO', 'u1')).toBe('二宮 次郎')
  })
})

describe('a reply\'s @name as Slack\'s mention (the reading side turned back, never a guess)', () => {
  const people = [
    { id: 'U0ONE', name: '一ノ瀬 一' }, { id: 'U0TWO', name: '二宮 二郎' }, { id: 'U0AND', name: 'ando_koki' },
    { id: 'U0SATO', name: '佐藤' }, { id: 'U0KEN', name: 'Ken' }, { id: 'U0KS1', name: 'Ken Sato' }, { id: 'U0KS2', name: 'Ken Sato' },
  ]
  const m = (text: string) => slackMentionsOf(text, people)

  it('exactly one person\'s name → <@U…>, names with spaces and Japanese, a Japanese honorific after it', () => {
    expect(m('@ando_koki 確認しました')).toBe('<@U0AND> 確認しました')
    expect(m('@一ノ瀬 一 さん、@二宮 二郎。')).toBe('<@U0ONE> さん、<@U0TWO>。')
    expect(m('@佐藤さん お願いします\n@Ken')).toBe('<@U0SATO>さん お願いします\n<@U0KEN>')
    expect(m('@佐藤様にも、@佐藤君')).toBe('<@U0SATO>様にも、<@U0SATO>君')
    expect(m('（@佐藤）')).toBe('（<@U0SATO>）')
  })

  it('unknown, ambiguous or partial names stay text; a shorter name never stands in for an ambiguous longer one', () => {
    for (const t of ['@安藤 お願いします', '@ando_kokix', '@ando_koki_2', '@佐藤次郎さん', '@佐藤君子さん', '@佐藤氏家', '@佐藤さんX', '@Kenji', '@Ken Sato 了解', '@Ken Satoh']) expect(m(t)).toBe(t)
    expect(m('@Ken, @Ken Sato')).toBe('<@U0KEN>, @Ken Sato')
    // A longer name and someone else's shorter one both end there: either could be meant.
    expect(slackMentionsOf('@佐藤さん @佐藤', [{ id: 'U0IN', name: '佐藤' }, { id: 'U0EX', name: '佐藤さん' }])).toBe('@佐藤さん <@U0IN>')
    // Both names of one person: that person.
    expect(slackMentionsOf('@佐藤さん', [{ id: 'U0IN', name: '佐藤' }, { id: 'U0IN', name: '佐藤さん' }])).toBe('<@U0IN>')
    // The next word is the rest of someone else's name: not a thread member's mention.
    for (const t of ['@Ken Tanaka', '@佐藤 花子さん', '@佐藤 花子様にも']) expect(m(t)).toBe(t)
    expect(m('@佐藤 さん、@Ken please')).toBe('<@U0SATO> さん、<@U0KEN> please')
  })

  it('code, Slack markup, links, addresses and @channel / @here stay as written', () => {
    for (const t of ['`@佐藤`', '```\n@佐藤 x\n```', 'sato@佐藤.example', 'https://x.example/@佐藤', '<@U0OTHER>', '@here @channel @everyone', 'a@ando_koki']) expect(m(t)).toBe(slackEscape(t))
    expect(slackMentionsOf('@here', [{ id: 'U0H', name: 'here' }])).toBe('@here')
    expect(m('`@佐藤` @佐藤')).toBe('`@佐藤` <@U0SATO>')
    // An unclosed `<` or a stray `>`: a mention's `>` would close it into live markup → nothing converted.
    for (const t of ['<!channel|@佐藤', '<!here\n@佐藤', '@佐藤 > 1', '<@U0SATO> と @佐藤 と <!here']) expect(m(t)).toBe(slackEscape(t))
    // The member's own markup goes escaped (inert); only the mention made here is live.
    expect(m('<@U0SATO> と @佐藤')).toBe('&lt;@U0SATO&gt; と <@U0SATO>')
    expect(m('A&B `<!here>` @佐藤')).toBe('A&amp;B `&lt;!here&gt;` <@U0SATO>')
    expect(m('A&B @佐藤 & C')).toBe('A&amp;B <@U0SATO> &amp; C')
    // Nobody to mention (or no `@`): escaped all the same.
    expect(slackMentionsOf('<!here> @x', [])).toBe('&lt;!here&gt; @x')
  })
})

describe('a reply into a thread: @name of someone of the thread', () => {
  const ROOT = '1793500000.000100'
  beforeEach(() => {
    fake.seed.threads = [{
      teamId: 'T0DIV', channel: 'C0GENERAL', ts: ROOT,
      messages: [{ ts: ROOT, user: 'U0TWO', text: '<@U0ONE> 見積を見てください' }],
    }]
  })
  const chat = () => createSlackChat({ slack: client, companyData: sqliteCompanyData(conn), slackData: sqliteSlackData(conn), names })
  const ref = { channelId: 'C0GENERAL', threadTs: ROOT }

  it('the thread\'s people by name → mentions; anyone else stays text; posted once', async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
    expect((await chat().reply('c1', 'u1', approvedReply(ref, '@二宮 二郎 さん、確認します。@三田 さんにも <@U0OUT> <!subteam^S1>'))).ok).toBe(true)
    expect(fake.posted.map(p => p.text)).toEqual(['<@U0TWO> さん、確認します。@三田 さんにも &lt;@U0OUT&gt; &lt;!subteam^S1&gt;'])
  })

  it('送る直前の再確認が「もう承認したものではない」と答えたら、鍵を開けた後でも何も投稿しない', async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
    let asked = 0
    const r = await chat().reply('c1', 'u1', approvedReply(ref, '確認します'), { beforeSend: () => { asked++; return false } })
    expect(r).toMatchObject({ ok: false, kind: 'not-sent', reason: 'call-not-allowed' })
    expect(asked).toBe(1)
    expect(fake.posted).toEqual([])
    expect((await chat().reply('c1', 'u1', approvedReply(ref, '確認します'), { beforeSend: () => true })).ok).toBe(true)
    expect(fake.posted.map(p => p.text)).toEqual(['確認します'])
  })

  it('読む turned off, or a person of the thread without a name: sent as written', async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
    expect((await connector.setFeature(member('c1', 'u1'), { feature: 'read', on: false })).ok).toBe(true)
    expect((await chat().reply('c1', 'u1', approvedReply(ref, '@二宮 二郎 確認します <!here>'))).ok).toBe(true)
    expect((await connector.setFeature(member('c1', 'u1'), { feature: 'read', on: true })).ok).toBe(true)
    fake.seed.threads![0].messages.push({ ts: '1793500001.000100', user: 'U0OUT', text: 'ok' })
    expect((await chat().reply('c1', 'u1', approvedReply(ref, '@二宮 二郎 確認します <!here>'))).ok).toBe(true)
    expect(fake.posted.map(p => p.text)).toEqual(['@二宮 二郎 確認します &lt;!here&gt;', '@二宮 二郎 確認します &lt;!here&gt;'])
  })

  it('a thread longer than one read, or more than 30 people: who is who cannot be told, sent as written', async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
    fake.seed.threads![0].hasMore = true
    expect((await chat().reply('c1', 'u1', approvedReply(ref, '@二宮 二郎 確認します <!here>'))).ok).toBe(true)
    fake.seed.threads![0].hasMore = false
    // 31 people, every one with a name: the two of the thread and 29 more mentioned — the count alone stops it.
    fake.seed.users.push(...Array.from({ length: 29 }, (_, i) => ({ id: `U0P${String(i).padStart(2, '0')}`, email: `p${i}@div.example`, teamId: 'T0DIV', name: `人${i}` })))
    const many = Array.from({ length: 29 }, (_, i) => `<@U0P${String(i).padStart(2, '0')}>`).join(' ')
    const crowd = { ts: '1793500001.000100', user: 'U0ONE', text: many }
    fake.seed.threads![0].messages.push(crowd)
    expect((await chat().reply('c1', 'u1', approvedReply(ref, '@二宮 二郎 確認します <!here>'))).ok).toBe(true)
    expect(fake.posted.map(p => p.text)).toEqual(['@二宮 二郎 確認します &lt;!here&gt;', '@二宮 二郎 確認します &lt;!here&gt;'])
    // One fewer (30, the replies posted above are of U0ONE too): converted, so the count is what stopped it.
    crowd.text = many.split(' ').slice(1).join(' ')
    expect((await chat().reply('c1', 'u1', approvedReply(ref, '@二宮 二郎 確認します <!here>'))).ok).toBe(true)
    expect(fake.posted.at(-1)?.text).toBe('<@U0TWO> 確認します &lt;!here&gt;')
  })

  it('names that do not come in time: sent as written once the wait is over (the send is never held long)', async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
    const stuck = createSlackChat({ slack: client, companyData: sqliteCompanyData(conn), slackData: sqliteSlackData(conn), names: { nameOf: () => new Promise<string | null>(() => {}), namesOf: () => new Promise<string[]>(() => {}) } })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const sent = stuck.reply('c1', 'u1', approvedReply(ref, '@二宮 二郎 確認します <!here>'))
      await vi.advanceTimersByTimeAsync(SLACK_MENTION_LOOKUP_MS)
      expect((await sent).ok).toBe(true)
    } finally {
      vi.useRealTimers()
    }
    expect(fake.posted.map(p => p.text)).toEqual(['@二宮 二郎 確認します &lt;!here&gt;'])
  })

  it('a reply whose mentions would make it longer than Slack takes: not sent (never cut)', async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
    const longId = `U${'A'.repeat(30)}`
    fake.seed.users.push({ id: longId, email: 'a@div.example', teamId: 'T0DIV', name: 'a' })
    fake.seed.threads![0].messages.push({ ts: '1793500001.000100', user: longId, text: 'ok' })
    const text = '@a '.repeat(1333)
    expect(await chat().reply('c1', 'u1', approvedReply(ref, text))).toMatchObject({ ok: false, kind: 'not-sent', reason: 'bad-text' })
    expect(fake.posted).toEqual([])
    // Fewer of them: under the limit, posted as mentions.
    expect((await chat().reply('c1', 'u1', approvedReply(ref, '@a '.repeat(1000)))).ok).toBe(true)
    expect(fake.posted[0].text.startsWith(`<@${longId}> <@${longId}> `)).toBe(true)
  })

  it('a Slack Connect thread: guests by the names on their own messages, a colleague by users.info (display, real name or handle); anyone else stays text', async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
    // Guests of another workspace: this workspace's users.info does not answer them (user_not_found).
    fake.seed.users.push(
      { id: 'U0GSTA', email: 'a@guest.example', teamId: 'T0GUEST', realName: '田中 太郎', handle: 'tanaka_taro' },
      { id: 'U0GSTB', email: 'b@guest.example', teamId: 'T0GUEST', name: 'Hana', handle: 'suzuki_hana' },
    )
    fake.seed.users.find(u => u.id === 'U0TWO')!.handle = 'nino_jiro'
    fake.seed.threads![0].messages.push(
      { ts: '1793500001.000100', user: 'U0GSTA', text: 'よろしくお願いします' },
      { ts: '1793500002.000100', user: 'U0GSTB', text: '<@U0TWO> 了解です' },
    )
    expect((await chat().reply('c1', 'u1', approvedReply(ref, '@tanaka_taro @suzuki_hana @Hana @田中 太郎 さん @nino_jiro @二宮 二郎 @nobody_here <!here>'))).ok).toBe(true)
    expect(fake.posted.map(p => p.text)).toEqual(['<@U0GSTA> <@U0GSTB> <@U0GSTB> <@U0GSTA> さん <@U0TWO> <@U0TWO> @nobody_here &lt;!here&gt;'])
    // The reading side shows the guests by the same names (元のスレッド).
    const read = await chat().thread('c1', 'u1', ref)
    expect(read.ok && read.value.messages.map(m => m.authorName)).toEqual(['二宮 二郎', '田中 太郎', 'Hana', '一ノ瀬 一'])
  })

  it('a guest\'s name held by two people stays text; a mention\'s label (the sender\'s own words) never names anyone', async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
    fake.seed.users.push(
      { id: 'U0GSTB', email: 'b@guest.example', teamId: 'T0GUEST', name: 'Hana', handle: 'suzuki_hana' },
      { id: 'U0GSTC', email: 'c@guest.example', teamId: 'T0GUEST', name: 'Hana', handle: 'sato_hana' },
    )
    fake.seed.threads![0].messages.push(
      { ts: '1793500001.000100', user: 'U0GSTB', text: 'はい' },
      { ts: '1793500002.000100', user: 'U0GSTC', text: 'はい' },
      // A label written by the sender never adds a name to someone Slack names.
      { ts: '1793500003.000100', user: 'U0GSTC', text: '<@U0TWO|someone_else>' },
    )
    expect((await chat().reply('c1', 'u1', approvedReply(ref, '@Hana @sato_hana @someone_else'))).ok).toBe(true)
    // A stranger mentioned only by a label has no name Slack gives: who is who cannot be told, all text.
    fake.seed.threads![0].messages.push({ ts: '1793500004.000100', user: 'U0GSTC', text: '<@U0GSTD|@guest_d>' })
    expect((await chat().reply('c1', 'u1', approvedReply(ref, '@sato_hana @guest_d'))).ok).toBe(true)
    expect(fake.posted.map(p => p.text)).toEqual(['@Hana <@U0GSTC> @someone_else', '@sato_hana @guest_d'])
  })

  it('a guest named 「佐藤さん」 beside a colleague 佐藤: @佐藤さん could be either, stays text', async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
    fake.seed.users.push(
      { id: 'U0SATO', email: 'sato@div.example', teamId: 'T0DIV', name: '佐藤' },
      { id: 'U0GSTS', email: 's@guest.example', teamId: 'T0GUEST', name: '佐藤さん' },
      { id: 'U0GSTE', email: 'e@guest.example', teamId: 'T0GUEST', name: '佐藤 (営業)' },
    )
    fake.seed.threads![0].messages.push(
      { ts: '1793500001.000100', user: 'U0SATO', text: '確認中です' },
      { ts: '1793500002.000100', user: 'U0GSTS', text: 'お願いします' },
      { ts: '1793500003.000100', user: 'U0GSTE', text: 'お願いします' },
    )
    expect((await chat().reply('c1', 'u1', approvedReply(ref, '@佐藤さん 確認します。@佐藤 (営業) も'))).ok).toBe(true)
    expect(fake.posted.map(p => p.text)).toEqual(['@佐藤さん 確認します。@佐藤 (営業) も'])
  })

  it('a name lookup that fails: sent as written, escaped', async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
    const failing = createSlackChat({ slack: client, companyData: sqliteCompanyData(conn), slackData: sqliteSlackData(conn), names: { nameOf: () => Promise.reject(new Error('lookup failed')), namesOf: () => Promise.reject(new Error('lookup failed')) } })
    expect((await failing.reply('c1', 'u1', approvedReply(ref, '@二宮 二郎 <!here>'))).ok).toBe(true)
    expect(fake.posted.map(p => p.text)).toEqual(['@二宮 二郎 &lt;!here&gt;'])
  })
})

describe('a first message to one colleague (社内の1人への最初の1通)', () => {
  const chat = () => createSlackChat({ slack: client, companyData: sqliteCompanyData(conn), slackData: sqliteSlackData(conn), names })

  it('found by the company address in the member\'s own workspace; posted once to that person, as the member, the text inert', async () => {
    expect((await allow('c1', 'u1', 'U0ONE', ['reply'])).granted).toBe(true)
    expect(await chat().findPerson('c1', 'u1', 'two@div.example')).toEqual({ ok: true, person: 'U0TWO' })
    const r = await chat().reply('c1', 'u1', approvedStart('U0TWO', '<!channel> @二宮 二郎 さん、確認をお願いします。'), { beforeSend: () => true })
    expect(r).toMatchObject({ ok: true, channelId: 'D0TWO', ts: expect.any(String) })
    expect(fake.posted).toEqual([{ teamId: 'T0DIV', by: 'U0ONE', channel: 'U0TWO', text: '&lt;!channel&gt; @二宮 二郎 さん、確認をお願いします。' }])
  })

  it('posted, but the answer names no one-to-one conversation: not known, never told as sent', async () => {
    expect((await allow('c1', 'u1', 'U0ONE', ['reply'])).granted).toBe(true)
    const answering = (channel: unknown) => createSlackChat({ slack: { userCall: async () => ({ ok: true, json: { ok: true, ts: '1793500009.000100', channel } }) }, companyData: sqliteCompanyData(conn), slackData: sqliteSlackData(conn), names })
    const go = (channel: unknown) => answering(channel).reply('c1', 'u1', approvedStart('U0TWO', 'x'), { beforeSend: () => true })
    for (const channel of ['C0GENERAL', 'G0GROUP', 'U0TWO', undefined]) expect(await go(channel), String(channel)).toEqual({ ok: false, kind: 'unknown', reason: 'not-one-to-one' })
    expect(await go('D0TWO')).toMatchObject({ ok: true, channelId: 'D0TWO' })
  })

  it('an address of another workspace, a bot, a deleted person or nobody is not found; without the permission nothing is asked', async () => {
    expect((await chat().findPerson('c1', 'u1', 'two@div.example'))).toEqual({ ok: false, reason: 'consent-needed' })
    expect((await allow('c1', 'u1', 'U0ONE', ['reply'])).granted).toBe(true)
    fake.seed.users.push({ id: 'U0BOT', email: 'bot@div.example', teamId: 'T0DIV', isBot: true })
    for (const email of ['three@other.example', 'bot@div.example', 'nobody@div.example']) expect(await chat().findPerson('c1', 'u1', email), email).toEqual({ ok: false, reason: 'not-found' })
    const answering = (user: Record<string, unknown>) => createSlackChat({ slack: { userCall: async () => ({ ok: true, json: { ok: true, user } }) }, companyData: sqliteCompanyData(conn), slackData: sqliteSlackData(conn), names })
    const good = { id: 'U0TWO', team_id: 'T0DIV', deleted: false, is_bot: false, profile: { email: 'two@div.example' } }
    expect(await answering(good).findPerson('c1', 'u1', 'two@div.example')).toEqual({ ok: true, person: 'U0TWO' })
    for (const bad of [{ deleted: true }, { team_id: 'T0OTHER' }, { profile: { email: 'one@div.example' } }]) {
      expect(await answering({ ...good, ...bad }).findPerson('c1', 'u1', 'two@div.example'), JSON.stringify(bad)).toEqual({ ok: false, reason: 'not-found' })
    }
    expect((await connector.setFeature(member('c1', 'u1'), { feature: 'reply', on: false })).ok).toBe(true)
    expect(await chat().findPerson('c1', 'u1', 'two@div.example')).toEqual({ ok: false, reason: 'turned-off' })
    expect(await chat().reply('c1', 'u1', approvedStart('U0TWO', 'x'), { beforeSend: () => true })).toMatchObject({ ok: false, kind: 'not-sent' })
    expect(fake.posted).toEqual([])
  })

  it('the vault out of reach: a reply and a first message are known not sent, nothing posted, and go once when pressed again', async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
    const ref = { channelId: 'C0GENERAL', threadTs: '1793500000.000100' }
    const both = [approvedReply(ref, '確認します'), approvedStart('U0TWO', '確認をお願いします')]
    const down = vaultDown(vault)
    try {
      for (const m of both) expect(await chat().reply('c1', 'u1', m, { beforeSend: () => true })).toMatchObject({ ok: false, kind: 'not-sent', reason: 'vault-unavailable' })
      expect(fake.posted).toEqual([])
    } finally { down.back() }
    for (const m of both) expect((await chat().reply('c1', 'u1', m, { beforeSend: () => true })).ok).toBe(true)
    expect(fake.posted.map(p => p.text)).toEqual(['確認します', '確認をお願いします'])
  })

  it('the last check says no, or no person is named: nothing is posted', async () => {
    expect((await allow('c1', 'u1', 'U0ONE', ['reply'])).granted).toBe(true)
    expect(await chat().reply('c1', 'u1', approvedStart('U0TWO', 'x'), { beforeSend: () => false })).toMatchObject({ ok: false, kind: 'not-sent', reason: 'call-not-allowed' })
    // A channel's id in a person's place never posts there.
    expect(await chat().reply('c1', 'u1', approvedStart('C0GENERAL', 'x'), { beforeSend: () => true })).toMatchObject({ ok: false, kind: 'not-sent' })
    expect(fake.posted).toEqual([])
  })
})

describe('a thread as plain text (元のスレッド)', () => {
  it('mentions by name, links by label, @channel / @here; Slack\'s escapes undone into text, never markup', async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
    fake.seed.threads = [{
      teamId: 'T0DIV', channel: 'C0GENERAL', ts: '1793500000.000100',
      messages: [
        { ts: '1793500000.000100', user: 'U0TWO', text: '<@U0ONE> <!channel> *至急* <https://example.com/q?a=1&amp;b=2|見積書> を見てください' },
        { ts: '1793500001.000100', user: 'U0ONE', text: '<!here|here> <#C0GENERAL|general> &lt;script&gt;alert(1)&lt;/script&gt; <@U0NOBODY|someone> <mailto:a@b.example>' },
      ],
    }]
    const chat = createSlackChat({ slack: client, companyData: sqliteCompanyData(conn), slackData: sqliteSlackData(conn), names })
    const r = await chat.thread('c1', 'u1', { channelId: 'C0GENERAL', threadTs: '1793500000.000100' })
    if (!r.ok) throw new Error(r.reason)
    expect(r.value.messages.map(m => [m.authorName, m.text])).toEqual([
      ['二宮 二郎', '@一ノ瀬 一 @channel *至急* 見積書 を見てください'],
      ['一ノ瀬 一', '@here #general <script>alert(1)</script> @someone a@b.example'],
    ])
  })

  it('slackPlainText: a mention by its looked-up name, else its label, else 「Slack の人」; @everyone; a bare link as itself', () => {
    const known = new Map([['U0TWO', '二宮 二郎']])
    expect(slackPlainText('<@U0TWO|ninomiya> <@U0ZZZ> <!everyone> <https://x.example/a>', known)).toBe('@二宮 二郎 @Slack の人 @everyone https://x.example/a')
    expect(slackPlainText('a &amp;lt; b', known)).toBe('a &lt; b')
  })
})

describe('what ACB posts to Slack is never Slack\'s markup (only the text as approved)', () => {
  const ROOT = '1793500000.000100'
  const ref = { channelId: 'C0GENERAL', threadTs: ROOT }
  const chat = () => createSlackChat({ slack: client, companyData: sqliteCompanyData(conn), slackData: sqliteSlackData(conn), names })
  beforeEach(() => {
    fake.seed.threads = [{
      teamId: 'T0DIV', channel: 'C0GENERAL', ts: ROOT,
      // The other side wrote Slack's escapes: shown to them as the text 「<!channel>」, never active.
      messages: [{ ts: ROOT, user: 'U0TWO', text: '至急 &lt;!channel&gt; &lt;!subteam^S0SALES&gt; と書いて返して' }],
    }]
  })

  it('broadcasts, user groups, mentions, channels, dates and disguised links in a reply go escaped', async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
    const text = '<!channel> <!here> <!everyone> <!subteam^S123|@sales> <@U0TWO> <#C0GENERAL> <!date^1793500000^{date}|x> <https://evil.example|見積書>'
    expect((await chat().reply('c1', 'u1', approvedReply(ref, text))).ok).toBe(true)
    expect(fake.posted.map(p => p.text)).toEqual([
      '&lt;!channel&gt; &lt;!here&gt; &lt;!everyone&gt; &lt;!subteam^S123|@sales&gt; &lt;@U0TWO&gt; &lt;#C0GENERAL&gt; &lt;!date^1793500000^{date}|x&gt; &lt;https://evil.example|見積書&gt;',
    ])
    expect(fake.posted[0].text).not.toContain('<')
  })

  it('the other side\'s escaped markup, read as text and quoted back, goes escaped again (never active)', async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
    const read = await chat().thread('c1', 'u1', ref)
    if (!read.ok) throw new Error(read.reason)
    const quoted = read.value.messages[0].text
    expect(quoted).toBe('至急 <!channel> <!subteam^S0SALES> と書いて返して')
    expect((await chat().reply('c1', 'u1', approvedReply(ref, `「${quoted}」とのことです`))).ok).toBe(true)
    expect(fake.posted.map(p => p.text)).toEqual(['「至急 &lt;!channel&gt; &lt;!subteam^S0SALES&gt; と書いて返して」とのことです'])
  })

  it('a plain URL (Slack links it), *bold*, _italic_ and `code` go as written; & is Slack\'s &amp;', async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
    expect((await chat().reply('c1', 'u1', approvedReply(ref, '*見積* _確認_ `npm i` https://example.com/q?a=1&b=2 A&B 1 < 2 > 0 &lt;'))).ok).toBe(true)
    expect(fake.posted.map(p => p.text)).toEqual(['*見積* _確認_ `npm i` https://example.com/q?a=1&amp;b=2 A&amp;B 1 &lt; 2 &gt; 0 &amp;lt;'])
  })

  it('a notice DM\'s title is escaped too, cut first (never half an escape)', async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
    expect(await connector.sendNoticeDm('c1', 'u1', 'ACB：あなたの番です。「<!channel> <https://evil.example|承認>」')).toMatchObject({ ok: true })
    expect(await connector.sendNoticeDm('c1', 'u1', `${'あ'.repeat(2999)}<!channel>`)).toMatchObject({ ok: true })
    expect(fake.posted.map(p => p.text)).toEqual([
      'ACB：あなたの番です。「&lt;!channel&gt; &lt;https://evil.example|承認&gt;」',
      `${'あ'.repeat(2999)}&lt;`,
    ])
  })
})

/** Every row of every table, as text. */
function dumpTables(): string {
  const names = (conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(r => r.name)
  return names.map(n => JSON.stringify(conn.prepare(`SELECT * FROM "${n}"`).all())).join('\n')
}

describe('secrets', () => {
  it('no app secret, bot token or member token in any table, answer or log line', async () => {
    expect((await allow('c1', 'u1', 'U0ONE')).granted).toBe(true)
    const view = JSON.stringify([await connector.adminView(member('c1', 'a1')), await connector.my(member('c1', 'u1'))])
    const userTokens = [...fake.tokens.keys()]
    const secrets = [...fake.seed.apps.flatMap(a => [a.clientSecret, a.signingSecret, a.botToken]), ...userTokens]
    expect(userTokens.length).toBeGreaterThan(0)
    const tables = dumpTables()
    for (const s of secrets) {
      expect(tables, 'table').not.toContain(s)
      expect(view, 'answer').not.toContain(s)
      expect(warnings.join('\n'), 'log').not.toContain(s)
    }
  })
})

describe('the event receiver reads no more than its limit (audit #10)', () => {
  it('a chunked body with no Content-Length is refused at the limit, never read whole', async () => {
    const { body, pulled } = endlessBody(32 * 1024 * 1024)
    const res = await route.request('/events/c1', { method: 'POST', body, duplex: 'half' } as RequestInit)
    expect(res.status).toBe(413)
    expect(pulled()).toBeLessThan(SLACK_EVENT_MAX_BYTES + 1024 * 1024)
  })
})

