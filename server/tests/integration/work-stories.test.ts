/**
 * 「仕事の説明」 on the server (services/work-stories.ts), through the services as composition.ts wires them.
 *
 * Decisions guarded:
 * - who sees one is its list and nothing else: it starts with the person who speaks; the company's owner and
 *   administrators do not see it; whoever is invited sees every version, whoever is taken off sees nothing more;
 * - the speaker, an ordinary member, may invite a whole group (the makers of the company), and cannot be taken off;
 * - a draft is its writer's alone, and a save made from an older reading never writes over a newer one;
 * - a version is read whole, exactly as it was handed over, and never changes;
 * - the company's switch turned off again: everything stays readable, nothing is written;
 * - the operator's erasure takes every version's text and every writer's draft.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { migrateFixedPayloadStories } from '../../src/db/schema/fixed-payloads'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteRecordContentEraser } from '../../src/adapters/sqlite/record-contents'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { createServices } from '../../src/composition'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createRecordContentErasure } from '../../src/services/record-contents'
import { versionText } from '../../src/services/work-stories'
import type { Role } from '../../../shared/core/roles'
import { GRANT, ORDER, ORDER_NEXT } from '../fixtures/work-stories'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

const TS = '2026-12-27T00:00:00.000Z'
const ROLE: Record<string, Role> = { owner: 'owner', admin: 'admin', tanaka: 'member', sato: 'member', suzuki: 'member', mori: 'member' }
const m = (userId: string) => ({ companyId: 'a', userId, role: ROLE[userId] })
const HUMAN = { kind: 'human' } as const
const AI = { kind: 'ai', source: 'claude-code', conversationId: 'conv-1' } as const

let conn: Database.Database
let services: ReturnType<typeof createServices>

/** The value of an outcome that must be one. */
function ok<T>(r: { ok: true; value: T } | { ok: false; body?: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r))
  return r.value
}
const code = (r: { ok: boolean; body?: unknown }) => (r.ok ? 'ok' : (r.body as { code?: string }).code)

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  services = createServices(conn, { enabled: false, reason: 'missing', detail: '' } as never)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'owner', TS, TS)
  for (const [id, role] of Object.entries(ROLE)) conn.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${id}`, id, 'a', role, TS, TS)
  const { records } = sqliteCompanyData(conn).forCompany('a')
  records.setEnabled(true, 'owner', TS)
  ensureCoreTypes(records, TS)
  ok(services.features.set(m('admin'), { feature: 'workStories', on: true }))
})

const stories = () => services.workStories
const begin = (who = 'tanaka', story = ORDER) => ok(stories().create(m(who), AI, { story })).id
const invite = (id: string, by: string, add: unknown[]) => {
  const version = conn.prepare('SELECT version FROM record_state WHERE record_id = ?').get(id) as { version: number }
  return services.recordEngine.invite(m(by), HUMAN, id, { expectedVersion: version.version, add })
}
const takeOff = (id: string, by: string, remove: unknown[]) => {
  const version = conn.prepare('SELECT version FROM record_state WHERE record_id = ?').get(id) as { version: number }
  return services.recordEngine.removeMembers(m(by), HUMAN, id, { expectedVersion: version.version, remove })
}
const user = (id: string) => ({ subjectType: 'user', subjectId: id })
const handOver = (id: string, by: string, story = ORDER, kind: 'now' | 'proposal' = 'now', base: number | null = null) =>
  services.fixedPayloads.fix('a', 'work_story', id, versionText({ kind, base, by, story }))!

describe('who sees a 「仕事の説明」', () => {
  it('its speaker alone at first: not the owner, an administrator or a colleague, by any of its ways in', () => {
    const id = begin()
    handOver(id, 'tanaka')
    expect(ok(stories().get(m('tanaka'), id))).toMatchObject({ id, title: ORDER.title, writable: true, draft: { rev: 1, base: null, story: ORDER } })
    for (const who of ['owner', 'admin', 'sato']) {
      expect(code(stories().get(m(who), id)), who).toBe('RECORD_NOT_FOUND')
      expect(code(stories().version(m(who), id, 1)), who).toBe('RECORD_NOT_FOUND')
      expect(code(stories().saveDraft(m(who), id, { story: ORDER, rev: 0, base: 1 })), who).toBe('RECORD_NOT_FOUND')
      expect(ok(services.records.query(m(who), { type: 'work_story' })).total, who).toBe(0)
    }
    expect(conn.prepare('SELECT COUNT(*) AS n FROM work_story_drafts').get()).toEqual({ n: 1 })
  })

  it('whoever is on the list by the ordinary invitation, every version handed over before too, until they are taken off', () => {
    const id = begin()
    handOver(id, 'tanaka')
    ok(invite(id, 'tanaka', [user('sato')]))
    expect(ok(stories().version(m('sato'), id, 1)).story).toEqual(ORDER)
    // The one invited may invite too: the ordinary rule of such a list.
    ok(invite(id, 'sato', [user('suzuki')]))
    expect(stories().version(m('suzuki'), id, 1).ok).toBe(true)
    ok(takeOff(id, 'tanaka', [user('sato')]))
    expect(code(stories().version(m('sato'), id, 1))).toBe('RECORD_NOT_FOUND')
    expect(code(takeOff(id, 'suzuki', [user('tanaka')]))).toBe('NAMED_PERSON_CANNOT_READ')
  })

  it('a whole group, invited by the speaker, who is an ordinary member; who is in it is asked at each reading', () => {
    const id = begin()
    handOver(id, 'tanaka')
    const group = ok(services.groups.create(m('admin'), { name: '仕組みを作る人' }) as never) as { id: string }
    ok(services.groups.setMembers(m('admin'), group.id, { userIds: ['sato'] }) as never)
    ok(invite(id, 'tanaka', [{ subjectType: 'group', subjectId: group.id }]))
    expect(stories().version(m('sato'), id, 1).ok).toBe(true)
    expect(code(stories().version(m('mori'), id, 1))).toBe('RECORD_NOT_FOUND')
    ok(services.groups.setMembers(m('admin'), group.id, { userIds: ['mori'] }) as never)
    expect(stories().version(m('mori'), id, 1).ok).toBe(true)
    expect(code(stories().version(m('sato'), id, 1))).toBe('RECORD_NOT_FOUND')
    // One who only reads it widens it by people, never by a group: whoever joins that later would read it.
    expect(code(invite(id, 'mori', [{ subjectType: 'group', subjectId: group.id }]))).toBe('LIST_WIDENING_NOT_ALLOWED')
  })

  it('nobody of another kind of record by its number', () => {
    const task = ok(services.recordEngine.create(m('tanaka'), HUMAN, { type: 'task', title: '別の記録', personal: true, fields: { assignee: 'tanaka' } }) as never) as { record: { id: string } }
    expect(code(stories().get(m('tanaka'), task.record.id))).toBe('RECORD_NOT_FOUND')
  })
})

describe('a draft', () => {
  it('is its writer’s alone: neither sees that the other is writing', () => {
    const id = begin()
    handOver(id, 'tanaka')
    ok(invite(id, 'tanaka', [user('sato')]))
    expect(ok(stories().get(m('sato'), id)).draft).toBeNull()
    expect(ok(stories().saveDraft(m('sato'), id, { story: ORDER_NEXT, rev: 0, base: 1 }))).toEqual({ rev: 1 })
    expect(ok(stories().get(m('tanaka'), id)).draft).toMatchObject({ rev: 1, base: null, story: ORDER })
    expect(ok(stories().get(m('sato'), id)).draft).toMatchObject({ rev: 1, base: 1, story: ORDER_NEXT })
    // What is being written changes nothing the others are told of.
    expect(conn.prepare('SELECT COUNT(*) AS n FROM record_ledger WHERE record_id = ?').get(id)).toEqual({ n: 2 })
  })

  it('is never written over from an older reading', () => {
    const id = begin()
    expect(ok(stories().saveDraft(m('tanaka'), id, { story: ORDER_NEXT, rev: 1, base: null }))).toEqual({ rev: 2 })
    for (const rev of [0, 1, 3]) expect(code(stories().saveDraft(m('tanaka'), id, { story: ORDER, rev, base: null })), String(rev)).toBe('DRAFT_MOVED')
    expect(ok(stories().get(m('tanaka'), id)).draft).toMatchObject({ rev: 2, story: ORDER_NEXT })
  })

  it('is refused out of its shape, without what was read, or from a version there is not', () => {
    const id = begin()
    const save = (body: unknown) => code(stories().saveDraft(m('tanaka'), id, body))
    expect(save({ story: { ...ORDER, amount: 1 }, rev: 1, base: null })).toBe('BAD_STORY')
    expect(save({ story: ORDER, base: null })).toBe('REV_REQUIRED')
    expect(save({ story: ORDER, rev: 1 })).toBe('BAD_BASE')
    expect(save({ story: ORDER, rev: 1, base: 1 })).toBe('BAD_BASE')
    expect(code(stories().create(m('tanaka'), AI, { story: {} }))).toBe('BAD_STORY')
  })
})

describe('a version', () => {
  it('is read whole, whatever the work, in one line of numbers, and cannot be changed', () => {
    const id = begin('tanaka', GRANT)
    const first = handOver(id, 'tanaka', GRANT)
    handOver(id, 'sato', ORDER_NEXT, 'proposal', 1)
    expect(ok(stories().get(m('tanaka'), id)).versions).toMatchObject([
      { version: 1, kind: 'now', base: null, by: 'tanaka', hash: first.hash }, { version: 2, kind: 'proposal', base: 1, by: 'sato' },
    ])
    expect(ok(stories().version(m('tanaka'), id, 1)).story).toEqual(GRANT)
    for (const v of [0, 3, Number.NaN, 1.5]) expect(code(stories().version(m('tanaka'), id, v)), String(v)).toBe('RECORD_NOT_FOUND')
    expect(() => conn.prepare("UPDATE fixed_payloads SET canonical = '{}' WHERE owner_id = ? AND version = 1").run(id)).toThrow(/never rewritten/)
  })
})

describe('the company’s switch turned off again', () => {
  it('leaves everything readable and takes no writing', () => {
    const id = begin()
    handOver(id, 'tanaka')
    ok(services.features.set(m('admin'), { feature: 'workStories', on: false }))
    expect(ok(stories().get(m('tanaka'), id))).toMatchObject({ writable: false, draft: { rev: 1 } })
    expect(stories().version(m('tanaka'), id, 1).ok).toBe(true)
    expect(code(stories().saveDraft(m('tanaka'), id, { story: ORDER_NEXT, rev: 1, base: 1 }))).toBe('FEATURE_OFF')
    expect(ok(stories().get(m('tanaka'), id)).draft).toMatchObject({ rev: 1, story: ORDER })
  })
})

describe('the operator’s erasure', () => {
  it('takes the text of every version and every writer’s draft; who may read it stays as it was', () => {
    const id = begin()
    const other = begin('tanaka', GRANT)
    handOver(id, 'tanaka')
    handOver(id, 'sato', ORDER_NEXT, 'proposal', 1)
    ok(invite(id, 'tanaka', [user('sato')]))
    ok(stories().saveDraft(m('sato'), id, { story: ORDER_NEXT, rev: 0, base: 2 }))
    const companyData = sqliteCompanyData(conn)
    createRecordContentErasure({
      eraser: sqliteRecordContentEraser(conn), companyData, transactions: sqliteTransactions(conn), companyIds: () => ['a'],
      clock: { now: () => TS, nowMs: () => Date.parse(TS) }, writer: { transition: () => { throw new Error('nothing to move') } },
    }).eraseRecord('a', id, 'request-1')
    const all = JSON.stringify(['fixed_payloads', 'work_story_drafts', 'record_contents'].map(t => conn.prepare(`SELECT * FROM ${t}`).all()))
    expect(all).not.toContain(ORDER.notes[0].text)
    expect(all).not.toContain(ORDER.title)
    expect(all).toContain(GRANT.notes[0].text)
    expect(ok(stories().get(m('sato'), id))).toMatchObject({ versions: [{ version: 1, erased: true }, { version: 2, erased: true }], draft: null })
    expect(ok(stories().version(m('sato'), id, 1)).story).toBeNull()
    expect(ok(stories().get(m('tanaka'), other)).draft).toMatchObject({ story: GRANT })
  })
})

describe('the store of fixed content made before 「仕事の説明」', () => {
  it('keeps every approval and mail, their order and their protection, and then takes a story', () => {
    const old = new Database(':memory:')
    initDatabase(old)
    const now = (old.prepare("SELECT sql FROM sqlite_master WHERE name = 'fixed_payloads'").get() as { sql: string }).sql
    old.exec('DROP TABLE fixed_payloads')
    old.exec(now.replace(", 'work_story'", ''))
    old.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'owner', TS, TS)
    const hash = `sha256:${'a'.repeat(64)}`
    const put = (kind: string, id: string, text: string | null) => old.prepare('INSERT INTO fixed_payloads VALUES (?, ?, ?, 1, ?, ?, ?, ?)').run('a', kind, id, text, hash, TS, text === null ? TS : null)
    put('outbound_message', 'mail-1', null)
    put('approval', 'approval-1', '{"amount":1}')
    expect(() => put('work_story', 'story-1', '{}')).toThrow(/CHECK/)
    const rows = () => old.prepare('SELECT rowid, * FROM fixed_payloads ORDER BY rowid').all()
    const before = rows()
    expect(migrateFixedPayloadStories(old)).toBe(true)
    expect(rows()).toEqual(before)
    expect((old.prepare("SELECT sql FROM sqlite_master WHERE name = 'fixed_payloads'").get() as { sql: string }).sql).toBe(now)
    expect(() => old.exec("UPDATE fixed_payloads SET canonical = '{}'")).toThrow(/never rewritten/)
    put('work_story', 'story-1', '{}')
    expect(migrateFixedPayloadStories(old)).toBe(false)
  })
})
