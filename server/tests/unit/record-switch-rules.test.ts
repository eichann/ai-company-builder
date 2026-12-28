/**
 * What a member's 「画面に出す物」 leaves out (tasks.md "Each member's record switches"): their notices
 * (services/record-switch-notices.ts) and what their AI makes by itself (services/own-ai-makes.ts), on the real schema.
 *
 * - a notice is left out for the member who turned its kind off alone, and never one about what someone else asked of
 *   them, a wait they began, or a department's message;
 * - their AI working by itself makes none of a kind they turned off — except for someone else, or from a meeting others
 *   are on, or a business plugin's step the company marked as required (F20); a consultation is not touched.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createRecordEngine, createServiceRecordWriter, type RecordEngine } from '../../src/services/record-engine'
import { createOwnAiMakes, type OwnAiMakes } from '../../src/services/own-ai-makes'
import { createRecordSwitchWork } from '../../src/services/record-switch-work'
import { createRecordSwitches } from '../../src/services/record-switches'
import { createRecordSwitchNotices } from '../../src/services/record-switch-notices'
import { RECORD_SWITCHES, type RecordSwitch } from '../../../shared/core/record-switches'
import { insertRun } from '../helpers/run-move'

const TS = '2026-12-11T00:00:00.000Z'
const PEOPLE = ['u-owner', 'u-alice', 'u-bob']
const ROLE = (u: string) => (u === 'u-owner' ? 'owner' : 'member')
let source: CompanyDataSource
let writer: ReturnType<typeof createServiceRecordWriter>
let engine: RecordEngine
let makes: OwnAiMakes
/** `<member>:<kind>` turned off. */
let off: Set<string>
let hidden: (user: string, kind: string, id: string) => boolean

const m = (userId: string) => ({ companyId: 'a', userId, role: ROLE(userId) })
type Create = Parameters<ReturnType<typeof createServiceRecordWriter>['create']>[1]
const HUMAN = (id: string) => ({ id, kind: 'human' as const })
const AI = (id: string) => ({ id, kind: 'ai' as const, source: 'claude-code' })
function made(body: Omit<Create, 'folder'> & Partial<Pick<Create, 'folder'>>): string {
  const r = writer.create('a', { folder: null, ...body } as Create)
  if (!r.ok) throw new Error(r.reason)
  return r.record.id
}
const meeting = (people: string[]) => made({ type: 'meeting', title: '定例', members: people, state: 'arrived', fields: {}, actor: { id: 'google', kind: 'external', source: 'google' } } as never)

beforeEach(() => {
  off = new Set()
  const conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  conn.prepare("INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES ('a', 'a', 'a', 'u-owner', ?, ?)").run(TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('a-root', 'a', '', 'company', ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a-root-r', 'a-root', 'everyone', NULL, 1, 1, ?)").run(TS)
  const h = source.forCompany('a')
  h.records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(h.records, TS)
  const shared = {
    companyData: source, transactions: sqliteTransactions(conn), clock: { now: () => TS, nowMs: () => Date.parse(TS) },
    ids: { newId: () => crypto.randomUUID(), newToken: () => crypto.randomUUID().replace(/-/g, '') },
    isMember: (_c: string, u: string) => PEOPLE.includes(u), roleOf: (_c: string, u: string) => (PEOPLE.includes(u) ? ROLE(u) : null), notify: () => {},
  }
  const on = (_c: string, u: string, which: RecordSwitch) => !off.has(`${u}:${which}`)
  writer = createServiceRecordWriter(shared)
  const work = createRecordSwitchWork({ companyData: source, clock: shared.clock, runs: on, shelf: { find: () => null } })
  makes = createOwnAiMakes({ companyData: source, stops: work.stops })
  engine = createRecordEngine({ ...shared, files: { appendHistoryLine: async () => true, fileAtCommit: async () => true }, managedFolders: () => [], ownAiMakes: makes })
  const hiddenFrom = createRecordSwitchNotices({ companyData: source, hiddenKinds: co => u => new Set(RECORD_SWITCHES.filter(s => !on(co, u, s))) })
  hidden = (user, kind, id) => hiddenFrom('a')(user, kind, id)
  conn.pragma('foreign_keys = OFF')
  for (const [id, step] of [['run-read', 'minutes-reading'], ['run-plugin', 'sales__after_meeting']]) {
    insertRun(h.aiRuns, {
      id, subject: { kind: 'record', id: 'task-none' }, step, userId: 'u-alice', state: 'running', generation: 1, deviceId: 'device-pc-0001', conversationId: `conv-${id}`,
      claimExpiresAt: '2026-12-11T01:00:00.000Z', failureClass: null, failureCode: null, retryAt: null, attempts: 0, pluginVersion: null, stepsVersion: null, procedure: null, createdAt: TS, updatedAt: TS, closedAt: null,
    })
  }
  conn.pragma('foreign_keys = ON')
})

describe('the notices', () => {
  it('nothing turned off: no record is read, and the switches once per member for a set of notices', () => {
    const id = meeting(['u-alice', 'u-bob'])
    const reads: string[] = []
    const counted = <T extends object>(name: string, target: T): T => new Proxy(target, {
      get: (t, k) => {
        const v = Reflect.get(t, k) as unknown
        return typeof v === 'function' ? (...args: unknown[]) => { reads.push(`${name}.${String(k)}`); return (v as (...a: unknown[]) => unknown).apply(t, args) } : v
      },
    })
    const companyData = { forCompany: (co: string) => { const h = source.forCompany(co); return { records: counted('records', h.records), tasks: counted('tasks', h.tasks) } } } as unknown as CompanyDataSource
    const switches = createRecordSwitches({ companyData, accounts: { byIds: () => new Map() } as never, clock: { now: () => TS, nowMs: () => 0 } })
    const left = createRecordSwitchNotices({ companyData, hiddenKinds: switches.hiddenKinds })('a')
    for (let i = 0; i < 3; i++) for (const u of ['u-alice', 'u-bob']) expect(left(u, 'minutes_arrived', id)).toBe(false)
    expect(reads.sort()).toEqual(['tasks.companyRecordSwitches', 'tasks.memberRecordSwitches', 'tasks.memberRecordSwitches'])
    source.forCompany('a').tasks.saveMemberRecordSwitches('u-alice', '{"meetings":"off"}', TS)
    const next = createRecordSwitchNotices({ companyData, hiddenKinds: switches.hiddenKinds })('a')
    expect([next('u-alice', 'minutes_arrived', id), next('u-bob', 'minutes_arrived', id)]).toEqual([true, false])
  })

  it('会議 and 決めたこと: left out for the member who turned them off, nobody else', () => {
    const id = meeting(['u-alice', 'u-bob'])
    const decision = made({ type: 'decision', title: '決めた', fields: {}, actor: HUMAN('u-bob') } as never)
    expect(hidden('u-alice', 'minutes_arrived', id)).toBe(false)
    off.add('u-alice:meetings').add('u-alice:decisions')
    expect([hidden('u-alice', 'minutes_arrived', id), hidden('u-bob', 'minutes_arrived', id)]).toEqual([true, false])
    expect([hidden('u-alice', 'asked', decision), hidden('u-bob', 'asked', decision)]).toEqual([true, false])
  })

  it('やること: only what they made themselves; what someone asked of them is told', () => {
    off.add('u-alice:tasks').add('u-bob:tasks')
    const task = (by: string, assignee: string) => made({ type: 'task', title: 't', fields: { assignee, requested_by: by }, actor: HUMAN(by) } as never)
    expect(hidden('u-alice', 'due_soon', task('u-alice', 'u-alice'))).toBe(true)
    expect(hidden('u-alice', 'asked', task('u-bob', 'u-alice'))).toBe(false)
    // What they asked of someone else: its news is told to them.
    expect(hidden('u-alice', 'request_done', task('u-alice', 'u-bob'))).toBe(false)
  })

  it('来た連絡: their own only; a department\'s waits for someone, so it is told', () => {
    off.add('u-alice:messages')
    const base = { type: 'interaction', title: '件名', state: 'unsure', fields: { assignee: 'u-alice' }, actor: { id: 'mail', kind: 'external', source: 'mail' } }
    expect(hidden('u-alice', 'intake_unsure', made({ ...base, folder: undefined, personalOwner: 'u-alice' } as never))).toBe(true)
    expect(hidden('u-alice', 'intake_unsure', made({ ...base, folder: '営業部' } as never))).toBe(false)
  })

  it('返事のお願い: what the AI picked out; never one the member made, nor a wait of theirs', () => {
    off.add('u-alice:replyRequests')
    const rr = (actor: object) => made({ type: 'reply_request', title: '返事', folder: undefined, personalOwner: 'u-alice', fields: { assignee: 'u-alice' }, actor } as never)
    expect(hidden('u-alice', 'overdue', rr(AI('u-alice')))).toBe(true)
    expect(hidden('u-alice', 'reply_arrived', rr(AI('u-alice')))).toBe(false)
    expect(hidden('u-alice', 'overdue', rr(HUMAN('u-alice')))).toBe(false)
  })
})

describe('what their AI makes by itself', () => {
  const run = { kind: 'ai', runId: 'run-read' }
  it('none of a kind turned off, in a built-in step\'s run only', () => {
    expect(makes(m('u-alice'), run, { type: 'task' })).toBeNull()
    off.add('u-alice:tasks').add('u-alice:decisions')
    expect(makes(m('u-alice'), run, { type: 'task', assignee: 'u-alice' })).toMatchObject({ ok: false, body: { code: 'RECORD_SWITCH_OFF' } })
    expect(makes(m('u-alice'), run, { type: 'decision' })).not.toBeNull()
    // A consultation, the member themselves: untouched.
    expect(makes(m('u-alice'), { kind: 'ai' }, { type: 'task' })).toBeNull()
    // A business plugin's step (F20): stopped too — unless the company marked that step as required.
    expect(makes(m('u-alice'), { kind: 'ai', runId: 'run-plugin' }, { type: 'task', assignee: 'u-alice' })).toMatchObject({ ok: false, body: { code: 'RECORD_SWITCH_OFF' } })
    source.forCompany('a').tasks.setRequiredWork('plugin-step', 'sales__other_step', true, 'u-owner', TS)
    expect(makes(m('u-alice'), { kind: 'ai', runId: 'run-plugin' }, { type: 'task', assignee: 'u-alice' })).not.toBeNull()
    source.forCompany('a').tasks.setRequiredWork('plugin-step', 'sales__after_meeting', true, 'u-owner', TS)
    expect(makes(m('u-alice'), { kind: 'ai', runId: 'run-plugin' }, { type: 'task', assignee: 'u-alice' })).toBeNull()
    // A built-in step is never required (a job mark of the same name does not reach it).
    source.forCompany('a').tasks.setRequiredWork('job', 'minutes-reading', true, 'u-owner', TS)
    expect(makes(m('u-alice'), run, { type: 'task', assignee: 'u-alice' })).not.toBeNull()
    expect(makes(m('u-alice'), { kind: 'human', runId: 'run-read' }, { type: 'task' })).toBeNull()
  })

  it('what is for someone else is made: their task, or what comes from a meeting they are on', () => {
    off.add('u-alice:tasks')
    const shared = meeting(['u-alice', 'u-bob'])
    const alone = meeting(['u-alice'])
    expect(makes(m('u-alice'), run, { type: 'task', assignee: 'u-bob', meetingId: shared })).toBeNull()
    expect(makes(m('u-alice'), run, { type: 'task', meetingId: shared })).toBeNull()
    expect(makes(m('u-alice'), run, { type: 'task', assignee: 'u-alice', meetingId: shared })).not.toBeNull()
    expect(makes(m('u-alice'), run, { type: 'task', meetingId: alone })).not.toBeNull()
    expect(makes(m('u-alice'), run, { type: 'task', meetingId: 'meeting-none00' })).not.toBeNull()
  })

  it('a department\'s message is the department\'s work: made whatever the member turned off', () => {
    off.add('u-alice:tasks').add('u-alice:replyRequests')
    const message = (place: object) => made({ type: 'interaction', title: '件名', state: 'received', fields: { assignee: 'u-alice' }, actor: { id: 'mail', kind: 'external', source: 'mail' }, ...place } as never)
    const theirs = message({ folder: '営業部' })
    const own = message({ folder: undefined, personalOwner: 'u-alice' })
    for (const type of ['task', 'reply_request']) {
      expect(makes(m('u-alice'), run, { type, assignee: 'u-alice', interactionId: theirs }), type).toBeNull()
      expect(makes(m('u-alice'), run, { type, assignee: 'u-alice', interactionId: own }), type).not.toBeNull()
    }
    const create = (id: string) => engine.createByAi(m('u-alice'), { kind: 'ai', source: 'claude-code', conversationId: 'c', runId: 'run-read' }, { type: 'task', title: 't', personal: true, fields: { assignee: 'u-alice' }, links: { interaction: id } })
    expect(create(own)).toMatchObject({ body: { code: 'RECORD_SWITCH_OFF' } })
    expect(create(theirs)).not.toMatchObject({ body: { code: 'RECORD_SWITCH_OFF' } })
  })

  it('the engine\'s create asks it', () => {
    const create = () => engine.createByAi(m('u-alice'), { kind: 'ai', source: 'claude-code', conversationId: 'c', runId: 'run-read' }, { type: 'task', title: 't', personal: true, fields: { assignee: 'u-alice' } })
    expect(create()).toMatchObject({ ok: true })
    off.add('u-alice:tasks')
    expect(create()).toMatchObject({ ok: false, body: { code: 'RECORD_SWITCH_OFF' } })
  })
})
