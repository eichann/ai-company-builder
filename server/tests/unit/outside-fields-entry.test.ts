/**
 * The entry rule on the record engine's roads (design 「確かめて1回押す」 §0, owner 2026-12-23): a field, title or link
 * whose truth is a connected service (the engine's `outsideOwned`) is never changed in ACB alone — not by a person's
 * action, an undo, a link change or a service's move. Nothing is written when refused (the version stays), the refusal
 * says where to change it, and what ACB owns is changed as before.
 *
 * Guards (each fails without its check):
 * - act: a writable field → OUTSIDE_FIELD_WRITE_THERE; the title (read-only) → OUTSIDE_FIELD_READ_ONLY;
 * - undo: taking back an earlier change of an owned field is refused (the same undo passes when nothing is owned);
 * - recordLink: a link the service fills is refused;
 * - the service writer's transition: an owned field is not moved.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createRecordEngine, createServiceRecordWriter, type RecordEngine, type ServiceRecordWriter } from '../../src/services/record-engine'
import type { Member } from '../../src/services/access'
import type { OutsideOwned } from '../../../shared/core/outside-fields'

const TS = '2026-12-23T00:00:00.000Z'
const PEOPLE = ['u-owner', 'u-alice', 'u-bob']
const HUMAN = { kind: 'human' as const }
let conn: Database.Database
let source: CompanyDataSource
let engine: RecordEngine
let writer: ServiceRecordWriter
/** The record ids the connected service owns now, and what of them. */
let owned: Map<string, OutsideOwned>
const m = (userId: string): Member => ({ companyId: 'a', userId, role: userId === 'u-owner' ? 'owner' : 'member' })
const OWN: Omit<OutsideOwned, 'fields'> & { fields: OutsideOwned['fields'] } = {
  pluginId: 'sales', service: 'つなぎ先', update: 'update_deal',
  fields: { due: 'writable', waiting_on: 'writable', title: 'read-only' }, links: ['bundle'],
}

function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
const versionOf = (id: string) => source.forCompany('a').records.states([id])[0].version
const refusal = (r: { ok: boolean; body?: unknown }) => (r.ok ? null : r.body as { code: string; error: string; fields?: string[] })

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  owned = new Map()
  const shared = {
    companyData: source,
    transactions: sqliteTransactions(conn),
    clock: { now: () => TS, nowMs: () => Date.parse(TS) },
    ids: { newId: () => crypto.randomUUID(), newToken: () => crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '') },
  }
  const isMember = (_c: string, userId: string) => PEOPLE.includes(userId)
  const roleOf = (_c: string, userId: string) => (userId === 'u-owner' ? 'owner' as const : PEOPLE.includes(userId) ? 'member' as const : null)
  const outsideOwned = (_c: string, recordId: string) => owned.get(recordId) ?? null
  engine = createRecordEngine({
    ...shared, files: { appendHistoryLine: async () => true, fileAtCommit: async () => true }, managedFolders: () => [], isMember, roleOf, notify: () => {}, outsideOwned,
  })
  writer = createServiceRecordWriter({ ...shared, isMember, roleOf, notify: () => {}, outsideOwned })
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('a-root', 'a', '', 'company', ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a-root-r', 'a-root', 'everyone', NULL, 1, 1, ?)").run(TS)
  source.forCompany('a').records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(source.forCompany('a').records, TS)
})

/** A task alice asked for and does herself, owned by the service from now on (or not). */
function task(own = true) {
  const t = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '見積を出す', place: 'company', fields: { assignee: 'u-alice' } })).record
  if (own) owned.set(t.id, OWN)
  return t
}

describe('a field the connected service owns is never changed in ACB alone', () => {
  it('a writable field: refused with where to save it; nothing written', async () => {
    const t = task()
    const v = versionOf(t.id)
    const r = await engine.act(m('u-alice'), HUMAN, t.id, 'set_due', { expectedVersion: v, args: { due: '2026-12-30' } })
    expect(refusal(r)).toMatchObject({ code: 'OUTSIDE_FIELD_WRITE_THERE', fields: ['due'] })
    expect(refusal(r)?.error).toContain('［つなぎ先に保存］')
    expect(versionOf(t.id)).toBe(v)
  })

  it('the title the service fills: refused as changed there only', async () => {
    const t = task()
    const r = await engine.act(m('u-alice'), HUMAN, t.id, 'retitle', { expectedVersion: versionOf(t.id), args: { title: '別の件名' } })
    expect(refusal(r)).toMatchObject({ code: 'OUTSIDE_FIELD_READ_ONLY', fields: ['title'] })
    expect(refusal(r)?.error).toContain('つなぎ先で直してください')
  })

  it('what ACB owns changes as before', async () => {
    const t = task()
    ok(await engine.act(m('u-alice'), HUMAN, t.id, 'set_tags', { expectedVersion: versionOf(t.id), args: { tags: ['確かめる'] } }))
  })

  it('an undo that would put an owned field back is refused; the same undo passes when nothing is owned', async () => {
    const t = task(false)
    const done = ok(await engine.act(m('u-alice'), HUMAN, t.id, 'set_due', { expectedVersion: versionOf(t.id), args: { due: '2026-12-30' } }))
    owned.set(t.id, OWN)
    const body = { version: done.entry!.version, expectedVersion: versionOf(t.id) }
    expect(refusal(engine.undo(m('u-alice'), HUMAN, t.id, body))).toMatchObject({ code: 'OUTSIDE_FIELD_WRITE_THERE' })
    owned.delete(t.id)
    ok(engine.undo(m('u-alice'), HUMAN, t.id, body))
  })

  it('a link the service fills is not changed by hand', () => {
    const t = task()
    const project = ok(engine.create(m('u-alice'), HUMAN, { type: 'project', title: '新製品', place: 'company', fields: { owner: 'u-alice' } })).record
    const r = engine.recordLink(m('u-alice'), HUMAN, t.id, 'link', { link: 'bundle', target: project.id, expectedVersion: versionOf(t.id) })
    expect(refusal(r)).toMatchObject({ code: 'OUTSIDE_FIELD_READ_ONLY' })
  })

  it('while the connection\'s setting cannot be read: the import\'s fields are refused with who to ask, ACB\'s own stay free', async () => {
    const t = task(false)
    owned.set(t.id, { ...OWN, update: null, fields: { due: 'read-only' }, links: [], unreadable: true })
    const r = await engine.act(m('u-alice'), HUMAN, t.id, 'set_due', { expectedVersion: versionOf(t.id), args: { due: '2026-12-30' } })
    expect(refusal(r)).toMatchObject({ code: 'OUTSIDE_FIELD_SETTING_UNREADABLE', fields: ['due'] })
    expect(refusal(r)?.error).toContain('管理者に相談してください')
    ok(await engine.act(m('u-alice'), HUMAN, t.id, 'set_tags', { expectedVersion: versionOf(t.id), args: { tags: ['確かめる'] } }))
  })

  it('a service never moves an owned field either', async () => {
    const t = task(false)
    ok(await engine.act(m('u-alice'), HUMAN, t.id, 'wait', { expectedVersion: versionOf(t.id), args: { waiting_on: '先方', wait_until: '2026-12-25' } }))
    owned.set(t.id, OWN)
    const r = writer.transition('a', { recordId: t.id, action: 'wait_over', expectedVersion: versionOf(t.id), to: 'preparing', fields: { waiting_on: '別の人' }, actor: { id: 'acb:clock', kind: 'external', source: 'ACB' }, quiet: true })
    expect(r).toMatchObject({ ok: false, reason: 'not-service-owned' })
  })
})
