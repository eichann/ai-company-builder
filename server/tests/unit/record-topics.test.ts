/**
 * The batched topic read of 「AIへの相談」 (`POST /records/topics`, services/records.ts `topics`,
 * records.md "The app's views"): many records in one request, each answered exactly as the single
 * read (`GET /records/item/:id`) answers it.
 *
 * Guards (each mutation-checked):
 * - parity: for every caller and id, the batched answer is `recordTopicOf` of the single read's
 *   detail, and null exactly where the single read answers not found — a readable record, its
 *   readable 案件, an owner-only record of someone else, a members-only record they are not listed
 *   on, a private folder's records (and a readable task's private 案件), a deleted and a missing id;
 * - an unreadable id's answer is the same null as a missing one (nothing tells them apart);
 * - at most MAX_RECORD_TOPIC_IDS ids; a malformed body is refused; records turned off answer as
 *   the single read does.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createRecordEngine, type RecordEngine } from '../../src/services/record-engine'
import { createRecordService, type RecordService } from '../../src/services/records'
import type { Member } from '../../src/services/access'
import { MAX_RECORD_TOPIC_IDS, recordTopicOf } from '../../shared/types/records'
import { companyUnlessSaid } from '../helpers/company-place'

const TS = '2026-12-04T00:00:00.000Z'
const CO = 'a'
const PEOPLE = ['u-owner', 'u-admin', 'u-alice', 'u-bob', 'u-carol']
const ROLES: Record<string, string> = { 'u-owner': 'owner', 'u-admin': 'admin' }
const m = (userId: string): Member => ({ companyId: CO, userId, role: ROLES[userId] ?? 'member' })
const HUMAN = { kind: 'human' } as const
const PRIVATE = '営業部/新製品'

let conn: Database.Database
let source: CompanyDataSource
let engine: RecordEngine
let service: RecordService

function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
function rule(id: string, scope: string, type: 'everyone' | 'user', subject: string | null, read: 0 | 1) {
  conn.prepare('INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, scope, type, subject, read, read, TS)
}
const create = (who: string, body: Record<string, unknown>) => ok(engine.create(m(who), HUMAN, companyUnlessSaid(body, HUMAN))).record

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  let tick = 0
  const clock = { now: () => `2026-12-04T01:00:${String(tick++ % 60).padStart(2, '0')}.000Z`, nowMs: () => 0 }
  engine = createRecordEngine({
    companyData: source, transactions: sqliteTransactions(conn), clock,
    ids: { newId: () => 'x', newToken: () => Math.random().toString(16).slice(2).padEnd(16, '0') },
    files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
    managedFolders: () => [],
    isMember: (_c, userId) => PEOPLE.includes(userId),
    roleOf: (_c, userId) => (PEOPLE.includes(userId) ? ROLES[userId] ?? 'member' : null),
    notify: () => {},
  })
  service = createRecordService({ companyData: source, clock, indexer: { schedule: async () => {} } })
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('root', ?, '', 'company', ?)").run(CO, TS)
  rule('root-r', 'root', 'everyone', null, 1)
  // 営業部/新製品: a private folder only u-alice reads.
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES ('p', ?, ?, 'folder', 'a-repo', ?)").run(CO, PRIVATE, TS)
  rule('p-e', 'p', 'everyone', null, 0)
  rule('p-a', 'p', 'user', 'u-alice', 1)
  const records = source.forCompany(CO).records
  records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records, TS)
})

/** Every kind of record a member's consultations can name; returns their ids (and a missing one). */
function world() {
  const project = create('u-alice', { type: 'project', title: '展示会', folder: '営業部', fields: { owner: 'u-alice' } })
  const task = create('u-alice', { type: 'task', title: '見積を直す', fields: { assignee: 'u-bob' }, links: { bundle: project.id } })
  const alone = create('u-bob', { type: 'task', title: 'お礼を送る', fields: { assignee: 'u-bob' } })
  const ownerOnly = create('u-alice', { type: 'task', title: '歯医者の予約', personal: true, fields: { assignee: 'u-alice' } })
  const listed = create('u-alice', { type: 'task', title: '採用面接の段取り', members: ['u-bob'], fields: { assignee: 'u-alice' } })
  // A 案件 in the private folder, and a task of it (placed there with it).
  const secret = create('u-alice', { type: 'project', title: '新製品の立ち上げ', folder: '営業部', fields: { owner: 'u-alice' } })
  source.forCompany(CO).records.setPlace(secret.id, { folder: PRIVATE, personalOwner: null }, TS)
  const secretTask = create('u-alice', { type: 'task', title: '試作の手配', fields: { assignee: 'u-alice' }, links: { bundle: secret.id } })
  const gone = create('u-bob', { type: 'task', title: '消したやること', fields: { assignee: 'u-bob' } })
  source.forCompany(CO).records.markRemoved(gone.id, TS)
  return { project: project.id, task: task.id, alone: alone.id, ownerOnly: ownerOnly.id, listed: listed.id, secret: secret.id, secretTask: secretTask.id, gone: gone.id, missing: 'task-0000000000000000' }
}

describe('POST /records/topics', () => {
  it('answers each id exactly as the single read does, for every caller', async () => {
    const ids = world()
    const all = Object.values(ids)
    for (const who of PEOPLE) {
      const batched = ok(await service.topics(m(who), { ids: all }))
      expect(Object.keys(batched.topics).sort()).toEqual([...all].sort())
      for (const id of all) {
        const single = await service.get(m(who), id)
        expect(batched.topics[id], `${who} ${id}`).toEqual(single.ok ? recordTopicOf(single.value) : null)
      }
    }
  })

  it('shows nothing the caller cannot read (owner-only, members-only, private folder, deleted, missing)', async () => {
    const ids = world()
    const topics = (who: string) => service.topics(m(who), { ids: Object.values(ids) }).then(r => ok(r).topics)
    // An owner-only record is its owner's alone — the company owner and admins included.
    for (const who of ['u-bob', 'u-carol', 'u-owner', 'u-admin']) expect((await topics(who))[ids.ownerOnly], who).toBeNull()
    // A members-only record: its list alone.
    expect((await topics('u-bob'))[ids.listed]?.record.id).toBe(ids.listed)
    for (const who of ['u-carol', 'u-owner']) expect((await topics(who))[ids.listed], who).toBeNull()
    // The private folder's 案件 and its task: readers only.
    const carol = await topics('u-carol')
    expect([carol[ids.secret], carol[ids.secretTask]]).toEqual([null, null])
    expect((await topics('u-alice'))[ids.secretTask]?.bundle?.id).toBe(ids.secret)
    // Deleted and missing: the same null; nothing of an unreadable record anywhere in the answer.
    expect([carol[ids.gone], carol[ids.missing]]).toEqual([null, null])
    const text = JSON.stringify(carol)
    for (const word of ['新製品', '試作', '歯医者', '採用面接', '消した']) expect(text).not.toContain(word)
    // Readable ones: the record and its 案件.
    expect(carol[ids.task]).toMatchObject({ record: { id: ids.task, title: '見積を直す' }, bundle: { id: ids.project, title: '展示会' } })
    expect(carol[ids.alone]).toMatchObject({ record: { id: ids.alone }, bundle: null })
  })

  it('a task whose 案件 the caller cannot read shows the task alone', async () => {
    const ids = world()
    // A public task linked to the private 案件 (stored by an older app): u-carol reads the task, not its 案件.
    const wide = create('u-bob', { type: 'task', title: '共有の段取り', fields: { assignee: 'u-bob' } })
    conn.prepare("INSERT INTO record_links (company_id, source_id, name, position, target_id, target_path) VALUES (?, ?, 'bundle', 0, ?, NULL)").run(CO, wide.id, ids.secret)
    const carol = ok(await service.topics(m('u-carol'), { ids: [wide.id] })).topics
    expect(carol[wide.id]).toMatchObject({ record: { id: wide.id }, bundle: null })
    expect(JSON.stringify(carol)).not.toContain(ids.secret)
    expect(ok(await service.topics(m('u-alice'), { ids: [wide.id] })).topics[wide.id]?.bundle?.id).toBe(ids.secret)
  })

  it('takes at most MAX_RECORD_TOPIC_IDS ids, a list of strings only; records off answer as the single read', async () => {
    const at = Array.from({ length: MAX_RECORD_TOPIC_IDS }, (_, i) => `task-${String(i).padStart(6, '0')}`)
    expect(Object.keys(ok(await service.topics(m('u-bob'), { ids: at })).topics)).toHaveLength(MAX_RECORD_TOPIC_IDS)
    expect(await service.topics(m('u-bob'), { ids: [...at, 'task-999999'] })).toMatchObject({ ok: false, kind: 'bad-request' })
    for (const body of [null, 'x', {}, { ids: 'task-000000' }, { ids: [1] }, { ids: ['x'.repeat(101)] }]) {
      expect(await service.topics(m('u-bob'), body), JSON.stringify(body)).toMatchObject({ ok: false, kind: 'bad-request' })
    }
    source.forCompany(CO).records.setEnabled(false, 'u-owner', TS)
    const off = await service.topics(m('u-bob'), { ids: ['task-000000'] })
    const single = await service.get(m('u-bob'), 'task-000000')
    expect(off).toEqual(single)
  })
})
