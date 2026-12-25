/**
 * Audiences (範囲, records.md "Audiences", owner decision 2026-12-11): a record may point at a named set of
 * people, one more condition ANDed onto whoever its place lets read it.
 *
 * Guards (each mutation-checked):
 * - a record with no audience reads exactly as before this change, for every role × every kind of place (a frozen
 *   copy of the reader) and an audience of everyone changes no read path's answer;
 * - an audience only narrows: the place's answer AND the audience's, owners and admins always in it, over owner-only
 *   and members-only too; nobody left in it = owners and admins alone;
 * - outside it, the record is a missing one on every read path; who is in the group / department / company **now**;
 * - what is made from a record with one is never read outside it (決めたこと, 承認, 送るもの, やりとり, やること), whatever
 *   the calling service said; sources with two rules are refused; linking later, sharing, inviting, 非公開 cannot widen;
 * - the tables: additive, twice harmless, another company's subject or audience refused.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { createHash } from 'crypto'
import { initDatabase, migrateRecordAudiences } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { restoreCompanyRows } from '../../src/adapters/sqlite/company-archive'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import type { RecordAccessRow, RecordRow } from '../../src/ports/records'
import type { Member } from '../../src/services/access'
import { createDecisionService, type DecisionService } from '../../src/services/decisions'
import { createNotificationService } from '../../src/services/notifications'
import { BY_PLACE, listSubjectsOf, recordReader, recordReaders } from '../../src/services/record-access'
import { createFixedPayloads } from '../../src/services/fixed-payloads'
import { createOutboundMailService, type OutboundMailService } from '../../src/services/mail/outbound-mail'
import { createRecordEngine, createServiceRecordWriter, placeOfRow, restrictedPlaceOf, type ActorInput, type RecordEngine, type ServiceRecordWriter } from '../../src/services/record-engine'
import { placeWithin } from '../../src/services/record-engine/bundle-place'
import type { RecordChange } from '../../src/services/record-engine/types'
import { createRecordFind, type RecordFind } from '../../src/services/record-find'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createRecordService, type RecordService } from '../../src/services/records'
import { createViewersService, type ViewersService } from '../../src/services/viewers'
import { canReadPrivateScope, findPrivateScope, listIncludes, resolveAccess, type PermissionRepository, type ScopeWithRules } from '../../../shared/core/permissions'
import { canonicalTypeJson, parseTypeFile } from '../../../shared/core/record-types'
import { concernedOver } from '../helpers/concerned'

const TS = '2026-12-11T00:00:00.000Z'
const CO = 'a'
let conn: Database.Database
let source: CompanyDataSource
let engine: RecordEngine
let writer: ServiceRecordWriter
let service: RecordService
let find: RecordFind
let viewers: ViewersService
let decisions: DecisionService
let mail: OutboundMailService
let notices: ReturnType<typeof createNotificationService>
let tick = 0

// alice and bob are in the group 法人営業; alice and dave belong to 営業部; carol is in neither; erin reads 経理部.
const USERS = ['u-owner', 'u-admin', 'u-alice', 'u-bob', 'u-carol', 'u-dave', 'u-erin']
const ROLES: Record<string, string> = { 'u-owner': 'owner', 'u-admin': 'admin' }
const roleOf = (_co: string, u: string) => (USERS.includes(u) && conn.prepare('SELECT 1 FROM memberships WHERE user_id = ? AND company_id = ?').get(u, CO) ? ROLES[u] ?? 'member' : null)
const m = (userId: string): Member => ({ companyId: CO, userId, role: ROLES[userId] ?? 'member' })
const HUMAN: ActorInput = { kind: 'human' }
const DEAL = '---\nlabel: 案件\nversion: 1\nstorage: server\nimplements: [bundle]\nfields:\n  owner: { label: 責任者, kind: person, source: server }\n  purpose: { label: なんのため, kind: text, source: server }\nstates: [open, won]\nfinal: [won]\n---\n'

const run = (sql: string, ...args: unknown[]) => conn.prepare(sql).run(...args)
const records = () => source.forCompany(CO).records
const row = (id: string): RecordRow => records().byIds([id])[0]
const scopes = () => source.forCompany(CO).scopes.listWithRules()
function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
const code = (r: { ok: boolean; body?: unknown }) => (r.ok ? 'ok' : (r.body as { code?: string }).code)
// Who reads its place (the audience and the list): an approval's or a draft's own people are approval-access.ts's.
const readersOf = (id: string) => recordReaders(CO, row(id), USERS.flatMap(u => { const role = roleOf(CO, u); return role ? [{ userId: u, role }] : [] }), scopes(), BY_PLACE)

/** An audience of `subjects` (`everyone`, `group:g`, `department:d-sales`, `user:u-bob`). */
function audience(id: string, ...subjects: string[]): string {
  run('INSERT INTO record_audiences (company_id, id, created_at, created_by) VALUES (?, ?, ?, ?)', CO, id, TS, 'u-owner')
  for (const s of subjects) {
    const [type, subject = ''] = s.split(':')
    run('INSERT INTO record_audience_subjects (company_id, audience_id, subject_type, subject_id, added_at, added_by) VALUES (?, ?, ?, ?, ?, ?)', CO, id, type, subject, TS, 'u-owner')
  }
  return id
}
const putIn = (id: string, aud: string | null) => run('UPDATE records SET audience_id = ? WHERE company_id = ? AND id = ?', aud, CO, id)

/** A 案件 in 営業部 (everyone reads the folder), in the audience `aud`. */
function deal(aud: string | null, folder: string | null = '営業部') {
  const r = ok(engine.create(m('u-owner'), HUMAN, { type: 'deal', title: 'サンプル物産', ...(folder ? { folder } : { place: 'company' }), fields: { owner: 'u-owner' } })).record
  putIn(r.id, aud)
  return r.id
}

beforeEach(() => {
  tick = 0
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  const clock = { now: () => `2026-12-11T01:00:${String(tick++ % 60).padStart(2, '0')}.000Z`, nowMs: () => Date.parse(TS) }
  const ids = { newId: () => crypto.randomUUID(), newToken: () => crypto.randomUUID().replace(/-/g, '') }
  const memberships = sqliteMembershipRepository(conn)
  const accounts = { byIds: (list: string[]) => new Map(list.map(id => [id, { email: `${id}@example.com`, name: id }])) }
  const concerned = concernedOver(source)
  notices = createNotificationService({ companyData: source, concerned, clock, ids, roleOf, accounts, push: () => {} })
  const base = {
    companyData: source, transactions: sqliteTransactions(conn), clock, ids, roleOf,
    isMember: (co: string, u: string) => roleOf(co, u) !== null,
    notify: (co: string, users: string[], change?: RecordChange) => { if (change) notices.recordChange(co, users, change) },
  }
  engine = createRecordEngine({ ...base, concerned, files: { appendHistoryLine: async () => true, fileAtCommit: async () => true }, managedFolders: () => [] })
  writer = createServiceRecordWriter(base)
  service = createRecordService({ companyData: source, concerned, clock, indexer: { schedule: async () => {} } })
  find = createRecordFind({ companyData: source, concerned })
  viewers = createViewersService({ companyData: source, concerned, memberships, accounts: accounts as never })
  decisions = createDecisionService({ companyData: source, concerned, writer, ids, roleOf, tokenDigest: { digest: (t: string) => createHash('sha256').update(t).digest('hex') } })
  mail = createOutboundMailService({
      corrections: { sendRefusal: () => null, standsFor: (_co, id) => id, chainOf: (_co, runId) => [runId] },
    dailySendLimit: 300,
    companyData: source, transactions: sqliteTransactions(conn), clock, ids, writer, roleOf,
    payloads: createFixedPayloads({ companyData: source, clock }), digest: t => createHash('sha256').update(t).digest('hex'),
    members: () => USERS.map(u => ({ userId: u, email: `${u}@acme.example`, name: u })),
    meetingAttendees: async () => ({ attendees: [{ email: 'tanaka@client.example', name: '田中', organizer: false }], still: () => true }),
    bundleContacts: async () => ({ ok: true, contacts: [], still: () => true }),
    mail: {
      senderAccount: async (_co: string, userId: string) => ({ ok: true, account: `${userId}@acme.example` }),
      send: async () => ({ ok: true, status: 200, json: { id: 'g1', threadId: 't1' } }),
    } as never,
    companyIds: () => [CO],
  })

  run('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', CO, CO, CO, 'u-owner', TS, TS)
  for (const u of USERS) run('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', `m-${u}`, u, CO, ROLES[u] ?? 'member', TS, TS)
  run('INSERT INTO departments (id, company_id, name, folder, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)', 'd-sales', CO, '営業部', '営業部', TS, TS)
  for (const u of ['u-alice', 'u-dave']) run('INSERT INTO department_members (company_id, department_id, user_id, created_at) VALUES (?, ?, ?, ?)', CO, 'd-sales', u, TS)
  const handle = source.forCompany(CO)
  handle.groups.create({ id: 'g', name: '法人営業', nameKey: '法人営業', createdAt: TS, createdBy: 'u-owner' })
  handle.groups.replaceMembers('g', ['u-alice', 'u-bob'], 'u-owner', TS)
  const scope = (id: string, path: string, kind: string, repo: string | null = null) => run('INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, CO, path, kind, repo, TS)
  const rule = (id: string, scopeId: string, type: string, subject: string | null, r: number) => run('INSERT INTO scope_rules (id, scope_id, company_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, scopeId, CO, type, subject, r, r, TS)
  scope('s-root', '', 'company'); rule('r1', 's-root', 'everyone', null, 1)
  run('INSERT INTO scope_repos (id, company_id, scope_id, created_at) VALUES (?, ?, ?, ?)', 'repo', CO, 's-acc', TS)
  scope('s-acc', '経理部', 'folder', 'repo'); rule('r2', 's-acc', 'user', 'u-erin', 1)
  records().setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records(), TS)
  const t = parseTypeFile('deal', DEAL)
  if (!t.ok) throw new Error(t.errors.join())
  records().insertTypeVersion({ name: 'deal', version: 1, definition: canonicalTypeJson(t.definition), source: 'plugin', commitSha: null, createdAt: TS })
})

/** `recordReader(…).record` as it was before audiences (main at cc87c94a9), kept only to compare against. */
function readerBefore(member: Member, all: ScopeWithRules[]) {
  const perms: PermissionRepository = { getMemberRole: () => member.role, listScopes: () => all }
  const byId = new Map(all.map(s => [s.id, s]))
  const readable = (path: string) => resolveAccess(member.companyId, member.userId, path, perms).read
  return (r: RecordAccessRow): boolean => {
    if (r.personalOwner !== null) return r.personalOwner === member.userId
    if (r.members != null) return listIncludes(listSubjectsOf(r), member.userId)
    if (r.path === null) return r.scopeId === null && readable(r.folder ?? '')
    if (r.scopeId !== null) {
      const s = byId.get(r.scopeId)
      if (!s || s.repoId === null) return false
      return canReadPrivateScope(s, member.userId, member.role) && readable(r.path)
    }
    if (findPrivateScope(all, r.path)) return false
    return readable(r.path)
  }
}

/** Every kind of place an existing record has. */
function everyPlace(): string[] {
  const places: Record<string, Partial<RecordRow>> = {
    company: {}, sales: { folder: '営業部' }, accfolder: { folder: '経理部' }, own: { personalOwner: 'u-carol' }, ownadmin: { personalOwner: 'u-admin' },
    nolist: { members: [] }, list: { members: ['u-alice', 'u-carol'] }, grouplist: { members: ['u-carol'] },
    file: { path: '営業部/a.md' }, accfile: { path: '経理部/b.md', scopeId: 's-acc' }, reserved: { path: '経理部/c.md' }, gone: { path: '経理部/d.md', scopeId: 's-nosuch' },
  }
  return Object.entries(places).map(([name, place]) => {
    const id = `task-${name}0000000000000000`.slice(0, 21)
    records().upsert({ id, type: 'task', typeVersion: 16, scopeId: null, path: null, folder: null, personalOwner: null, members: null, audience: null, title: name, summary: '', createdAt: TS, updatedAt: TS, removedAt: null, ...place })
    if (place.members) records().addMembers(id, place.members, 'u-owner', TS)
    if (name === 'grouplist') records().addMemberSets(id, [{ type: 'group', id: 'g' }], 'u-owner', TS)
    return id
  })
}

/** What each read path says of `id` to `who` (no id in it: compared across records and states). */
async function seen(who: string, id: string) {
  const me = m(who)
  const hit = (r: { ok: boolean; value?: unknown; body?: unknown }, pick: (v: never) => unknown) => (r.ok ? pick(r.value as never) : false)
  return {
    detail: (await service.get(me, id)).ok,
    history: engine.history(me, id).ok,
    list: hit(service.query(me, { type: row(id).type }), (v: { records: Array<{ id: string }> }) => v.records.some(r => r.id === id)),
    count: hit(service.query(me, { type: row(id).type, countOnly: true }), (v: { total: number }) => v.total),
    text: hit(service.query(me, { text: row(id).title }), (v: { records: Array<{ id: string }> }) => v.records.some(r => r.id === id)),
    hops: service.query(me, { linkedTo: { id, hops: 1 } }).ok,
    find: hit(find.find(me, { text: row(id).title, today: '2026-12-11' }), (v: { hits: Array<{ record: { id: string } }> }) => v.hits.some(h => h.record.id === id)),
    turn: hit(service.myTurn(me), (v: { records: Array<{ id: string }> }) => v.records.some(r => r.id === id)),
    label: hit(viewers.labels(me, { records: [id] }), (v: { records: Record<string, unknown> }) => v.records[id] ?? false),
    notices: hit(notices.list(me), (v: { items: Array<{ recordId: string }> }) => v.items.some(n => n.recordId === id)),
    told: readersOf(id).includes(who),
  }
}
const NOTHING = { detail: false, history: false, list: false, count: 0, text: false, hops: false, find: false, turn: false, label: false, notices: false, told: false }

describe('no audience: exactly as before', () => {
  it('every role × every kind of place reads what the reader before audiences gave', () => {
    const ids = everyPlace()
    const all = scopes()
    let yes = 0, no = 0
    for (const r of records().byIds(ids)) {
      expect(r.audience).toBeNull()
      for (const u of USERS) {
        const before = readerBefore(m(u), all)(r)
        expect(recordReader(m(u), all).record(r), `${u} × ${r.title}`).toBe(before)
        if (before) yes++; else no++
      }
      expect(readersOf(r.id)).toEqual(USERS.filter(u => readerBefore(m(u), all)(r)))
      // The place copied from it carries nothing new.
      expect(Object.keys(placeOfRow(r))).not.toContain('audience')
    }
    expect(Math.min(yes, no)).toBeGreaterThan(10)
    expect(records().candidates({ types: ['task'] }, 100).every(r => r.audience === null)).toBe(true)
  })

  it('an audience of everyone changes no read path’s answer for anyone', async () => {
    const ids = everyPlace()
    const t = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '見積を送る', folder: '営業部', fields: { assignee: 'u-carol' } })).record.id
    const d = deal(null)
    const before = []
    for (const id of [...ids, t, d]) for (const u of USERS) before.push(await seen(u, id))
    audience('aud', 'everyone')
    for (const id of [...ids, t, d]) putIn(id, 'aud')
    const after = []
    for (const id of [...ids, t, d]) for (const u of USERS) after.push({ ...await seen(u, id) })
    // 見られる人 words a record of an audience by its people (never by its department or folder): the count stays.
    const bare = (x: Awaited<ReturnType<typeof seen>>) => ({ ...x, label: x.label === false ? false : (x.label as { count: number }).count })
    expect(after.map(bare)).toEqual(before.map(bare))
  })
})

describe('an audience only narrows', () => {
  it('the place’s readers AND the audience’s, over every kind of place; owners and admins are always in it', () => {
    const ids = everyPlace()
    audience('g-only', 'group:g'); audience('sales', 'department:d-sales'); audience('carol', 'user:u-carol'); audience('mixed', 'group:g', 'user:u-erin'); audience('none')
    const inside: Record<string, string[]> = {
      'g-only': ['u-alice', 'u-bob'], sales: ['u-alice', 'u-dave'], carol: ['u-carol'], mixed: ['u-alice', 'u-bob', 'u-erin'], none: [],
    }
    const all = scopes()
    for (const [aud, people] of Object.entries(inside)) {
      for (const id of ids) {
        putIn(id, aud)
        const r = row(id)
        const want = USERS.filter(u => readerBefore(m(u), all)(r) && (ROLES[u] !== undefined || people.includes(u)))
        expect(USERS.filter(u => recordReader(m(u), all).record(r)), `${aud} × ${r.title}`).toEqual(want)
        expect(readersOf(id)).toEqual(want)
      }
    }
    // The candidate queries read it too (a list's rows come from there).
    expect(records().candidates({ types: ['task'] }, 100).every(r => r.audience?.id === 'none')).toBe(true)
    expect(records().candidatePage({ types: ['task'] }, null, 100).every(r => r.audience?.id === 'none')).toBe(true)
  })

  it('outside it: a missing record on every read path, also the name on a link, and the member’s own turn inside stays', async () => {
    const t = ok(engine.create(m('u-owner'), HUMAN, { type: 'task', title: '見積を送る', folder: '営業部', fields: { assignee: 'u-bob' } })).record.id
    const t2 = ok(engine.create(m('u-owner'), HUMAN, { type: 'task', title: '請求を確かめる', folder: '営業部', fields: { assignee: 'u-carol' } })).record.id
    audience('aud', 'group:g')
    expect((await seen('u-carol', t2)).turn).toBe(true)
    putIn(t, 'aud'); putIn(t2, 'aud')
    expect(await seen('u-carol', t2)).toEqual(NOTHING)
    expect(await seen('u-carol', t)).toEqual(NOTHING)
    expect(await seen('u-bob', t)).toMatchObject({ detail: true, history: true, list: true, count: 2, text: true, hops: true, find: true, turn: true, notices: true, told: true, label: { count: 4 } })
    // bob leaves the group: at once, nothing; carol joins: at once, all.
    source.forCompany(CO).groups.replaceMembers('g', ['u-alice', 'u-carol'], 'u-owner', TS)
    expect(await seen('u-bob', t)).toEqual(NOTHING)
    expect((await seen('u-carol', t2)).turn).toBe(true)
    // A 会議 linked to a 案件 of the audience stays its own readers'; only the 案件's name is not there for the others.
    const d = deal('aud')
    const mtg = writer.create(CO, { type: 'meeting', title: '定例', folder: null, state: 'received', fields: { assignee: 'u-bob' }, links: { bundle: [d] }, actor: { id: 'u-bob', kind: 'human', source: null }, quiet: true })
    if (!mtg.ok) throw new Error(mtg.reason)
    const linksSeen = async (u: string) => JSON.stringify(ok(await service.get(m(u), mtg.record.id)))
    expect(await linksSeen('u-dave')).not.toContain('サンプル物産')
    expect(await linksSeen('u-alice')).toContain('サンプル物産')
  })

  it('a group, a department or a member gone: no more of the company than owners and admins', () => {
    audience('aud', 'group:g', 'department:d-sales', 'user:u-carol')
    const d = deal('aud')
    expect(readersOf(d)).toEqual(['u-owner', 'u-admin', 'u-alice', 'u-bob', 'u-carol', 'u-dave'])
    source.forCompany(CO).groups.delete('g')
    expect(readersOf(d)).toEqual(['u-owner', 'u-admin', 'u-alice', 'u-carol', 'u-dave'])
    run('DELETE FROM departments WHERE id = ?', 'd-sales')
    run('DELETE FROM memberships WHERE user_id = ?', 'u-carol')
    expect(readersOf(d)).toEqual(['u-owner', 'u-admin'])
    expect(conn.prepare('SELECT * FROM record_audience_subjects').all()).toEqual([])
    // Re-joining the company starts from nothing.
    run('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', 'again', 'u-carol', CO, 'member', TS, TS)
    expect(readersOf(d)).toEqual(['u-owner', 'u-admin'])
  })
})

describe('what is made from a record of an audience', () => {
  const actor = { id: 'u-bob', kind: 'human' as const, source: null }
  const restricted = ['u-owner', 'u-admin', 'u-alice', 'u-bob']
  beforeEach(() => { audience('aud', 'group:g') })

  it('the writer gives it the audience whatever the calling service said: 承認, 送るもの, 決めたこと, the sent mail’s やりとり', () => {
    const d = deal('aud')
    const made = [
      writer.create(CO, { type: 'approval', title: '金額の変更', folder: '営業部', fields: { requested_by: 'u-bob', assignee: 'u-alice' }, links: { bundle: [d] }, actor }),
      writer.create(CO, { type: 'outbound_message', title: 'お礼', folder: '営業部', fields: { requested_by: 'u-bob', assignee: 'u-bob' }, links: { bundle: [d] }, actor }),
      writer.create(CO, { type: 'decision', title: '窓口', folder: '営業部', links: { bundle: [d] }, actor }),
      writer.create(CO, { type: 'interaction', title: '送ったもの', folder: '営業部', links: { bundle: [d] }, actor }),
    ]
    for (const r of made) {
      if (!r.ok) throw new Error(r.reason)
      expect(row(r.record.id).audience?.id, r.record.type).toBe('aud')
      expect(readersOf(r.record.id)).toEqual(restricted)
    }
    // Someone outside it is never asked: they could not read it.
    expect(writer.create(CO, { type: 'approval', title: 'x', folder: '営業部', fields: { assignee: 'u-carol' }, links: { bundle: [d] }, actor })).toMatchObject({ ok: false, reason: 'assignee-cannot-read' })
    // A 会議 or a やること about nothing of the kind: no audience.
    const plain = writer.create(CO, { type: 'decision', title: '別の', folder: '営業部', actor })
    expect(plain.ok && row(plain.record.id).audience).toBeNull()
  })

  it('sources with another rule are refused (another audience, another folder), and a place that leaves a list out; a company-wide one is not', () => {
    const d = deal('aud')
    audience('other', 'user:u-bob')
    const meeting = (place: { folder: string | null } | { members: string[] }) => {
      const r = writer.create(CO, { type: 'meeting', title: '定例', ...place, state: 'received', fields: { assignee: 'u-bob' }, actor, quiet: true })
      if (!r.ok) throw new Error(r.reason)
      return r.record.id
    }
    const decision = (meetingId: string) => writer.create(CO, { type: 'decision', title: 'x', folder: '営業部', links: { bundle: [d], meeting: [meetingId] }, actor })
    expect(decision(meeting({ folder: null })).ok).toBe(true)
    expect(decision(meeting({ folder: '開発部' }))).toMatchObject({ ok: false, reason: 'bad-place' })
    // Their list too: a service that says the folder alone is refused, never made without it.
    expect(decision(meeting({ members: ['u-bob'] }))).toMatchObject({ ok: false, reason: 'bad-place' })
    const listed = ok(engine.create(m('u-bob'), HUMAN, { type: 'task', title: '二人の', members: ['u-alice'] })).record.id
    const draftOf = (place: object) => writer.create(CO, { type: 'outbound_message', title: 'x', folder: '営業部', ...place, audience: row(d).audience, fields: { requested_by: 'u-bob', assignee: 'u-bob' }, links: { bundle: [d], task: [listed] }, actor } as never)
    expect(draftOf({})).toMatchObject({ ok: false, reason: 'bad-place' })
    expect(draftOf({ members: ['u-bob', 'u-carol'] })).toMatchObject({ ok: false, reason: 'bad-place' })
    expect(draftOf({ members: ['u-bob', 'u-alice'] }).ok).toBe(true)
    const elsewhere = meeting({ folder: '営業部' })
    putIn(elsewhere, 'other')
    expect(decision(elsewhere)).toMatchObject({ ok: false, reason: 'bad-place' })
    // The record's own place is a rule like any: another folder than its source's, or the whole company.
    for (const folder of ['開発部', null]) {
      expect(writer.create(CO, { type: 'decision', title: 'x', folder, links: { bundle: [d] }, actor }), String(folder)).toMatchObject({ ok: false, reason: 'bad-place' })
    }
    // A caller asking for another audience than its source's.
    expect(writer.create(CO, { type: 'decision', title: 'x', folder: '営業部', audience: { id: 'other', subjects: [] }, links: { bundle: [d] }, actor })).toMatchObject({ ok: false, reason: 'bad-place' })
  })

  it('the place a service asks for (`restrictedPlaceOf`): the source’s, with its audience; owner-only stays its one reader’s', () => {
    const d = row(deal('aud'))
    const own = { folder: null, personalOwner: 'u-bob', members: null, audience: null }
    const wide = { folder: null, personalOwner: null, members: null, audience: null }
    expect(restrictedPlaceOf([d, wide, null], 'u-bob')).toEqual({ folder: '営業部', audience: d.audience })
    expect(restrictedPlaceOf([own, d], 'u-bob')).toEqual({ personalOwner: 'u-bob', audience: d.audience })
    expect(restrictedPlaceOf([own, d], 'u-alice')).toBe('refused')
    expect(restrictedPlaceOf([own, d, { ...d, audience: { id: 'other', subjects: [] } }], 'u-bob')).toBe('refused')
    // A list, the folder and the audience together: all three kept, for someone on the list.
    const list = { ...wide, members: ['u-bob', 'u-carol'] }
    expect(restrictedPlaceOf([d, list], 'u-bob')).toEqual({ folder: '営業部', members: ['u-bob', 'u-carol'], audience: d.audience })
    expect(restrictedPlaceOf([list, d, list], 'u-bob')).toEqual({ folder: '営業部', members: ['u-bob', 'u-carol'], audience: d.audience })
    expect(restrictedPlaceOf([d, list], 'u-alice')).toBe('refused')
    // Two lists of people: who is on both. With a group on one, nobody can say who stays: refused, like two folders.
    expect(restrictedPlaceOf([d, list, { ...wide, members: ['u-bob', 'u-alice'] }], 'u-bob')).toMatchObject({ members: ['u-bob'] })
    expect(restrictedPlaceOf([d, list, { ...wide, members: ['u-bob'], memberSets: [{ type: 'group', id: 'g', memberIds: ['u-bob'] }] }], 'u-bob')).toBe('refused')
    expect(restrictedPlaceOf([d, { ...wide, folder: '開発部' }], 'u-bob')).toBe('refused')
    expect(restrictedPlaceOf([d, { ...list, path: '営業部/a.md' }], 'u-bob')).toBe('refused')
    expect(restrictedPlaceOf([{ ...wide, members: ['u-alice'], audience: d.audience }], 'u-bob')).toBe('refused')
  })

  it('after a 商談 whose people were chosen: the 決めたこと, the お礼メール and the sent mail’s やりとり are made, read by who is on its list AND in the audience — whoever joins or leaves later', async () => {
    // The place rule is what is tested here: 「送ったメールを見られる人」 = 案件のメンバー全員, so the owner (not a party of
    // the mail) reads it by place (outbound-mail.md "Who reads a sent mail").
    source.forCompany(CO).mailVisibility.save({ level: 'place', updatedAt: TS, updatedBy: 'u-owner' })
    const d = deal('aud')
    const made = writer.create(CO, { type: 'meeting', title: '商談', members: ['u-bob', 'u-carol', 'u-owner'], state: 'received', fields: { assignee: 'u-bob' }, links: { bundle: [d] }, actor, quiet: true })
    if (!made.ok) throw new Error(made.reason)
    const meeting = made.record.id
    const ai: ActorInput = { kind: 'ai', source: 'claude-code', conversationId: 'c' }
    const decision = ok(await decisions.record(m('u-bob'), ai, { folder: '営業部', title: '窓口を3つにする', why: '先方の要望', source: '議事録', links: { bundle: d, meeting } })).record.id
    const byHand = ok(await decisions.record(m('u-bob'), HUMAN, { folder: '営業部', title: '次は来週', why: 'x', source: 'y', links: { bundle: d, meeting } })).record.id
    const to = ok(await mail.recipients(m('u-bob'), { meetingId: meeting, bundleId: d })).recipients.find(r => r.email === 'tanaka@client.example')!.ref
    const draft = ok(await mail.create(m('u-bob'), ai, { meetingId: meeting, bundleId: d, toRefs: [to], subject: 'お礼', body: '本日はありがとうございました。' })).draft
    expect(ok(await mail.send(m('u-bob'), draft.id, { hash: draft.hash }))).toMatchObject({ outcome: 'sent' })
    const receipt = records().candidates({ types: ['interaction'] }, 10)[0].id
    for (const id of [decision, byHand, draft.id, receipt]) {
      expect(row(id), id).toMatchObject({ audience: { id: 'aud' }, folder: '営業部', members: expect.arrayContaining(['u-bob', 'u-carol', 'u-owner']) })
      // carol: on the list, outside the audience. alice: in the audience, not on the list. Both: bob (and the owner).
      expect(readersOf(id), id).toEqual(['u-owner', 'u-bob'])
      for (const u of ['u-alice', 'u-carol', 'u-dave']) expect(await seen(u, id), `${u} × ${id}`).toEqual(NOTHING)
      for (const u of ['u-owner', 'u-bob']) expect((await seen(u, id)).detail, `${u} × ${id}`).toBe(true)
    }
    const groups = source.forCompany(CO).groups
    // carol joins the group: both now. bob leaves it: no more. alice on the group alone never.
    groups.replaceMembers('g', ['u-alice', 'u-carol'], 'u-owner', TS)
    for (const id of [decision, byHand, draft.id, receipt]) expect(readersOf(id)).toEqual(['u-owner', 'u-carol'])
    // The 案件's folder closed to carol: what was made from it closes too (the third rule, not a copy of today's people).
    run('INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, ?, ?, ?)', 's-sales', CO, '営業部', 'folder', TS)
    run("INSERT INTO scope_rules (id, scope_id, company_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('r9', 's-sales', ?, 'user', 'u-carol', 0, 0, ?)", CO, TS)
    for (const id of [decision, byHand, draft.id, receipt]) {
      expect(recordReader(m('u-carol'), scopes()).record(row(id))).toBe(false)
      expect(readersOf(id)).toEqual(['u-owner'])
    }
  })

  it('someone on the 商談’s list alone, or in the audience alone, makes nothing of both', async () => {
    const d = deal('aud')
    const made = writer.create(CO, { type: 'meeting', title: '商談', members: ['u-bob', 'u-carol'], state: 'received', fields: { assignee: 'u-bob' }, actor, quiet: true })
    if (!made.ok) throw new Error(made.reason)
    for (const u of ['u-alice', 'u-carol']) {
      const r = await decisions.record(m(u), HUMAN, { folder: '営業部', title: 'x', why: 'x', source: 'y', links: { bundle: d, meeting: made.record.id } })
      expect(code(r)).toBe('BAD_LINK')
      expect((await mail.recipients(m(u), { meetingId: made.record.id, bundleId: d })).ok).toBe(false)
    }
    // A meeting with a list, a folder and an audience at once: nothing that takes its list alone is made from it.
    run("UPDATE records SET folder = '営業部', audience_id = 'aud' WHERE id = ?", made.record.id)
    expect(code(engine.create(m('u-bob'), HUMAN, { type: 'task', title: 'x', links: { meeting: made.record.id } }))).toBe('WIDER_THAN_BUNDLE')
    run("UPDATE records SET folder = NULL WHERE id = ?", made.record.id)
    expect(code(engine.create(m('u-bob'), HUMAN, { type: 'task', title: 'x', links: { meeting: made.record.id } }))).toBe('ok')
    // A list with a folder and no audience is refused, as before.
    expect(writer.create(CO, { type: 'decision', title: 'x', folder: '営業部', members: ['u-bob'], actor })).toMatchObject({ ok: false, reason: 'bad-place' })
  })

  it('a 決めたこと the AI records for it, though it says a folder, takes the audience; linked later to one without it, refused', async () => {
    const d = deal('aud')
    const made = ok(await decisions.record(m('u-bob'), { kind: 'ai', source: 'claude-code', conversationId: 'c' }, { folder: '開発部', title: '窓口を3つにする', why: '先方の要望', source: '議事録', links: { bundle: d } })).record
    expect(readersOf(made.id)).toEqual(restricted)
    const plain = ok(await decisions.record(m('u-bob'), HUMAN, { folder: '営業部', title: '別の', why: 'x', source: 'y', links: {} })).record
    const version = () => records().states([plain.id])[0].version
    expect(code(engine.recordLink(m('u-bob'), HUMAN, plain.id, 'link', { link: 'bundle', target: d, expectedVersion: version() }))).toBe('WIDER_THAN_BUNDLE')
    // One taken off and the 案件 given an audience meanwhile: 取り消す does not bring it back.
    const open = deal(null)
    ok(engine.recordLink(m('u-bob'), HUMAN, plain.id, 'link', { link: 'bundle', target: open, expectedVersion: version() }))
    ok(engine.recordLink(m('u-bob'), HUMAN, plain.id, 'unlink', { link: 'bundle', target: open, expectedVersion: version() }))
    putIn(open, 'aud')
    expect(code(engine.undo(m('u-bob'), HUMAN, plain.id, { version: version(), expectedVersion: version() }))).toBe('WIDER_THAN_BUNDLE')
    // A service moving a record that is made for others' (an approval ended as the same 案件) likewise.
    const ap = writer.create(CO, { type: 'approval', title: 'x', folder: '営業部', fields: { assignee: 'u-bob' }, actor })
    if (!ap.ok) throw new Error(ap.reason)
    expect(writer.transition(CO, { recordId: ap.record.id, action: 'x', expectedVersion: 1, to: null, links: { bundle: [d] }, actor })).toMatchObject({ ok: false, reason: 'bad-place' })
  })

  it('a やること made for it takes it, with or without a folder; one linked later is refused, or narrowed into it', async () => {
    const d = deal('aud')
    for (const place of [{}, { folder: '営業部' }]) {
      const t = ok(engine.create(m('u-bob'), HUMAN, { type: 'task', title: '提案書', ...place, links: { bundle: d }, fields: { assignee: 'u-alice' } })).record
      expect(readersOf(t.id)).toEqual(restricted)
    }
    expect(code(engine.create(m('u-bob'), HUMAN, { type: 'task', title: 'x', links: { bundle: d }, fields: { assignee: 'u-carol' } }))).toBe('ASSIGNEE_CANNOT_READ')
    // あなただけ stays its owner's alone, outside the audience.
    const mine = ok(engine.create(m('u-bob'), HUMAN, { type: 'task', title: '自分の', personal: true, links: { bundle: d } })).record
    expect(row(mine.id)).toMatchObject({ personalOwner: 'u-bob', audience: null })
    // …and shown to the 案件's people it takes the audience (never the folder alone).
    ok(engine.share(m('u-bob'), HUMAN, mine.id, { toBundle: true, expectedVersion: 1 }))
    expect(readersOf(mine.id)).toEqual(restricted)

    const t = ok(engine.create(m('u-bob'), HUMAN, { type: 'task', title: '資料', folder: '営業部', fields: { assignee: 'u-bob' } })).record
    const link = (extra: object) => engine.recordLink(m('u-bob'), HUMAN, t.id, 'link', { link: 'bundle', target: d, expectedVersion: 1, ...extra })
    expect(code(link({}))).toBe('WIDER_THAN_BUNDLE')
    const narrowed = ok(link({ narrow: true }))
    expect(narrowed.entry?.changes).toContainEqual({ field: 'place.audience', before: null, after: 'aud' })
    expect(readersOf(t.id)).toEqual(restricted)
    // A record of one audience is not narrowed into another's parent.
    audience('other', 'user:u-bob')
    const t2 = ok(engine.create(m('u-bob'), HUMAN, { type: 'task', title: '別', folder: '営業部' })).record
    putIn(t2.id, 'other'); run('INSERT INTO record_audience_subjects VALUES (?, ?, ?, ?, ?, ?)', CO, 'other', 'user', 'u-carol', TS, 'u-owner')
    expect(code(engine.recordLink(m('u-bob'), HUMAN, t2.id, 'link', { link: 'bundle', target: d, expectedVersion: 1, narrow: true }))).toBe('WIDER_THAN_BUNDLE')
    expect(row(t2.id).audience?.id).toBe('other')
  })

  it('a list within its people today: linked only with the audience, and keeps its list (never traded for the wider folder)', () => {
    const d = deal('aud')
    const t = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '二人の', members: ['u-bob'], fields: { assignee: 'u-bob' } })).record
    const link = (extra: object) => engine.recordLink(m('u-alice'), HUMAN, t.id, 'link', { link: 'bundle', target: d, expectedVersion: 1, ...extra })
    expect(code(link({}))).toBe('WIDER_THAN_BUNDLE')
    const entry = ok(link({ narrow: true })).entry!
    expect(entry.changes.filter(c => c.field.startsWith('place.'))).toEqual([{ field: 'place.audience', before: null, after: 'aud' }])
    expect([...row(t.id).members!].sort()).toEqual(['u-alice', 'u-bob'])
    // bob out of the group: no more of the task, though on its list.
    source.forCompany(CO).groups.replaceMembers('g', ['u-alice'], 'u-owner', TS)
    expect(readersOf(t.id)).toEqual(['u-alice'])
  })

  it('a やること made from a やりとり of an audience takes it, whatever place is given', () => {
    const r = writer.create(CO, { type: 'interaction', title: '送ったもの', folder: '営業部', links: { bundle: [deal('aud')] }, actor })
    if (!r.ok) throw new Error(r.reason)
    const t = ok(engine.create(m('u-bob'), HUMAN, { type: 'task', title: '返事', place: 'company', links: { interaction: r.record.id } })).record
    expect(readersOf(t.id)).toEqual(restricted)
  })

  it('"wider than its parent" asks the people of both audiences', () => {
    const d = row(deal('aud'))
    audience('carol', 'user:u-carol'); audience('twin', 'group:g')
    const within = (task: Partial<RecordAccessRow>) => placeWithin(CO, scopes(), u => roleOf(CO, u), { ...d, audience: null, ...task }, d)
    expect(within({})).toBe(false)
    expect(within({ audience: d.audience })).toBe(true)
    expect(within({ audience: { id: 'carol', subjects: [{ type: 'user', id: 'u-carol' }] } })).toBe(false)
    // Another audience is never within, though it holds the same people today: one of them changes later.
    expect(within({ audience: { ...d.audience!, id: 'twin' } })).toBe(false)
  })

  it('not shown to others from the record itself: 部署に出す, 招待する, 非公開にする', () => {
    const own = ok(engine.create(m('u-bob'), HUMAN, { type: 'task', title: 'a', personal: true })).record
    const list = ok(engine.create(m('u-bob'), HUMAN, { type: 'task', title: 'b', members: ['u-alice'] })).record
    const project = ok(engine.create(m('u-owner'), HUMAN, { type: 'project', title: 'c', place: 'company' })).record
    for (const r of [own, list, project]) putIn(r.id, 'aud')
    expect(code(engine.share(m('u-bob'), HUMAN, own.id, { folder: '営業部', expectedVersion: 1 }))).toBe('AUDIENCE_DECIDED')
    expect(code(engine.invite(m('u-bob'), HUMAN, list.id, { add: ['u-carol'], expectedVersion: 1 }))).toBe('AUDIENCE_DECIDED')
    expect(code(engine.makePrivatePlan(m('u-owner'), project.id))).toBe('AUDIENCE_DECIDED')
    expect(code(engine.makePrivate(m('u-owner'), HUMAN, project.id, { folder: 'x', expectedVersion: 1 }))).toBe('AUDIENCE_DECIDED')
  })

  it('見られる人: two records in one folder, one of them in an audience', () => {
    const open = deal(null), kept = deal('aud')
    const labels = ok(viewers.labels(m('u-bob'), { records: [open, kept] })).records
    expect([labels[open].count, labels[kept].count]).toEqual([7, 4])
  })

  it('見られる人: narrowed to some, it never says 「会社のみんな」, though all the company has now are among them', () => {
    // Everyone but the owner, the admin and 営業部's two leaves: those left all read the 営業部 audience's 案件.
    for (const u of ['u-bob', 'u-carol', 'u-erin']) run('DELETE FROM memberships WHERE company_id = ? AND user_id = ?', CO, u)
    audience('sales', 'department:d-sales'); audience('all', 'everyone')
    const open = deal(null), kept = deal('sales'), toAll = deal('all')
    const list = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: 'b', members: ['u-owner', 'u-admin', 'u-dave'] })).record.id
    const labels = ok(viewers.labels(m('u-alice'), { records: [open, kept, toAll, list] })).records
    expect(labels[open]).toEqual({ kind: 'company', text: '会社のみんな', count: 4 })
    expect(labels[toAll]).toEqual({ kind: 'company', text: '会社のみんな', count: 4 })
    expect(labels[kept]).toEqual({ kind: 'people', text: '4人が見られます', count: 4 })
    expect(labels[list]).toEqual({ kind: 'people', text: '4人が見られます', count: 4 })
  })
})

describe('storage', () => {
  it('an existing record keeps its audience: a title written again, 再取り込み, a move; another is never swapped in', () => {
    audience('aud', 'group:g'); audience('other', 'everyone')
    const d = deal('aud')
    records().upsert({ ...row(d), title: '新しい名前' })
    records().upsert({ ...row(d), audience: null })
    records().setPlace(d, { folder: null, personalOwner: null }, TS)
    expect(row(d)).toMatchObject({ audience: { id: 'aud' }, folder: null })
    expect(() => records().upsert({ ...row(d), audience: { id: 'other', subjects: [] } })).toThrow()
    expect(() => records().giveAudience(d, 'other', TS)).toThrow()
    expect(row(d).audience?.id).toBe('aud')
  })

  it('additive, twice harmless; another company’s subject or audience is refused', () => {
    audience('aud', 'group:g')
    const d = deal('aud')
    migrateRecordAudiences(conn)
    migrateRecordAudiences(conn)
    expect(readersOf(d)).toHaveLength(4)
    run('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', 'x', 'x', 'x', 'z', TS, TS)
    run('INSERT INTO record_audiences (company_id, id, created_at, created_by) VALUES (?, ?, ?, ?)', 'x', 'x-aud', TS, 'z')
    const subject = (type: string, id: string) => run('INSERT INTO record_audience_subjects VALUES (?, ?, ?, ?, ?, ?)', 'x', 'x-aud', type, id, TS, 'z')
    for (const [type, id] of [['group', 'g'], ['department', 'd-sales'], ['user', 'u-bob'], ['everyone', 'x'], ['group', '']]) expect(() => subject(type, id), `${type}:${id}`).toThrow()
    expect(() => putIn(d, 'x-aud')).toThrow()
    expect(() => putIn(d, 'nosuch')).toThrow()
    expect(() => run('INSERT INTO records (company_id, id, type, audience_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', CO, 'deal-0000000000000000', 'deal', 'x-aud', TS, TS)).toThrow()
  })

  it('a company exported and restored keeps them', () => {
    audience('aud', 'group:g', 'user:u-carol')
    const d = deal('aud')
    const rows = JSON.parse(JSON.stringify(source.forCompany(CO).archive.exportRows()))
    const other = new Database(':memory:')
    initDatabase(other)
    expect(restoreCompanyRows(other, CO, rows)).toMatchObject({ ok: true })
    expect(sqliteCompanyData(other).forCompany(CO).records.byIds([d])[0].audience).toEqual(row(d).audience)
  })
})
