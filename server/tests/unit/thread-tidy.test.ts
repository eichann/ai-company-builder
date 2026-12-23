/**
 * One flow, one card (inbox.md "One flow, one card", owner decision 2026-12-16): services/mail/inbox.ts and the contact's view
 * (services/mail/contact-threads.ts) over the real SQLite handle and the service writer; the rule itself is
 * shared/core/thread-tidy.ts (tested at the end).
 *
 * Guards:
 * - a newer message of the other side in the same Slack thread, Slack DM or mail conversation joins her own card that is
 *   still in front of her (no second card; both messages kept, the ledger says so) — never another member's card, a card
 *   read from someone else's mailbox, a department's, one that is over, nor a message the routing does not give her;
 * - reply drafts out of date in the flow (her reply there, or a newer message of theirs than the one drafted for) are put
 *   away and restorable by their author alone; a draft a person touched is kept and marked 「古いかも」; a message not
 *   newer than the draft's, and anything with a send started, are left alone;
 * - the contact's view shows the mark and the put-away drafts (her own only).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createRecordEngine, createServiceRecordWriter, type ServiceActor } from '../../src/services/record-engine'
import { createIdentityService } from '../../src/services/identities'
import { createInboxService, NOT_TIDIED, type InboxService } from '../../src/services/mail/inbox'
import { createContactThreads, type ContactThreads } from '../../src/services/mail/contact-threads'
import { slackSignalMessage } from '../../src/composition/inbox'
import type { Member } from '../../src/services/access'
import { defaultTaskSettings } from '../../../shared/core/task-settings'
import { draftFate, draftOfContact, flowKeyOfMessage, flowKeyOfRecord, foldTarget, markedStale, targetOf, type FoldCandidate } from '../../../shared/core/thread-tidy'
import type { IncomingMessage } from '../../../shared/types/inbox'
import { concernedOver } from '../helpers/concerned'

const TS = '2026-11-02T00:00:00.000Z'
const ROLES: Record<string, string> = { 'u-owner': 'owner', 'u-admin': 'admin' }
const EMAILS: Record<string, string> = {
  'u-owner': 'boss@acme.example', 'u-admin': 'admin@acme.example', 'u-alice': 'alice@acme.example', 'u-bob': 'bob@acme.example',
}
const MEMBERS = Object.keys(EMAILS)

let conn: Database.Database
let source: CompanyDataSource
let inbox: InboxService
let contacts: ContactThreads
let writer: ReturnType<typeof createServiceRecordWriter>
let nowMs = 0
let n = 0

const m = (userId: string, co = 'a'): Member => ({ companyId: co, userId, role: ROLES[userId] ?? 'member' })
const AI = (userId: string): ServiceActor => ({ id: userId, kind: 'ai', source: 'claude-code', conversationId: 'conv-1', runId: null })
const handle = (co = 'a') => source.forCompany(co)
const interactions = () => handle().records.candidates({ types: ['interaction'] }, 100)
const stateOf = (id: string) => handle().records.states([id])[0]
const ledger = (id: string) => handle().records.ledger(id)
const at = (minute: number) => new Date(Date.parse('2026-11-02T01:00:00.000Z') + minute * 60_000).toISOString()
/** The clock moves to `minute` past 01:00. */
const tick = (minute: number) => { nowMs = Date.parse(at(minute)) }

function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}

function company(id: string) {
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, id, 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '', 'company', ?)").run(`${id}-root`, id, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'everyone', NULL, 1, 1, ?)").run(`${id}-root-r`, `${id}-root`, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '営業部', 'folder', ?)").run(`${id}-sales`, id, TS)
  const records = source.forCompany(id).records
  records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records, TS)
}

/** A mail from Tanaka to Alice in Gmail conversation `thread`, at `minute` past 01:00. */
function mail(thread: string, minute: number, over: Partial<IncomingMessage> = {}): IncomingMessage {
  const k = ++n
  return {
    channel: 'email', messageId: `<m${k}@client.example>`, sourceRef: `gmail:m${k}`, threadRef: `gmail:${thread}`,
    occurredAt: at(minute), subject: `お見積りのお願い ${k}`,
    from: { address: 'tanaka@client.example', name: '田中' }, to: [{ address: 'alice@acme.example' }], cc: [], ...over,
  }
}

type Sig = Parameters<typeof slackSignalMessage>[0]
/** Slack: a DM to Alice (no thread), or a mention of her inside a thread whose root never came in. */
const dm = (ts: string, over: Partial<Sig> = {}) => slackSignalMessage({
  companyId: 'a', userId: 'u-alice', kind: 'dm', channelId: 'D0TANAKA', ts, threadTs: null, senderSlackUserId: 'U0TANAKA', senderName: '田中', external: true, ...over,
} as Sig)
const mention = (ts: string, over: Partial<Sig> = {}) => slackSignalMessage({
  companyId: 'a', userId: 'u-alice', kind: 'mention', channelId: 'C0SALES', ts, threadTs: '1793581200.000100', senderSlackUserId: 'U0BOB', senderName: '二宮', external: false, ...over,
} as Sig)
/** Slack ts for `minute` past 01:00 on 2026-11-02 (the inbox's time of a chat message is its ts). */
const ts = (minute: number) => `${Date.parse(at(minute)) / 1000}.000100`

/** A reply draft of the 連絡 (its `interaction` link), made by `actor` now; the mail service's row names its author. */
function draft(interactionId: string, actor: ServiceActor, author = 'u-alice'): string {
  const d = writer.create('a', {
    type: 'outbound_message', title: 'Re: お見積り', personalOwner: author,
    fields: { assignee: author, requested_by: author, channel: 'email' }, links: { interaction: [interactionId] },
    actor, note: '', quiet: true,
  })
  if (!d.ok) throw new Error(d.reason)
  handle().outbound.insertMail({ messageId: d.record.id, authorId: author, fromEmail: EMAILS[author], meetingId: null, bundleId: null, createdAt: TS, finishedAt: null, bodyDeletedAt: null })
  return d.record.id
}

beforeEach(() => {
  n = 0
  tick(0)
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  let id = 0
  const clock = { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs }
  const ids = { newId: () => `id-${++id}`, newToken: () => `${String(++id).padStart(16, '0')}ffffffffffffffff` }
  const roleOf = (_co: string, userId: string) => (MEMBERS.includes(userId) ? ROLES[userId] ?? 'member' : null)
  writer = createServiceRecordWriter({
    companyData: source, transactions: sqliteTransactions(conn), clock, ids,
    isMember: (co, u) => roleOf(co, u) !== null, roleOf, notify: () => {},
  })
  const identities = createIdentityService({ companyData: source, transactions: sqliteTransactions(conn), clock, ids, concerned: concernedOver(source) })
  inbox = createInboxService({
    companyData: source, concerned: concernedOver(source), clock, ids, writer, transactions: sqliteTransactions(conn),
    resolveAddress: (member, address) => identities.resolveAddress(member, address),
    roleOf,
    memberAddresses: () => MEMBERS.map(u => ({ userId: u, email: EMAILS[u] })),
    taskSettings: () => defaultTaskSettings(),
  })
  const engine = createRecordEngine({
    concerned: concernedOver(source), companyData: source, transactions: sqliteTransactions(conn), clock, ids,
    files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
    managedFolders: () => [], isMember: (co, u) => roleOf(co, u) !== null, roleOf, notify: () => {},
    afterAct: (co, change) => inbox.afterAct(co, change),
  })
  contacts = createContactThreads({ companyData: source, engine, concerned: concernedOver(source) })
  company('a')
})

describe('来た連絡: a newer message of the same flow joins her card', () => {
  it('a Slack DM: the second message joins the first card (both kept, the ledger says so); the card reads the newest', () => {
    expect(inbox.receive('a', 'u-alice', dm(ts(0)))).toBe('created')
    expect(inbox.receive('a', 'u-alice', dm(ts(5)))).toBe('continued')
    const [row] = interactions()
    expect(interactions()).toHaveLength(1)
    expect(handle().inbox.messagesOf(row.id).map(x => x.messageId)).toEqual([`D0TANAKA:${ts(0)}`, `D0TANAKA:${ts(5)}`])
    expect(ledger(row.id).at(-1)).toMatchObject({ action: 'flow_joined', actorId: 'acb:inbox', changes: [] })
    // Still the AI's turn to judge, now with both messages.
    expect(stateOf(row.id).state).toBe('received')
  })

  it('a Slack thread whose root never came in: a second mention joins; a mail conversation: a later mail with an unknown In-Reply-To joins', () => {
    inbox.receive('a', 'u-alice', mention(ts(0)))
    expect(inbox.receive('a', 'u-alice', mention(ts(3), { senderSlackUserId: 'U0CAROL' }))).toBe('continued')
    inbox.receive('a', 'u-alice', mail('t1', 0))
    expect(inbox.receive('a', 'u-alice', mail('t1', 10, { references: ['<never-seen@client.example>'] }))).toBe('continued')
    expect(interactions()).toHaveLength(2)
  })

  it('her card with a 返事のお願い still open takes it too; one that is over (対応済み, nothing open) does not', () => {
    inbox.receive('a', 'u-alice', dm(ts(0)))
    const [first] = interactions()
    ok(inbox.judge(m('u-alice'), AI('u-alice'), first.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' }))
    expect(inbox.receive('a', 'u-alice', dm(ts(5)))).toBe('continued')

    inbox.receive('a', 'u-alice', mail('t2', 0))
    const other = interactions().find(r => r.id !== first.id)!
    ok(inbox.judge(m('u-alice'), AI('u-alice'), other.id, { expectedVersion: 1, outcome: 'no_reply', reason: '返事は要らない' }))
    expect(inbox.receive('a', 'u-alice', mail('t2', 10))).toBe('created')
  })

  it('never into another member\'s card, nor one read from another mailbox, nor a department\'s; a channel\'s top-level message stands alone', () => {
    // Bob's own DM with the same person id: his card, his flow.
    inbox.receive('a', 'u-bob', dm(ts(0), { userId: 'u-bob' }))
    expect(inbox.receive('a', 'u-alice', dm(ts(1)))).toBe('created')
    // A mail to Alice first reported by Bob's mailbox (a conversation id is that mailbox's): not joined by her own poll.
    inbox.receive('a', 'u-bob', mail('t3', 0, { cc: [{ address: 'bob@acme.example' }] }))
    expect(inbox.receive('a', 'u-alice', mail('t3', 10))).toBe('created')
    // A department's shared address: never folded (only her own card is).
    ok(inbox.update(m('u-admin'), { sharedAddresses: [{ address: 'info@acme.example', folder: '営業部' }] }))
    inbox.receive('a', 'u-alice', mail('t4', 0, { to: [{ address: 'info@acme.example' }] }))
    expect(inbox.receive('a', 'u-alice', mail('t4', 10, { to: [{ address: 'info@acme.example' }] }))).toBe('created')
    // A channel's top-level messages: no flow.
    inbox.receive('a', 'u-alice', mention(ts(0), { threadTs: null }))
    expect(inbox.receive('a', 'u-alice', mention(ts(2), { threadTs: null }))).toBe('created')
  })
})

describe('返事の下書き: out of date in the flow', () => {
  it('a newer message of theirs: the AI\'s draft is put away (restorable); a draft she wrote is kept and marked 古いかも', () => {
    inbox.receive('a', 'u-alice', mail('t1', 0))
    const [row] = interactions()
    tick(2)
    const ai = draft(row.id, AI('u-alice'))
    const hers = draft(row.id, { id: 'u-alice', kind: 'human', source: null })
    tick(10)
    inbox.receive('a', 'u-alice', mail('t1', 10))
    expect(stateOf(ai).state).toBe('discarded')
    expect(ledger(ai).at(-1)).toMatchObject({ action: 'draft_tidied', actorId: 'acb:inbox', note: '古くなったので片付けました' })
    expect(stateOf(hers).state).toBe('draft')
    expect(ledger(hers).at(-1)).toMatchObject({ action: 'draft_maybe_stale', changes: [] })

    const v = ok(contacts.view(m('u-alice'), row.id))
    expect(v.tidiedDrafts).toEqual([{ id: ai, version: stateOf(ai).version }])
    // ［戻す］: back in 下書き, as her own act; a second press finds nothing to restore.
    const back = ok(inbox.restoreDraft(m('u-alice'), row.id, ai, { expectedVersion: stateOf(ai).version }))
    expect(back).toMatchObject({ draftId: ai, state: 'draft' })
    expect(ledger(ai).at(-1)).toMatchObject({ action: 'draft_tidy_restored', actorId: 'u-alice', actorKind: 'human' })
    const again = inbox.restoreDraft(m('u-alice'), row.id, ai, { expectedVersion: stateOf(ai).version })
    expect(again.ok).toBe(false)
    if (!again.ok) expect(again.body.code).toBe(NOT_TIDIED.code)
    // Restored by her, it is hers now: the next message marks it instead of putting it away.
    tick(20)
    inbox.receive('a', 'u-alice', mail('t1', 20))
    expect(stateOf(ai).state).toBe('draft')
    expect(ok(contacts.view(m('u-alice'), row.id)).tidiedDrafts).toBeUndefined()
  })

  it('her reply in the thread: the AI\'s draft is put away, the one she touched kept (古いかも, shown on the card)', () => {
    inbox.receive('a', 'u-alice', mail('t1', 0))
    const [row] = interactions()
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    tick(2)
    const ai = draft(row.id, AI('u-alice'))
    const hers = draft(row.id, { id: 'u-alice', kind: 'human', source: null })
    tick(5)
    inbox.receive('a', 'u-alice', mail('t1', 5, { from: { address: 'alice@acme.example' }, to: [{ address: 'tanaka@client.example' }], outgoing: true }))
    expect(stateOf(rr).state).toBe('closed')
    expect(stateOf(ai).state).toBe('discarded')
    expect(stateOf(hers).state).toBe('draft')
    const shown = ok(contacts.view(m('u-alice'), row.id)).replyRequests[0].drafts
    expect(shown).toEqual([{ id: hers, version: stateOf(hers).version, stale: true }])
  })

  it('left alone: a message not newer than the one drafted for (listed late), and a draft whose send started', () => {
    inbox.receive('a', 'u-alice', mail('t1', 10))
    const [row] = interactions()
    tick(12)
    const ai = draft(row.id, AI('u-alice'))
    const sending = draft(row.id, AI('u-alice'))
    handle().outbound.startSend({ id: 'send-1', messageId: sending, version: 1, hash: `sha256:${'0'.repeat(64)}`, by: 'u-alice', startedAt: at(12), outcome: 'sending', reason: null, providerMessageId: null, finishedAt: null })
    tick(15)
    // Theirs, written at 01:05 but listed only now: older than what the draft answers.
    inbox.receive('a', 'u-alice', mail('t1', 5))
    expect(stateOf(ai).state).toBe('draft')
    tick(30)
    inbox.receive('a', 'u-alice', mail('t1', 30))
    expect(stateOf(ai).state).toBe('discarded')
    expect(stateOf(sending).state).toBe('draft')
    expect(ledger(sending).map(e => e.action)).not.toContain('draft_tidied')
  })

  it('［戻す］ is the author\'s alone, of this 連絡: anyone else, another 連絡 or a missing draft get the same 404', () => {
    inbox.receive('a', 'u-alice', mail('t1', 0))
    inbox.receive('a', 'u-alice', mail('t9', 0))
    const [row, other] = interactions()
    tick(2)
    const ai = draft(row.id, AI('u-alice'))
    tick(10)
    inbox.receive('a', 'u-alice', mail('t1', 10))
    expect(stateOf(ai).state).toBe('discarded')
    const missing = inbox.restoreDraft(m('u-alice'), row.id, 'outbound_message-0000000000000000', { expectedVersion: 1 })
    expect(missing.ok).toBe(false)
    for (const [who, contact] of [['u-bob', row.id], ['u-owner', row.id], ['u-alice', other.id]] as const) {
      expect(inbox.restoreDraft(m(who), contact, ai, { expectedVersion: stateOf(ai).version })).toEqual(missing)
    }
    expect(stateOf(ai).state).toBe('discarded')
    // One she can read but did not write (another member's mail): not hers to bring back.
    const notHers = writer.create('a', {
      type: 'outbound_message', title: 'Re: お見積り', personalOwner: 'u-alice',
      fields: { assignee: 'u-alice', requested_by: 'u-alice', channel: 'email' }, links: { interaction: [row.id] },
      actor: AI('u-alice'), note: '', quiet: true,
    })
    if (!notHers.ok) throw new Error(notHers.reason)
    handle().outbound.insertMail({ messageId: notHers.record.id, authorId: 'u-bob', fromEmail: EMAILS['u-bob'], meetingId: null, bundleId: null, createdAt: TS, finishedAt: null, bodyDeletedAt: null })
    tick(20)
    inbox.receive('a', 'u-alice', mail('t1', 20))
    expect(stateOf(notHers.record.id).state).toBe('discarded')
    expect(inbox.restoreDraft(m('u-alice'), row.id, notHers.record.id, { expectedVersion: stateOf(notHers.record.id).version })).toEqual(missing)
    // A stale version: nothing written.
    const stale = inbox.restoreDraft(m('u-alice'), row.id, ai, { expectedVersion: stateOf(ai).version - 1 })
    expect(stale.ok).toBe(false)
    if (!stale.ok) expect(stale.body.code).toBe('VERSION_CONFLICT')
  })
})

describe('Codex review: never a draft she still needs', () => {
  it('a nudge she edited is kept (古いかも) when their reply comes; one being sent is left alone', () => {
    inbox.receive('a', 'u-alice', mail('t1', 0))
    const [row] = interactions()
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    tick(2)
    const hers = draft(row.id, { id: 'u-alice', kind: 'human', source: null })
    const sending = draft(row.id, AI('u-alice'))
    handle().records.replaceLinks(rr, [...handle().records.linksFrom([rr]),
      { sourceId: rr, name: 'prepared', position: 8, targetId: hers, targetPath: null },
      { sourceId: rr, name: 'prepared', position: 9, targetId: sending, targetPath: null }])
    handle().outbound.startSend({ id: 'send-1', messageId: sending, version: 1, hash: `sha256:${'0'.repeat(64)}`, by: 'u-alice', startedAt: at(2), outcome: 'sending', reason: null, providerMessageId: null, finishedAt: null })
    // Into 返事待ち, then the clock's wait over (a nudge), then their reply.
    const v = stateOf(rr).version
    handle().records.writeState({ recordId: rr, state: 'waiting_reply', fields: stateOf(rr).fields, version: v + 1, updatedAt: at(3) }, v)
    const over = writer.transition('a', { recordId: rr, action: 'wait_over', expectedVersion: v + 1, to: 'preparing', actor: { id: 'acb:clock', kind: 'external', source: null }, quiet: true })
    if (!over.ok) throw new Error(over.reason)
    tick(30)
    inbox.receive('a', 'u-alice', mail('t1', 30))
    expect(stateOf(hers).state).toBe('draft')
    expect(ledger(hers).at(-1)?.action).toBe('draft_maybe_stale')
    expect(stateOf(sending).state).toBe('draft')
    expect(ledger(sending).map(e => e.action)).not.toContain('draft_tidied')
  })

  it('a colleague\'s reply in her thread (sent to her too) leaves her drafts alone; only her own reply after the draft counts', () => {
    inbox.receive('a', 'u-alice', mail('t1', 0))
    const [row] = interactions()
    tick(2)
    const ai = draft(row.id, AI('u-alice'))
    tick(5)
    const bobs = mail('t1', 5, { from: { address: 'bob@acme.example' }, to: [{ address: 'tanaka@client.example' }], cc: [{ address: 'alice@acme.example' }], outgoing: true })
    inbox.receive('a', 'u-bob', bobs)
    expect(stateOf(ai).state).toBe('draft')
    // Hers, but written before the draft (listed late): not a reason either.
    inbox.receive('a', 'u-alice', mail('t1', 1, { from: { address: 'alice@acme.example' }, to: [{ address: 'tanaka@client.example' }], outgoing: true }))
    expect(stateOf(ai).state).toBe('draft')
  })

  it('her mail her own mailbox puts in another conversation is no reply in this flow: her draft stays', () => {
    const first = mail('t1', 0)
    inbox.receive('a', 'u-alice', first)
    const [row] = interactions()
    tick(2)
    const ai = draft(row.id, AI('u-alice'))
    tick(5)
    inbox.receive('a', 'u-alice', mail('t2', 5, { references: [first.messageId], from: { address: 'alice@acme.example' }, to: [{ address: 'tanaka@client.example' }], outgoing: true }))
    expect(stateOf(ai).state).toBe('draft')
  })

  it('「もう返した」 on one 連絡 never discards another 連絡\'s draft its 返事のお願い names as prepared', () => {
    inbox.receive('a', 'u-alice', mail('t1', 0))
    inbox.receive('a', 'u-alice', mail('t9', 0))
    const [row, other] = interactions()
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    tick(2)
    const theirs = draft(other.id, { id: 'u-alice', kind: 'human', source: null })
    handle().records.replaceLinks(rr, [...handle().records.linksFrom([rr]), { sourceId: rr, name: 'prepared', position: 9, targetId: theirs, targetPath: null }])
    inbox.afterAct('a', { type: 'reply_request', entry: { recordId: rr, action: 'replied_elsewhere', actorId: 'u-alice', actorKind: 'human', fromState: 'preparing', toState: 'closed' } })
    expect(stateOf(theirs).state).toBe('draft')
  })

  it('a prepared link to another 連絡\'s draft never lets this flow put it away or bring it back', () => {
    inbox.receive('a', 'u-alice', mail('t1', 0))
    inbox.receive('a', 'u-alice', mail('t9', 0))
    const [row, other] = interactions()
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
    tick(2)
    const theirs = draft(other.id, AI('u-alice'))
    handle().records.replaceLinks(rr, [...handle().records.linksFrom([rr]), { sourceId: rr, name: 'prepared', position: 9, targetId: theirs, targetPath: null }])
    tick(10)
    inbox.receive('a', 'u-alice', mail('t1', 10))
    expect(stateOf(theirs).state).toBe('draft')
  })
})

describe('the rule (shared/core/thread-tidy.ts)', () => {
  const NOW = '2026-11-02T03:00:00.000Z'
  const base: FoldCandidate = { id: 'i1', flowKey: 'chat-dm:D1', personalOwner: 'u', assignee: 'u', firstReporterId: 'u', state: 'received', openWork: false, lastIncomingAt: '2026-11-02T01:00:00.000Z' }

  it('flow keys: a DM, a thread, a mail conversation; a channel\'s top-level message none', () => {
    expect(flowKeyOfMessage({ channel: 'chat', messageId: 'D1:1.0', references: [], threadRef: 'slack:D1:1.0' })).toBe('chat-dm:D1')
    expect(flowKeyOfMessage({ channel: 'chat', messageId: 'C1:2.0', references: ['C1:1.0'], threadRef: 'slack:C1:1.0' })).toBe('chat-thread:slack:C1:1.0')
    expect(flowKeyOfMessage({ channel: 'chat', messageId: 'C1:2.0', references: [], threadRef: 'slack:C1:2.0' })).toBeNull()
    expect(flowKeyOfMessage({ channel: 'email', messageId: '<a@b>', threadRef: 'gmail:t' })).toBe('mail:gmail:t')
    expect(flowKeyOfMessage({ channel: 'email', messageId: '<a@b>', threadRef: null })).toBeNull()
    expect(flowKeyOfRecord({ channel: 'chat', message_id: 'D1:1.0', thread_ref: 'slack:D1:1.0' })).toBe('chat-dm:D1')
    expect(flowKeyOfRecord({ channel: 'email', message_id: '<a@b>', thread_ref: 'gmail:t' })).toBe('mail:gmail:t')
  })

  it('fold target: hers, read first by her, same flow, still in front of her; the newest of several', () => {
    expect(foldTarget('chat-dm:D1', 'u', 'u', NOW, [base])).toBe('i1')
    expect(foldTarget(null, 'u', 'u', NOW, [base])).toBeNull()
    expect(foldTarget('chat-dm:D1', 'u', 'v', NOW, [base])).toBeNull()
    expect(foldTarget('chat-dm:D2', 'u', 'u', NOW, [base])).toBeNull()
    expect(foldTarget('chat-dm:D1', 'u', 'u', NOW, [{ ...base, personalOwner: null }])).toBeNull()
    expect(foldTarget('chat-dm:D1', 'u', 'u', NOW, [{ ...base, assignee: 'v' }])).toBeNull()
    expect(foldTarget('chat-dm:D1', 'u', 'u', NOW, [{ ...base, firstReporterId: 'v' }])).toBeNull()
    expect(foldTarget('chat-dm:D1', 'u', 'u', NOW, [{ ...base, state: 'handled' }])).toBeNull()
    expect(foldTarget('chat-dm:D1', 'u', 'u', NOW, [{ ...base, state: 'handled', openWork: true }])).toBe('i1')
    expect(foldTarget('chat-dm:D1', 'u', 'u', NOW, [{ ...base, state: 'excluded', openWork: true }])).toBeNull()
    expect(foldTarget('chat-dm:D1', 'u', 'u', NOW, [base, { ...base, id: 'i2', lastIncomingAt: '2026-11-02T02:00:00.000Z' }])).toBe('i2')
    // A message older than the card's newest (listed late) does not move it on.
    expect(foldTarget('chat-dm:D1', 'u', 'u', '2026-11-02T00:30:00.000Z', [base])).toBeNull()
    // Nor an older open card instead of the newest one (01:10 came, then 01:05 listed late).
    expect(foldTarget('chat-dm:D1', 'u', 'u', '2026-11-02T01:05:00.000Z', [base, { ...base, id: 'i2', lastIncomingAt: '2026-11-02T01:10:00.000Z' }])).toBeNull()
    expect(draftOfContact(['i1'], 'i1', false)).toBe(true)
    expect(draftOfContact(['i2'], 'i1', true)).toBe(false)
    expect(draftOfContact([], 'i1', true)).toBe(true)
    expect(draftOfContact([], 'i1', false)).toBe(false)
  })

  it('draft fate: only a draft with no send; newer than its target; a person\'s is marked, not put away', () => {
    const d = { state: 'draft', hasSend: false, touchedByHand: false, targetAt: '2026-11-02T01:00:00.000Z', madeAt: '2026-11-02T01:01:00.000Z', authorId: 'u' }
    const ours = { kind: 'our_reply' as const, at: '2026-11-02T01:05:00.000Z', by: 'u' }
    expect(draftFate(d, { kind: 'their_message', at: '2026-11-02T01:05:00.000Z' })).toBe('retire')
    expect(draftFate(d, { kind: 'their_message', at: '2026-11-02T01:00:00.000Z' })).toBe('keep')
    expect(draftFate(d, { kind: 'their_message', at: 'not a time' })).toBe('keep')
    // None of theirs seen when it was made (she wrote first: a nudge): theirs written after the draft puts it away.
    expect(draftFate({ ...d, targetAt: null }, { kind: 'their_message', at: '2026-11-02T01:05:00.000Z' })).toBe('retire')
    expect(draftFate({ ...d, targetAt: null }, { kind: 'their_message', at: '2026-11-02T01:00:30.000Z' })).toBe('keep')
    expect(draftFate({ ...d, targetAt: null }, ours)).toBe('retire')
    expect(draftFate({ ...d, touchedByHand: true }, ours)).toBe('stale')
    expect(draftFate({ ...d, hasSend: true }, ours)).toBe('keep')
    expect(draftFate({ ...d, state: 'sent' }, ours)).toBe('keep')
    // Someone else's reply, or one older than the draft: not a reason.
    expect(draftFate(d, { ...ours, by: 'v' })).toBe('keep')
    expect(draftFate(d, { ...ours, at: '2026-11-02T01:00:30.000Z' })).toBe('keep')
    expect(draftFate({ ...d, authorId: null }, ours)).toBe('keep')
    expect(targetOf([{ occurredAt: 'b', seenAt: '2' }, { occurredAt: 'a', seenAt: '1' }, { occurredAt: 'c', seenAt: '9' }], '5')).toBe('b')
    expect(markedStale([{ action: 'draft_maybe_stale', actorKind: 'external' }], 'draft_maybe_stale')).toBe(true)
    expect(markedStale([{ action: 'draft_maybe_stale', actorKind: 'external' }, { action: 'edit', actorKind: 'human' }], 'draft_maybe_stale')).toBe(false)
  })
})
