/**
 * What a site showed of a record's thing (`seen_on_site`) is of the number and the page the record has now, by whichever way
 * they change; a look taken back leaves nothing known, not what an earlier look saw. Two unlike businesses, by declaration alone.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createExternalRecordWriter, createRecordEngine, type RecordEngine } from '../../src/services/record-engine'
import { storeBusinessTypes } from '../../src/services/plugins/plugin-service-common'
import type { Member } from '../../src/services/access'
import { parseTypeFile } from '../../../shared/core/record-types'

const TS = '2026-12-25T00:00:00.000Z'
const CO = 'a'
const alice: Member = { companyId: CO, userId: 'u-alice', role: 'member' }
const PERSON = { kind: 'human' as const }
const AI = { kind: 'ai' as const, source: 'claude' }
const URL_OF = (n: number) => `https://work.example.jp/items/${n}`

const typeOf = (name: string, options: string) => {
  const r = parseTypeFile(name, `---
label: 見本
version: 1
storage: server
fields:
  title: { label: 件名, kind: text, source: file }
  no: { label: 番号, kind: text, source: server }
  url: { label: ページ, kind: text, source: server }
  memo: { label: メモ, kind: text, source: server }
  looked_at: { label: 見た日時, kind: datetime, source: server, on_create: refuse }
  there:
    label: 様子
    kind: choice
    source: server
    on_create: refuse
    options: [${options}]
    seen_on_site: { key: no, page: url, at: looked_at, action: looked, words: { ${options.split(', ').map(o => `${o}: [${o}と書いてある]`).join(', ')} }, state_heading: [状態], key_heading: [番号] }
states: [open]
actions:
  looked: { label: 見た, who: [anyone, ai], args: { there: choice, looked_at: datetime } }
  correct: { label: 直す, who: [anyone], args: { no: text, url: text, memo: text }, optional: [no, url, memo] }
---
`)
  if (!r.ok) throw new Error(r.errors.join('\n'))
  return r.definition
}

let source: CompanyDataSource
let engine: RecordEngine
let deps: Parameters<typeof createRecordEngine>[0]
const now = (id: string) => { const s = source.forCompany(CO).records.states([id])[0]; return { version: s.version, fields: JSON.parse(s.fields) as Record<string, unknown> } }
const known = (id: string) => { const { there, looked_at } = now(id).fields; return [there ?? null, looked_at ?? null] }
const act = async (id: string, action: string, args: Record<string, unknown>, by: typeof PERSON | typeof AI = PERSON) => {
  const r = await engine.act(alice, by, id, action, { expectedVersion: now(id).version, args })
  if (!r.ok) throw new Error(JSON.stringify(r.body))
}
const looked = (id: string, there: string, hour: number) => act(id, 'looked', { there, looked_at: `2026-12-25T0${hour}:00:00.000Z` }, AI)
const undo = (id: string, version: number) => engine.undo(alice, PERSON, id, { version, expectedVersion: now(id).version })
const made = (type: string) => {
  const r = engine.create(alice, PERSON, { type, title: '見本', fields: { no: 'N-1', url: URL_OF(1) } })
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value.record.id
}

beforeEach(() => {
  const conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('root', ?, '', 'company', ?)").run(CO, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('root-r', 'root', 'everyone', NULL, 1, 1, ?)").run(TS)
  let n = 0
  deps = {
    companyData: source, transactions: sqliteTransactions(conn), clock: { now: () => TS, nowMs: () => Date.parse(TS) },
    ids: { newId: () => 'x', newToken: () => String(++n).padStart(16, '0') },
    files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
    managedFolders: () => [], isMember: () => true, roleOf: () => 'member', notify: () => {}, timeZoneOf: () => 'Asia/Tokyo',
  }
  engine = createRecordEngine(deps)
  source.forCompany(CO).records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(source.forCompany(CO).records, TS)
  expect(storeBusinessTypes(source, CO, 'plugin-test', { request: typeOf('request', 'waiting, approved'), parcel: typeOf('parcel', 'moving, arrived') }, TS)).toEqual([])
})

describe.each([['request', 'waiting', 'approved'], ['parcel', 'moving', 'arrived']])('what a site showed of a %s', (type, first, second) => {
  it('is not known any more once a look is taken back, also where that look saw the same state again', async () => {
    const id = made(type)
    await looked(id, second, 1)
    await looked(id, second, 2)
    expect(source.forCompany(CO).records.ledger(id).at(-1)!.changes.map(c => c.field), 'the second look writes the time alone').toEqual(['looked_at'])
    expect((await undo(id, now(id).version)).ok).toBe(true)
    expect(known(id)).toEqual([null, null])
    // Nor does it go back to what an earlier look saw.
    await looked(id, first, 3)
    await looked(id, second, 4)
    expect((await undo(id, now(id).version)).ok).toBe(true)
    expect(known(id)).toEqual([null, null])
  })

  it('goes with the number and the page it was seen of; another field changes nothing of it', async () => {
    for (const change of [{ no: 'N-2' }, { url: URL_OF(2) }]) {
      const id = made(type)
      await looked(id, first, 1)
      await act(id, 'correct', { memo: '電話した' })
      expect(known(id)[0]).toBe(first)
      await act(id, 'correct', change)
      expect(known(id)).toEqual([null, null])
      // Taken back, the number is back and what was seen is not: the page may be another one by now.
      const corrected = now(id).version
      await act(id, 'correct', 'no' in change ? { url: URL_OF(3) } : { no: 'N-3' })
      expect((await undo(id, corrected)).ok).toBe(true)
      expect(known(id)).toEqual([null, null])
      expect(source.forCompany(CO).records.ledger(id).at(-1)!.changes.filter(c => c.before === c.after)).toEqual([])
    }
  })

  it('is not carried over to the number that comes back when it was seen of the other one', async () => {
    const id = made(type)
    await act(id, 'correct', { no: 'N-2' })
    const corrected = now(id).version
    await looked(id, second, 1)
    expect((await undo(id, corrected)).ok).toBe(true)
    expect(now(id).fields.no).toBe('N-1')
    expect(known(id)).toEqual([null, null])
  })

  it('does not stand in the way of taking back a corrected number, and goes with it', async () => {
    const id = made(type)
    await looked(id, first, 1)
    await act(id, 'correct', { no: 'N-2' })
    const corrected = now(id).version
    await looked(id, second, 2)
    expect((await undo(id, corrected)).ok).toBe(true)
    expect([now(id).fields.no, ...known(id)]).toEqual(['N-1', null, null])
    // Another field changed since still does.
    await act(id, 'correct', { no: 'N-3', memo: 'a' })
    const both = now(id).version
    await act(id, 'correct', { memo: 'b' })
    expect(await undo(id, both)).toMatchObject({ ok: false, body: { code: 'CHANGED_SINCE' } })
  })

  it('goes too when an outside system changes the number', async () => {
    const id = made(type)
    await looked(id, first, 1)
    const writer = createExternalRecordWriter({ ...deps, recordChanged: () => {} })
    const write = (fields: Record<string, string>) => writer.apply(CO, {
      recordId: id, type, folder: null, audience: null, title: '見本', fields, links: {}, action: 'x.import', source: 'x',
      receipt: { plugin: 'x', pluginVersion: '1.0.0', fingerprint: 'f', mappingVersion: 1, connectionId: 'c', accountId: 'acc', object: 'o', outsideId: '1', outsideModifiedAt: TS, operationId: null, kind: 'observed' },
    } as never)
    expect(write({ no: 'N-1', memo: '外のメモ' }).ok).toBe(true)
    expect(known(id)[0]).toBe(first)
    expect(write({ no: 'N-9' }).ok).toBe(true)
    expect(known(id)).toEqual([null, null])
  })
})
