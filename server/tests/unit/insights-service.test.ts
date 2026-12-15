/**
 * 気づき on the server (orchestrator design 2026-11-28 §3-4 – §3-8, §4, §5; stage 0 PR 0-2;
 * notifications.md "気づき"): `services/insights.ts` over the real engine, clock, handle and tables.
 *
 * Guards (each fails when its check is removed or inverted — mutation-checked):
 * - the member's switch 「気づき」 starts off (`MEMBER_ONLY_POLICY`): off → nothing read, nothing written;
 * - only records the member reads now: someone else's owner-only record, a members-only record without
 *   them, a private folder they are not in — never an item, a count or a word, also when the member is
 *   the record's 頼んだ人;
 * - another company's records never appear, and its record ids are a missing key (404) for writes;
 * - only the member's own: another member's marks are never read or changed;
 * - marks persist and are obeyed (要らない, 後回し until it ends, a muted kind); the same press twice
 *   writes the same; a review once per 30 minutes (compare-and-set: two PCs make one);
 * - GET writes nothing at all (no table changes, the insight tables included): the review is its own POST;
 * - more records than one read looks at → `record_cap` in `coverage`;
 * - malformed keys and bodies are refused with plain Japanese and nothing written;
 * - read only: nothing but the insight tables changes, whatever is read or pressed;
 * - a member leaving the company takes their marks and reviews with them;
 * - the admin's figures (PR 0-3): owners and admins only; per kind and day only, a day and kind only from 5
 *   members (one member's or four members' presses are never in the answer, nor who, nor how many members);
 *   this company's only; each review and press counted once (a retry, the same press again: nothing more).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createRecordEngine, createServiceRecordWriter, type RecordChange, type RecordEngine } from '../../src/services/record-engine'
import { companyNow, createNotificationService } from '../../src/services/notifications'
import { createServerClock, type ServerClock } from '../../src/services/server-clock'
import { createWorkSwitches, type WorkSwitches } from '../../src/services/work-switches'
import { createInsightService, type InsightService } from '../../src/services/insights'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import { createCompanyService } from '../../src/services/companies'
import { createHoldingTicketService } from '../../src/services/holding-tickets'
import { createReaderChangeGate } from '../../src/lib/reader-change-gate'
import type { Member } from '../../src/services/access'
import { DEFAULT_TASK_SETTINGS } from '../../../shared/core/task-settings'
import { DEFAULT_WORK_SWITCH_POLICIES, MEMBER_ONLY_POLICY, workSwitchOn } from '../../../shared/core/work-switches'
import { INSIGHT_LIMITS, insightKey } from '../../../shared/core/insights'
import { INSIGHT_COUNTS_FORBIDDEN, MARKS_PER_MEMBER } from '../../src/services/insights'
import { concernedOver } from '../helpers/concerned'

const TS = '2026-11-01T00:00:00.000Z'
const ROLES: Record<string, Record<string, string>> = {
  a: {
    'u-owner': 'owner', 'u-alice': 'member', 'u-bob': 'member', 'u-carol': 'member',
    // The admin's figures need five members of their own (k = 5) and an admin.
    'u-admin': 'admin', 'u-dave': 'member', 'u-erin': 'member', 'u-fred': 'member',
  },
  b: { 'u-zed': 'owner', 'u-alice': 'member', 'u-bob': 'member' },
}
const NAMES: Record<string, string> = { 'u-owner': '阿部', 'u-alice': '佐藤', 'u-bob': '鈴木', 'u-carol': '田中', 'u-zed': '山田' }
const HUMAN = { kind: 'human' as const }
const m = (userId: string, companyId = 'a'): Member => ({ companyId, userId, role: ROLES[companyId][userId] })
const jst = (local: string) => Date.parse(`${local}:00+09:00`)

let conn: Database.Database
let source: CompanyDataSource
let engine: RecordEngine
let clock: ServerClock
let switches: WorkSwitches
let insights: InsightService
let nowMs: number
let absent: Set<string>
let offTypes: Set<string>

function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}

beforeEach(() => {
  // Monday 2026-11-02, 10:00 in Japan; 11-03 is 文化の日.
  nowMs = jst('2026-11-02T10:00')
  absent = new Set()
  offTypes = new Set()
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  for (const co of ['a', 'b']) {
    conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, co === 'a' ? 'u-owner' : 'u-zed', TS, TS)
    conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '', 'company', ?)").run(`${co}-root`, co, TS)
    conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, ?, 'everyone', NULL, 1, 1, ?)").run(co, `${co}-root-r`, `${co}-root`, TS)
    for (const [u, role] of Object.entries(ROLES[co])) {
      conn.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${co}-${u}`, u, co, role, TS, TS)
    }
    const r = source.forCompany(co).records
    r.setEnabled(true, 'u-owner', TS)
    ensureCoreTypes(r, TS)
  }
  const shared = {
    companyData: source,
    transactions: sqliteTransactions(conn),
    clock: { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs },
    ids: { newId: () => crypto.randomUUID(), newToken: () => crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '') },
  }
  const roleOf = (co: string, userId: string) => ROLES[co]?.[userId] ?? null
  const isMember = (co: string, userId: string) => roleOf(co, userId) !== null
  const accounts = { byIds: (ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: NAMES[id] ?? null }])) }
  const notices = createNotificationService({ ...shared, concerned: concernedOver(shared.companyData), roleOf, accounts, push: () => {} })
  const notify = (co: string, userIds: string[], change?: RecordChange) => { if (change) notices.recordChange(co, userIds, change) }
  engine = createRecordEngine({
    ...shared, concerned: concernedOver(shared.companyData), files: { appendHistoryLine: async () => true, fileAtCommit: async () => true }, managedFolders: () => [], isMember, roleOf, notify,
    companyDay: () => ({ now: companyNow(nowMs, 'Asia/Tokyo'), holidays: [] }),
    // Asking someone waits for 引き受ける (records.md "Acceptance").
    autoAccepts: () => false,
  })
  clock = createServerClock({
    ...shared, companyIds: () => ['a', 'b'], writer: createServiceRecordWriter({ ...shared, isMember, roleOf, notify }), notifications: notices,
    autoRunFor: () => false, timeZoneOf: () => 'Asia/Tokyo', yieldNow: async () => {}, log: () => {},
  })
  switches = createWorkSwitches({ ...shared, settingsOf: () => DEFAULT_TASK_SETTINGS })
  insights = createInsightService({
    ...shared,
    concerned: concernedOver(shared.companyData),
    // As composition.ts: the member's own switch.
    insightsOn: (co, userId) => switches.isOn(co, userId, 'insights'),
    settingsOf: () => DEFAULT_TASK_SETTINGS,
    timeZoneOf: () => 'Asia/Tokyo',
    absentToday: (_co, userId) => absent.has(userId),
    typeOff: (_co, type) => offTypes.has(type),
    namesOf: (member, ids) => Object.fromEntries(ids.filter(id => roleOf(member.companyId, id) !== null && NAMES[id]).map(id => [id, NAMES[id]])),
  })
})

const turnOn = async (userId: string, co = 'a') => ok(await switches.set(m(userId, co), { switch: 'insights', on: true }))
/** Alice asks Bob (another department's way: it waits for 引き受ける). */
const ask = (title: string, by = 'u-alice', to = 'u-bob', co = 'a') =>
  ok(engine.create(m(by, co), HUMAN, { type: 'task', title, fields: { assignee: to }, place: 'company' })).record.id
/** Three business days later (11-03 is a holiday): the asked kind 「まだ引き受けられていません」 is due. */
const later = () => { nowMs = jst('2026-11-09T10:00') }
/** What the app does: the review (POST …/insights-review), which answers what GET would plus what it added. */
const list = (userId: string, co = 'a') => insights.review(m(userId, co))
/** GET …/me/insights: writes nothing. */
const peek = (userId: string, co = 'a') => insights.list(m(userId, co))
const keyOf = (id: string) => list('u-alice').items.find(i => i.recordId === id)?.key

/** Every row of every table but the insight tables, to prove nothing else is written. */
function snapshot(): string {
  const tables = (conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'insight_%' ORDER BY name").all() as Array<{ name: string }>).map(t => t.name)
  return JSON.stringify(tables.map(t => [t, conn.prepare(`SELECT * FROM "${t}"`).all()]))
}
const insightRows = () => conn.prepare('SELECT company_id, user_id, insight_key, state FROM insight_marks ORDER BY 1, 2, 3').all()

describe('the switch 「気づき」', () => {
  it('is the member’s alone and starts off: nothing read, nothing written while off', async () => {
    expect(DEFAULT_WORK_SWITCH_POLICIES.insights).toBe(MEMBER_ONLY_POLICY)
    expect(workSwitchOn(DEFAULT_WORK_SWITCH_POLICIES.insights, undefined)).toBe(false)
    expect((await switches.my(m('u-alice'))).insights).toMatchObject({ on: false, allowed: true, chosen: null })
    const id = ask('見積の確認')
    later()
    expect(list('u-alice')).toMatchObject({ available: false, items: [], coverage: [] })
    const key = insightKey('asked_not_accepted', id, 'v1')!
    expect(insights.dismiss(m('u-alice'), key, {})).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'INSIGHTS_OFF' } })
    expect(insights.mute(m('u-alice'), { kind: 'reply_overdue', on: true })).toMatchObject({ ok: false, kind: 'conflict' })
    expect(conn.prepare('SELECT COUNT(*) AS n FROM insight_surfaces').get()).toEqual({ n: 0 })
    expect(insightRows()).toEqual([])

    await turnOn('u-alice')
    const answer = list('u-alice')
    expect(answer.available).toBe(true)
    expect(answer.items.map(i => [i.kind, i.recordId])).toEqual([['asked_not_accepted', id]])
    // Plain Japanese built now, with the name of the member asked.
    expect(answer.items[0].words.line).toBe('鈴木さんに頼んだ「見積の確認」が、まだ引き受けられていません')
    // Bob's own switch is still off.
    expect(list('u-bob').available).toBe(false)
  })
})

describe('only what the member reads now', () => {
  it('someone else’s owner-only record, a members-only one without them, a private folder they are not in: never there', async () => {
    await turnOn('u-alice')
    const shown = ask('見えるもの')
    const ownerOnly = ask('鈴木さんだけ')
    const listed = ask('鈴木さんと田中さんだけ')
    const secret = ask('人事の秘密')
    const records = source.forCompany('a').records
    // Each made unreadable for Alice afterwards, though she stays its 頼んだ人.
    records.setPlace(ownerOnly, { folder: null, personalOwner: 'u-bob' }, TS)
    conn.prepare("UPDATE records SET personal_owner = '@members' WHERE company_id = 'a' AND id = ?").run(listed)
    for (const u of ['u-bob', 'u-carol']) conn.prepare("INSERT INTO record_viewers (company_id, record_id, user_id, added_at, added_by) VALUES ('a', ?, ?, ?, 'u-bob')").run(listed, u, TS)
    conn.prepare("INSERT INTO scope_repos (id, company_id, scope_id, created_at) VALUES ('r-hr', 'a', 'hr', ?)").run(TS)
    conn.prepare("INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES ('hr', 'a', '人事/秘密', 'folder', 'r-hr', ?)").run(TS)
    conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a', 'hr-all', 'hr', 'everyone', NULL, 0, 0, ?)").run(TS)
    conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a', 'hr-bob', 'hr', 'user', 'u-bob', 1, 1, ?)").run(TS)
    records.setPlace(secret, { folder: '人事/秘密', personalOwner: null }, TS)
    later()

    const answer = list('u-alice')
    expect(answer.items.map(i => i.recordId)).toEqual([shown])
    expect(answer.pending).toBe(0)
    expect(JSON.stringify(answer)).not.toMatch(/鈴木さんだけ|田中さんだけ|人事/)
    // A key about one of them is a missing one.
    for (const id of [ownerOnly, listed, secret]) {
      expect(insights.dismiss(m('u-alice'), insightKey('asked_not_accepted', id, 'v1'), {}))
        .toMatchObject({ ok: false, kind: 'not-found', body: { code: 'INSIGHT_NOT_FOUND' } })
    }
    // The company owner reads none of them either (owner-only, members-only), and was never asked anything.
    await turnOn('u-owner')
    expect(list('u-owner').items).toEqual([])
  })

  it('another company’s records never appear, and their ids are a missing key', async () => {
    await turnOn('u-alice')
    await turnOn('u-alice', 'b')
    const here = ask('a の件')
    const there = ask('b の件', 'u-alice', 'u-bob', 'b')
    later()
    expect(list('u-alice').items.map(i => i.recordId)).toEqual([here])
    expect(list('u-alice', 'b').items.map(i => i.recordId)).toEqual([there])
    const before = insightRows()
    expect(insights.snooze(m('u-alice'), insightKey('asked_not_accepted', there, 'v1'), { until: 'tomorrow' }))
      .toMatchObject({ ok: false, kind: 'not-found', body: { code: 'INSIGHT_NOT_FOUND' } })
    expect(insightRows()).toEqual(before)
  })

  it('only the member’s own: another member’s insights and marks are never read or changed', async () => {
    await turnOn('u-alice')
    await turnOn('u-carol')
    const id = ask('見積の確認')
    later()
    const key = keyOf(id)!
    // Carol reads the task but asked nothing: no insight for her, and her marks are hers alone.
    expect(list('u-carol').items).toEqual([])
    ok(insights.dismiss(m('u-carol'), key, {}))
    expect(list('u-alice').items.map(i => i.key)).toEqual([key])
    expect(conn.prepare("SELECT user_id, state FROM insight_marks WHERE insight_key = ? ORDER BY user_id").all(key))
      .toEqual([{ user_id: 'u-alice', state: 'surfaced' }, { user_id: 'u-carol', state: 'dismissed' }])
  })
})

describe('marks', () => {
  it('要らない holds for that key; a changed material is a new insight', async () => {
    await turnOn('u-alice')
    const id = ask('見積の確認')
    later()
    const key = keyOf(id)!
    expect(ok(insights.dismiss(m('u-alice'), key, { reason: 'waiting_on_purpose' }))).toEqual({ key, state: 'dismissed', snoozeUntil: null })
    // Pressed twice: the same.
    ok(insights.dismiss(m('u-alice'), key, { reason: 'waiting_on_purpose' }))
    expect(conn.prepare('SELECT state, dismiss_reason FROM insight_marks WHERE insight_key = ?').all(key)).toEqual([{ state: 'dismissed', dismiss_reason: 'waiting_on_purpose' }])
    nowMs += 31 * 60_000
    expect(list('u-alice').items).toEqual([])
  })

  it('後回し hides it until tomorrow 09:00, then it is back at the head once more', async () => {
    await turnOn('u-alice')
    const id = ask('見積の確認')
    later()
    const key = keyOf(id)!
    const snoozed = ok(insights.snooze(m('u-alice'), key, { until: 'tomorrow' }))
    expect(snoozed).toEqual({ key, state: 'snoozed', snoozeUntil: '2026-11-10T00:00:00.000Z' })
    nowMs = jst('2026-11-09T17:00')
    expect(list('u-alice').items).toEqual([])
    nowMs = jst('2026-11-10T09:05')
    const back = list('u-alice')
    expect(back.items.map(i => [i.key, i.head])).toEqual([[key, true]])
    expect(back.review.fresh).toEqual([key])
    expect(conn.prepare('SELECT surfaced_count FROM insight_marks WHERE insight_key = ?').get(key)).toEqual({ surfaced_count: 2 })
  })

  it('a muted kind is never shown until turned back on; mute rows outlive the 90-day forgetting', async () => {
    await turnOn('u-alice')
    const id = ask('見積の確認')
    later()
    expect(ok(insights.mute(m('u-alice'), { kind: 'asked_not_accepted', on: true }))).toEqual({ mutedKinds: ['asked_not_accepted'] })
    ok(insights.mute(m('u-alice'), { kind: 'asked_not_accepted', on: true }))
    expect(list('u-alice')).toMatchObject({ items: [], mutedKinds: ['asked_not_accepted'] })
    nowMs += (INSIGHT_LIMITS.markKeepDays + 1) * 86_400_000
    expect(list('u-alice').mutedKinds).toEqual(['asked_not_accepted'])
    ok(insights.mute(m('u-alice'), { kind: 'asked_not_accepted', on: false }))
    // Back with the next review (30 minutes after the last one).
    expect(list('u-alice')).toMatchObject({ items: [], pending: 1 })
    nowMs += 31 * 60_000
    expect(list('u-alice').items.map(i => i.recordId)).toEqual([id])
  })

  it('acted never undoes a 要らない or 後回し pressed meanwhile (another PC)', async () => {
    await turnOn('u-alice')
    const one = ask('一つ目')
    const two = ask('二つ目')
    later()
    const [k1, k2] = [keyOf(one)!, keyOf(two)!]
    ok(insights.dismiss(m('u-alice'), k1, {}))
    expect(ok(insights.acted(m('u-alice'), k1, { action: 'openRecord' })).state).toBe('dismissed')
    ok(insights.snooze(m('u-alice'), k2, { until: 'next_week' }))
    expect(ok(insights.acted(m('u-alice'), k2, { action: 'openRecord' }))).toMatchObject({ state: 'snoozed', snoozeUntil: '2026-11-16T00:00:00.000Z' })
    nowMs += 31 * 60_000
    expect(list('u-alice').items).toEqual([])
  })

  it('a member’s marks are bounded; a key already marked still answers', async () => {
    await turnOn('u-alice')
    const id = ask('見積の確認')
    later()
    const key = keyOf(id)!
    const put = conn.prepare("INSERT INTO insight_marks (company_id, user_id, insight_key, kind, state, updated_at) VALUES ('a', 'u-alice', ?, 'asked_overdue', 'dismissed', ?)")
    for (let i = 1; i < MARKS_PER_MEMBER; i++) put.run(`asked_overdue:${id}:d${i}`, new Date(nowMs).toISOString())
    ok(insights.dismiss(m('u-alice'), key, {}))
    expect(insights.dismiss(m('u-alice'), insightKey('asked_overdue', id, 'd99999999'), {})).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'INSIGHT_MARKS_FULL' } })
    expect(ok(insights.dismiss(m('u-alice'), key, {})).state).toBe('dismissed')
  })

  it('acted is counted only; pressed twice keeps the first press', async () => {
    await turnOn('u-alice')
    const id = ask('見積の確認')
    later()
    const key = keyOf(id)!
    ok(insights.acted(m('u-alice'), key, { action: 'openRecord' }))
    nowMs += 60_000
    ok(insights.acted(m('u-alice'), key, { action: 'consultNudge' }))
    expect(conn.prepare('SELECT state, action_code, acted_at FROM insight_marks WHERE insight_key = ?').get(key))
      .toEqual({ state: 'acted', action_code: 'openRecord', acted_at: new Date(nowMs - 60_000).toISOString() })
  })

  it('one review per 30 minutes: a second read adds nothing new, and two PCs make one review', async () => {
    await turnOn('u-alice')
    const first = ask('一つ目')
    later()
    expect(list('u-alice').review.fresh).toEqual([keyOf(first)])
    const second = ask('二つ目')
    nowMs = jst('2026-11-12T10:00')
    // Asked 11-09 10:00 → 3 business days later, 11-12 10:00; the last review was days ago, so this read is one.
    const r1 = list('u-alice')
    expect(r1.review.fresh).toEqual([keyOf(second)])
    nowMs += 10 * 60_000
    const r2 = list('u-alice')
    expect(r2.review.fresh).toEqual([])
    expect(r2.items.map(i => i.recordId).sort()).toEqual([first, second].sort())
    expect(conn.prepare("SELECT reviews_today FROM insight_surfaces WHERE company_id = 'a' AND user_id = 'u-alice'").get()).toEqual({ reviews_today: 1 })
    // Compare-and-set: a review written meanwhile by another PC wins, this one writes nothing.
    const repo = source.forCompany('a').insights
    const seen = repo.surfaces('u-alice')!.lastReviewAt
    expect(repo.review('u-alice', seen, new Date(nowMs).toISOString(), { day: '2026-11-12', reviewsToday: 2, desktopToday: 0 }, [])).toBe(true)
    expect(repo.review('u-alice', seen, new Date(nowMs + 1).toISOString(), { day: '2026-11-12', reviewsToday: 3, desktopToday: 0 }, [])).toBe(false)
    expect(repo.surfaces('u-alice')).toMatchObject({ reviewsToday: 2 })
  })

  it('absent today: shown as before, nothing new added', async () => {
    await turnOn('u-alice')
    const id = ask('見積の確認')
    later()
    absent.add('u-alice')
    const answer = list('u-alice')
    expect(answer.items).toEqual([])
    expect(answer.pending).toBe(1)
    expect(answer.review.fresh).toEqual([])
    absent.clear()
    expect(list('u-alice').items.map(i => i.recordId)).toEqual([id])
  })
})

describe('caps, coverage and the clock’s records', () => {
  it('more records than one read looks at → record_cap', async () => {
    await turnOn('u-alice')
    for (let i = 0; i <= INSIGHT_LIMITS.recordsPerRead; i++) ask(`件 ${i}`)
    later()
    const answer = list('u-alice')
    expect(answer.coverage).toEqual(['record_cap'])
    expect(answer.items.length + answer.pending).toBe(INSIGHT_LIMITS.recordsPerRead)
  })

  it('a scan filled by records the member cannot read still says record_cap (never how many)', async () => {
    await turnOn('u-alice')
    const id = ask('見えるもの')
    later()
    const at = new Date(nowMs + 60_000).toISOString()
    const row = conn.prepare("INSERT INTO records (company_id, id, type, scope_id, path, folder, personal_owner, title, created_at, updated_at) VALUES ('a', ?, 'task', NULL, NULL, NULL, 'u-bob', '秘密', ?, ?)")
    const state = conn.prepare(`INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES ('a', ?, 'todo', '{"requested_by":"u-alice","assignee":"u-bob"}', 1, ?)`)
    conn.transaction(() => { for (let i = 0; i < 5000; i++) { const rid = `task-hidden${String(i).padStart(6, '0')}`; row.run(rid, at, at); state.run(rid, at) } })()
    const answer = list('u-alice')
    expect(answer.coverage).toEqual(['record_cap'])
    expect(JSON.stringify(answer)).not.toMatch(/秘密|hidden/)
    expect(answer.items.map(i => i.recordId)).not.toContain(id)
  })

  it('a type whose feature is off (見るだけ) is neither shown nor marked', async () => {
    await turnOn('u-alice')
    const id = ask('見積の確認')
    later()
    const key = keyOf(id)!
    offTypes.add('task')
    nowMs += 31 * 60_000
    expect(list('u-alice').items).toEqual([])
    expect(insights.dismiss(m('u-alice'), key, {})).toMatchObject({ ok: false, kind: 'not-found' })
  })

  it('a reply the clock gave back to the member: 「まだ返事が来ていません」', async () => {
    await turnOn('u-bob')
    const id = ask('見積の返事')
    ok(await engine.act(m('u-bob'), HUMAN, id, 'accept', { expectedVersion: 1 }))
    const version = source.forCompany('a').records.states([id])[0].version
    ok(await engine.act(m('u-bob'), HUMAN, id, 'wait', { expectedVersion: version, args: { waiting_on: '先方', wait_until: '2026-11-04' } }))
    nowMs = jst('2026-11-05T00:10')
    expect((await clock.runOnce()).moved).toBe(1)
    nowMs = jst('2026-11-06T10:00')
    const answer = list('u-bob')
    expect(answer.items.map(i => [i.kind, i.recordId])).toEqual([['reply_overdue', id]])
    expect(answer.items[0].words.line).toBe('「見積の返事」で待っている返事が、まだ来ていません')

    // The AI's nudge draft it links counts only when the member reads it: someone else's owner-only
    // draft is not there (no draft id, no 「下書きができています」).
    const draft = (draftId: string, owner: string | null, author = 'u-bob') => {
      const at = new Date(jst('2026-11-05T09:00')).toISOString()
      conn.prepare("INSERT INTO records (company_id, id, type, scope_id, path, folder, personal_owner, title, created_at, updated_at) VALUES ('a', ?, 'outbound_message', NULL, NULL, NULL, ?, '催促', ?, ?)")
        .run(draftId, owner, at, at)
      conn.prepare("INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES ('a', ?, 'draft', ?, 1, ?)").run(draftId, JSON.stringify({ requested_by: author }), at)
      conn.prepare("INSERT INTO record_links (company_id, source_id, name, position, target_id) VALUES ('a', ?, 'prepared', 0, ?)").run(id, draftId)
    }
    draft('outbound_message-hidden01', 'u-carol')
    nowMs += 31 * 60_000
    expect(list('u-bob').items.map(i => [i.kind, i.evidence.draftId])).toEqual([['reply_overdue', undefined]])
    conn.prepare("DELETE FROM record_links WHERE company_id = 'a' AND source_id = ?").run(id)
    // Nor a draft someone else wrote, at a place bob reads: a draft is its author's alone (security review 2026-12-13 #7).
    draft('outbound_message-carols01', null, 'u-carol')
    nowMs += 31 * 60_000
    expect(list('u-bob').items.map(i => [i.kind, i.evidence.draftId])).toEqual([['reply_overdue', undefined]])
    conn.prepare("DELETE FROM record_links WHERE company_id = 'a' AND source_id = ?").run(id)
    draft('outbound_message-shown001', null)
    nowMs += 31 * 60_000
    expect(list('u-bob').items.map(i => [i.kind, i.evidence.draftId])).toEqual([['nudge_draft_waiting', 'outbound_message-shown001']])
  })
})

describe('malformed input', () => {
  it('bad keys and bodies are refused in plain Japanese, nothing written', async () => {
    await turnOn('u-alice')
    const id = ask('見積の確認')
    later()
    const key = keyOf(id)!
    const before = insightRows()
    for (const bad of ['', 'x', `nope:${id}:v1`, `asked_not_accepted:${id}`, `asked_not_accepted:${id}:v1:x`, `asked_not_accepted:${id}:「見積」`, 'mute:reply_overdue', 42, null]) {
      expect(insights.dismiss(m('u-alice'), bad, {})).toMatchObject({ ok: false, kind: 'bad-request', body: { code: 'BAD_INSIGHT_KEY' } })
    }
    for (const body of [null, {}, { until: 'someday' }, { until: 1 }, []]) {
      expect(insights.snooze(m('u-alice'), key, body)).toMatchObject({ ok: false, kind: 'bad-request', body: { code: 'BAD_INSIGHT_SNOOZE' } })
    }
    for (const body of [{ reason: 'tired' }, { reason: 1 }, 'x']) {
      expect(insights.dismiss(m('u-alice'), key, body)).toMatchObject({ ok: false, kind: 'bad-request', body: { code: 'BAD_INSIGHT_REASON' } })
    }
    // Only an action that opens something: never one that approves, sends or completes.
    for (const body of [null, {}, { action: 'approve' }, { action: 'send' }, { action: 'snooze' }]) {
      expect(insights.acted(m('u-alice'), key, body)).toMatchObject({ ok: false, kind: 'bad-request', body: { code: 'BAD_INSIGHT_ACTION' } })
    }
    for (const body of [null, { kind: 'nope', on: true }, { kind: 'reply_overdue' }, { kind: 'reply_overdue', on: 'yes' }]) {
      expect(insights.mute(m('u-alice'), body)).toMatchObject({ ok: false, kind: 'bad-request', body: { code: 'BAD_INSIGHT_MUTE' } })
    }
    const refused = insights.dismiss(m('u-alice'), 'x', {})
    expect(refused.ok === false && refused.body.error).toMatch(/^[^a-zA-Z]+$/)
    expect(insightRows()).toEqual(before)
  })
})

describe('GET writes nothing; the review is a POST', () => {
  it('GET never changes any table, the insight tables included; it says a review is due', async () => {
    await turnOn('u-alice')
    const id = ask('見積の確認')
    later()
    const all = () => JSON.stringify((conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>)
      .map(t => [t.name, conn.prepare(`SELECT * FROM "${t.name}"`).all()]))
    // A mark past the 90 days: GET leaves it (it counts as none), only a review forgets it.
    conn.prepare("INSERT INTO insight_marks (company_id, user_id, insight_key, kind, state, updated_at) VALUES ('a', 'u-alice', ?, 'asked_overdue', 'dismissed', '2026-01-01T00:00:00.000Z')").run(`asked_overdue:${id}:d1`)
    const before = all()
    for (let i = 0; i < 3; i++) {
      const answer = peek('u-alice')
      expect(answer).toMatchObject({ available: true, items: [], pending: 1, review: { due: true, fresh: [], desktop: false } })
    }
    expect(all()).toBe(before)

    const reviewed = list('u-alice')
    expect(reviewed.review).toEqual({ due: false, fresh: [keyOf(id)], desktop: true })
    expect(conn.prepare("SELECT COUNT(*) AS n FROM insight_marks WHERE insight_key = ?").get(`asked_overdue:${id}:d1`)).toEqual({ n: 0 })
    // After the review GET shows it, still writing nothing.
    const after = all()
    expect(peek('u-alice')).toMatchObject({ items: [{ recordId: id, head: true }], pending: 0, review: { due: false } })
    expect(all()).toBe(after)
  })

  it('the review is idempotent within its window: pressed again, nothing more is written or counted', async () => {
    await turnOn('u-alice')
    ask('見積の確認')
    later()
    const rows = () => JSON.stringify([conn.prepare('SELECT * FROM insight_marks ORDER BY insight_key').all(), conn.prepare('SELECT * FROM insight_surfaces').all()])
    const first = list('u-alice')
    expect(first.review.fresh).toHaveLength(1)
    // A mark that passes its 90 days between the two presses: the second still writes nothing.
    conn.prepare("INSERT INTO insight_marks (company_id, user_id, insight_key, kind, state, updated_at) VALUES ('a', 'u-alice', 'asked_overdue:task-old000:d1', 'asked_overdue', 'dismissed', ?)")
      .run(new Date(nowMs + 5 * 60_000 - INSIGHT_LIMITS.markKeepDays * 86_400_000 - 1).toISOString())
    const written = rows()
    nowMs += 5 * 60_000
    const again = list('u-alice')
    expect(again.review).toEqual({ due: false, fresh: [], desktop: false })
    expect(again.items.map(i => i.key)).toEqual(first.items.map(i => i.key))
    expect(rows()).toBe(written)
    expect(conn.prepare("SELECT reviews_today, desktop_today FROM insight_surfaces WHERE company_id = 'a' AND user_id = 'u-alice'").get()).toEqual({ reviews_today: 1, desktop_today: 1 })
  })
})

describe('read only toward everything else', () => {
  it('reading and every press change no record, notice or other row', async () => {
    await turnOn('u-alice')
    const id = ask('見積の確認')
    later()
    const before = snapshot()
    const key = keyOf(id)!
    list('u-alice')
    ok(insights.snooze(m('u-alice'), key, { until: 'next_week' }))
    ok(insights.dismiss(m('u-alice'), key, {}))
    ok(insights.acted(m('u-alice'), key, { action: 'openRecord' }))
    ok(insights.mute(m('u-alice'), { kind: 'reply_overdue', on: true }))
    nowMs += 3 * 86_400_000
    list('u-alice')
    expect(snapshot()).toBe(before)
  })

  it('a member leaving takes their marks and reviews with them (this company only)', async () => {
    await turnOn('u-alice')
    await turnOn('u-alice', 'b')
    ask('見積の確認')
    ask('b の件', 'u-alice', 'u-bob', 'b')
    later()
    list('u-alice')
    list('u-alice', 'b')
    ok(insights.mute(m('u-alice'), { kind: 'reply_overdue', on: true }))
    const count = (table: string, co: string) => (conn.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE company_id = ? AND user_id = 'u-alice'`).get(co) as { n: number }).n
    expect(count('insight_marks', 'a')).toBeGreaterThan(0)
    const memberships = sqliteMembershipRepository(conn)
    const companies = createCompanyService({
      companies: null as never, memberships, companyData: source, clientActivity: null as never,
      accounts: null as never, repoStore: null as never, clock: { now: () => TS, nowMs: () => 0 },
      ids: null as never, creationPolicy: null as never, isOperator: () => false,
      trackReaderChange: createHoldingTicketService({
        companyData: source, memberships, transactions: sqliteTransactions(conn),
        clock: { now: () => TS, nowMs: () => 0 }, ids: { newId: () => crypto.randomUUID(), newToken: () => 't' }, readerChanges: createReaderChangeGate(),
      }).track,
    })
    ok(companies.removeMember(m('u-owner'), 'u-alice'))
    expect([count('insight_marks', 'a'), count('insight_surfaces', 'a')]).toEqual([0, 0])
    expect(count('insight_marks', 'b')).toBeGreaterThan(0)
    expect(count('insight_surfaces', 'b')).toBe(1)
  })
})

describe('the admin’s figures (insight_daily_counts)', () => {
  const ASKERS = ['u-alice', 'u-bob', 'u-carol', 'u-dave', 'u-erin']
  /** Each asker asks u-fred; three business days later each one's review puts 「まだ引き受けられていません」 at the head. */
  async function askedBy(askers: string[]) {
    for (const u of askers) await turnOn(u)
    const ids = new Map(askers.map(u => [u, ask(`${u} の件`, u, 'u-fred')]))
    later()
    return new Map(askers.map(u => [u, list(u).items.find(i => i.recordId === ids.get(u))!.key]))
  }
  type Raw = { day: string; kind: string; event: string; count: number; members: number }
  const raw = (co = 'a') => conn.prepare('SELECT day, kind, event, count, members FROM insight_daily_counts WHERE company_id = ? ORDER BY day, kind, event').all(co) as Raw[]
  const figure = (event: string, day = '2026-11-09', co = 'a') => raw(co).find(r => r.day === day && r.event === event)
  /** The admin reads the next morning: only days that are over are answered. */
  const counts = (userId: string, co = 'a') => {
    const at = nowMs
    nowMs = Math.max(jst('2026-11-10T09:00'), at + 86_400_000)
    try { return insights.counts(m(userId, co)) } finally { nowMs = at }
  }
  const NONE = { surfaced: null, acted: null, snoozed: null, dismissed: null }

  it('owners and admins only; a member gets 403 and nothing', async () => {
    await askedBy(ASKERS)
    for (const u of ['u-owner', 'u-admin']) expect(ok(counts(u)).rows).toHaveLength(1)
    for (const u of ['u-alice', 'u-fred']) {
      expect(counts(u)).toEqual({ ok: false, kind: 'forbidden', body: { error: INSIGHT_COUNTS_FORBIDDEN } })
    }
  })

  it('one member’s figures never show — not even that the day had any', async () => {
    const key = (await askedBy(['u-alice'])).get('u-alice')!
    ok(insights.acted(m('u-alice'), key, { action: 'openRecord' }))
    ok(insights.snooze(m('u-alice'), key, { until: 'tomorrow' }))
    expect(raw().map(r => [r.event, r.count, r.members])).toEqual([['acted', 1, 1], ['snoozed', 1, 1], ['surfaced', 1, 1]])
    expect(ok(counts('u-owner'))).toEqual({ from: '2026-10-13', to: '2026-11-09', minMembers: 5, rows: [] })
  })

  it('four members on one day: still nothing', async () => {
    const keys = await askedBy(ASKERS.slice(0, 4))
    for (const [u, k] of keys) ok(insights.acted(m(u), k, { action: 'openRecord' }))
    expect(figure('surfaced')).toMatchObject({ count: 4, members: 4 })
    expect(ok(counts('u-admin')).rows).toEqual([])
  })

  it('each figure needs 5 members of its own: 5 shown, 2 pressing is 「5人未満」 (null, as none)', async () => {
    const keys = await askedBy(ASKERS)
    for (const u of ASKERS.slice(0, 2)) ok(insights.acted(m(u), keys.get(u)!, { action: 'openRecord' }))
    for (const u of ASKERS) ok(insights.dismiss(m(u), keys.get(u)!, { reason: 'not_mine' }))
    const rows = ok(counts('u-admin')).rows
    expect(rows).toEqual([{ ...NONE, day: '2026-11-09', kind: 'asked_not_accepted', surfaced: 5, dismissed: 5 }])
    for (const r of rows) expect(Object.keys(r).sort()).toEqual(['acted', 'day', 'dismissed', 'kind', 'snoozed', 'surfaced'])
    // A day past the 28, and today while it goes on, are not answered.
    conn.prepare("INSERT INTO insight_daily_counts (company_id, day, kind, event, count, members) VALUES ('a', '2026-10-12', 'reply_overdue', 'surfaced', 9, 9)").run()
    expect(ok(counts('u-admin')).rows.map(r => r.day)).toEqual(['2026-11-09'])
    expect(ok(insights.counts(m('u-admin'))).rows.map(r => r.day)).not.toContain('2026-11-09')
  })

  it('a press counts once per time at the head: a retry, the same press, toggling or a made-up key count nothing', async () => {
    const keys = await askedBy(ASKERS)
    const k = keys.get('u-alice')!
    for (let i = 0; i < 3; i++) {
      list('u-alice')
      ok(insights.acted(m('u-alice'), k, { action: 'openRecord' }))
      ok(insights.snooze(m('u-alice'), k, { until: 'tomorrow' }))
      ok(insights.dismiss(m('u-alice'), k, {}))
      ok(insights.snooze(m('u-alice'), k, { until: 'next_week' }))
    }
    // A key that was never put at the head (any material of a record the member reads): accepted, not counted.
    const id = keys.get('u-bob')!.split(':')[1]
    ok(insights.dismiss(m('u-bob'), insightKey('asked_overdue', id, 'd424242'), {}))
    ok(insights.acted(m('u-bob'), insightKey('asked_overdue', id, 'd424242'), { action: 'openRecord' }))
    // A refused press (a record that is not there) neither.
    expect(insights.acted(m('u-bob'), insightKey('asked_overdue', 'task-0123456789abcdef', 'd1'), { action: 'openRecord' })).toMatchObject({ ok: false })
    expect(raw().map(r => [r.event, r.count, r.members])).toEqual([['acted', 1, 1], ['snoozed', 1, 1], ['surfaced', 5, 5]])
    // Put at the head again after its 後回し ended: a new answer counts.
    nowMs = jst('2026-11-24T10:00')
    const kb = keys.get('u-bob')!
    ok(insights.snooze(m('u-bob'), kb, { until: 'tomorrow' }))
    nowMs = jst('2026-11-25T09:05')
    expect(list('u-bob').review.fresh).toEqual([kb])
    ok(insights.snooze(m('u-bob'), kb, { until: 'tomorrow' }))
    expect(figure('snoozed', '2026-11-24')).toMatchObject({ count: 1, members: 1 })
    expect(figure('snoozed', '2026-11-25')).toMatchObject({ count: 1, members: 1 })
  })

  it('this company’s only: another company’s figures never show', async () => {
    await askedBy(ASKERS)
    conn.prepare("INSERT INTO insight_daily_counts (company_id, day, kind, event, count, members) VALUES ('b', '2026-11-09', 'reply_overdue', 'surfaced', 70, 9)").run()
    expect(ok(counts('u-owner')).rows.map(r => r.kind)).toEqual(['asked_not_accepted'])
    expect(ok(counts('u-zed', 'b')).rows).toEqual([{ ...NONE, day: '2026-11-09', kind: 'reply_overdue', surfaced: 70 }])
    // u-alice and u-bob are members of b too; their reviews in a are not b's.
    expect(raw('b')).toHaveLength(1)
  })

  it('who counts is kept two days only; leaving and coming back the same day is not a second member', async () => {
    await askedBy(ASKERS)
    const cols = (t: string) => (conn.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>).map(c => c.name)
    expect(cols('insight_daily_counts')).not.toContain('user_id')
    expect(conn.prepare("SELECT COUNT(*) AS n FROM insight_daily_members WHERE company_id = 'a'").get()).toEqual({ n: 5 })
    // u-alice leaves (marks and reviews go) and comes back the same day: her new review is not a sixth member.
    source.forCompany('a').insights.forgetMember('u-alice')
    nowMs += 31 * 60_000
    list('u-alice')
    expect(figure('surfaced')).toMatchObject({ count: 6, members: 5 })
    // Three days later the next count forgets who counted on 11-09 (the day is over; its figures stay).
    nowMs = jst('2026-11-12T10:00')
    ok(insights.snooze(m('u-alice'), list('u-alice').items[0].key, { until: 'tomorrow' }))
    expect(conn.prepare("SELECT day, event, user_id FROM insight_daily_members WHERE company_id = 'a'").all()).toEqual([{ day: '2026-11-12', event: 'snoozed', user_id: 'u-alice' }])
    expect(figure('surfaced')).toMatchObject({ count: 6, members: 5 })
  })
})
