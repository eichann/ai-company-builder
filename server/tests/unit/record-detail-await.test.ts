/**
 * A record's detail awaits git (whether its linked files still exist) before it answers
 * (`services/records.ts` `readDetail`). Access taken away meanwhile must not be answered with what
 * was read before (second authorization review #3).
 *
 * Guards:
 * - removed from the company while git answers → the same answer as a missing record;
 * - the place no longer read while git answers → the same answer;
 * - a linked record no longer read is left out, the file facts kept for the paths still shown;
 * - `detailNow` (the plugin screen's projection) never awaits: no file facts.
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
import { holdPoints } from '../helpers/hold'

const TS = '2026-12-13T00:00:00.000Z'
const FILE = '営業部/見積.md'
let conn: Database.Database
let source: CompanyDataSource
let engine: RecordEngine
let service: RecordService
let members: Set<string>
const hold = holdPoints<'existing'>()
const m = (userId: string): Member => ({ companyId: 'a', userId, role: userId === 'u-owner' ? 'owner' : 'member' })
const HUMAN = { kind: 'human' as const }

function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  members = new Set(['u-owner', 'u-alice', 'u-bob'])
  const roleOf = (_c: string, userId: string) => (!members.has(userId) ? null : userId === 'u-owner' ? 'owner' : 'member')
  const clock = { now: () => TS, nowMs: () => 0 }
  engine = createRecordEngine({
    companyData: source, transactions: sqliteTransactions(conn), clock,
    ids: { newId: () => 'x', newToken: () => Math.random().toString(16).slice(2).padEnd(16, '0') },
    files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
    managedFolders: () => [], isMember: (_c, userId) => members.has(userId), roleOf, notify: () => {},
  })
  service = createRecordService({
    companyData: source, clock, indexer: { schedule: async () => {} }, roleOf,
    recordFiles: { existing: hold.stopBefore('existing', async (_c: string, _r: unknown, paths: string[]) => new Map(paths.map(p => [p, 'file' as const]))) },
  })
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('a-root', 'a', '', 'company', ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a-root-r', 'a-root', 'everyone', NULL, 1, 1, ?)").run(TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('a-sales', 'a', '営業部', 'folder', ?)").run(TS)
  source.forCompany('a').records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(source.forCompany('a').records, TS)
})

/** A task alice asked of bob in 営業部, a file linked. */
const task = () => ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '見積を出す', folder: '営業部', fields: { assignee: 'u-bob' }, links: { files: [FILE] } })).record

/** The detail as bob asks for it, `meanwhile` done while git answers. */
async function bobReads(id: string, meanwhile: () => void) {
  const held = hold.held('existing')
  const pending = service.get(m('u-bob'), id)
  await held.arrived
  meanwhile()
  held.release()
  return pending
}

describe('access taken away while git answers is never answered (second authorization review #3)', () => {
  it('removed from the company meanwhile: the same answer as a missing record', async () => {
    const t = task()
    const r = await bobReads(t.id, () => { members.delete('u-bob') })
    expect(r).toMatchObject({ ok: false, body: { code: 'RECORD_NOT_FOUND' } })
    expect(JSON.stringify(r)).not.toContain('見積を出す')
  })

  it('the place no longer read meanwhile: the same answer', async () => {
    const t = task()
    const r = await bobReads(t.id, () => {
      // 営業部 now only for alice: bob no longer reads the task's place (he is still named on it).
      conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('s-1', 'a-sales', 'everyone', NULL, 0, 0, ?)").run(TS)
      conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('s-2', 'a-sales', 'user', 'u-alice', 1, 1, ?)").run(TS)
    })
    expect(r).toMatchObject({ ok: false, body: { code: 'RECORD_NOT_FOUND' } })
  })

  it('the records switch turned off, or the caller\'s credential gone meanwhile (Codex round 1): the same answer', async () => {
    const t = task()
    const off = await bobReads(t.id, () => { source.forCompany('a').records.setEnabled(false, 'u-owner', TS) })
    expect(off).toMatchObject({ ok: false, body: { code: 'RECORD_NOT_FOUND' } })
    source.forCompany('a').records.setEnabled(true, 'u-owner', TS)
    let signedIn = true
    const held = hold.held('existing')
    const pending = service.get(m('u-bob'), t.id, () => (signedIn ? m('u-bob') : null))
    await held.arrived
    signedIn = false
    held.release()
    expect(await pending).toMatchObject({ ok: false, body: { code: 'RECORD_NOT_FOUND' } })
  })

  it('still reading it: the answer carries the file facts looked up', async () => {
    const t = task()
    const r = ok(await bobReads(t.id, () => {}))
    expect(r.links.find(l => l.path === FILE)).toMatchObject({ path: FILE, broken: false })
  })

  it('detailNow (a plugin screen) reads in one stretch: no file facts, nothing awaited', () => {
    const t = task()
    const r = ok(service.detailNow(m('u-bob'), t.id))
    expect(r.links.find(l => l.path === FILE)).toEqual({ name: 'files', direction: 'out', path: FILE })
  })
})

describe('an action\'s answer after its follow-ups (Codex round 1)', () => {
  it('the member removed while the follow-ups ran: the write stands, the answer is the missing record (its effect kept apart)', async () => {
    const t = task()
    engine.useAfterAction(async () => { members.delete('u-bob') })
    const r = await engine.act(m('u-bob'), HUMAN, t.id, 'start', { expectedVersion: t.version })
    expect(r).toMatchObject({ ok: false, body: { code: 'RECORD_NOT_FOUND' }, effect: { state: 'done', ref: { kind: 'record', id: t.id } } })
    expect(JSON.stringify(r.ok ? r.value : r.body)).not.toContain('見積を出す')
    expect(source.forCompany('a').records.states([t.id])[0].version).toBe(t.version + 1)
  })
})

describe('the topics batch after its yields (Codex round 1)', () => {
  it('removed from the company between two records: no topic is answered', async () => {
    const a = task()
    const b = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '請求書を送る', folder: '営業部', fields: { assignee: 'u-bob' } })).record
    const pending = service.topics(m('u-bob'), { ids: [a.id, b.id] })
    await new Promise<void>(resolve => setImmediate(resolve))
    members.delete('u-bob')
    const r = ok(await pending)
    expect(r.topics).toEqual({ [a.id]: null, [b.id]: null })
  })
})
