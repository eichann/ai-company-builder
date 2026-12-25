/**
 * 「決めること」 on the server (`services/decide-list.ts`, design 「新しい受け箱 A と B」 第2版 A-3 / A-5;
 * `.claude/rules/decide-list.md`), over the real schema, handle and tables.
 *
 * Guards (each fails when its check is removed or inverted — mutation-checked):
 * - unreadable records don't change items / total / coverage / order: someone's owner-only record, a members-only
 *   record without the member, a closed private folder, 600 unclaimed messages of a department they cannot read, a
 *   record of theirs made unreadable, their own stopped run on an unreadable record and a run of another subject
 *   kind — compared whole, also around the cap (199 / 200 / 201 readable items);
 * - owner-only: never to anyone else, owners and admins included; members-only: only to the listed;
 * - links: a proposal across a private folder (`linkAllowed` false) does not count, even for someone who reads
 *   both; a reply request's contact id only for a live, allowed, readable contact;
 * - the answer's keys are exactly the contract's; GET changes no table at all;
 * - a type whose feature is off, records off (`available: false`), another company's records;
 * - the delegate's items carry `actingFor`; a stop is the member's own run; the order.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createDecideListService, DECIDE_PAGE } from '../../src/services/decide-list'
import type { Member } from '../../src/services/access'
import { AI_DONE_MAX, DECIDE_MAX } from '../../../shared/core/decide-list'
import type { DecideListAnswer } from '../../../shared/types/decide-list'
import { concernedOver } from '../helpers/concerned'
import { canonicalTypeJson, parseTypeFile } from '../../../shared/core/record-types'

const TS = '2026-12-01T00:00:00.000Z'
const ROLES: Record<string, Record<string, string>> = {
  a: { 'u-owner': 'owner', 'u-admin': 'admin', 'u-alice': 'member', 'u-bob': 'member', 'u-carol': 'member' },
  b: { 'u-zed': 'owner', 'u-alice': 'member' },
}
const m = (userId: string, companyId = 'a'): Member => ({ companyId, userId, role: ROLES[companyId][userId] })

let conn: Database.Database
let source: CompanyDataSource
let offTypes: Set<string>
let covers: Record<string, string[]>
let askedMeetings: Record<string, string[]>
let service: ReturnType<typeof createDecideListService>
let seq = 0

beforeEach(() => {
  seq = 0
  offTypes = new Set()
  covers = {}
  askedMeetings = {}
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  for (const co of ['a', 'b']) {
    conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, Object.keys(ROLES[co])[0], TS, TS)
    conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '', 'company', ?)").run(`${co}-root`, co, TS)
    conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, ?, 'everyone', NULL, 1, 1, ?)").run(co, `${co}-root-r`, `${co}-root`, TS)
    for (const [u, role] of Object.entries(ROLES[co])) {
      conn.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${co}-${u}`, u, co, role, TS, TS)
    }
    const r = source.forCompany(co).records
    r.setEnabled(true, 'u-owner', TS)
    ensureCoreTypes(r, TS)
  }
  // 人事/秘密: a private folder only Bob reads (and, for the link test, Alice when added).
  conn.prepare("INSERT INTO scope_repos (id, company_id, scope_id, created_at) VALUES ('r-hr', 'a', 'hr', ?)").run(TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES ('hr', 'a', '人事/秘密', 'folder', 'r-hr', ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a', 'hr-all', 'hr', 'everyone', NULL, 0, 0, ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a', 'hr-bob', 'hr', 'user', 'u-bob', 1, 1, ?)").run(TS)
  service = createDecideListService({
    companyData: source,
    clock: { now: () => '2026-12-02T01:00:00.000Z', nowMs: () => Date.parse('2026-12-02T01:00:00.000Z') },
    actsFor: (_co, userId) => covers[userId] ?? [],
    typeOff: (_co, type) => offTypes.has(type),
    concerned: concernedOver(source),
    askedMeetings: who => new Set(askedMeetings[who.userId] ?? []),
  })
})

interface Place { owner?: string; members?: string[]; scope?: 'hr'; folder?: string }
interface Entry { v: number; action: string; from?: string | null; to?: string | null; actor?: string; kind?: 'human' | 'ai' | 'external'; changes?: Array<[string, string | null, string | null]>; at?: string }

/** A record as the engine would leave it (index row, state, ledger rows). */
function put(type: string, state: string, fields: Record<string, string>, opts: { id?: string; co?: string; place?: Place; title?: string; entries?: Entry[]; at?: string; hidden?: boolean } = {}): string {
  const co = opts.co ?? 'a'
  // Unreadable ones sort before the readable ones (`h` < `r`), so a page cut before the read check would lose readable ones.
  const id = opts.id ?? `${type}-${opts.hidden ? 'h' : 'r'}${String(++seq).padStart(6, '0')}`
  const p = opts.place ?? {}
  const at = opts.at ?? TS
  const path = p.scope === 'hr' ? `人事/秘密/${id}.md` : null
  conn.prepare('INSERT INTO records (company_id, id, type, scope_id, path, folder, personal_owner, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(co, id, type, p.scope ?? null, path, p.folder ?? null, p.members ? '@members' : p.owner ?? null, opts.title ?? `件名 ${id}`, at, at)
  for (const u of p.members ?? []) conn.prepare('INSERT INTO record_viewers (company_id, record_id, user_id, added_at, added_by) VALUES (?, ?, ?, ?, ?)').run(co, id, u, at, u)
  const entries = opts.entries ?? [{ v: 1, action: 'create', to: state }]
  conn.prepare('INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(co, id, state, JSON.stringify(fields), Math.max(...entries.map(e => e.v)), at)
  for (const e of entries) {
    conn.prepare('INSERT INTO record_ledger (company_id, record_id, version, action, from_state, to_state, actor_id, actor_kind, at, changes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(co, id, e.v, e.action, e.from ?? null, e.to ?? null, e.actor ?? 'u-carol', e.kind ?? 'human', e.at ?? at,
        JSON.stringify((e.changes ?? []).map(([field, before, after]) => ({ field, before, after }))))
  }
  return id
}
const link = (source: string, name: string, target: string, co = 'a') =>
  conn.prepare('INSERT INTO record_links (company_id, source_id, name, position, target_id) VALUES (?, ?, ?, 0, ?)').run(co, source, name, target)
/** A run in `state`, with the columns that state has (shared/core/ai-run-machine.ts `AI_RUN_SHAPES`: the database refuses others). */
const run = (id: string, recordId: string, state: string, userId = 'u-alice', opts: { kind?: string; gen?: number; at?: string; step?: string } = {}) => {
  const failure = ({ retry_later: 'temporary', waiting_setup: 'permission', waiting_person: 'bad-input', waiting_reconcile: 'unknown-result' } as Record<string, string>)[state] ?? null
  conn.prepare(`INSERT INTO ai_runs (company_id, id, subject_kind, record_id, step, user_id, state, generation, device_id, failure_class, retry_at, closed_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run('a', id, opts.kind ?? 'record', recordId, opts.step ?? 'prep', userId, state, opts.gen ?? 1, state === 'running' ? 'device-test-0001' : null, failure,
      state === 'retry_later' ? TS : null, state === 'done' ? TS : null, opts.at ?? TS, opts.at ?? TS)
}

const list = (userId: string, co = 'a') => service.list(m(userId, co))
const strip = (a: DecideListAnswer) => ({ ...a, checkedAt: '' })
function snapshot(): string {
  const tables = (conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>).map(t => t.name)
  return JSON.stringify(tables.map(t => [t, conn.prepare(`SELECT * FROM "${t}"`).all()]))
}

/** One readable item of each kind for Alice. */
function everyKind() {
  const ids = {
    approval: put('approval', 'pending', { assignee: 'u-alice', next_actor: 'u-alice', requested_by: 'u-bob' }),
    sentBack: put('approval', 'sent_back', { assignee: 'u-bob', next_actor: 'u-alice', requested_by: 'u-alice' }),
    // A member's own mail is her owner-only record (inbox.md).
    unsure: put('interaction', 'unsure', { assignee: 'u-alice' }, { place: { owner: 'u-alice' } }),
    department: put('interaction', 'unclaimed', {}, { place: { folder: '営業' } }),
    reply: put('reply_request', 'open', { assignee: 'u-alice', due: '2026-12-03' }),
    accept: put('task', 'awaiting_acceptance', { assignee: 'u-alice', requested_by: 'u-bob' }),
    review: put('task', 'review', { assignee: 'u-bob', requested_by: 'u-alice', reviewer: 'u-alice', next_actor: 'u-alice' }, {
      entries: [{ v: 4, action: 'request_review', from: 'in_progress', to: 'review', actor: 'u-bob', changes: [['state', 'in_progress', 'review'], ['next_actor', null, 'u-alice']] }],
    }),
    prepared: put('task', 'todo', { assignee: 'u-alice', requested_by: 'u-alice' }, {
      entries: [{ v: 3, action: 'finish_prep', from: 'preparing', to: 'todo', actor: 'u-alice', kind: 'ai', changes: [['state', 'preparing', 'todo']], at: '2026-12-01T03:00:00.000Z' }],
    }),
    stopped: put('task', 'preparing', { assignee: 'u-alice' }),
  }
  run('run-stop1', ids.stopped, 'waiting_person')
  const meeting = put('meeting', 'read', { assignee: 'u-alice' })
  const minutes = put('task', 'todo', { assignee: 'u-alice', requested_by: 'u-alice', task_kind: 'minutes_review' })
  link(minutes, 'meeting', meeting)
  const proposal = put('task', 'proposed', { assignee: 'u-bob' })
  link(proposal, 'meeting', meeting)
  return { ...ids, minutes }
}

describe('the kinds from the records', () => {
  it('each phase-1 kind once, in order (stopped first, then due, then newest); the keys are exactly the contract\'s', () => {
    const ids = everyKind()
    // Plain to-dos, a task waiting for their reply, someone else's turn: none.
    put('task', 'todo', { assignee: 'u-alice' })
    put('task', 'waiting', { assignee: 'u-alice' })
    put('task', 'awaiting_acceptance', { assignee: 'u-bob' })
    const a = list('u-alice')
    expect(a).toMatchObject({ available: true, coverage: [], checkedAt: '2026-12-02T01:00:00.000Z' })
    const got = Object.fromEntries(a.items.map(i => [i.recordId, [i.kind, i.back ?? null, i.detail ?? null]]))
    expect(got).toEqual({
      [ids.approval]: ['approval', null, null], [ids.sentBack]: ['approval', null, 'sent_back'],
      [ids.unsure]: ['unsorted', null, null], [ids.department]: ['unsorted', null, 'department'],
      [ids.reply]: ['reply_needed', null, null], [ids.accept]: ['asked', null, null], [ids.review]: ['asked', null, 'review'],
      [ids.prepared]: ['came_back', 'draft_ready', null], [ids.stopped]: ['came_back', 'stopped', null],
      [ids.minutes]: ['minutes_proposals', null, null],
    })
    expect(a.total).toBe(10)
    expect(a.items[0].recordId).toBe(ids.stopped)
    expect(a.items[1].recordId).toBe(ids.reply)
    expect(a.items.find(i => i.recordId === ids.stopped)?.returnKey).toBe('run:run-stop1:1')
    expect(a.items.find(i => i.recordId === ids.prepared)?.returnKey).toBe('v:3')
    for (const i of a.items) {
      expect(i.key).toBe(`record:${i.recordId}`)
      expect(Object.keys(i).every(k => ['key', 'kind', 'back', 'detail', 'recordId', 'recordType', 'title', 'at', 'due', 'returnKey', 'contactId', 'actingFor'].includes(k))).toBe(true)
      expect(i.title).toBe(`件名 ${i.recordId}`)
    }
    expect(Object.keys(a).sort()).toEqual(['available', 'checkedAt', 'coverage', 'items', 'total'])
  })

  it('a stop is the member\'s own open run on a record in the AI\'s turn; another\'s, a closed or a running one is not', () => {
    const mine = put('task', 'preparing', { assignee: 'u-alice' })
    run('run-a', mine, 'running')
    const bobs = put('task', 'preparing', { assignee: 'u-alice' })
    run('run-b', bobs, 'waiting_person', 'u-bob')
    expect(list('u-alice').items).toEqual([])
    conn.prepare("UPDATE ai_runs SET state = 'waiting_setup', device_id = NULL, failure_class = 'permission' WHERE id = 'run-a'").run()
    expect(list('u-alice').items.map(i => i.recordId)).toEqual([mine])
    conn.prepare("UPDATE ai_runs SET state = 'done', closed_at = ? WHERE id = 'run-a'").run(TS)
    expect(list('u-alice').items).toEqual([])
  })

  it('the delegate sees the absent member\'s turn marked actingFor; not once the absence is over', () => {
    const id = put('task', 'awaiting_acceptance', { assignee: 'u-bob', requested_by: 'u-carol' })
    expect(list('u-alice').items).toEqual([])
    covers['u-alice'] = ['u-bob']
    expect(list('u-alice').items).toMatchObject([{ recordId: id, kind: 'asked', actingFor: 'u-bob' }])
    expect(list('u-bob').items[0].actingFor).toBeUndefined()
    covers['u-alice'] = []
    expect(list('u-alice').items).toEqual([])
  })

  it('a return is found within the newest 50 ledger rows only', () => {
    const tags = (n: number): Entry[] => Array.from({ length: n }, (_, i) => ({ v: 4 + i, action: 'set_tags', actor: 'u-bob' }))
    const handOver: Entry = { v: 3, action: 'finish_prep', from: 'preparing', to: 'todo', actor: 'u-alice', kind: 'ai', changes: [['state', 'preparing', 'todo']] }
    const within = put('task', 'todo', { assignee: 'u-alice' }, { entries: [handOver, ...tags(49)] })
    put('task', 'todo', { assignee: 'u-alice' }, { entries: [handOver, ...tags(50)] })
    expect(list('u-alice').items.map(i => [i.recordId, i.back])).toEqual([[within, 'draft_ready']])
  })

  it('a minutes review without a readable proposal is an ordinary to-do', () => {
    const meeting = put('meeting', 'read', { assignee: 'u-alice' })
    const minutes = put('task', 'todo', { assignee: 'u-alice', requested_by: 'u-alice', task_kind: 'minutes_review' })
    link(minutes, 'meeting', meeting)
    expect(list('u-alice').items).toEqual([])
    // Many unreadable proposals are still none (never "many links ⇒ some"): Codex review 2 #2.
    for (let i = 0; i < DECIDE_PAGE + 5; i++) link(put('task', 'proposed', { assignee: 'u-bob' }, { place: { owner: 'u-bob' } }), 'meeting', meeting)
    expect(list('u-alice').items).toEqual([])
    link(put('task', 'proposed', { assignee: 'u-bob' }), 'meeting', meeting)
    expect(list('u-alice').items.map(i => [i.recordId, i.kind])).toEqual([[minutes, 'minutes_proposals']])
  })
})

describe('only what the member reads', () => {
  /** Records Alice is the turn of but cannot read, and other noise that must change nothing. */
  function addUnreadable() {
    put('task', 'awaiting_acceptance', { assignee: 'u-alice' }, { place: { owner: 'u-bob' }, hidden: true })
    put('approval', 'pending', { assignee: 'u-alice', next_actor: 'u-alice' }, { place: { members: ['u-bob', 'u-carol'] }, hidden: true })
    put('reply_request', 'open', { assignee: 'u-alice', due: '2026-01-01' }, { place: { scope: 'hr' }, hidden: true })
    for (let i = 0; i < 600; i++) put('interaction', 'unclaimed', {}, { place: { scope: 'hr' }, hidden: true })
    const hidden = put('task', 'preparing', { assignee: 'u-alice' }, { place: { owner: 'u-carol' }, hidden: true })
    for (let i = 0; i < DECIDE_PAGE + 5; i++) run(`run-0hidden${String(i).padStart(4, '0')}`, i === 0 ? hidden : `task-h-gone${i}`, 'waiting_person')
    run('run-job', 'occ.0001', 'waiting_person', 'u-alice', { kind: 'job_occurrence' })
    // The unreadable proposal of a readable meeting.
    const meeting = put('meeting', 'read', { assignee: 'u-alice' })
    const minutes = put('task', 'todo', { assignee: 'u-alice', requested_by: 'u-alice', task_kind: 'minutes_review' })
    link(minutes, 'meeting', meeting)
    link(put('task', 'proposed', { assignee: 'u-bob' }, { place: { scope: 'hr' }, hidden: true }), 'meeting', meeting)
    // The member's turn in more records they cannot read than a page holds.
    for (let i = 0; i < DECIDE_PAGE + 5; i++) put('task', 'awaiting_acceptance', { assignee: 'u-alice' }, { place: { owner: 'u-bob' }, hidden: true })
    // Another company's.
    put('task', 'awaiting_acceptance', { assignee: 'u-alice' }, { co: 'b' })
  }

  it('unreadable records don\'t change items / total / coverage / order', () => {
    everyKind()
    const before = strip(list('u-alice'))
    addUnreadable()
    expect(strip(list('u-alice'))).toEqual(before)
  })

  it('…also around the cap: 199, 200 and 201 readable items', () => {
    for (const n of [DECIDE_MAX - 1, DECIDE_MAX, DECIDE_MAX + 1]) {
      conn.prepare("DELETE FROM records WHERE company_id = 'a'").run()
      conn.prepare("DELETE FROM record_state WHERE company_id = 'a'").run()
      conn.prepare("DELETE FROM record_ledger WHERE company_id = 'a'").run()
      conn.prepare("DELETE FROM record_links WHERE company_id = 'a'").run()
      conn.prepare("DELETE FROM record_viewers WHERE company_id = 'a'").run()
      conn.prepare("DELETE FROM ai_runs WHERE company_id = 'a'").run()
      for (let i = 0; i < n; i++) put('task', 'awaiting_acceptance', { assignee: 'u-alice', due: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}` })
      const before = strip(list('u-alice'))
      expect(before.total).toBe(n)
      expect(before.items.length).toBe(Math.min(n, DECIDE_MAX))
      expect(before.coverage).toEqual(n > DECIDE_MAX ? ['items_cap'] : [])
      addUnreadable()
      expect(strip(list('u-alice'))).toEqual(before)
    }
  })

  it('a record of the member\'s turn made unreadable leaves the list', () => {
    const id = put('task', 'awaiting_acceptance', { assignee: 'u-alice' })
    expect(list('u-alice').total).toBe(1)
    source.forCompany('a').records.setPlace(id, { folder: null, personalOwner: 'u-bob' }, TS)
    expect(list('u-alice')).toMatchObject({ total: 0, items: [] })
  })

  it('owner-only never appears to anyone else, owners and admins included', () => {
    const id = put('task', 'awaiting_acceptance', { assignee: 'u-owner', next_actor: 'u-admin' }, { place: { owner: 'u-carol' } })
    for (const u of ['u-owner', 'u-admin', 'u-alice']) expect(JSON.stringify(list(u))).not.toContain(id)
    covers['u-admin'] = ['u-carol']
    expect(JSON.stringify(list('u-admin'))).not.toContain(id)
  })

  it('members-only: only the listed', () => {
    const id = put('approval', 'pending', { assignee: 'u-alice', next_actor: 'u-alice' }, { place: { members: ['u-alice'] } })
    expect(list('u-alice').items.map(i => i.recordId)).toEqual([id])
    const other = put('approval', 'pending', { assignee: 'u-admin', next_actor: 'u-admin' }, { place: { members: ['u-alice'] } })
    expect(JSON.stringify(list('u-admin'))).not.toContain(other)
    expect(JSON.stringify(list('u-owner'))).not.toContain(other)
  })

  it('a proposal across a private folder (linkAllowed false) is not counted, even for someone who reads both', () => {
    conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a', 'hr-alice', 'hr', 'user', 'u-alice', 1, 1, ?)").run(TS)
    const meeting = put('meeting', 'read', { assignee: 'u-alice' }, { place: { scope: 'hr' } })
    const minutes = put('task', 'todo', { assignee: 'u-alice', requested_by: 'u-alice', task_kind: 'minutes_review' }, { place: { scope: 'hr' } })
    link(minutes, 'meeting', meeting)
    // Outside the folder, linking in: shown or followed for nobody.
    link(put('task', 'proposed', { assignee: 'u-alice' }), 'meeting', meeting)
    expect(list('u-alice').items).toEqual([])
    link(put('task', 'proposed', { assignee: 'u-alice' }, { place: { scope: 'hr' } }), 'meeting', meeting)
    expect(list('u-alice').items.map(i => i.kind)).toEqual(['minutes_proposals'])
  })

  it('the minutes review\'s meeting counts only when the member reads it and the link is allowed', () => {
    const hiddenMeeting = put('meeting', 'read', {}, { place: { owner: 'u-carol' } })
    const m1 = put('task', 'todo', { assignee: 'u-alice', requested_by: 'u-alice', task_kind: 'minutes_review' })
    link(m1, 'meeting', hiddenMeeting)
    link(put('task', 'proposed', { assignee: 'u-alice' }), 'meeting', hiddenMeeting)
    conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a', 'hr-alice', 'hr', 'user', 'u-alice', 1, 1, ?)").run(TS)
    const privateMeeting = put('meeting', 'read', { assignee: 'u-alice' }, { place: { scope: 'hr' } })
    const m2 = put('task', 'todo', { assignee: 'u-alice', requested_by: 'u-alice', task_kind: 'minutes_review' })
    link(m2, 'meeting', privateMeeting)
    link(put('task', 'proposed', { assignee: 'u-alice' }, { place: { scope: 'hr' } }), 'meeting', privateMeeting)
    expect(list('u-alice').items).toEqual([])
  })

  it('a minutes review names its meeting only while that meeting asks the member; never another\'s, never for whom they cover', () => {
    const { minutes } = everyKind()
    const meeting = (conn.prepare("SELECT target_id FROM record_links WHERE source_id = ? AND name = 'meeting'").get(minutes) as { target_id: string }).target_id
    const row = (who: string) => list(who).items.find(i => i.recordId === minutes)
    expect(row('u-alice')).not.toHaveProperty('askMeetingId')
    askedMeetings = { 'u-alice': ['meeting-other1'] }
    expect(row('u-alice')).not.toHaveProperty('askMeetingId')
    expect(JSON.stringify(list('u-alice'))).not.toContain('meeting-other1')
    askedMeetings = { 'u-alice': [meeting] }
    expect(row('u-alice')).toMatchObject({ kind: 'minutes_proposals', askMeetingId: meeting })
    expect(list('u-alice').items.filter(i => i.askMeetingId)).toHaveLength(1)
    // Bob stands in for Alice: the row is his to see, the question stays hers.
    covers = { 'u-bob': ['u-alice'] }
    expect(row('u-bob')).toMatchObject({ actingFor: 'u-alice' })
    expect(row('u-bob')).not.toHaveProperty('askMeetingId')
  })

  it('a reply request\'s contact: its id only when the member reads it; the key stays record:<reply request>', () => {
    const readable = put('interaction', 'handled', { assignee: 'u-alice' })
    const r1 = put('reply_request', 'open', { assignee: 'u-alice' })
    link(r1, 'interaction', readable)
    const hidden = put('interaction', 'handled', {}, { place: { owner: 'u-carol' } })
    const r2 = put('reply_request', 'open', { assignee: 'u-alice' })
    link(r2, 'interaction', hidden)
    const gone = put('interaction', 'handled', { assignee: 'u-alice' })
    const r3 = put('reply_request', 'open', { assignee: 'u-alice' })
    link(r3, 'interaction', gone)
    source.forCompany('a').records.markRemoved(gone, TS)
    const a = list('u-alice')
    const by = Object.fromEntries(a.items.map(i => [i.recordId, i]))
    expect(by[r1]).toMatchObject({ key: `record:${r1}`, contactId: readable })
    expect(by[r2].key).toBe(`record:${r2}`)
    expect(by[r2].contactId).toBeUndefined()
    expect(by[r3].contactId).toBeUndefined()
    expect(JSON.stringify(a)).not.toContain(hidden)
  })
})

describe('「確かめて送る」: the items of a set still to press are one job', () => {
  it('each item of the set carries its ref, named by the record it was prepared on; nothing else changes', () => {
    const deal = put('project', 'active', {}, { title: '架空商事 研修導入' })
    const stage = put('approval', 'pending', { assignee: 'u-alice', next_actor: 'u-alice', requested_by: 'u-alice' })
    const amount = put('approval', 'pending', { assignee: 'u-alice', next_actor: 'u-alice', requested_by: 'u-alice' })
    const other = put('approval', 'pending', { assignee: 'u-alice', next_actor: 'u-alice', requested_by: 'u-bob' })
    const plain = strip(list('u-alice'))
    const a = service.list(m('u-alice'), { sets: [{ runId: 'run-set1', recordId: deal, itemIds: [stage, amount, 'outbound_message-0000aa'], at: TS }] })
    const ref = { key: 'set:run-set1', recordId: deal, title: '架空商事 研修導入', count: 3 }
    expect(a.items.find(i => i.recordId === stage)?.set).toEqual(ref)
    expect(a.items.find(i => i.recordId === amount)?.set).toEqual(ref)
    expect(a.items.find(i => i.recordId === other)?.set).toBeUndefined()
    // The rows, the total and the order are the list's own.
    expect(strip({ ...a, items: a.items.map(i => { const copy = { ...i }; delete copy.set; return copy }) })).toEqual(plain)
  })

  it('the runs looked at: the member\'s own closed runs on records since the day asked, newest first', () => {
    run('run-mine', 'project-r000001', 'done')
    run('run-open', 'project-r000002', 'waiting_person')
    run('run-bob', 'project-r000003', 'done', 'u-bob')
    run('run-job', 'occ.0001', 'done', 'u-alice', { kind: 'job_occurrence' })
    const r = source.forCompany('a').aiRuns
    expect(r.closedOnRecordsSince('u-alice', TS, 10).map(x => x.id)).toEqual(['run-mine'])
    expect(r.closedOnRecordsSince('u-alice', '2026-12-01T00:00:01.000Z', 10)).toEqual([])
  })

  it('a set of only a mail draft (no decision of its own) is, for an app that draws it, one row 「案ができました」 on its record; a record already a row gets no second one', () => {
    const deal = put('project', 'active', {}, { title: '架空商事 研修導入' })
    const before = list('u-alice')
    const mailOnly = [{ runId: 'run-mail', recordId: deal, itemIds: ['outbound_message-0000aa'], at: TS }]
    // An app without the mark (`?sets=rows`) gets no such row: it would take it for the record and hide its notices.
    expect(service.list(m('u-alice'), { sets: mailOnly })).toEqual(before)
    const a = service.list(m('u-alice'), { sets: mailOnly, setRows: true })
    expect(a.items.filter(i => i.recordId === deal)).toEqual([{
      key: `record:${deal}`, kind: 'came_back', back: 'draft_ready', recordId: deal, recordType: 'project', title: '架空商事 研修導入', at: TS, due: null,
      set: { key: 'set:run-mail', recordId: deal, title: '架空商事 研修導入', count: 1 },
    }])
    expect(a.total).toBe(before.total + 1)
    // The same record twice (two sets on it): one row.
    expect(service.list(m('u-alice'), { sets: [...mailOnly, { ...mailOnly[0], runId: 'run-older' }], setRows: true }).items.filter(i => i.recordId === deal)).toHaveLength(1)
    // A record that is a row already: that row opens the same card, no second one.
    const asked = put('approval', 'pending', { assignee: 'u-alice', next_actor: 'u-alice', requested_by: 'u-bob' })
    expect(service.list(m('u-alice'), { sets: [{ ...mailOnly[0], recordId: asked }], setRows: true }).items.filter(i => i.recordId === asked)).toHaveLength(1)
    // A record the member cannot read, or one gone: no row, no name.
    const hidden = put('project', 'active', {}, { place: { owner: 'u-bob' }, title: '見えない案件' })
    const hid = service.list(m('u-alice'), { sets: [{ ...mailOnly[0], recordId: hidden }], setRows: true })
    expect(hid.total).toBe(list('u-alice').total)
    expect(JSON.stringify(hid)).not.toContain(hidden)
  })

  it('a set being corrected: left halfway, a mail alone is a row; at work it waits for nobody; the record\'s own 「止まりました」 of that run is the same job', () => {
    const deal = put('project', 'active', {}, { title: '架空商事 研修導入' })
    const mail = (correcting: 'working' | 'stopped') => [{ runId: 'run-fix', recordId: deal, itemIds: ['outbound_message-0000aa'], at: TS, correcting }]
    const rows = (correcting: 'working' | 'stopped') => service.list(m('u-alice'), { sets: mail(correcting), setRows: true }).items.filter(i => i.recordId === deal)
    expect(rows('stopped').map(i => i.set?.correcting)).toEqual(['stopped'])
    expect(rows('working')).toEqual([])
    // The record on the AI's turn whose correction stopped: its own row, now of the same job.
    const work = put('task', 'preparing', { assignee: 'u-alice' })
    run('run-fix', work, 'waiting_person')
    const own = service.list(m('u-alice'), { sets: mail('stopped').map(s => ({ ...s, recordId: work })), setRows: true }).items.filter(i => i.recordId === work)
    expect(own.map(i => [i.back, i.set?.key])).toEqual([['stopped', 'set:run-fix']])
  })

  it('a set whose record the member does not read names nothing: its items stay rows of their own', () => {
    const hidden = put('project', 'active', {}, { place: { owner: 'u-bob' }, title: '見えない案件' })
    const stage = put('approval', 'pending', { assignee: 'u-alice', next_actor: 'u-alice', requested_by: 'u-alice' })
    const a = service.list(m('u-alice'), { sets: [{ runId: 'run-set1', recordId: hidden, itemIds: [stage], at: TS }] })
    expect(a.items.find(i => i.recordId === stage)?.set).toBeUndefined()
    expect(JSON.stringify(a)).not.toContain('見えない案件')
    expect(JSON.stringify(a)).not.toContain(hidden)
  })
})

describe('頼まれごと (`handed`): only for an app that asks', () => {
  const ask = (userId: string) => service.list(m(userId), { handed: true })
  const made = (actor: string, kind: 'human' | 'ai' | 'external' = 'human', state = 'todo'): Entry => ({ v: 1, action: 'create', to: state, actor, kind })
  const rows = (a: DecideListAnswer) => Object.fromEntries(a.items.map(i => [i.recordId, [i.kind, i.detail ?? null]]))

  it('not asked: the very same answer, whatever was handed to her', () => {
    everyKind()
    const before = JSON.stringify(list('u-alice'))
    put('task', 'todo', { assignee: 'u-alice', requested_by: 'u-bob', due: '2026-01-01' }, { entries: [made('u-bob')] })
    expect(JSON.stringify(list('u-alice'))).toBe(before)
    expect(JSON.stringify(service.list(m('u-alice'), { handed: false }))).toBe(before)
  })

  it('her turn in a task someone else, a 自動の仕事 or an AI run made, with its due; not what she or her AI in a conversation made', () => {
    const bobs = put('task', 'in_progress', { assignee: 'u-alice', requested_by: 'u-bob', due: '2026-12-09' }, { entries: [made('u-bob')] })
    const job = put('task', 'todo', { assignee: 'u-alice' }, { entries: [made('acb:job', 'external')], place: { owner: 'u-alice' } })
    const byRun = put('task', 'todo', { assignee: 'u-alice', requested_by: 'u-alice' }, { entries: [made('u-alice', 'ai')] })
    conn.prepare("UPDATE record_ledger SET run_id = 'run-x' WHERE record_id = ?").run(byRun)
    // Bob wrote Alice's name as the one asking: still not hers.
    const named = put('task', 'todo', { assignee: 'u-alice', requested_by: 'u-alice' }, { entries: [made('u-bob')] })
    // A 案 her own AI proposed, taken up by Bob.
    const adopted = put('task', 'todo', { assignee: 'u-alice', requested_by: 'u-alice' }, { entries: [made('u-alice', 'ai', 'proposed'), { v: 2, action: 'adopt', from: 'proposed', to: 'todo', actor: 'u-bob' }] })
    put('task', 'todo', { assignee: 'u-alice', requested_by: 'u-alice' }, { entries: [made('u-alice')] })
    put('task', 'todo', { assignee: 'u-alice', requested_by: 'u-alice' }, { entries: [made('u-alice', 'ai')] })
    // Not her turn: waiting for a reply, the AI's turn, done, Bob's.
    for (const state of ['waiting', 'preparing', 'done', 'proposed']) put('task', state, { assignee: 'u-alice', requested_by: 'u-bob' }, { entries: [made('u-bob')] })
    put('task', 'todo', { assignee: 'u-bob', requested_by: 'u-carol' }, { entries: [made('u-carol')] })
    const a = ask('u-alice')
    expect(rows(a)).toEqual(Object.fromEntries([bobs, job, byRun, named, adopted].map(id => [id, ['asked', 'handed']])))
    expect(a.items[0]).toMatchObject({ recordId: bobs, due: '2026-12-09' })
    expect(a.handed).toEqual({ total: 5 })
  })

  it('one row per record: what is already a decision keeps its kind', () => {
    const before = rows(list('u-alice'))
    const ids = everyKind()
    const plain = rows(list('u-alice'))
    expect(before).toEqual({})
    const asked = ask('u-alice')
    expect(new Set(asked.items.map(i => i.key)).size).toBe(asked.items.length)
    for (const [id, kind] of Object.entries(plain)) expect(rows(asked)[id], id).toEqual(kind)
    expect(rows(asked)[ids.prepared]).toEqual(['came_back', null])
  })

  it('unreadable ones change nothing: not items, not the counts, not the order', () => {
    put('task', 'todo', { assignee: 'u-alice', requested_by: 'u-bob' }, { entries: [made('u-bob')] })
    const before = strip(ask('u-alice'))
    expect(before.total).toBe(1)
    const hidden = [{ owner: 'u-bob' }, { members: ['u-bob'] }, { scope: 'hr' as const }]
    for (const place of hidden) put('task', 'todo', { assignee: 'u-alice', requested_by: 'u-bob', due: '2026-01-01' }, { place, hidden: true, entries: [made('u-bob')] })
    expect(strip(ask('u-alice'))).toEqual(before)
  })

  it('who covers for someone sees what was handed to them; what either of the two made is not', () => {
    const id = put('task', 'todo', { assignee: 'u-bob', requested_by: 'u-carol' }, { entries: [made('u-carol')] })
    put('task', 'todo', { assignee: 'u-bob', requested_by: 'u-bob' }, { entries: [made('u-bob')] })
    put('task', 'todo', { assignee: 'u-bob', requested_by: 'u-alice' }, { entries: [made('u-alice')] })
    expect(ask('u-alice').items).toEqual([])
    covers['u-alice'] = ['u-bob']
    expect(ask('u-alice').items).toMatchObject([{ recordId: id, detail: 'handed', actingFor: 'u-bob' }])
  })

  it('more than the cap: said so, and never at the cost of another decision', () => {
    for (let i = 0; i < DECIDE_MAX + 5; i++) put('task', 'todo', { assignee: 'u-alice', requested_by: 'u-bob', due: '2026-01-01' }, { entries: [made('u-bob')] })
    const decision = put('approval', 'pending', { assignee: 'u-alice', next_actor: 'u-alice' })
    const a = ask('u-alice')
    expect(a.items.length).toBe(DECIDE_MAX)
    expect(a).toMatchObject({ total: DECIDE_MAX + 6, coverage: ['items_cap'], handed: { total: DECIDE_MAX + 5 } })
    // Still in the list's own order: without a due it is the last, and it is there.
    expect(a.items[a.items.length - 1].recordId).toBe(decision)
  })

  it('writes nothing', () => {
    put('task', 'todo', { assignee: 'u-alice', requested_by: 'u-bob' }, { entries: [made('u-bob')] })
    const before = snapshot()
    ask('u-alice')
    expect(snapshot()).toBe(before)
  })
})

describe('another type\'s work that first comes to her (design 型の型の入れ替え §9-4)', () => {
  /** A business plugin's work type (not a core type). */
  const DEAL_TASK = `---
label: 商談のやること
version: 1
storage: server
implements: [work]
fields:
  requested_by: { label: 始めた人, kind: person, source: server }
  assignee:     { label: 担当, kind: person, source: server }
  next_actor:   { label: 次に動く人, kind: person, source: server }
  waiting_on:   { label: 待っているもの, kind: text, source: server }
  due:          { label: 期限, kind: date, source: server }
states: [open, waiting, done]
initial: open
final: [done]
actions:
  close: { label: 終える, from: [open, waiting], to: done, who: [assignee] }
---
`
  const install = (co = 'a') => {
    const t = parseTypeFile('deal_task', DEAL_TASK)
    if (!t.ok) throw new Error(t.errors.join())
    source.forCompany(co).records.insertTypeVersion({ name: 'deal_task', version: 1, definition: canonicalTypeJson(t.definition), source: 'plugin', commitSha: null, createdAt: TS })
  }
  const made = (actor: string, kind: 'human' | 'ai' | 'external' = 'human', assignee = 'u-alice'): Entry =>
    ({ v: 1, action: 'create', to: 'open', actor, kind, changes: [['state', null, 'open'], ['assignee', null, assignee]] })
  const deal = (fields: Record<string, string>, entries: Entry[], opts: { place?: Place; hidden?: boolean } = {}) =>
    put('deal_task', 'open', fields, { entries, ...opts })
  const arrivals = (userId: string) => service.list(m(userId))
  const rows = (a: DecideListAnswer) => Object.fromEntries(a.items.map(i => [i.recordId, [i.kind, i.detail ?? null]]))

  beforeEach(() => install())

  it('made for her by Bob (or Bob\'s AI): 頼まれています with its due; not her own, an import, or one waiting on something', () => {
    const bobs = deal({ assignee: 'u-alice', due: '2026-12-09' }, [made('u-bob')])
    const bobsAi = deal({ assignee: 'u-alice' }, [{ ...made('u-alice', 'ai') }])
    conn.prepare("UPDATE record_ledger SET asked_by = 'u-bob' WHERE record_id = ?").run(bobsAi)
    deal({ assignee: 'u-alice' }, [made('u-alice')])
    deal({ assignee: 'u-alice' }, [made('acb:plugin', 'external')])
    deal({ assignee: 'u-alice', waiting_on: '先方の返事' }, [made('u-bob')])
    // Dealt with: she wrote after it came.
    deal({ assignee: 'u-alice' }, [made('u-bob'), { v: 2, action: 'set_tags', actor: 'u-alice' }])
    // Bob's turn, and done.
    deal({ assignee: 'u-bob' }, [made('u-carol', 'human', 'u-bob')])
    put('deal_task', 'done', { assignee: 'u-alice' }, { entries: [made('u-bob')] })
    const a = arrivals('u-alice')
    expect(rows(a)).toEqual({ [bobs]: ['asked', 'handed'], [bobsAi]: ['asked', 'handed'] })
    expect(a.items[0]).toMatchObject({ recordId: bobs, recordType: 'deal_task', due: '2026-12-09', title: `件名 ${bobs}` })
    expect(a.handed).toBeUndefined()
  })

  it('unreadable ones change nothing: not items, not the counts, not the order; a removed one is gone', () => {
    const id = deal({ assignee: 'u-alice' }, [made('u-bob')])
    const before = strip(arrivals('u-alice'))
    expect(before.total).toBe(1)
    for (const place of [{ owner: 'u-bob' }, { members: ['u-bob'] }, { scope: 'hr' as const }]) {
      deal({ assignee: 'u-alice', due: '2026-01-01' }, [made('u-bob')], { place, hidden: true })
    }
    const gone = deal({ assignee: 'u-alice', due: '2026-01-01' }, [made('u-bob')])
    conn.prepare('UPDATE records SET removed_at = ? WHERE id = ?').run(TS, gone)
    expect(strip(arrivals('u-alice'))).toEqual(before)
    expect(before.items.map(i => i.recordId)).toEqual([id])
  })

  it('the type\'s feature off: no decision', () => {
    deal({ assignee: 'u-alice' }, [made('u-bob')])
    offTypes.add('deal_task')
    expect(arrivals('u-alice').items).toEqual([])
  })

  it('the delegate sees what was asked of the absent member, marked actingFor', () => {
    const id = deal({ assignee: 'u-bob' }, [made('u-carol', 'human', 'u-bob')])
    deal({ assignee: 'u-bob' }, [made('u-bob', 'human', 'u-bob')])
    expect(arrivals('u-alice').items).toEqual([])
    covers['u-alice'] = ['u-bob']
    expect(arrivals('u-alice').items).toMatchObject([{ recordId: id, kind: 'asked', detail: 'handed', actingFor: 'u-bob' }])
  })

  it('more than the cap: cut first, never at the cost of another decision', () => {
    for (let i = 0; i < DECIDE_MAX + 5; i++) deal({ assignee: 'u-alice', due: '2026-01-01' }, [made('u-bob')])
    const decision = put('approval', 'pending', { assignee: 'u-alice', next_actor: 'u-alice' })
    const a = arrivals('u-alice')
    expect(a.items.length).toBe(DECIDE_MAX)
    expect(a).toMatchObject({ total: DECIDE_MAX + 6, coverage: ['items_cap'] })
    expect(a.items.some(i => i.recordId === decision)).toBe(true)
  })

  it('an arrival older than the newest 50 ledger rows is not shown', () => {
    const tags = (n: number): Entry[] => Array.from({ length: n }, (_, i) => ({ v: 2 + i, action: 'set_tags', actor: 'u-bob' }))
    const within = deal({ assignee: 'u-alice' }, [made('u-bob'), ...tags(49)])
    deal({ assignee: 'u-alice' }, [made('u-bob'), ...tags(50)])
    expect(arrivals('u-alice').items.map(i => i.recordId)).toEqual([within])
  })

  it('writes nothing', () => {
    deal({ assignee: 'u-alice' }, [made('u-bob')])
    const before = snapshot()
    arrivals('u-alice')
    expect(snapshot()).toBe(before)
  })
})

describe('switches, companies, writes', () => {
  it('GET changes no table at all', () => {
    everyKind()
    const before = snapshot()
    list('u-alice')
    list('u-owner')
    expect(snapshot()).toBe(before)
  })

  it('a type whose feature is off is no decision; records off → available: false and nothing else', () => {
    const ids = everyKind()
    offTypes.add('task')
    expect(list('u-alice').items.map(i => i.recordId)).not.toContain(ids.accept)
    expect(list('u-alice').items.every(i => i.recordType !== 'task')).toBe(true)
    source.forCompany('a').records.setEnabled(false, 'u-owner', TS)
    expect(list('u-alice')).toEqual({ available: false, items: [], total: 0, coverage: [], checkedAt: '2026-12-02T01:00:00.000Z' })
  })

  it('another company\'s records are its own members\' only', () => {
    const inB = put('task', 'awaiting_acceptance', { assignee: 'u-alice' }, { co: 'b' })
    expect(JSON.stringify(list('u-alice'))).not.toContain(inB)
    expect(list('u-alice', 'b').items.map(i => i.recordId)).toEqual([inB])
  })
})

/**
 * 「AI が済ませたもの」 (`aiDone`): the same order of work as 決めること — every candidate read and checked before anything
 * about it is looked at, the cap last. (Its kinds over the real intake and engine: inbox.test.ts 「AI が済ませたもの」.)
 */
describe('「AI が済ませたもの」: only what the member reads', () => {
  const aiDone = (userId: string, co = 'a') => service.aiDone(m(userId, co))
  const stripDone = (a: ReturnType<typeof aiDone>) => ({ ...a, checkedAt: '' })
  const recent = (minute: number) => `2026-12-01T10:${String(minute % 60).padStart(2, '0')}:00.000Z`
  /** A message intake left out (bulk), at `at`. */
  const bulk = (place: Place, at: string, opts: { hidden?: boolean; co?: string } = {}) =>
    put('interaction', 'excluded', { assignee: 'u-alice', intake_reason: 'bulk' }, { place, at, ...opts, entries: [{ v: 1, action: 'create', to: 'excluded', actor: 'acb:inbox', kind: 'external', at }] })
  /** A message the AI judged 返事は要らない, at `at`. */
  const noReply = (place: Place, at: string, opts: { hidden?: boolean } = {}) =>
    put('interaction', 'handled', { assignee: 'u-alice' }, { place, at, ...opts, entries: [
      { v: 1, action: 'create', to: 'received', actor: 'acb:inbox', kind: 'external', at },
      { v: 2, action: 'judge', from: 'received', to: 'handled', actor: 'u-alice', kind: 'ai', at },
    ] })

  /** Her messages she cannot read (someone's owner-only, a list without her, a private folder, another company), and work she cannot read. */
  function addUnreadable(readableNoReply: string) {
    for (let i = 0; i < DECIDE_PAGE + 5; i++) bulk({ owner: 'u-bob' }, recent(i), { hidden: true })
    bulk({ members: ['u-bob', 'u-carol'] }, recent(1), { hidden: true })
    noReply({ scope: 'hr' }, recent(2), { hidden: true })
    bulk({ owner: 'u-alice' }, recent(3), { co: 'b' })
    // Someone's task she cannot read, made from her message: it does not take the message off her list.
    link(put('task', 'todo', { assignee: 'u-bob' }, { place: { owner: 'u-bob' }, hidden: true }), 'interaction', readableNoReply)
  }

  it('unreadable messages and work don\'t change items / total / order', () => {
    const own = noReply({ owner: 'u-alice' }, recent(5))
    bulk({ owner: 'u-alice' }, recent(4))
    bulk({ members: ['u-alice', 'u-bob'] }, recent(6))
    const before = stripDone(aiDone('u-alice'))
    expect(before.total).toBe(3)
    expect(before.items.map(i => i.why)).toEqual(['bulk', 'no_reply', 'bulk'])
    addUnreadable(own)
    expect(stripDone(aiDone('u-alice'))).toEqual(before)
  })

  it('…also around the cap: 99, 100 and 101 readable items', () => {
    for (const n of [AI_DONE_MAX - 1, AI_DONE_MAX, AI_DONE_MAX + 1]) {
      for (const t of ['records', 'record_state', 'record_ledger', 'record_links', 'record_viewers']) conn.prepare(`DELETE FROM ${t} WHERE company_id IN ('a', 'b')`).run()
      let first = ''
      for (let i = 0; i < n; i++) {
        const id = bulk({ owner: 'u-alice' }, `2026-12-01T${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00.000Z`)
        if (i === 0) first = id
      }
      const before = stripDone(aiDone('u-alice'))
      expect(before.total).toBe(n)
      expect(before.items.length).toBe(Math.min(n, AI_DONE_MAX))
      addUnreadable(first)
      expect(stripDone(aiDone('u-alice'))).toEqual(before)
    }
  })

  it('owner-only never to anyone else, owners and admins included; a record made unreadable leaves', () => {
    const id = bulk({ owner: 'u-alice' }, recent(1))
    for (const u of ['u-owner', 'u-admin', 'u-bob']) expect(JSON.stringify(aiDone(u))).not.toContain(id)
    expect(aiDone('u-alice').total).toBe(1)
    source.forCompany('a').records.setPlace(id, { folder: null, personalOwner: 'u-bob' }, TS)
    expect(aiDone('u-alice')).toMatchObject({ total: 0, items: [] })
  })

  it('her own 「やることにしない」 is not the AI\'s; closed before the window is not listed', () => {
    put('interaction', 'excluded', { assignee: 'u-alice' }, { place: { owner: 'u-alice' }, entries: [
      { v: 1, action: 'create', to: 'unsure', actor: 'acb:inbox', kind: 'external' }, { v: 2, action: 'drop', from: 'unsure', to: 'excluded', actor: 'u-alice' },
    ] })
    bulk({ owner: 'u-alice' }, '2026-11-24T00:00:00.000Z')
    expect(aiDone('u-alice').total).toBe(0)
  })

  it('only the inbox\'s own actor counts as intake; her own AI at her request is not 「without asking her」', () => {
    // Another outside actor creating a message directly in やることにしなかった is not intake's newsletter rule.
    put('interaction', 'excluded', { assignee: 'u-alice', intake_reason: 'bulk' }, { place: { owner: 'u-alice' }, entries: [
      { v: 1, action: 'create', to: 'excluded', actor: 'plugin:other', kind: 'external', at: recent(1) },
    ] })
    const asked = noReply({ owner: 'u-alice' }, recent(2))
    const setAside = put('interaction', 'excluded', { assignee: 'u-alice' }, { place: { owner: 'u-alice' }, entries: [
      { v: 1, action: 'create', to: 'received', actor: 'acb:inbox', kind: 'external', at: recent(3) },
      { v: 2, action: 'judge', from: 'received', to: 'excluded', actor: 'u-alice', kind: 'ai', at: recent(3) },
    ] })
    expect(aiDone('u-alice').items.map(i => i.recordId).sort()).toEqual([asked, setAside].sort())
    conn.prepare("UPDATE record_ledger SET asked_by = 'u-alice' WHERE company_id = 'a' AND record_id IN (?, ?) AND version = 2").run(asked, setAside)
    expect(aiDone('u-alice')).toMatchObject({ total: 0, items: [] })
  })

  it('work made from a message counts only through an allowed link (linkAllowed), as 決めること\'s contacts', () => {
    conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a', 'hr-alice', 'hr', 'user', 'u-alice', 1, 1, ?)").run(TS)
    const inHr = noReply({ scope: 'hr' }, recent(1))
    // A task outside the private folder linking in: shown or followed for nobody, so it does not take the message off.
    link(put('task', 'todo', { assignee: 'u-alice' }), 'interaction', inHr)
    expect(aiDone('u-alice').items.map(i => i.recordId)).toEqual([inHr])
    link(put('task', 'todo', { assignee: 'u-alice' }, { place: { scope: 'hr' } }), 'interaction', inHr)
    expect(aiDone('u-alice').total).toBe(0)
  })

  it('GET changes no table at all; records off → available: false', () => {
    noReply({ owner: 'u-alice' }, recent(1))
    const before = snapshot()
    aiDone('u-alice')
    aiDone('u-owner')
    expect(snapshot()).toBe(before)
    source.forCompany('a').records.setEnabled(false, 'u-owner', TS)
    expect(aiDone('u-alice')).toEqual({ available: false, items: [], total: 0, days: 7, checkedAt: '2026-12-02T01:00:00.000Z' })
  })
})
