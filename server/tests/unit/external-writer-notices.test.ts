/**
 * Whom a change from the outside system tells (services/record-engine/external-writer.ts `tellAbout`). The outside is
 * followed often (every edit made there arrives), so:
 * - a change the outside system made by itself notifies a person only when it makes them the one in charge
 *   (`assignee`) or the one to act next (`next_actor`); a new record tells the people it names;
 * - a write on someone's behalf tells whom the record names, as the engine's actions do;
 * - a change of the title or a link alone (no entry) still tells the apps to read again, and notifies no one; the same
 *   links in another order are no change.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createExternalRecordWriter } from '../../src/services/record-engine'

const TS = '2026-11-18T00:00:00.000Z'
const PEOPLE = ['u-owner', 'u-alice', 'u-bob', 'u-carol']
let conn: Database.Database
let source: CompanyDataSource
let n = 0
let told: string[][]
let signals: string[]

const writer = () => createExternalRecordWriter({
  companyData: source, transactions: sqliteTransactions(conn), clock: { now: () => TS, nowMs: () => Date.parse(TS) },
  ids: { newId: () => `id-${n++}`, newToken: () => (n++).toString(16).padStart(16, '0') },
  isMember: (_c: string, u: string) => PEOPLE.includes(u),
  roleOf: (_c: string, u: string) => (u === 'u-owner' ? 'owner' : PEOPLE.includes(u) ? 'member' : null),
  notify: (_c: string, to: string[]) => { told.push([...to].sort()) },
  recordChanged: (_c: string, id: string) => { signals.push(id) },
})

const RECEIPT = {
  plugin: 'x', pluginVersion: '1.0.0', fingerprint: 'f', mappingVersion: 1, connectionId: 'c', accountId: 'acc', object: 'deal',
  outsideId: '1', outsideModifiedAt: TS, operationId: null, kind: 'observed',
}
const apply = (recordId: string | null, fields: Record<string, string | null>, more: Record<string, unknown> = {}) => {
  const r = writer().apply('a', { recordId, type: 'task', folder: null, audience: null, title: '外の取引', fields, links: {}, action: 'x.import', source: 'x', receipt: RECEIPT, ...more } as never)
  if (!r.ok) throw new Error(r.reason)
  return r
}

beforeEach(() => {
  n = 0
  told = []
  signals = []
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('a-root', 'a', '', 'company', ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a-root-r', 'a-root', 'everyone', NULL, 1, 1, ?)").run(TS)
  const records = source.forCompany('a').records
  records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records, TS)
})

describe('a change the outside system made by itself', () => {
  it('a new record tells the people it names', () => {
    apply(null, { assignee: 'u-alice', next_actor: 'u-bob' })
    expect(told).toEqual([['u-alice', 'u-bob']])
  })

  it('another value changing tells no one; the apps still read it again', () => {
    const made = apply(null, { assignee: 'u-alice', next_actor: 'u-bob', waiting_on: '見積' })
    told = []
    signals = []
    const r = apply(made.recordId, { assignee: 'u-alice', next_actor: 'u-bob', waiting_on: '稟議' })
    expect(r.changed).toBe(true)
    expect(told).toEqual([])
    expect(signals).toEqual([made.recordId])
  })

  it('a new person in charge, or a new one to act next, is told; the one who stays is not', () => {
    const made = apply(null, { assignee: 'u-alice', next_actor: 'u-bob' })
    told = []
    apply(made.recordId, { assignee: 'u-carol', next_actor: 'u-bob' })
    apply(made.recordId, { assignee: 'u-carol', next_actor: 'u-alice' })
    expect(told).toEqual([['u-carol'], ['u-alice']])
  })
})

describe('a write on someone\'s behalf', () => {
  it('tells whom the record names, as the engine does', () => {
    const made = apply(null, { assignee: 'u-alice', next_actor: 'u-bob' })
    told = []
    apply(made.recordId, { assignee: 'u-alice', next_actor: 'u-bob', waiting_on: '稟議' }, { actor: { id: 'u-carol', kind: 'human', source: null, conversationId: null } })
    expect(told).toEqual([['u-alice', 'u-bob']])
  })
})

describe('the title or a link alone', () => {
  it('the same links of two kinds, given in another order than stored: nothing changed, no signal', () => {
    const other = apply(null, {}).recordId
    const meeting = writer().apply('a', { recordId: null, type: 'meeting', folder: null, audience: null, title: '外の会議', fields: {}, links: {}, action: 'x.import', source: 'x', receipt: RECEIPT } as never)
    if (!meeting.ok) throw new Error(meeting.reason)
    // `related` before `meeting`: the mapping's order; stored links come back by name (`meeting` first).
    const links = { related: [other], meeting: [meeting.recordId] }
    const made = apply(null, { assignee: 'u-alice' }, { links })
    const stored = source.forCompany('a').records.linksFrom([made.recordId]).map(l => l.name)
    expect(stored).toEqual(['meeting', 'related'])
    signals = []
    const again = apply(made.recordId, { assignee: 'u-alice' }, { links })
    expect(again).toMatchObject({ ok: true, changed: false })
    expect(signals).toEqual([])
  })

  it('changed outside: the apps read it again, no one is notified', () => {
    const made = apply(null, { assignee: 'u-alice' })
    told = []
    signals = []
    const r = writer().apply('a', { recordId: made.recordId, type: 'task', folder: null, audience: null, title: '外の取引（名前を変えた）', fields: { assignee: 'u-alice' }, links: {}, action: 'x.import', source: 'x', receipt: RECEIPT } as never)
    expect(r).toMatchObject({ ok: true, changed: false })
    expect(signals).toEqual([made.recordId])
    expect(told).toEqual([])
  })
})
