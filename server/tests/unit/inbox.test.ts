/**
 * The inbox (来た連絡, `.claude/rules/inbox.md`): services/mail/inbox.ts over the
 * real SQLite handle and the engine's service writer, with a fake mail
 * connector registered for the core `mail` role (no Google, no Slack).
 *
 * Guards:
 * - the To person's own record (持ち主だけ): nobody else — CC, other members,
 *   the company owner, admins — can read it, list it or be told of it;
 * - CC is told nothing (setting: 確認待ち for the CC reporter instead);
 *   several To: the first (setting: 確認待ち, told with `intake_unsure`);
 * - a shared address is the department's turn; only its readers see and take it;
 * - internal mail and spam are not taken in; newsletters and automatic mail
 *   go to 「やることにしなかった一覧」 (the owner's only); a person's
 *   「やることにする」 wins over the AI;
 * - one interaction per thread, a message id once; no body is stored;
 * - their reply moves a 返事待ち to the AI's check and tells the assignee
 *   (`reply_arrived`), an automatic reply does not; a reply that reached
 *   another member only is not the owner's; a reply of the company ends it
 *   or has the AI check it (setting);
 * - the AI's judgement makes a 返事のお願い: owner-only like its message, due
 *   = the message's deadline or the company's 目安 (翌営業日, holidays);
 * - polling through the role: reconnecting reads back at most 7 days, a
 *   longer break is an unchecked gap shown to its member only;
 * - another company's settings and messages change nothing;
 * - B4: what the AI judges by is its owner's alone (a 返事のお願い answers
 *   its message and why it is the AI's turn); a task the AI made counts only
 *   when it names the message, and a second run sees what the first one made;
 * - the member's own reply (Gmail, Slack — a Slack DM is seldom threaded: their
 *   next plain message in that DM within 3 days) ends what it answered: a
 *   draft made for it is discarded, an unjudged message is handled, the AI
 *   makes no 返事のお願い for an answered thread; a reply ACB cannot see is
 *   the person's 「もう返した」, which drops every reply draft to that 連絡 too;
 * - B5 追いかけ: past 返事の見込み (never before) the server clock puts a 返事待ち
 *   into the AI's turn to draft a nudge (自動で進める on; else the assignee's);
 *   their reply then sends it to the AI's check and drops the nudge's draft;
 *   the AI is told why it is its turn (draft / follow_up / check_reply).
 * - owner FB #19, a reply sent elsewhere (the phone, Gmail / Slack itself): the
 *   member's Sent mail found by the poll ends what it answered like any reply of
 *   theirs; another member's sent mail never moves someone else's records; tasks
 *   made from the message become the member's AI's check, which may complete
 *   only their own open tasks from that message (notice, undo), or notes
 *   「返事は済み」 — with 自動で進める off, the note alone.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import type { InboxSource } from '../../src/ports/inbox'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createServiceRecordWriter, type RecordChange, type ServiceActor } from '../../src/services/record-engine'
import { createIdentityService } from '../../src/services/identities'
import { createInboxService, NEEDS_REPLY_NOTE, REPLY_NOT_PICKED_NOTE, SOURCE_GONE_CLOSED_NOTE, SOURCE_GONE_NOTE, type InboxService } from '../../src/services/mail/inbox'
import type { ThreadUnavailableReason } from '../../shared/types/threads'
import { createOwnAiMakes } from '../../src/services/own-ai-makes'
import { createRecordEngine, type RecordEngine } from '../../src/services/record-engine'
import { createServerClock } from '../../src/services/server-clock'
import { createDecideListService } from '../../src/services/decide-list'
import { canonicalTypeJson, parseTypeFile } from '../../../shared/core/record-types'

const CUSTOMER_TYPE = '---\nlabel: 顧客\nversion: 1\nstorage: server\nimplements: [actor]\nfields:\n  counterpart_kind: { label: 会社か人か, kind: choice, options: [company, person], source: server }\n  domain: { label: ドメイン, kind: text, source: server }\n  email: { label: メール, kind: text, source: server }\nstates: [active]\n---\n'
import { sendOutcomeOf } from '../../../shared/core/send-outcome'
import { SENT_NUMBERS_WAIT_MS, type SentMailNumber } from '../../src/services/mail/sent-numbers'
import { createConnectorRoles } from '../../src/services/connector-roles'
import { noticeKind, repliedDoneOf } from '../../src/services/notifications'
import { recordReader } from '../../src/services/record-access'
import { acbSentFor, slackSignalMessage } from '../../src/composition/inbox'
import type { Member } from '../../src/services/access'
import { defaultTaskSettings, replyTarget } from '../../../shared/core/task-settings'
import { CLOCK_ACTOR, coreTypeDefinitions, WAIT_OVER_ACTION } from '../../../shared/core/core-types'
import type { IncomingMessage } from '../../../shared/types/inbox'
import type { ConnectorRole } from '../../../shared/core/connector-roles'
import type { ConnectedNotifier } from '../../../shared/core/notification-senders'
import { concernedOver } from '../helpers/concerned'
import { insertRun } from '../helpers/run-move'

const TS = '2026-11-02T00:00:00.000Z'
const ROLES: Record<string, string> = { 'u-owner': 'owner', 'u-admin': 'admin' }
const EMAILS: Record<string, string> = {
  'u-owner': 'boss@acme.example', 'u-admin': 'admin@acme.example', 'u-alice': 'alice@acme.example',
  'u-bob': 'bob@acme.example', 'u-carol': 'carol@acme.example', 'u-mallory': 'mallory@gmail.com',
}
const MEMBERS = Object.keys(EMAILS)

let conn: Database.Database
let source: CompanyDataSource
let inbox: InboxService
let nowMs = Date.parse('2026-11-02T01:00:00.000Z')
let told: Array<{ companyId: string; userIds: string[]; change?: RecordChange }> = []
let n = 0
let mailbox: Record<string, IncomingMessage[] | 'not-connected'> = {}
let ready = new Set<string>()
/** The fake source stops at its limit: only messages from this time on are listed. */
let cutAt: string | null = null
let listedSince: string[] = []
let engine: RecordEngine
let serviceWriter: ReturnType<typeof createServiceRecordWriter>
/** The company's own days off (task settings), for the reply 目安. */
let companyHolidays: string[] = []
let roles: ReturnType<typeof createConnectorRoles>
/** Members whose own Slack grant reads (the composition's `connectorReadsFor`). */
let slackReads = new Set<string>()
/** What installed connector plugins declare (the composition's `pluginNotifiers`). */
let pluginNotifiers: ConnectedNotifier[] = []
/** Members whose own 自動で進める is off (the composition's `autoRunFor`). */
let autoRunOff = new Set<string>()
/** Companies whose 「使う機能」 受信の振り分け・返事のお願い is off (records.md "Features on and off"). */
let inboxOff = new Set<string>()
/** Members whose own 「AI に完了を頼めるようにする」 is on (the composition's `aiAskedOn`). */
let askedOn = new Set<string>()
/** Types whose 「使う機能」 is off (the composition's `typeOff`). */
let typesOff = new Set<string>()
/** Why each message's original thread does not read now (absent: it reads). */
let unreadable = new Map<string, ThreadUnavailableReason>()
/** The messages whose AI run stopped, and the messages whose thread was asked for, in order. */
let stopped = new Set<string>()
let threadAsked: string[] = []
/** Members whose own 来た連絡 is off (「画面に出す物」, the composition's `takesFor`), and whose 返事のお願い is (`ownAiMakes`). */
let messagesOff = new Set<string>()
/** Whose 来た連絡 could not be read (`takesFor` null). */
let messagesUnread = new Set<string>()
let repliesOff = new Set<string>()
let listedFor: Array<string[] | undefined> = []
/** The sent copies asked for, in order, and what the member's mailbox answers for one. */
let copiesAsked: string[] = []
type CopyAnswer = Awaited<ReturnType<SentMailNumber>>
let copies: (id: string) => CopyAnswer | Promise<CopyAnswer> = () => ({ ok: false, reason: 'unavailable' })

const m = (userId: string, co = 'a'): Member => ({ companyId: co, userId, role: ROLES[userId] ?? 'member' })
const AI = (userId: string): ServiceActor => ({ id: userId, kind: 'ai', source: 'claude-code', conversationId: 'conv-1', runId: null })

function company(id: string) {
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, id, 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '', 'company', ?)").run(`${id}-root`, id, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'everyone', NULL, 1, 1, ?)").run(`${id}-root-r`, `${id}-root`, TS)
  // 営業部: u-carol cannot read it.
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '営業部', 'folder', ?)").run(`${id}-sales`, id, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'everyone', NULL, 1, 1, ?)").run(`${id}-sales-e`, `${id}-sales`, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'user', 'u-carol', 0, 0, ?)").run(`${id}-sales-c`, `${id}-sales`, TS)
  // 経理部: a private folder.
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES (?, ?, '経理部', 'folder', ?, ?)").run(`${id}-priv`, id, `${id}-repo`, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'everyone', NULL, 0, 0, ?)").run(`${id}-priv-e`, `${id}-priv`, TS)
  const records = source.forCompany(id).records
  records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records, TS)
}

function mail(over: Partial<IncomingMessage> & { to?: IncomingMessage['to'] } = {}): IncomingMessage {
  const k = ++n
  return {
    channel: 'email', messageId: `<m${k}@client.example>`, sourceRef: `fake:${k}`, threadRef: `thread-${k}`,
    occurredAt: '2026-11-02T01:00:00.000Z', subject: `お見積りのお願い ${k}`,
    from: { address: 'tanaka@client.example', name: '田中' }, to: [{ address: 'alice@acme.example' }], cc: [],
    ...over,
  }
}

const handle = (co = 'a') => source.forCompany(co)
const interactions = (co = 'a') => handle(co).records.candidates({ types: ['interaction'] }, 100)
const stateOf = (id: string, co = 'a') => handle(co).records.states([id])[0]
const fieldsOf = (id: string, co = 'a') => JSON.parse(stateOf(id, co).fields) as Record<string, unknown>
const canRead = (userId: string, id: string, co = 'a') => {
  const row = handle(co).records.byIds([id])[0]
  return recordReader(m(userId, co), handle(co).scopes.listWithRules(), concernedOver(source)).record(row)
}
/** The notices the engine's notify would write: member → kind (never the actor). */
function notices(): Array<{ userId: string; kind: string }> {
  const final = (type: string) => new Set(coreTypeDefinitions().find(d => d.name === type)?.final ?? [])
  return told.filter(t => t.change).flatMap(t => t.userIds
    .filter(u => u !== t.change!.entry.actorId && canRead(u, t.change!.entry.recordId, t.companyId))
    .map(u => ({ userId: u, kind: noticeKind(u, t.change!, final(t.change!.type)) })))
}
function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
function settings(body: Record<string, unknown>, co = 'a') {
  ok(inbox.update(m('u-admin', co), body))
}

beforeEach(() => {
  n = 0
  companyHolidays = []
  slackReads = new Set()
  pluginNotifiers = []
  autoRunOff = new Set()
  inboxOff = new Set()
  askedOn = new Set()
  typesOff = new Set()
  unreadable = new Map()
  stopped = new Set()
  threadAsked = []
  messagesOff = new Set()
  messagesUnread = new Set()
  repliesOff = new Set()
  listedFor = []
  told = []
  mailbox = {}
  ready = new Set()
  cutAt = null
  listedSince = []
  copiesAsked = []
  copies = () => ({ ok: false, reason: 'unavailable' })
  nowMs = Date.parse('2026-11-02T01:00:00.000Z')
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  let id = 0
  const clock = { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs }
  const ids = { newId: () => `id-${++id}`, newToken: () => `${String(++id).padStart(16, '0')}ffffffffffffffff` }
  const roleOf = (_co: string, userId: string) => (MEMBERS.includes(userId) ? ROLES[userId] ?? 'member' : null)
  const writer = createServiceRecordWriter({
    companyData: source, transactions: sqliteTransactions(conn), clock, ids,
    isMember: (co, u) => roleOf(co, u) !== null, roleOf,
    notify: (companyId, userIds, change) => { told.push({ companyId, userIds, change }) },
  })
  serviceWriter = writer
  const identities = createIdentityService({ companyData: source, transactions: sqliteTransactions(conn), clock, ids, concerned: concernedOver(source) })
  const choices = new Map<string, string | null>()
  roles = createConnectorRoles({
    choices: { choice: (co, role) => choices.get(`${co}:${role}`) ?? null, setChoice: (co, role, c) => { choices.set(`${co}:${role}`, c) } },
    clock,
  })
  roles.register({ id: 'fakemail', servings: [{ role: 'mail', operations: ['read', 'send'], capabilities: [] }], usable: async () => true })
  inbox = createInboxService({
    companyData: source, concerned: concernedOver(source), clock, ids, writer, transactions: sqliteTransactions(conn),
    resolveAddress: (member, address) => identities.resolveAddress(member, address),
    roleOf,
    memberAddresses: () => MEMBERS.map(u => ({ userId: u, email: EMAILS[u] })),
    taskSettings: () => defaultTaskSettings(),
    roles: { resolve: (co, role: ConnectorRole, op) => roles.resolve(co, role, op ?? null) },
    connectorReadsFor: (_co, userId, connectorId) => connectorId === 'slack' && slackReads.has(userId),
    pluginNotifiers: async () => pluginNotifiers,
    autoRunFor: (_co, userId) => !autoRunOff.has(userId),
    enabled: co => !inboxOff.has(co),
    takesFor: (_co, userId) => (messagesUnread.has(userId) ? null : !messagesOff.has(userId)),
    ownAiMakes: createOwnAiMakes({ companyData: source, stops: (_co, userId, which) => which === 'replyRequests' && repliesOff.has(userId) }),
    typeOff: (_co, type) => typesOff.has(type),
    threadUnreadable: async (_member, id) => { threadAsked.push(id); return unreadable.get(id) ?? null },
    stoppedRun: (_co, id, step) => step === 'inbox-triage' && stopped.has(id),
    sentByAcb: acbSentFor(source, clock.nowMs),
    sentMailNumber: async (_co, _userId, id) => { copiesAsked.push(id); return copies(id) },
  })
  engine = createRecordEngine({
    companyData: source, concerned: concernedOver(source), transactions: sqliteTransactions(conn), clock, ids,
    files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
    managedFolders: () => [], isMember: (co, u) => roleOf(co, u) !== null, roleOf, notify: () => {},
    afterAct: (co, change) => inbox.afterAct(co, change),
    // As composition.ts: the company's reply 目安 with its own holidays.
    replyGuideline: (_co, at) => replyTarget(at, defaultTaskSettings().reply, companyHolidays).date,
    aiAskedOn: (_co, u) => askedOn.has(u),
  })
  const fake: InboxSource = {
    async listSince(_co, userId, since, withAddresses) {
      listedFor.push(withAddresses)
      listedSince.push(since)
      const box = mailbox[userId] ?? []
      if (box === 'not-connected') return box
      const listed = box.filter(x => x.occurredAt >= since)
      return cutAt ? { messages: listed.filter(x => x.occurredAt >= cutAt!), readFrom: cutAt } : listed
    },
    async ready(_co, userId) {
      if (userId === 'u-carol') throw new Error('provider down')
      return ready.has(userId)
    },
  }
  inbox.registerSource('fakemail', fake)
  company('a')
  company('b')
})

describe('who a message belongs to', () => {
  it('the To person\'s own record: in their AI\'s turn, nobody else reads or hears of it', () => {
    expect(inbox.receive('a', 'u-bob', mail({ cc: [{ address: 'bob@acme.example' }, { address: 'carol@acme.example' }] }))).toBe('created')
    const [row] = interactions()
    expect(row.personalOwner).toBe('u-alice')
    expect(stateOf(row.id).state).toBe('received')
    expect(fieldsOf(row.id)).toMatchObject({ assignee: 'u-alice', channel: 'email', intake_reason: 'to', from_address: 'tanaka@client.example' })
    for (const u of ['u-bob', 'u-carol', 'u-owner', 'u-admin']) expect(canRead(u, row.id)).toBe(false)
    expect(canRead('u-alice', row.id)).toBe(true)
    // The AI's turn is not a person's: nobody gets a notice.
    expect(notices()).toEqual([])
    // Naming it: the same answer as a missing record, for the CC reporter and the company owner alike.
    const missing = inbox.item(m('u-bob'), 'interaction-0000000000000000')
    for (const u of ['u-bob', 'u-owner']) expect(inbox.item(m(u), row.id)).toEqual(missing)
    expect(ok(inbox.item(m('u-alice'), row.id)).messages).toHaveLength(1)
  })

  it('CC only: nothing; with the setting, 確認待ち for the CC reporter alone', () => {
    const cc = () => mail({ to: [{ address: 'someone@partner.example' }], cc: [{ address: 'bob@acme.example' }, { address: 'carol@acme.example' }] })
    expect(inbox.receive('a', 'u-bob', cc())).toBe('skipped')
    expect(interactions()).toEqual([])
    settings({ ccOnly: 'unsure' })
    expect(inbox.receive('a', 'u-bob', cc())).toBe('created')
    const [row] = interactions()
    expect(row.personalOwner).toBe('u-bob')
    expect(stateOf(row.id).state).toBe('unsure')
    expect(notices()).toEqual([{ userId: 'u-bob', kind: 'intake_unsure' }])
  })

  it('several in To: the first; with the setting, 確認待ち told to that one only', () => {
    const two = () => mail({ to: [{ address: 'Bob@ACME.example' }, { address: 'alice@acme.example' }] })
    inbox.receive('a', 'u-alice', two())
    expect(interactions()[0].personalOwner).toBe('u-bob')
    expect(fieldsOf(interactions()[0].id).intake_reason).toBe('multiple_to')
    settings({ multipleTo: 'unsure' })
    told = []
    inbox.receive('a', 'u-alice', two())
    const unsure = interactions().find(r => stateOf(r.id).state === 'unsure')!
    expect(unsure.personalOwner).toBe('u-bob')
    expect(notices()).toEqual([{ userId: 'u-bob', kind: 'intake_unsure' }])
  })

  it('a shared address is the department\'s turn: its readers see it, one of them takes it', () => {
    settings({ sharedAddresses: [{ address: 'info@acme.example', folder: '営業部' }] })
    inbox.receive('a', 'u-alice', mail({ to: [{ address: 'info@acme.example' }] }))
    const [row] = interactions()
    expect(row.personalOwner).toBeNull()
    expect(row.folder).toBe('営業部')
    expect(stateOf(row.id).state).toBe('unclaimed')
    expect(ok(inbox.department(m('u-bob'))).records.map(r => r.id)).toEqual([row.id])
    expect(ok(inbox.department(m('u-carol'))).records).toEqual([])
    // Someone who cannot read the folder gets the missing answer, not "already taken".
    const missing = inbox.claim(m('u-carol'), 'interaction-0000000000000000', { expectedVersion: 1 })
    expect(inbox.claim(m('u-carol'), row.id, { expectedVersion: 1 })).toEqual(missing)
    const taken = ok(inbox.claim(m('u-bob'), row.id, { expectedVersion: 1 }))
    expect(taken.record.state).toBe('received')
    expect(fieldsOf(row.id)).toMatchObject({ assignee: 'u-bob', next_actor: 'u-bob' })
    const again = inbox.claim(m('u-alice'), row.id, { expectedVersion: 2 })
    expect(again.ok).toBe(false)
    if (!again.ok) expect(again.body.code).toBe('NOT_UNCLAIMED')
  })

  it('部署の番は新しい順に 200 件まで：読める行に絞っても順番は変わらない — the department\'s list keeps the newest first when more than 200 wait', () => {
    settings({ sharedAddresses: [{ address: 'info@acme.example', folder: '営業部' }] })
    for (let i = 0; i < 201; i++) inbox.receive('a', 'u-alice', mail({ to: [{ address: 'info@acme.example' }] }))
    const newestFirst = handle().records.candidates({ types: ['interaction'], states: ['unclaimed'] }, 500).map(r => r.id)
    // `byIds` promises no order (SQLite may answer by its index): here it answers oldest first.
    const reversing = {
      forCompany: (co: string) => {
        const h = source.forCompany(co)
        return { ...h, records: Object.assign(Object.create(h.records), { byIds: (ids: string[]) => h.records.byIds(ids).reverse() }) }
      },
    } as typeof source
    const lone = createInboxService({
      companyData: reversing, concerned: concernedOver(reversing), clock: { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs }, ids: { newId: () => 'x', newToken: () => 'x' }, transactions: sqliteTransactions(conn),
      writer: { create: () => { throw new Error('no') }, transition: () => { throw new Error('no') }, retitle: () => { throw new Error('no') } },
      resolveAddress: () => ({ ok: true, value: { person: [], company: [] } }), roleOf: (_co: string, u: string) => (MEMBERS.includes(u) ? ROLES[u] ?? 'member' : null), memberAddresses: () => [], taskSettings: () => defaultTaskSettings(),
    })
    expect(ok(lone.department(m('u-bob'))).records.map(r => r.id)).toEqual(newestFirst.slice(0, 200))
  })

  it('a department message taken by Bob: another reader\'s AI cannot set it aside or hand it on (audit B-M4)', async () => {
    settings({ sharedAddresses: [{ address: 'info@acme.example', folder: '営業部' }] })
    inbox.receive('a', 'u-alice', mail({ to: [{ address: 'info@acme.example' }] }))
    const [row] = interactions()
    ok(inbox.claim(m('u-bob'), row.id, { expectedVersion: 1 }))
    for (const action of ['set_aside', 'ask_person']) {
      expect(await engine.act(m('u-alice'), AI('u-alice'), row.id, action, { expectedVersion: 2, note: '不要' })).toMatchObject({ ok: false, body: { code: 'NOT_ALLOWED' } })
    }
    expect(stateOf(row.id).state).toBe('received')
    // Bob's own AI may.
    expect(ok(await engine.act(m('u-bob'), AI('u-bob'), row.id, 'set_aside', { expectedVersion: 2, note: '営業メール' })).record.state).toBe('excluded')
  })

  it('a shared address may not name a private folder; only owners and admins change the settings', () => {
    const r = inbox.update(m('u-admin'), { sharedAddresses: [{ address: 'info@acme.example', folder: '経理部' }] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.body.error).not.toContain('経理部')
    const member = inbox.update(m('u-alice'), {})
    expect(member.ok).toBe(false)
    if (!member.ok) expect(member.kind).toBe('forbidden')
  })

  it('internal mail and spam are not taken in; free mail never makes a domain internal', () => {
    expect(inbox.receive('a', 'u-alice', mail({ from: { address: 'carol@acme.example' } }))).toBe('skipped')
    expect(inbox.receive('a', 'u-alice', mail({ from: { address: 'someone@acme.example' } }))).toBe('skipped')
    expect(inbox.receive('a', 'u-alice', mail({ spam: true }))).toBe('skipped')
    settings({ internalDomains: ['group-co.example'] })
    expect(inbox.receive('a', 'u-alice', mail({ from: { address: 'x@group-co.example' } }))).toBe('skipped')
    expect(interactions()).toEqual([])
    // u-mallory uses gmail.com: a Gmail customer is still outside.
    expect(inbox.receive('a', 'u-alice', mail({ from: { address: 'customer@gmail.com' } }))).toBe('created')
    // With the setting off, internal mail is taken in.
    settings({ excludeInternal: false })
    expect(inbox.receive('a', 'u-alice', mail({ from: { address: 'someone@acme.example' } }))).toBe('created')
  })

  it('newsletters and automatic mail: the owner\'s 「やることにしなかった一覧」 only', () => {
    inbox.receive('a', 'u-alice', mail({ bulk: true, subject: 'セミナーのご案内' }))
    inbox.receive('a', 'u-alice', mail({ automated: true, subject: '自動送信' }))
    const list = ok(inbox.setAside(m('u-alice'))).items
    expect(list.map(i => [i.title, i.reason, i.by])).toEqual(expect.arrayContaining([['セミナーのご案内', 'bulk', 'intake'], ['自動送信', 'automated', 'intake']]))
    for (const u of ['u-bob', 'u-owner', 'u-admin']) expect(ok(inbox.setAside(m(u))).items).toEqual([])
    expect(notices()).toEqual([])
  })
})

describe('one interaction per thread, no body', () => {
  it('a message id is taken once, also from another reporter; nothing of a body is stored', () => {
    const msg = { ...mail(), body: '本文：至急ご連絡ください 090-0000-0000' } as IncomingMessage
    expect(inbox.receive('a', 'u-alice', msg)).toBe('created')
    expect(inbox.receive('a', 'u-bob', msg)).toBe('duplicate')
    expect(interactions()).toHaveLength(1)
    const dump = JSON.stringify([
      conn.prepare('SELECT * FROM inbox_messages').all(), conn.prepare('SELECT * FROM record_state').all(),
      conn.prepare('SELECT * FROM record_ledger').all(), conn.prepare('SELECT * FROM records').all(),
    ])
    expect(dump).not.toContain('090-0000-0000')
  })

  it('their reply: a 返事待ち goes to the AI\'s check and the assignee hears of it; an automatic reply does not count', () => {
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    const [row] = interactions()
    const judged = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '見積の依頼', endCondition: '見積を送れば' }))
    const rr = judged.replyRequestId!
    // The person turns it into 返事待ち (generic action in the app; here the stored state is set as the engine would).
    handle().records.writeState({ recordId: rr, state: 'waiting_reply', fields: JSON.stringify(fieldsOf(rr)), version: 2, updatedAt: TS }, 1)
    told = []
    expect(inbox.receive('a', 'u-alice', mail({ references: [first.messageId], automated: true }))).toBe('continued')
    expect(stateOf(rr).state).toBe('waiting_reply')
    expect(inbox.receive('a', 'u-alice', mail({ references: [first.messageId] }))).toBe('continued')
    expect(stateOf(rr).state).toBe('checking')
    expect(fieldsOf(rr).trigger_kind).toBe('their_reply')
    expect(notices()).toEqual([{ userId: 'u-alice', kind: 'reply_arrived' }])
    expect(interactions()).toHaveLength(1)
  })

  it('a reply that reached another member only is not the owner\'s: it is that member\'s own', () => {
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    expect(inbox.receive('a', 'u-bob', mail({ references: [first.messageId], to: [{ address: 'bob@acme.example' }] }))).toBe('created')
    const bobs = interactions().filter(r => r.personalOwner === 'u-bob')
    expect(bobs).toHaveLength(1)
    expect(handle().inbox.messagesOf(interactions().find(r => r.personalOwner === 'u-alice')!.id)).toHaveLength(1)
  })

  it('a thread in an audience (records.md "Audiences"): a reply that reached nobody in it is not joined to it; one that reached someone in it is', () => {
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    const [row] = interactions()
    for (const u of ['u-alice', 'u-bob']) conn.prepare("INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, 'a', 'member', ?, ?)").run(`aud-${u}`, u, TS, TS)
    conn.prepare("INSERT INTO record_audiences (company_id, id, created_at, created_by) VALUES ('a', 'aud', ?, 'u-owner')").run(TS)
    conn.prepare("INSERT INTO record_audience_subjects (company_id, audience_id, subject_type, subject_id, added_at, added_by) VALUES ('a', 'aud', 'user', 'u-bob', ?, 'u-owner')").run(TS)
    // Alice keeps the record as its assignee in a place everyone reads, though she is outside the audience now.
    conn.prepare("UPDATE records SET audience_id = 'aud', personal_owner = NULL WHERE company_id = 'a' AND id = ?").run(row.id)
    expect(inbox.receive('a', 'u-alice', mail({ references: [first.messageId] }))).toBe('created')
    expect(handle().inbox.messagesOf(row.id)).toHaveLength(1)
    conn.prepare("INSERT INTO record_audience_subjects (company_id, audience_id, subject_type, subject_id, added_at, added_by) VALUES ('a', 'aud', 'user', 'u-alice', ?, 'u-owner')").run(TS)
    expect(inbox.receive('a', 'u-alice', mail({ references: [first.messageId] }))).toBe('continued')
    expect(handle().inbox.messagesOf(row.id)).toHaveLength(2)
  })

  it('a reply of the company: the AI checks it (default), or it is over (setting) with who replied', () => {
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    const row = interactions()[0]
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    // Bob's own Sent mail, his reply in her thread with her in CC (he did send it to her).
    expect(inbox.receive('a', 'u-bob', mail({ references: [first.messageId], from: { address: 'bob@acme.example' }, to: [{ address: 'tanaka@client.example' }], cc: [{ address: 'alice@acme.example' }], outgoing: true }))).toBe('continued')
    expect(stateOf(rr).state).toBe('checking')
    expect(fieldsOf(rr).trigger_kind).toBe('our_reply')
    // u-bob cannot read u-alice's own record: never named on it.
    expect(fieldsOf(rr).replied_by).toBeUndefined()

    const second = mail()
    inbox.receive('a', 'u-alice', second)
    const row2 = interactions().find(r => r.id !== row.id)!
    const rr2 = ok(inbox.judge(m('u-alice'), AI('u-alice'), row2.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    settings({ memberReply: 'close' })
    inbox.receive('a', 'u-alice', mail({ references: [second.messageId], threadRef: second.threadRef, outgoing: true, from: { address: 'alice@acme.example' }, to: [{ address: 'tanaka@client.example' }] }))
    expect(stateOf(rr2).state).toBe('closed')
    expect(fieldsOf(rr2).replied_by).toBe('u-alice')
  })
})

describe('the AI\'s judgement', () => {
  it('a 返事のお願い: owner-only like its message, due = the 目安 (翌営業日 past 文化の日) unless the message says one', () => {
    inbox.receive('a', 'u-alice', mail({ occurredAt: '2026-11-02T01:00:00.000Z' }))
    const row = interactions()[0]
    told = []
    const r = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '見積の依頼', endCondition: '見積を送れば' }))
    expect(r.state).toBe('handled')
    const rr = handle().records.byIds([r.replyRequestId!])[0]
    expect(rr.personalOwner).toBe('u-alice')
    expect(stateOf(rr.id).state).toBe('preparing')
    expect(fieldsOf(rr.id)).toMatchObject({ assignee: 'u-alice', due: '2026-11-04', guideline_due: '2026-11-04', end_condition: '見積を送れば' })
    expect(handle().records.linksFrom([rr.id]).find(l => l.name === 'interaction')?.targetId).toBe(row.id)
    for (const u of ['u-owner', 'u-admin', 'u-bob']) expect(canRead(u, rr.id)).toBe(false)
    expect(notices()).toEqual([])

    inbox.receive('a', 'u-alice', mail())
    const row2 = interactions().find(x => x.id !== row.id)!
    const r2 = ok(inbox.judge(m('u-alice'), AI('u-alice'), row2.id, { expectedVersion: 1, outcome: 'reply', reason: '締切あり', deadline: '2026-11-06T17:00', deadlineNote: '6日17時までに' }))
    expect(fieldsOf(r2.replyRequestId!)).toMatchObject({ due: '2026-11-06T17:00', guideline_due: '2026-11-04', due_note: '6日17時までに' })
  })

  it('only the owner\'s AI in its turn; anyone else gets the missing answer', () => {
    inbox.receive('a', 'u-alice', mail())
    const row = interactions()[0]
    const body = { expectedVersion: 1, outcome: 'no_reply', reason: 'お礼だけ' }
    const missing = inbox.judge(m('u-bob'), AI('u-bob'), 'interaction-0000000000000000', body)
    expect(inbox.judge(m('u-bob'), AI('u-bob'), row.id, body)).toEqual(missing)
    expect(inbox.judge(m('u-owner'), AI('u-owner'), row.id, body)).toEqual(missing)
    expect(ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, body)).state).toBe('handled')
    const again = inbox.judge(m('u-alice'), AI('u-alice'), row.id, { ...body, expectedVersion: 2 })
    expect(again.ok).toBe(false)
    if (!again.ok) expect(again.body.code).toBe('NOT_AI_TURN')
  })

  it('a person\'s 「やることにする」 wins: the AI cannot set it aside again', () => {
    inbox.receive('a', 'u-alice', mail({ bulk: true }))
    const row = interactions()[0]
    // 「やることにする」 (take_up) by the person, as the engine writes it.
    const records = handle().records
    records.writeState({ recordId: row.id, state: 'received', fields: stateOf(row.id).fields, version: 2, updatedAt: TS }, 1)
    records.appendLedger({
      recordId: row.id, version: 2, action: 'take_up', fromState: 'excluded', toState: 'received', actorId: 'u-alice', actorKind: 'human', actorSource: null,
      at: TS, note: '', changes: [{ field: 'state', before: 'excluded', after: 'received' }], attachments: [], decision: null, isDecision: false,
      typeVersion: 5, reversesVersion: null, proposedBy: null, conversationId: null, runId: null,
    })
    const r = inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 2, outcome: 'set_aside', reason: 'メルマガ' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.body.code).toBe('PERSON_DECIDED')
    expect(ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 2, outcome: 'unsure', reason: '誰あてか不明' })).state).toBe('unsure')
  })
})

// Owner report 2026-12-04: a Slack message whose thread was deleted stayed in 「AI の番」 for ever (every retry failed).
describe('the AI could not judge a message: its original is gone', () => {
  it('gone (not found, no pointer) → out of the list with the note, nobody told; a reason that can pass, or a message not in her AI\'s turn, stays', async () => {
    for (let i = 0; i < 4; i++) inbox.receive('a', 'u-alice', mail())
    const [gone, noPointer, passing, reads] = interactions().map(r => r.id)
    const triage = (recordId: string, state = 'retry_later') => ({ recordId, step: 'inbox-triage', state })
    unreadable.set(gone, 'not-found')
    unreadable.set(noPointer, 'no-thread')
    unreadable.set(passing, 'unavailable')
    told = []
    // Another step's run, and a run waiting to be reconciled, move nothing.
    expect(await inbox.afterFailedTriage(m('u-alice'), { recordId: gone, step: 'minutes-reading', state: 'retry_later' })).toBe(false)
    expect(await inbox.afterFailedTriage(m('u-alice'), triage(gone, 'waiting_reconcile'))).toBe(false)
    expect(stateOf(gone).state).toBe('received')
    expect(await inbox.afterFailedTriage(m('u-alice'), triage(gone))).toBe(true)
    expect(await inbox.afterFailedTriage(m('u-alice'), triage(noPointer))).toBe(true)
    for (const id of [gone, noPointer]) {
      expect(stateOf(id).state).toBe('excluded')
      expect(fieldsOf(id)).toMatchObject({ assignee: 'u-alice' })
      expect(handle().records.ledger(id).at(-1)).toMatchObject({ toState: 'excluded', note: SOURCE_GONE_CLOSED_NOTE })
    }
    expect(notices()).toEqual([])
    // Retried as before: the thread may read later, or it read and the AI simply did not finish.
    expect(await inbox.afterFailedTriage(m('u-alice'), triage(passing))).toBe(false)
    expect(await inbox.afterFailedTriage(m('u-alice'), triage(reads))).toBe(false)
    for (const id of [passing, reads]) expect(stateOf(id).state).toBe('received')
    // Someone else's run never moves her message; nor does a message already out of her AI's turn.
    expect(await inbox.afterFailedTriage(m('u-bob'), triage(gone))).toBe(false)
    unreadable.set(reads, 'not-found')
    expect(await inbox.afterFailedTriage(m('u-bob'), triage(reads))).toBe(false)
    expect(stateOf(reads).state).toBe('received')
    expect(await inbox.afterFailedTriage(m('u-alice'), triage(gone))).toBe(false)
  })

  it('many messages that stay never hide a stuck one after them', async () => {
    for (let i = 0; i < 530; i++) inbox.receive('a', 'u-alice', mail())
    const ids = handle().records.candidatePage({ types: ['interaction'], states: ['received'] }, null, 1000).map(r => r.id)
    stopped = new Set([...ids.slice(0, 25), ids[529]])
    for (const id of stopped) unreadable.set(id, 'unavailable')
    unreadable.set(ids[529], 'not-found')
    for (let pass = 0; pass < 4; pass++) await inbox.settleStuck('a')
    expect(threadAsked.length).toBe(26)
    expect(stateOf(ids[529]).state).toBe('excluded')
  })

  it('a message already stuck (its run stopped) is moved by the clock, asked about once a day; one the AI still has is not asked about', async () => {
    for (let i = 0; i < 3; i++) inbox.receive('a', 'u-alice', mail())
    const [gone, reads, waiting] = interactions().map(r => r.id)
    for (const id of [gone, waiting]) unreadable.set(id, 'not-found')
    stopped = new Set([gone, reads])
    expect(await inbox.settleStuck('a')).toBe(1)
    expect([gone, reads, waiting].map(id => stateOf(id).state)).toEqual(['excluded', 'received', 'received'])
    expect([...threadAsked].sort()).toEqual([gone, reads].sort())
    // Not again on the clock's next passes; a day later it is, and then it is gone.
    unreadable.set(reads, 'not-found')
    expect(await inbox.settleStuck('a')).toBe(0)
    nowMs += 24 * 60 * 60 * 1000
    expect(await inbox.settleStuck('a')).toBe(1)
    expect(stateOf(reads).state).toBe('excluded')
    // The inbox turned off: no thread is asked for.
    inboxOff.add('a')
    stopped.add(waiting)
    expect(await inbox.settleStuck('a')).toBe(0)
  })
})

// Owner FB #20 (2026-11-04): a 確認待ち message the member already settled could not be closed.
describe('「済んだ」 on a 確認待ち message (interaction 6, the assignee only)', () => {
  const person = (u: string) => ({ id: u, kind: 'human' as const, source: null })
  async function unsure() {
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    const [row] = interactions()
    ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'unsure', reason: '誰あてか不明' }))
    return { first, id: row.id }
  }

  it('closes it as handled, marked as hers; nobody else — not a non-reader, the owner, her AI — may, and she cannot name someone else', async () => {
    const { id } = await unsure()
    // Owner-only: anyone else is told it does not exist (the same answer as a missing record).
    for (const u of ['u-bob', 'u-owner', 'u-admin']) {
      const r = await engine.act(m(u), person(u), id, 'settle', { expectedVersion: 2 })
      expect(r.ok).toBe(false)
      expect(!r.ok && r.kind).toBe('not-found')
    }
    const ai = await engine.act(m('u-alice'), { id: 'u-alice', kind: 'ai', source: 'claude-code', conversationId: 'conv-1' }, id, 'settle', { expectedVersion: 2 })
    expect(!ai.ok && ai.body).toMatchObject({ code: 'NOT_ALLOWED' })
    const other = await engine.act(m('u-alice'), person('u-alice'), id, 'settle', { expectedVersion: 2, args: { settled_by: 'u-bob' } })
    expect(!other.ok && other.body).toMatchObject({ code: 'BAD_VALUE' })
    expect(stateOf(id).state).toBe('unsure')

    const done = await engine.act(m('u-alice'), person('u-alice'), id, 'settle', { expectedVersion: 2 })
    expect(done.ok).toBe(true)
    expect(stateOf(id).state).toBe('handled')
    expect(fieldsOf(id).settled_by).toBe('u-alice')
  })

  it('her own AI in her own turn (interaction 9): 「済んだ」 only with her setting on, marked as hers and as asked by her; never a run\'s, never for bob; her ［取り消す］ brings it back', async () => {
    const { id } = await unsure()
    const turnToken = (u: string, tok: string, run = false) => {
      handle().records.insertAiToken({ id: tok, userId: u, tokenHash: `h-${tok}`, scope: 'act', agent: 'claude-code', conversationId: 'conv-ask', createdAt: TS, expiresAt: '2099-01-01T00:00:00.000Z', revokedAt: null, memberTurn: true, ...(run ? { runId: 'run-1', runGeneration: 1 } : {}) })
      return { id: u, kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-ask', ...(run ? { runId: 'run-1' } : {}), askedTurn: { tokenId: tok } }
    }
    const asked = turnToken('u-alice', 'tok-settle')
    expect(await engine.act(m('u-alice'), asked, id, 'settle', { expectedVersion: 2 })).toMatchObject({ ok: false, body: { code: 'AI_ASK_OFF' } })
    askedOn.add('u-alice')
    expect(await engine.act(m('u-alice'), turnToken('u-alice', 'tok-settle-run', true), id, 'settle', { expectedVersion: 2 })).toMatchObject({ ok: false, body: { code: 'NOT_ALLOWED' } })
    askedOn.add('u-bob')
    expect((await engine.act(m('u-bob'), turnToken('u-bob', 'tok-settle-bob'), id, 'settle', { expectedVersion: 2 })).ok).toBe(false)
    // Never 「取り込まない」 (drop): only 「済んだ」 is open to her AI.
    expect(await engine.act(m('u-alice'), asked, id, 'drop', { expectedVersion: 2 })).toMatchObject({ ok: false, body: { code: 'NOT_ALLOWED' } })
    expect(stateOf(id)).toMatchObject({ state: 'unsure', version: 2 })
    ok(await engine.act(m('u-alice'), asked, id, 'settle', { expectedVersion: 2 }))
    expect(stateOf(id).state).toBe('handled')
    expect(fieldsOf(id).settled_by).toBe('u-alice')
    expect(handle().records.ledger(id).at(-1)).toMatchObject({ action: 'settle', actorId: 'u-alice', actorKind: 'ai', askedBy: 'u-alice' })
    ok(await engine.undo(m('u-alice'), person('u-alice'), id, { version: 3, expectedVersion: 3 }))
    expect(stateOf(id).state).toBe('unsure')
    // Her AI may take back its own asked 「済んだ」 (an action it may run at her request, her setting on)…
    ok(await engine.act(m('u-alice'), asked, id, 'settle', { expectedVersion: 4 }))
    ok(await engine.undo(m('u-alice'), asked, id, { version: 5, expectedVersion: 5 }))
    expect(stateOf(id).state).toBe('unsure')
    // …never with her setting off (the undo would close nothing but reopens what the setting guards).
    ok(await engine.act(m('u-alice'), asked, id, 'settle', { expectedVersion: 6 }))
    askedOn.delete('u-alice')
    expect(await engine.undo(m('u-alice'), asked, id, { version: 7, expectedVersion: 7 })).toMatchObject({ ok: false, body: { code: 'AI_ASK_OFF' } })
    expect(stateOf(id).state).toBe('handled')
  })

  it('her AI never takes back 「やることにする」 she pressed (an action the AI may not run)', async () => {
    const turn = { id: 'u-alice', kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-ask', askedTurn: { tokenId: 'tok-take-up' } }
    inbox.receive('a', 'u-alice', mail())
    const [row] = interactions()
    ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'set_aside', reason: '宣伝' }))
    ok(await engine.act(m('u-alice'), person('u-alice'), row.id, 'take_up', { expectedVersion: 2 }))
    askedOn.add('u-alice')
    const r = await engine.undo(m('u-alice'), turn, row.id, { version: 3, expectedVersion: 3 })
    expect(r).toMatchObject({ ok: false, body: { code: 'NOT_ALLOWED' } })
    expect(stateOf(row.id).state).toBe('received')
  })

  it('取り消す right after brings it back to 確認待ち; the thread going on takes the mark away (the AI judges again)', async () => {
    const { first, id } = await unsure()
    ok(await engine.act(m('u-alice'), person('u-alice'), id, 'settle', { expectedVersion: 2 }))
    ok(await engine.undo(m('u-alice'), person('u-alice'), id, { version: 3, expectedVersion: 3 }))
    expect(stateOf(id).state).toBe('unsure')
    expect(fieldsOf(id).settled_by ?? null).toBeNull()

    ok(await engine.act(m('u-alice'), person('u-alice'), id, 'settle', { expectedVersion: 4 }))
    expect(inbox.receive('a', 'u-alice', mail({ references: [first.messageId] }))).toBe('continued')
    expect(stateOf(id).state).toBe('received')
    expect(fieldsOf(id).settled_by ?? null).toBeNull()
  })
})

describe('polling through the role, reconnecting', () => {
  it('a first connection starts now; a reconnection reads back at most 7 days, a longer break is a gap its member sees', async () => {
    inbox.connect('a', 'u-alice', 'email')
    mailbox['u-alice'] = [mail({ occurredAt: '2026-11-01T00:00:00.000Z' }), mail({ occurredAt: '2026-11-02T01:30:00.000Z' })]
    nowMs = Date.parse('2026-11-02T02:00:00.000Z')
    expect(await inbox.poll('a', 'u-alice')).toEqual({ read: 1, outcome: 'done' })
    expect(listedSince[0]).toBe('2026-11-02T01:00:00.000Z')

    // Broken for 3 days: read back from where it stopped.
    mailbox['u-alice'] = 'not-connected'
    nowMs = Date.parse('2026-11-03T02:00:00.000Z')
    expect((await inbox.poll('a', 'u-alice')).outcome).toBe('not-connected')
    mailbox['u-alice'] = []
    nowMs = Date.parse('2026-11-05T02:00:00.000Z')
    await inbox.poll('a', 'u-alice')
    // From where it stopped, and 10 minutes before it (never before the connection).
    expect(listedSince.at(-1)).toBe('2026-11-02T01:50:00.000Z')
    expect(inbox.status(m('u-alice')).gaps).toEqual([])

    // Broken for 10 days: 7 days are read, the 3 before are a gap.
    nowMs = Date.parse('2026-11-15T02:00:00.000Z')
    await inbox.poll('a', 'u-alice')
    expect(listedSince.at(-1)).toBe('2026-11-08T01:50:00.000Z')
    expect(inbox.status(m('u-alice')).gaps).toEqual([{ channel: 'email', from: '2026-11-05T02:00:00.000Z', to: '2026-11-08T02:00:00.000Z' }])
    for (const u of ['u-bob', 'u-admin', 'u-owner']) expect(inbox.status(m(u))).toEqual({ connections: [], gaps: [] })
    expect(inbox.status(m('u-alice', 'b'))).toEqual({ connections: [], gaps: [] })
  })

  it('「過去7日を見直す」 moves only the member\'s own window back; messages seen are not taken twice', async () => {
    const msg = mail({ occurredAt: '2026-11-01T00:00:00.000Z' })
    inbox.receive('a', 'u-alice', msg)
    inbox.connect('a', 'u-alice', 'email')
    const r = inbox.backfill(m('u-bob'), { channel: 'email' })
    expect(r.ok).toBe(false)
    ok(inbox.backfill(m('u-alice'), { channel: 'email' }))
    mailbox['u-alice'] = [msg]
    await inbox.poll('a', 'u-alice')
    expect(listedSince.at(-1)).toBe('2026-10-26T01:00:00.000Z')
    expect(interactions()).toHaveLength(1)
  })

  it('the clock connects a member once the source can read them, from that run on, once', async () => {
    nowMs = Date.parse('2026-11-04T03:00:00.000Z')
    mailbox['u-alice'] = [mail({ occurredAt: '2026-11-04T02:00:00.000Z' })]
    expect(await inbox.pollCompany('a')).toBe(0)
    expect(inbox.status(m('u-alice')).connections).toEqual([])

    // Alice granted and turned 受信を読む on: connected now; mail from before is not read back.
    // Carol's check throws (the provider is down): she is not connected, nobody else is held up.
    ready.add('u-alice')
    expect(await inbox.pollCompany('a')).toBe(0)
    const connected = [{ channel: 'email', connectedAt: '2026-11-04T03:00:00.000Z', checkedUntil: '2026-11-04T03:00:00.000Z' }]
    expect(inbox.status(m('u-alice')).connections).toEqual(connected)
    expect(inbox.status(m('u-carol')).connections).toEqual([])

    mailbox['u-alice'] = [mail({ occurredAt: '2026-11-04T03:02:00.000Z' })]
    nowMs = Date.parse('2026-11-04T03:05:00.000Z')
    expect(await inbox.pollCompany('a')).toBe(1)
    expect(interactions()).toHaveLength(1)
    // Already connected: the connection is not made again (its time stays).
    expect(inbox.status(m('u-alice')).connections[0].connectedAt).toBe('2026-11-04T03:00:00.000Z')
  })

  it('a mail listed late keeps its earlier time and is still read; one seen before is not taken twice', async () => {
    nowMs = Date.parse('2026-11-04T03:00:00.000Z')
    inbox.connect('a', 'u-alice', 'email')
    const early = mail({ occurredAt: '2026-11-04T03:01:00.000Z' })
    mailbox['u-alice'] = [early]
    nowMs = Date.parse('2026-11-04T03:05:00.000Z')
    await inbox.poll('a', 'u-alice')
    // Received at 03:04 but listed only after the 03:05 poll.
    const late = mail({ occurredAt: '2026-11-04T03:04:00.000Z' })
    mailbox['u-alice'] = [early, late]
    nowMs = Date.parse('2026-11-04T03:10:00.000Z')
    await inbox.poll('a', 'u-alice')
    expect(interactions()).toHaveLength(2)
  })

  it('the source stopped at its limit: the span it did not reach is an unchecked gap', async () => {
    nowMs = Date.parse('2026-11-01T00:00:00.000Z')
    inbox.connect('a', 'u-alice', 'email')
    mailbox['u-alice'] = [mail({ occurredAt: '2026-11-03T00:00:00.000Z' }), mail({ occurredAt: '2026-11-05T00:00:00.000Z' })]
    cutAt = '2026-11-04T00:00:00.000Z'
    nowMs = Date.parse('2026-11-06T00:00:00.000Z')
    expect(await inbox.poll('a', 'u-alice')).toEqual({ read: 1, outcome: 'done' })
    expect(inbox.status(m('u-alice')).gaps).toEqual([{ channel: 'email', from: '2026-11-01T00:00:00.000Z', to: '2026-11-04T00:00:00.000Z' }])
  })

  it('no connector serving the mail role: nothing is read and the window stays', async () => {
    const lone = createInboxService({
      companyData: source, concerned: concernedOver(source), clock: { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs }, ids: { newId: () => 'x', newToken: () => 'x' }, transactions: sqliteTransactions(conn),
      writer: { create: () => { throw new Error('no') }, transition: () => { throw new Error('no') }, retitle: () => { throw new Error('no') } },
      resolveAddress: () => ({ ok: true, value: { person: [], company: [] } }), roleOf: () => 'member', memberAddresses: () => [], taskSettings: () => defaultTaskSettings(),
    })
    lone.connect('a', 'u-alice', 'email')
    expect(await lone.poll('a', 'u-alice')).toEqual({ read: 0, outcome: 'no-source' })
  })
})

describe('a member\'s own 「画面に出す物」 (tasks.md "Each member\'s record switches")', () => {
  const taken = () => interactions().map(r => r.personalOwner ?? r.folder)

  it('来た連絡 off: their mailbox is not read and no message becomes theirs, also by another\'s mailbox; the others\' are', async () => {
    messagesOff.add('u-alice')
    ready.add('u-alice')
    mailbox['u-alice'] = [mail({ occurredAt: '2026-11-02T01:30:00.000Z' })]
    await inbox.pollCompany('a')
    expect(inbox.status(m('u-alice')).connections).toEqual([])
    inbox.connect('a', 'u-alice', 'email')
    expect(await inbox.poll('a', 'u-alice')).toEqual({ read: 0, outcome: 'turned-off' })
    expect(listedSince).toEqual([])
    expect(inbox.receive('a', 'u-bob', mail({ cc: [{ address: 'bob@acme.example' }] }))).toBe('skipped')
    inbox.receive('a', 'u-bob', mail({ to: [{ address: 'bob@acme.example' }] }))
    expect(taken()).toEqual(['u-bob'])
  })

  it('a department loses nothing: only what its shared address got is asked for and taken, its thread goes on, the member\'s own does not', async () => {
    settings({ sharedAddresses: [{ address: 'info@acme.example', folder: '営業部' }] })
    const own = mail()
    inbox.receive('a', 'u-alice', own)
    inbox.connect('a', 'u-alice', 'email')
    messagesOff.add('u-alice')
    const info = mail({ to: [{ address: 'info@acme.example' }] })
    // Even a source that lists more than it was asked for makes nothing of the member's.
    mailbox['u-alice'] = [mail(), info, mail({ to: [{ address: 'info@acme.example' }], references: [info.messageId] }), mail({ references: [own.messageId] })]
    expect((await inbox.poll('a', 'u-alice')).outcome).toBe('done')
    expect(listedFor).toEqual([['info@acme.example']])
    expect(taken().sort()).toEqual(['u-alice', '営業部'].sort())
    const mine = interactions().find(r => r.personalOwner === 'u-alice')!
    const theirs = interactions().find(r => r.folder === '営業部')!
    expect(handle().inbox.messagesOf(mine.id)).toHaveLength(1)
    expect(handle().inbox.messagesOf(theirs.id)).toHaveLength(2)
    // On again: the whole mailbox.
    messagesOff.clear()
    await inbox.poll('a', 'u-alice')
    expect(listedFor.at(-1)).toBeUndefined()
  })

  it('a switch that could not be read: nothing is read now, the window stays, and the next poll takes the member\'s mail', async () => {
    settings({ sharedAddresses: [{ address: 'info@acme.example', folder: '営業部' }] })
    inbox.connect('a', 'u-alice', 'email')
    const before = inbox.status(m('u-alice')).connections
    mailbox['u-alice'] = [mail({ occurredAt: '2026-11-02T01:10:00.000Z' })]
    messagesUnread.add('u-alice')
    nowMs = Date.parse('2026-11-02T02:00:00.000Z')
    expect((await inbox.poll('a', 'u-alice')).outcome).toBe('not-connected')
    expect(listedFor).toEqual([])
    expect(inbox.status(m('u-alice')).connections).toEqual(before)
    messagesUnread.clear()
    nowMs = Date.parse('2026-11-02T03:00:00.000Z')
    await inbox.poll('a', 'u-alice')
    expect(taken()).toEqual(['u-alice'])
  })

  /** The run of their AI's turn on a message. */
  const triage = () => {
    conn.pragma('foreign_keys = OFF')
    insertRun(handle().aiRuns, {
      id: 'run-triage', subject: { kind: 'record', id: 'task-none' }, step: 'inbox-triage', userId: 'u-alice', state: 'running', generation: 1, deviceId: 'device-pc-0001', conversationId: 'conv-1',
      claimExpiresAt: TS, failureClass: null, failureCode: null, retryAt: null, attempts: 0, pluginVersion: null, stepsVersion: null, procedure: null, createdAt: TS, updatedAt: TS, closedAt: null,
    })
    conn.pragma('foreign_keys = ON')
    return { ...AI('u-alice'), runId: 'run-triage' }
  }

  it('返事のお願い off: a department\'s message the member took still gets one', () => {
    settings({ sharedAddresses: [{ address: 'info@acme.example', folder: '営業部' }] })
    repliesOff.add('u-alice')
    inbox.receive('a', 'u-alice', mail({ to: [{ address: 'info@acme.example' }] }))
    const [row] = interactions()
    ok(inbox.claim(m('u-alice'), row.id, { expectedVersion: 1 }))
    const r = ok(inbox.judge(m('u-alice'), triage(), row.id, { expectedVersion: 2, outcome: 'reply', reason: '返事が要る' }))
    expect(r.replyRequestId).toMatch(/^reply_request-/)
    expect(fieldsOf(row.id).needs_reply).toBe(true)
  })

  it('返事のお願い off: the AI\'s judgement closes the message and makes none; the member still may', async () => {
    repliesOff.add('u-alice')
    inbox.receive('a', 'u-alice', mail())
    const [row] = interactions()
    const r = ok(inbox.judge(m('u-alice'), triage(), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' }))
    expect(r).toMatchObject({ state: 'handled', replyRequestId: null, note: REPLY_NOT_PICKED_NOTE })
    expect(handle().records.candidates({ types: ['reply_request'] }, 10)).toEqual([])
    expect(fieldsOf(row.id).needs_reply).toBe(false)
    expect(ok(inbox.needsReply(m('u-alice'), row.id, { expectedVersion: 2 })).replyRequestId).toMatch(/^reply_request-/)
  })
})

describe('「使う機能」: the inbox turned off (owner decision 2026-11-07)', () => {
  it('nothing comes in — the clock reads no mailbox, Slack and our own replies are skipped, 返事を待つ waits for nothing, the AI cannot judge — and on again it reads from where it stopped', async () => {
    inbox.receive('a', 'u-alice', mail({ occurredAt: '2026-11-02T00:30:00.000Z' }))
    const before = interactions()[0]
    inbox.connect('a', 'u-alice', 'email')
    inboxOff.add('a')
    mailbox['u-alice'] = [mail({ occurredAt: '2026-11-02T01:30:00.000Z' })]
    nowMs = Date.parse('2026-11-02T02:00:00.000Z')
    expect(await inbox.pollCompany('a')).toBe(0)
    expect(listedSince).toEqual([])
    expect(inbox.receive('a', 'u-alice', mail({ occurredAt: '2026-11-02T01:40:00.000Z' }))).toBe('skipped')
    expect(inbox.awaitOwnMessage({
      companyId: 'a', userId: 'u-alice', interactionId: before.id, channel: 'email', messageId: '<x@acme.example>', sourceRef: 'gmail:x',
      occurredAt: '2026-11-02T01:40:00.000Z', waitUntil: '2026-11-05T09:00', title: '見積', waitingOn: '佐藤さんからの返事', to: 'sato@client.example', taskId: null,
    })).toBeNull()
    const judged = inbox.judge(m('u-alice'), AI('u-alice'), before.id, { expectedVersion: 1, outcome: 'reply', reason: '見積の依頼' })
    expect(judged.ok ? null : (judged.body as { code?: string }).code).toBe('FEATURE_OFF')
    expect(interactions()).toHaveLength(1)
    // Another company's inbox goes on.
    expect(inbox.receive('b', 'u-alice', mail({ occurredAt: '2026-11-02T01:45:00.000Z' }))).not.toBe('skipped')

    inboxOff.delete('a')
    expect(await inbox.pollCompany('a')).toBe(1)
    expect(interactions()).toHaveLength(2)
  })
})

describe('companies apart', () => {
  it('another company\'s settings and messages change nothing here', () => {
    settings({ excludeBulk: false }, 'b')
    const msg = mail({ bulk: true })
    inbox.receive('b', 'u-alice', msg)
    expect(inbox.receive('a', 'u-alice', msg)).toBe('created')
    const [row] = interactions('a')
    expect(row.personalOwner).toBe('u-alice')
    expect(stateOf(row.id).state).toBe('excluded')
    expect(interactions('b')).toHaveLength(1)
    expect(stateOf(interactions('b')[0].id, 'b').state).toBe('received')
  })
})

describe('Slack signals (A3 → the inbox)', () => {
  it('a colleague\'s DM is the member\'s own chat message (chat is not 社内どうし); a thread reply joins it', () => {
    const sig = { companyId: 'a', userId: 'u-alice', kind: 'dm' as const, channelId: 'D1', ts: '1793581200.000100', threadTs: null, senderSlackUserId: 'U0BOB', senderName: '二宮 二郎', external: false }
    expect(inbox.receive('a', 'u-alice', slackSignalMessage(sig))).toBe('created')
    const [row] = interactions()
    expect(row.personalOwner).toBe('u-alice')
    // The sender by name only (the card's 「二宮 二郎 から」), like a mail sender's name; never the Slack id.
    expect(fieldsOf(row.id)).toMatchObject({ channel: 'chat', source_ref: 'slack:D1:1793581200.000100', occurred_at: '2026-11-02T01:00:00.000Z', counterpart_text: '二宮 二郎' })
    expect(inbox.receive('a', 'u-alice', slackSignalMessage({ ...sig, ts: '1793581260.000200', threadTs: sig.ts }))).toBe('continued')
    expect(inbox.receive('a', 'u-alice', slackSignalMessage(sig))).toBe('duplicate')
    expect(interactions()).toHaveLength(1)
  })

  it('a sender whose name Slack did not give shows no 「slack:U… から」', () => {
    const sig = { companyId: 'a', userId: 'u-alice', kind: 'mention' as const, channelId: 'C1', ts: '1793581200.000100', threadTs: null, senderSlackUserId: 'U630QNGDB', senderName: null, external: false }
    expect(inbox.receive('a', 'u-alice', slackSignalMessage(sig))).toBe('created')
    expect(fieldsOf(interactions()[0].id).counterpart_text ?? null).toBeNull()
  })
})

// Owner FB 2026-11-04: a Slack mention's card read 「（件名なし）」.
describe('the AI names a message without a subject', () => {
  const dm = (ts: string) => slackSignalMessage({ companyId: 'a', userId: 'u-alice', kind: 'dm', channelId: 'D1', ts, threadTs: null, senderSlackUserId: 'U0BOB', senderName: '二宮', external: false })
  const titleOf = (id: string) => handle().records.byIds([id])[0].title

  it('its owner\'s AI sets a short title (≤ 60) on a chat message or a mail with no subject', () => {
    inbox.receive('a', 'u-alice', dm('1793581200.000100'))
    const chat = interactions()[0]
    ok(inbox.judge(m('u-alice'), AI('u-alice'), chat.id, { expectedVersion: 1, outcome: 'no_reply', reason: '連絡だけ', title: `明日の打ち合わせの時間変更\n${'あ'.repeat(80)}` }))
    expect(titleOf(chat.id)).toBe(`明日の打ち合わせの時間変更 ${'あ'.repeat(46)}`)
    expect(titleOf(chat.id)).toHaveLength(60)

    inbox.receive('a', 'u-alice', mail({ subject: '' }))
    const noSubject = interactions().find(r => r.id !== chat.id)!
    expect(titleOf(noSubject.id)).toBe('（件名なし）')
    const r = ok(inbox.judge(m('u-alice'), AI('u-alice'), noSubject.id, { expectedVersion: 1, outcome: 'reply', reason: '依頼', title: '請求書の再送のお願い' }))
    expect(titleOf(noSubject.id)).toBe('請求書の再送のお願い')
    expect(titleOf(r.replyRequestId!)).toBe('請求書の再送のお願い')
  })

  it('never over a mail\'s subject, nor a title the AI already gave, nor someone\'s department message', () => {
    inbox.receive('a', 'u-alice', mail({ subject: '見積のお願い' }))
    const withSubject = interactions()[0]
    const r = ok(inbox.judge(m('u-alice'), AI('u-alice'), withSubject.id, { expectedVersion: 1, outcome: 'reply', reason: '依頼', title: '見積' }))
    expect(titleOf(withSubject.id)).toBe('見積のお願い')
    expect(titleOf(r.replyRequestId!)).toBe('見積')

    // The thread went on: judged again, the first title stays.
    inbox.receive('a', 'u-alice', dm('1793581300.000100'))
    const chat = interactions().find(x => x.id !== withSubject.id)!
    ok(inbox.judge(m('u-alice'), AI('u-alice'), chat.id, { expectedVersion: 1, outcome: 'no_reply', reason: '連絡だけ', title: '最初の名前' }))
    expect(titleOf(chat.id)).toBe('最初の名前')
    expect(inbox.receive('a', 'u-alice', slackSignalMessage({
      companyId: 'a', userId: 'u-alice', kind: 'dm', channelId: 'D1', ts: '1793581360.000100', threadTs: '1793581300.000100', senderSlackUserId: 'U0BOB', senderName: '二宮', external: false,
    }))).toBe('continued')
    expect(stateOf(chat.id).state).toBe('received')
    ok(inbox.judge(m('u-alice'), AI('u-alice'), chat.id, { expectedVersion: stateOf(chat.id).version, outcome: 'no_reply', reason: '続き', title: '二つ目の名前' }))
    expect(titleOf(chat.id)).toBe('最初の名前')

    // A shared address's message (the department's, not owner-only) keeps its title even when taken.
    settings({ sharedAddresses: [{ address: 'info@acme.example', folder: '営業部' }] })
    inbox.receive('a', 'u-alice', mail({ to: [{ address: 'info@acme.example' }], subject: '' }))
    const shared = interactions().find(x => x.personalOwner === null)!
    ok(inbox.claim(m('u-bob'), shared.id, { expectedVersion: 1 }))
    ok(inbox.judge(m('u-bob'), AI('u-bob'), shared.id, { expectedVersion: 2, outcome: 'no_reply', reason: '連絡だけ', title: '部署の名前' }))
    expect(titleOf(shared.id)).toBe('（件名なし）')
  })

  it('only the AI judging it in its turn: anyone else\'s judgement is refused and changes nothing', () => {
    inbox.receive('a', 'u-alice', dm('1793581400.000100'))
    const chat = interactions()[0]
    for (const u of ['u-bob', 'u-owner']) {
      expect(inbox.judge(m(u), AI(u), chat.id, { expectedVersion: 1, outcome: 'no_reply', reason: 'x', title: '乗っ取り' }).ok).toBe(false)
    }
    expect(titleOf(chat.id)).toBe('（件名なし）')
  })
})


describe('B4: what the AI judges by', () => {
  it('the owner\'s own: state, version and pointers, never a body; a 返事のお願い answers its message and why it is the AI\'s turn', () => {
    inbox.receive('a', 'u-alice', mail())
    const [row] = interactions()
    expect(ok(inbox.item(m('u-alice'), row.id))).toMatchObject({ recordId: row.id, state: 'received', version: 1, tasks: [], replyRequests: [] })
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    const view = ok(inbox.item(m('u-alice'), rr))
    expect(view.recordId).toBe(row.id)
    expect(view.replyRequests).toEqual([{ id: rr, state: 'preparing' }])
    expect(view.request).toMatchObject({ id: rr, purpose: 'draft' })
    expect(ok(inbox.item(m('u-alice'), row.id)).request).toBeUndefined()
    // Anyone else: the missing record's answer.
    for (const u of ['u-bob', 'u-owner', 'u-admin']) {
      expect(inbox.item(m(u), rr)).toEqual(inbox.item(m(u), 'reply_request-0000000000000000'))
    }
  })
})

describe('B4: a task as the outcome', () => {
  it('counts only a task that names this message; the interaction is handled and a second run sees the task', async () => {
    inbox.receive('a', 'u-alice', mail())
    inbox.receive('a', 'u-alice', mail())
    const [row, other] = interactions()
    const make = (link: string) => engine.create(m('u-alice'), { id: 'u-alice', kind: 'ai', source: 'claude-code', conversationId: 'conv-1' },
      { type: 'task', title: '見積を作る', personal: true, fields: { assignee: 'u-alice' }, links: { interaction: [link] } })
    const elsewhere = make(other.id)
    const mine = make(row.id)
    if (!elsewhere.ok || !mine.ok) throw new Error('task not made')
    const judge = (taskId: unknown) => inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'task', reason: '見積の依頼', taskId })
    for (const bad of [undefined, 'task-0000000000000000', elsewhere.value.record.id]) {
      const r = judge(bad)
      expect(r.ok).toBe(false)
      expect(stateOf(row.id).state).toBe('received')
    }
    expect(ok(judge(mine.value.record.id))).toMatchObject({ state: 'handled', taskId: mine.value.record.id, replyRequestId: null })
    expect(fieldsOf(row.id).needs_reply).toBe(false)
    expect(ok(inbox.item(m('u-alice'), row.id)).tasks).toEqual([{ id: mine.value.record.id, title: '見積を作る' }])
  })

  it('a task the AI makes from a message always has a due: the stated deadline, else the 目安 past holidays (owner FB #13)', () => {
    inbox.receive('a', 'u-alice', mail())
    const [row] = interactions()
    const AI_ACTOR = { kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-1' }
    const byAi = (fields: Record<string, unknown>) => ok(engine.createByAi(m('u-alice'), AI_ACTOR,
      { type: 'task', title: '経費精算を承認する', personal: true, fields: { assignee: 'u-alice', ...fields }, links: { interaction: [row.id] } })).record.id
    // None sent (or null): received Monday 11/2, 翌営業日 past 文化の日 (11/3) → 11/4.
    expect(fieldsOf(byAi({})).due).toBe('2026-11-04')
    expect(fieldsOf(byAi({ due: null })).due).toBe('2026-11-04')
    // The deadline the AI read in the message is kept.
    expect(fieldsOf(byAi({ due: '2026-11-10T12:00' })).due).toBe('2026-11-10T12:00')
    // The company's own day off is skipped too.
    companyHolidays = ['2026-11-04']
    expect(fieldsOf(byAi({})).due).toBe('2026-11-05')
    // Not from a message, or a person's own create: no due is made up.
    expect(fieldsOf(ok(engine.createByAi(m('u-alice'), AI_ACTOR, { type: 'task', title: 'メモ', fields: { assignee: 'u-alice' } })).record.id).due).toBeUndefined()
    expect(fieldsOf(ok(engine.create(m('u-alice'), AI_ACTOR, { type: 'task', title: '手で', personal: true, fields: { assignee: 'u-alice' }, links: { interaction: [row.id] } })).record.id).due).toBeUndefined()
  })

  it('a type whose 期限 is not given at creation (on_create: refuse) is made from a message with none filled in', () => {
    const def = parseTypeFile('visit', `---\nlabel: 訪問\nversion: 1\nimplements: [work]\nstorage: server\nfields:\n${[['assignee', 'person'], ['requested_by', 'person'], ['next_actor', 'person'], ['waiting_on', 'text']].map(([n, k]) => `  ${n}: { label: ${n}, kind: ${k}, source: server }\n`).join('')}  due: { label: 期限, kind: date, source: server, on_create: refuse }\nlinks:\n  interaction: { label: もとの連絡, target: interaction, cardinality: one, origin: true }\nstates: [open]\ninitial: open\n---\n`)
    if (!def.ok) throw new Error(def.errors.join('\n'))
    handle().records.insertTypeVersion({ name: 'visit', version: 1, definition: canonicalTypeJson(def.definition), source: 'file', commitSha: null, createdAt: '2026-11-01T00:00:00.000Z' })
    inbox.receive('a', 'u-alice', mail())
    const made = ok(engine.createByAi(m('u-alice'), { kind: 'ai', source: 'claude-code', conversationId: 'conv-1' }, { type: 'visit', title: '訪問する', personal: true, links: { interaction: [interactions()[0].id] } }))
    expect(fieldsOf(made.record.id).due).toBeUndefined()
  })

  it('a 返事のお願い links the 相手 found now (名寄せ), when the message had none', () => {
    inbox.receive('a', 'u-alice', mail())
    const [row] = interactions()
    expect(handle().records.linksFrom([row.id]).filter(l => l.name === 'counterpart')).toEqual([])
    // A 相手 made after the message came (a company by the sender's domain).
    const t = parseTypeFile('customer', CUSTOMER_TYPE)
    if (!t.ok) throw new Error(t.errors.join())
    handle().records.insertTypeVersion({ name: 'customer', version: 1, definition: canonicalTypeJson(t.definition), source: 'file', commitSha: null, createdAt: TS })
    handle().records.upsert({
      id: 'customer-00000001', type: 'customer', typeVersion: 1, scopeId: null, path: null, folder: null, personalOwner: null,
      title: '取引先', summary: '', createdAt: TS, updatedAt: TS, removedAt: null,
    })
    handle().records.writeState({ recordId: 'customer-00000001', state: 'active', fields: JSON.stringify({ counterpart_kind: 'company', domain: 'client.example' }), version: 1, updatedAt: TS }, 0)
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    expect(handle().records.linksFrom([rr]).filter(l => l.name === 'counterpart').map(l => l.targetId)).toEqual(['customer-00000001'])
  })
})


describe('B4: the member already replied (Gmail, Slack, or somewhere ACB cannot see)', () => {
  const dm = (over: Partial<Parameters<typeof slackSignalMessage>[0]>) => slackSignalMessage({
    companyId: 'a', userId: 'u-alice', kind: 'dm', channelId: 'D0AB', ts: '1793581200.000100', threadTs: null, senderSlackUserId: 'U0TANAKA', external: true, ...over,
  } as Parameters<typeof slackSignalMessage>[0])

  it('a draft prepared for the 返事のお願い is discarded when the member replies in the thread, never offered to send', () => {
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    const [row] = interactions()
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    // Her draft, made before her reply (thread-tidy.ts: only her own reply after it makes it out of date).
    nowMs -= 30 * 60_000
    const draft = serviceWriter.create('a', {
      type: 'outbound_message', title: 'Re: お見積り', personalOwner: 'u-alice', fields: { assignee: 'u-alice', requested_by: 'u-alice', channel: 'email' },
      actor: { id: 'u-alice', kind: 'ai', source: 'claude-code', conversationId: 'conv-1', runId: null }, note: '', quiet: true,
    })
    if (!draft.ok) throw new Error(draft.reason)
    nowMs += 30 * 60_000
    handle().outbound.insertMail({ messageId: draft.record.id, authorId: 'u-alice', fromEmail: 'alice@acme.example', meetingId: null, bundleId: null, createdAt: TS, finishedAt: null, bodyDeletedAt: null })
    handle().records.replaceLinks(rr, [
      ...handle().records.linksFrom([rr]),
      { sourceId: rr, name: 'prepared', position: 9, targetId: draft.record.id, targetPath: null },
    ])
    inbox.receive('a', 'u-alice', mail({ references: [first.messageId], threadRef: first.threadRef, from: { address: 'alice@acme.example' }, to: [{ address: 'tanaka@client.example' }], outgoing: true }))
    expect(stateOf(rr).state).toBe('checking')
    expect(stateOf(draft.record.id).state).toBe('discarded')
    // Put away as out of date (thread-tidy.ts): its author can bring it back.
    expect(handle().records.ledger(draft.record.id).at(-1)).toMatchObject({ action: 'draft_tidied', actorId: 'acb:inbox', note: '古くなったので片付けました' })
  })

  it('replied before the AI judged it: the message is handled, and the AI makes no 返事のお願い for an answered thread', () => {
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    inbox.receive('a', 'u-alice', mail({ references: [first.messageId], threadRef: null, from: { address: 'alice@acme.example' }, to: [{ address: 'tanaka@client.example' }], outgoing: true }))
    const [row] = interactions()
    expect(stateOf(row.id).state).toBe('handled')
    expect(fieldsOf(row.id).needs_reply).toBe(false)

    // Judged while the answered thread is still 届いた (the reply came in between the read and the judgement).
    const second = mail()
    inbox.receive('a', 'u-alice', second)
    const row2 = interactions().find(r => r.id !== row.id)!
    handle().inbox.insertMessage({ channel: 'email', messageId: '<late@acme.example>', interactionId: row2.id, direction: 'out', occurredAt: '2026-11-02T02:00:00.000Z', seenAt: TS, sourceRef: 'fake:late' })
    const r = ok(inbox.judge(m('u-alice'), AI('u-alice'), row2.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' }))
    expect(r).toMatchObject({ state: 'handled', replyRequestId: null, alreadyReplied: true })
    expect(handle().records.candidates({ types: ['reply_request'] }, 10)).toEqual([])
  })

  it('Slack: the member\'s plain message in the DM answers the last message there (within 3 days); later or elsewhere it does not', () => {
    inbox.receive('a', 'u-alice', dm({}))
    const [row] = interactions()
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    // Another DM channel: not this one.
    expect(inbox.receive('a', 'u-alice', dm({ kind: 'own', channelId: 'D0ZZ', ts: '1793581300.000100', senderSlackUserId: 'U0ALICE' }))).toBe('skipped')
    // Four days later: too late to be sure it answers it.
    expect(inbox.receive('a', 'u-alice', dm({ kind: 'own', ts: '1793926900.000100', senderSlackUserId: 'U0ALICE' }))).toBe('skipped')
    expect(stateOf(rr).state).toBe('preparing')
    // An hour later in the same DM, unthreaded: her reply.
    expect(inbox.receive('a', 'u-alice', dm({ kind: 'own', ts: '1793584800.000100', senderSlackUserId: 'U0ALICE' }))).toBe('continued')
    // Hers, after theirs, while she owes it: ended as her 「もう返した」 would (owner request 2026-12-16).
    expect(stateOf(rr).state).toBe('closed')
    expect(fieldsOf(rr).trigger_kind).toBe('our_reply')
    expect(handle().records.ledger(rr).at(-1)?.note).toBe('チャット（Slack）で返信済み（返信を見たので終わりにしました）')
  })

  it('a reply ACB cannot see (the phone, another channel): the person\'s 「もう返した」 ends it, never the AI\'s', async () => {
    inbox.receive('a', 'u-alice', mail())
    const [row] = interactions()
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    const ai = await engine.act(m('u-alice'), { id: 'u-alice', kind: 'ai', source: 'claude-code', conversationId: 'conv-1' }, rr, 'replied_elsewhere', { expectedVersion: 1 })
    expect(ai.ok).toBe(false)
    const person = await engine.act(m('u-alice'), { id: 'u-alice', kind: 'human', source: null }, rr, 'replied_elsewhere', { expectedVersion: 1, note: '電話で返した' })
    expect(person.ok).toBe(true)
    expect(stateOf(rr).state).toBe('closed')
  })

  it('「終わりにする」 in the AI\'s turn (owner report 2026-11-05): the person ends a 確かめ中 request; the AI\'s late check cannot undo it; ［取り消す］ gives it back', async () => {
    const person = (u: string) => ({ id: u, kind: 'human' as const, source: null })
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    const [row] = interactions()
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    // Her reply (sent from the card's draft) is seen: the AI's turn to check it.
    inbox.receive('a', 'u-alice', mail({ references: [first.messageId], threadRef: null, from: { address: 'alice@acme.example' }, to: [{ address: 'tanaka@client.example' }], outgoing: true }))
    expect(stateOf(rr).state).toBe('checking')
    const v = stateOf(rr).version
    const aiActor = { id: 'u-alice', kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-1' }
    // The AI may never use the person's close.
    expect((await engine.act(m('u-alice'), aiActor, rr, 'close', { expectedVersion: v })).ok).toBe(false)
    // Another member is not its assignee.
    expect((await engine.act(m('u-bob'), person('u-bob'), rr, 'close', { expectedVersion: v })).ok).toBe(false)
    const closed = await engine.act(m('u-alice'), person('u-alice'), rr, 'close', { expectedVersion: v })
    expect(closed.ok).toBe(true)
    expect(stateOf(rr).state).toBe('closed')
    expect(handle().records.ledger(rr).at(-1)).toMatchObject({ action: 'close', actorId: 'u-alice', actorKind: 'human', fromState: 'checking', toState: 'closed' })
    // The AI's check that was running answers late, at the version it read: refused, the person's close stands.
    for (const [action, args] of [['ai_close', { close_reason: '返した' }], ['await_reply', { waiting_on: '返事' }], ['hand_over', {}]] as const) {
      expect((await engine.act(m('u-alice'), aiActor, rr, action, { expectedVersion: v, args, note: '確かめました' })).ok).toBe(false)
      expect((await engine.act(m('u-alice'), aiActor, rr, action, { expectedVersion: v + 1, args, note: '確かめました' })).ok).toBe(false)
    }
    expect(stateOf(rr)).toMatchObject({ state: 'closed', version: v + 1 })
    // ［取り消す］: her own entry, nothing changed since.
    ok(await engine.undo(m('u-alice'), person('u-alice'), rr, { version: v + 1, expectedVersion: v + 1 }))
    expect(stateOf(rr).state).toBe('checking')
  })

  it('the AI at the member\'s request (reply_request v6): 「もう返した」 / 「終わりにする」 by her own AI only in her own turn with her setting on, never for someone else; undone by her', async () => {
    const person = (u: string) => ({ id: u, kind: 'human' as const, source: null })
    /**
     * A record token of a turn she started (records.md "The AI at the member's request"); `run` binds it to a run — and,
     * as if the mark had slipped through every earlier layer, still carries it: the engine refuses a run's actor itself.
     */
    const turnToken = (u: string, id: string, run = false) => {
      handle().records.insertAiToken({ id, userId: u, tokenHash: `h-${id}`, scope: 'act', agent: 'claude-code', conversationId: 'conv-ask', createdAt: TS, expiresAt: '2099-01-01T00:00:00.000Z', revokedAt: null, memberTurn: true, ...(run ? { runId: 'run-1', runGeneration: 1 } : {}) })
      return { id: u, kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-ask', ...(run ? { runId: 'run-1' } : {}), askedTurn: { tokenId: id } }
    }
    inbox.receive('a', 'u-alice', mail())
    inbox.receive('a', 'u-alice', mail())
    const [one, two] = interactions()
    const rr1 = ok(inbox.judge(m('u-alice'), AI('u-alice'), one.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    const rr2 = ok(inbox.judge(m('u-alice'), AI('u-alice'), two.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    const asked = turnToken('u-alice', 'tok-ask')
    // Her setting off: refused with the fixed sentence, nothing written.
    expect(await engine.act(m('u-alice'), asked, rr1, 'replied_elsewhere', { expectedVersion: 1 })).toMatchObject({ ok: false, body: { code: 'AI_ASK_OFF' } })
    askedOn.add('u-alice')
    // A run's token (an unattended turn) never: the type's own refusal, as before.
    expect(await engine.act(m('u-alice'), turnToken('u-alice', 'tok-run', true), rr1, 'replied_elsewhere', { expectedVersion: 1 })).toMatchObject({ ok: false, body: { code: 'NOT_ALLOWED' } })
    // Not drop, not someone else's record (bob is no assignee; the owner-only request is not even his to read).
    expect(await engine.act(m('u-alice'), asked, rr1, 'drop', { expectedVersion: 1, note: 'いらない' })).toMatchObject({ ok: false, body: { code: 'NOT_ALLOWED' } })
    askedOn.add('u-bob')
    expect((await engine.act(m('u-bob'), turnToken('u-bob', 'tok-bob'), rr1, 'close', { expectedVersion: 1 })).ok).toBe(false)
    expect(stateOf(rr1)).toMatchObject({ state: 'preparing', version: 1 })
    // Hers, asked in her turn: 「もう返した」 and 「終わりにする」, each marked as asked by her in that conversation.
    ok(await engine.act(m('u-alice'), asked, rr1, 'replied_elsewhere', { expectedVersion: 1 }))
    ok(await engine.act(m('u-alice'), asked, rr2, 'close', { expectedVersion: 1 }))
    expect([stateOf(rr1).state, stateOf(rr2).state]).toEqual(['closed', 'closed'])
    expect(handle().records.ledger(rr1).at(-1)).toMatchObject({ action: 'replied_elsewhere', actorId: 'u-alice', actorKind: 'ai', askedBy: 'u-alice', conversationId: 'conv-ask' })
    // ［取り消す］: her generic undo of the AI's entry.
    ok(await engine.undo(m('u-alice'), person('u-alice'), rr1, { version: 2, expectedVersion: 2 }))
    expect(stateOf(rr1).state).toBe('preparing')
  })

  it('the AI at the member\'s request: a write that loses its compare-and-set takes nothing from the turn\'s count', async () => {
    inbox.receive('a', 'u-alice', mail())
    const [row] = interactions()
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    askedOn.add('u-alice')
    handle().records.insertAiToken({ id: 'tok-race', userId: 'u-alice', tokenHash: 'h-race', scope: 'act', agent: 'claude-code', conversationId: 'conv-ask', createdAt: TS, expiresAt: '2099-01-01T00:00:00.000Z', revokedAt: null, memberTurn: true })
    // Someone else's write lands between the engine's read and its own write (the state's compare-and-set fails).
    const racing: CompanyDataSource = {
      ...source,
      forCompany: (co: string) => {
        const h = source.forCompany(co)
        return { ...h, records: { ...h.records, writeState: () => false } } as typeof h
      },
    } as CompanyDataSource
    const clock = { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs }
    const roleOf = (_co: string, userId: string) => (MEMBERS.includes(userId) ? ROLES[userId] ?? 'member' : null)
    const lost = createRecordEngine({
      companyData: racing, concerned: concernedOver(racing), transactions: sqliteTransactions(conn), clock, ids: { newId: () => 'x', newToken: () => 'y' },
      files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
      managedFolders: () => [], isMember: (co, u) => roleOf(co, u) !== null, roleOf, notify: () => {}, aiAskedOn: (_co, u) => askedOn.has(u),
    })
    const asked = { id: 'u-alice', kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-ask', askedTurn: { tokenId: 'tok-race' } }
    expect(await lost.act(m('u-alice'), asked, rr, 'close', { expectedVersion: 1 })).toMatchObject({ ok: false, body: { code: 'VERSION_CONFLICT' } })
    expect((conn.prepare('SELECT asked_closes AS n FROM record_ai_tokens WHERE id = ?').get('tok-race') as { n: number }).n).toBe(0)
  })

  it('the AI at the member\'s request: her setting turned off while the call is under way — read again in the write — writes nothing', async () => {
    inbox.receive('a', 'u-alice', mail())
    const [row] = interactions()
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    handle().records.insertAiToken({ id: 'tok-flip', userId: 'u-alice', tokenHash: 'h-flip', scope: 'act', agent: 'claude-code', conversationId: 'conv-ask', createdAt: TS, expiresAt: '2099-01-01T00:00:00.000Z', revokedAt: null, memberTurn: true })
    const clock = { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs }
    const roleOf = (_co: string, userId: string) => (MEMBERS.includes(userId) ? ROLES[userId] ?? 'member' : null)
    // On when the call is checked, off by the time it writes.
    let asks = 0
    const flipping = createRecordEngine({
      companyData: source, concerned: concernedOver(source), transactions: sqliteTransactions(conn), clock, ids: { newId: () => 'x', newToken: () => 'y' },
      files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
      managedFolders: () => [], isMember: (co, u) => roleOf(co, u) !== null, roleOf, notify: () => {}, aiAskedOn: () => ++asks === 1,
    })
    const asked = { id: 'u-alice', kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-ask', askedTurn: { tokenId: 'tok-flip' } }
    expect(await flipping.act(m('u-alice'), asked, rr, 'close', { expectedVersion: 1 })).toMatchObject({ ok: false, body: { code: 'AI_ASK_OFF' } })
    expect(asks).toBe(2)
    expect(stateOf(rr)).toMatchObject({ state: 'preparing', version: 1 })
    expect((conn.prepare('SELECT asked_closes AS n FROM record_ai_tokens WHERE id = ?').get('tok-flip') as { n: number }).n).toBe(0)
  })

  it('「終わりにする」 while the AI prepares the draft (準備中) too', async () => {
    const person = (u: string) => ({ id: u, kind: 'human' as const, source: null })
    inbox.receive('a', 'u-alice', mail())
    const [row] = interactions()
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    expect(stateOf(rr).state).toBe('preparing')
    expect((await engine.act(m('u-alice'), person('u-alice'), rr, 'close', { expectedVersion: 1 })).ok).toBe(true)
    expect(stateOf(rr).state).toBe('closed')
    expect((await engine.act(m('u-alice'), { id: 'u-alice', kind: 'ai', source: 'claude-code', conversationId: 'conv-1' }, rr, 'finish_prep', { expectedVersion: 2, args: { prep_summary: '下書き' } })).ok).toBe(false)
  })

  it('「もう返した」 drops the prepared draft and the card\'s own reply drafts to that 連絡, so no second reply can be sent; other 連絡\' drafts stay', async () => {
    inbox.receive('a', 'u-alice', mail())
    inbox.receive('a', 'u-alice', mail())
    const [row, other] = interactions()
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    const draft = (interactionId: string, kind: 'ai' | 'human') => {
      const d = serviceWriter.create('a', {
        type: 'outbound_message', title: 'Re: お見積り', personalOwner: 'u-alice',
        fields: { assignee: 'u-alice', requested_by: 'u-alice', channel: 'email' }, links: { interaction: [interactionId] },
        actor: kind === 'ai' ? { id: 'u-alice', kind: 'ai', source: 'claude-code', conversationId: 'conv-1', runId: null } : { id: 'u-alice', kind: 'human', source: null },
        note: '', quiet: true,
      })
      if (!d.ok) throw new Error(d.reason)
      return d.record.id
    }
    const prepared = draft(row.id, 'ai')
    const fromCard = draft(row.id, 'human')
    const elsewhere = draft(other.id, 'human')
    handle().records.replaceLinks(rr, [...handle().records.linksFrom([rr]), { sourceId: rr, name: 'prepared', position: 9, targetId: prepared, targetPath: null }])
    const person = await engine.act(m('u-alice'), { id: 'u-alice', kind: 'human', source: null }, rr, 'replied_elsewhere', { expectedVersion: 1 })
    expect(person.ok).toBe(true)
    expect(stateOf(prepared).state).toBe('discarded')
    expect(stateOf(fromCard).state).toBe('discarded')
    expect(handle().records.ledger(fromCard).at(-1)?.note).toBe('ほかの経路で返信済み（もう返した）')
    expect(stateOf(elsewhere).state).toBe('draft')
  })

  it('［取り消す］ of 「もう返した」 (hers, or her AI\'s at her request) brings back exactly the drafts it discarded — never one discarded otherwise, changed since, finished or whose body is gone', async () => {
    inbox.receive('a', 'u-alice', mail())
    const [row] = interactions()
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    const draft = (over: { finishedAt?: string; bodyDeletedAt?: string } = {}) => {
      const d = serviceWriter.create('a', {
        type: 'outbound_message', title: 'Re: お見積り', personalOwner: 'u-alice',
        fields: { assignee: 'u-alice', requested_by: 'u-alice', channel: 'email' }, links: { interaction: [row.id] },
        actor: { id: 'u-alice', kind: 'human', source: null }, note: '', quiet: true,
      })
      if (!d.ok) throw new Error(d.reason)
      handle().outbound.insertMail({ messageId: d.record.id, authorId: 'u-alice', fromEmail: 'alice@acme.example', meetingId: null, bundleId: null, createdAt: TS, finishedAt: over.finishedAt ?? null, bodyDeletedAt: over.bodyDeletedAt ?? null })
      return d.record.id
    }
    const kept = draft()
    const gone = draft({ bodyDeletedAt: TS })
    const finished = draft({ finishedAt: TS })
    // Discarded before, for another reason: stays discarded after the undo.
    const before = draft()
    ok(serviceWriter.transition('a', { recordId: before, action: 'discard', expectedVersion: 1, to: 'discarded', actor: { id: 'u-alice', kind: 'human', source: null }, note: '' }))
    askedOn.add('u-alice')
    handle().records.insertAiToken({ id: 'tok-undo', userId: 'u-alice', tokenHash: 'h-undo', scope: 'act', agent: 'claude-code', conversationId: 'conv-ask', createdAt: TS, expiresAt: '2099-01-01T00:00:00.000Z', revokedAt: null, memberTurn: true })
    ok(await engine.act(m('u-alice'), { id: 'u-alice', kind: 'ai', source: 'claude-code', conversationId: 'conv-ask', askedTurn: { tokenId: 'tok-undo' } }, rr, 'replied_elsewhere', { expectedVersion: 1 }))
    expect([kept, gone, finished].map(id => stateOf(id).state)).toEqual(['discarded', 'discarded', 'discarded'])
    ok(await engine.undo(m('u-alice'), { id: 'u-alice', kind: 'human', source: null }, rr, { version: 2, expectedVersion: 2 }))
    expect(stateOf(rr).state).toBe('preparing')
    expect(stateOf(kept).state).toBe('draft')
    expect(handle().records.ledger(kept).at(-1)).toMatchObject({ action: 'draft_restored', fromState: 'discarded', toState: 'draft' })
    expect([gone, finished, before].map(id => stateOf(id).state)).toEqual(['discarded', 'discarded', 'discarded'])
  })
})


describe('B5: 追いかけ (following up)', () => {
  /** A 返事のお願い in 返事待ち until `waitUntil` (the person's 「相手の返事待ちにする」, stored as the engine would). */
  function waiting(waitUntil: string) {
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    const row = interactions().find(r => !handle().records.candidates({ types: ['reply_request'], link: { name: 'interaction', id: r.id } }, 5).length)!
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    handle().records.writeState({ recordId: rr, state: 'waiting_reply', fields: JSON.stringify({ ...fieldsOf(rr), wait_until: waitUntil }), version: 2, updatedAt: TS }, 1)
    return { first, rr }
  }
  function clockWith(autoRun: boolean) {
    const clock = { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs }
    return createServerClock({
      companyIds: () => ['a'], companyData: source, clock, writer: serviceWriter,
      notifications: { sweep: () => 0 },
      autoRunFor: () => autoRun,
      timeZoneOf: () => 'Asia/Tokyo', yieldNow: async () => {}, log: () => {},
    })
  }

  it('never before the promised time; after it the AI\'s turn (自動で進める on), else the assignee\'s', async () => {
    // 2026-11-02T01:00Z = 10:00 in Tokyo.
    const { rr } = waiting('2026-11-02T11:00')
    await clockWith(true).runOnce()
    expect(stateOf(rr).state).toBe('waiting_reply')
    nowMs = Date.parse('2026-11-02T02:30:00.000Z') // 11:30
    await clockWith(true).runOnce()
    expect(stateOf(rr).state).toBe('preparing')
    expect(handle().records.ledger(rr).at(-1)).toMatchObject({ action: 'wait_over', actorKind: 'external' })
    expect(ok(inbox.item(m('u-alice'), rr)).request).toMatchObject({ id: rr, purpose: 'follow_up', waitUntil: '2026-11-02T11:00' })

    const other = waiting('2026-11-01')
    await clockWith(false).runOnce()
    expect(stateOf(other.rr).state).toBe('open')
  })

  it('their reply after the time passed: the AI checks it (the reply\'s content decides) and the nudge\'s draft is dropped', async () => {
    const { first, rr } = waiting('2026-11-01')
    await clockWith(true).runOnce()
    expect(stateOf(rr).state).toBe('preparing')
    const nudge = serviceWriter.create('a', {
      type: 'outbound_message', title: '催促', personalOwner: 'u-alice', fields: { assignee: 'u-alice', requested_by: 'u-alice', channel: 'email' },
      actor: { id: 'u-alice', kind: 'ai', source: 'claude-code', conversationId: 'conv-1', runId: null }, note: '', quiet: true,
    })
    if (!nudge.ok) throw new Error(nudge.reason)
    handle().records.replaceLinks(rr, [...handle().records.linksFrom([rr]), { sourceId: rr, name: 'prepared', position: 9, targetId: nudge.record.id, targetPath: null }])
    // An automatic reply is no reply.
    inbox.receive('a', 'u-alice', mail({ references: [first.messageId], automated: true }))
    expect(stateOf(rr).state).toBe('preparing')
    inbox.receive('a', 'u-alice', mail({ references: [first.messageId], occurredAt: '2026-11-02T03:00:00.000Z' }))
    expect(stateOf(rr).state).toBe('checking')
    expect(stateOf(nudge.record.id).state).toBe('discarded')
    expect(ok(inbox.item(m('u-alice'), rr)).request?.purpose).toBe('check_reply')
  })

  it('a first draft (not a follow-up) is not ended by another message of theirs', async () => {
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    const [row] = interactions()
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    inbox.receive('a', 'u-alice', mail({ references: [first.messageId] }))
    expect(stateOf(rr).state).toBe('preparing')
    expect(ok(inbox.item(m('u-alice'), rr)).request?.purpose).toBe('draft')
  })
})

describe('we sent first: 返事を待つ (outbound-mail.md "Waiting for their answer")', () => {
  const OURS = '<acb.send-1@acme.example>'
  /** A task in 営業部 (u-carol cannot read it), assigned to `assignee`. */
  function task(assignee: string, folder: string | null = '営業部') {
    const t = serviceWriter.create('a', {
      type: 'task', title: '見積を出す', folder, fields: { assignee, requested_by: assignee },
      actor: { id: assignee, kind: 'human', source: null }, quiet: true,
    })
    if (!t.ok) throw new Error(t.reason)
    return t.record.id
  }
  /** What the mail service does after a send with the box ticked: the receipt (handled, our Message-ID), then the inbox waits. */
  function sentWaiting(taskId: string | null, waitUntil = '2026-11-05T09:00') {
    const made = serviceWriter.create('a', {
      type: 'interaction', title: 'お見積りのご送付', folder: '営業部',
      fields: { occurred_at: TS, channel: 'email', message_id: OURS, source_ref: 'gmail:s1', assignee: 'u-alice', needs_reply: false },
      actor: { id: 'u-alice', kind: 'human', source: null }, state: 'handled', quiet: true,
    })
    if (!made.ok) throw new Error(made.reason)
    told = []
    const rr = inbox.awaitOwnMessage({
      companyId: 'a', userId: 'u-alice', interactionId: made.record.id, channel: 'email', messageId: OURS, sourceRef: 'gmail:s1',
      occurredAt: TS, waitUntil, title: 'お見積りのご送付', waitingOn: '田中さんからの返事', to: 'tanaka@client.example', taskId,
    })
    if (!rr) throw new Error('no reply request')
    return { interactionId: made.record.id, rr }
  }
  const linkOf = (id: string, name: string) => handle().records.linksFrom([id]).find(l => l.name === name)?.targetId ?? null

  it('a 返事のお願い in 返事待ち until the picked morning, the sender\'s, linked to the mail\'s やりとり and its task; nobody told', () => {
    const t = task('u-bob')
    const { interactionId, rr } = sentWaiting(t)
    expect(stateOf(rr).state).toBe('waiting_reply')
    expect(fieldsOf(rr)).toMatchObject({ assignee: 'u-alice', requested_by: 'u-alice', wait_until: '2026-11-05T09:00', waiting_on: '田中さんからの返事' })
    expect(linkOf(rr, 'interaction')).toBe(interactionId)
    expect(linkOf(rr, 'task')).toBe(t)
    // Placed like the mail (営業部): u-carol does not see it.
    expect(canRead('u-alice', rr)).toBe(true)
    expect(canRead('u-carol', rr)).toBe(false)
    expect(notices()).toEqual([])
    // Our message is the thread's: told twice, it is taken once.
    expect(inbox.awaitOwnMessage({
      companyId: 'a', userId: 'u-alice', interactionId, channel: 'email', messageId: OURS, sourceRef: 'gmail:s1',
      occurredAt: TS, waitUntil: '2026-11-05T09:00', title: 'x', waitingOn: 'x', to: null, taskId: null,
    })).toBeNull()
  })

  it('a task the sender cannot read is not linked', () => {
    // u-carol's own task (持ち主だけ): u-alice cannot read it.
    const t = serviceWriter.create('a', {
      type: 'task', title: '私用', personalOwner: 'u-carol', fields: { assignee: 'u-carol' }, actor: { id: 'u-carol', kind: 'human', source: null }, quiet: true,
    })
    if (!t.ok) throw new Error(t.reason)
    const { rr } = sentWaiting(t.record.id)
    expect(linkOf(rr, 'task')).toBeNull()
  })

  it('a members-only やりとり takes a message of its thread only when it reached someone on its list', () => {
    const made = serviceWriter.create('a', {
      type: 'interaction', title: '面談のお礼', members: ['u-alice', 'u-bob'],
      fields: { occurred_at: TS, channel: 'email', message_id: OURS, source_ref: 'gmail:s1', assignee: 'u-alice', needs_reply: false },
      actor: { id: 'u-alice', kind: 'human', source: null }, state: 'handled', quiet: true,
    })
    if (!made.ok) throw new Error(made.reason)
    handle().inbox.insertMessage({ channel: 'email', messageId: OURS, interactionId: made.record.id, direction: 'out', occurredAt: TS, seenAt: TS, sourceRef: 'gmail:s1' })
    // Their answer reached u-carol alone: not this thread's record (a record of her own instead).
    expect(inbox.receive('a', 'u-carol', mail({ references: [OURS], to: [{ address: 'carol@acme.example' }] }))).not.toBe('continued')
    expect(handle().inbox.messagesOf(made.record.id).map(x => x.direction)).toEqual(['out'])
    // It reached u-bob, who is on the list: it joins.
    expect(inbox.receive('a', 'u-bob', mail({ references: [OURS], to: [{ address: 'bob@acme.example' }] }))).toBe('continued')
  })

  it('a member\'s plain Slack DM answers a members-only やりとり only when the member is on its list', () => {
    const made = serviceWriter.create('a', {
      type: 'interaction', title: 'DM', members: ['u-alice', 'u-bob'],
      fields: { occurred_at: TS, channel: 'chat', source_ref: 'slack:D0AB:1793581200.000100', assignee: 'u-alice', needs_reply: false },
      actor: { id: 'u-alice', kind: 'human', source: null }, state: 'received', quiet: true,
    })
    if (!made.ok) throw new Error(made.reason)
    handle().inbox.insertMessage({ channel: 'chat', messageId: 'D0AB:1793581200.000100', interactionId: made.record.id, direction: 'in', occurredAt: '2026-11-02T01:00:00.000Z', seenAt: TS, sourceRef: 'slack:D0AB:1793581200.000100' })
    const own = (userId: string, slackId: string) => slackSignalMessage({
      companyId: 'a', userId, kind: 'own', channelId: 'D0AB', ts: '1793584800.000100', threadTs: null, senderSlackUserId: slackId, external: true,
    } as Parameters<typeof slackSignalMessage>[0])
    expect(inbox.receive('a', 'u-carol', own('u-carol', 'U0CAROL'))).toBe('skipped')
    expect(inbox.receive('a', 'u-bob', own('u-bob', 'U0BOB'))).toBe('continued')
  })

  it('a members-only やりとり\'s 返事のお願い stays its members\' (records.md "Members-only records": placed like its 連絡, never company-wide)', () => {
    const made = serviceWriter.create('a', {
      type: 'interaction', title: '面談のお礼', members: ['u-alice', 'u-bob'],
      fields: { occurred_at: TS, channel: 'email', message_id: OURS, source_ref: 'gmail:s1', assignee: 'u-alice', needs_reply: false },
      actor: { id: 'u-alice', kind: 'human', source: null }, state: 'handled', quiet: true,
    })
    if (!made.ok) throw new Error(made.reason)
    const rr = inbox.awaitOwnMessage({
      companyId: 'a', userId: 'u-alice', interactionId: made.record.id, channel: 'email', messageId: OURS, sourceRef: 'gmail:s1',
      occurredAt: TS, waitUntil: '2026-11-05T09:00', title: '面談のお礼', waitingOn: '田中さんからの返事', to: 'tanaka@client.example', taskId: null,
    })
    if (!rr) throw new Error('no reply request')
    expect(handle().records.find(rr)).toMatchObject({ folder: null, personalOwner: null, members: ['u-alice', 'u-bob'] })
    for (const who of ['u-carol', 'u-admin', 'u-owner']) expect(canRead(who, rr)).toBe(false)
    expect(canRead('u-bob', rr)).toBe(true)
  })

  it('their reply in the thread: the AI checks it, the sender and the task\'s assignee hear 「返事が来た」; an automatic reply is no reply', () => {
    const { rr } = sentWaiting(task('u-bob'))
    expect(inbox.receive('a', 'u-alice', mail({ references: [OURS], automated: true }))).toBe('continued')
    expect(stateOf(rr).state).toBe('waiting_reply')
    expect(inbox.receive('a', 'u-alice', mail({ references: [OURS] }))).toBe('continued')
    expect(stateOf(rr).state).toBe('checking')
    expect(fieldsOf(rr)).toMatchObject({ trigger_kind: 'their_reply' })
    expect(notices().sort((a, b) => a.userId.localeCompare(b.userId))).toEqual([
      { userId: 'u-alice', kind: 'reply_arrived' }, { userId: 'u-bob', kind: 'reply_arrived' },
    ])
    expect(ok(inbox.item(m('u-alice'), rr)).request?.purpose).toBe('check_reply')
  })

  it('a task assignee who cannot read the 返事のお願い is not told', () => {
    const { rr } = sentWaiting(task('u-carol', null))
    inbox.receive('a', 'u-alice', mail({ references: [OURS] }))
    expect(stateOf(rr).state).toBe('checking')
    expect(notices()).toEqual([{ userId: 'u-alice', kind: 'reply_arrived' }])
  })

  it('silence: never before the picked morning; after it the clock hands the nudge to the AI (follow_up)', async () => {
    const { rr } = sentWaiting(null, '2026-11-05T09:00')
    const clock = (autoRun: boolean) => createServerClock({
      companyIds: () => ['a'], companyData: source, clock: { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs }, writer: serviceWriter,
      notifications: { sweep: () => 0 }, autoRunFor: () => autoRun, timeZoneOf: () => 'Asia/Tokyo', yieldNow: async () => {}, log: () => {},
    })
    nowMs = Date.parse('2026-11-04T23:59:00.000Z') // 2026-11-05 08:59 in Tokyo
    await clock(true).runOnce()
    expect(stateOf(rr).state).toBe('waiting_reply')
    nowMs = Date.parse('2026-11-05T00:01:00.000Z') // 09:01
    await clock(true).runOnce()
    expect(stateOf(rr).state).toBe('preparing')
    expect(ok(inbox.item(m('u-alice'), rr)).request).toMatchObject({ purpose: 'follow_up', waitUntil: '2026-11-05T09:00' })
  })
})

describe('notification mails of connected services (owner FB #18)', () => {
  const MEET = { address: 'gemini-notes@google.com', name: 'Gemini' }
  const CALENDAR = { address: 'calendar-notification@google.com', name: 'Google カレンダー' }
  const SLACK = { address: 'notification@slack.com', name: 'ACME（Slack 経由）' }
  const HUBSPOT = { address: 'noreply@notifications.hubspot.com', name: 'HubSpot' }
  /** An invitation "via Google Calendar": From its organizer, Sender the calendar. */
  const invitation = () => mail({ from: { address: 'tanaka@client.example', name: '田中' }, senderAddress: 'calendar-notification@google.com' })
  const google = () => roles.register({
    id: 'google', usable: async () => true,
    servings: [{ role: 'calendar', operations: ['read'], capabilities: [] }, { role: 'meetings', operations: ['read'], capabilities: [] }],
  })
  const slack = () => roles.register({ id: 'slack', usable: async () => true, servings: [{ role: 'chat', operations: ['receive', 'reply'], capabilities: [] }] })

  async function pollWith(...messages: IncomingMessage[]) {
    if (!handle().inbox.connection('u-alice', 'email')) inbox.connect('a', 'u-alice', 'email')
    // Each poll an hour on, its mail since the last one.
    nowMs += 60 * 60_000
    mailbox['u-alice'] = messages.map(x => ({ ...x, occurredAt: new Date(nowMs - 30 * 60_000).toISOString() }))
    const logged: string[] = []
    const spy = vi.spyOn(console, 'log').mockImplementation((line: string) => { logged.push(line) })
    try { await inbox.poll('a', 'u-alice') } finally { spy.mockRestore() }
    return { titles: handle().records.byIds(interactions().map(r => r.id)).map(r => r.title).sort(), logged }
  }

  it('Google\'s meeting notes and calendar mails (an invitation by its Sender too) are left out while Google serves those roles; nothing is written, counts only are logged', async () => {
    google()
    const person = mail({ from: { address: 'sundar@google.com', name: 'A person at Google' }, subject: 'ご相談' })
    const { titles, logged } = await pollWith(mail({ from: MEET, subject: 'メモ: 定例' }), mail({ from: CALENDAR, subject: '招待: 定例' }), { ...invitation(), subject: '招待: 打ち合わせ' }, person)
    // A person at google.com is a person: still taken in.
    expect(titles).toEqual(['ご相談'])
    expect(handle().inbox.messagesOf(interactions()[0].id)).toHaveLength(1)
    expect(logged).toEqual(['[inbox] notification mails of a connected service left out service=google_meet count=1', '[inbox] notification mails of a connected service left out service=google_calendar count=2'])
    // Counts only: no subject, address or id in the log.
    expect(logged.join('')).not.toMatch(/定例|打ち合わせ|tanaka|gemini|@/)
  })

  it('without Google as the connector they are taken in as before', async () => {
    const { titles, logged } = await pollWith(mail({ from: MEET, subject: 'メモ: 定例' }), { ...invitation(), subject: '招待: 打ち合わせ' })
    expect(titles).toEqual(['メモ: 定例', '招待: 打ち合わせ'])
    expect(logged).toEqual([])
  })

  it('Slack\'s notification mails are left out only for a member whose own Slack grant reads', async () => {
    slack()
    // Alice has no reading grant: the mail is how she hears of it — taken in.
    let r = await pollWith(mail({ from: SLACK, subject: '新しいメンション' }))
    expect(r.titles).toEqual(['新しいメンション'])
    slackReads.add('u-alice')
    r = await pollWith(mail({ from: SLACK, subject: 'もう一つのメンション' }))
    expect(r.titles).toEqual(['新しいメンション'])
    expect(r.logged).toEqual(['[inbox] notification mails of a connected service left out service=slack count=1'])
  })

  it('a Slack grant does not count while Slack is not the company\'s chat connector', async () => {
    slackReads.add('u-alice')
    expect((await pollWith(mail({ from: SLACK, subject: '新しいメンション' }))).titles).toEqual(['新しいメンション'])
  })

  it('a connector plugin\'s declared senders are left out (domain entries cover subdomains), only by declaration', async () => {
    let r = await pollWith(mail({ from: HUBSPOT, subject: 'タスクの期限' }))
    expect(r.titles).toEqual(['タスクの期限'])
    pluginNotifiers = [{ service: 'plugin:hubspot', from: ['@hubspot.com'], sender: [] }]
    r = await pollWith(mail({ from: HUBSPOT, subject: '取引が更新されました' }), mail({ from: { address: 'sales@nothubspot.com' }, subject: '別の会社' }))
    expect(r.titles).toEqual(['タスクの期限', '別の会社'])
    expect(r.logged).toEqual(['[inbox] notification mails of a connected service left out service=plugin:hubspot count=1'])
  })

  it('a chat message is never matched, and receive() alone (Slack\'s events, our replies) is unchanged', async () => {
    google()
    expect(inbox.receive('a', 'u-alice', mail({ from: MEET, subject: '直接' }))).toBe('created')
  })
})


describe('the number a sent mail really has (sent-numbers.ts)', () => {
  const OURS = '<acb.send-1@acme.example>'
  const REAL = '<real-1@mail.example>'
  const copyOf = (messageIdHeader: string | null) => ({ ok: true as const, number: messageIdHeader })
  /** A mail Alice sent from ACB with 「返事を待つ」, its provider id `n1`; its 返事のお願い. */
  function sentMail(over: { providerMessageId?: string | null; channel?: 'email' | 'slack'; startedAt?: string; sendId?: string; by?: string } = {}) {
    const sendId = over.sendId ?? 'send-1'
    const startedAt = over.startedAt ?? '2026-11-02T00:30:00.000Z'
    const providerId = over.providerMessageId === undefined ? 'n1' : over.providerMessageId
    const out = serviceWriter.create('a', {
      type: 'outbound_message', title: 'お見積り', personalOwner: 'u-alice', fields: { subject: 'お見積り', channel: over.channel ?? 'email' },
      actor: { id: 'u-alice', kind: 'human', source: null }, note: '', quiet: true,
    })
    if (!out.ok) throw new Error(out.reason)
    handle().outbound.insertMail({ messageId: out.record.id, authorId: 'u-alice', fromEmail: 'alice@acme.example', meetingId: null, bundleId: null, createdAt: startedAt, finishedAt: startedAt, bodyDeletedAt: null })
    expect(handle().outbound.startSend({
      id: sendId, messageId: out.record.id, version: 1, hash: 'h', by: over.by ?? 'u-alice', startedAt, outcome: 'sending', reason: null, providerMessageId: null, finishedAt: null,
    })).toBe(true)
    expect(handle().outbound.finishSend(sendId, sendOutcomeOf({ ok: true }), null, providerId, startedAt)).toBe(true)
    const made = serviceWriter.create('a', {
      type: 'interaction', title: 'お見積り', personalOwner: 'u-alice',
      fields: { occurred_at: startedAt, channel: 'email', message_id: OURS, source_ref: 'gmail:n1', assignee: 'u-alice', needs_reply: false },
      actor: { id: 'u-alice', kind: 'human', source: null }, state: 'handled', quiet: true,
    })
    if (!made.ok) throw new Error(made.reason)
    const rr = inbox.awaitOwnMessage({
      companyId: 'a', userId: 'u-alice', interactionId: made.record.id, channel: 'email', messageId: OURS, sourceRef: 'gmail:n1',
      occurredAt: startedAt, waitUntil: '2026-11-05T09:00', title: 'お見積り', waitingOn: '田中さんからの返事', to: 'tanaka@client.example', taskId: null,
    })
    return { rr: rr!, interactionId: made.record.id }
  }
  const numberKept = (id = 'send-1') => (conn.prepare('SELECT sent_number FROM outbound_sends WHERE id = ?').get(id) as { sent_number: string | null }).sent_number

  it('the service gave the mail another number: their answer, which names only that one, still reaches what waits for it', async () => {
    const { rr } = sentMail()
    inbox.connect('a', 'u-alice', 'email')
    copies = () => copyOf(REAL)
    await inbox.readSentNumbers('a', 'u-alice')
    expect(numberKept()).toBe(REAL)
    expect(inbox.receive('a', 'u-alice', mail({ references: [REAL] }))).toBe('continued')
    expect(stateOf(rr).state).toBe('checking')
    // Another company never knows the number.
    expect(inbox.receive('b', 'u-alice', mail({ references: [REAL] }))).not.toBe('continued')
    expect([source.forCompany('a'), source.forCompany('b')].map(h => h.outbound.sendsNumbered([REAL]).length)).toEqual([1, 0])
  })

  it('not read at the send: the next poll reads it before what came in, so the answer in that very poll is known', async () => {
    const { rr } = sentMail()
    inbox.connect('a', 'u-alice', 'email')
    await inbox.readSentNumbers('a', 'u-alice')
    expect([numberKept(), copiesAsked]).toEqual([null, ['n1']])
    copies = () => copyOf(REAL)
    nowMs += 5 * 60_000
    mailbox['u-alice'] = [mail({ references: [REAL], occurredAt: new Date(nowMs - 60_000).toISOString() })]
    expect(await inbox.poll('a', 'u-alice')).toEqual({ read: 1, outcome: 'done' })
    expect(stateOf(rr).state).toBe('checking')
    // Known: asked for no more.
    await inbox.poll('a', 'u-alice')
    expect(copiesAsked).toEqual(['n1', 'n1'])
  })

  it('the mailbox\'s own copy of a sent mail, under its real number, is that mail: no second message', async () => {
    const { interactionId } = sentMail()
    const copy = mail({ messageId: REAL, sourceRef: 'gmail:n1', threadRef: 'gmail:t-n1', from: { address: 'alice@acme.example' }, to: [{ address: 'tanaka@client.example' }], outgoing: true })
    expect(inbox.receive('a', 'u-alice', copy)).toBe('duplicate')
    expect(handle().inbox.messagesOf(interactionId).map(x => x.messageId)).toEqual([OURS])
    // The same pointer in another member\'s mailbox, or on a mail that came in, is another mail.
    expect(inbox.receive('a', 'u-bob', { ...copy, from: { address: 'bob@acme.example' } })).not.toBe('duplicate')
    expect(inbox.receive('a', 'u-alice', mail({ sourceRef: 'gmail:n1' }))).toBe('created')
  })

  it('the copy seen before ACB\'s own report of a reply (two numbers): one message, one answer', () => {
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    const [row] = interactions()
    const own = mail({ messageId: REAL, sourceRef: 'gmail:n9', threadRef: first.threadRef, references: [first.messageId], from: { address: 'alice@acme.example' }, to: [{ address: 'tanaka@client.example' }], outgoing: true })
    expect(inbox.receive('a', 'u-alice', own)).toBe('continued')
    expect(inbox.receiveOwnReply('a', 'u-alice', { ...own, messageId: '<acb.send-9@acme.example>', sentFromAcb: true }, null)).toBe('duplicate')
    expect(handle().inbox.messagesOf(row.id).map(x => x.direction)).toEqual(['in', 'out'])
  })

  it('a copy that is gone or has no usable number is asked for once; one the service does not answer for, again', async () => {
    sentMail()
    inbox.connect('a', 'u-alice', 'email')
    for (const answer of [copyOf(null), copyOf('not a number'), { ok: false as const, reason: 'not-found' as const }]) {
      conn.prepare('UPDATE outbound_sends SET sent_number = NULL').run()
      copiesAsked = []
      copies = () => answer
      await inbox.readSentNumbers('a', 'u-alice')
      await inbox.readSentNumbers('a', 'u-alice')
      expect([numberKept(), copiesAsked]).toEqual(['', ['n1']])
    }
    conn.prepare('UPDATE outbound_sends SET sent_number = NULL').run()
    copies = () => { throw new Error('down') }
    await inbox.readSentNumbers('a', 'u-alice')
    expect(numberKept()).toBeNull()
    // Nothing reads as the number of no mail.
    expect(handle().outbound.sendsNumbered([''])).toEqual([])
  })

  it('no request when nothing can be read: no mailbox connected, the inbox off, their 来た連絡 off, no provider id, a chat message, an old send', async () => {
    copies = () => copyOf(REAL)
    sentMail()
    await inbox.readSentNumbers('a', 'u-alice')
    inbox.connect('a', 'u-alice', 'email')
    inboxOff.add('a')
    await inbox.readSentNumbers('a', 'u-alice')
    inboxOff.delete('a')
    messagesOff.add('u-alice')
    await inbox.readSentNumbers('a', 'u-alice')
    messagesOff.delete('u-alice')
    conn.prepare('DELETE FROM outbound_sends').run()
    sentMail({ providerMessageId: null, sendId: 's-none' })
    sentMail({ channel: 'slack', sendId: 's-chat' })
    sentMail({ startedAt: '2026-10-25T00:00:00.000Z', sendId: 's-old' })
    await inbox.readSentNumbers('a', 'u-alice')
    expect(copiesAsked).toEqual([])
  })

  it('a send and a poll at once ask for a copy once; a mail sent while a look is going on is read by the next, before the poll goes on', async () => {
    inbox.connect('a', 'u-alice', 'email')
    sentMail({ sendId: 's-1', providerMessageId: 'n-1' })
    let open: () => void = () => {}
    const gate = new Promise<void>(r => { open = r })
    copies = async id => { await gate; return copyOf(`<real-${id}@mail.example>`) }
    const first = inbox.readSentNumbers('a', 'u-alice')
    await vi.waitFor(() => expect(copiesAsked).toEqual(['n-1']))
    sentMail({ sendId: 's-2', providerMessageId: 'n-2' })
    const polled = inbox.poll('a', 'u-alice')
    await new Promise(r => setTimeout(r, 20))
    open()
    await Promise.all([first, polled])
    expect(copiesAsked).toEqual(['n-1', 'n-2'])
    expect([numberKept('s-1'), numberKept('s-2')]).toEqual(['<real-n-1@mail.example>', '<real-n-2@mail.example>'])
  })

  it('a copy the service does not answer for is passed over; three in a row end the look', async () => {
    inbox.connect('a', 'u-alice', 'email')
    // Newest first: n-0 is the oldest.
    for (let i = 0; i < 6; i++) sentMail({ sendId: `s-${i}`, providerMessageId: `n-${i}`, startedAt: `2026-11-02T00:0${i}:00.000Z` })
    copies = id => { if (['n-5', 'n-3', 'n-2'].includes(id)) { if (id === 'n-3') throw new Error('down'); return { ok: false, reason: 'unavailable' } } return copyOf(`<real-${id}@mail.example>`) }
    await inbox.readSentNumbers('a', 'u-alice')
    expect(copiesAsked).toEqual(['n-5', 'n-4', 'n-3', 'n-2', 'n-1', 'n-0'])
    expect(['s-5', 's-4', 's-3', 's-2', 's-0'].map(numberKept)).toEqual([null, '<real-n-4@mail.example>', null, null, '<real-n-0@mail.example>'])
    conn.prepare('UPDATE outbound_sends SET sent_number = NULL').run()
    copiesAsked = []
    copies = () => ({ ok: false, reason: 'unavailable' })
    await inbox.readSentNumbers('a', 'u-alice')
    expect(copiesAsked).toEqual(['n-5', 'n-4', 'n-3'])
  })

  it('not allowed to read the mailbox: the first refusal ends the look, and nothing is kept', async () => {
    inbox.connect('a', 'u-alice', 'email')
    for (let i = 0; i < 3; i++) sentMail({ sendId: `s-${i}`, providerMessageId: `n-${i}`, startedAt: `2026-11-02T00:0${i}:00.000Z` })
    for (const reason of ['not-connected', 'turned-off', 'stopped'] as const) {
      copiesAsked = []
      copies = () => ({ ok: false, reason })
      await inbox.readSentNumbers('a', 'u-alice')
      expect([copiesAsked, numberKept('s-2')]).toEqual([['n-2'], null])
    }
  })

  it('only the member\'s own sends are asked for, in their own mailbox', async () => {
    inbox.connect('a', 'u-alice', 'email')
    sentMail({ sendId: 's-alice', providerMessageId: 'n-alice' })
    sentMail({ sendId: 's-bob', providerMessageId: 'n-bob', by: 'u-bob' })
    copies = id => copyOf(`<real-${id}@mail.example>`)
    await inbox.readSentNumbers('a', 'u-alice')
    expect([copiesAsked, numberKept('s-bob')]).toEqual([['n-alice'], null])
  })

  it('a copy not there just after the send is asked for again; ten minutes on it is taken as gone', async () => {
    inbox.connect('a', 'u-alice', 'email')
    sentMail({ startedAt: new Date(nowMs).toISOString() })
    copies = () => ({ ok: false, reason: 'not-found' })
    await inbox.readSentNumbers('a', 'u-alice')
    nowMs += 5 * 60_000
    await inbox.poll('a', 'u-alice')
    expect([numberKept(), copiesAsked]).toEqual([null, ['n1', 'n1']])
    nowMs += 5 * 60_000
    await inbox.poll('a', 'u-alice')
    await inbox.poll('a', 'u-alice')
    expect([numberKept(), copiesAsked]).toEqual(['', ['n1', 'n1', 'n1']])
  })

  it('a copy that never comes holds the poll only so long: what came in is read, and a late number is kept and changes nothing else', async () => {
    const { rr } = sentMail()
    inbox.connect('a', 'u-alice', 'email')
    let open: () => void = () => {}
    copies = async () => { await new Promise<void>(r => { open = r }); return copyOf(REAL) }
    nowMs += 5 * 60_000
    mailbox['u-alice'] = [mail({ messageId: '<other@client.example>', occurredAt: new Date(nowMs - 1000).toISOString() })]
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let polled: unknown = null
      void inbox.poll('a', 'u-alice').then(r => { polled = r })
      await vi.advanceTimersByTimeAsync(SENT_NUMBERS_WAIT_MS - 1000)
      expect(polled).toBeNull()
      await vi.advanceTimersByTimeAsync(1000)
      expect(polled).toEqual({ read: 1, outcome: 'done' })
    } finally { vi.useRealTimers() }
    const before = [conn.prepare('SELECT * FROM record_ledger').all().length, stateOf(rr).state]
    open()
    await vi.waitFor(() => expect(numberKept()).toBe(REAL))
    expect([conn.prepare('SELECT * FROM record_ledger').all().length, stateOf(rr).state]).toEqual(before)
    expect(inbox.receive('a', 'u-alice', mail({ references: [REAL] }))).toBe('continued')
    // A number known already stays, whatever a later one says.
    handle().outbound.setSentNumber('send-1', '<later@mail.example>')
    expect(numberKept()).toBe(REAL)
  })

  it('after a time without the service, the poll reads the numbers of all that was sent meanwhile before what came in', async () => {
    inbox.connect('a', 'u-alice', 'email')
    for (let i = 0; i < 30; i++) sentMail({ sendId: `s-${i}`, providerMessageId: `n-${i}` })
    copies = id => copyOf(`<real-${id}@mail.example>`)
    await inbox.poll('a', 'u-alice')
    expect(new Set(copiesAsked).size).toBe(30)
    expect(numberKept('s-0')).toBe('<real-n-0@mail.example>')
  })
})

describe('owner FB #19: a reply sent elsewhere (the phone, Gmail / Slack itself)', () => {
  const person = (u: string) => ({ id: u, kind: 'human' as const, source: null })
  const AI_ACTOR = { id: 'u-alice', kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-1' }
  /** Alice's own reply, as her Sent mail lists it (from her, In-Reply-To the message). */
  const sent = (first: IncomingMessage, over: Partial<IncomingMessage> = {}) => mail({
    references: [first.messageId], threadRef: first.threadRef, from: { address: 'alice@acme.example' }, to: [{ address: 'tanaka@client.example' }], outgoing: true,
    occurredAt: '2026-11-02T01:30:00.000Z', ...over,
  })
  function judgedAsTask() {
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    const [row] = interactions()
    const task = (title: string, link: string, assignee = 'u-alice', personal = true) =>
      ok(engine.create(m('u-alice'), personal ? AI_ACTOR : { kind: 'human' }, { type: 'task', title, personal, fields: { assignee }, links: { interaction: [link] } })).record.id
    const sendQuote = task('見積書を送る', row.id)
    const approve = task('経費を承認する', row.id)
    ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'task', reason: '見積の依頼', taskId: sendQuote }))
    return { first, id: row.id, sendQuote, approve, task }
  }

  it('her Sent mail found by the poll (a phone reply) ends the 返事のお願い and drops its draft, like a reply of hers in the thread', async () => {
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    const [row] = interactions()
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    // Her draft, made before her reply (thread-tidy.ts: only her own reply after it makes it out of date).
    nowMs -= 30 * 60_000
    const draft = serviceWriter.create('a', {
      type: 'outbound_message', title: 'Re: お見積り', personalOwner: 'u-alice', fields: { assignee: 'u-alice', requested_by: 'u-alice', channel: 'email' },
      links: { interaction: [row.id] }, actor: AI('u-alice'), note: '', quiet: true,
    })
    if (!draft.ok) throw new Error(draft.reason)
    nowMs += 30 * 60_000
    handle().outbound.insertMail({ messageId: draft.record.id, authorId: 'u-alice', fromEmail: 'alice@acme.example', meetingId: null, bundleId: null, createdAt: TS, finishedAt: null, bodyDeletedAt: null })
    inbox.connect('a', 'u-alice', 'email')
    mailbox['u-alice'] = [sent(first)]
    nowMs = Date.parse('2026-11-02T02:00:00.000Z')
    expect(await inbox.poll('a', 'u-alice')).toEqual({ read: 1, outcome: 'done' })
    expect(stateOf(rr).state).toBe('closed')
    expect(handle().records.ledger(rr).at(-1)?.note).toBe('メールで返信済み（返信を見たので終わりにしました）')
    expect(stateOf(draft.record.id).state).toBe('discarded')
    // Seen once: the next poll's overlap lists it again as a duplicate.
    expect(handle().inbox.messagesOf(row.id).map(x => x.direction)).toEqual(['in', 'out'])
  })

  it('another member\'s sent mail never moves someone else\'s records; his own Sent mail to her (CC) counts, her inbox copy does not', () => {
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    const [row] = interactions()
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    const bobs = mail({
      references: [first.messageId], from: { address: 'bob@acme.example' }, to: [{ address: 'tanaka@client.example' }], cc: [{ address: 'alice@acme.example' }], outgoing: true,
    })
    // Bob's Sent mail that did not go to her: Bob cannot read Alice's own message — nothing moves, nothing is kept.
    expect(inbox.receive('a', 'u-bob', { ...bobs, messageId: '<bob-only@acme.example>', cc: [] })).toBe('skipped')
    expect(stateOf(rr).state).toBe('preparing')
    expect(handle().inbox.message('email', '<bob-only@acme.example>')).toBeNull()
    // Nor does a copy of his that only claims his name.
    // The copy that reached her inbox only says it is from Bob (a From header proves nothing): it
    // moves nothing and is not kept (audit B-M3).
    expect(inbox.receive('a', 'u-alice', { ...bobs, outgoing: false })).toBe('skipped')
    expect(stateOf(rr).state).toBe('preparing')
    expect(handle().inbox.message('email', bobs.messageId)).toBeNull()
    // Bob's own Sent mail that went to her (CC) is a reply of the company in her thread.
    expect(inbox.receive('a', 'u-bob', bobs)).toBe('continued')
    expect(stateOf(rr).state).toBe('checking')
  })

  it('a mail that only claims a member\'s name (forwarded, spoofed From) never closes her 返事のお願い nor drops its draft (audit B-M3)', () => {
    settings({ memberReply: 'close' })
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    const [row] = interactions()
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    // Her draft, made before her reply (thread-tidy.ts: only her own reply after it makes it out of date).
    nowMs -= 30 * 60_000
    const draft = serviceWriter.create('a', {
      type: 'outbound_message', title: 'Re: お見積り', personalOwner: 'u-alice', fields: { assignee: 'u-alice', requested_by: 'u-alice', channel: 'email' },
      links: { interaction: [row.id] }, actor: AI('u-alice'), note: '', quiet: true,
    })
    if (!draft.ok) throw new Error(draft.reason)
    nowMs += 30 * 60_000
    handle().outbound.insertMail({ messageId: draft.record.id, authorId: 'u-alice', fromEmail: 'alice@acme.example', meetingId: null, bundleId: null, createdAt: TS, finishedAt: null, bodyDeletedAt: null })
    // In her inbox (not her Sent label), From: herself or a colleague.
    for (const from of ['alice@acme.example', 'bob@acme.example', 'boss@acme.example']) {
      const fake = mail({ references: [first.messageId], from: { address: from }, to: [{ address: 'alice@acme.example' }] })
      expect(inbox.receive('a', 'u-alice', fake)).toBe('skipped')
    }
    expect(stateOf(rr).state).toBe('preparing')
    expect(stateOf(draft.record.id).state).toBe('draft')
    expect(handle().inbox.messagesOf(row.id).map(x => x.direction)).toEqual(['in'])
    // Her real Sent mail still ends it.
    expect(inbox.receive('a', 'u-alice', mail({ references: [first.messageId], threadRef: first.threadRef, from: { address: 'alice@acme.example' }, to: [{ address: 'tanaka@client.example' }], outgoing: true }))).toBe('continued')
    expect(stateOf(rr).state).toBe('closed')
    expect(stateOf(draft.record.id).state).toBe('discarded')
  })

  it('her reply makes the tasks from that message her AI\'s check, which lists only her own open ones from it', () => {
    const { first, id, sendQuote, approve, task } = judgedAsTask()
    inbox.receive('a', 'u-alice', mail())
    const otherMessage = interactions().find(r => r.id !== id)!.id
    const elsewhere = task('別の連絡のタスク', otherMessage)
    const bobs = task('ボブの作業', id, 'u-bob', false)
    expect(stateOf(id).state).toBe('handled')
    expect(inbox.receive('a', 'u-alice', sent(first))).toBe('continued')
    expect(stateOf(id).state).toBe('replied')
    const view = ok(inbox.item(m('u-alice'), id))
    expect(view.replyCheck?.tasks.map(t => t.id).sort()).toEqual([sendQuote, approve].sort())
    expect(view.replyCheck?.tasks.map(t => t.id)).not.toContain(elsewhere)
    expect(view.replyCheck?.tasks.map(t => t.id)).not.toContain(bobs)
    // Nobody is told: it is her AI's turn.
    expect(notices()).toEqual([])
  })

  it('the AI may complete only her own open tasks from that message: anything else refuses the whole check, nothing written', () => {
    const { first, id, sendQuote, approve, task } = judgedAsTask()
    inbox.receive('a', 'u-alice', mail())
    const elsewhere = task('別の連絡のタスク', interactions().find(r => r.id !== id)!.id)
    const bobs = task('ボブの作業', id, 'u-bob', false)
    inbox.receive('a', 'u-alice', sent(first))
    const v = stateOf(id).version
    for (const taskId of [elsewhere, bobs, 'task-0000000000000000']) {
      const r = inbox.replyCheck(m('u-alice'), AI('u-alice'), id, { expectedVersion: v, tasks: [{ taskId: sendQuote, outcome: 'done' }, { taskId, outcome: 'done' }] })
      expect(!r.ok && r.body).toMatchObject({ code: 'NOT_FROM_THIS_REPLY' })
    }
    expect(stateOf(sendQuote).state).toBe('todo')
    expect(stateOf(bobs).state).toBe('todo')
    expect(stateOf(id).state).toBe('replied')
    // Another member (even an admin) is told it does not exist; a message not in this check is not the AI's turn.
    for (const u of ['u-bob', 'u-admin']) expect(inbox.replyCheck(m(u), AI(u), id, { expectedVersion: v, tasks: [] }).ok).toBe(false)
    const other = interactions().find(r => r.id !== id)!.id
    expect(inbox.replyCheck(m('u-alice'), AI('u-alice'), other, { expectedVersion: 1, tasks: [] })).toMatchObject({ ok: false, body: { code: 'NOT_AI_TURN' } })
    // 確かめてから: never completed by the AI.
    handle().records.writeState({ recordId: approve, state: 'todo', fields: JSON.stringify({ ...fieldsOf(approve), when_done: 'check' }), version: stateOf(approve).version + 1, updatedAt: TS }, stateOf(approve).version)
    expect(inbox.replyCheck(m('u-alice'), AI('u-alice'), id, { expectedVersion: v, tasks: [{ taskId: approve, outcome: 'done' }] })).toMatchObject({ ok: false, body: { code: 'NEEDS_CHECK' } })
  })

  it('done: completed (never archived) as her AI, she is told 「返事をしたので完了にしました」 and can undo it; open: the note 「返事は済み」', async () => {
    const { first, id, sendQuote, approve } = judgedAsTask()
    inbox.receive('a', 'u-alice', sent(first))
    told = []
    const r = ok(inbox.replyCheck(m('u-alice'), AI('u-alice'), id, {
      expectedVersion: stateOf(id).version, tasks: [{ taskId: sendQuote, outcome: 'done' }, { taskId: approve, outcome: 'open', note: '今日見ると返しただけ' }],
    }))
    expect(r).toMatchObject({ state: 'handled', tasks: [{ taskId: sendQuote, outcome: 'done', ok: true }, { taskId: approve, outcome: 'open', ok: true }] })
    expect(stateOf(id).state).toBe('handled')
    // Completed — not cancelled (archived) — as her AI.
    expect(stateOf(sendQuote).state).toBe('done')
    const doneEntry = handle().records.ledger(sendQuote).at(-1)!
    expect(doneEntry).toMatchObject({ action: 'replied_done', actorId: 'u-alice', actorKind: 'ai', note: '返事をしたので完了にしました' })
    // She is told although her AI was the actor (the notice kind `replied_done`).
    const change = told.find(t => t.change?.entry.recordId === sendQuote)
    expect(change?.userIds).toContain('u-alice')
    const final = new Set(coreTypeDefinitions().find(d => d.name === 'task')!.final)
    expect(repliedDoneOf('u-alice', change!.change!, final)).toBe(true)
    expect(repliedDoneOf('u-bob', change!.change!, final)).toBe(false)
    // 元に戻す: the undo of that entry, hers.
    ok(await engine.undo(m('u-alice'), person('u-alice'), sendQuote, { version: doneEntry.version, expectedVersion: doneEntry.version }))
    expect(stateOf(sendQuote).state).toBe('todo')
    // Work remains: open, with the note.
    expect(stateOf(approve).state).toBe('todo')
    expect(handle().records.ledger(approve).at(-1)).toMatchObject({ action: 'reply_noted', note: '返事は済み（今日見ると返しただけ）', changes: [] })
  })

  it('with her 自動で進める off: no AI turn, each open task from the message gets the note 「返事は済み」 and stays hers', () => {
    autoRunOff.add('u-alice')
    const { first, id, sendQuote, approve } = judgedAsTask()
    inbox.receive('a', 'u-alice', sent(first))
    expect(stateOf(id).state).toBe('handled')
    for (const t of [sendQuote, approve]) {
      expect(stateOf(t).state).toBe('todo')
      expect(handle().records.ledger(t).at(-1)).toMatchObject({ action: 'reply_noted', note: '返事は済み（メールで返信済み）', actorId: 'acb:inbox' })
    }
  })
})

// 「AI が済ませたもの」 (decide-list.md "What the AI dealt with by itself") over the real intake, judgement and engine:
// what the AI or intake closed alone is listed, what a person or work made from it closed is not, and 「決めることに戻す」
// is the type's own 「やることにする」, after which the AI may not set it aside again (PERSON_DECIDED).
describe('her own reply seen in Gmail or Slack closes her 返事のお願い (owner request 2026-12-16)', () => {
  /** Alice's message from Tanaka, judged 「返事が要る」: the interaction and its 返事のお願い. */
  function owed(first = mail(), reporter = 'u-alice') {
    inbox.receive('a', reporter, first)
    const row = interactions().find(r => fieldsOf(r.id).message_id === first.messageId)!
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    return { first, id: row.id, rr }
  }
  const later = '2026-11-02T01:30:00.000Z'
  const hers = (over: Partial<IncomingMessage>) => mail({ from: { address: 'alice@acme.example' }, to: [{ address: 'tanaka@client.example' }], outgoing: true, occurredAt: later, ...over })

  it('her Sent mail answering it (In-Reply-To) closes it like 「もう返した」: who and when in the ledger, a pointer, no body; the draft dropped', () => {
    const { first, id, rr } = owed()
    // Her draft, made before her reply (thread-tidy.ts: only her own reply after it makes it out of date).
    nowMs -= 30 * 60_000
    const draft = serviceWriter.create('a', {
      type: 'outbound_message', title: 'Re: お見積り', personalOwner: 'u-alice', fields: { assignee: 'u-alice', requested_by: 'u-alice', channel: 'email' },
      links: { interaction: [id] }, actor: AI('u-alice'), note: '', quiet: true,
    })
    if (!draft.ok) throw new Error(draft.reason)
    nowMs += 30 * 60_000
    handle().outbound.insertMail({ messageId: draft.record.id, authorId: 'u-alice', fromEmail: 'alice@acme.example', meetingId: null, bundleId: null, createdAt: TS, finishedAt: null, bodyDeletedAt: null })
    expect(inbox.receive('a', 'u-alice', hers({ threadRef: first.threadRef, references: [first.messageId], sourceRef: 'gmail:sent-1' }))).toBe('continued')
    expect(stateOf(rr).state).toBe('closed')
    const entry = handle().records.ledger(rr).at(-1)!
    expect(entry).toMatchObject({ action: 'member_replied', actorId: 'acb:inbox', fromState: 'preparing', toState: 'closed' })
    expect(fieldsOf(rr)).toMatchObject({ replied_by: 'u-alice', trigger_kind: 'our_reply', trigger_ref: 'gmail:sent-1' })
    expect(entry.note).toBe('メールで返信済み（返信を見たので終わりにしました）')
    expect(stateOf(draft.record.id).state).toBe('discarded')
  })

  it('in the same Gmail conversation with no In-Reply-To (a new mail in the thread): closed by the thread pointer of her own mailbox', () => {
    const { first, rr } = owed()
    expect(inbox.receive('a', 'u-alice', hers({ threadRef: first.threadRef }))).toBe('continued')
    expect(stateOf(rr).state).toBe('closed')
  })

  it('never from someone else: Bob\'s Sent mail in the same conversation id, or a message only claiming her From, moves nothing', () => {
    const { first, rr } = owed()
    expect(inbox.receive('a', 'u-bob', mail({ threadRef: first.threadRef, from: { address: 'bob@acme.example' }, outgoing: true, occurredAt: later }))).toBe('skipped')
    expect(inbox.receive('a', 'u-alice', mail({ threadRef: first.threadRef, from: { address: 'alice@acme.example' }, occurredAt: later }))).toBe('skipped')
    expect(stateOf(rr).state).toBe('preparing')
  })

  it('fails closed: her message before theirs or at the same instant, or a thread read from another member\'s mailbox, leaves it owed', () => {
    const { first, rr } = owed()
    // Not after what came in: it cannot be known to answer it (nothing taken, nothing moved).
    expect(inbox.receive('a', 'u-alice', hers({ threadRef: first.threadRef, occurredAt: '2026-11-02T00:30:00.000Z' }))).toBe('skipped')
    expect(inbox.receive('a', 'u-alice', hers({ threadRef: first.threadRef, occurredAt: first.occurredAt }))).toBe('skipped')
    expect(stateOf(rr).state).toBe('preparing')
    // In the thread by reference but at the same instant: not known to answer — the company's rule (the AI checks).
    inbox.receive('a', 'u-alice', hers({ threadRef: first.threadRef, references: [first.messageId], occurredAt: first.occurredAt }))
    expect(stateOf(rr).state).toBe('checking')

    // A message Bob's mailbox brought (she is in its To): the conversation id is Bob's mailbox's, never hers.
    const viaBob = owed(mail(), 'u-bob')
    expect(interactions().find(r => r.id === viaBob.id)!.personalOwner).toBe('u-alice')
    expect(inbox.receive('a', 'u-alice', hers({ threadRef: viaBob.first.threadRef }))).toBe('skipped')
    expect(stateOf(viaBob.rr).state).toBe('preparing')
  })

  it('only one she still owes: 返事待ち (waiting on them) is not ended by a further mail of hers', () => {
    const { first, rr } = owed()
    handle().records.writeState({ recordId: rr, state: 'waiting_reply', fields: JSON.stringify(fieldsOf(rr)), version: stateOf(rr).version + 1, updatedAt: TS }, stateOf(rr).version)
    inbox.receive('a', 'u-alice', hers({ threadRef: first.threadRef, references: [first.messageId] }))
    expect(stateOf(rr).state).toBe('waiting_reply')
  })

  it('a reply she sent from ACB\'s card keeps its own way: the AI checks what it says (or 返事を待つ), never closed as seen elsewhere', () => {
    const { first, rr } = owed()
    expect(inbox.receive('a', 'u-alice', { ...hers({ threadRef: first.threadRef, references: [first.messageId] }), sentFromAcb: true })).toBe('continued')
    expect(stateOf(rr).state).toBe('checking')
  })

  it('a colleague\'s reply to her (his Sent mail, she in CC) still follows the company\'s rule: the AI checks it', () => {
    const { first, rr } = owed()
    inbox.receive('a', 'u-bob', mail({ references: [first.messageId], from: { address: 'bob@acme.example' }, to: [{ address: 'tanaka@client.example' }], cc: [{ address: 'alice@acme.example' }], outgoing: true, occurredAt: later }))
    expect(stateOf(rr).state).toBe('checking')
  })

  it('a reply sent from the card whose connector copy comes first (ACB\'s send still in flight) is ACB\'s: the AI checks it', () => {
    const { first, rr } = owed()
    const h = handle()
    h.outbound.insertMail({ messageId: 'outbound_message-0001', authorId: 'u-alice', fromEmail: 'alice@acme.example', meetingId: null, bundleId: null, createdAt: TS, finishedAt: null, bodyDeletedAt: null })
    conn.prepare("INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES ('a', 'outbound_message-0001', 'sending', ?, 1, ?)").run(JSON.stringify({ channel: 'email' }), TS)
    h.outbound.startSend({ id: 'send-1', messageId: 'outbound_message-0001', version: 1, hash: `sha256:${'0'.repeat(64)}`, by: 'u-alice', startedAt: '2026-11-02T01:29:00.000Z', outcome: 'sending', reason: null, providerMessageId: null, finishedAt: null })
    // Her Sent label lists it (a Gmail pointer) before ACB's own report: not known to be from outside ACB.
    inbox.receive('a', 'u-alice', hers({ threadRef: first.threadRef, references: [first.messageId], sourceRef: 'gmail:abc123' }))
    expect(stateOf(rr).state).toBe('checking')
    // ACB's own Message-ID is ACB's whatever the sends say.
    const other = owed()
    inbox.receive('a', 'u-alice', hers({ threadRef: other.first.threadRef, references: [other.first.messageId], messageId: '<acb.x1@acme.example>' }))
    expect(stateOf(other.rr).state).toBe('checking')
  })

  it('not her answer: an automatic reply, a mail that did not go to the sender, or references naming two 来た連絡 end nothing', () => {
    // An automatic message of hers, a mail not to the sender, another conversation of her mailbox: no reply of hers at
    // all (owner decision 2026-12-16, `isReplyOfOurs`) — nothing moves.
    const a = owed()
    inbox.receive('a', 'u-alice', hers({ threadRef: a.first.threadRef, references: [a.first.messageId], automated: true }))
    expect(stateOf(a.rr).state).toBe('preparing')
    // A mail that did not go to the sender is no reply of hers at all (owner decision 2026-12-16): nothing moves.
    const b = owed()
    inbox.receive('a', 'u-alice', hers({ threadRef: b.first.threadRef, references: [b.first.messageId], to: [{ address: 'bob@acme.example' }] }))
    expect(stateOf(b.rr).state).toBe('preparing')
    // A conversation of her mailbox that is not the record's (its References still name it).
    const c = owed()
    inbox.receive('a', 'u-alice', hers({ threadRef: 'thread-elsewhere', references: [c.first.messageId] }))
    expect(stateOf(c.rr).state).toBe('preparing')
    // Two 来た連絡 named by one reply's References (a thread that split): which one it answers is not sure, even when
    // its conversation id is the first one's.
    const d = owed()
    const e = owed(mail(), 'u-bob')
    inbox.receive('a', 'u-alice', hers({ threadRef: d.first.threadRef, references: [d.first.messageId, e.first.messageId] }))
    expect([stateOf(d.rr).state, stateOf(e.rr).state]).not.toContain('closed')
  })

  it('a reply that arrives late never ends what was given back to her since: her 「やり直す」, an undo, the clock\'s follow-up', async () => {
    const human = { id: 'u-alice', kind: 'human' as const, source: null }
    // Sent at 01:30, seen only at 03:00 — after each of these.
    nowMs = Date.parse('2026-11-02T03:00:00.000Z')
    const a = owed()
    ok(await engine.act(m('u-alice'), human, a.rr, 'replied_elsewhere', { expectedVersion: stateOf(a.rr).version }))
    ok(await engine.act(m('u-alice'), human, a.rr, 'reopen', { expectedVersion: stateOf(a.rr).version }))
    inbox.receive('a', 'u-alice', hers({ threadRef: a.first.threadRef, references: [a.first.messageId] }))
    expect(stateOf(a.rr).state).not.toBe('closed')
    const b = owed()
    ok(await engine.act(m('u-alice'), human, b.rr, 'replied_elsewhere', { expectedVersion: stateOf(b.rr).version }))
    const v = stateOf(b.rr).version
    ok(await engine.undo(m('u-alice'), human, b.rr, { version: v, expectedVersion: v }))
    expect(stateOf(b.rr).state).toBe('preparing')
    inbox.receive('a', 'u-alice', hers({ threadRef: b.first.threadRef, references: [b.first.messageId] }))
    expect(stateOf(b.rr).state).not.toBe('closed')
    const c = owed()
    handle().records.writeState({ recordId: c.rr, state: 'waiting_reply', fields: JSON.stringify(fieldsOf(c.rr)), version: stateOf(c.rr).version + 1, updatedAt: TS }, stateOf(c.rr).version)
    ok(serviceWriter.transition('a', { recordId: c.rr, action: WAIT_OVER_ACTION, expectedVersion: stateOf(c.rr).version, to: 'preparing', actor: { ...CLOCK_ACTOR }, note: '' }))
    inbox.receive('a', 'u-alice', hers({ threadRef: c.first.threadRef, references: [c.first.messageId] }))
    expect(stateOf(c.rr).state).not.toBe('closed')
  })

  it('plainly no answer is never closed by her company\'s 「すぐ終わりにする」 either: an automatic reply, one not to the sender', () => {
    settings({ memberReply: 'close' })
    const a = owed()
    inbox.receive('a', 'u-alice', hers({ threadRef: a.first.threadRef, references: [a.first.messageId], automated: true }))
    expect(stateOf(a.rr).state).toBe('preparing')
    const b = owed()
    inbox.receive('a', 'u-alice', hers({ threadRef: b.first.threadRef, references: [b.first.messageId], to: [{ address: 'bob@acme.example' }] }))
    expect(stateOf(b.rr).state).toBe('preparing')
  })

  it('matched by pointer alone: her answer ends her owed 返事のお願い, and the company\'s 「すぐ終わりにする」 moves nothing else there', () => {
    settings({ memberReply: 'close' })
    const { first, id, rr } = owed()
    const waiting = inbox.awaitOwnMessage({
      companyId: 'a', userId: 'u-alice', interactionId: id, channel: 'email', messageId: '<ours-1@acme.example>', sourceRef: 'gmail:ours1',
      occurredAt: '2026-11-02T00:30:00.000Z', waitUntil: '2026-11-05T09:00', title: 'お見積り', waitingOn: '田中さんからの返事', to: 'tanaka@client.example',
    })
    if (!waiting) throw new Error('no reply request')
    expect(stateOf(waiting).state).toBe('waiting_reply')
    inbox.receive('a', 'u-alice', hers({ threadRef: first.threadRef }))
    expect(stateOf(rr).state).toBe('closed')
    expect(stateOf(waiting).state).toBe('waiting_reply')
  })

  it('a thread where they wrote more than once: who wrote the newest is not kept, so her mail is not known to answer it', () => {
    const { first, rr } = owed()
    inbox.receive('a', 'u-alice', mail({ references: [first.messageId], threadRef: first.threadRef, from: { address: 'suzuki@client.example' }, occurredAt: '2026-11-02T01:10:00.000Z' }))
    inbox.receive('a', 'u-alice', hers({ threadRef: first.threadRef, references: [first.messageId] }))
    expect(stateOf(rr).state).toBe('checking')
  })

  it('a thread pointer search cut at its limit ends nothing, even when one record of hers is left after the checks', () => {
    const { first, rr } = owed()
    // Four more in the same conversation id, routed to her from Bob's mailbox (not hers to match by pointer).
    for (let i = 0; i < 4; i++) inbox.receive('a', 'u-bob', mail({ threadRef: first.threadRef, to: [{ address: 'alice@acme.example' }] }))
    expect(interactions().filter(r => fieldsOf(r.id).thread_ref === first.threadRef)).toHaveLength(5)
    inbox.receive('a', 'u-alice', hers({ threadRef: first.threadRef }))
    expect(stateOf(rr).state).toBe('preparing')
  })

  it('her company\'s 「すぐ終わりにする」 never closes on a pointer alone: a 返事待ち stays, and nothing is kept', () => {
    settings({ memberReply: 'close' })
    const { first, rr } = owed()
    handle().records.writeState({ recordId: rr, state: 'waiting_reply', fields: JSON.stringify(fieldsOf(rr)), version: stateOf(rr).version + 1, updatedAt: TS }, stateOf(rr).version)
    const reply = hers({ threadRef: first.threadRef })
    expect(inbox.receive('a', 'u-alice', reply)).toBe('skipped')
    expect(stateOf(rr).state).toBe('waiting_reply')
    expect(handle().inbox.message('email', reply.messageId)).toBeNull()
  })

  describe('Slack', () => {
    type Sig = Parameters<typeof slackSignalMessage>[0]
    const sig = (over: Partial<Sig>) => slackSignalMessage({
      companyId: 'a', userId: 'u-alice', kind: 'mention', channelId: 'C0SALES', ts: '1793581260.000200', threadTs: '1793581200.000100',
      senderSlackUserId: 'U0BOB', senderName: '二宮', external: false, ...over,
    } as Sig)

    it('a mention inside a thread ACB never saw the start of: her own reply in that thread closes it; another member\'s does not', () => {
      expect(inbox.receive('a', 'u-alice', sig({}))).toBe('created')
      const [row] = interactions()
      const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
      // Bob's own message in the same thread (his Slack grant): not hers.
      expect(inbox.receive('a', 'u-bob', sig({ userId: 'u-bob', kind: 'own', ts: '1793581300.000300', senderSlackUserId: 'U0BOB' }))).toBe('skipped')
      expect(stateOf(rr).state).toBe('preparing')
      // Hers, a minute later in the thread.
      expect(inbox.receive('a', 'u-alice', sig({ kind: 'own', ts: '1793581320.000400', senderSlackUserId: 'U0ALICE' }))).toBe('continued')
      expect(stateOf(rr).state).toBe('closed')
      expect(fieldsOf(rr)).toMatchObject({ replied_by: 'u-alice', trigger_ref: 'slack:C0SALES:1793581320.000400' })
      expect(handle().records.ledger(rr).at(-1)?.note).toBe('チャット（Slack）で返信済み（返信を見たので終わりにしました）')
    })

    // Owner decision 2026-12-16: in a thread of several people, a message of hers to someone else was taken as her reply —
    // the 返事のお願い moved to 確かめ中 and its draft was put away. The one rule (`addressedToSender`) for every path.
    it('her message in the thread that mentions only someone else is no reply: the 返事のお願い, its draft and the thread stay; one naming the sender is', () => {
      // The mention starts the thread (ACB holds its root): her messages there are known to be in it.
      const root = '1793581260.000200'
      expect(inbox.receive('a', 'u-alice', sig({ threadTs: null }))).toBe('created')
      const [row] = interactions()
      const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
      nowMs -= 30 * 60_000
      const draft = serviceWriter.create('a', {
        type: 'outbound_message', title: 'Re', personalOwner: 'u-alice', fields: { assignee: 'u-alice', requested_by: 'u-alice', channel: 'slack' },
        links: { interaction: [row.id] }, actor: AI('u-alice'), note: '', quiet: true,
      })
      if (!draft.ok) throw new Error(draft.reason)
      nowMs += 30 * 60_000
      handle().outbound.insertMail({ messageId: draft.record.id, authorId: 'u-alice', fromEmail: 'alice@acme.example', meetingId: null, bundleId: null, createdAt: TS, finishedAt: null, bodyDeletedAt: null })
      const toCarol = sig({ kind: 'own', threadTs: root, ts: '1793581320.000400', senderSlackUserId: 'U0ALICE', mentions: ['U0CAROL'] })
      inbox.receive('a', 'u-alice', toCarol)
      expect(stateOf(rr).state).toBe('preparing')
      expect(stateOf(draft.record.id).state).toBe('draft')
      expect(handle().inbox.message('chat', toCarol.messageId)).toBeNull()
      // A broadcast or a user group is not the sender either.
      inbox.receive('a', 'u-alice', sig({ kind: 'own', threadTs: root, ts: '1793581330.000500', senderSlackUserId: 'U0ALICE', mentions: ['!here'] }))
      expect(stateOf(rr).state).toBe('preparing')
      // Naming the sender (and someone else): her reply.
      inbox.receive('a', 'u-alice', sig({ kind: 'own', threadTs: root, ts: '1793581340.000600', senderSlackUserId: 'U0ALICE', mentions: ['U0CAROL', 'U0BOB'] }))
      expect(stateOf(rr).state).toBe('closed')
      expect(stateOf(draft.record.id).state).toBe('discarded')
    })

    it('a message not judged yet: hers to someone else leaves it for the AI; one right after theirs with no mention, or in a DM, answers it', () => {
      // The mention starts the thread (ACB holds its root): her messages there are known to be in it.
      const root = '1793581260.000200'
      inbox.receive('a', 'u-alice', sig({ threadTs: null }))
      const [row] = interactions()
      inbox.receive('a', 'u-alice', sig({ kind: 'own', threadTs: root, ts: '1793581320.000400', senderSlackUserId: 'U0ALICE', mentions: ['U0CAROL'] }))
      expect(stateOf(row.id).state).toBe('received')
      inbox.receive('a', 'u-alice', sig({ kind: 'own', threadTs: root, ts: '1793581330.000500', senderSlackUserId: 'U0ALICE' }))
      expect(stateOf(row.id).state).toBe('handled')
      // A DM: whatever she writes there is to the other side, mentions or not.
      inbox.receive('a', 'u-alice', sig({ kind: 'dm', channelId: 'D0BOB', threadTs: null, ts: '1793581400.000100' }))
      const dm = interactions().find(r => r.id !== row.id)!
      inbox.receive('a', 'u-alice', sig({ kind: 'own', channelId: 'D0BOB', threadTs: null, ts: '1793581410.000200', senderSlackUserId: 'U0ALICE', mentions: ['U0CAROL'] }))
      expect(stateOf(dm.id).state).toBe('handled')
    })

    it('two cards of hers in one thread whose root never came in (the first was over when the second came): her reply there closes neither (not sure which)', () => {
      inbox.receive('a', 'u-alice', sig({}))
      const [first] = interactions()
      ok(inbox.judge(m('u-alice'), AI('u-alice'), first.id, { expectedVersion: 1, outcome: 'no_reply', reason: '返事は要らない' }))
      // Over (対応済み, nothing open): the next mention is a card of its own, not joined to it (thread-tidy.ts).
      expect(inbox.receive('a', 'u-alice', sig({ ts: '1793581270.000300', senderSlackUserId: 'U0CAROL' }))).toBe('created')
      const second = interactions().find(r => r.id !== first.id)!
      const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), second.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
      expect(inbox.receive('a', 'u-alice', sig({ kind: 'own', ts: '1793581320.000400', senderSlackUserId: 'U0ALICE' }))).toBe('skipped')
      expect(stateOf(rr).state).toBe('preparing')
    })

    it('a card reply in flight in that channel (Slack\'s event before ACB\'s own report) is ACB\'s: the AI checks it', () => {
      inbox.receive('a', 'u-alice', sig({}))
      const [row] = interactions()
      const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
      const h = handle()
      h.outbound.insertMail({ messageId: 'outbound_message-0002', authorId: 'u-alice', fromEmail: 'alice@acme.example', meetingId: null, bundleId: null, createdAt: TS, finishedAt: null, bodyDeletedAt: null })
      conn.prepare("INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES ('a', 'outbound_message-0002', 'sending', ?, 1, ?)").run(JSON.stringify({ channel: 'slack', slack_thread: 'C0SALES:1793581200.000100' }), TS)
      h.outbound.startSend({ id: 'send-2', messageId: 'outbound_message-0002', version: 1, hash: `sha256:${'0'.repeat(64)}`, by: 'u-alice', startedAt: '2026-11-02T01:01:30.000Z', outcome: 'sending', reason: null, providerMessageId: null, finishedAt: null })
      inbox.receive('a', 'u-alice', sig({ kind: 'own', ts: '1793581320.000400', senderSlackUserId: 'U0ALICE' }))
      expect(stateOf(rr).state).not.toBe('closed')
    })

    // Codex review 2026-12-16: a card reply that mentions only a colleague, whose Slack event comes before ACB's own
    // report, was taken as an aside — the colleague's mention then took its id and the report came as a duplicate.
    it('a card reply in flight that mentions only a colleague is still the card\'s reply: the AI checks it, the old draft goes', () => {
      const root = '1793581260.000200'
      inbox.receive('a', 'u-alice', sig({ threadTs: null }))
      const [row] = interactions()
      const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
      const h = handle()
      h.outbound.insertMail({ messageId: 'outbound_message-0003', authorId: 'u-alice', fromEmail: 'alice@acme.example', meetingId: null, bundleId: null, createdAt: TS, finishedAt: null, bodyDeletedAt: null })
      conn.prepare("INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES ('a', 'outbound_message-0003', 'sending', ?, 1, ?)").run(JSON.stringify({ channel: 'slack', slack_thread: `C0SALES:${root}` }), TS)
      h.outbound.startSend({ id: 'send-3', messageId: 'outbound_message-0003', version: 1, hash: `sha256:${'0'.repeat(64)}`, by: 'u-alice', startedAt: '2026-11-02T01:01:30.000Z', outcome: 'sending', reason: null, providerMessageId: null, finishedAt: null })
      inbox.receive('a', 'u-alice', sig({ kind: 'own', threadTs: root, ts: '1793581320.000400', senderSlackUserId: 'U0ALICE', mentions: ['U0CAROL'] }))
      expect(stateOf(rr).state).toBe('checking')
    })

    it('her reply that also mentions Bob: it closes hers, and Bob still gets his mention', () => {
      inbox.receive('a', 'u-alice', sig({}))
      const [row] = interactions()
      const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
      // Slack lists the sender's own signal first, then the mentions of the same message.
      expect(inbox.receive('a', 'u-alice', sig({ kind: 'own', ts: '1793581320.000400', senderSlackUserId: 'U0ALICE' }))).toBe('continued')
      expect(stateOf(rr).state).toBe('closed')
      expect(inbox.receive('a', 'u-bob', sig({ userId: 'u-bob', kind: 'mention', ts: '1793581320.000400', senderSlackUserId: 'U0ALICE' }))).toBe('created')
    })

    it('a DM answered with a plain message (no thread) within 3 days closes it', () => {
      const dm = (over: Partial<Sig>) => sig({ kind: 'dm', channelId: 'D0AB', ts: '1793581200.000100', threadTs: null, ...over })
      inbox.receive('a', 'u-alice', dm({}))
      const [row] = interactions()
      const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
      expect(inbox.receive('a', 'u-alice', dm({ kind: 'own', ts: '1793584800.000100', senderSlackUserId: 'U0ALICE' }))).toBe('continued')
      expect(stateOf(rr).state).toBe('closed')
    })
  })
})

describe('「AI が済ませたもの」 over the real inbox', () => {
  const person = (u: string) => ({ id: u, kind: 'human' as const, source: null })
  const aiDone = (userId: string) => createDecideListService({
    askedMeetings: () => new Set(), companyData: source, concerned: concernedOver(source), clock: { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs },
    actsFor: () => [], typeOff: (co, type) => inboxOff.has(co) && type === 'interaction',
  }).aiDone(m(userId))
  const idOf = (subject: string) => interactions().find(r => r.id && handle().records.byIds([r.id])[0].title === subject)!.id
  const judge = (id: string, outcome: string, extra: Record<string, unknown> = {}) =>
    ok(inbox.judge(m('u-alice'), AI('u-alice'), id, { expectedVersion: stateOf(id).version, outcome, reason: 'わけ', ...extra }))

  it('lists the bulk, automatic, set aside and no-reply ones, newest first; never what she or work made from it closed', async () => {
    inbox.receive('a', 'u-alice', mail({ subject: 'メルマガ', bulk: true }))
    nowMs += 60_000
    inbox.receive('a', 'u-alice', mail({ subject: '自動', automated: true }))
    for (const s of ['宣伝', 'お礼', '依頼', '見積', '自分で外す', 'もう返した']) inbox.receive('a', 'u-alice', mail({ subject: s }))
    inbox.receive('a', 'u-bob', mail({ subject: 'ボブあて', to: [{ address: 'bob@acme.example' }] }))
    nowMs += 60_000
    judge(idOf('宣伝'), 'set_aside')
    nowMs += 60_000
    judge(idOf('お礼'), 'no_reply')
    judge(idOf('依頼'), 'reply')
    const task = engine.create(m('u-alice'), { id: 'u-alice', kind: 'ai', source: 'claude-code', conversationId: 'conv-1' },
      { type: 'task', title: '見積を作る', personal: true, fields: { assignee: 'u-alice' }, links: { interaction: [idOf('見積')] } })
    if (!task.ok) throw new Error('task not made')
    judge(idOf('見積'), 'task', { taskId: task.value.record.id })
    judge(idOf('自分で外す'), 'unsure')
    ok(await engine.act(m('u-alice'), person('u-alice'), idOf('自分で外す'), 'drop', { expectedVersion: stateOf(idOf('自分で外す')).version }))
    // Her own reply already in the thread when the AI judged (`alreadyReplied`): she dealt with it, not the AI.
    handle().inbox.insertMessage({
      channel: 'email', messageId: '<own-reply@acme.example>', interactionId: idOf('もう返した'), direction: 'out',
      occurredAt: new Date(nowMs).toISOString(), seenAt: new Date(nowMs).toISOString(), sourceRef: null, reporterId: 'u-alice',
    })
    expect(judge(idOf('もう返した'), 'reply')).toMatchObject({ state: 'handled', replyRequestId: null })

    const a = aiDone('u-alice')
    expect(a.items.map(i => [i.title, i.why, i.putBack ?? null])).toEqual([
      ['お礼', 'no_reply', 'needs_reply'], ['宣伝', 'set_aside', 'take_up'], ['自動', 'automated', 'take_up'], ['メルマガ', 'bulk', 'take_up'],
    ])
    expect(a).toMatchObject({ available: true, total: 4, days: 7 })
    // Her own messages are hers alone: owner, admin and Bob see none of them.
    for (const u of ['u-owner', 'u-admin', 'u-bob']) expect(aiDone(u).items.map(i => i.title)).not.toContain('お礼')
    // Older than the window: gone.
    nowMs += 8 * 24 * 60 * 60 * 1000
    expect(aiDone('u-alice').total).toBe(0)
  })

  it('「決めることに戻す」 is her 「やることにする」 at the listed version: it leaves the list and the AI may not set it aside again', async () => {
    inbox.receive('a', 'u-alice', mail({ subject: '総務のお知らせ' }))
    const id = idOf('総務のお知らせ')
    judge(id, 'set_aside')
    const [item] = aiDone('u-alice').items
    expect(item).toMatchObject({ recordId: id, why: 'set_aside', putBack: 'take_up' })
    ok(await engine.act(m('u-alice'), person('u-alice'), id, item.putBack!, { expectedVersion: item.version }))
    expect(aiDone('u-alice').items).toEqual([])
    const again = inbox.judge(m('u-alice'), AI('u-alice'), id, { expectedVersion: stateOf(id).version, outcome: 'set_aside', reason: 'メルマガ' })
    expect(again).toMatchObject({ ok: false, body: { code: 'PERSON_DECIDED' } })
  })

  it('one whose original is gone is listed; put back, it goes to her (確認待ち) and is never taken out again', async () => {
    inbox.receive('a', 'u-alice', mail({ subject: '消された連絡' }))
    const id = idOf('消された連絡')
    const gone = { recordId: id, step: 'inbox-triage', state: 'retry_later' }
    unreadable.set(id, 'not-found')
    expect(await inbox.afterFailedTriage(m('u-alice'), gone)).toBe(true)
    const [item] = aiDone('u-alice').items
    expect(item).toMatchObject({ recordId: id, why: 'source_gone', putBack: 'take_up' })
    ok(await engine.act(m('u-alice'), person('u-alice'), id, item.putBack!, { expectedVersion: item.version }))
    expect(await inbox.afterFailedTriage(m('u-alice'), gone)).toBe(true)
    expect(stateOf(id).state).toBe('unsure')
    expect(handle().records.ledger(id).at(-1)).toMatchObject({ note: SOURCE_GONE_NOTE })
    expect(aiDone('u-alice').items).toEqual([])
  })

  it('the inbox turned off: not available', () => {
    inbox.receive('a', 'u-alice', mail({ bulk: true }))
    inboxOff.add('a')
    expect(aiDone('u-alice')).toMatchObject({ available: false, items: [], total: 0 })
  })
})

// 「返事が要る」 (inbox.md "返事が要る", owner decision 2026-12-03): on a message the AI closed as 「返事は要らない」 by itself, the
// member's press makes a 返事のお願い for it (the message is not moved) — only theirs, only after that judgement, only once;
// and the AI drafts it without ever ending it in that first 準備中.
describe('返事が要る', () => {
  const person = (u: string) => ({ id: u, kind: 'human' as const, source: null })
  const aiDone = (userId: string) => createDecideListService({
    askedMeetings: () => new Set(), companyData: source, concerned: concernedOver(source), clock: { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs },
    actsFor: () => [], typeOff: (_co, type) => typesOff.has(type),
  }).aiDone(m(userId))
  const idOf = (subject: string) => interactions().find(r => handle().records.byIds([r.id])[0].title === subject)!.id
  const judge = (id: string, outcome: string, who = 'u-alice', extra: Record<string, unknown> = {}) =>
    ok(inbox.judge(m(who), AI(who), id, { expectedVersion: stateOf(id).version, outcome, reason: 'わけ', ...extra }))
  const press = (id: string, who = 'u-alice', version = stateOf(id).version) => inbox.needsReply(m(who), id, { expectedVersion: version })
  const requestsOf = (id: string) => handle().records.linksTo([id]).filter(l => l.name === 'interaction').map(l => l.sourceId)

  it('makes her 返事のお願い in 準備中, placed like the message, due its 目安, made by her and told to nobody; the message stays', () => {
    inbox.receive('a', 'u-alice', mail({ subject: 'お礼のご連絡', occurredAt: '2026-11-02T01:00:00.000Z' }))
    const id = idOf('お礼のご連絡')
    judge(id, 'no_reply')
    const [item] = aiDone('u-alice').items
    expect(item).toMatchObject({ recordId: id, why: 'no_reply', putBack: 'needs_reply' })
    const before = stateOf(id)
    told = []
    const made = ok(inbox.needsReply(m('u-alice'), id, { expectedVersion: item.version }))
    expect(made).toMatchObject({ interactionId: id, state: 'preparing', version: 1 })
    const rr = made.replyRequestId
    expect(stateOf(rr).state).toBe('preparing')
    expect(handle().records.byIds([rr])[0].personalOwner).toBe('u-alice')
    for (const u of ['u-bob', 'u-owner', 'u-admin']) expect(canRead(u, rr)).toBe(false)
    const guideline = replyTarget('2026-11-02T01:00:00.000Z', defaultTaskSettings().reply, []).date
    expect(fieldsOf(rr)).toMatchObject({ assignee: 'u-alice', next_actor: 'u-alice', due: guideline, guideline_due: guideline })
    expect(handle().records.linksFrom([rr]).filter(l => l.name === 'interaction').map(l => l.targetId)).toEqual([id])
    const [created] = handle().records.ledger(rr)
    expect(created).toMatchObject({ action: 'create', actorId: 'u-alice', actorKind: 'human', note: NEEDS_REPLY_NOTE })
    expect(notices()).toEqual([])
    // The message itself: not moved, its judgement kept.
    expect(stateOf(id)).toEqual(before)
    // Work made from it: no longer something the AI dealt with alone.
    expect(aiDone('u-alice').items).toEqual([])
  })

  it('her 自動で進める off: 対応中 at once (her turn; a create-only state)', () => {
    autoRunOff.add('u-alice')
    inbox.receive('a', 'u-alice', mail({ subject: 'ご案内' }))
    const id = idOf('ご案内')
    judge(id, 'no_reply')
    const made = ok(press(id))
    expect(made.state).toBe('open')
    expect(stateOf(made.replyRequestId).state).toBe('open')
    expect(fieldsOf(made.replyRequestId)).toMatchObject({ next_actor: 'u-alice' })
  })

  it('only 返事が要る may create a 返事のお願い straight in 対応中: another create asking for it is refused', () => {
    inbox.receive('a', 'u-alice', mail({ subject: 'ほかの作り方' }))
    const id = idOf('ほかの作り方')
    const input = {
      type: 'reply_request', title: 'ほかの作り方', personalOwner: 'u-alice', fields: { assignee: 'u-alice' }, links: { interaction: [id] },
      actor: { id: 'u-alice', kind: 'human' as const, source: null }, state: 'open', quiet: true,
    }
    expect(serviceWriter.create('a', input)).toMatchObject({ ok: false, reason: 'transition-not-allowed' })
    expect(requestsOf(id)).toEqual([])
    expect(serviceWriter.create('a', { ...input, createOnlyState: true })).toMatchObject({ ok: true })
  })

  it('only once: a second press, or one after she took it back, answers ALREADY_MADE with the one she reads', async () => {
    inbox.receive('a', 'u-alice', mail({ subject: '二度押し' }))
    const id = idOf('二度押し')
    judge(id, 'no_reply')
    const made = ok(press(id))
    expect(press(id)).toMatchObject({ ok: false, body: { code: 'ALREADY_MADE', replyRequestId: made.replyRequestId } })
    // ［取り消す］: her 返事をしない at the version the press answered.
    ok(await engine.act(m('u-alice'), person('u-alice'), made.replyRequestId, 'drop', { expectedVersion: made.version, note: '返事が要るを取り消しました' }))
    expect(stateOf(made.replyRequestId).state).toBe('dropped')
    expect(press(id)).toMatchObject({ ok: false, body: { code: 'ALREADY_MADE', replyRequestId: made.replyRequestId } })
    expect(requestsOf(id)).toEqual([made.replyRequestId])
  })

  it('nobody else: another member, the owner, an admin get the missing answer; a department reader not its assignee is refused', () => {
    inbox.receive('a', 'u-alice', mail({ subject: '本人だけ' }))
    const id = idOf('本人だけ')
    judge(id, 'no_reply')
    const missing = inbox.needsReply(m('u-bob'), 'interaction-0000000000000000', { expectedVersion: 1 })
    expect(missing).toMatchObject({ ok: false, body: { code: 'RECORD_NOT_FOUND' } })
    for (const u of ['u-bob', 'u-owner', 'u-admin']) expect(press(id, u)).toEqual(missing)
    // A department's message Bob took: Alice reads it (営業部) but it is not hers.
    settings({ sharedAddresses: [{ address: 'info@acme.example', folder: '営業部' }] })
    inbox.receive('a', 'u-alice', mail({ subject: '部署あて', to: [{ address: 'info@acme.example' }] }))
    const dept = idOf('部署あて')
    ok(inbox.claim(m('u-bob'), dept, { expectedVersion: 1 }))
    judge(dept, 'no_reply', 'u-bob')
    expect(press(dept, 'u-alice')).toMatchObject({ ok: false, body: { code: 'NOT_AI_NO_REPLY' } })
    expect(press(dept, 'u-carol')).toEqual(missing)
    // Bob's own: made in the department's place (Carol, who cannot read 営業部, cannot read it either).
    const made = ok(press(dept, 'u-bob'))
    const row = handle().records.byIds([made.replyRequestId])[0]
    expect([row.folder, row.personalOwner]).toEqual(['営業部', null])
    expect(canRead('u-carol', made.replyRequestId)).toBe(false)
    expect(requestsOf(id)).toEqual([])
  })

  it('only after the AI\'s own 「返事は要らない」: never a task / reply judgement, a set-aside one, a thread we answered, a stale version', () => {
    for (const s of ['タスク', '返事', '外した', '返信済み', '古い版']) inbox.receive('a', 'u-alice', mail({ subject: s }))
    const task = engine.create(m('u-alice'), { id: 'u-alice', kind: 'ai', source: 'claude-code', conversationId: 'conv-1' },
      { type: 'task', title: '見積を作る', personal: true, fields: { assignee: 'u-alice' }, links: { interaction: [idOf('タスク')] } })
    if (!task.ok) throw new Error('task not made')
    judge(idOf('タスク'), 'task', 'u-alice', { taskId: task.value.record.id })
    expect(press(idOf('タスク'))).toMatchObject({ ok: false, body: { code: 'ALREADY_MADE' } })
    judge(idOf('返事'), 'reply')
    expect(press(idOf('返事'))).toMatchObject({ ok: false, body: { code: 'ALREADY_MADE' } })
    judge(idOf('外した'), 'set_aside')
    expect(press(idOf('外した'))).toMatchObject({ ok: false, body: { code: 'NOT_AI_NO_REPLY' } })
    // Our reply reached the thread after the list was read (the message's version does not move): seen at the press.
    const answered = idOf('返信済み')
    judge(answered, 'no_reply')
    const listed = stateOf(answered).version
    handle().inbox.insertMessage({
      channel: 'email', messageId: '<our-reply@acme.example>', interactionId: answered, direction: 'out',
      occurredAt: new Date(nowMs).toISOString(), seenAt: new Date(nowMs).toISOString(), sourceRef: null, reporterId: 'u-alice',
    })
    expect(stateOf(answered).version).toBe(listed)
    expect(press(answered, 'u-alice', listed)).toMatchObject({ ok: false, body: { code: 'NOT_AI_NO_REPLY' } })
    const stale = idOf('古い版')
    judge(stale, 'no_reply')
    expect(press(stale, 'u-alice', stateOf(stale).version - 1)).toMatchObject({ ok: false, body: { code: 'VERSION_CONFLICT', version: stateOf(stale).version } })
    expect(['返信済み', '古い版', '外した'].flatMap(s => requestsOf(idOf(s)))).toEqual([])
  })

  it('work made from it counts as the list counts it: what only someone else reads, or of a feature that is off, changes nothing', () => {
    settings({ sharedAddresses: [{ address: 'info@acme.example', folder: '営業部' }] })
    inbox.receive('a', 'u-alice', mail({ subject: '部署の連絡', to: [{ address: 'info@acme.example' }] }))
    const dept = idOf('部署の連絡')
    ok(inbox.claim(m('u-alice'), dept, { expectedVersion: 1 }))
    const bobs = engine.create(m('u-bob'), person('u-bob'), { type: 'task', title: 'ボブのメモ', personal: true, fields: { assignee: 'u-bob' }, links: { interaction: [dept] } })
    if (!bobs.ok) throw new Error('task not made')
    expect(canRead('u-alice', bobs.value.record.id)).toBe(false)
    judge(dept, 'no_reply')
    // Her list cannot see Bob's task, so it offers the button; the press answers as the list did: made.
    expect(aiDone('u-alice').items.map(i => [i.recordId, i.putBack])).toEqual([[dept, 'needs_reply']])
    const made = ok(press(dept))
    expect(JSON.stringify(made)).not.toContain(bobs.value.record.id)
    // Her own task, with やること turned off for the company: neither the list nor the press counts it.
    inbox.receive('a', 'u-alice', mail({ subject: '機能オフ' }))
    const off = idOf('機能オフ')
    const hers = engine.create(m('u-alice'), person('u-alice'), { type: 'task', title: '自分のメモ', personal: true, fields: { assignee: 'u-alice' }, links: { interaction: [off] } })
    if (!hers.ok) throw new Error('task not made')
    judge(off, 'no_reply')
    expect(aiDone('u-alice').items.map(i => i.recordId)).not.toContain(off)
    expect(press(off)).toMatchObject({ ok: false, body: { code: 'ALREADY_MADE' } })
    typesOff.add('task')
    expect(aiDone('u-alice').items.map(i => [i.recordId, i.putBack])).toContainEqual([off, 'needs_reply'])
    ok(press(off))
  })

  it('a reply draft to the message is no work made from it (only a task or a 返事のお願い is)', () => {
    inbox.receive('a', 'u-alice', mail({ subject: '下書きだけ' }))
    const id = idOf('下書きだけ')
    judge(id, 'no_reply')
    const draft = serviceWriter.create('a', {
      type: 'outbound_message', title: 'Re: 下書きだけ', personalOwner: 'u-alice', fields: { assignee: 'u-alice', requested_by: 'u-alice', channel: 'email' },
      links: { interaction: [id] }, actor: { id: 'u-alice', kind: 'ai', source: 'claude-code', conversationId: 'conv-1', runId: null }, note: '', quiet: true,
    })
    if (!draft.ok) throw new Error(draft.reason)
    expect(aiDone('u-alice').items.map(i => i.recordId)).toContain(id)
    ok(press(id))
  })

  it('a message she closed herself (済んだ) is not the AI\'s doing', async () => {
    inbox.receive('a', 'u-alice', mail({ subject: '自分で' }))
    const own = idOf('自分で')
    judge(own, 'unsure')
    ok(await engine.act(m('u-alice'), person('u-alice'), own, 'settle', { expectedVersion: stateOf(own).version }))
    expect(stateOf(own).state).toBe('handled')
    expect(press(own)).toMatchObject({ ok: false, body: { code: 'NOT_AI_NO_REPLY' } })
  })

  it('the AI drafts it but never ends it in that first 準備中; after her reply (確かめ中) it may, as for any 返事のお願い', async () => {
    const first = mail({ subject: '要る' })
    inbox.receive('a', 'u-alice', first)
    const id = idOf('要る')
    judge(id, 'no_reply')
    const rr = ok(press(id)).replyRequestId
    const end = () => engine.act(m('u-alice'), AI('u-alice'), rr, 'ai_close', { expectedVersion: stateOf(rr).version, args: { close_reason: '要らない' } })
    expect(await end()).toMatchObject({ ok: false, body: { code: 'ACTION_NOT_ALLOWED_IN_STATE' } })
    expect(stateOf(rr).state).toBe('preparing')
    // Her own reply in the thread: the AI checks it against the end condition, and may end it now.
    inbox.receive('a', 'u-alice', mail({ references: [first.messageId], threadRef: null, from: { address: 'alice@acme.example' }, to: [{ address: 'tanaka@client.example' }], outgoing: true }))
    expect(stateOf(rr).state).toBe('checking')
    ok(await end())
    expect(stateOf(rr).state).toBe('closed')
    // One the AI's judgement made is unchanged: the AI may end it in 準備中.
    inbox.receive('a', 'u-alice', mail({ subject: 'AI が作った' }))
    const byAi = judge(idOf('AI が作った'), 'reply').replyRequestId!
    ok(await engine.act(m('u-alice'), AI('u-alice'), byAi, 'ai_close', { expectedVersion: stateOf(byAi).version, args: { close_reason: '済んでいた' } }))
  })

  it('the AI may hand it over early in its first 準備中', async () => {
    inbox.receive('a', 'u-alice', mail({ subject: '先に渡す' }))
    const id = idOf('先に渡す')
    judge(id, 'no_reply')
    const rr = ok(press(id)).replyRequestId
    ok(await engine.act(m('u-alice'), AI('u-alice'), rr, 'hand_over', { expectedVersion: 1, note: '下書きは作れませんでした' }))
    expect(stateOf(rr).state).toBe('open')
  })

  it('after the clock\'s 返事の見込み put it back in 準備中 (a nudge), it is any 返事のお願い: the AI may end it', async () => {
    inbox.receive('a', 'u-alice', mail({ subject: '待つ' }))
    const id = idOf('待つ')
    judge(id, 'no_reply')
    const rr = ok(press(id)).replyRequestId
    ok(await engine.act(m('u-alice'), person('u-alice'), rr, 'take_over', { expectedVersion: stateOf(rr).version }))
    ok(await engine.act(m('u-alice'), person('u-alice'), rr, 'await_reply', { expectedVersion: stateOf(rr).version, args: { waiting_on: '田中さんの返事' } }))
    ok(await engine.act(m('u-alice'), person('u-alice'), rr, 'set_wait_until', { expectedVersion: stateOf(rr).version, args: { wait_until: '2026-11-05' } }))
    nowMs = Date.parse('2026-11-06T00:01:00.000Z')
    await createServerClock({
      companyIds: () => ['a'], companyData: source, clock: { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs }, writer: serviceWriter,
      notifications: { sweep: () => 0 }, autoRunFor: () => true, timeZoneOf: () => 'Asia/Tokyo', yieldNow: async () => {}, log: () => {},
    }).runOnce()
    expect(stateOf(rr).state).toBe('preparing')
    ok(await engine.act(m('u-alice'), AI('u-alice'), rr, 'ai_close', { expectedVersion: stateOf(rr).version, args: { close_reason: '返事が来ていた' } }))
  })
})
