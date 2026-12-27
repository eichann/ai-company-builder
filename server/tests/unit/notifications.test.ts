/**
 * Notices (知らせ, stage 2 S5, `.claude/rules/notifications.md`) on the real
 * schema, the real state engine and the real push channel, wired as in
 * composition.ts.
 *
 * Guards (each fails when its check in services/notifications.ts or the
 * company handle is removed):
 * - a member never receives — nor marks read — another member's notices;
 * - another company's notices are never listed or changed through this one;
 * - the push carries only `{ kind: 'notifications', version }`, to the told
 *   members of that company, never the actor;
 * - a notice disappears when the member can no longer read the record;
 * - the read state is the server's: a second PC sees it and is told;
 * - the owner's default kinds (E-25), and a member's switch;
 * - overdue (once per due, to the requester only) and a stuck AI turn (24 h,
 *   once per version) are computed when read.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createRecordEngine, createServiceRecordWriter, type RecordChange, type RecordEngine, type ServiceRecordWriter } from '../../src/services/record-engine'
import { createNotificationService, jobOccurrenceText, type NotificationService } from '../../src/services/notifications'
import { createPushChannel, type PushChannel } from '../../src/services/push-channel'
import type { Member } from '../../src/services/access'
import type { PushEvent } from '../../../shared/types/agent-stop'
import { canonicalTypeJson, parseTypeFile } from '../../../shared/core/record-types'
import { INBOX_ACTIONS, INBOX_ACTOR } from '../../../shared/core/core-types'
import { concernedOver } from '../helpers/concerned'

const TS = '2026-11-01T00:00:00.000Z'
const MEMBERS: Record<string, string[]> = {
  a: ['u-owner', 'u-alice', 'u-bob', 'u-carol', 'u-mallory'],
  b: ['u-owner', 'u-alice', 'u-bob', 'u-zed'],
}
let conn: Database.Database
let source: CompanyDataSource
let engine: RecordEngine
let writer: ServiceRecordWriter
let notices: NotificationService
let push: PushChannel
let nowMs: number

const m = (userId: string, co = 'a'): Member => ({ companyId: co, userId, role: userId === 'u-owner' ? 'owner' : 'member' })
const HUMAN = { kind: 'human' as const }
const AI = { kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-1' }

function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}

/** A job only the AI moves (`run` is `who: [ai]`), requested of someone: 「AI の番」. */
const JOB_TYPE = `---
label: 下ごしらえ
version: 1
storage: server
implements: [work]
fields:
  requested_by: { label: 依頼した人, kind: person, source: server }
  assignee:     { label: 担当, kind: person, source: server }
  next_actor:   { label: 次に動く人, kind: person, source: server }
  waiting_on:   { label: 待っているもの, kind: text, source: server }
  due:          { label: 期限, kind: date, source: server }
states: [queued, done]
initial: queued
final: [done]
actions:
  run: { label: 進める, from: [queued], to: done, who: [ai] }
---
`

function company(id: string) {
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, id, 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '', 'company', ?)").run(`${id}-root`, id, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'everyone', NULL, 1, 1, ?)").run(`${id}-root-r`, `${id}-root`, TS)
  // 経理: everyone reads, until a rule closes it to someone.
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '経理', 'folder', ?)").run(`${id}-acc`, id, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'everyone', NULL, 1, 1, ?)").run(`${id}-acc-e`, `${id}-acc`, TS)
  const records = source.forCompany(id).records
  records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records, TS)
  const job = parseTypeFile('job', JOB_TYPE)
  if (!job.ok) throw new Error(job.errors.join())
  records.insertTypeVersion({ name: 'job', version: 1, definition: canonicalTypeJson(job.definition), source: 'plugin', commitSha: null, createdAt: TS })
}

function closeAccounting(userId: string, co = 'a') {
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'user', ?, 0, 0, ?)").run(`${co}-acc-${userId}`, `${co}-acc`, userId, TS)
}

/** A task alice asked bob for, to be checked first (so bob finishes it on someone's OK), started (version 2). */
async function startedTask(opts: { folder?: string; co?: string; title?: string; due?: string } = {}) {
  const co = opts.co ?? 'a'
  const t = ok(engine.create(m('u-alice', co), HUMAN, {
    type: 'task', title: opts.title ?? '提案書を作る', ...(opts.folder ? { folder: opts.folder } : {}),
    fields: { assignee: 'u-bob', when_done: 'check', ...(opts.due ? { due: opts.due } : {}) },
  })).record
  ok(await engine.act(m('u-bob', co), HUMAN, t.id, 'start', { expectedVersion: 1 }))
  return t
}

const list = (userId: string, co = 'a', service = notices) => ok(service.list(m(userId, co)))

/** The events one open connection (one PC) of this member receives. */
function subscribe(co: string, userId: string): PushEvent[] {
  const got: PushEvent[] = []
  const r = push.open(co, userId, { send: e => got.push(e) })
  if (!r.ok) throw new Error(r.reason)
  return got
}

/** The company's acceptance setting for the engine (team mode: every request waits for 引き受ける). */
let autoAccepts: ((companyId: string) => boolean) | undefined

function wire() {
  const shared = {
    companyData: source,
    transactions: sqliteTransactions(conn),
    clock: { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs },
    ids: { newId: () => crypto.randomUUID(), newToken: () => crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '') },
  }
  const roleOf = (co: string, userId: string) => ((MEMBERS[co] ?? []).includes(userId) ? (userId === 'u-owner' ? 'owner' : 'member') : null)
  const service = createNotificationService({
    ...shared,
    concerned: concernedOver(shared.companyData),
    roleOf,
    accounts: { byIds: ids => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id.replace('u-', '').replace(/^./, c => c.toUpperCase()) }])) },
    push: (companyId, userIds) => push.notify(companyId, userIds, { kind: 'notifications', version: shared.ids.newToken().slice(0, 32) }),
    membersOf: co => MEMBERS[co] ?? [],
  })
  const notify = (companyId: string, userIds: string[], change?: RecordChange) => {
    push.notify(companyId, userIds, { kind: 'records', version: shared.ids.newToken().slice(0, 32) })
    if (change) service.recordChange(companyId, userIds, change)
  }
  const isMember = (co: string, userId: string) => (MEMBERS[co] ?? []).includes(userId)
  engine = createRecordEngine({ ...shared, concerned: concernedOver(shared.companyData), files: { appendHistoryLine: async () => true, fileAtCommit: async () => true }, managedFolders: () => [], isMember, roleOf, notify, ...(autoAccepts ? { autoAccepts } : {}) })
  writer = createServiceRecordWriter({ ...shared, isMember, roleOf, notify })
  return service
}

beforeEach(() => {
  nowMs = Date.parse('2026-11-02T01:00:00.000Z')
  autoAccepts = undefined
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  push = createPushChannel()
  notices = wire()
  company('a')
  company('b')
})

describe('notices from the engine', () => {
  it('the owner’s default kinds: the requester and the OK-giver are told, never the actor', async () => {
    const t = await startedTask()
    ok(await engine.act(m('u-bob'), HUMAN, t.id, 'set_due', { expectedVersion: 2, args: { due: '2026-11-20T15:00' } }))
    ok(await engine.act(m('u-bob'), HUMAN, t.id, 'complete', { expectedVersion: 3, ok: { by: 'u-carol' } }))

    const alice = list('u-alice')
    expect(alice.unread).toBe(2)
    expect(alice.items.map(i => [i.kind, i.text])).toEqual([
      ['request_done', 'Bobさんが「提案書を作る」を完了にしました'],
      ['due_changed', 'Bobさんが「提案書を作る」の期限を11月20日 15:00に変えました'],
    ])
    expect(list('u-carol').items.map(i => [i.kind, i.text])).toEqual([['ok_completed', 'Bobさんが「提案書を作る」を、あなたの OK で完了にしました']])
    // bob was asked (create: on by default) and acted on the rest himself.
    expect(list('u-bob').items.map(i => [i.kind, i.text])).toEqual([['asked', 'Aliceさんから「提案書を作る」を頼まれました']])
  })

  it('task v5: 受けられない comes back to the requester (on by default); the AI’s preparation tells the assignee', async () => {
    const t = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '見積書', fields: { assignee: 'u-bob' } })).record
    ok(await engine.act(m('u-bob'), HUMAN, t.id, 'decline', { expectedVersion: 1, note: '今週は手が空きません' }))
    expect(list('u-alice').items.map(i => [i.kind, i.text])).toEqual([['request_returned', 'Bobさんが「見積書」をあなたに戻しました（受けられない）']])

    const p = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '下調べ', state: 'preparing', fields: { assignee: 'u-bob' } })).record
    expect(p.state).toBe('preparing')
    ok(notices.setSettings(m('u-bob'), { kinds: { others: true } }))
    // While it is the AI's turn nobody is told; the AI's hand-over tells the assignee.
    expect(list('u-bob').items.map(i => i.recordId)).not.toContain(p.id)
    ok(await engine.act(m('u-alice'), { kind: 'ai' as const, source: 'claude-code' }, p.id, 'finish_prep', { expectedVersion: 1, args: { prep_summary: '空きを確かめました' } }))
    expect(list('u-bob').items.filter(i => i.recordId === p.id).map(i => i.text)).toEqual(['Aliceさんから「下調べ」を頼まれました（AI が用意しました）'])
  })

  it('an approval’s result is the requester’s notice', async () => {
    const created = writer.create('a', {
      type: 'approval', title: '金額の変更', folder: null, fields: { requested_by: 'u-alice', assignee: 'u-bob', operation: 'hubspot.update_deal', payload_hash: 'sha256:aa', payload_version: 1 },
      actor: { id: 'u-alice', kind: 'human', source: null },
    })
    if (!created.ok) throw new Error(created.reason)
    const r = writer.transition('a', { recordId: created.record.id, action: 'approve', expectedVersion: 1, to: 'approved', actor: { id: 'u-bob', kind: 'human', source: null }, notify: ['u-alice'] })
    expect(r.ok).toBe(true)
    expect(list('u-alice').items.map(i => [i.kind, i.text])).toEqual([['approval_result', '「金額の変更」が承認されました（Bobさん）']])
  })

  it('a member never receives, nor marks read, another member’s notices', async () => {
    const t = await startedTask()
    ok(await engine.act(m('u-bob'), HUMAN, t.id, 'complete', { expectedVersion: 2, ok: { by: 'u-carol' } }))
    const aliceIds = list('u-alice').items.map(i => i.id)
    expect(aliceIds).toHaveLength(1)
    for (const other of ['u-mallory', 'u-carol', 'u-owner']) {
      expect(list(other).items.map(i => i.id)).not.toContain(aliceIds[0])
      expect(ok(notices.markRead(m(other), { ids: aliceIds }))).toEqual({ changed: 0 })
    }
    expect(list('u-alice').unread).toBe(1)
  })

  it('another company’s notices are not listed or changed through this one', async () => {
    const t = await startedTask({ co: 'b' })
    // u-alice is a member of both: her notice from b is not hers in a.
    ok(await engine.act(m('u-bob', 'b'), HUMAN, t.id, 'set_due', { expectedVersion: 2, args: { due: '2026-11-20' } }))
    const inB = list('u-alice', 'b')
    expect(inB.items.map(i => i.kind)).toEqual(['due_changed'])
    expect(list('u-alice', 'a').items).toEqual([])
    expect(ok(notices.markRead(m('u-alice', 'a'), { ids: [inB.items[0].id] }))).toEqual({ changed: 0 })
    expect(ok(notices.markRead(m('u-alice', 'a'), { all: true }))).toEqual({ changed: 0 })
    expect(list('u-alice', 'b').unread).toBe(1)
  })

  it('the push carries only kind + version, to the told members of that company', async () => {
    const aliceA = subscribe('a', 'u-alice')
    const aliceB = subscribe('b', 'u-alice')
    const bob = subscribe('a', 'u-bob')
    const mallory = subscribe('a', 'u-mallory')
    const t = await startedTask({ title: '社外秘の提案書' })
    ok(await engine.act(m('u-bob'), HUMAN, t.id, 'complete', { expectedVersion: 2, ok: { note: '先方からメールで了承' } }))
    const told = aliceA.filter(e => e.kind === 'notifications')
    expect(told).toHaveLength(1)
    for (const e of told) {
      expect(Object.keys(e).sort()).toEqual(['kind', 'version'])
      expect(e.version).toMatch(/^[0-9a-f]{32}$/)
    }
    expect(JSON.stringify(aliceA)).not.toMatch(/社外秘|先方|task-/)
    expect(aliceB).toEqual([])
    expect(mallory).toEqual([])
    // bob was asked (one signal) and then acted: his own act tells him nothing more.
    expect(bob.filter(e => e.kind === 'notifications')).toHaveLength(1)
    // A writer that names the actor (a plugin's write done for bob): bob is still not told.
    const entry = source.forCompany('a').records.ledger(t.id).at(-1)!
    notices.recordChange('a', ['u-bob'], { type: 'task', entry, fields: {} })
    expect(bob.filter(e => e.kind === 'notifications')).toHaveLength(1)
    ok(notices.setSettings(m('u-bob'), { kinds: { others: true } }))
    expect(list('u-bob').items.map(i => i.version)).not.toContain(entry.version)
  })

  it('an owner-only record’s notices reach its owner alone — never another member, nor an owner/admin', async () => {
    const t = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '自分用：歯医者の予約', personal: true, fields: { assignee: 'u-alice' } })).record
    for (const u of ['u-alice', 'u-bob', 'u-owner']) ok(notices.setSettings(m(u), { kinds: { others: true } }))
    const ownerPc = subscribe('a', 'u-owner')
    const bobPc = subscribe('a', 'u-bob')
    // A writer naming everyone (an outside system's change, so the owner is not the actor).
    const entry = { ...source.forCompany('a').records.ledger(t.id).at(-1)!, actorId: 'hubspot', actorKind: 'external' as const }
    notices.recordChange('a', ['u-alice', 'u-bob', 'u-owner'], { type: 'task', entry, fields: { assignee: 'u-alice', requested_by: 'u-alice' } })
    expect(list('u-alice').items.map(i => i.recordId)).toEqual([t.id])
    for (const other of ['u-bob', 'u-owner']) {
      expect(list(other)).toEqual({ available: true, unread: 0, items: [] })
      expect(JSON.stringify(list(other))).not.toMatch(/歯医者/)
    }
    // No signal either, and no row to find later.
    expect([...ownerPc, ...bobPc].filter(e => e.kind === 'notifications')).toEqual([])
    expect(conn.prepare("SELECT user_id FROM notifications WHERE record_id = ?").all(t.id)).toEqual([{ user_id: 'u-alice' }])
  })

  it('a notice disappears when the member can no longer read the record', async () => {
    const t = await startedTask({ folder: '経理' })
    ok(await engine.act(m('u-bob'), HUMAN, t.id, 'complete', { expectedVersion: 2, ok: { by: 'u-carol' } }))
    expect(list('u-carol').unread).toBe(1)
    closeAccounting('u-carol')
    const after = list('u-carol')
    expect(after).toEqual({ available: true, unread: 0, items: [] })
    expect(JSON.stringify(after)).not.toMatch(/提案書|経理/)
    // The company's records turned off: no bell at all.
    source.forCompany('a').records.setEnabled(false, 'u-owner', TS)
    expect(list('u-alice')).toEqual({ available: false, unread: 0, items: [] })
  })

  it('the read state is the server’s: a second PC sees it and is told', async () => {
    const t = await startedTask()
    ok(await engine.act(m('u-bob'), HUMAN, t.id, 'complete', { expectedVersion: 2, ok: { by: 'u-carol' } }))
    const pc2 = subscribe('a', 'u-alice')
    const secondPc = wire()
    const id = list('u-alice').items[0].id
    expect(ok(notices.markRead(m('u-alice'), { ids: [id] }))).toEqual({ changed: 1 })
    expect(pc2.filter(e => e.kind === 'notifications')).toHaveLength(1)
    expect(list('u-alice', 'a', secondPc)).toMatchObject({ unread: 0, items: [{ id, read: true }] })
    // Malformed bodies are refused.
    for (const body of [null, [], {}, { ids: 'x' }, { all: false }, { all: true, ids: [] }, { ids: Array(201).fill('x') }]) {
      expect(notices.markRead(m('u-alice'), body)).toMatchObject({ ok: false, kind: 'bad-request' })
    }
  })

  it('a member’s switches are kept on the server; an unknown kind is refused', () => {
    expect(ok(notices.settings(m('u-alice'))).kinds).toMatchObject({ request_done: true, approval_result: true, due_changed: true, others: false })
    ok(notices.setSettings(m('u-alice'), { kinds: { due_changed: false } }))
    expect(ok(wire().settings(m('u-alice'))).kinds).toMatchObject({ due_changed: false, request_done: true })
    expect(ok(notices.settings(m('u-bob'))).kinds.due_changed).toBe(true)
    expect(ok(notices.settings(m('u-alice', 'b'))).kinds.due_changed).toBe(true)
    for (const body of [{ kinds: { nope: true } }, { kinds: { due_changed: 'no' } }, { kinds: [] }, {}]) {
      expect(notices.setSettings(m('u-alice'), body)).toMatchObject({ ok: false, kind: 'bad-request' })
    }
  })
})

describe('notices computed when read', () => {
  it('overdue: once per due, to the requester only, the next business morning (company clock)', async () => {
    await startedTask({ due: '2026-11-02' })
    // 2026-11-02 10:00 in Japan: the day is not over.
    expect(list('u-alice').items).toEqual([])
    nowMs = Date.parse('2026-11-02T15:00:00.000Z') // 11-03 00:00 in Japan (文化の日: no business morning yet)
    expect(list('u-alice').items).toEqual([])
    nowMs = Date.parse('2026-11-03T23:59:00.000Z') // 11-04 08:59 in Japan
    expect(list('u-alice').items).toEqual([])
    nowMs = Date.parse('2026-11-04T00:00:00.000Z') // 11-04 09:00 in Japan
    expect(list('u-alice').items.map(i => [i.kind, i.text])).toEqual([['overdue', '「提案書を作る」が期限（11月2日）を過ぎています']])
    expect(list('u-alice').items).toHaveLength(1)
    expect(list('u-bob').items.filter(i => i.kind !== 'asked')).toEqual([])
    // Their own task (requester = assignee) is no notice.
    ok(engine.create(m('u-carol'), HUMAN, { type: 'task', title: '自分の', fields: { assignee: 'u-carol', due: '2026-11-01' } }))
    expect(list('u-carol').items).toEqual([])
  })

  it('a stuck AI turn: after 24 h, to the requester, once per version', () => {
    ok(engine.create(m('u-alice'), HUMAN, { type: 'job', title: '下ごしらえ', fields: { assignee: 'u-bob' } }))
    nowMs += 23 * 3600_000
    expect(list('u-alice').items).toEqual([])
    nowMs += 2 * 3600_000
    expect(list('u-alice').items.map(i => i.kind)).toEqual(['ai_turn_stuck'])
    nowMs += 48 * 3600_000
    expect(list('u-alice').items).toHaveLength(1)
    expect(list('u-bob').items.filter(i => i.kind !== 'asked')).toEqual([])
  })
})

describe('a business record’s AI turn that is stuck and that nobody else asked for', () => {
  const CASE = '---\nlabel: 案件\nversion: 1\nstorage: server\nfields:\n  assignee: { label: 担当, kind: person, source: server }\n  note: { label: メモ, kind: text, source: server }\nstates: [waiting, prep, done]\ninitial: waiting\nfinal: [done]\nactions:\n  hand: { label: AI に渡す, from: [waiting], to: prep, who: [assignee] }\n  memo: { label: メモを書く, who: [assignee], args: { note: text } }\n  finish: { label: 用意する, from: [prep], to: waiting, who: [ai] }\n---\n'
  const stuck = (userId: string) => list(userId).items.filter(i => i.kind === 'ai_turn_stuck').map(i => i.text)
  const at = (local: string) => { nowMs = Date.parse(`${local}:00+09:00`) }
  const handed = async (title: string, assignee = 'u-bob', folder?: string) => {
    const r = ok(engine.create(m('u-alice'), HUMAN, { type: 'case', title, fields: { assignee }, ...(folder ? { folder } : { place: 'company' }) })).record
    ok(await engine.act(m(assignee), HUMAN, r.id, 'hand', { expectedVersion: 1 }))
    return r.id as string
  }
  beforeEach(() => {
    const t = parseTypeFile('case', CASE)
    if (!t.ok) throw new Error(t.errors.join())
    source.forCompany('a').records.insertTypeVersion({ name: 'case', version: 1, definition: canonicalTypeJson(t.definition), source: 'file', commitSha: null, createdAt: TS })
  })

  it('its person is told the next business morning, all of theirs in one notice, and never of the same stop again', async () => {
    at('2026-11-04T10:00') // Wednesday
    await handed('見本商店')
    const second = await handed('見本物産')
    notices.sweep('a', 500)
    at('2026-11-05T09:30') // 23.5 hours: not yet
    notices.sweep('a', 500)
    expect(stuck('u-bob')).toEqual([])
    // Written on meanwhile, still the same turn.
    ok(await engine.act(m('u-bob'), HUMAN, second, 'memo', { expectedVersion: 2, args: { note: 'x' } }))
    at('2026-11-06T08:30') // not morning yet
    notices.sweep('a', 500)
    expect(stuck('u-bob')).toEqual([])
    at('2026-11-06T09:00')
    notices.sweep('a', 500)
    notices.sweep('a', 500)
    expect(stuck('u-bob')).toEqual([expect.stringMatching(/^朝の時点で、「見本(商店|物産)」など 2 件の AI の番が 24 時間以上進んでいませんでした。/)])
    for (const later of ['2026-11-07T12:00', '2026-11-09T09:30', '2026-11-20T09:30']) { at(later); notices.sweep('a', 500) }
    expect(stuck('u-bob')).toHaveLength(1)
    expect(stuck('u-alice')).toEqual([])
  })

  it('one that moved on is not told; what had been stuck for days when nobody looked is not told all at once', async () => {
    at('2026-11-04T10:00')
    const id = await handed('進んだ案件')
    ok(await engine.act(m('u-bob'), AI, id, 'finish', { expectedVersion: 2 }))
    at('2026-11-06T09:30')
    notices.sweep('a', 500)
    expect(stuck('u-bob')).toEqual([])
    await handed('ずっと前の案件')
    at('2026-11-18T09:30')
    notices.sweep('a', 500)
    expect(stuck('u-bob')).toEqual([])
  })

  it('one that stopped at the very hour of the morning is told once, not on two mornings', async () => {
    at('2026-11-04T09:00')
    await handed('ちょうどの案件')
    for (const later of ['2026-11-05T09:30', '2026-11-06T09:30']) { at(later); notices.sweep('a', 500) }
    expect(stuck('u-bob')).toHaveLength(1)
  })

  it('not what no app takes up any more (its business turned off, its outside connection replaced), nor the core’s own types', async () => {
    at('2026-11-04T10:00')
    await handed('動いている案件')
    const cut = await handed('つなぎ先が替わった案件')
    conn.prepare("INSERT INTO plugin_external_links (company_id, plugin_id, connection_id, account_id, object, external_id, record_id, seen_at) VALUES ('a', 'biz', 'gone', 'x', 'deal', '1', ?, ?)").run(cut, TS)
    const meeting = writer.create('a', { type: 'meeting', title: '読まれていない会議', folder: null, state: 'received', fields: { assignee: 'u-bob' }, actor: { id: 'u-bob', kind: 'human', source: null } })
    if (!meeting.ok) throw new Error(meeting.reason)
    const records = source.forCompany('a').records
    const def = parseTypeFile('case', CASE)
    if (!def.ok) throw new Error(def.errors.join())
    records.insertTypeVersion({ name: 'case2', version: 1, definition: canonicalTypeJson({ ...def.definition, name: 'case2' }), source: 'plugin', commitSha: null, createdAt: TS, pluginId: 'biz' })
    const install = conn.prepare("INSERT INTO plugin_installs (company_id, plugin_id, version, fingerprint, service, connection_id, enabled, updated_at, updated_by) VALUES ('a', 'biz', '1.0.0', 'x', '', 'c', ?, ?, 'u-owner')")
    install.run(1, TS)
    const off = ok(engine.create(m('u-carol'), HUMAN, { type: 'case2', title: '止めた業務の案件', fields: { assignee: 'u-carol' }, place: 'company' })).record
    ok(await engine.act(m('u-carol'), HUMAN, off.id, 'hand', { expectedVersion: 1 }))
    conn.prepare("UPDATE plugin_installs SET enabled = 0 WHERE plugin_id = 'biz'").run()
    at('2026-11-06T09:30')
    notices.sweep('a', 500)
    expect(stuck('u-bob')).toEqual(['朝の時点で、「動いている案件」の AI の番が 24 時間以上進んでいませんでした。開いて確かめてください'])
    expect(rowsOf('ai_turn_stuck')).toHaveLength(1)
  })

  it('nothing to someone who cannot read it now', async () => {
    at('2026-11-04T10:00')
    await handed('見えない案件', 'u-bob', '経理')
    closeAccounting('u-bob')
    at('2026-11-06T09:30')
    notices.sweep('a', 500)
    expect(rowsOf('ai_turn_stuck')).toEqual([])
  })

  it('a request somebody else made stays theirs to be told of; one asked of oneself is its person’s', () => {
    at('2026-11-04T10:00')
    ok(engine.create(m('u-alice'), HUMAN, { type: 'job', title: '頼んだ仕事', fields: { assignee: 'u-bob' } }))
    ok(engine.create(m('u-carol'), HUMAN, { type: 'job', title: '自分の仕事', fields: { assignee: 'u-carol' } }))
    at('2026-11-06T09:30')
    notices.sweep('a', 500)
    expect(stuck('u-alice')).toHaveLength(1)
    expect(stuck('u-bob')).toEqual([])
    expect(stuck('u-carol')).toEqual(['朝の時点で、「自分の仕事」の AI の番が 24 時間以上進んでいませんでした。開いて確かめてください'])
  })
})

/** `YYYY-MM-DDTHH:MM` in Japan → the server clock's ms. */
const jst = (local: string) => Date.parse(`${local}:00+09:00`)
const ofKind = (userId: string, kind: string) => list(userId).items.filter(i => i.kind === kind)
const rowsOf = (kind: string) => conn.prepare('SELECT user_id, dedupe_key FROM notifications WHERE kind = ? ORDER BY rowid').all(kind) as Array<{ user_id: string; dedupe_key: string }>

describe('noticing one’s own turn without Slack (owner decision 2026-11-03)', () => {
  it('「今日のあなたの番」: once per business morning per member with a turn, counts when read, none on days off or late', async () => {
    nowMs = jst('2026-11-02T10:00')
    await startedTask({ title: '見積書', due: '2026-11-04' })
    await startedTask({ title: '議事録', due: '2026-11-02' })
    // Not started, no due (「いつか」): in bob's turn but not counted (shared/core/turn-timing.ts).
    ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '下書き', fields: { assignee: 'u-bob' } }))
    // 文化の日 (a holiday): no morning.
    nowMs = jst('2026-11-03T09:00')
    notices.sweep('a', 500)
    expect(rowsOf('morning_summary')).toEqual([])
    nowMs = jst('2026-11-04T08:29')
    notices.sweep('a', 500)
    expect(rowsOf('morning_summary')).toEqual([])
    nowMs = jst('2026-11-04T08:30')
    const bobPc = subscribe('a', 'u-bob')
    notices.sweep('a', 500)
    notices.sweep('a', 500)
    // Only bob has something in あなたの番 (alice asked; the others have nothing): one notice, one signal.
    expect(rowsOf('morning_summary')).toEqual([{ user_id: 'u-bob', dedupe_key: 'morning_summary:2026-11-04' }])
    expect(bobPc.filter(e => e.kind === 'notifications')).toHaveLength(1)
    const [summary] = ofKind('u-bob', 'morning_summary')
    expect(summary).toMatchObject({
      recordId: '', text: '今日のあなたの番 2件（期限が今日 1件・期限を過ぎた 1件）',
      desktop: { title: '今日のあなたの番 2件（期限が今日 1件・期限を過ぎた 1件）' },
    })
    // Opened after 15:00: no Mac notification any more (the notice stays in the bell).
    nowMs = jst('2026-11-04T15:00')
    expect(ofKind('u-bob', 'morning_summary')[0].desktop).toBeUndefined()
    // A day the server first runs after 15:00 gets none; Saturday none.
    nowMs = jst('2026-11-05T15:01')
    notices.sweep('a', 500)
    nowMs = jst('2026-11-07T09:00')
    notices.sweep('a', 500)
    expect(rowsOf('morning_summary')).toHaveLength(1)
    // The next business morning: one more. The kind turned off: not shown.
    nowMs = jst('2026-11-09T09:00')
    notices.sweep('a', 500)
    expect(ofKind('u-bob', 'morning_summary')).toHaveLength(2)
    ok(notices.setSettings(m('u-bob'), { kinds: { morning_summary: false } }))
    expect(ofKind('u-bob', 'morning_summary')).toEqual([])
  })

  it('「今日のあなたの番」 counts only this week: a task not started with no due or a due after this week is not counted, nor greeted for', async () => {
    nowMs = jst('2026-11-02T10:00')
    // carol: only resting tasks — no due (いつか) and due next week, not started (先のこと).
    ok(engine.create(m('u-carol'), HUMAN, { type: 'task', title: 'いつか読む', fields: { assignee: 'u-carol' } }))
    ok(engine.create(m('u-carol'), HUMAN, { type: 'task', title: '来週の準備', fields: { assignee: 'u-carol', due: '2026-11-12' } }))
    // bob: one due this week (counted), one started with no due (counted), one resting (not).
    ok(engine.create(m('u-bob'), HUMAN, { type: 'task', title: '今週の見積', fields: { assignee: 'u-bob', due: '2026-11-06' } }))
    const started = ok(engine.create(m('u-bob'), HUMAN, { type: 'task', title: '進めている', fields: { assignee: 'u-bob' } })).record
    ok(await engine.act(m('u-bob'), HUMAN, started.id, 'start', { expectedVersion: 1 }))
    ok(engine.create(m('u-bob'), HUMAN, { type: 'task', title: 'いつか', fields: { assignee: 'u-bob' } }))
    nowMs = jst('2026-11-04T08:30')
    notices.sweep('a', 500)
    expect(rowsOf('morning_summary')).toEqual([{ user_id: 'u-bob', dedupe_key: 'morning_summary:2026-11-04' }])
    expect(ofKind('u-bob', 'morning_summary')[0].text).toBe('今日のあなたの番 2件')
  })

  it('「明日が期限」: to the assignee on the last business day before the due, once per due value, never when finished', async () => {
    nowMs = jst('2026-11-02T10:00')
    const t = await startedTask({ title: '見積書', due: '2026-11-05' })
    const monday = await startedTask({ title: '月曜の資料', due: '2026-11-09T10:00' })
    const done = await startedTask({ title: '終わったもの', due: '2026-11-05' })
    ok(await engine.act(m('u-alice'), HUMAN, done.id, 'cancel', { expectedVersion: 2, note: '不要になりました' }))
    nowMs = jst('2026-11-04T08:59')
    notices.sweep('a', 500)
    expect(rowsOf('due_tomorrow')).toEqual([])
    nowMs = jst('2026-11-04T09:00')
    notices.sweep('a', 500)
    notices.sweep('a', 500)
    expect(rowsOf('due_tomorrow')).toEqual([{ user_id: 'u-bob', dedupe_key: `due_tomorrow:${t.id}:2026-11-05` }])
    expect(ofKind('u-bob', 'due_tomorrow')).toMatchObject([{ text: '「見積書」は明日（11月5日）が期限です', desktop: { title: '明日が期限です', body: '見積書' } }])
    expect(ofKind('u-alice', 'due_tomorrow')).toEqual([])
    // The due moved: the old one is no longer news; told again for the new value, on its own eve.
    ok(await engine.act(m('u-bob'), HUMAN, t.id, 'set_due', { expectedVersion: 2, args: { due: '2026-11-06' } }))
    expect(ofKind('u-bob', 'due_tomorrow')[0].desktop).toBeUndefined()
    nowMs = jst('2026-11-05T09:00')
    notices.sweep('a', 500)
    expect(rowsOf('due_tomorrow').map(r => r.dedupe_key)).toEqual([`due_tomorrow:${t.id}:2026-11-05`, `due_tomorrow:${t.id}:2026-11-06`])
    // A Monday due: Friday is the last business day before it (nothing on Wednesday or Thursday).
    nowMs = jst('2026-11-06T09:00')
    notices.sweep('a', 500)
    expect(ofKind('u-bob', 'due_tomorrow').filter(i => i.recordId === monday.id))
      .toMatchObject([{ text: '「月曜の資料」の期限は11月9日 10:00です（その前の最後の営業日のお知らせ）', desktop: { title: '11月9日が期限です' } }])
    // The cancelled task was never told; the kind off → not shown.
    expect(rowsOf('due_tomorrow').map(r => r.dedupe_key).join()).not.toContain(done.id)
    expect(rowsOf('due_tomorrow')).toHaveLength(3)
    ok(notices.setSettings(m('u-bob'), { kinds: { due_tomorrow: false } }))
    expect(ofKind('u-bob', 'due_tomorrow')).toEqual([])
  })

  it('「明日が期限」 and 「期限を過ぎています」 settle once the thing is finished (memo 59), never read or rewritten', async () => {
    nowMs = jst('2026-11-02T10:00')
    const t = await startedTask({ title: '見積書', due: '2026-11-05' })
    nowMs = jst('2026-11-04T09:00')
    notices.sweep('a', 500)
    expect(ofKind('u-bob', 'due_tomorrow')).toMatchObject([{ recordId: t.id, read: false }])
    expect(ofKind('u-bob', 'due_tomorrow')[0].settled).toBeUndefined()
    // The next business morning after the due: the requester's 「期限を過ぎています」, not settled while open.
    nowMs = jst('2026-11-06T09:00')
    expect(ofKind('u-alice', 'overdue')).toMatchObject([{ recordId: t.id, read: false }])
    expect(ofKind('u-alice', 'overdue')[0].settled).toBeUndefined()
    const unread = { bob: list('u-bob').unread, alice: list('u-alice').unread }
    const before = conn.prepare('SELECT id, kind, read_at, dedupe_key FROM notifications ORDER BY id').all()
    // Finished (cancelled, a final state of the task): both settle — not read, nothing written.
    ok(await engine.act(m('u-alice'), HUMAN, t.id, 'cancel', { expectedVersion: 2, note: '不要になりました' }))
    const after = conn.prepare('SELECT id, kind, read_at, dedupe_key FROM notifications ORDER BY id').all() as Array<{ kind: string }>
    expect(ofKind('u-bob', 'due_tomorrow')).toMatchObject([{ read: false, settled: true }])
    expect(ofKind('u-alice', 'overdue')).toMatchObject([{ read: false, settled: true }])
    // The cancel wrote its own notices; the due ones were not touched (same rows, still unread).
    expect(after.filter(r => r.kind === 'due_tomorrow' || r.kind === 'overdue'))
      .toEqual((before as Array<{ kind: string }>).filter(r => r.kind === 'due_tomorrow' || r.kind === 'overdue'))
    expect(list('u-bob').unread).toBeGreaterThanOrEqual(unread.bob)
    expect(list('u-alice').unread).toBeGreaterThanOrEqual(unread.alice)
  })

  it('being asked: once per assignment — by a person, by someone’s AI, and when the own AI hands over', async () => {
    const bobPc = subscribe('a', 'u-bob')
    // A person asks.
    const t = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '見積書', fields: { assignee: 'u-bob' } })).record
    expect(ofKind('u-bob', 'asked')).toMatchObject([{ recordId: t.id, text: 'Aliceさんから「見積書」を頼まれました', desktop: { title: 'Aliceさんから頼まれました', body: '見積書' } }])
    expect(bobPc.filter(e => e.kind === 'notifications')).toHaveLength(1)
    // The same change told again (a retry) writes and signals nothing more.
    const entry = source.forCompany('a').records.ledger(t.id).at(-1)!
    notices.recordChange('a', ['u-bob'], { type: 'task', entry, fields: { assignee: 'u-bob', requested_by: 'u-alice', next_actor: 'u-bob' } })
    expect(ofKind('u-bob', 'asked')).toHaveLength(1)
    expect(bobPc.filter(e => e.kind === 'notifications')).toHaveLength(1)
    // Someone's AI asks (alice's AI creates it for bob).
    const byAi = ok(engine.create(m('u-alice'), { kind: 'ai' as const, source: 'claude-code' }, { type: 'task', title: '下調べ', folder: '経理', fields: { assignee: 'u-bob' } })).record
    expect(ofKind('u-bob', 'asked').filter(i => i.recordId === byAi.id).map(i => i.text)).toEqual(['Aliceさんから「下調べ」を頼まれました'])
    // Prepared by bob's own AI first: told when his AI hands it over (he did not ask it of himself), once.
    const p = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '準備', state: 'preparing', fields: { assignee: 'u-bob' } })).record
    expect(ofKind('u-bob', 'asked').map(i => i.recordId)).not.toContain(p.id)
    ok(await engine.act(m('u-bob'), { kind: 'ai' as const, source: 'claude-code' }, p.id, 'finish_prep', { expectedVersion: 1, args: { prep_summary: '確かめました' } }))
    expect(ofKind('u-bob', 'asked').filter(i => i.recordId === p.id).map(i => i.text)).toEqual(['Aliceさんから「準備」を頼まれました（AI が用意しました）'])
    // His own AI making his own task: nothing.
    const own = ok(engine.create(m('u-bob'), { kind: 'ai' as const, source: 'claude-code' }, { type: 'task', title: '自分の', fields: { assignee: 'u-bob' } })).record
    expect(ofKind('u-bob', 'asked').map(i => i.recordId)).not.toContain(own.id)
    expect(ofKind('u-bob', 'asked')).toHaveLength(3)
    // Asking is about the assignee: alice (the requester) never gets `asked`.
    expect(ofKind('u-alice', 'asked')).toEqual([])
    // Twelve hours on, being asked is no longer a Mac notification.
    nowMs += 12 * 3600_000
    expect(ofKind('u-bob', 'asked').every(i => i.desktop === undefined)).toBe(true)
  })

  it('being asked with team mode on: the 引き受け待ち notice asks to decide, once', async () => {
    autoAccepts = () => false
    notices = wire()
    const t = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '見積書', fields: { assignee: 'u-bob' } })).record
    expect(t.state).toBe('awaiting_acceptance')
    expect(ofKind('u-bob', 'asked').map(i => i.text)).toEqual(['Aliceさんから「見積書」を頼まれました。引き受けるか、受けられないかを決めてください'])
    ok(await engine.act(m('u-bob'), HUMAN, t.id, 'accept', { expectedVersion: 1 }))
    expect(ofKind('u-bob', 'asked')).toHaveLength(1)
    ok(notices.setSettings(m('u-bob'), { kinds: { asked: false } }))
    expect(ofKind('u-bob', 'asked')).toEqual([])
  })
})

/** A message that came in (来た連絡) as the inbox records it: alice's own, or a department's. */
function message(opts: { folder?: string } = {}): string {
  const made = writer.create('a', {
    type: 'interaction', title: '経費精算の承認依頼',
    ...(opts.folder ? { folder: opts.folder } : { personalOwner: 'u-alice' }),
    fields: { assignee: 'u-alice', next_actor: 'u-alice', occurred_at: '2026-11-02T01:00:00.000Z', channel: 'email' },
    actor: INBOX_ACTOR, state: 'received', quiet: true,
  })
  if (!made.ok) throw new Error(made.reason)
  return made.record.id
}

describe('a task from a message (owner FB #13)', () => {
  const AI_ACTOR = { kind: 'ai' as const, source: 'claude-code' }

  it('the member’s own AI making their task from a message tells them once; a person’s own create and the AI’s other work do not', async () => {
    const msg = message()
    const alicePc = subscribe('a', 'u-alice')
    const t = ok(engine.createByAi(m('u-alice'), AI_ACTOR, { type: 'task', title: '経費精算を承認する', personal: true, fields: { assignee: 'u-alice' }, links: { interaction: [msg] } })).record
    expect(ofKind('u-alice', 'from_message')).toMatchObject([{ recordId: t.id, text: '来た連絡から、やることを作りました：「経費精算を承認する」' }])
    expect(alicePc.filter(e => e.kind === 'notifications')).toHaveLength(1)
    // Owner-only like its message: nobody else — the owner included — hears of it.
    for (const u of ['u-bob', 'u-owner']) expect(list(u).items).toEqual([])
    // A retried notify writes nothing more (once per record).
    const entry = source.forCompany('a').records.ledger(t.id)[0]
    notices.recordChange('a', ['u-alice'], { type: 'task', entry, fields: { assignee: 'u-alice', requested_by: 'u-alice', next_actor: 'u-alice' } })
    expect(ofKind('u-alice', 'from_message')).toHaveLength(1)
    // The AI's other work on it (a due changed) is not a new notice of this kind.
    ok(await engine.act(m('u-alice'), AI_ACTOR, t.id, 'set_due', { expectedVersion: 1, args: { due: '2026-11-06' } }))
    expect(ofKind('u-alice', 'from_message')).toHaveLength(1)
    // The AI's own task not made from a message, and a person's own create from it: nothing.
    const plain = ok(engine.createByAi(m('u-alice'), AI_ACTOR, { type: 'task', title: 'メモを整理する', fields: { assignee: 'u-alice' } })).record
    const byHand = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '自分で作った', personal: true, fields: { assignee: 'u-alice' }, links: { interaction: [msg] } })).record
    expect(list('u-alice').items.map(i => i.recordId)).not.toContain(plain.id)
    expect(list('u-alice').items.map(i => i.recordId)).not.toContain(byHand.id)
    // A member switches the kind off like any other.
    ok(notices.setSettings(m('u-alice'), { kinds: { from_message: false } }))
    expect(ofKind('u-alice', 'from_message')).toEqual([])
  })

  it('made in the AI’s preparation: told when the AI hands it over, once', async () => {
    const msg = message()
    const p = ok(engine.createByAi(m('u-alice'), AI_ACTOR, { type: 'task', title: '請求書を確かめる', personal: true, state: 'preparing', fields: { assignee: 'u-alice' }, links: { interaction: [msg] } })).record
    expect(ofKind('u-alice', 'from_message')).toEqual([])
    ok(await engine.act(m('u-alice'), AI_ACTOR, p.id, 'finish_prep', { expectedVersion: 1, args: { prep_summary: '金額を確かめました' } }))
    expect(ofKind('u-alice', 'from_message').map(i => i.recordId)).toEqual([p.id])
    // Made by the person (in the AI's preparation), handed over by their AI: their own create, no notice.
    const own = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '自分で頼んだ', personal: true, state: 'preparing', fields: { assignee: 'u-alice' }, links: { interaction: [msg] } })).record
    ok(await engine.act(m('u-alice'), AI_ACTOR, own.id, 'finish_prep', { expectedVersion: 1, args: { prep_summary: '確かめました' } }))
    expect(ofKind('u-alice', 'from_message').map(i => i.recordId)).toEqual([p.id])
  })

  it('部署に来た連絡でも、AI が作るやることは担当の人だけの物（#1270 F02）— a department’s message: only the assignee is told; her AI’s task from it is hers alone', async () => {
    const msg = message({ folder: '経理' })
    // Made for bob by alice (he is `asked`; her AI cannot name him, U4); her AI later giving it to her is not a task made from a message for her.
    const forBob = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '請求を確かめる', folder: '経理', fields: { assignee: 'u-bob' }, links: { interaction: [msg] } })).record
    expect(ofKind('u-bob', 'asked').map(i => i.recordId)).toEqual([forBob.id])
    expect(ofKind('u-bob', 'from_message')).toEqual([])
    ok(await engine.act(m('u-alice'), AI_ACTOR, forBob.id, 'assign', { expectedVersion: 1, note: '私がやります', args: { assignee: 'u-alice' } }))
    expect(ofKind('u-alice', 'from_message')).toEqual([])
    // Her AI cannot put what it makes from the message in the department (records.md "What the AI makes from a message"):
    // it is hers alone, and only she is told.
    expect(engine.createByAi(m('u-alice'), AI_ACTOR, { type: 'task', title: '支払いを確かめる', personal: false, folder: '経理', fields: { assignee: 'u-alice' }, links: { interaction: [msg] } }))
      .toMatchObject({ ok: false, body: { code: 'FROM_MESSAGE_OWN_ONLY' } })
    const t = ok(engine.createByAi(m('u-alice'), AI_ACTOR, { type: 'task', title: '支払いを確かめる', fields: { assignee: 'u-alice' }, links: { interaction: [msg] } })).record
    expect(t.personal).toBe(true)
    expect(ofKind('u-alice', 'from_message').map(i => i.recordId)).toEqual([t.id])
    expect(ofKind('u-carol', 'from_message')).toEqual([])
  })
})

describe('a task the member\'s reply finished (owner FB #19)', () => {
  const AI_ACTOR = { kind: 'ai' as const, source: 'claude-code' }

  it('her own AI completing it tells her 「返事をしたので完了にしました」 with the entry to undo; nobody else, and no other AI action of hers', async () => {
    const msg = message()
    const t = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '見積書を送る', personal: true, fields: { assignee: 'u-alice' }, links: { interaction: [msg] } })).record
    const done = writer.transition('a', {
      recordId: t.id, action: INBOX_ACTIONS.repliedDone, expectedVersion: 1, to: 'done',
      actor: { id: 'u-alice', kind: 'ai', source: 'claude-code', conversationId: 'conv-1', runId: null }, note: '返事をしたので完了にしました', notify: ['u-alice'],
    })
    if (!done.ok) throw new Error(done.reason)
    expect(ofKind('u-alice', 'replied_done')).toMatchObject([{ recordId: t.id, version: done.entry.version, text: '返事をしたので完了にしました：「見積書を送る」' }])
    for (const u of ['u-bob', 'u-owner']) expect(list(u).items).toEqual([])
    // The same move by a person (her own act) is never told to her.
    const other = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '自分で終えた', personal: true, fields: { assignee: 'u-alice' }, links: { interaction: [msg] } })).record
    ok(await engine.act(m('u-alice'), HUMAN, other.id, 'complete', { expectedVersion: 1 }))
    // Her AI's other work on a task (a due changed) is not this kind.
    const third = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '期限だけ', personal: true, fields: { assignee: 'u-alice' } })).record
    ok(await engine.act(m('u-alice'), AI_ACTOR, third.id, 'set_due', { expectedVersion: 1, args: { due: '2026-11-06' } }))
    expect(ofKind('u-alice', 'replied_done').map(i => i.recordId)).toEqual([t.id])
  })
})

// Owner FB #32: a scheduled job's run that came back to a person said 「やることを作れませんでした」 whatever
// happened. The notice now says why, in the words the job screens use; an unknown or missing code keeps the old sentence.
describe('a job_failed notice says why the run came back', () => {
  const occ = (outcomeCode: string | null) => ({ name: '週の報告', dueSlot: '2026-11-16T09:00', outcomeCode })
  it('names the reason the run reached; the task refusals and an unknown code keep today’s sentence', () => {
    expect(jobOccurrenceText('job_failed', occ('RUN_FAILED'))).toBe('自動の仕事「週の報告」の11月16日 09:00の回：AI がこの回を終えられなかったため、人が確かめる必要があります')
    expect(jobOccurrenceText('job_failed', occ('TIME_LIMIT'))).toContain('承認された時間を過ぎたため AI を止めました')
    expect(jobOccurrenceText('job_failed', occ('PLACE_NOT_USABLE'))).toContain('置き先が使えなくなっていました')
    expect(jobOccurrenceText('job_failed', occ('RECORDS_OFF'))).toBe('自動の仕事「週の報告」の11月16日 09:00の回：記録の機能がオフのため、やることを作れませんでした。管理者に確かめてください')
    for (const code of ['TASK_NOT_CREATED', 'SOMETHING_LATER', 'toString', null]) {
      expect(jobOccurrenceText('job_failed', occ(code))).toBe('自動の仕事「週の報告」の11月16日 09:00の回：やることを作れませんでした。管理者に確かめてください')
    }
  })
})

// A colleague's nudge (催促, `nudged`; とまり N9 / D8 stage 2): the member's own press reaches whom the record waits for.
// Each guard below fails when its check in `notifications.nudge` is removed (mutation-checked).
describe('a colleague’s nudge', () => {
  const nudge = (from: string, recordId: string, to: string, co = 'a', service = notices) => service.nudge(m(from, co), { recordId, to })
  const refusal = (r: ReturnType<NotificationService['nudge']>) => {
    if (r.ok) throw new Error('expected a refusal')
    return { kind: r.kind, code: r.body.code, body: JSON.stringify(r.body) }
  }
  const nudges = (userId: string, co = 'a') => list(userId, co).items.filter(i => i.kind === 'nudged')
  const nudgeRows = () => conn.prepare("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'nudged'").get()

  it('reaches whom the record waits for, in words built when read; the push is kind + version only, to them alone', async () => {
    const t = await startedTask({ title: '社外秘の提案書' })
    const bobPc = subscribe('a', 'u-bob')
    const carolPc = subscribe('a', 'u-carol')
    expect(ok(nudge('u-alice', t.id, 'u-bob'))).toEqual({ sent: true })
    expect(nudges('u-bob')).toMatchObject([{
      recordId: t.id, recordType: 'task', text: 'Aliceさんから「社外秘の提案書」の催促が届きました',
      desktop: { title: 'Aliceさんから催促が届きました', body: '社外秘の提案書' }, read: false,
    }])
    const told = bobPc.filter(e => e.kind === 'notifications')
    expect(told).toHaveLength(1)
    expect(Object.keys(told[0]).sort()).toEqual(['kind', 'version'])
    expect(carolPc).toEqual([])
    expect(nudges('u-alice')).toEqual([])
    // Nothing of the words is stored: the row holds kind, record, version, actor and the day's key.
    const row = conn.prepare("SELECT * FROM notifications WHERE kind = 'nudged'").get() as Record<string, unknown>
    expect(JSON.stringify(row)).not.toMatch(/社外秘|催促/)
    expect(row).toMatchObject({ user_id: 'u-bob', actor_id: 'u-alice', actor_kind: 'human', dedupe_key: `nudged:${t.id}:2026-11-02` })
  })

  it('at most once per record and recipient per company day — whoever presses; the next company day it goes again', async () => {
    const t = await startedTask()
    nowMs = Date.parse('2026-11-02T14:58:00.000Z') // 23:58 in Japan
    ok(nudge('u-alice', t.id, 'u-bob'))
    expect(refusal(nudge('u-alice', t.id, 'u-bob'))).toMatchObject({ kind: 'conflict', code: 'NUDGE_ALREADY_TODAY' })
    expect(refusal(nudge('u-owner', t.id, 'u-bob'))).toMatchObject({ kind: 'conflict', code: 'NUDGE_ALREADY_TODAY' })
    expect(nudges('u-bob')).toHaveLength(1)
    // Another record the same day is its own nudge.
    const other = await startedTask({ title: '見積書' })
    ok(nudge('u-alice', other.id, 'u-bob'))
    // 00:01 in Japan, still 2026-11-02 in UTC: a new company day.
    nowMs = Date.parse('2026-11-02T15:01:00.000Z')
    ok(nudge('u-alice', t.id, 'u-bob'))
    expect(nudges('u-bob').map(i => i.recordId)).toEqual([t.id, other.id, t.id])
  })

  it('only to whom the record waits for now: never someone else, the sender, or about a finished record', async () => {
    const t = await startedTask()
    expect(refusal(nudge('u-alice', t.id, 'u-carol'))).toMatchObject({ kind: 'conflict', code: 'NUDGE_NOT_WAITING' })
    expect(refusal(nudge('u-bob', t.id, 'u-bob'))).toMatchObject({ kind: 'conflict', code: 'NUDGE_NOT_WAITING' })
    ok(await engine.act(m('u-bob'), HUMAN, t.id, 'complete', { expectedVersion: 2, ok: { by: 'u-carol' } }))
    expect(refusal(nudge('u-alice', t.id, 'u-bob'))).toMatchObject({ kind: 'conflict', code: 'NUDGE_NOT_WAITING' })
    expect(nudgeRows()).toEqual({ n: 0 })
  })

  it('the next actor first: handed to a reviewer, the assignee is not waited for; nobody while the AI prepares (independent review)', async () => {
    const t = await startedTask()
    ok(await engine.act(m('u-bob'), HUMAN, t.id, 'request_review', { expectedVersion: 2, args: { reviewer: 'u-carol' } }))
    expect(refusal(nudge('u-alice', t.id, 'u-bob'))).toMatchObject({ kind: 'conflict', code: 'NUDGE_NOT_WAITING' })
    ok(nudge('u-alice', t.id, 'u-carol'))
    const p = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '下調べ', state: 'preparing', fields: { assignee: 'u-bob' } })).record
    expect(refusal(nudge('u-alice', p.id, 'u-bob'))).toMatchObject({ kind: 'conflict', code: 'NUDGE_NOT_WAITING' })
    expect(nudges('u-carol').map(i => i.recordId)).toEqual([t.id])
    expect(nudges('u-bob')).toEqual([])
  })

  it('with the company’s records off nothing is written', async () => {
    const t = await startedTask()
    source.forCompany('a').records.setEnabled(false, 'u-owner', TS)
    expect(refusal(nudge('u-alice', t.id, 'u-bob'))).toMatchObject({ kind: 'not-found', code: 'NUDGE_RECORD_NOT_FOUND' })
    expect(nudgeRows()).toEqual({ n: 0 })
  })

  it('only about a record the recipient can read now — refused naming nothing, and gone once they lose it', async () => {
    const t = await startedTask({ folder: '経理', title: '決算の数字' })
    closeAccounting('u-bob')
    const bobPc = subscribe('a', 'u-bob')
    const r = refusal(nudge('u-alice', t.id, 'u-bob'))
    expect(r).toMatchObject({ kind: 'conflict', code: 'NUDGE_RECIPIENT_CANNOT_READ' })
    expect(r.body).not.toMatch(/経理|決算/)
    expect(nudgeRows()).toEqual({ n: 0 })
    expect(bobPc).toEqual([])
    // Sent while bob could read it; the folder then closes to him: no row, no title, no count.
    conn.prepare("DELETE FROM scope_rules WHERE id = 'a-acc-u-bob'").run()
    const open = await startedTask({ folder: '経理', title: '請求の確認' })
    ok(nudge('u-alice', open.id, 'u-bob'))
    closeAccounting('u-bob')
    const bob = list('u-bob')
    expect(bob.items.filter(i => i.kind === 'nudged')).toEqual([])
    expect(JSON.stringify(bob)).not.toMatch(/請求の確認|決算|経理/)
  })

  it('never to someone who left the company, though the record still names them (Codex review)', async () => {
    const t = await startedTask()
    const bobPc = subscribe('a', 'u-bob')
    const before = MEMBERS.a
    MEMBERS.a = before.filter(u => u !== 'u-bob')
    try {
      expect(refusal(nudge('u-alice', t.id, 'u-bob'))).toMatchObject({ kind: 'conflict', code: 'NUDGE_RECIPIENT_CANNOT_READ' })
    } finally {
      MEMBERS.a = before
    }
    expect(nudgeRows()).toEqual({ n: 0 })
    expect(bobPc).toEqual([])
  })

  it('a sender who cannot read the record gets the answer of one that does not exist', async () => {
    const t = await startedTask({ folder: '経理', title: '決算の数字' })
    closeAccounting('u-mallory')
    const hidden = refusal(nudge('u-mallory', t.id, 'u-bob'))
    expect(hidden).toEqual(refusal(nudge('u-mallory', 'task-zzzzzzzz', 'u-bob')))
    expect(hidden).toMatchObject({ kind: 'not-found', code: 'NUDGE_RECORD_NOT_FOUND' })
    expect(hidden.body).not.toMatch(/経理|決算/)
    expect(nudgeRows()).toEqual({ n: 0 })
  })

  it('another company’s record is never reached through this one', async () => {
    const t = await startedTask({ co: 'b', title: 'B社の見積' })
    // u-alice and u-bob are members of both companies.
    expect(refusal(nudge('u-alice', t.id, 'u-bob', 'a'))).toEqual(refusal(nudge('u-alice', 'task-zzzzzzzz', 'u-bob', 'a')))
    expect(nudgeRows()).toEqual({ n: 0 })
    // In its own company it goes, and stays there.
    ok(nudge('u-alice', t.id, 'u-bob', 'b'))
    expect(nudges('u-bob', 'b').map(i => i.recordId)).toEqual([t.id])
    expect(nudges('u-bob', 'a')).toEqual([])
  })

  it('stays inside ACB: never handed to the outside hook (Slack DMs)', async () => {
    const outside: unknown[] = []
    const service = createNotificationService({
      companyData: source, concerned: concernedOver(source), clock: { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs },
      ids: { newId: () => crypto.randomUUID(), newToken: () => 'x' },
      roleOf: (co, userId) => ((MEMBERS[co] ?? []).includes(userId) ? 'member' : null),
      accounts: { byIds: () => new Map() }, push: () => {}, outside: (_co, rows) => { outside.push(...rows) },
    })
    const t = await startedTask()
    ok(nudge('u-alice', t.id, 'u-bob', 'a', service))
    expect(outside).toEqual([])
  })

  it('a record whose feature is off (見るだけ) is not nudged', async () => {
    const service = createNotificationService({
      companyData: source, concerned: concernedOver(source), clock: { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs },
      ids: { newId: () => crypto.randomUUID(), newToken: () => 'x' },
      roleOf: (co, userId) => ((MEMBERS[co] ?? []).includes(userId) ? 'member' : null),
      accounts: { byIds: () => new Map() }, push: () => {}, noticeOff: (_co, _kind, type) => type === 'task',
    })
    const t = await startedTask()
    expect(refusal(nudge('u-alice', t.id, 'u-bob', 'a', service))).toMatchObject({ kind: 'conflict', code: 'FEATURE_OFF' })
    expect(nudgeRows()).toEqual({ n: 0 })
  })
})

// The assignee sees one row move on from 「AI が読み始めました」 to what the AI changed.
describe('an AI starting its own turn on a record tells its assignee (ai_started)', () => {
  const AI_ACTOR = { kind: 'ai' as const, source: 'claude-code' }
  const DEAL = `---
label: 案件
version: 1
storage: server
fields:
  assignee: { label: 担当, kind: person, source: server }
states: [open, after_meeting]
initial: open
actions:
  meeting_held: { label: 商談のあとを反映する, from: [open], to: after_meeting, who: [assignee, ai] }
  finish: { label: 反映を終える, from: [after_meeting], to: open, who: [ai] }
---
`
  function dealType() {
    const parsed = parseTypeFile('deal', DEAL)
    if (!parsed.ok) throw new Error(parsed.errors.join())
    source.forCompany('a').records.insertTypeVersion({ name: 'deal', version: 1, definition: canonicalTypeJson(parsed.definition), source: 'plugin', commitSha: null, createdAt: TS })
  }

  it('her own AI moving her deal into the AI’s turn tells her once, in the action’s words; her own press and its leaving do not', async () => {
    dealType()
    const d = ok(engine.create(m('u-alice'), HUMAN, { type: 'deal', title: 'みなと商事', fields: { assignee: 'u-alice' } })).record
    ok(await engine.act(m('u-alice'), AI_ACTOR, d.id, 'meeting_held', { expectedVersion: 1 }))
    // Not started yet (other work may be ahead, the app may be closed): said so, until a run of the record begins.
    expect(ofKind('u-alice', 'ai_started')).toMatchObject([{ recordId: d.id, text: 'AI が「みなと商事」の「商談のあとを反映する」をこれから始めます', aiToStart: true }])
    // What came in from outside meanwhile starts nothing.
    conn.prepare("INSERT INTO record_ledger (company_id, record_id, version, action, from_state, to_state, actor_id, actor_kind, at, changes, attachments, is_decision, delivery_seq) SELECT company_id, record_id, 90, 'import', to_state, to_state, 'sales', 'external', at, '[]', '[]', 0, NULL FROM record_ledger WHERE record_id = ? AND version = 2").run(d.id)
    expect(ofKind('u-alice', 'ai_started')[0].aiToStart).toBe(true)
    conn.prepare('DELETE FROM record_ledger WHERE record_id = ? AND version = 90').run(d.id)
    const run = (id: string, at: string) => conn.prepare("INSERT INTO ai_runs (company_id, id, record_id, step, user_id, state, generation, created_at, updated_at, closed_at) VALUES ('a', ?, ?, 's__reflect', 'u-alice', 'done', 1, ?, ?, ?)").run(id, d.id, at, at, at)
    run('run-before', '2000-01-01T00:00:00.000Z')
    expect(ofKind('u-alice', 'ai_started')[0].aiToStart).toBe(true)
    // Whatever the number of runs before it.
    for (let i = 0; i < 100; i++) run(`run-old-${i}`, '2000-01-02T00:00:00.000Z')
    expect(ofKind('u-alice', 'ai_started')[0].aiToStart).toBe(true)
    run('run-now', '2099-01-01T00:00:00.000Z')
    const [started] = ofKind('u-alice', 'ai_started')
    expect(started.text).toBe('AI が「みなと商事」の「商談のあとを反映する」を始めました')
    expect(started.aiToStart).toBeUndefined()
    // Leaving the AI's turn is no start; nobody else (not the assignee) hears of it.
    ok(await engine.act(m('u-alice'), AI_ACTOR, d.id, 'finish', { expectedVersion: 2 }))
    expect(ofKind('u-alice', 'ai_started')).toHaveLength(1)
    for (const u of ['u-bob', 'u-owner']) expect(ofKind(u, 'ai_started')).toEqual([])
    // She pressed it herself: she knows.
    ok(await engine.act(m('u-alice'), HUMAN, d.id, 'meeting_held', { expectedVersion: 3 }))
    expect(ofKind('u-alice', 'ai_started')).toHaveLength(1)
    // A member switches it off like any other kind.
    ok(await engine.act(m('u-alice'), AI_ACTOR, d.id, 'finish', { expectedVersion: 4 }))
    ok(await engine.act(m('u-alice'), AI_ACTOR, d.id, 'meeting_held', { expectedVersion: 5 }))
    expect(ofKind('u-alice', 'ai_started')).toHaveLength(2)
    ok(notices.setSettings(m('u-alice'), { kinds: { ai_started: false } }))
    expect(ofKind('u-alice', 'ai_started')).toEqual([])
  })
})

describe('ai_started is a company type’s, not a core type’s', () => {
  it('a task the AI moves into its preparation tells nobody of a start (its own notices do)', async () => {
    const { startsAiTurn, CORE_TYPE_FILES } = await import('../../../shared/core/core-types')
    const task = parseTypeFile('task', CORE_TYPE_FILES.task)
    if (!task.ok) throw new Error(task.errors.join())
    expect(startsAiTurn(task.definition, 'todo', 'preparing')).toBe(false)
  })
})

describe('an AI turn that ended with nothing changed (ai_started)', () => {
  const AI_ACTOR = { kind: 'ai' as const, source: 'claude-code' }
  const DEAL = `---
label: 案件
version: 1
storage: server
fields:
  assignee: { label: 担当, kind: person, source: server }
  amount:   { label: 金額, kind: number, source: server }
states: [open, after_meeting]
initial: open
actions:
  meeting_held: { label: 商談のあとを反映する, from: [open], to: after_meeting, who: [assignee, ai] }
  finish: { label: 反映を終える, from: [after_meeting], to: open, who: [ai] }
  set_amount: { label: 金額を直す, from: [after_meeting], who: [ai], args: { amount: number } }
---
`
  it('reads 「読みました。直す所はありませんでした」 once the turn is over, sent as read and not counted; while it runs it is the start', async () => {
    const parsed = parseTypeFile('deal', DEAL)
    if (!parsed.ok) throw new Error(parsed.errors.join())
    source.forCompany('a').records.insertTypeVersion({ name: 'deal', version: 1, definition: canonicalTypeJson(parsed.definition), source: 'plugin', commitSha: null, createdAt: TS })
    const d = ok(engine.create(m('u-alice'), HUMAN, { type: 'deal', title: 'みなと商事', fields: { assignee: 'u-alice' } })).record
    ok(await engine.act(m('u-alice'), AI_ACTOR, d.id, 'meeting_held', { expectedVersion: 1 }))
    expect(ofKind('u-alice', 'ai_started')).toMatchObject([{ read: false, text: 'AI が「みなと商事」の「商談のあとを反映する」をこれから始めます' }])
    const unreadBefore = list('u-alice').unread
    ok(await engine.act(m('u-alice'), AI_ACTOR, d.id, 'finish', { expectedVersion: 2 }))
    const [over] = ofKind('u-alice', 'ai_started')
    expect(over).toMatchObject({ read: true, aiTurnOver: true, text: 'AI が「みなと商事」を読みました。直す所はありませんでした' })
    expect(list('u-alice').unread).toBe(unreadBefore - 1)
    // A turn in which the AI changed the record keeps its start (the changes carry the row).
    ok(await engine.act(m('u-alice'), AI_ACTOR, d.id, 'meeting_held', { expectedVersion: 3 }))
    const second = ofKind('u-alice', 'ai_started').find(n => n.version === 4)!
    conn.prepare("INSERT INTO notifications (company_id, id, user_id, kind, record_id, record_version, action, dedupe_key, created_at) VALUES ('a', 'n-change', 'u-alice', 'ai_changed', ?, 5, 'update_deal', 'ai_changed:op-x', ?)").run(d.id, TS)
    ok(await engine.act(m('u-alice'), AI_ACTOR, d.id, 'finish', { expectedVersion: 4 }))
    // That turn is over too: settled (its changes have their own rows), not 「直す所はありませんでした」.
    expect(ofKind('u-alice', 'ai_started').find(n => n.id === second.id)).toMatchObject({ read: false, settled: true, text: 'AI が「みなと商事」の「商談のあとを反映する」を始めました' })
    // A turn in which the AI changed a field without writing outside (no ai_changed): settled, never 「直す所はありませんでした」.
    ok(await engine.act(m('u-alice'), AI_ACTOR, d.id, 'meeting_held', { expectedVersion: 5 }))
    const third = ofKind('u-alice', 'ai_started').find(n => n.version === 6)!
    expect(third).toMatchObject({ read: false })
    expect(third.settled).toBeUndefined()
    ok(await engine.act(m('u-alice'), AI_ACTOR, d.id, 'set_amount', { expectedVersion: 6, args: { amount: 1800000 } }))
    ok(await engine.act(m('u-alice'), AI_ACTOR, d.id, 'finish', { expectedVersion: 7 }))
    expect(ofKind('u-alice', 'ai_started').find(n => n.id === third.id)).toMatchObject({ read: false, settled: true })
  })

  it('an AI change in the notice: a number with its commas, the member\'s own AI without their name', async () => {
    const parsed = parseTypeFile('deal', DEAL)
    if (!parsed.ok) throw new Error(parsed.errors.join())
    source.forCompany('a').records.insertTypeVersion({ name: 'deal', version: 1, definition: canonicalTypeJson(parsed.definition), source: 'plugin', commitSha: null, createdAt: TS })
    const d = ok(engine.create(m('u-alice'), HUMAN, { type: 'deal', title: 'みなと商事', fields: { assignee: 'u-alice', amount: 800000 } })).record
    ok(await engine.act(m('u-alice'), AI_ACTOR, d.id, 'meeting_held', { expectedVersion: 1 }))
    ok(await engine.act(m('u-alice'), AI_ACTOR, d.id, 'set_amount', { expectedVersion: 2, args: { amount: 1500000 } }))
    const row = (id: string, actor: string) => conn.prepare("INSERT INTO notifications (company_id, id, user_id, kind, record_id, record_version, action, actor_id, actor_kind, dedupe_key, created_at) VALUES ('a', ?, 'u-alice', 'ai_changed', ?, 3, 'set_amount', ?, 'ai', ?, ?)").run(id, d.id, actor, `ai_changed:op-${id}`, TS)
    row('n-own', 'u-alice')
    row('n-bob', 'u-bob')
    const [bob, own] = ['n-bob', 'n-own'].map(id => ofKind('u-alice', 'ai_changed').find(n => n.id === id)!)
    expect(own.text).toBe('AI が「みなと商事」を自動で変えました：金額 800,000 → 1,500,000')
    expect(bob.text).toBe('Bobさんの AIが「みなと商事」を自動で変えました：金額 800,000 → 1,500,000')
  })

  it('a turn that only prepared says what waits and for whom, never 「直す所はありませんでした」 nor settled; one that also changed says both', async () => {
    const parsed = parseTypeFile('deal', DEAL.replace('storage: server', 'storage: server\nimplements: [bundle]').replace('fields:\n', 'fields:\n  owner: { label: 持ち主, kind: person, source: server }\n  purpose: { label: 目的, kind: text, source: server }\n').replace('states: [open, after_meeting]', 'states: [open, after_meeting, closed]').replace('initial: open', 'initial: open\nfinal: [closed]'))
    if (!parsed.ok) throw new Error(parsed.errors.join())
    source.forCompany('a').records.insertTypeVersion({ name: 'deal', version: 1, definition: canonicalTypeJson(parsed.definition), source: 'plugin', commitSha: null, createdAt: TS })
    const d = ok(engine.create(m('u-alice'), HUMAN, { type: 'deal', title: 'みなと商事', fields: { assignee: 'u-alice' } })).record
    const ask = (assignee: string, folder: string | null = null) => {
      const a = writer.create('a', {
        type: 'approval', title: '取引の更新', folder, links: { bundle: [d.id] },
        fields: { requested_by: folder ? assignee : 'u-alice', assignee, operation: 'sample.update_deal', payload_hash: 'sha256:aa', payload_version: 1 },
        actor: { id: 'u-alice', kind: 'ai', source: 'claude-code' },
      })
      if (!a.ok) throw new Error(a.reason)
      return a.record
    }
    // A request made before the AI's turn is not what it prepared.
    ask('u-carol')
    nowMs += 60_000
    ok(await engine.act(m('u-alice'), AI_ACTOR, d.id, 'meeting_held', { expectedVersion: 1 }))
    // Prepared for another person: said with their name while the AI still holds the turn, and after it.
    const first = ask('u-bob')
    expect(ofKind('u-alice', 'ai_started')).toMatchObject([{ text: 'AI が「みなと商事」の変更を準備しました。Bobさんの確かめを待っています' }])
    ok(await engine.act(m('u-alice'), AI_ACTOR, d.id, 'finish', { expectedVersion: 2 }))
    const [prepared] = ofKind('u-alice', 'ai_started')
    expect(prepared).toMatchObject({ read: false, aiWaiting: true, text: 'AI が「みなと商事」の変更を準備しました。Bobさんの確かめを待っています' })
    expect(prepared.settled).toBeUndefined()
    expect(prepared.aiTurnOver).toBeUndefined()
    // Once approved, nothing waits: the turn is settled like any other.
    expect(writer.transition('a', { recordId: first.id, action: 'approve', expectedVersion: 1, to: 'approved', actor: { id: 'u-bob', kind: 'human', source: null }, notify: [] }).ok).toBe(true)
    expect(ofKind('u-alice', 'ai_started')[0]).not.toMatchObject({ text: expect.stringContaining('待っています') })
    // A turn that changed a field and left a change for her own check: both, her own as あなた.
    nowMs += 60_000
    ok(await engine.act(m('u-alice'), AI_ACTOR, d.id, 'meeting_held', { expectedVersion: 3 }))
    ok(await engine.act(m('u-alice'), AI_ACTOR, d.id, 'set_amount', { expectedVersion: 4, args: { amount: 1800000 } }))
    ask('u-alice')
    ok(await engine.act(m('u-alice'), AI_ACTOR, d.id, 'finish', { expectedVersion: 5 }))
    expect(ofKind('u-alice', 'ai_started').find(n => n.version === 4)).toMatchObject({ text: 'AI が「みなと商事」に反映しました。ほかの変更は、あなたの確かめを待っています' })
    // A later turn's request is never the earlier, ended turn's.
    expect(ofKind('u-alice', 'ai_started').find(n => n.version === 2)).not.toMatchObject({ text: expect.stringContaining('待っています') })
    // A request she may not read is neither counted nor named.
    nowMs += 60_000
    closeAccounting('u-alice')
    ok(await engine.act(m('u-alice'), AI_ACTOR, d.id, 'meeting_held', { expectedVersion: 6 }))
    ask('u-carol', '経理')
    const hidden = ofKind('u-alice', 'ai_started').find(n => n.version === 7)!
    expect(hidden.text).toBe('AI が「みなと商事」の「商談のあとを反映する」をこれから始めます')
    expect(hidden.aiWaiting).toBeUndefined()
  })
})
