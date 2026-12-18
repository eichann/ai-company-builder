/**
 * Retired types (stage C of the type migration, records.md "Retired types"), through the services as
 * composition.ts wires them, with the company's migration runs handed in (`typeMigrationRuns`).
 *
 * Guards:
 * - the rule (`typeRetirementsOf`): 切替中 closes the old type (`retired`) and the new types (`moving`), 済み keeps
 *   the old one closed and opens the new ones, 戻した opens the old one and closes the new ones (`withdrawn`); a
 *   later run decides;
 * - from 切替中 on, nothing changes a record of the old type — a person's or the AI's create, an action, an
 *   undo, a record link, 部署に出す / 招待する / 見る人を減らす (409 `TYPE_RETIRED`), the screen is offered nothing
 *   (`whoMay` null), no AI step may claim it, and the import writer writes nothing (`type-retired`);
 * - while switching the new types take nothing either (409 `TYPE_MIGRATING`), and after done they open;
 * - it stays readable (detail, query) and the types' answer tells the app which types are closed and why;
 * - no notice about such a record is written, and a nudge is refused in the migration's words;
 * - another type and another company are untouched; 戻した makes the old type writable and the new one view only
 *   (`TYPE_MIGRATION_WITHDRAWN`).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createExternalRecordWriter } from '../../src/services/record-engine'
import { createTypeRetirement } from '../../src/services/type-retirement'
import { ClosedAtWrite } from '../../src/services/record-engine/refusals'
import type { Member } from '../../src/services/access'
import { canonicalTypeJson, parseTypeFile } from '../../../shared/core/record-types'
import { typeRetirementsOf, type TypeMigrationRunShape } from '../../../shared/core/type-retirement'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

const TS = '2026-12-12T00:00:00.000Z'
const PEOPLE = ['u-owner', 'u-alice', 'u-bob']
const m = (userId: string, co = 'a'): Member => ({ companyId: co, userId, role: userId === 'u-owner' ? 'owner' : 'member' })
const HUMAN = { kind: 'human' as const }
const AI = { kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-1' }

const STUDENT_TYPE = '---\nlabel: 受講生（旧）\nversion: 1\nstorage: server\nfields:\n  assignee: { label: 担当コーチ, kind: person, source: server }\n' +
  '  email: { label: メール, kind: text, source: server }\nlinks:\n  related: { label: 関係, target: edu_person, cardinality: many }\n' +
  'states: [active, paused, done]\nfinal: [done]\nactions:\n  pause: { label: 休学にする, from: [active], to: paused, who: [anyone] }\n' +
  '  check: { label: AI が確かめる, from: [active], to: active, who: [ai] }\n---\n'
const PERSON_TYPE = '---\nlabel: 人物\nversion: 1\nstorage: server\nfields:\n  email: { label: メール, kind: text, source: server }\nstates: [open]\n---\n'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any
let conn: Database.Database
let runs: Record<string, TypeMigrationRunShape[]>
let closesAtWrite = false

const run = (state: TypeMigrationRunShape['state'], startedAt = '2026-12-12T01:00:00.000Z'): TypeMigrationRunShape =>
  ({ oldType: 'edu_student', newTypes: ['edu_person'], state, startedAt })

function company(id: string) {
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, id, 'u-owner', TS, TS)
  for (const u of PEOPLE) {
    conn.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${id}-${u}`, u, id, u === 'u-owner' ? 'owner' : 'member', TS, TS)
  }
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '', 'company', ?)").run(`${id}-root`, id, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'everyone', NULL, 1, 1, ?)").run(`${id}-root-r`, `${id}-root`, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '営業部', 'folder', ?)").run(`${id}-sales`, id, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'everyone', NULL, 1, 1, ?)").run(`${id}-sales-e`, `${id}-sales`, TS)
  conn.prepare('INSERT INTO departments (id, company_id, name, folder, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)').run(`${id}-d-sales`, id, '営業部', '営業部', TS, TS)
  const records = sqliteCompanyData(conn).forCompany(id).records
  records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records, TS)
  for (const [name, text] of [['edu_student', STUDENT_TYPE], ['edu_person', PERSON_TYPE]]) {
    const parsed = parseTypeFile(name, text)
    if (!parsed.ok) throw new Error(parsed.errors.join())
    records.insertTypeVersion({ name, version: 1, definition: canonicalTypeJson(parsed.definition), source: 'file', commitSha: null, createdAt: TS })
  }
}

function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
const code = (r: { ok: boolean; body?: unknown }): string | undefined => (r.ok ? undefined : (r.body as { code?: string }).code)
/** The code of a refusal returned, or of the closed-type gate's (thrown inside the write; app.ts answers it). */
async function closedCode(run: () => unknown): Promise<string | undefined> {
  try {
    return code(await run() as { ok: boolean; body?: unknown })
  } catch (error) {
    if (error instanceof ClosedAtWrite) return code(error.refusal)
    throw error
  }
}

const student = (extra: Record<string, unknown> = {}, co = 'a') =>
  ok(services.recordEngine.create(m('u-alice', co), HUMAN, { type: 'edu_student', title: '田中', folder: '営業部', fields: { assignee: 'u-alice', email: 't@example.com' }, ...extra })).record as { id: string; version: number }

beforeEach(async () => {
  runs = {}
  conn = new Database(':memory:')
  initDatabase(conn)
  const { createServices } = await import('../../src/composition')
  closesAtWrite = false
  // `closesAtWrite`: the run is seen only inside a transaction — a migration started in another process after a
  // writer's check and before its write (Codex review 2026-12-13).
  services = createServices(conn, { enabled: false, reason: 'missing', detail: '' } as never, {
    typeMigrationRuns: co => (closesAtWrite && conn.inTransaction ? [run('switching')] : runs[co] ?? []),
  })
  company('a')
  company('b')
})

describe('which types a migration keeps 「見るだけ」, and why (typeRetirementsOf)', () => {
  it('切替中 closes old and new, 済み only the old, 戻した only the new; a later run decides', () => {
    expect(typeRetirementsOf([])).toEqual({})
    expect(typeRetirementsOf([run('switching')])).toEqual({ edu_person: 'moving', edu_student: 'retired' })
    expect(typeRetirementsOf([run('done')])).toEqual({ edu_student: 'retired' })
    expect(typeRetirementsOf([run('rolled_back')])).toEqual({ edu_person: 'withdrawn' })
    // Rolled back, then run again: the later one decides, whatever order the runs come in.
    expect(typeRetirementsOf([run('done', '2026-12-13T00:00:00.000Z'), run('rolled_back')])).toEqual({ edu_student: 'retired' })
    expect(typeRetirementsOf([run('done'), run('rolled_back', '2026-12-13T00:00:00.000Z')])).toEqual({ edu_person: 'withdrawn' })
  })
})

describe('a retired type takes no change from 切替中 on, and stays readable', () => {
  it('create, action, undo, record link: refused with its own words; the screen and the AI are offered nothing', async () => {
    const s = student()
    const paused = ok(await services.recordEngine.act(m('u-alice'), HUMAN, s.id, 'pause', { expectedVersion: 1 }))
    const active = student().id
    expect(services.records.aiTurnOf(m('u-alice'), active)).toBe('yes')
    const person = ok(services.recordEngine.create(m('u-alice'), HUMAN, { type: 'edu_person', title: '田中', folder: '営業部' })).record
    runs.a = [run('switching')]

    expect(code(services.recordEngine.create(m('u-alice'), HUMAN, { type: 'edu_student', title: '佐藤', folder: '営業部', fields: { assignee: 'u-alice' } }))).toBe('TYPE_RETIRED')
    expect(code(services.recordEngine.createByAi(m('u-alice'), AI, { type: 'edu_student', title: '佐藤', folder: '営業部', fields: { assignee: 'u-alice' } }))).toBe('TYPE_RETIRED')
    expect(code(await services.recordEngine.act(m('u-alice'), HUMAN, active, 'pause', { expectedVersion: 1 }))).toBe('TYPE_RETIRED')
    expect(code(services.recordEngine.undo(m('u-alice'), HUMAN, s.id, { version: paused.entry.version, expectedVersion: 2 }))).toBe('TYPE_RETIRED')
    expect(code(services.recordEngine.recordLink(m('u-alice'), HUMAN, active, 'link', { link: 'related', target: person.id, expectedVersion: 1 }))).toBe('TYPE_RETIRED')
    expect(services.recordEngine.whoMay(m('u-alice'), active, ['pause'])).toBeNull()
    // Out of 「AI の番」: no run can be claimed on it.
    expect(services.records.aiTurnOf(m('u-alice'), active)).toBe('not-ai-turn')
    expect(ok(services.records.aiTurn(m('u-alice'))).records.map((r: { id: string }) => r.id)).not.toContain(active)

    // Still there to read, unchanged.
    expect(ok(await services.records.get(m('u-alice'), s.id)).record.state).toBe('paused')
    expect(ok(services.records.query(m('u-bob'), { type: 'edu_student' })).total).toBe(2)
    expect(conn.prepare("SELECT COUNT(*) AS n FROM record_ledger WHERE company_id = 'a' AND record_id = ?").get(active)).toEqual({ n: 1 })
    // The core's types are untouched; so is another company.
    ok(services.recordEngine.create(m('u-alice'), HUMAN, { type: 'task', title: '面談' }))
    ok(await services.recordEngine.act(m('u-alice', 'b'), HUMAN, student({}, 'b').id, 'pause', { expectedVersion: 1 }))
  })

  it('部署に出す, 招待する and 見る人を減らす are refused on its records', () => {
    const own = student({ folder: undefined, personal: true })
    const listed = student({ folder: undefined, members: ['u-bob'] })
    runs.a = [run('done')]
    expect(code(services.recordEngine.share(m('u-alice'), HUMAN, own.id, { folder: '営業部', expectedVersion: 1 }))).toBe('TYPE_RETIRED')
    expect(code(services.recordEngine.invite(m('u-alice'), HUMAN, listed.id, { add: ['u-owner'], expectedVersion: 1 }))).toBe('TYPE_RETIRED')
    expect(code(services.recordEngine.removeMembers(m('u-alice'), HUMAN, listed.id, { remove: ['u-bob'], expectedVersion: 1 }))).toBe('TYPE_RETIRED')
    // Rolled back: the old type is writable again.
    runs.a = [run('rolled_back')]
    ok(services.recordEngine.share(m('u-alice'), HUMAN, own.id, { folder: '営業部', expectedVersion: 1 }))
  })

  it('while switching the new types take nothing from people or the AI either; once done they open', () => {
    const person = { type: 'edu_person', title: '田中', folder: '営業部' }
    runs.a = [run('switching')]
    const refused = services.recordEngine.create(m('u-alice'), HUMAN, person)
    expect(code(refused)).toBe('TYPE_MIGRATING')
    expect((refused.body as { error: string }).error).toContain('いま新しい形に移している途中です')
    expect(code(services.recordEngine.createByAi(m('u-alice'), AI, person))).toBe('TYPE_MIGRATING')
    runs.a = [run('done')]
    ok(services.recordEngine.create(m('u-alice'), HUMAN, person))
  })

  it('戻した: the old type is writable again and the new type is 「見るだけ」 in its own words', async () => {
    const s = student()
    runs.a = [run('done')]
    const person = ok(services.recordEngine.create(m('u-alice'), HUMAN, { type: 'edu_person', title: '田中', folder: '営業部' })).record
    runs.a = [run('rolled_back')]
    ok(await services.recordEngine.act(m('u-alice'), HUMAN, s.id, 'pause', { expectedVersion: 1 }))
    expect(code(services.recordEngine.create(m('u-alice'), HUMAN, { type: 'edu_person', title: '佐藤', folder: '営業部' }))).toBe('TYPE_MIGRATION_WITHDRAWN')
    expect(ok(await services.records.get(m('u-alice'), person.id)).record.title).toBe('田中')
    expect(ok(services.records.types(m('u-bob'))).retiredTypes).toEqual({ edu_person: 'withdrawn' })
  })

  it('GET /records/types tells the app which types are closed and why (none: no key)', () => {
    expect(ok(services.records.types(m('u-bob')))).not.toHaveProperty('retiredTypes')
    runs.a = [run('switching')]
    expect(ok(services.records.types(m('u-bob'))).retiredTypes).toEqual({ edu_person: 'moving', edu_student: 'retired' })
    expect(ok(services.records.types(m('u-bob', 'b')))).not.toHaveProperty('retiredTypes')
  })

  it('no notice about a record of a retired type is written', () => {
    const s = student()
    const notices = () => (conn.prepare("SELECT COUNT(*) AS n FROM notifications WHERE company_id = 'a' AND record_id = ?").get(s.id) as { n: number }).n
    const change = {
      type: 'edu_student', fields: { assignee: 'u-bob' },
      entry: { recordId: s.id, version: 2, action: 'pause', fromState: 'active', toState: 'paused', actorId: 'u-alice', actorKind: 'human', actorSource: null, at: TS, note: '', changes: [], attachments: [], decision: null, isDecision: false, typeVersion: 1, reversesVersion: null, proposedBy: null, conversationId: null },
    }
    const before = notices()
    services.notifications.recordChange('a', ['u-bob'], change)
    expect(notices()).toBeGreaterThan(before)
    const told = notices()
    runs.a = [run('switching')]
    services.notifications.recordChange('a', ['u-bob'], { ...change, entry: { ...change.entry, version: 3 } })
    expect(notices()).toBe(told)
  })

  it('a nudge about such a record is refused in the migration\'s words, not the feature\'s', () => {
    const s = student({ fields: { assignee: 'u-bob' } })
    runs.a = [run('done')]
    const r = services.notifications.nudge(m('u-alice'), { recordId: s.id, to: 'u-bob' })
    expect(r).toMatchObject({ ok: false, body: { code: 'TYPE_RETIRED', error: '新しい形に移したので、この記録は見るだけです' } })
  })
})

describe('a migration started between a writer\'s check and its write (another process): nothing is written', () => {
  it('create, act, act together, undo, record link, share, invite, remove: the repository\'s gate refuses inside the write (composition wires it)', async () => {
    const s = student()
    const paused = ok(await services.recordEngine.act(m('u-alice'), HUMAN, s.id, 'pause', { expectedVersion: 1 }))
    const active = student()
    const person = ok(services.recordEngine.create(m('u-alice'), HUMAN, { type: 'edu_person', title: '田中', folder: '営業部' })).record
    const own = student({ folder: undefined, personal: true })
    const listed = student({ folder: undefined, members: ['u-bob'] })
    const ledger = () => conn.prepare("SELECT COUNT(*) AS n FROM record_ledger WHERE company_id = 'a'").get()
    const before = ledger()
    closesAtWrite = true

    expect(await closedCode(() => services.recordEngine.create(m('u-alice'), HUMAN, { type: 'edu_student', title: '佐藤', folder: '営業部', fields: { assignee: 'u-alice' } }))).toBe('TYPE_RETIRED')
    expect(await closedCode(() => services.recordEngine.act(m('u-alice'), HUMAN, active.id, 'pause', { expectedVersion: 1 }))).toBe('TYPE_RETIRED')
    expect(await closedCode(() => services.recordEngine.actTogether(m('u-alice'), HUMAN, [{ recordId: active.id, action: 'pause', body: { expectedVersion: 1 } }]))).toBe('TYPE_RETIRED')
    expect(await closedCode(() => services.recordEngine.undo(m('u-alice'), HUMAN, s.id, { version: paused.entry.version, expectedVersion: 2 }))).toBe('TYPE_RETIRED')
    expect(await closedCode(() => services.recordEngine.recordLink(m('u-alice'), HUMAN, active.id, 'link', { link: 'related', target: person.id, expectedVersion: 1 }))).toBe('TYPE_RETIRED')
    expect(await closedCode(() => services.recordEngine.share(m('u-alice'), HUMAN, own.id, { folder: '営業部', expectedVersion: 1 }))).toBe('TYPE_RETIRED')
    expect(await closedCode(() => services.recordEngine.invite(m('u-alice'), HUMAN, listed.id, { add: ['u-owner'], expectedVersion: 1 }))).toBe('TYPE_RETIRED')
    expect(await closedCode(() => services.recordEngine.removeMembers(m('u-alice'), HUMAN, listed.id, { remove: ['u-bob'], expectedVersion: 1 }))).toBe('TYPE_RETIRED')
    expect(ledger()).toEqual(before)
  })
})

describe('the import writer (a connector plugin\'s results)', () => {
  it('writes nothing to a retired type, new or old', () => {
    const source = sqliteCompanyData(conn)
    const retirement = createTypeRetirement({ runsOf: co => runs[co] ?? [] })
    const writer = createExternalRecordWriter({
      companyData: source, transactions: sqliteTransactions(conn), clock: { now: () => TS, nowMs: () => Date.parse(TS) },
      ids: { newId: () => crypto.randomUUID(), newToken: () => crypto.randomUUID().replace(/-/g, '') },
      isMember: (_c, u) => PEOPLE.includes(u), roleOf: () => 'member', notify: () => {},
      typeRetirement: (co, type) => retirement.reasonOf(co, type),
    })
    const input = {
      recordId: null, type: 'edu_student', folder: '営業部', audience: null, title: '外の田中', fields: { email: 'x@example.com' }, links: {},
      action: 'p.import', source: 'p', receipt: { system: 'p', objectId: '1', at: TS } as never,
    }
    const made = writer.apply('a', input)
    if (!made.ok) throw new Error(made.reason)
    runs.a = [run('switching')]
    expect(writer.apply('a', input)).toEqual({ ok: false, reason: 'type-retired' })
    expect(writer.apply('a', { ...input, recordId: made.recordId, title: '外の田中（変更）' })).toEqual({ ok: false, reason: 'type-retired' })
    expect(source.forCompany('a').records.byIds([made.recordId])[0]?.title).toBe('外の田中')
    expect(writer.apply('b', input).ok).toBe(true)
  })

  it('changes a stored record only as its own type: a mapping naming another type never reaches it (Codex review 2026-12-13)', () => {
    const source = sqliteCompanyData(conn)
    const retirement = createTypeRetirement({ runsOf: co => runs[co] ?? [] })
    const writer = createExternalRecordWriter({
      companyData: source, transactions: sqliteTransactions(conn), clock: { now: () => TS, nowMs: () => Date.parse(TS) },
      ids: { newId: () => crypto.randomUUID(), newToken: () => crypto.randomUUID().replace(/-/g, '') },
      isMember: (_c, u) => PEOPLE.includes(u), roleOf: () => 'member', notify: () => {},
      typeRetirement: (co, type) => retirement.reasonOf(co, type),
    })
    const input = {
      recordId: null, type: 'edu_student', folder: '営業部', audience: null, title: '外の田中', fields: { email: 'x@example.com' }, links: {},
      action: 'p.import', source: 'p', receipt: { system: 'p', objectId: '1', at: TS } as never,
    }
    const made = writer.apply('a', input)
    if (!made.ok) throw new Error(made.reason)
    runs.a = [run('done')]
    // The old type is retired; the new one is open: an import naming the new type must not change the old record.
    const through = writer.apply('a', { ...input, type: 'edu_person', recordId: made.recordId, title: '外の田中（変更）', fields: { email: 'y@example.com' } })
    expect(through).toEqual({ ok: false, reason: 'type-mismatch' })
    const stored = source.forCompany('a').records
    expect(stored.byIds([made.recordId])[0]?.title).toBe('外の田中')
    expect(stored.states([made.recordId])[0]?.version).toBe(1)
  })

  it('a migration started between its check and its write: nothing is written', () => {
    const source = sqliteCompanyData(conn)
    const retirement = createTypeRetirement({ runsOf: co => (conn.inTransaction ? [run('switching')] : runs[co] ?? []) })
    const writer = createExternalRecordWriter({
      companyData: source, transactions: sqliteTransactions(conn), clock: { now: () => TS, nowMs: () => Date.parse(TS) },
      ids: { newId: () => crypto.randomUUID(), newToken: () => crypto.randomUUID().replace(/-/g, '') },
      isMember: (_c, u) => PEOPLE.includes(u), roleOf: () => 'member', notify: () => {},
      typeRetirement: (co, type) => retirement.reasonOf(co, type),
    })
    const input = {
      recordId: null, type: 'edu_student', folder: '営業部', audience: null, title: '外の田中', fields: { email: 'x@example.com' }, links: {},
      action: 'p.import', source: 'p', receipt: { system: 'p', objectId: '1', at: TS } as never,
    }
    expect(writer.apply('a', input)).toEqual({ ok: false, reason: 'type-retired' })
    expect(conn.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = 'a' AND type = 'edu_student'").get()).toEqual({ n: 0 })
  })
})

describe('wired to the run table (no runs handed in): what the migration command writes closes and opens the types', () => {
  it('切替中 → TYPE_RETIRED and TYPE_MIGRATING, 済み opens the new type, 戻した opens the old one and withdraws the new', async () => {
    const own = new Database(':memory:')
    initDatabase(own)
    const { createServices } = await import('../../src/composition')
    const real = createServices(own, { enabled: false, reason: 'missing', detail: '' } as never)
    const was = conn
    conn = own
    company('a')
    conn = was
    const book = sqliteCompanyData(own).forCompany('a').recordMigrations
    const at = '2026-12-12T03:00:00.000Z'
    expect(book.startRun({ id: 'mig.1', oldType: 'edu_student', newTypes: ['edu_person'], state: 'switching', packageFingerprint: 'sha256:x', oldIds: [], approvedBy: 'u-owner', approvedAt: at, startedAt: at, updatedAt: at })).toBe(true)
    const make = (type: string) => code(real.recordEngine.create(m('u-alice'), HUMAN, { type, title: '田中', folder: '営業部', ...(type === 'edu_student' ? { fields: { assignee: 'u-alice' } } : {}) }))
    expect([make('edu_student'), make('edu_person')]).toEqual(['TYPE_RETIRED', 'TYPE_MIGRATING'])
    expect(ok(real.records.types(m('u-alice'))).retiredTypes).toEqual({ edu_person: 'moving', edu_student: 'retired' })
    book.setRunState('mig.1', 'switching', 'done', at)
    expect([make('edu_student'), make('edu_person')]).toEqual(['TYPE_RETIRED', undefined])
    book.setRunState('mig.1', 'done', 'rolled_back', at)
    expect([make('edu_student'), make('edu_person')]).toEqual([undefined, 'TYPE_MIGRATION_WITHDRAWN'])
    own.close()
  })
})
