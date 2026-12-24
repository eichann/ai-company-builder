/**
 * Retention reaches every way a draft ends (outbound-mail.md "Retention"; hole found 2026-12-17): a reply draft the inbox
 * put away — 「もう返した」, her reply seen in the thread, a newer message of theirs — got no `finished_at`, so its body and
 * files were kept for ever. Real SQLite handle, the service writer, the inbox and the mail service's `cleanupBodies` with a
 * clock of its own.
 *
 * Guards (each mutation-checked):
 * - every transition into an ending of `SERVICE_TRANSITIONS.outbound_message`, made without the mail service's finish,
 *   loses its body 30 days after it, and the inbox's three ways do too; a draft brought back keeps it;
 * - the clock is the move into the ending, not a later write that changes no state;
 * - a draft that ended is not idle: its files stay until its body goes (an undo inside the 30 days finds them);
 * - a put-away draft whose body is gone is not offered for ［戻す］ on the contact's card;
 * - an ended draft whose body went another way (an operator's erasure) is idle again, so its files still go;
 * - a draft brought back after the pass read it is kept (asked again inside the deletion's transaction).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createRecordEngine, createServiceRecordWriter, type RecordEngine, type ServiceActor } from '../../src/services/record-engine'
import { createIdentityService } from '../../src/services/identities'
import { createInboxService, type InboxService } from '../../src/services/mail/inbox'
import { createContactThreads, type ContactThreads } from '../../src/services/mail/contact-threads'
import { createOutboundMailService, ENDED_STATES } from '../../src/services/mail/outbound-mail'
import type { Member } from '../../src/services/access'
import { defaultTaskSettings } from '../../../shared/core/task-settings'
import { coreTypeDefinitions, SERVICE_TRANSITIONS } from '../../../shared/core/core-types'
import type { IncomingMessage } from '../../../shared/types/inbox'
import { concernedOver } from '../helpers/concerned'

const TS = '2026-11-02T00:00:00.000Z'
const DAY = 24 * 3600_000
const EMAILS: Record<string, string> = { 'u-alice': 'alice@acme.example', 'u-bob': 'bob@acme.example' }
const MEMBERS = Object.keys(EMAILS)

let conn: Database.Database
let source: CompanyDataSource
let inbox: InboxService
let contacts: ContactThreads
let engine: RecordEngine
let writer: ReturnType<typeof createServiceRecordWriter>
let nowMs = 0
let n = 0

const m = (userId: string): Member => ({ companyId: 'a', userId, role: 'member' })
const AI = (userId: string): ServiceActor => ({ id: userId, kind: 'ai', source: 'claude-code', conversationId: 'conv-1', runId: null })
const INBOX: ServiceActor = { id: 'acb:inbox', kind: 'external', source: 'inbox' }
const handle = () => source.forCompany('a')
const stateOf = (id: string) => handle().records.states([id])[0]
const at = (minute: number) => new Date(Date.parse('2026-11-02T01:00:00.000Z') + minute * 60_000).toISOString()
const tick = (minute: number) => { nowMs = Date.parse(at(minute)) }
const bodyGone = (id: string) => handle().outbound.mail(id)?.bodyDeletedAt !== null
const FILE = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 1, 2, 3])

function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}

/** A mail from Tanaka to Alice in Gmail conversation `thread`. */
function mail(thread: string, minute: number, over: Partial<IncomingMessage> = {}): IncomingMessage {
  const k = ++n
  return {
    channel: 'email', messageId: `<m${k}@client.example>`, sourceRef: `gmail:m${k}`, threadRef: `gmail:${thread}`,
    occurredAt: at(minute), subject: `お見積りのお願い ${k}`,
    from: { address: 'tanaka@client.example', name: '田中' }, to: [{ address: 'alice@acme.example' }], cc: [], ...over,
  }
}

/** Alice's 来た連絡 in `thread`, judged 「返事が要る」: its id and its 返事のお願い. */
function contact(thread: string): { id: string; rr: string } {
  const msg = mail(thread, 0)
  expect(inbox.receive('a', 'u-alice', msg)).toBe('created')
  const id = handle().inbox.message('email', msg.messageId)!.interactionId
  const rr = ok(inbox.judge(m('u-alice'), AI('u-alice'), id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })).replyRequestId!
  return { id, rr }
}

/** A reply draft by her AI (its `interaction` link), its mail row and one file, as the mail service keeps them. */
function draft(interactionId: string | null): string {
  const d = writer.create('a', {
    type: 'outbound_message', title: 'Re: お見積り', personalOwner: 'u-alice',
    fields: { assignee: 'u-alice', requested_by: 'u-alice', channel: 'email' }, links: interactionId ? { interaction: [interactionId] } : {},
    actor: AI('u-alice'), note: '', quiet: true,
  })
  if (!d.ok) throw new Error(d.reason)
  const outbound = handle().outbound
  outbound.insertMail({ messageId: d.record.id, authorId: 'u-alice', fromEmail: EMAILS['u-alice'], meetingId: null, bundleId: null, createdAt: TS, finishedAt: null, bodyDeletedAt: null })
  outbound.putAttachment({ messageId: d.record.id, sha256: 'f'.repeat(64), name: 'a.pdf', size: FILE.byteLength, bytes: FILE, addedBy: 'u-alice', addedAt: TS })
  return d.record.id
}

function move(id: string, to: string | null, action = 'test_move') {
  const r = writer.transition('a', { recordId: id, action, expectedVersion: stateOf(id).version, to, actor: INBOX, quiet: true })
  if (!r.ok) throw new Error(r.reason)
}

/** The mail service's retention, its clock `days` after now (`companyData`: another view of the same database). */
function cleanupAfter(days: number, companyData: CompanyDataSource = source) {
  const later = nowMs + days * DAY
  const clock = { nowMs: () => later, now: () => new Date(later).toISOString() }
  return createOutboundMailService({
      corrections: { sendRefusal: () => null, standsFor: (_co, id) => id, chainOf: (_co, runId) => [runId] },
    dailySendLimit: 300, companyData, transactions: sqliteTransactions(conn), clock, ids: { newId: () => 'x', newToken: () => 'x' },
    writer, roleOf: () => 'member', digest: () => '', members: () => [], meetingAttendees: async () => null,
    bundleContacts: async () => ({ ok: false, reason: 'x' }), mail: {} as never, companyIds: () => ['a'],
    payloads: { clearBodies: () => {} } as never,
  }).cleanupBodies()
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
  const roleOf = (_co: string, userId: string) => (MEMBERS.includes(userId) ? 'member' : null)
  writer = createServiceRecordWriter({ companyData: source, transactions: sqliteTransactions(conn), clock, ids, isMember: (co, u) => roleOf(co, u) !== null, roleOf, notify: () => {} })
  const identities = createIdentityService({ companyData: source, transactions: sqliteTransactions(conn), clock, ids, concerned: concernedOver(source) })
  inbox = createInboxService({
    companyData: source, concerned: concernedOver(source), clock, ids, writer, transactions: sqliteTransactions(conn),
    resolveAddress: (member, address) => identities.resolveAddress(member, address), roleOf,
    memberAddresses: () => MEMBERS.map(u => ({ userId: u, email: EMAILS[u] })), taskSettings: () => defaultTaskSettings(),
  })
  engine = createRecordEngine({
    concerned: concernedOver(source), companyData: source, transactions: sqliteTransactions(conn), clock, ids,
    files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
    managedFolders: () => [], isMember: (co, u) => roleOf(co, u) !== null, roleOf, notify: () => {},
    afterAct: (co, change) => inbox.afterAct(co, change),
  })
  contacts = createContactThreads({ companyData: source, engine, concerned: concernedOver(source) })
  conn.prepare("INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES ('a', 'a', 'a', 'u-alice', ?, ?)").run(TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('root', 'a', '', 'company', ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('root-r', 'root', 'everyone', NULL, 1, 1, ?)").run(TS)
  handle().records.setEnabled(true, 'u-alice', TS)
  ensureCoreTypes(handle().records, TS)
})

describe('retention reaches every way a draft ends', () => {
  it('the states that end a draft are exactly the type\'s final ones', () => {
    const def = coreTypeDefinitions().find(d => d.name === 'outbound_message')!
    expect([...ENDED_STATES].sort()).toEqual([...def.final].sort())
  })

  it('every transition into an ending and the inbox\'s three ways lose the body 30 days later; one brought back keeps it', async () => {
    const final = new Set(coreTypeDefinitions().find(d => d.name === 'outbound_message')!.final)
    const ended: Record<string, string> = {}
    // Every way the type allows (SERVICE_TRANSITIONS: outbound_message changes state only through services).
    for (const t of SERVICE_TRANSITIONS.outbound_message) {
      if (!final.has(t.to)) continue
      for (const from of t.from) {
        const d = draft(null)
        if (from !== 'draft') move(d, from)
        move(d, t.to)
        ended[`${from}→${t.to}`] = d
      }
    }
    expect(Object.keys(ended).sort()).toEqual(['draft→discarded', 'draft→sent', 'unknown→discarded', 'unknown→sent'])
    // The inbox's own: a newer message of theirs (draft_tidied), her reply seen, 「もう返した」 (member_replied).
    const a = contact('t1')
    ended.newerMessage = draft(a.id)
    tick(5)
    inbox.receive('a', 'u-alice', mail('t1', 5))
    const b = contact('t2')
    ended.herReply = draft(b.id)
    tick(6)
    inbox.receive('a', 'u-alice', mail('t2', 6, { from: { address: 'alice@acme.example' }, to: [{ address: 'tanaka@client.example' }], outgoing: true }))
    const c = contact('t3')
    ended.repliedElsewhere = draft(c.id)
    ok(await engine.act(m('u-alice'), { id: 'u-alice', kind: 'human', source: null }, c.rr, 'replied_elsewhere', { expectedVersion: stateOf(c.rr).version, note: '電話で返した' }))
    for (const [how, id] of Object.entries(ended)) {
      expect(stateOf(id).state, how).toMatch(/^(sent|discarded)$/)
      expect(handle().outbound.mail(id)?.finishedAt, how).toBeNull()
    }
    const back = draft(null)
    move(back, 'discarded')
    move(back, 'draft')

    expect(cleanupAfter(29).deleted).toBe(0)
    for (const [how, id] of Object.entries(ended)) expect(bodyGone(id), how).toBe(false)
    expect(cleanupAfter(31).deleted).toBe(Object.keys(ended).length)
    for (const [how, id] of Object.entries(ended)) {
      expect(bodyGone(id), how).toBe(true)
      expect(handle().outbound.attachment(id, 'f'.repeat(64))?.bytes, how).toBeNull()
    }
    expect(bodyGone(back)).toBe(false)
    expect(cleanupAfter(32).deleted).toBe(0)
  })

  it('the clock is the move into the ending: a later write that changes no state does not start it again', () => {
    const d = draft(null)
    move(d, 'discarded')
    tick(29 * 24 * 60)
    move(d, null, 'draft_maybe_stale')
    tick(0)
    expect(cleanupAfter(31).deleted).toBe(1)
    expect(bodyGone(d)).toBe(true)
  })

  it('a draft that ended is not idle: its files stay until its body goes, and ［戻す］ within the 30 days finds them', () => {
    const { id } = contact('t4')
    const put = draft(id)
    const idle = draft(null)
    tick(5)
    inbox.receive('a', 'u-alice', mail('t4', 5))
    expect(stateOf(put).state).toBe('discarded')
    // Neither has a version made in the last 90 days (none at all here): the draft's files go as idle, the put-away one's
    // stay — it ended a day ago, and its files go with its body 30 days after that.
    const r = cleanupAfter(1)
    expect(r.deleted).toBe(0)
    expect(handle().outbound.attachment(put, 'f'.repeat(64))?.bytes).not.toBeNull()
    expect(handle().outbound.attachment(idle, 'f'.repeat(64))?.bytes).toBeNull()
    const back = ok(inbox.restoreDraft(m('u-alice'), id, put, { expectedVersion: stateOf(put).version }))
    expect(back.state).toBe('draft')
    expect(handle().outbound.attachment(put, 'f'.repeat(64))?.bytes).not.toBeNull()
  })

  it('a put-away draft whose body is gone is not offered for ［戻す］ on the contact\'s card', () => {
    const { id } = contact('t5')
    const put = draft(id)
    tick(5)
    inbox.receive('a', 'u-alice', mail('t5', 5))
    expect(ok(contacts.view(m('u-alice'), id)).tidiedDrafts).toEqual([{ id: put, version: stateOf(put).version }])
    cleanupAfter(31)
    expect(bodyGone(put)).toBe(true)
    expect(ok(contacts.view(m('u-alice'), id)).tidiedDrafts).toBeUndefined()
  })

  it('an ended draft whose body went another way (an operator\'s erasure) is idle again: its files still go', () => {
    const d = draft(null)
    move(d, 'discarded')
    handle().outbound.markBodyDeleted(d, at(1))
    cleanupAfter(1)
    expect(handle().outbound.attachment(d, 'f'.repeat(64))?.bytes).toBeNull()
  })

  it('a draft brought back after the pass read it is kept: asked again inside the deletion\'s transaction', () => {
    const d = draft(null)
    move(d, 'discarded')
    move(d, 'draft')
    // The pass's first read still sees it discarded (another process brought it back right after).
    let first = true
    const stale: CompanyDataSource = {
      ...source,
      forCompany: (co: string) => {
        const h = source.forCompany(co)
        return { ...h, records: { ...h.records, states: (ids: string[]) => {
          const rows = h.records.states(ids)
          if (!first) return rows
          first = false
          return rows.map(r => ({ ...r, state: 'discarded' }))
        } } } as typeof h
      },
    } as CompanyDataSource
    expect(cleanupAfter(31, stale).deleted).toBe(0)
    expect(bodyGone(d)).toBe(false)
  })
})
