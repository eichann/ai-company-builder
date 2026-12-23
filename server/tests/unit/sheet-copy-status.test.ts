/**
 * Unit Test: whether a record's newest version is in its plugin's company spreadsheet (services/sheet-copies.ts `statusOf`),
 * for the screen's 「係数表に未反映」 (owner decision 12/23 ①). The control records are the real SQLite tables.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import type { CompanyDataSource } from '../../src/ports/company-data'
import type { SheetCopyRow, SheetCopyState } from '../../src/ports/sheet-copies'
import { sheetShape, type PluginSheet } from '../../../shared/core/plugin-sheets-declaration'
import type { TypeDefinition } from '../../../shared/core/record-types'
import { createSheetCopyService } from '../../src/services/sheet-copies'
import type { SheetCells } from '../../src/ports/spreadsheet-cells'

const TS = '2026-12-23T00:00:00.000Z'
const CO = 'co-a'
const SHEET: PluginSheet = { label: '係数表', type: 'deal', fields: ['amount'] }
const DEF = { name: 'deal', label: '案件', storage: 'server', fields: { amount: { label: '金額', kind: 'number', source: 'server' } } } as unknown as TypeDefinition

let source: CompanyDataSource
let version: number | null
let everyone: boolean
let n = 0
// No call may leave for a status: every call of the cells fails the test.
const noCalls = new Proxy({}, { get: (_t, name) => () => { throw new Error(`a status made a call: ${String(name)}`) } }) as SheetCells
const deps = () => ({
  companyData: source,
  cells: noCalls,
  clock: { now: () => TS, nowMs: () => Date.parse(TS) },
  ids: { newId: () => crypto.randomUUID(), newToken: () => crypto.randomUUID() },
  actorReads: () => true,
  runNow: () => null,
  sheetsFor: (_co, type) => (type === 'deal' ? [{ pluginId: 'sales', name: 'forecast', sheet: SHEET, def: DEF, words: DEF }] : []),
  everyoneReads: () => everyone,
  recordNow: () => (version === null ? null : { type: 'deal', title: '架空商事', version, fields: {} }),
}) as Parameters<typeof createSheetCopyService>[0]
const service = () => createSheetCopyService(deps())
const status = () => service().statusOf(CO, 'sales', 'rec-1')
/** The sheets 「Nか所直しました」 names for the notice of `at` (services/sheet-copies.ts `writtenAt`). */
const named = (at: number, fields: readonly string[] = ['amount']) => service().writtenAt(CO, 'sales', 'rec-1', at, fields)

function approve() {
  expect(source.forCompany(CO).sheetCopies.insertDestination({
    id: 'dest-1', pluginId: 'sales', sheet: 'forecast', spreadsheetId: 'sheet-file-0000001', tabId: 7,
    shape: sheetShape(SHEET, DEF), audience: '{"groups":[]}', approvedBy: 'u-admin', approvedAt: TS,
  })).toBe(true)
}
/** The row `recordNow` makes, as a copy keeps it. */
const CELLS = JSON.stringify([{ text: 'rec-1' }, { text: '架空商事' }, { text: '' }])
function copied(state: SheetCopyState, recordVersion: number | null, reason: string | null = null, written: string | null = CELLS) {
  n++
  const row: SheetCopyRow = {
    id: `c-${n}`, destinationId: 'dest-1', recordId: 'rec-1', recordVersion, state, reason, cause: 'correct', actorKind: 'human', actorId: 'u-sato',
    runId: null, rowNumber: 1, written, createdAt: `2026-12-23T00:00:${String(n).padStart(2, '0')}.000Z`, settledAt: TS,
  }
  expect(source.forCompany(CO).sheetCopies.insertCopy(row)).toBe(true)
}

beforeEach(() => {
  const conn = new Database(':memory:')
  initDatabase(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'u-admin', TS, TS)
  source = sqliteCompanyData(conn)
  version = 3
  everyone = true
})

describe('where a record\'s copy stands in its plugin\'s spreadsheet', () => {
  it('nothing is said without an approved destination, of a record not everyone reads, or of a removed one', () => {
    expect(status()).toEqual([])
    approve()
    everyone = false
    expect(status()).toEqual([])
    everyone = true; version = null
    expect(status()).toEqual([])
  })

  it('an approved sheet with no copy yet (an import changed it) is behind; the newest version copied is copied', () => {
    approve()
    expect(status()).toEqual([{ label: '係数表', status: 'behind' }])
    copied('applied', 2)
    expect(status()).toEqual([{ label: '係数表', status: 'behind' }])
    copied('applied', 3)
    expect(status()).toEqual([{ label: '係数表', status: 'copied' }])
    // The record changed again without a copy (an import): behind once more.
    version = 4
    expect(status()).toEqual([{ label: '係数表', status: 'behind' }])
  })

  it('a copy that kept no cells (made before they were kept) says nothing of what the row reads: the newest one with cells does, else behind', () => {
    approve()
    copied('unchanged', 3, null, null)
    expect(status()).toEqual([{ label: '係数表', status: 'behind' }])
    // The row was written in the code; an edit of another field then found it "already right".
    version = 5
    copied('applied', 4, null, JSON.stringify([{ text: 'rec-1' }, { text: '架空商事' }, { text: 'high' }]))
    copied('unchanged', 5, null, null)
    expect(status()).toEqual([{ label: '係数表', status: 'behind' }])
    copied('applied', 4)
    copied('unchanged', 5, null, null)
    expect(status()).toEqual([{ label: '係数表', status: 'copied' }])
    copied('unchanged', 5, 'cleared', null)
    copied('unchanged', 5, null, null)
    expect(status()).toEqual([{ label: '係数表', status: 'behind' }])
  })

  it('a refused or failed copy after an older one stays behind; an emptied row is not a copy', () => {
    approve()
    copied('applied', 2)
    copied('refused', 3, 'audience-outside')
    expect(status()).toEqual([{ label: '係数表', status: 'behind' }])
    copied('applied', 3, 'cleared')
    expect(status()).toEqual([{ label: '係数表', status: 'behind' }])
  })

  it('a copy being made, or one whose answer was lost, says so', () => {
    approve()
    copied('pending', null)
    expect(status()).toEqual([{ label: '係数表', status: 'on-its-way' }])
    source.forCompany(CO).sheetCopies.moveCopy(`c-${n}`, 'pending', { state: 'unknown' })
    expect(status()).toEqual([{ label: '係数表', status: 'unsure' }])
  })
})

describe('which spreadsheets an AI change\'s notice names (「3か所直しました（顧客の台帳・係数表）」)', () => {
  it('a sheet whose copy of this version is still being made, was lost, refused or emptied the row is not named', () => {
    approve()
    expect(named(3)).toEqual([])
    copied('pending', null)
    expect(named(3)).toEqual([])
    source.forCompany(CO).sheetCopies.moveCopy(`c-${n}`, 'pending', { state: 'unknown' })
    expect(named(3)).toEqual([])
    copied('refused', 3, 'audience-outside')
    expect(named(3)).toEqual([])
    copied('applied', 3, 'cleared')
    expect(named(3)).toEqual([])
  })

  it('only a copy of this very version names the sheet: not an older one, nor a later person\'s change', () => {
    approve()
    copied('applied', 2)
    expect(named(3)).toEqual([])
    copied('unchanged', 4)
    expect(named(3)).toEqual([])
    expect(named(4)).toEqual(['係数表'])
    copied('applied', 3)
    expect(named(3)).toEqual(['係数表'])
  })

  it('a change of a field the sheet does not carry names no sheet, even with a copy of that version that found the row right', () => {
    approve()
    copied('unchanged', 3)
    expect(named(3, ['next_step'])).toEqual([])
    expect(named(3, ['next_step', 'amount'])).toEqual(['係数表'])
  })

  it('a row emptied and later shown again does not count by the copy it held before', () => {
    approve()
    copied('applied', 3)
    copied('applied', 3, 'cleared')
    copied('applied', 4)
    expect(named(3)).toEqual([])
    expect(named(4)).toEqual(['係数表'])
  })

  it('one list asks whether every member reads the record once per record and version', () => {
    approve()
    copied('applied', 3)
    let asked = 0
    const s = createSheetCopyService({ ...deps(), everyoneReads: () => { asked++; return true } })
    const memo = new Map<string, boolean>()
    expect(s.writtenAt(CO, 'sales', 'rec-1', 3, ['amount'], memo)).toEqual(['係数表'])
    expect(s.writtenAt(CO, 'sales', 'rec-1', 3, ['amount'], memo)).toEqual(['係数表'])
    expect(asked).toBe(1)
  })

  it('nothing is named of a record not every member reads, or one removed', () => {
    approve()
    copied('applied', 3)
    expect(named(3)).toEqual(['係数表'])
    everyone = false
    expect(named(3)).toEqual([])
    everyone = true; version = null
    expect(named(3)).toEqual([])
  })
})
