/**
 * 「承認を追いかける」 (shared/core/chase.ts) on the real schema and engine.
 *
 * Guards (each mutation-checked: remove it → a test here fails):
 * - the row is its owner's alone, and no share, service move or direct write widens it;
 * - which application it is is written once, only by the person, never by an AI or through `act`;
 * - the same application again finds its row; another account's same number is another row;
 * - an address that carries a credential is never kept;
 * - an app of any age is offered no button for it.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createRecordEngine, createServiceRecordWriter, type RecordEngine, type RecordEngineDeps } from '../../src/services/record-engine'
import type { Member } from '../../src/services/access'
import { coreTypeOf } from '../../../shared/core/core-type-extension'
import { isSystemOnly } from '../../../shared/core/record-types'
import { CHASE_FIELDS, isKeepableAddress } from '../../../shared/core/chase'

const TS = '2026-11-01T00:00:00.000Z'
const HUMAN = { kind: 'human' as const }
const AI = { kind: 'ai' as const, source: 'claude-code' }
const m = (userId: string): Member => ({ companyId: 'a', userId, role: userId === 'u-owner' ? 'owner' : 'member' })
const APP = { title: '経費の申請 R-1042', number: 'R-1042', page: 'https://flow.example.com/requests', reading: 'expense-watch', same: '2026/11/02' }

let conn: Database.Database
let source: CompanyDataSource
let engine: RecordEngine
let writer: ReturnType<typeof createServiceRecordWriter>

function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
const code = (r: { ok: boolean; body?: unknown }) => (r.ok ? 'ok' : (r.body as { code?: string }).code)
const fieldsOf = (id: string) => JSON.parse(source.forCompany('a').records.states([id])[0].fields) as Record<string, unknown>
const rowOf = (id: string) => source.forCompany('a').records.byIds([id])[0]
const chase = (who = 'u-alice', body: unknown = APP) => engine.chase(m(who), HUMAN, body)
const made = () => ok(chase()).record.id

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('root', 'a', '', 'company', ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('r', 'root', 'everyone', NULL, 1, 1, ?)").run(TS)
  for (const u of ['u-owner', 'u-alice', 'u-bob']) {
    conn.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`a-${u}`, u, 'a', u === 'u-owner' ? 'owner' : 'member', TS, TS)
  }
  conn.prepare("INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES ('d', 'a', '営業', '営業', ?, ?)").run(TS, TS)
  source.forCompany('a').records.setEnabled(true, TS, 'u-owner')
  ensureCoreTypes(source.forCompany('a').records, TS)
  let n = 0
  const deps: RecordEngineDeps = {
    companyData: source, transactions: sqliteTransactions(conn),
    clock: { now: () => TS, nowMs: () => Date.parse(TS) },
    ids: { newId: () => `id-${++n}`, newToken: () => `${String(++n).padStart(4, '0')}abcdefabcdefabcdef` },
    files: { exists: () => false, read: () => null, appendHistoryLine: async () => {} } as unknown as RecordEngineDeps['files'],
    notify: () => {},
    roleOf: (_c, userId) => (userId === 'u-owner' ? 'owner' : ['u-alice', 'u-bob'].includes(userId) ? 'member' : null),
    isMember: (_c, userId) => ['u-owner', 'u-alice', 'u-bob'].includes(userId),
    managedFolders: () => [],
  } as RecordEngineDeps
  engine = createRecordEngine(deps)
  writer = createServiceRecordWriter(deps)
})

describe('承認を追いかける', () => {
  it('makes one owner-only やること with the application and the state waiting', () => {
    const id = made()
    expect(rowOf(id)).toMatchObject({ type: 'task', personalOwner: 'u-alice', folder: null, members: null })
    expect(fieldsOf(id)).toMatchObject({ assignee: 'u-alice', chase_number: 'R-1042', chase_page: APP.page, chase_reading: 'expense-watch', chase_same: '2026/11/02', chase_state: 'waiting', chase_seen_at: TS })
    expect(source.forCompany('a').records.ledger(id).map(e => [e.action, e.actorKind])).toEqual([['create', 'human'], ['chase', 'human']])
  })

  it('finds the same row for the same application, and makes another for another account’s same number', () => {
    const id = made()
    const again = ok(chase())
    expect([again.record.id, again.reused]).toEqual([id, true])
    expect(source.forCompany('a').records.ledger(id)).toHaveLength(2)
    expect(ok(chase('u-alice', { ...APP, same: '2026/10/30' })).record.id).not.toBe(id)
    expect(ok(chase('u-bob')).record.id).not.toBe(id)
  })

  it('never writes over which application a row is', () => {
    const id = made()
    expect(code(chase('u-alice', { ...APP, reading: 'other-watch' }))).toBe('CHASE_DIFFERS')
    expect(code(chase('u-alice', { ...APP, page: 'https://flow.example.com/other' }))).toBe('CHASE_DIFFERS')
    const records = source.forCompany('a').records
    for (const name of ['chase_number', 'chase_page', 'chase_reading', 'chase_same']) {
      const fields = JSON.stringify({ ...fieldsOf(id), [name]: 'changed' })
      expect(() => records.writeState({ recordId: id, state: 'todo', fields, version: 3, updatedAt: TS }, 2), name).toThrow(/written once/)
      expect(() => records.writeState({ recordId: id, state: 'todo', fields: JSON.stringify({ ...fieldsOf(id), [name]: null }), version: 3, updatedAt: TS }, 2), name).toThrow(/written once|chase/)
    }
  })

  it('is the person’s press alone: not an AI’s, not a create’s, not an action', async () => {
    expect(code(engine.chase(m('u-alice'), AI, APP))).toBe('NOT_ALLOWED')
    for (const actor of [HUMAN, AI]) {
      for (const name of CHASE_FIELDS) {
        const value = name === 'chase_state' ? 'done' : name === 'chase_seen_at' ? TS : 'https://flow.example.com/r'
        for (const where of [{ personal: true }, { personal: false, folder: '営業' }]) {
          expect(code(engine.create(m('u-alice'), actor, { type: 'task', title: 't', ...where, fields: { [name]: value } })), name).toBe('CHASE_NOT_BY_CREATE')
        }
      }
    }
    const id = made()
    for (const actor of [HUMAN, AI]) expect(code(await engine.act(m('u-alice'), actor, id, 'chase', { expectedVersion: 2 }))).toBe('NOT_ALLOWED')
    const action = coreTypeOf('task')!.actions.chase
    expect([isSystemOnly(action.who), action.label]).toEqual([true, '承認を追いかける'])
  })

  it('is not taken back by an undo', () => {
    const id = made()
    expect(code(engine.undo(m('u-alice'), HUMAN, id, { version: 2, expectedVersion: 2 }))).toBe('NOT_UNDOABLE')
  })

  it('is read by its owner alone, and is not shared', () => {
    const id = made()
    for (const who of ['u-bob', 'u-owner']) expect(code(engine.share(m(who), HUMAN, id, { folder: '営業', expectedVersion: 2 }))).not.toBe('ok')
    expect(code(engine.share(m('u-alice'), HUMAN, id, { folder: '営業', expectedVersion: 2 }))).toBe('CHASED')
    expect(code(engine.share(m('u-alice'), HUMAN, id, { place: 'company', expectedVersion: 2 }))).toBe('CHASED')
    expect(rowOf(id)).toMatchObject({ personalOwner: 'u-alice', folder: null })
  })

  it('stays where it is when a service would show it in a department, and the database refuses any other move', async () => {
    const id = made()
    ok(await engine.act(m('u-alice'), HUMAN, id, 'start', { expectedVersion: 2 }))
    expect(writer.transition('a', { recordId: id, action: 'note', to: null, expectedVersion: 3, note: 'x', showIn: { folder: '営業' }, actor: { id: 'u-alice', kind: 'human', source: null } } as never).ok).toBe(true)
    expect(rowOf(id).personalOwner).toBe('u-alice')
    const records = source.forCompany('a').records
    expect(() => records.setPlace(id, { folder: '営業', personalOwner: null }, TS)).toThrow(/owner/)
    expect(() => records.setPlace(id, { folder: null, personalOwner: 'u-bob' }, TS)).toThrow(/owner/)
  })

  it('is never kept on a task others read, however it is written', () => {
    const shared = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: 't', personal: false, folder: '営業', fields: {} })).record.id
    const records = source.forCompany('a').records
    const fields = JSON.stringify({ ...fieldsOf(shared), chase_number: 'R-1' })
    expect(() => records.writeState({ recordId: shared, state: 'todo', fields, version: 2, updatedAt: TS }, 1)).toThrow(/owner-only/)
  })

  it('keeps no address with a credential in it', () => {
    for (const page of [
      'http://flow.example.com/r', 'https://user:pw@flow.example.com/r', 'https://flow.example.com:8443/r', 'https://flow.example.com/r#/x',
      'https://flow.example.com/r?session_id=1', 'https://flow.example.com/r?access_token=1', 'https://flow.example.com/r;jsessionid=A1',
      'https://flow.example.com/r?k=Zm9vYmFyQmF6MTIzNDU2Nzg5MGFiY2RlZg12',
    ]) expect(isKeepableAddress(page), page).toBe(false)
    for (const page of ['https://flow.example.com/r?id=1042&view=all', 'https://flow.example.com/r/3f2a9c1e-7b40-4d52-9a6e-0c1d2e3f4a5b?doc=3f2a9c1e-7b40-4d52-9a6e-0c1d2e3f4a5b']) expect(isKeepableAddress(page), page).toBe(true)
    expect(code(chase('u-alice', { ...APP, page: 'https://flow.example.com/r?token=1' }))).toBe('BAD_CHASE')
  })
})
