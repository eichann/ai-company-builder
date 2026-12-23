/**
 * A meeting time settled by the member's own reply (owner decision 2026-12-16, `.claude/rules/inbox.md` "A meeting time
 * settled by her reply"): services/mail/inbox.ts and services/mail/reply-schedules.ts over the real SQLite handle, the engine and its
 * service writer, with a fake calendar for the core role 「予定を読む・入れる」 (no Google here: google-reply-schedule.test.ts).
 *
 * Guards:
 * - her AI is asked for the time only when her own reply answered a 返事のお願い of hers, ACB may write her calendar and
 *   her 自動で進める is on; never twice for one 来た連絡;
 * - exactly one slot → one event on her calendar, once (a retry after a lost answer finds the same id), her history line
 *   with ［元に戻す］, which deletes exactly that event; anything else → nothing put, 「日程は読み取れませんでした」 when a time
 *   was read but not usable;
 * - the counterpart's invitation wins: one over the slot → none made; one that comes later → ours removed;
 * - no permission → a gentle line, no retry; the 来た連絡 gone or no longer hers → nothing put.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import type { CalendarBusyRead, CalendarReader, CalendarWriter, CalendarWriteFailure } from '../../src/ports/calendar'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createServiceRecordWriter, createRecordEngine, type RecordChange, type RecordEngine, type ServiceActor } from '../../src/services/record-engine'
import { createIdentityService } from '../../src/services/identities'
import { createInboxService, type InboxService } from '../../src/services/mail/inbox'
import { createReplySchedules, REPLY_SCHEDULE_LIMITS, type ReplySchedules } from '../../src/services/mail/reply-schedules'
import { createConnectorRoles } from '../../src/services/connector-roles'
import { noticeKind } from '../../src/services/notifications'
import { slackSignalMessage } from '../../src/composition/inbox'
import { replyAsIncoming } from '../../src/composition/connectors'
import type { Member } from '../../src/services/access'
import { defaultTaskSettings } from '../../../shared/core/task-settings'
import { coreTypeDefinitions } from '../../../shared/core/core-types'
import { scheduleEventId } from '../../../shared/core/reply-schedule'
import type { IncomingMessage } from '../../../shared/types/inbox'
import type { ConnectorRole } from '../../../shared/core/connector-roles'
import { concernedOver } from '../helpers/concerned'

const TS = '2026-12-16T00:00:00.000Z'
const ROLES: Record<string, string> = { 'u-owner': 'owner', 'u-admin': 'admin' }
const EMAILS: Record<string, string> = { 'u-owner': 'boss@acme.example', 'u-admin': 'admin@acme.example', 'u-alice': 'alice@acme.example', 'u-bob': 'bob@acme.example' }
const MEMBERS = Object.keys(EMAILS)
const m = (userId: string): Member => ({ companyId: 'a', userId, role: ROLES[userId] ?? 'member' })
const AI = (userId: string): ServiceActor => ({ id: userId, kind: 'ai', source: 'claude-code', conversationId: 'conv-1', runId: null })
const person = (u: string) => ({ id: u, kind: 'human' as const, source: null })
// 2026-12-23 (水) 10:00–10:30 in Tokyo.
const SLOT = { outcome: 'one', ask: 1, date: '2026-12-23', start: '10:00', end: '10:30', weekday: '水' }
const SLOT_START = Date.parse('2026-12-23T10:00:00+09:00')
const SLOT_END = Date.parse('2026-12-23T10:30:00+09:00')

let conn: Database.Database
let source: CompanyDataSource
let inbox: InboxService
let engine: RecordEngine
let schedules: ReplySchedules
let nowMs = Date.parse('2026-12-16T01:00:00.000Z')
let told: Array<{ userIds: string[]; change?: RecordChange }> = []
let n = 0
let autoRunOff = new Set<string>()
let writable = new Set<string>()

/** The fake calendar: events by id per member, ids ever used, invitations of others, and what it was asked. */
type FakeEvent = { userId: string; title: string; description: string; startMs: number; endMs: number }
let events = new Map<string, FakeEvent>()
let usedIds = new Set<string>()
let invitations: Array<{ id: string; userId: string; startMs: number; endMs: number; people: string[] }> = []
let calls: Array<{ op: 'create' | 'remove' | 'around' | 'busy'; userId: string; id?: string; addresses?: readonly string[] }> = []
/** Other times she is taken (her own meetings), besides the events above; and the next busy reads' failures. */
let taken: Array<{ userId: string; startMs: number; endMs: number }> = []
let busyFails: Array<Extract<CalendarBusyRead, { ok: false }>['reason']> = []
/** The next create's answer fails this way (`lost`: made at the calendar, the answer never came). */
let createFails: Array<CalendarWriteFailure | 'lost'> = []
let notAllowed = new Set<string>()
let inboxOff = false

const calendar: CalendarWriter = {
  async create(_co, userId, draft) {
    calls.push({ op: 'create', userId, id: draft.eventId })
    if (notAllowed.has(userId)) return { ok: false, reason: 'not-allowed' }
    const fail = createFails.shift()
    if (fail && fail !== 'lost') return { ok: false, reason: fail }
    if (usedIds.has(draft.eventId)) return { ok: true, outcome: events.has(draft.eventId) ? 'already' : 'gone' }
    usedIds.add(draft.eventId)
    events.set(draft.eventId, { userId, title: draft.title, description: draft.description, startMs: draft.startMs, endMs: draft.endMs })
    return fail === 'lost' ? { ok: false, reason: 'unknown' } : { ok: true, outcome: 'created' }
  },
  async remove(_co, userId, eventId) {
    calls.push({ op: 'remove', userId, id: eventId })
    const e = events.get(eventId)
    if (!e || e.userId !== userId) return { ok: true, outcome: 'gone' }
    events.delete(eventId)
    return { ok: true, outcome: 'removed' }
  },
  async around(_co, userId, fromMs, toMs, addresses) {
    calls.push({ op: 'around', userId, addresses })
    if (notAllowed.has(userId)) return { ok: false, reason: 'not-allowed' }
    const wanted = (p: string) => addresses.some(a => (a.startsWith('@') ? p.endsWith(a) : p === a))
    const own = [...events].filter(([, e]) => e.userId === userId && e.startMs < toMs && e.endMs > fromMs)
      .map(([id]) => ({ id, withAddress: false, attendeeCount: 0 }))
    const theirs = invitations.filter(i => i.userId === userId && i.startMs < toMs && i.endMs > fromMs)
      .map(i => ({ id: i.id, withAddress: i.people.some(wanted), attendeeCount: i.people.length }))
    return { ok: true, events: [...own, ...theirs] }
  },
}

/** Her taken times as the reader answers them: every event on her calendar (ours, invitations) and her own meetings. */
const busy: Pick<CalendarReader, 'busyBetween'> = {
  // Like the reader, which asks around the span (a day more each side) and answers what touches it: the service decides overlap.
  async busyBetween(_co, userId, fromMs, toMs) {
    calls.push({ op: 'busy', userId })
    const fail = busyFails.shift()
    if (fail) return { ok: false, reason: fail }
    const all = [...[...events.values()].filter(e => e.userId === userId), ...invitations.filter(i => i.userId === userId), ...taken.filter(t => t.userId === userId)]
    return { ok: true, busy: all.filter(e => e.startMs <= toMs && e.endMs >= fromMs).map(e => ({ startMs: e.startMs, endMs: e.endMs })) }
  },
}

function company(id: string) {
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, id, 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '', 'company', ?)").run(`${id}-root`, id, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'everyone', NULL, 1, 1, ?)").run(`${id}-root-r`, `${id}-root`, TS)
  const records = source.forCompany(id).records
  records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records, TS)
}

function mail(over: Partial<IncomingMessage> = {}): IncomingMessage {
  const k = ++n
  return {
    channel: 'email', messageId: `<m${k}@co-labo.example>`, sourceRef: `fake:${k}`, threadRef: `thread-${k}`,
    occurredAt: '2026-12-16T01:00:00.000Z', subject: '打ち合わせの日程',
    from: { address: 'kitano@co-labo.example', name: '北野' }, to: [{ address: 'alice@acme.example' }], cc: [],
    ...over,
  }
}
const sent = (first: IncomingMessage, over: Partial<IncomingMessage> = {}) => mail({
  references: [first.messageId], threadRef: first.threadRef, from: { address: 'alice@acme.example' }, to: [{ address: 'kitano@co-labo.example' }],
  outgoing: true, occurredAt: '2026-12-16T01:30:00.000Z', ...over,
})

const handle = () => source.forCompany('a')
const interactions = () => handle().records.candidates({ types: ['interaction'] }, 100)
const stateOf = (id: string) => handle().records.states([id])[0]
const ledger = (id: string) => handle().records.ledger(id)
function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}

beforeEach(() => {
  n = 0
  told = []
  autoRunOff = new Set()
  writable = new Set(['u-alice', 'u-bob'])
  events = new Map()
  usedIds = new Set()
  invitations = []
  calls = []
  taken = []
  busyFails = []
  createFails = []
  notAllowed = new Set()
  nowMs = Date.parse('2026-12-16T01:00:00.000Z')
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
    notify: (_co, userIds, change) => { told.push({ userIds, change }) },
  })
  inboxOff = false
  schedules = createReplySchedules({ companyData: source, writer, calendar, busy, clock, enabled: () => !inboxOff })
  const identities = createIdentityService({ companyData: source, transactions: sqliteTransactions(conn), clock, ids, concerned: concernedOver(source) })
  const roles = createConnectorRoles({ choices: { choice: () => null, setChoice: () => {} }, clock })
  roles.register({ id: 'fakemail', servings: [{ role: 'mail', operations: ['read', 'send'], capabilities: [] }], usable: async () => true })
  inbox = createInboxService({
    companyData: source, concerned: concernedOver(source), clock, ids, writer, transactions: sqliteTransactions(conn),
    resolveAddress: (member, address) => identities.resolveAddress(member, address),
    roleOf,
    memberAddresses: () => MEMBERS.map(u => ({ userId: u, email: EMAILS[u] })),
    taskSettings: () => defaultTaskSettings(),
    roles: { resolve: (co, role: ConnectorRole, op) => roles.resolve(co, role, op ?? null) },
    autoRunFor: (_co, userId) => !autoRunOff.has(userId),
    calendarWritable: (_co, userId) => writable.has(userId),
    onScheduleRead: (co, interactionId) => schedules.onScheduleRead(co, interactionId),
  })
  engine = createRecordEngine({
    companyData: source, concerned: concernedOver(source), transactions: sqliteTransactions(conn), clock, ids,
    files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
    managedFolders: () => [], isMember: (co, u) => roleOf(co, u) !== null, roleOf, notify: () => {},
    afterAct: (co, change) => { inbox.afterAct(co, change); schedules.afterAct(co, change) },
  })
  company('a')
})

/** Alice's message from 北野, judged 「返事が要る」, and her own reply to it: the 来た連絡 is hers to check. */
function answered(over: Partial<IncomingMessage> = {}) {
  const first = mail(over)
  inbox.receive('a', 'u-alice', first)
  const row = interactions().find(r => JSON.parse(stateOf(r.id).fields).message_id === first.messageId)!
  const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '日程の相談' })).replyRequestId!
  expect(inbox.receive('a', 'u-alice', sent(first, over.channel === 'chat' ? { channel: 'chat', from: { address: '', memberId: 'u-alice' }, to: [] } : {}))).toBe('continued')
  return { first, id: row.id, rr }
}
/** Her AI's reply check with what it read. */
async function check(id: string, schedule?: unknown) {
  const r = inbox.replyCheck(m('u-alice'), AI('u-alice'), id, { expectedVersion: stateOf(id).version, tasks: [], ...(schedule !== undefined ? { schedule } : {}) } as never)
  await schedules.whenIdle()
  return r
}
const creates = () => calls.filter(c => c.op === 'create')
const notes = (id: string) => ledger(id).filter(e => e.action === 'calendar_added' || e.action === 'calendar_noted').map(e => e.note)

describe('her AI is asked for the time only when it can go on her calendar', () => {
  it('her reply to a 返事のお願い of hers: her AI\'s turn, told the time zone to read in', () => {
    const { id } = answered()
    expect(stateOf(id).state).toBe('replied')
    expect(ok(inbox.item(m('u-alice'), id)).replyCheck).toEqual({ tasks: [], schedule: { timeZone: 'Asia/Tokyo', ask: 1 } })
    expect(handle().inbox.schedule(id)).toMatchObject({ state: 'reading', userId: 'u-alice', eventId: scheduleEventId('a', id) })
  })

  it('not asked without the calendar permission, nor with her 自動で進める off: nothing changes for her', async () => {
    writable.delete('u-alice')
    const { id } = answered()
    expect(stateOf(id).state).toBe('handled')
    expect(handle().inbox.schedule(id)).toBeNull()
    autoRunOff.add('u-alice')
    writable.add('u-alice')
    const other = answered()
    expect(stateOf(other.id).state).toBe('handled')
    expect(handle().inbox.schedule(other.id)).toBeNull()
    expect(calls).toEqual([])
  })

  it('a reply that answered no 返事のお願い of hers (a task judged from it): her AI checks the task, not the time', () => {
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    const [row] = interactions()
    const task = ok(engine.create(m('u-alice'), { kind: 'ai', source: 'claude-code', conversationId: 'c' } as never, { type: 'task', title: '資料を送る', personal: true, fields: { assignee: 'u-alice' }, links: { interaction: [row.id] } })).record.id
    ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'task', reason: '依頼', taskId: task }))
    inbox.receive('a', 'u-alice', sent(first))
    expect(stateOf(row.id).state).toBe('replied')
    expect(handle().inbox.schedule(row.id)).toBeNull()
    expect(ok(inbox.item(m('u-alice'), row.id)).replyCheck?.schedule).toBeUndefined()
  })

  it('a reply sent from the card (ACB sent it to the sender): her AI is asked too', () => {
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    const row = interactions().find(r => JSON.parse(stateOf(r.id).fields).message_id === first.messageId)!
    ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '日程の相談' }))
    expect(inbox.receive('a', 'u-alice', replyAsIncoming({
      companyId: 'a', userId: 'u-alice', interactionId: row.id, channel: 'email', messageId: '<acb.s1@acme.example>', sourceRef: 'gmail:s1',
      references: [first.messageId], occurredAt: '2026-12-16T01:30:00.000Z', from: 'alice@acme.example', to: ['kitano@co-labo.example'],
    }))).toBe('continued')
    expect(handle().inbox.schedule(row.id)?.state).toBe('reading')
    expect(ok(inbox.item(m('u-alice'), row.id)).replyCheck?.schedule).toEqual({ timeZone: 'Asia/Tokyo', ask: 1 })
  })

  it('a time her AI sends when it was not asked is ignored', async () => {
    writable.delete('u-alice')
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    const [row] = interactions()
    const task = ok(engine.create(m('u-alice'), { kind: 'ai', source: 'claude-code', conversationId: 'c' } as never, { type: 'task', title: '資料を送る', personal: true, fields: { assignee: 'u-alice' }, links: { interaction: [row.id] } })).record.id
    ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'task', reason: '依頼', taskId: task }))
    inbox.receive('a', 'u-alice', sent(first))
    expect(stateOf(row.id).state).toBe('replied')
    expect(ok(inbox.item(m('u-alice'), row.id)).replyCheck?.schedule).toBeUndefined()
    const r = ok(await check(row.id, SLOT))
    expect(r.schedule).toBeUndefined()
    expect(calls).toEqual([])
  })
})

// The card's forecast (`replyTimeWouldBePut`, audit H04) walked against what then happens when that reply is seen: the
// card never promises a time that is not taken up, nor says 「入りません」 for one that is.
describe('the card\'s forecast says what sending her reply does', () => {
  /** Handed to her, then 返事待ち (as after a reply of hers ACB could not see). */
  async function waitingOnThem(rr: string) {
    ok(await engine.act(m('u-alice'), AI('u-alice'), rr, 'hand_over', { expectedVersion: stateOf(rr).version, args: {}, note: 'お任せします' }))
    ok(await engine.act(m('u-alice'), person('u-alice'), rr, 'await_reply', { expectedVersion: stateOf(rr).version, args: { waiting_on: '北野さんの返事' } }))
  }
  type Case = { name: string; expect: boolean; setup?: (first: IncomingMessage, rr: string) => Promise<void> | void; to?: string }
  const cases: Case[] = [
    { name: 'her reply to the sender, a 返事のお願い she owes', expect: true },
    { name: 'no calendar permission', expect: false, setup: () => { writable.delete('u-alice') } },
    { name: 'her 自動で進める off', expect: false, setup: () => { autoRunOff.add('u-alice') } },
    { name: 'a reply not to the sender', expect: false, to: 'someone@else.example' },
    { name: 'a second message came in, written by someone else of theirs', expect: false, setup: first => {
      expect(inbox.receive('a', 'u-alice', mail({ references: [first.messageId], threadRef: first.threadRef, occurredAt: '2026-12-16T01:10:00.000Z', from: { address: 'sato@co-labo.example' } }))).toBe('continued')
    } },
    { name: 'a second message came in from the same writer (the newest one\'s writer is kept)', expect: true, setup: first => {
      expect(inbox.receive('a', 'u-alice', mail({ references: [first.messageId], threadRef: first.threadRef, occurredAt: '2026-12-16T01:10:00.000Z' }))).toBe('continued')
    } },
    { name: 'the 返事のお願い already waiting on them', expect: false, setup: async (_first, rr) => {
      await waitingOnThem(rr)
    } },
    { name: 'waiting on them, with 「社内の誰かが返信したとき」 = 終わりにする', expect: true, setup: async (_first, rr) => {
      ok(inbox.update(m('u-admin'), { memberReply: 'close' }))
      await waitingOnThem(rr)
    } },
  ]
  for (const c of cases) {
    it(`${c.name}: ${c.expect ? 'promised and read' : 'not promised, not read'}`, async () => {
      const first = mail()
      inbox.receive('a', 'u-alice', first)
      const row = interactions().find(r => JSON.parse(stateOf(r.id).fields).message_id === first.messageId)!
      const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '日程の相談' })).replyRequestId!
      await c.setup?.(first, rr)
      const to = c.to ?? 'kitano@co-labo.example'
      const forecast = inbox.replyTimeWouldBePut('a', 'u-alice', row.id, [to])
      expect(forecast).toBe(c.expect)
      inbox.receive('a', 'u-alice', sent(first, { to: [{ address: to }] }))
      expect(handle().inbox.schedule(row.id) !== null).toBe(forecast)
    })
  }
})

describe('exactly one slot → one event on her own calendar, with her undo', () => {
  it('put once, titled by the other side and the subject, her history line, she is told', async () => {
    const { id } = answered()
    told = []
    expect(ok(await check(id, SLOT))).toMatchObject({ state: 'handled', schedule: 'pending' })
    const eventId = scheduleEventId('a', id)
    expect([...events.keys()]).toEqual([eventId])
    expect(events.get(eventId)).toMatchObject({ userId: 'u-alice', title: '北野様 打ち合わせの日程', startMs: SLOT_START, endMs: SLOT_END })
    expect(events.get(eventId)!.description).toContain(`記録: ${id}`)
    // The counterpart's addresses are asked about (whole address and its company), never another's.
    expect(calls.find(c => c.op === 'around')?.addresses).toEqual(['kitano@co-labo.example', '@co-labo.example'])
    expect(notes(id)).toEqual(['カレンダーに予定を入れました（12/23 10:00–10:30）'])
    const entry = ledger(id).find(e => e.action === 'calendar_added')!
    expect(handle().inbox.schedule(id)).toMatchObject({ state: 'created', entryVersion: entry.version })
    const change = told.find(t => t.change?.entry.action === 'calendar_added')!
    expect(change.userIds).toEqual(['u-alice'])
    expect(noticeKind('u-alice', change.change!, new Set(coreTypeDefinitions().find(d => d.name === 'interaction')!.final))).toBe('calendar_added')
    // The clock's watch and another read make nothing more.
    nowMs += REPLY_SCHEDULE_LIMITS.watchMs
    await schedules.sweep('a')
    schedules.onScheduleRead('a', id)
    await schedules.whenIdle()
    expect(creates()).toHaveLength(1)
  })

  it('［元に戻す］ deletes exactly that event; a second undo or another entry\'s undo deletes nothing', async () => {
    const { id } = answered()
    await check(id, SLOT)
    const entry = ledger(id).find(e => e.action === 'calendar_added')!
    ok(await engine.undo(m('u-alice'), person('u-alice'), id, { version: entry.version, expectedVersion: stateOf(id).version }))
    await schedules.whenIdle()
    expect(events.size).toBe(0)
    expect(handle().inbox.schedule(id)?.state).toBe('undone')
    // Never put again (the id is not reused): the clock leaves it.
    nowMs += REPLY_SCHEDULE_LIMITS.watchMs
    await schedules.sweep('a')
    expect(creates()).toHaveLength(1)
    expect(calls.filter(c => c.op === 'remove')).toHaveLength(1)
  })

  it('only the undo of that very entry deletes the event', async () => {
    const { id } = answered()
    await check(id, SLOT)
    const entry = ledger(id).find(e => e.action === 'calendar_added')!
    schedules.afterAct('a', { type: 'interaction', entry: { recordId: id, action: 'undo', actorId: 'u-alice', reversesVersion: entry.version - 1 } })
    schedules.afterAct('a', { type: 'task', entry: { recordId: id, action: 'undo', actorId: 'u-alice', reversesVersion: entry.version } })
    await schedules.whenIdle()
    expect(calls.filter(c => c.op === 'remove')).toEqual([])
    expect(handle().inbox.schedule(id)?.state).toBe('created')
  })

  it('an answer lost after the calendar made it: the retry finds the same event, one line, never two events', async () => {
    const { id } = answered()
    createFails = ['lost']
    await check(id, SLOT)
    expect(handle().inbox.schedule(id)).toMatchObject({ state: 'creating', attempts: 1 })
    expect(notes(id)).toEqual([])
    // Not before its time.
    await schedules.sweep('a')
    expect(creates()).toHaveLength(1)
    nowMs += REPLY_SCHEDULE_LIMITS.retryMs
    await schedules.sweep('a')
    expect(creates()).toHaveLength(2)
    expect(events.size).toBe(1)
    expect(notes(id)).toEqual(['カレンダーに予定を入れました（12/23 10:00–10:30）'])
    expect(handle().inbox.schedule(id)?.state).toBe('created')
  })

  it('an answer lost, then the meeting begins before a retry: the event an earlier try made is taken away again', async () => {
    const { id } = answered()
    createFails = ['lost']
    await check(id, SLOT)
    expect(events.size).toBe(1)
    nowMs = SLOT_START + 60_000
    await schedules.sweep('a')
    expect(events.size).toBe(0)
    expect(handle().inbox.schedule(id)?.state).toBe('skipped')
    expect(notes(id)).toEqual([])
  })

  it('a try that failed, then their invitation came: the retry puts none', async () => {
    const { id } = answered()
    createFails = ['unavailable']
    await check(id, SLOT)
    invitations.push({ id: 'inv9', userId: 'u-alice', startMs: SLOT_START, endMs: SLOT_END, people: ['kitano@co-labo.example'] })
    nowMs += REPLY_SCHEDULE_LIMITS.retryMs
    await schedules.sweep('a')
    expect(creates()).toHaveLength(1)
    expect(events.size).toBe(0)
    expect(handle().inbox.schedule(id)?.state).toBe('skipped')
    expect(notes(id)).toEqual(['相手からの予定がカレンダーにあるため、予定は入れませんでした（12/23 10:00–10:30）'])
  })

  it('her own event deleted since (the id used, gone): nothing told, nothing made again', async () => {
    const { id } = answered()
    usedIds.add(scheduleEventId('a', id))
    await check(id, SLOT)
    expect(events.size).toBe(0)
    expect(handle().inbox.schedule(id)?.state).toBe('skipped')
    expect(notes(id)).toEqual([])
  })

  it('only she undoes it: an owner\'s or admin\'s undo is refused and her event stays', async () => {
    const { id } = answered()
    await check(id, SLOT)
    const entry = ledger(id).find(e => e.action === 'calendar_added')!
    // A 来た連絡 shared with the company (not only hers): owners and admins read it and may undo other entries.
    conn.prepare("UPDATE records SET personal_owner = NULL, folder = '' WHERE company_id = 'a' AND id = ?").run(id)
    for (const who of ['u-owner', 'u-admin']) {
      const r = await engine.undo(m(who), person(who), id, { version: entry.version, expectedVersion: stateOf(id).version })
      expect(r).toMatchObject({ ok: false, kind: 'forbidden' })
    }
    // Another's undo reaching the hook (not possible through the engine) deletes nothing either.
    schedules.afterAct('a', { type: 'interaction', entry: { recordId: id, action: 'undo', actorId: 'u-owner', reversesVersion: entry.version } })
    await schedules.whenIdle()
    expect(events.size).toBe(1)
    expect(handle().inbox.schedule(id)?.state).toBe('created')
  })

  it('two starts at once write once', async () => {
    const { id } = answered()
    inbox.replyCheck(m('u-alice'), AI('u-alice'), id, { expectedVersion: stateOf(id).version, tasks: [], schedule: SLOT } as never)
    schedules.onScheduleRead('a', id)
    await schedules.sweep('a')
    await schedules.whenIdle()
    expect(creates()).toHaveLength(1)
    // Google is asked once, not once per start.
    expect(calls.filter(c => c.op === 'around')).toHaveLength(1)
    expect(notes(id)).toHaveLength(1)
  })

  it('two servers at once (a second process on the same data): the row\'s compare-and-set lets one create', async () => {
    const { id } = answered()
    // Both read the calendar before either goes on.
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    const held: CalendarWriter = { ...calendar, around: async (...a) => { const r = await calendar.around(...a); await gate; return r } }
    const clock = { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs }
    const writer = createServiceRecordWriter({
      companyData: source, transactions: sqliteTransactions(conn), clock, ids: { newId: () => `x-${++n}`, newToken: () => 'f'.repeat(32) },
      isMember: () => true, roleOf: u => ROLES[u] ?? 'member', notify: () => {},
    })
    const one = createReplySchedules({ companyData: source, writer, calendar: held, busy, clock })
    const two = createReplySchedules({ companyData: source, writer, calendar: held, busy, clock })
    schedules = one
    inbox.replyCheck(m('u-alice'), AI('u-alice'), id, { expectedVersion: stateOf(id).version, tasks: [], schedule: SLOT } as never)
    const both = Promise.all([one.sweep('a'), two.sweep('a')])
    await new Promise(r => setTimeout(r, 10))
    release()
    await both
    await one.whenIdle()
    await two.whenIdle()
    expect(creates()).toHaveLength(1)
    expect(notes(id)).toHaveLength(1)
  })

  it('two servers retrying the same lost write at once: one goes on (the lease), one line', async () => {
    const { id } = answered()
    createFails = ['lost']
    await check(id, SLOT)
    nowMs += REPLY_SCHEDULE_LIMITS.retryMs
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    const held: CalendarWriter = { ...calendar, around: async (...a) => { const r = await calendar.around(...a); await gate; return r } }
    const clock = { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs }
    const writer = createServiceRecordWriter({
      companyData: source, transactions: sqliteTransactions(conn), clock, ids: { newId: () => `x-${++n}`, newToken: () => 'f'.repeat(32) },
      isMember: () => true, roleOf: u => ROLES[u] ?? 'member', notify: () => {},
    })
    const one = createReplySchedules({ companyData: source, writer, calendar: held, busy, clock })
    const two = createReplySchedules({ companyData: source, writer, calendar: held, busy, clock })
    const both = Promise.all([one.sweep('a'), two.sweep('a')])
    await new Promise(r => setTimeout(r, 10))
    release()
    await both
    await one.whenIdle()
    await two.whenIdle()
    expect(creates()).toHaveLength(2)
    expect(notes(id)).toHaveLength(1)
  })

  it('a lease is never taken over: a worker that read the row before another leased it does not go on', async () => {
    const a = answered()
    const b = answered()
    createFails = ['lost', 'lost']
    await check(a.id, SLOT)
    nowMs += 1000
    // Another time (the first one's event, made, takes 10:00).
    await check(b.id, { ...SLOT, start: '11:00', end: '11:30' })
    nowMs += REPLY_SCHEDULE_LIMITS.retryMs
    const gates: Array<() => void> = []
    const held: CalendarWriter = { ...calendar, around: async (...x) => { const r = await calendar.around(...x); await new Promise<void>(res => gates.push(res)); return r } }
    const clock = { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs }
    const writer = createServiceRecordWriter({
      companyData: source, transactions: sqliteTransactions(conn), clock, ids: { newId: () => `x-${++n}`, newToken: () => 'f'.repeat(32) },
      isMember: () => true, roleOf: u => ROLES[u] ?? 'member', notify: () => {},
    })
    const x = createReplySchedules({ companyData: source, writer, calendar: held, busy, clock })
    const y = createReplySchedules({ companyData: source, writer, calendar: held, busy, clock })
    const tick = () => new Promise(r => setTimeout(r, 5))
    const xs = x.sweep('a') // a first (held), b next
    await tick()
    const ys = y.sweep('a') // b only (a is leased)
    await tick()
    gates.shift()!() // x finishes a, then reads b — leased by y
    await tick()
    while (gates.length > 0) { gates.shift()!(); await tick() }
    await Promise.all([xs, ys])
    await x.whenIdle()
    await y.whenIdle()
    expect(creates().filter(c => c.id === scheduleEventId('a', b.id))).toHaveLength(2)
    expect(notes(b.id)).toHaveLength(1)
  })

  it('a time read before another reply of hers is not put (she may have corrected it)', async () => {
    const { first, id } = answered()
    expect(ok(inbox.item(m('u-alice'), id)).replyCheck?.schedule).toEqual({ timeZone: 'Asia/Tokyo', ask: 1 })
    // 「すみません、24日の間違いでした」 — after her AI read the first one.
    inbox.receive('a', 'u-alice', sent(first, { occurredAt: '2026-12-16T01:40:00.000Z' }))
    expect(ok(inbox.item(m('u-alice'), id)).replyCheck?.schedule).toEqual({ timeZone: 'Asia/Tokyo', ask: 2 })
    await check(id, SLOT)
    expect(creates()).toEqual([])
    expect(notes(id)).toEqual(['日程は読み取れませんでした'])
  })

  it('the meeting begins while the calendar is read: nothing is made after its start', async () => {
    const { id } = answered()
    const late: CalendarWriter = { ...calendar, around: async (...x) => { const r = await calendar.around(...x); nowMs = SLOT_START + 1000; return r } }
    const clock = { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs }
    const writer = createServiceRecordWriter({
      companyData: source, transactions: sqliteTransactions(conn), clock, ids: { newId: () => `x-${++n}`, newToken: () => 'f'.repeat(32) },
      isMember: () => true, roleOf: u => ROLES[u] ?? 'member', notify: () => {},
    })
    schedules = createReplySchedules({ companyData: source, writer, calendar: late, busy, clock })
    await check(id, SLOT)
    expect(creates()).toEqual([])
    expect(handle().inbox.schedule(id)?.state).toBe('skipped')
  })

  it('stopped after its line was written, before the row moved: the next try takes that line, never a second', async () => {
    const { id } = answered()
    const clock = { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs }
    const real = createServiceRecordWriter({
      companyData: source, transactions: sqliteTransactions(conn), clock, ids: { newId: () => `x-${++n}`, newToken: () => 'f'.repeat(32) },
      isMember: () => true, roleOf: u => ROLES[u] ?? 'member', notify: () => {},
    })
    let crashed = false
    const crashing = { ...real, transition: ((co, t) => {
      const r = real.transition(co, t)
      if (t.action === 'calendar_added' && !crashed) { crashed = true; throw new Error('stopped') }
      return r
    }) as typeof real.transition }
    schedules = createReplySchedules({ companyData: source, writer: crashing, calendar, busy, clock })
    await check(id, SLOT)
    expect(handle().inbox.schedule(id)?.state).toBe('creating')
    nowMs += REPLY_SCHEDULE_LIMITS.leaseMs
    await schedules.sweep('a')
    expect(handle().inbox.schedule(id)?.state).toBe('created')
    expect(notes(id)).toHaveLength(1)
    expect(handle().inbox.schedule(id)?.entryVersion).toBe(ledger(id).find(e => e.action === 'calendar_added')!.version)
  })

  it('the company\'s inbox turned off: nothing reaches her calendar, retries wait', async () => {
    const { id } = answered()
    createFails = ['unavailable']
    await check(id, SLOT)
    inboxOff = true
    nowMs += REPLY_SCHEDULE_LIMITS.retryMs
    expect(await schedules.sweep('a')).toBe(0)
    expect(creates()).toHaveLength(1)
    inboxOff = false
    await schedules.sweep('a')
    expect(creates()).toHaveLength(2)
  })

  it('Google down: tried again later, given up quietly when the meeting begins', async () => {
    const { id } = answered()
    createFails = ['unavailable', 'unavailable']
    await check(id, SLOT)
    expect(handle().inbox.schedule(id)).toMatchObject({ state: 'creating', attempts: 1 })
    nowMs += REPLY_SCHEDULE_LIMITS.retryMs
    await schedules.sweep('a')
    expect(handle().inbox.schedule(id)).toMatchObject({ state: 'creating', attempts: 2 })
    nowMs = SLOT_START + 1
    await schedules.sweep('a')
    expect(handle().inbox.schedule(id)?.state).toBe('skipped')
    expect(events.size).toBe(0)
    expect(creates()).toHaveLength(2)
  })

  it('Google down six times: given up, nothing put, no line', async () => {
    const { id } = answered()
    createFails = Array(REPLY_SCHEDULE_LIMITS.maxAttempts).fill('unavailable')
    await check(id, SLOT)
    for (let i = 1; i < REPLY_SCHEDULE_LIMITS.maxAttempts; i++) {
      nowMs += REPLY_SCHEDULE_LIMITS.retryMs
      await schedules.sweep('a')
    }
    expect(creates()).toHaveLength(REPLY_SCHEDULE_LIMITS.maxAttempts)
    expect(handle().inbox.schedule(id)?.state).toBe('skipped')
    nowMs += REPLY_SCHEDULE_LIMITS.retryMs
    await schedules.sweep('a')
    expect(creates()).toHaveLength(REPLY_SCHEDULE_LIMITS.maxAttempts)
    expect(notes(id)).toEqual([])
  })

  it('made, but its line could not be written: the event goes again (never on her calendar without a line and an undo)', async () => {
    const { id } = answered()
    const clock = { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs }
    const real = createServiceRecordWriter({
      companyData: source, transactions: sqliteTransactions(conn), clock, ids: { newId: () => `x-${++n}`, newToken: () => 'f'.repeat(32) },
      isMember: () => true, roleOf: u => ROLES[u] ?? 'member', notify: () => {},
    })
    const refusing = { ...real, transition: ((co, t) => (t.action === 'calendar_added' ? { ok: false, reason: 'version-conflict' } : real.transition(co, t))) as typeof real.transition }
    schedules = createReplySchedules({ companyData: source, writer: refusing, calendar, busy, clock })
    await check(id, SLOT)
    expect(creates()).toHaveLength(1)
    expect(events.size).toBe(0)
    expect(handle().inbox.schedule(id)?.state).toBe('skipped')
  })

  it('without the permission at the calendar: a gentle line, nothing tried again', async () => {
    const { id } = answered()
    notAllowed.add('u-alice')
    await check(id, SLOT)
    expect(handle().inbox.schedule(id)?.state).toBe('refused')
    expect(notes(id)).toEqual(['カレンダーに予定を入れられませんでした（設定の「Google」で許可をし直すと、次から入れられます）'])
    nowMs += REPLY_SCHEDULE_LIMITS.retryMs
    await schedules.sweep('a')
    expect(calls.filter(c => c.op === 'around')).toHaveLength(1)
  })
})

describe('anything but exactly one slot puts nothing', () => {
  it('nothing settled: nothing put, no line', async () => {
    const { id } = answered()
    expect(ok(await check(id, { outcome: 'none' }))).toMatchObject({ state: 'handled', schedule: 'skipped' })
    expect(await check2(id)).toBe(true)
    expect(notes(id)).toEqual([])
    expect(calls).toEqual([])
  })

  it('unclear, a weekday that is not the date\'s, a past time: 「日程は読み取れませんでした」, nothing put', async () => {
    for (const reading of [{ outcome: 'unclear' }, { ...SLOT, weekday: '木' }, { ...SLOT, date: '2026-12-15' }]) {
      const { id } = answered()
      expect(ok(await check(id, reading))).toMatchObject({ schedule: 'skipped' })
      expect(notes(id)).toEqual(['日程は読み取れませんでした'])
    }
    expect(calls).toEqual([])
  })

  it('a malformed reading refuses the whole check, nothing written', async () => {
    const { id } = answered()
    const v = stateOf(id).version
    const r = await check(id, { outcome: 'one', date: '12/23', start: '10:00', end: '10:30' })
    expect(r.ok).toBe(false)
    expect(stateOf(id)).toMatchObject({ state: 'replied', version: v })
    expect(handle().inbox.schedule(id)?.state).toBe('reading')
  })

  it('the 来た連絡 no longer hers when the clock comes back to it: nothing put', async () => {
    const { id } = answered()
    createFails = ['unavailable']
    await check(id, SLOT)
    const s = stateOf(id)
    handle().records.writeState({ recordId: id, state: s.state, fields: JSON.stringify({ ...JSON.parse(s.fields), assignee: 'u-bob' }), version: s.version + 1, updatedAt: TS }, s.version)
    nowMs += REPLY_SCHEDULE_LIMITS.retryMs
    await schedules.sweep('a')
    expect(handle().inbox.schedule(id)?.state).toBe('skipped')
    expect(events.size).toBe(0)
  })
})

/** A second reply-check press after the first finished: refused (the turn is over), nothing more read. */
async function check2(id: string) {
  const r = inbox.replyCheck(m('u-alice'), AI('u-alice'), id, { expectedVersion: stateOf(id).version, tasks: [], schedule: SLOT } as never)
  await schedules.whenIdle()
  return !r.ok
}

describe('the counterpart\'s invitation wins', () => {
  it('their invitation already over the slot: none made, a line says why', async () => {
    const { id } = answered()
    invitations.push({ id: 'inv1', userId: 'u-alice', startMs: SLOT_START, endMs: SLOT_END, people: ['secretary@co-labo.example', 'alice@acme.example'] })
    await check(id, SLOT)
    expect(creates()).toEqual([])
    expect(handle().inbox.schedule(id)?.state).toBe('skipped')
    expect(notes(id)).toEqual(['相手からの予定がカレンダーにあるため、予定は入れませんでした（12/23 10:00–10:30）'])
  })

  it('someone else\'s event over the slot is not their invitation: she is taken then, so none made and she is told why', async () => {
    const { id } = answered()
    invitations.push({ id: 'team', userId: 'u-alice', startMs: SLOT_START, endMs: SLOT_END, people: ['bob@acme.example'] })
    invitations.push({ id: 'gmail', userId: 'u-alice', startMs: SLOT_START, endMs: SLOT_END, people: ['someone@gmail.com'] })
    await check(id, SLOT)
    expect(creates()).toEqual([])
    expect(ledger(id).filter(e => e.action === 'calendar_conflict').map(e => e.note)).toEqual(['予定が重なっていたので、カレンダーには入れませんでした（12/23 10:00–10:30）'])
  })

  it('their invitation coming later: ours removed by the clock\'s watch, a line says so; nothing after the meeting', async () => {
    const { id } = answered()
    await check(id, SLOT)
    expect(events.size).toBe(1)
    nowMs += REPLY_SCHEDULE_LIMITS.watchMs
    await schedules.sweep('a')
    expect(events.size).toBe(1)
    invitations.push({ id: 'inv2', userId: 'u-alice', startMs: SLOT_START, endMs: SLOT_END + 30 * 60_000, people: ['kitano@co-labo.example'] })
    nowMs += REPLY_SCHEDULE_LIMITS.watchMs
    await schedules.sweep('a')
    expect(events.size).toBe(0)
    expect(handle().inbox.schedule(id)?.state).toBe('replaced')
    expect(notes(id).at(-1)).toBe('相手からの予定が届いたため、ACB が入れた予定を消しました（12/23 10:00–10:30）')
  })

  it('a chat message has no address: any other person\'s event over the slot counts as theirs', async () => {
    const sig = { companyId: 'a', userId: 'u-alice', kind: 'dm' as const, channelId: 'D1', ts: '1797382800.000100', threadTs: null, senderSlackUserId: 'U0KIT', senderName: '北野', external: true }
    inbox.receive('a', 'u-alice', slackSignalMessage(sig))
    const [row] = interactions()
    ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '日程の相談' }))
    expect(inbox.receive('a', 'u-alice', slackSignalMessage({ ...sig, kind: 'own', ts: '1797384600.000100', senderSlackUserId: 'U0ALICE' }))).toBe('continued')
    expect(stateOf(row.id).state).toBe('replied')
    invitations.push({ id: 'inv3', userId: 'u-alice', startMs: SLOT_START, endMs: SLOT_END, people: ['x@y.example'] })
    await check(row.id, SLOT)
    expect(calls.find(c => c.op === 'around')?.addresses).toEqual([])
    expect(creates()).toEqual([])
  })
})

describe('her calendar is looked at again right before the event is made (owner decision 2026-12-16)', () => {
  it('something of hers over the slot by then: none made, a line, and she is told (no undo: nothing was done)', async () => {
    const { id } = answered()
    taken.push({ userId: 'u-alice', startMs: SLOT_START + 15 * 60_000, endMs: SLOT_END + 60 * 60_000 })
    told = []
    expect(ok(await check(id, SLOT))).toMatchObject({ schedule: 'pending' })
    expect(creates()).toEqual([])
    expect(handle().inbox.schedule(id)?.state).toBe('skipped')
    const line = ledger(id).find(e => e.action === 'calendar_conflict')!
    expect(line.note).toBe('予定が重なっていたので、カレンダーには入れませんでした（12/23 10:00–10:30）')
    const change = told.find(t => t.change?.entry.action === 'calendar_conflict')!
    expect(change.userIds).toEqual(['u-alice'])
    expect(noticeKind('u-alice', change.change!, new Set(coreTypeDefinitions().find(d => d.name === 'interaction')!.final))).toBe('calendar_not_added')
    // Only her own calendar was read.
    expect(calls.filter(c => c.op === 'busy').map(c => c.userId)).toEqual(['u-alice'])
    // Never tried again.
    nowMs += REPLY_SCHEDULE_LIMITS.retryMs
    await schedules.sweep('a')
    expect(creates()).toEqual([])
  })

  it('a meeting of hers that ends as the slot begins, or another member\'s, does not stop it', async () => {
    const { id } = answered()
    taken.push({ userId: 'u-alice', startMs: SLOT_START - 60 * 60_000, endMs: SLOT_START })
    taken.push({ userId: 'u-alice', startMs: SLOT_END, endMs: SLOT_END + 60 * 60_000 })
    taken.push({ userId: 'u-bob', startMs: SLOT_START, endMs: SLOT_END })
    await check(id, SLOT)
    expect(creates()).toHaveLength(1)
    expect(notes(id)).toEqual(['カレンダーに予定を入れました（12/23 10:00–10:30）'])
  })

  it('her calendar not readable then: nothing made now, tried again later; no permission to read → the gentle line', async () => {
    const { id } = answered()
    busyFails.push('unavailable')
    await check(id, SLOT)
    expect(creates()).toEqual([])
    expect(handle().inbox.schedule(id)?.state).toBe('pending')
    nowMs += REPLY_SCHEDULE_LIMITS.retryMs
    await schedules.sweep('a')
    expect(creates()).toHaveLength(1)

    const other = answered()
    busyFails.push('not-connected')
    await check(other.id, SLOT)
    expect(handle().inbox.schedule(other.id)?.state).toBe('refused')
    expect(creates()).toHaveLength(1)
  })
})

describe('a meeting time the AI chose for the reply she sent (owner decision 2026-12-16)', () => {
  const CHOSEN = { date: '2026-12-23', start: '10:00', end: '10:30' }
  /** Alice's message from 北野, judged 「返事が要る」, and the reply ACB sent for her carrying `schedule`. */
  function sentFromAcb(schedule: typeof CHOSEN | null, over: Partial<IncomingMessage> = {}, by = 'u-alice') {
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    const row = interactions().find(r => JSON.parse(stateOf(r.id).fields).message_id === first.messageId)!
    ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '日程の相談' }))
    const outcome = inbox.receiveOwnReply('a', by, sent(first, { sentFromAcb: true, ...(by !== 'u-alice' ? { from: { address: EMAILS[by] } } : {}), ...over } as never), schedule)
    return { id: row.id, outcome }
  }

  it('used instead of reading her reply: one event, her line; her AI is not asked for the time', async () => {
    const { id } = sentFromAcb(CHOSEN)
    await schedules.whenIdle()
    expect(creates()).toHaveLength(1)
    expect(events.get(scheduleEventId('a', id))).toMatchObject({ startMs: SLOT_START, endMs: SLOT_END })
    expect(notes(id)).toEqual(['カレンダーに予定を入れました（12/23 10:00–10:30）'])
    expect(ok(inbox.item(m('u-alice'), id)).replyCheck?.schedule).toBeUndefined()
    // Her AI's later reading changes nothing.
    await check(id, { ...SLOT, start: '11:00', end: '11:30' })
    expect(creates()).toHaveLength(1)
  })

  it('a reply that is not her answer (written to a colleague only) settles nothing, whatever it carries', async () => {
    const { id } = sentFromAcb(CHOSEN, { to: [{ address: 'bob@acme.example' }] })
    await schedules.whenIdle()
    expect(handle().inbox.schedule(id)).toBeNull()
    expect(calls).toEqual([])
  })

  it('without the calendar permission or her 自動で進める: nothing, as for a reply read', async () => {
    writable.delete('u-alice')
    expect(handle().inbox.schedule(sentFromAcb(CHOSEN).id)).toBeNull()
    writable.add('u-alice')
    autoRunOff.add('u-alice')
    expect(handle().inbox.schedule(sentFromAcb(CHOSEN).id)).toBeNull()
    await schedules.whenIdle()
    expect(calls).toEqual([])
  })

  it('a time the rule does not take (past, end before start): nothing put, her AI reads the reply as before', async () => {
    for (const bad of [{ ...CHOSEN, date: '2026-12-01' }, { ...CHOSEN, end: '09:00' }]) {
      const { id } = sentFromAcb(bad)
      expect(handle().inbox.schedule(id)?.state).toBe('reading')
      expect(ok(inbox.item(m('u-alice'), id)).replyCheck?.schedule).toEqual({ timeZone: 'Asia/Tokyo', ask: 1 })
    }
    await schedules.whenIdle()
    expect(calls).toEqual([])
  })

  it('her Sent mail seen first, ACB\'s word of the send after: the time still goes (either order)', async () => {
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    const row = interactions().find(r => JSON.parse(stateOf(r.id).fields).message_id === first.messageId)!
    ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '日程の相談' }))
    const reply = sent(first)
    inbox.receive('a', 'u-alice', reply)
    expect(handle().inbox.schedule(row.id)?.state).toBe('reading')
    // Another member's word for it: nothing.
    expect(inbox.receiveOwnReply('a', 'u-bob', { ...reply, sentFromAcb: true } as never, CHOSEN)).toBe('duplicate')
    expect(handle().inbox.schedule(row.id)?.state).toBe('reading')
    expect(inbox.receiveOwnReply('a', 'u-alice', { ...reply, sentFromAcb: true } as never, CHOSEN)).toBe('duplicate')
    await schedules.whenIdle()
    expect(events.get(scheduleEventId('a', row.id))).toMatchObject({ startMs: SLOT_START, endMs: SLOT_END })
    expect(creates()).toHaveLength(1)
  })

  it('a later reply of hers seen first, after an earlier one started the reading: its time settles nothing (as in order)', async () => {
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    const row = interactions().find(r => JSON.parse(stateOf(r.id).fields).message_id === first.messageId)!
    ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '日程の相談' }))
    inbox.receive('a', 'u-alice', sent(first))
    expect(handle().inbox.schedule(row.id)?.state).toBe('reading')
    nowMs += 60_000
    const later = sent(first, { occurredAt: '2026-12-16T01:40:00.000Z' })
    inbox.receive('a', 'u-alice', later)
    inbox.receiveOwnReply('a', 'u-alice', { ...later, sentFromAcb: true } as never, CHOSEN)
    await schedules.whenIdle()
    expect(handle().inbox.schedule(row.id)?.state).toBe('reading')
    expect(calls).toEqual([])
  })

  it('replies one after another each keep their own time: another\'s, none, or one that was no answer never carries over; her AI checks each once', async () => {
    const eleven = { ...CHOSEN, start: '11:00', end: '11:30' }
    const a = sentFromAcb(CHOSEN)
    const b = sentFromAcb(eleven)
    const none = sentFromAcb(null)
    // A time that settled nothing (written to a colleague only) is not left for the next message, sent by ACB or seen in her mail.
    sentFromAcb({ ...CHOSEN, start: '15:00', end: '15:30' }, { to: [{ address: 'bob@acme.example' }] })
    const seen = answered()
    await schedules.whenIdle()
    const start = (id: string) => events.get(scheduleEventId('a', id))?.startMs
    expect([a, b].map(x => start(x.id))).toEqual([SLOT_START, SLOT_START + 60 * 60_000])
    expect(creates()).toHaveLength(2)
    for (const x of [none, seen]) expect(handle().inbox.schedule(x.id)?.state).toBe('reading')
    for (const x of [a, b, none, seen]) expect(ledger(x.id).filter(e => e.fromState === 'handled' && e.toState === 'replied')).toHaveLength(1)
  })

  it('a reply with no time (proposals, or her own edit): her AI is asked, as before', async () => {
    const { id } = sentFromAcb(null)
    expect(handle().inbox.schedule(id)?.state).toBe('reading')
    await schedules.whenIdle()
    expect(calls).toEqual([])
  })
})

describe('two of her 来た連絡 settled for the same time at once (Codex review)', () => {
  it('one event; the second sees the first and tells her', async () => {
    const a = answered()
    const b = answered()
    inbox.replyCheck(m('u-alice'), AI('u-alice'), a.id, { expectedVersion: stateOf(a.id).version, tasks: [], schedule: SLOT } as never)
    inbox.replyCheck(m('u-alice'), AI('u-alice'), b.id, { expectedVersion: stateOf(b.id).version, tasks: [], schedule: SLOT } as never)
    await schedules.whenIdle()
    expect(creates()).toHaveLength(1)
    expect([...ledger(a.id), ...ledger(b.id)].filter(e => e.action === 'calendar_conflict')).toHaveLength(1)
  })
})

describe('a retry of a write that did not happen looks at her calendar again (Codex review)', () => {
  it('Google down at the first try, a meeting of hers there by the retry: none made, she is told', async () => {
    const { id } = answered()
    createFails = ['unavailable']
    await check(id, SLOT)
    expect(handle().inbox.schedule(id)?.state).toBe('creating')
    taken.push({ userId: 'u-alice', startMs: SLOT_START, endMs: SLOT_END })
    nowMs += REPLY_SCHEDULE_LIMITS.retryMs
    await schedules.sweep('a')
    expect(events.size).toBe(0)
    expect(handle().inbox.schedule(id)?.state).toBe('skipped')
    expect(ledger(id).filter(e => e.action === 'calendar_conflict')).toHaveLength(1)
  })
})

// Owner request 2026-12-17: her reply offered times (her AI read 「proposed」); their pick is then settled by her next reply —
// the confirmation her AI drafted with the picked time, or one her AI reads — once, through the one rule (`mayReadTime`).
describe('their pick of the times her reply proposed', () => {
  const PICKED = { date: '2026-12-23', start: '10:00', end: '10:30' }
  /** Her reply with candidates read as proposals, then their pick came in and was judged 「返事が要る」 again. */
  async function picked() {
    const { first, id } = answered()
    expect(ok(await check(id, { outcome: 'proposed', ask: 1 }))).toMatchObject({ state: 'handled', schedule: 'proposed' })
    expect(handle().inbox.schedule(id)?.state).toBe('proposed')
    expect(notes(id)).toEqual([])
    nowMs += 60_000
    const pick = mail({ references: [first.messageId], threadRef: first.threadRef, occurredAt: '2026-12-16T02:00:00.000Z', subject: 'Re: 打ち合わせの日程' })
    expect(inbox.receive('a', 'u-alice', pick)).toBe('continued')
    expect(stateOf(id).state).toBe('received')
    ok(inbox.judge(m('u-alice'), AI('u-alice'), id, { expectedVersion: stateOf(id).version, outcome: 'reply', reason: '日程の確定' }))
    return { first, pick, id }
  }
  const confirmation = (first: IncomingMessage, pick: IncomingMessage) =>
    sent(first, { references: [first.messageId, pick.messageId], occurredAt: '2026-12-16T02:30:00.000Z', sentFromAcb: true } as never)

  it('the confirmation carrying the picked time: the card promises it, one event goes on her calendar', async () => {
    const { first, pick, id } = await picked()
    expect(inbox.replyTimeWouldBePut('a', 'u-alice', id, ['kitano@co-labo.example'])).toBe(true)
    inbox.receiveOwnReply('a', 'u-alice', confirmation(first, pick), PICKED)
    await schedules.whenIdle()
    expect(creates()).toHaveLength(1)
    expect(events.get(scheduleEventId('a', id))).toMatchObject({ startMs: SLOT_START, endMs: SLOT_END })
    expect(notes(id)).toEqual(['カレンダーに予定を入れました（12/23 10:00–10:30）'])
  })

  it('the same reply or their pick arriving twice: one event; a later round finds the time put and reads nothing', async () => {
    const { first, pick, id } = await picked()
    expect(inbox.receive('a', 'u-alice', pick)).toBe('duplicate')
    const reply = confirmation(first, pick)
    inbox.receiveOwnReply('a', 'u-alice', reply, PICKED)
    expect(inbox.receiveOwnReply('a', 'u-alice', reply, { ...PICKED, start: '11:00', end: '11:30' })).toBe('duplicate')
    await schedules.whenIdle()
    expect(creates()).toHaveLength(1)
    // Her AI's turn after her reply ends (the time was not asked of it), then they write again and she answers with another
    // time: the 来た連絡 has its event, nothing more is read or put.
    expect(ok(await check(id)).schedule).toBeUndefined()
    const rr = handle().records.candidates({ types: ['reply_request'] }, 100).map(r => r.id).find(r => stateOf(r).state === 'checking')!
    ok(await engine.act(m('u-alice'), AI('u-alice'), rr, 'ai_close', { expectedVersion: stateOf(rr).version, args: { close_reason: '確定した' } }))
    nowMs += 60_000
    const again = mail({ references: [pick.messageId], threadRef: first.threadRef, occurredAt: '2026-12-16T03:00:00.000Z' })
    inbox.receive('a', 'u-alice', again)
    ok(inbox.judge(m('u-alice'), AI('u-alice'), id, { expectedVersion: stateOf(id).version, outcome: 'reply', reason: '再調整' }))
    expect(inbox.replyTimeWouldBePut('a', 'u-alice', id, ['kitano@co-labo.example'])).toBe(false)
    inbox.receiveOwnReply('a', 'u-alice', sent(first, { references: [again.messageId], occurredAt: '2026-12-16T03:30:00.000Z', sentFromAcb: true } as never), { ...PICKED, start: '15:00', end: '15:30' })
    await schedules.whenIdle()
    expect(creates()).toHaveLength(1)
    expect(handle().inbox.schedule(id)?.state).toBe('created')
  })

  it('a confirmation with no time (the pick not clear): her AI is asked again; unclear → nothing put, the line says so', async () => {
    const { first, pick, id } = await picked()
    inbox.receiveOwnReply('a', 'u-alice', confirmation(first, pick), null)
    expect(handle().inbox.schedule(id)?.state).toBe('reading')
    // Asked once more: anything read for the proposals no longer counts.
    expect(ok(inbox.item(m('u-alice'), id)).replyCheck?.schedule).toEqual({ timeZone: 'Asia/Tokyo', ask: 2 })
    expect(ok(await check(id, { outcome: 'unclear', ask: 2 }))).toMatchObject({ schedule: 'skipped' })
    await schedules.whenIdle()
    expect(calls).toEqual([])
    expect(notes(id)).toEqual(['日程は読み取れませんでした'])
  })

  it('her own reply read for the pick: a time read now goes; one read for an earlier asking does not', async () => {
    const { first, pick, id } = await picked()
    inbox.receive('a', 'u-alice', sent(first, { references: [pick.messageId], occurredAt: '2026-12-16T02:30:00.000Z' }))
    expect(ok(await check(id, SLOT))).toMatchObject({ schedule: 'skipped' })
    expect(calls).toEqual([])
    const second = await picked()
    inbox.receive('a', 'u-alice', sent(second.first, { references: [second.pick.messageId], occurredAt: '2026-12-16T02:30:00.000Z' }))
    expect(ok(await check(second.id, { ...SLOT, ask: 2 }))).toMatchObject({ schedule: 'pending' })
    expect(creates()).toHaveLength(1)
  })

  it('her Sent mail of the confirmation seen first, ACB\'s word of the send after: the picked time still goes', async () => {
    const { first, pick, id } = await picked()
    const reply = confirmation(first, pick)
    inbox.receive('a', 'u-alice', { ...reply, sentFromAcb: undefined } as never)
    expect(handle().inbox.schedule(id)?.state).toBe('reading')
    expect(inbox.receiveOwnReply('a', 'u-alice', reply, PICKED)).toBe('duplicate')
    await schedules.whenIdle()
    expect(creates()).toHaveLength(1)
    expect(events.get(scheduleEventId('a', id))).toMatchObject({ startMs: SLOT_START, endMs: SLOT_END })
  })

  it('their pick arriving while her AI still checks the proposals: it goes back to her AI to judge, never left unseen', async () => {
    const { first, id } = answered()
    expect(stateOf(id).state).toBe('replied')
    inbox.receive('a', 'u-alice', mail({ references: [first.messageId], threadRef: first.threadRef, occurredAt: '2026-12-16T02:00:00.000Z' }))
    expect(stateOf(id).state).toBe('replied')
    expect(ok(await check(id, { outcome: 'proposed', ask: 1 }))).toMatchObject({ state: 'received', schedule: 'proposed' })
    expect(stateOf(id).state).toBe('received')
  })

  it('someone else of theirs picks: the card promises only for a reply to both the first writer and the picker, as is then seen', async () => {
    const { first, id } = answered()
    ok(await check(id, { outcome: 'proposed', ask: 1 }))
    const pick = mail({ references: [first.messageId], threadRef: first.threadRef, occurredAt: '2026-12-16T02:00:00.000Z', from: { address: 'sato@co-labo.example' } })
    inbox.receive('a', 'u-alice', pick)
    ok(inbox.judge(m('u-alice'), AI('u-alice'), id, { expectedVersion: stateOf(id).version, outcome: 'reply', reason: '日程の確定' }))
    expect(inbox.replyTimeWouldBePut('a', 'u-alice', id, ['sato@co-labo.example'])).toBe(false)
    expect(inbox.replyTimeWouldBePut('a', 'u-alice', id, ['kitano@co-labo.example'])).toBe(false)
    expect(inbox.replyTimeWouldBePut('a', 'u-alice', id, ['kitano@co-labo.example', 'sato@co-labo.example'])).toBe(true)
    // Each writer is kept as a digest, never the address (the inbox's tables hold pointers and times only).
    const kept = handle().inbox.messagesOf(id).filter(x => x.direction === 'in').map(x => x.fromDigest)
    expect(kept).toHaveLength(2)
    expect(new Set(kept).size).toBe(2)
    for (const k of kept) expect(k).toMatch(/^sha256:[0-9a-f]{64}$/)
    inbox.receiveOwnReply('a', 'u-alice', sent(first, { references: [pick.messageId], to: [{ address: 'sato@co-labo.example' }], occurredAt: '2026-12-16T02:30:00.000Z', sentFromAcb: true } as never), PICKED)
    expect(handle().inbox.schedule(id)?.state).toBe('proposed')
    inbox.receiveOwnReply('a', 'u-alice', sent(first, { references: [pick.messageId], to: [{ address: 'kitano@co-labo.example' }, { address: 'sato@co-labo.example' }], occurredAt: '2026-12-16T02:40:00.000Z', sentFromAcb: true } as never), PICKED)
    await schedules.whenIdle()
    expect(creates()).toHaveLength(1)
  })

  it('a Sent mail of hers written before their newer mail ends nothing, also with 「社内の誰かが返信したとき」 = 終わりにする', () => {
    ok(inbox.update(m('u-admin'), { memberReply: 'close' }))
    const first = mail()
    inbox.receive('a', 'u-alice', first)
    const row = interactions().find(r => JSON.parse(stateOf(r.id).fields).message_id === first.messageId)!
    const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), row.id, { expectedVersion: 1, outcome: 'reply', reason: '日程の相談' })).replyRequestId!
    inbox.receive('a', 'u-alice', mail({ references: [first.messageId], threadRef: first.threadRef, occurredAt: '2026-12-16T01:20:00.000Z' }))
    inbox.receive('a', 'u-alice', sent(first, { occurredAt: '2026-12-16T01:10:00.000Z' }))
    expect(stateOf(rr).state).not.toBe('closed')
    expect(handle().inbox.schedule(row.id)).toBeNull()
  })

  it('their pick sent back to her AI, then a Sent mail of hers written before it is reported: the pick is still to be judged', async () => {
    const { first, id } = answered()
    inbox.receive('a', 'u-alice', mail({ references: [first.messageId], threadRef: first.threadRef, occurredAt: '2026-12-16T02:00:00.000Z' }))
    expect(ok(await check(id, { outcome: 'proposed', ask: 1 }))).toMatchObject({ state: 'received', schedule: 'proposed' })
    inbox.receive('a', 'u-alice', sent(first, { occurredAt: '2026-12-16T01:50:00.000Z' }))
    expect(stateOf(id).state).toBe('received')
  })

  it('her Sent copy first, then a correction of hers, then ACB\'s late word of the first: the first time is not put', async () => {
    const { first, pick, id } = await picked()
    const reply = confirmation(first, pick)
    inbox.receive('a', 'u-alice', { ...reply, sentFromAcb: undefined } as never)
    nowMs += 60_000
    inbox.receive('a', 'u-alice', sent(first, { references: [pick.messageId], occurredAt: '2026-12-16T02:45:00.000Z' }))
    expect(inbox.receiveOwnReply('a', 'u-alice', reply, PICKED)).toBe('duplicate')
    await schedules.whenIdle()
    expect(calls).toEqual([])
    expect(handle().inbox.schedule(id)?.state).toBe('reading')
  })

  it('proposals read for a reading she was asked before another reply of hers: not taken (as a stale time)', async () => {
    const { first, id } = answered()
    inbox.receive('a', 'u-alice', sent(first, { occurredAt: '2026-12-16T01:40:00.000Z' }))
    expect(ok(await check(id, { outcome: 'proposed', ask: 1 }))).toMatchObject({ schedule: 'skipped' })
    expect(handle().inbox.schedule(id)?.state).toBe('skipped')
  })
})
