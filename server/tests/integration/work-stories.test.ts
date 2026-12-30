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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { restoreCompanyRows } from '../../src/adapters/sqlite/company-archive'
import { sqliteRecordContentEraser } from '../../src/adapters/sqlite/record-contents'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { createServices } from '../../src/composition'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createRecordContentErasure } from '../../src/services/record-contents'
import { hashCanonical } from '../../src/lib/content-hash'
import { canonicalJson } from '../../../shared/core/fixed-content'
import type { Role } from '../../../shared/core/roles'
import { GRANT, ORDER, ORDER_NEXT as NEXT } from '../fixtures/work-stories'

/** Another title too, so that whose title the record has can be told. */
const ORDER_NEXT = { ...NEXT, title: '受注の手配（新しいやり方）' }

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
let ids = 0
/** A press's own number. */
const nextId = () => `press-${String(++ids).padStart(6, '0')}`
const begin = (who = 'tanaka', story = ORDER) => ok(stories().create(m(who), AI, { story, requestId: nextId() })).id
const invite = (id: string, by: string, add: unknown[]) => {
  const version = conn.prepare('SELECT version FROM record_state WHERE record_id = ?').get(id) as { version: number }
  return services.recordEngine.invite(m(by), HUMAN, id, { expectedVersion: version.version, add })
}
const takeOff = (id: string, by: string, remove: unknown[]) => {
  const version = conn.prepare('SELECT version FROM record_state WHERE record_id = ?').get(id) as { version: number }
  return services.recordEngine.removeMembers(m(by), HUMAN, id, { expectedVersion: version.version, remove })
}
const user = (id: string) => ({ subjectType: 'user', subjectId: id })
const handOver = (id: string, by: string, story = ORDER, kind: 'now' | 'proposal' = 'now', base: number | null = null) => {
  const repo = sqliteCompanyData(conn).forCompany('a').workStories
  const text = canonicalJson(story)
  const row = { storyId: id, version: repo.versions(id).length + 1, kind, base, madeBy: by, madeAt: TS, hash: hashCanonical(text), story: text }
  if (!repo.addVersion(row)) throw new Error('taken')
  return row
}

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

  it('the people on its list alone: it is not put out to a department or the company', () => {
    const id = begin()
    const version = (conn.prepare('SELECT version FROM record_state WHERE record_id = ?').get(id) as { version: number }).version
    for (const place of [{ place: 'company' }, { folder: '営業部' }]) expect(code(services.recordEngine.share(m('tanaka'), HUMAN, id, { expectedVersion: version, ...place }))).toBe('LIST_ONLY')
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
      { version: 1, kind: 'now', base: null, madeBy: 'tanaka', hash: first.hash }, { version: 2, kind: 'proposal', base: 1, madeBy: 'sato' },
    ])
    expect(ok(stories().version(m('tanaka'), id, 1)).story).toEqual(GRANT)
    for (const v of [0, 3, Number.NaN, 1.5]) expect(code(stories().version(m('tanaka'), id, v)), String(v)).toBe('STORY_VERSION_NOT_FOUND')
    for (const table of ['work_story_versions', 'work_story_version_texts']) {
      // A column added later is kept too: the guard names none.
      conn.exec(`ALTER TABLE ${table} ADD COLUMN later TEXT`)
      for (const { name } of conn.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as { name: string }[]) {
        expect(() => conn.exec(`UPDATE ${table} SET ${name} = ${name} WHERE version = 1`), `${table}.${name}`).toThrow(/never rewritten/)
        expect(() => conn.exec(`UPDATE OR REPLACE ${table} SET ${name} = ${name} WHERE version = 1`), `${table}.${name}`).toThrow(/never rewritten/)
      }
      expect(() => conn.exec(`INSERT OR REPLACE INTO ${table} SELECT * FROM ${table} WHERE version = 1`), table).toThrow(/never rewritten/)
    }
    // The same number twice (two presses at once): one version, the first.
    expect(sqliteCompanyData(conn).forCompany('a').workStories.addVersion({ ...first, story: '{}' })).toBe(false)
    expect(ok(stories().version(m('tanaka'), id, 1)).story).toEqual(GRANT)
  })

  it('of a kind this server does not know is neither written nor taken for one it knows', () => {
    const id = begin()
    const first = handOver(id, 'tanaka')
    expect(() => sqliteCompanyData(conn).forCompany('a').workStories.addVersion({ ...first, version: 2, kind: 'later' as 'now' })).toThrow(/no known kind/)
    // As a newer server would have left it: the table itself takes it.
    conn.exec("INSERT INTO work_story_version_texts SELECT company_id, story_id, 2, story FROM work_story_version_texts WHERE version = 1")
    conn.exec("INSERT INTO work_story_versions SELECT company_id, story_id, 2, 'later', 1, made_by, made_at, hash FROM work_story_versions WHERE version = 1")
    expect(ok(stories().get(m('tanaka'), id)).versions.map(v => v.kind)).toEqual(['now', 'unknown'])
    expect(code(stories().version(m('tanaka'), id, 2))).toBe('STORY_VERSION_KIND_UNKNOWN')
    expect(code(stories().saveDraft(m('tanaka'), id, { story: ORDER_NEXT, rev: 1, base: 2 }))).toBe('BAD_BASE')
  })
})

/** The presser's screen as it is now: what a press sends of it. */
const seen = (who: string, id: string) => {
  const v = ok(stories().get(m(who), id))
  return { requestId: nextId(), recordVersion: v.recordVersion, rev: v.draft?.rev, hash: v.draft?.hash }
}
const rows = () => ['record_ledger', 'record_viewers', 'record_viewer_sets', 'records', 'work_story_versions', 'work_story_version_texts', 'work_story_drafts', 'record_links', 'notifications']
  .map(t => [t, conn.prepare(`SELECT * FROM ${t}`).all()])
const taskOf = (id: string) => {
  const { records } = sqliteCompanyData(conn).forCompany('a')
  return { title: records.byIds([id])[0].title, fields: records.states([id])[0].fields }
}
const group = (...userIds: string[]) => {
  const g = ok(services.groups.create(m('admin'), { name: '仕組みを作る人' }) as never) as { id: string }
  ok(services.groups.setMembers(m('admin'), g.id, { userIds }) as never)
  return { type: 'group', id: g.id }
}

describe('［渡す］', () => {
  it('in one press fixes what was on screen, puts the receiver on the list and gives them one やること that does not say which work', () => {
    const id = begin()
    ok(stories().saveDraft(m('tanaka'), id, { story: ORDER_NEXT, rev: 1, base: null }))
    const made = ok(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), assignee: 'sato' }))
    expect(made.version).toBe(1)
    expect(ok(stories().version(m('sato'), id, 1)).story).toEqual(ORDER_NEXT)
    // The record takes the story's title; the やること's stays the same whatever the work.
    expect(ok(stories().get(m('sato'), id))).toMatchObject({ title: ORDER_NEXT.title, speaker: 'tanaka', versions: [{ version: 1, kind: 'now', madeBy: 'tanaka' }], tasks: [{ id: made.task, version: 1, assignee: 'sato' }], draft: null })
    const task = taskOf(made.task!)
    expect(task.title).toBe('仕事の説明が届きました')
    expect(JSON.parse(task.fields)).toMatchObject({ assignee: 'sato', requested_by: 'tanaka', next_actor: 'sato', due: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) })
    expect(services.recordEngine.history(m('sato'), made.task!).ok).toBe(true)
    for (const who of ['owner', 'admin', 'suzuki']) {
      expect(code(stories().get(m(who), id)), who).toBe('RECORD_NOT_FOUND')
      expect(services.recordEngine.history(m(who), made.task!).ok, who).toBe(false)
    }
    // What she writes next is from what she handed over, and nobody sees it.
    expect(ok(stories().get(m('tanaka'), id)).draft).toMatchObject({ base: 1, story: ORDER_NEXT })
  })

  it('to a group: every one of its people reads it, and the one chosen has the やること, who can be changed the ordinary way', async () => {
    const id = begin()
    const to = group('sato', 'suzuki')
    const made = ok(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), to, assignee: 'sato', due: '2027-01-20' }))
    expect(JSON.parse(taskOf(made.task!).fields)).toMatchObject({ assignee: 'sato', due: '2027-01-20' })
    expect(stories().version(m('suzuki'), id, 1).ok).toBe(true)
    const version = (conn.prepare('SELECT version FROM record_state WHERE record_id = ?').get(made.task!) as { version: number }).version
    expect((await services.recordEngine.act(m('sato'), HUMAN, made.task!, 'assign', { expectedVersion: version, note: '担当の交代', args: { assignee: 'mori' } })).ok).toBe(false)
    ok(await services.recordEngine.act(m('sato'), HUMAN, made.task!, 'assign', { expectedVersion: version, note: '担当の交代', args: { assignee: 'suzuki' } }) as never)
    expect(JSON.parse(taskOf(made.task!).fields)).toMatchObject({ assignee: 'suzuki' })
  })

  it('pressed twice makes one of each; from an older screen, nothing', () => {
    const id = begin()
    const press = { ...seen('tanaka', id), assignee: 'sato' }
    const first = ok(stories().handOver(m('tanaka'), id, press))
    const after = rows()
    expect(ok(stories().handOver(m('tanaka'), id, press))).toEqual({ ...first, reused: true })
    expect(code(stories().handOver(m('tanaka'), id, { ...press, hash: 'other' }))).toBe('REQUEST_ID_USED')
    expect(code(stories().handOver(m('tanaka'), id, { ...press, requestId: nextId() }))).toBe('VERSION_CONFLICT')
    const now = { ...seen('tanaka', id), assignee: 'sato' }
    expect(code(stories().handOver(m('tanaka'), id, { ...now, rev: 1 }))).toBe('VERSION_CONFLICT')
    expect(code(stories().handOver(m('tanaka'), id, { ...now, hash: press.hash + '0' }))).toBe('VERSION_CONFLICT')
    expect(rows()).toEqual(after)
  })

  it('the same words to one more person are the same version', async () => {
    const id = begin()
    const first = ok(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), assignee: 'sato' }))
    const second = ok(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), assignee: 'suzuki' }))
    expect([second.version, second.task === first.task]).toEqual([1, false])
    expect(ok(stories().get(m('tanaka'), id)).tasks).toEqual([{ id: first.task, version: 1, assignee: 'sato' }, { id: second.task, version: 1, assignee: 'suzuki' }])
    // One who does not read the first やること is not told there is one, by its number neither.
    expect(ok(stories().get(m('suzuki'), id)).tasks).toEqual([{ id: second.task, version: 1, assignee: 'suzuki' }])
    const card = ok(await services.records.get(m('suzuki'), id) as never) as { links: Array<{ record?: { id: string } }> }
    expect(JSON.stringify(card.links)).toContain(second.task)
    expect(JSON.stringify(card.links)).not.toContain(first.task)
  })

  it('by anyone else on the list passes on how the work is now, as it is; their own words go only as a proposal', () => {
    const id = begin()
    const v1 = ok(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), assignee: 'sato' }))
    ok(stories().saveDraft(m('sato'), id, { story: ORDER_NEXT, rev: 0, base: 1 }))
    const { hash } = ok(stories().version(m('sato'), id, 1))
    const before = rows()
    const pass = (over: object = {}) => ({ requestId: nextId(), recordVersion: seen('sato', id).recordVersion, version: 1, hash, assignee: 'suzuki', ...over })
    expect(code(stories().handOver(m('sato'), id, { ...seen('sato', id), assignee: 'suzuki' }))).toBe('NOT_SPEAKER')
    expect(code(stories().handOver(m('sato'), id, pass({ hash: seen('sato', id).hash })))).toBe('VERSION_CONFLICT')
    expect(code(stories().handOver(m('sato'), id, pass({ version: 2 })))).toBe('VERSION_CONFLICT')
    expect(rows()).toEqual(before)
    const press = pass()
    const passed = ok(stories().handOver(m('sato'), id, press))
    expect(passed.version).toBe(v1.version)
    expect(ok(stories().get(m('suzuki'), id))).toMatchObject({ title: ORDER.title, versions: [{ version: 1, madeBy: 'tanaka' }], tasks: [{ id: passed.task, version: 1, assignee: 'suzuki' }] })
    expect(ok(stories().get(m('sato'), id)).draft).toMatchObject({ story: ORDER_NEXT })
    // The same press again answers just what it did, also once the work has moved on; to someone else it is another press.
    ok(stories().saveDraft(m('tanaka'), id, { story: ORDER_NEXT, rev: 2, base: 1 }))
    ok(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), assignee: 'sato' }))
    expect(ok(stories().handOver(m('sato'), id, press))).toEqual({ ...passed, reused: true })
    expect(code(stories().handOver(m('sato'), id, { ...press, assignee: 'mori' }))).toBe('REQUEST_ID_USED')
    expect(code(stories().handOver(m('sato'), id, pass()))).toBe('VERSION_CONFLICT')
  })

  it('what was said before and is said again is the next version, not the old one', () => {
    const id = begin()
    ok(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), assignee: 'sato' }))
    ok(stories().saveDraft(m('tanaka'), id, { story: ORDER_NEXT, rev: 2, base: 1 }))
    ok(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), assignee: 'sato' }))
    ok(stories().saveDraft(m('tanaka'), id, { story: ORDER, rev: 4, base: 1 }))
    expect(ok(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), assignee: 'sato' })).version).toBe(3)
    expect(ok(stories().get(m('sato'), id)).title).toBe(ORDER.title)
  })

  it('to one of a group on the list does not put them on it by name', () => {
    const id = begin()
    const to = group('sato', 'suzuki')
    ok(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), to, assignee: 'sato' }))
    ok(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), assignee: 'suzuki' }))
    ok(services.groups.setMembers(m('admin'), to.id, { userIds: ['sato'] }) as never)
    expect(code(stories().get(m('suzuki'), id))).toBe('RECORD_NOT_FOUND')
  })

  it('that cannot be done whole leaves nothing: no version, nobody on the list, no notice', () => {
    const id = begin()
    const to = group('suzuki')
    const before = rows()
    const press = (over: object) => code(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), assignee: 'sato', ...over }))
    // She chose someone who is not in the group.
    expect(press({ to })).toBe('ASSIGNEE_CANNOT_READ')
    expect(press({ assignee: 'nobody' })).not.toBe('ok')
    expect(press({ assignee: 'tanaka', to: { type: 'user', id: 'sato' } })).toBe('TO_SELF')
    expect(press({ assignee: undefined })).toBe('BAD_RECEIVER')
    expect(press({ to: { type: 'company', id: 'a' } })).toBe('BAD_RECEIVER')
    expect(press({ due: '2027-02-30' })).toBe('BAD_DUE')
    expect(press({ requestId: 'x' })).toBe('REQUEST_ID_REQUIRED')
    expect(rows()).toEqual(before)
    ok(services.features.set(m('admin'), { feature: 'workStories', on: false }))
    expect(press({})).toBe('FEATURE_OFF')
    expect(press({ recordVersion: undefined })).not.toBe('ok')
    expect(conn.prepare('SELECT COUNT(*) AS n FROM work_story_versions').get()).toEqual({ n: 0 })
  })

  it('by someone who is not on the list, or has written nothing, does nothing', () => {
    const id = begin()
    const press = { ...seen('tanaka', id), assignee: 'suzuki' }
    expect(code(stories().handOver(m('owner'), id, press))).toBe('RECORD_NOT_FOUND')
    ok(invite(id, 'tanaka', [user('sato')]))
    expect(code(stories().handOver(m('sato'), id, { ...press, ...seen('sato', id) }))).toBe('NO_DRAFT')
  })
})

describe('［今の仕事として残す］ and oneself as the one who looks', () => {
  const keepPress = (id: string, over: object = {}) => ({ ...seen('tanaka', id), assignee: 'tanaka', ...over })
  const keep = (id: string, press = keepPress(id)) => stories().handOver(m('tanaka'), id, press)
  const who = () => ['record_viewers', 'record_viewer_sets', 'notifications', 'record_links'].map(t => [t, conn.prepare(`SELECT * FROM ${t}`).all()])
  const count = (table: string) => (conn.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n

  it('by who spoke: the version alone — no one added, no やること, no notice', () => {
    const id = begin()
    const before = who()
    const records = count('records')
    expect(ok(keep(id))).toEqual({ version: 1, task: null })
    expect(who()).toEqual(before)
    expect(count('records')).toBe(records)
    expect(ok(stories().get(m('tanaka'), id))).toMatchObject({ versions: [{ version: 1, kind: 'now' }], draft: { base: 1 }, tasks: [] })
    for (const other of ['owner', 'admin', 'sato']) expect(code(stories().get(m(other), id)), other).toBe('RECORD_NOT_FOUND')
    expect(ok(stories().list(m('tanaka'))).stories).toMatchObject([{ id, version: 1, due: null }])
    expect(conn.prepare('SELECT action FROM record_ledger WHERE record_id = ? ORDER BY version DESC').get(id)).toEqual({ action: 'keep' })
  })

  it('with someone on the list already: they read the new version at once, and nothing tells them', () => {
    const id = begin()
    ok(keep(id))
    ok(invite(id, 'tanaka', [user('sato')]))
    ok(stories().saveDraft(m('tanaka'), id, { story: ORDER_NEXT, rev: 2, base: 1 }))
    expect(code(stories().version(m('sato'), id, 2))).toBe('STORY_VERSION_NOT_FOUND')
    const before = who()
    expect(ok(keep(id))).toEqual({ version: 2, task: null })
    expect(ok(stories().version(m('sato'), id, 2)).story).toEqual(ORDER_NEXT)
    expect(who()).toEqual(before)
  })

  it('pressed again is the same press; anything else from that screen is refused', () => {
    const id = begin()
    const press = keepPress(id)
    ok(keep(id, press))
    const after = rows()
    expect(ok(keep(id, press))).toEqual({ version: 1, task: null, reused: true })
    expect(code(keep(id, { ...press, hash: `sha256:${'0'.repeat(64)}` }))).toBe('VERSION_CONFLICT')
    expect(code(keep(id, { ...press, rev: 9 }))).toBe('VERSION_CONFLICT')
    expect(rows()).toEqual(after)
    // Written on since: the old screen's press is not answered as done.
    ok(stories().saveDraft(m('tanaka'), id, { story: ORDER_NEXT, rev: 2, base: 1 }))
    expect(code(keep(id, press))).toBe('VERSION_CONFLICT')
    expect(ok(keep(id))).toEqual({ version: 2, task: null })
  })

  it('is refused from an older screen of the record and while the switch is off, and leaves nothing', () => {
    const id = begin()
    const press = keepPress(id)
    const before = rows()
    expect(code(keep(id, { ...press, recordVersion: 0 }))).toBe('VERSION_CONFLICT')
    expect(rows()).toEqual(before)
    ok(services.features.set(m('admin'), { feature: 'workStories', on: false }))
    expect(code(keep(id, press))).toBe('FEATURE_OFF')
    expect(count('work_story_versions')).toBe(0)
  })

  it('then goes to others as before, the same version', () => {
    const id = begin()
    ok(keep(id))
    const passed = ok(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), rev: undefined, version: 1, assignee: 'sato' }))
    expect(passed.version).toBe(1)
    expect(taskOf(passed.task!).title).toBe('仕事の説明が届きました')
    expect(ok(stories().version(m('sato'), id, 1)).story).toEqual(ORDER)
  })

  it('to a group with oneself as the one who looks, from the draft or as it is: a やること of one’s own, no notice to oneself', () => {
    const to = group('tanaka', 'suzuki')
    const fromDraft = begin()
    const first = ok(stories().handOver(m('tanaka'), fromDraft, { ...seen('tanaka', fromDraft), assignee: 'tanaka', to }))
    expect(taskOf(first.task!)).toMatchObject({ title: '仕事の説明を見る' })
    expect(JSON.parse(taskOf(first.task!).fields)).toMatchObject({ assignee: 'tanaka' })
    expect(ok(stories().version(m('suzuki'), fromDraft, 1)).story).toEqual(ORDER)
    const kept = begin()
    ok(keep(kept))
    ok(stories().handOver(m('tanaka'), kept, { ...seen('tanaka', kept), rev: undefined, version: 1, assignee: 'tanaka', to }))
    expect(conn.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id = 'tanaka'").get()).toEqual({ n: 0 })
  })

  it('is for who spoke alone, never for a proposal, and not for what they already have', () => {
    const id = begin()
    const to = group('tanaka', 'sato')
    ok(keep(id))
    ok(invite(id, 'tanaka', [user('sato')]))
    const before = () => [count('work_story_versions'), count('records')]
    const was = before()
    const asItIs = (by: string, over: object) => code(stories().handOver(m(by), id, { ...seen(by, id), rev: undefined, version: 1, hash: ok(stories().get(m(by), id)).versions[0].hash, ...over }))
    // Passed on to oneself without a group: nothing to keep.
    expect(asItIs('tanaka', { assignee: 'tanaka' })).toBe('TO_SELF')
    expect(asItIs('sato', { assignee: 'sato' })).toBe('TO_SELF')
    expect(asItIs('sato', { assignee: 'sato', to })).toBe('TO_SELF')
    ok(stories().saveDraft(m('sato'), id, { story: ORDER_NEXT, rev: 0, base: 1 }))
    expect(code(stories().handOver(m('sato'), id, { ...seen('sato', id), assignee: 'sato' }))).toBe('NOT_SPEAKER')
    ok(stories().saveDraft(m('tanaka'), id, { story: ORDER_NEXT, rev: 2, base: 1 }))
    expect(code(stories().propose(m('tanaka'), id, seen('tanaka', id)))).toBe('TO_SELF')
    expect(before()).toEqual(was)
  })
})

describe('［渡す］ to someone who reads it already', () => {
  it('is refused from an older screen and while the switch is off, and leaves nothing', () => {
    const id = begin()
    const old = seen('tanaka', id)
    ok(invite(id, 'tanaka', [user('sato')]))
    const before = rows()
    const press = (over: object) => code(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), assignee: 'sato', ...over }))
    expect(press({ recordVersion: old.recordVersion })).toBe('VERSION_CONFLICT')
    expect(press({ recordVersion: undefined })).toBe('VERSION_CONFLICT')
    expect(rows()).toEqual(before)
    ok(services.features.set(m('admin'), { feature: 'workStories', on: false }))
    const off = rows()
    expect(press({})).toBe('FEATURE_OFF')
    expect(rows()).toEqual(off)
  })
})

describe('［提案する］ and ［これでお願いする］', () => {
  const handed = () => {
    const id = begin()
    ok(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), assignee: 'sato' }))
    ok(stories().saveDraft(m('sato'), id, { story: ORDER_NEXT, rev: 0, base: 1 }))
    return id
  }

  it('a proposal goes to the person who spoke and changes nothing of how the work is; agreed, it is the next version', () => {
    const id = handed()
    const proposed = ok(stories().propose(m('sato'), id, seen('sato', id)))
    expect(ok(stories().get(m('tanaka'), id))).toMatchObject({ title: ORDER.title, versions: [{ version: 1, kind: 'now' }, { version: 2, kind: 'proposal', base: 1, madeBy: 'sato' }] })
    expect(JSON.parse(taskOf(proposed.task!).fields)).toMatchObject({ assignee: 'tanaka', requested_by: 'sato' })
    const v2 = ok(stories().version(m('tanaka'), id, 2))
    const agreed = ok(stories().agree(m('tanaka'), id, 2, { ...seen('tanaka', id), hash: v2.hash }))
    expect(ok(stories().get(m('sato'), id))).toMatchObject({ title: ORDER_NEXT.title, versions: [{}, {}, { version: 3, kind: 'now', base: 2, madeBy: 'tanaka', hash: v2.hash }] })
    expect(ok(stories().version(m('sato'), id, 1)).story).toEqual(ORDER)
    expect(JSON.parse(taskOf(agreed.task!).fields)).toMatchObject({ assignee: 'sato' })
    // What she was writing herself is still there.
    expect(ok(stories().get(m('tanaka'), id)).draft).toMatchObject({ base: 1, story: ORDER })
  })

  it('agrees only with the very proposal on screen, and never with one’s own', () => {
    const id = handed()
    ok(stories().propose(m('sato'), id, seen('sato', id)))
    const before = rows()
    const agree = (who: string, version: number, over: object = {}) => code(stories().agree(m(who), id, version, { ...seen(who, id), hash: ok(stories().version(m(who), id, 2)).hash, ...over }))
    expect(agree('tanaka', 2, { hash: 'sha256:other' })).toBe('VERSION_CONFLICT')
    expect(agree('tanaka', 1)).toBe('STORY_VERSION_NOT_FOUND')
    expect(agree('tanaka', 9)).toBe('STORY_VERSION_NOT_FOUND')
    expect(agree('sato', 2)).toBe('NOT_SPEAKER')
    expect(rows()).toEqual(before)
    ok(invite(id, 'tanaka', [user('suzuki')]))
    expect(agree('suzuki', 2)).toBe('NOT_SPEAKER')
    expect(conn.prepare('SELECT COUNT(*) AS n FROM work_story_versions').get()).toEqual({ n: 2 })
  })

  it('agreed to once, it is made once; a proposer taken off the list since is neither put back nor told', () => {
    const id = handed()
    ok(stories().propose(m('sato'), id, seen('sato', id)))
    const { hash } = ok(stories().version(m('tanaka'), id, 2))
    ok(takeOff(id, 'tanaka', [user('sato')]))
    const tasks = () => (conn.prepare("SELECT COUNT(*) AS n FROM records WHERE type = 'task'").get() as { n: number }).n
    const before = tasks()
    const agree = () => ok(stories().agree(m('tanaka'), id, 2, { ...seen('tanaka', id), hash }))
    expect(agree()).toEqual({ version: 3, task: null })
    expect(code(stories().get(m('sato'), id))).toBe('RECORD_NOT_FOUND')
    expect(tasks()).toBe(before)
    expect(agree()).toEqual({ version: 3, task: null, reused: true })
    expect(ok(stories().get(m('tanaka'), id)).versions).toHaveLength(3)
  })

  it('agreed to again after the speaker said otherwise, it is the next version, and its proposer hears', () => {
    const id = handed()
    ok(stories().propose(m('sato'), id, seen('sato', id)))
    const { hash } = ok(stories().version(m('tanaka'), id, 2))
    const agree = () => ok(stories().agree(m('tanaka'), id, 2, { ...seen('tanaka', id), hash }))
    expect(agree().version).toBe(3)
    ok(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), assignee: 'sato' }))
    expect(ok(stories().get(m('tanaka'), id))).toMatchObject({ title: ORDER.title, versions: [{}, {}, {}, { version: 4 }] })
    const again = agree()
    expect(again).toEqual({ version: 5, task: expect.any(String) })
    expect(JSON.parse(taskOf(again.task!).fields)).toMatchObject({ assignee: 'sato' })
    expect(ok(stories().get(m('sato'), id)).title).toBe(ORDER_NEXT.title)
  })

  it('what was handed over is not taken back by its title alone', () => {
    const id = begin()
    ok(stories().saveDraft(m('tanaka'), id, { story: ORDER_NEXT, rev: 1, base: null }))
    ok(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), assignee: 'sato' }))
    const history = ok(services.recordEngine.history(m('tanaka'), id) as never) as { entries: Array<{ version: number; changes: Array<{ field: string }> }> }
    const titled = history.entries.find(e => e.changes.some(c => c.field === 'record.title'))!
    const version = Math.max(...history.entries.map(e => e.version))
    for (const who of ['tanaka', 'sato']) expect(code(services.recordEngine.undo(m(who), HUMAN, id, { version: titled.version, expectedVersion: version }))).toBe('STATE_CHANGED_BY_SERVICE')
    expect(ok(stories().get(m('sato'), id)).title).toBe(ORDER_NEXT.title)
  })

  it('the title it had while it was one’s own is told to nobody; from then on, before and after', () => {
    const id = begin('tanaka', { ...ORDER, title: '山本さんの尻ぬぐい' })
    ok(stories().saveDraft(m('tanaka'), id, { story: ORDER, rev: 1, base: null }))
    ok(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), assignee: 'sato' }))
    expect(JSON.stringify(ok(services.recordEngine.history(m('sato'), id) as never))).not.toContain('尻ぬぐい')
    ok(stories().saveDraft(m('tanaka'), id, { story: ORDER_NEXT, rev: 3, base: 1 }))
    ok(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), assignee: 'sato' }))
    const { entries } = ok(services.recordEngine.history(m('sato'), id) as never) as { entries: Array<{ changes: Array<{ field: string }> }> }
    expect(entries.flatMap(e => e.changes).filter(c => c.field === 'record.title')).toEqual([
      expect.objectContaining({ before: null, after: ORDER.title }), expect.objectContaining({ before: ORDER.title, after: ORDER_NEXT.title }),
    ])
  })

  it('says whether who spoke is still in the company', () => {
    const id = begin()
    ok(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), assignee: 'sato' }))
    expect(ok(stories().get(m('sato'), id)).speakerHere).toBe(true)
    conn.prepare("DELETE FROM memberships WHERE user_id = 'tanaka'").run()
    expect(ok(stories().get(m('sato'), id)).speakerHere).toBe(false)
  })

  it('a proposal is of a version, and says something new', () => {
    const id = begin()
    ok(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), assignee: 'sato' }))
    ok(stories().saveDraft(m('sato'), id, { story: ORDER, rev: 0, base: 1 }))
    expect(code(stories().propose(m('sato'), id, seen('sato', id)))).toBe('NOTHING_CHANGED')
    ok(stories().saveDraft(m('sato'), id, { story: ORDER_NEXT, rev: 1, base: null }))
    expect(code(stories().propose(m('sato'), id, seen('sato', id)))).toBe('NO_BASE')
  })
})

describe('one made by mistake', () => {
  it('asked for twice by the same request is one', () => {
    const body = { story: ORDER, requestId: nextId() }
    const first = ok(stories().create(m('tanaka'), AI, body))
    expect(ok(stories().create(m('tanaka'), AI, body))).toEqual({ ...first, reused: true })
    expect(ok(stories().create(m('sato'), AI, body)).id).not.toBe(first.id)
    expect(code(stories().create(m('tanaka'), AI, { story: ORDER }))).toBe('REQUEST_ID_REQUIRED')
  })

  it('goes whole while nobody else has it, and does not come back by the same request', () => {
    const body = { story: ORDER, requestId: nextId() }
    const { id } = ok(stories().create(m('tanaka'), AI, body))
    expect(code(stories().discardDraft(m('tanaka'), id, { rev: 2 }))).toBe('DRAFT_MOVED')
    expect(ok(stories().discardDraft(m('tanaka'), id, { rev: 1 }))).toEqual({ removed: true })
    expect(code(stories().get(m('tanaka'), id))).toBe('RECORD_NOT_FOUND')
    expect(ok(services.records.query(m('tanaka'), { type: 'work_story' })).total).toBe(0)
    expect(code(stories().create(m('tanaka'), AI, body))).toBe('STORY_REFUSED')
  })

  it('once someone else has it, only the writer’s own draft goes', () => {
    const id = begin()
    ok(stories().handOver(m('tanaka'), id, { ...seen('tanaka', id), assignee: 'sato' }))
    ok(stories().saveDraft(m('sato'), id, { story: ORDER_NEXT, rev: 0, base: 1 }))
    expect(ok(stories().discardDraft(m('tanaka'), id, { rev: 2 }))).toEqual({ removed: false })
    expect(ok(stories().get(m('tanaka'), id))).toMatchObject({ draft: null, versions: [{ version: 1 }] })
    expect(ok(stories().get(m('sato'), id)).draft).toMatchObject({ story: ORDER_NEXT })
    // A screen from before the clearing never matches what she writes afterwards.
    const again = ok(stories().saveDraft(m('tanaka'), id, { story: ORDER_NEXT, rev: 0, base: 1 })).rev
    for (const rev of [0, 1, 2]) expect(code(stories().saveDraft(m('tanaka'), id, { story: ORDER, rev, base: 1 })), String(rev)).toBe('DRAFT_MOVED')
    expect(code(stories().discardDraft(m('tanaka'), id, { rev: 2 }))).toBe('DRAFT_MOVED')
    expect(ok(stories().get(m('tanaka'), id)).draft).toMatchObject({ rev: again, story: ORDER_NEXT })
    expect(JSON.stringify(conn.prepare("SELECT story FROM work_story_drafts WHERE user_id = 'tanaka'").all())).not.toContain(ORDER.title + '"')
    // Alone on the list again, what was handed over still keeps it.
    const other = begin()
    handOver(other, 'tanaka')
    expect(ok(stories().discardDraft(m('tanaka'), other, { rev: 1 }))).toEqual({ removed: false })
    const shown = begin()
    ok(invite(shown, 'tanaka', [user('sato')]))
    expect(ok(stories().discardDraft(m('tanaka'), shown, { rev: 1 }))).toEqual({ removed: false })
    expect(stories().get(m('sato'), shown).ok).toBe(true)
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

describe('a company’s archive', () => {
  it('put back into an empty server gives every version as it was, an erased one still erased', () => {
    const id = begin()
    const gone = begin('tanaka', GRANT)
    handOver(id, 'tanaka')
    handOver(id, 'tanaka', ORDER_NEXT, 'proposal', 1)
    handOver(gone, 'tanaka', GRANT)
    const own = sqliteCompanyData(conn).forCompany('a')
    own.workStories.erase(gone)
    const fresh = new Database(':memory:')
    initDatabase(fresh)
    expect(restoreCompanyRows(fresh, 'a', JSON.parse(JSON.stringify(own.archive.exportRows())))).toMatchObject({ ok: true })
    const back = sqliteCompanyData(fresh).forCompany('a').workStories
    expect(back.versions(id)).toEqual(own.workStories.versions(id))
    expect(back.versions(gone)).toMatchObject([{ version: 1, erased: true }])
    expect(back.version(gone, 1)?.story).toBeNull()
    expect(back.version(id, 2)).toEqual(own.workStories.version(id, 2))
    expect(back.draftOf(id, 'tanaka')).toEqual(own.workStories.draftOf(id, 'tanaka'))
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
    const erasure = createRecordContentErasure({
      eraser: sqliteRecordContentEraser(conn), companyData, transactions: sqliteTransactions(conn), companyIds: () => ['a'],
      clock: { now: () => TS, nowMs: () => Date.parse(TS) }, writer: { transition: () => { throw new Error('nothing to move') } },
    })
    // The operator's log is told there were texts to erase again after a restore: two versions, two drafts.
    expect(erasure.eraseRecord('a', id, 'request-1')).toMatchObject({ storyTextsCleared: 4 })
    expect(erasure.eraseStory('a', id)).toBe(0)
    const all = JSON.stringify(['work_story_versions', 'work_story_version_texts', 'work_story_drafts', 'record_contents'].map(t => conn.prepare(`SELECT * FROM ${t}`).all()))
    expect(all).not.toContain(ORDER.notes[0].text)
    expect(all).not.toContain(ORDER.title)
    expect(all).toContain(GRANT.notes[0].text)
    expect(ok(stories().get(m('sato'), id))).toMatchObject({ versions: [{ version: 1, erased: true }, { version: 2, erased: true }], draft: null })
    expect(ok(stories().version(m('sato'), id, 1)).story).toBeNull()
    // Nothing comes back in the place of what was erased.
    expect(() => conn.prepare("INSERT INTO work_story_version_texts (company_id, story_id, version, story) VALUES ('a', ?, 1, '{}')").run(id)).toThrow(/never rewritten/)
    expect(ok(stories().get(m('tanaka'), other)).draft).toMatchObject({ story: GRANT })
  })
})

describe('the list of those handed over', () => {
  const list = (who: string) => ok(stories().list(m(who)))
  const give = (id: string, by: string, over: object) => ok(stories().handOver(m(by), id, { ...seen(by, id), ...over }))
  const passOn = (id: string, by: string, over: object) => {
    const v = ok(stories().get(m(by), id))
    const now = v.versions.filter(o => o.kind === 'now').at(-1)!
    return ok(stories().handOver(m(by), id, { requestId: nextId(), recordVersion: v.recordVersion, version: now.version, hash: now.hash, ...over }))
  }
  afterEach(() => { vi.useRealTimers() })

  it('says who told it, which version and by when, to whoever is on its list', () => {
    const id = begin()
    give(id, 'tanaka', { assignee: 'sato', due: '2027-01-20' })
    expect(list('sato')).toEqual({ stories: [{ id, title: ORDER.title, speaker: 'tanaka', version: 1, handedAt: expect.any(String), due: '2027-01-20' }] })
  })

  it('has nothing for the owner, an administrator or anyone else off the list: not a title, not a count', () => {
    give(begin(), 'tanaka', { assignee: 'sato' })
    for (const who of ['owner', 'admin', 'suzuki']) expect(list(who), who).toEqual({ stories: [] })
  })

  it('has no story that was never handed over, whoever is on its list', () => {
    const id = begin()
    ok(invite(id, 'tanaka', [user('admin')]))
    for (const who of ['tanaka', 'admin']) expect(list(who), who).toEqual({ stories: [] })
  })

  it('has it for one on the list through a group, for as long as they are in it', () => {
    const id = begin()
    const to = group('admin', 'sato')
    give(id, 'tanaka', { to, assignee: 'sato' })
    expect(list('admin').stories.map(s => s.id)).toEqual([id])
    ok(services.groups.setMembers(m('admin'), to.id, { userIds: ['sato'] }) as never)
    expect(list('admin')).toEqual({ stories: [] })
  })

  it('dates each reader’s line by the hand-over to them, else the newest they read; a proposal changes neither', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-01-04T00:00:00.000Z'))
    const id = begin()
    give(id, 'tanaka', { assignee: 'sato', due: '2027-01-20' })
    vi.setSystemTime(new Date('2027-01-05T00:00:00.000Z'))
    passOn(id, 'sato', { assignee: 'suzuki', due: '2027-02-10' })
    const line = (who: string) => list(who).stories.map(s => [s.version, s.handedAt.slice(0, 10), s.due])
    expect(line('sato')).toEqual([[1, '2027-01-04', '2027-01-20']])
    expect(line('suzuki')).toEqual([[1, '2027-01-05', '2027-02-10']])
    expect(line('tanaka')).toEqual([[1, '2027-01-05', '2027-02-10']])
    ok(stories().saveDraft(m('sato'), id, { story: ORDER_NEXT, rev: 0, base: 1 }))
    vi.setSystemTime(new Date('2027-01-06T00:00:00.000Z'))
    ok(stories().propose(m('sato'), id, { ...seen('sato', id), due: '2027-03-01' }))
    expect(line('sato')).toEqual([[1, '2027-01-04', '2027-01-20']])
    // The proposal's やること is tanaka's own, but about another version than the line's.
    expect(line('tanaka')).toEqual([[1, '2027-01-05', '2027-02-10']])
    // Invited since: they read the story, and none of the やること made before.
    ok(invite(id, 'tanaka', [user('mori')]))
    expect(list('mori').stories.map(s => [s.version, s.due])).toEqual([[1, null]])
  })

  it('is cut after who reads it and whether it was handed over: what is left out is never told as 「more」', () => {
    const made = (day: number) => { vi.setSystemTime(new Date(Date.UTC(2027, 0, day))) }
    vi.useFakeTimers({ toFake: ['Date'] })
    made(10)
    const newest = begin()
    give(newest, 'tanaka', { assignee: 'mori' })
    // Changed after it, and handed over before it: the record's latest change does not decide who is left out.
    made(20)
    for (let i = 0; i < 200; i++) {
      const id = begin()
      sqliteCompanyData(conn).forCompany('a').workStories.addVersion({ storyId: id, version: 1, kind: 'now', base: null, madeBy: 'tanaka', madeAt: TS, hash: `sha256:${'0'.repeat(64)}`, story: '{}' })
    }
    for (let i = 0; i < 201; i++) begin('sato')
    expect(list('sato')).toEqual({ stories: [] })
    const mine = list('tanaka')
    expect([mine.stories.length, mine.more, mine.stories[0].id]).toEqual([200, true, newest])
  })

  it('has no story whose texts were erased', () => {
    const id = begin()
    give(id, 'tanaka', { assignee: 'sato' })
    sqliteCompanyData(conn).forCompany('a').workStories.erase(id)
    for (const who of ['tanaka', 'sato']) expect(list(who), who).toEqual({ stories: [] })
  })

  it('is not answered while the company keeps no records', () => {
    sqliteCompanyData(conn).forCompany('a').records.setEnabled(false, 'owner', TS)
    expect(code(stories().list(m('tanaka')))).toBe('RECORDS_DISABLED')
  })
})
