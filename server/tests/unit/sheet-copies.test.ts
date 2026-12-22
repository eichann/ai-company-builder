/**
 * Unit Test: copying a record into ACB's own tab of a company spreadsheet (services/sheet-copies.ts; design
 * 「係数表のセルを書く op」 12/22 §9, owner decisions 12/23). The control records are the real SQLite tables; the
 * spreadsheet is a fake tab keyed by its own id.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import type { CompanyDataSource } from '../../src/ports/company-data'
import type { SheetCallFailure, SheetCells, SheetValue } from '../../src/ports/sheet-cells'
import type { FileAudienceVerdict } from '../../../shared/core/google-relay'
import { sheetColumns, sheetShape, type PluginSheet, type SheetCell } from '../../../shared/core/plugin-sheets-declaration'
import type { TypeDefinition } from '../../../shared/core/record-types'
import { createSheetCopyService, type SheetCopyDeps, type SheetCopyService } from '../../src/services/sheet-copies'

const TS = '2026-12-23T00:00:00.000Z'
const CO = 'co-a'
const FILE = 'sheet-file-0000001'
const TAB = 777
const SHEET: PluginSheet = { label: '係数表', type: 'deal', fields: ['confidence', 'amount'] }
const DEF = {
  name: 'deal', label: '案件', storage: 'server',
  fields: {
    confidence: { label: '確度', kind: 'choice', source: 'server', options: ['A', 'B', 'C'] },
    amount: { label: '金額', kind: 'number', source: 'server' },
  },
} as unknown as TypeDefinition
const HEADER = sheetColumns(SHEET, DEF)

let conn: Database.Database
let source: CompanyDataSource
let tab: { rows: SheetValue[][] } | null
let verdict: FileAudienceVerdict
let calls: { audience: number; read: number; write: number }
let written: Array<Array<{ at: number | 'append'; cells: readonly SheetCell[] }>>
let writeAnswer: { ok: true } | SheetCallFailure
let duringWrite: (() => void) | null
let record: { type: string; title: string; version: number; fields: Record<string, unknown> } | null
let everyone: boolean
let actorReads: boolean
let callers: Array<{ userId: string; ai: boolean }>
let seenGroups: Array<readonly string[]>
let service: SheetCopyService

const value = (c: SheetCell): SheetValue => ('number' in c ? c.number : c.text)

function fakeCells(): SheetCells {
  return {
    async audience(c, _id, approvedGroups) { calls.audience++; callers.push({ userId: c.userId, ai: c.ai }); seenGroups.push(approvedGroups); return { ok: true, verdict, groups: [] } },
    async readTab() { calls.read++; return { ok: true, rows: tab ? tab.rows.map(r => [...r]) : null } },
    async write(_c, _id, tabId, rows, beforeSend) {
      expect(tabId).toBe(TAB)
      duringWrite?.()
      if (!beforeSend()) return { ok: false, kind: 'not-sent', reason: 'call-not-allowed' }
      calls.write++
      written.push(rows)
      if (writeAnswer.ok && tab) {
        for (const r of rows) {
          const cells = r.cells.map(value)
          if (r.at === 'append') tab.rows.push(cells)
          else { while (tab.rows.length <= r.at) tab.rows.push([]); tab.rows[r.at] = cells }
        }
      }
      return writeAnswer
    },
  }
}

function approve(extra: Partial<{ shape: string; groups: string[] }> = {}) {
  const ok = source.forCompany(CO).sheetCopies.insertDestination({
    id: `dest-${Math.random().toString(36).slice(2)}`, pluginId: 'sales', sheet: 'forecast', spreadsheetId: FILE, tabId: TAB,
    shape: extra.shape ?? sheetShape(SHEET, DEF), audience: JSON.stringify({ groups: extra.groups ?? [] }), approvedBy: 'u-admin', approvedAt: TS,
  })
  expect(ok).toBe(true)
  return source.forCompany(CO).sheetCopies.liveDestination('sales', 'forecast')!
}

const HUMAN = { kind: 'human' as const, userId: 'u-sato' }
const copy = (actor: { kind: 'human' | 'ai'; userId: string } = HUMAN) => service.copyRecord({ companyId: CO, recordId: 'rec-1', actor, cause: 'correct' })

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'u-admin', TS, TS)
  source = sqliteCompanyData(conn)
  tab = { rows: [] }
  verdict = 'company'
  calls = { audience: 0, read: 0, write: 0 }
  written = []
  writeAnswer = { ok: true }
  duringWrite = null
  record = { type: 'deal', title: '架空商事の研修', version: 3, fields: { confidence: 'B', amount: 1200000 } }
  everyone = true
  actorReads = true
  callers = []
  seenGroups = []
  const deps: SheetCopyDeps = {
    companyData: source,
    cells: fakeCells(),
    clock: { now: () => TS, nowMs: () => Date.parse(TS) },
    ids: { newId: () => crypto.randomUUID(), newToken: () => crypto.randomUUID() },
    sheetsFor: (_co, type) => (type === 'deal' ? [{ pluginId: 'sales', name: 'forecast', sheet: SHEET, def: DEF }] : []),
    recordNow: () => (record ? { ...record, fields: { ...record.fields } } : null),
    everyoneReads: () => everyone,
    actorReads: () => actorReads,
  }
  service = createSheetCopyService(deps)
})

const copies = () => source.forCompany(CO).sheetCopies.copiesOf('rec-1', 50)

describe('copying a record into ACB\'s own tab', () => {
  it('nothing happens without an approved destination: no call leaves, no control record', async () => {
    expect(await copy()).toEqual([])
    expect(calls).toEqual({ audience: 0, read: 0, write: 0 })
    expect(copies()).toEqual([])
  })

  it('a fresh tab gets ACB\'s header row and the record\'s row, in one write of plain values', async () => {
    approve()
    expect(await copy()).toEqual([{ pluginId: 'sales', sheet: 'forecast', state: 'applied', reason: null }])
    expect(written).toHaveLength(1)
    expect(written[0].map(r => r.at)).toEqual([0, 'append'])
    expect(tab!.rows).toEqual([HEADER, ['rec-1', '架空商事の研修', 'B', 1200000]])
    const [c] = copies()
    expect(c).toMatchObject({ state: 'applied', recordVersion: 3, cause: 'correct', actorKind: 'human', actorId: 'u-sato' })
  })

  it('the record\'s row is found by its id and rewritten with the values now (no value is taken from the caller)', async () => {
    approve()
    tab!.rows = [HEADER, ['rec-9', '他の案件', 'A', 5], ['rec-1', '架空商事の研修', 'C', 1]]
    record!.fields = { confidence: 'A', amount: 900000 }
    await copy()
    expect(written[0]).toEqual([{ at: 2, cells: [{ text: 'rec-1' }, { text: '架空商事の研修' }, { text: 'A' }, { number: 900000 }] }])
    expect(tab!.rows[1]).toEqual(['rec-9', '他の案件', 'A', 5])
  })

  it('a removed value empties its cell', async () => {
    approve()
    tab!.rows = [HEADER, ['rec-1', '架空商事の研修', 'B', 1200000]]
    record!.fields = { confidence: 'B' }
    await copy()
    expect(tab!.rows[1]).toEqual(['rec-1', '架空商事の研修', 'B', ''])
  })

  it('the same values are not written again (unchanged)', async () => {
    approve()
    tab!.rows = [HEADER, ['rec-1', '架空商事の研修', 'B', 1200000]]
    expect((await copy())[0].state).toBe('unchanged')
    expect(calls.write).toBe(0)
  })

  it('a record not every member reads is never copied: nothing is read outside', async () => {
    approve()
    everyone = false
    expect((await copy())[0]).toMatchObject({ state: 'refused', reason: 'narrow-record' })
    expect(calls).toEqual({ audience: 0, read: 0, write: 0 })
  })

  it('a record made narrow during the outside reads is not written (asked again right before the send)', async () => {
    approve()
    duringWrite = () => { everyone = false }
    expect((await copy())[0]).toMatchObject({ state: 'refused', reason: 'narrow-record' })
    expect(calls.write).toBe(0)
    expect(copies()[0].state).toBe('refused')
  })

  it('a record changed right before the send is not written with the older values', async () => {
    approve()
    duringWrite = () => { record!.version = 4 }
    expect((await copy())[0]).toMatchObject({ state: 'refused', reason: 'changed-before-send' })
    expect(calls.write).toBe(0)
  })

  it('an actor who no longer reads the record writes nothing', async () => {
    approve()
    actorReads = false
    expect((await copy())[0].reason).toBe('not-readable')
    expect(calls.audience).toBe(0)
  })

  it('an AI\'s copy is made as its run\'s owner and says it is an AI\'s (the cells then ask its stop); a refusal there is kept', async () => {
    approve()
    writeAnswer = { ok: false, kind: 'not-sent', reason: 'ai-stopped' }
    expect((await copy({ kind: 'ai', userId: 'u-sato' }))[0]).toMatchObject({ state: 'refused', reason: 'ai-stopped' })
    expect(callers).toEqual([{ userId: 'u-sato', ai: true }])
    expect(copies()[0]).toMatchObject({ actorKind: 'ai', state: 'refused' })
    writeAnswer = { ok: true }
    await copy()
    expect(callers[1]).toEqual({ userId: 'u-sato', ai: false })
  })

  it('an approval for another shape of the declaration lapses: refused, nothing read', async () => {
    approve({ shape: '{"type":"deal","fields":[]}' })
    expect((await copy())[0]).toMatchObject({ state: 'refused', reason: 'shape-changed' })
    expect(calls.audience).toBe(0)
  })

  for (const [v, reason] of [['outside', 'audience-outside'], ['link', 'audience-link'], ['new-group', 'audience-new-group'], ['unknown', 'audience-unknown']] as const) {
    it(`a file whose openers are ${v} is not written and the approval ends with the reason`, async () => {
      const d = approve()
      verdict = v
      expect((await copy())[0]).toMatchObject({ state: 'refused', reason })
      expect(calls.read + calls.write).toBe(0)
      expect(source.forCompany(CO).sheetCopies.destination(d.id)).toMatchObject({ endReason: reason, endedBy: 'acb' })
      expect(source.forCompany(CO).sheetCopies.liveDestination('sales', 'forecast')).toBeNull()
    })
  }

  it('the groups the admin saw are what the file\'s openers are judged against', async () => {
    approve({ groups: ['sales@div.example'] })
    await copy()
    expect(seenGroups).toEqual([['sales@div.example']])
  })

  it('a tab whose header is not ACB\'s is not written (someone changed it, or it is not ACB\'s tab)', async () => {
    const d = approve()
    tab!.rows = [['案件名', '確度'], ['x', 'A']]
    expect((await copy())[0]).toMatchObject({ state: 'refused', reason: 'tab-changed' })
    expect(calls.write).toBe(0)
    expect(source.forCompany(CO).sheetCopies.destination(d.id)?.endReason).toBe('tab-changed')
  })

  it('a tab with rows but no header is not taken as fresh', async () => {
    approve()
    tab!.rows = [[], ['rec-1', 'x', 'A', 1]]
    expect((await copy())[0].reason).toBe('tab-changed')
  })

  it('a tab that is gone is not written and ends the approval', async () => {
    approve()
    tab = null
    expect((await copy())[0]).toMatchObject({ state: 'refused', reason: 'tab-gone' })
  })

  it('two rows of one record: refused, nothing written', async () => {
    approve()
    tab!.rows = [HEADER, ['rec-1', 'a', 'A', 1], ['rec-1', 'b', 'B', 2]]
    expect((await copy())[0]).toMatchObject({ state: 'refused', reason: 'two-rows' })
    expect(calls.write).toBe(0)
  })

  it('a lost answer stays unknown and blocks the next copy of that record (never re-sent)', async () => {
    approve()
    writeAnswer = { ok: false, kind: 'unknown', reason: 'timeout' }
    expect((await copy())[0].state).toBe('unknown')
    writeAnswer = { ok: true }
    expect((await copy())[0]).toMatchObject({ state: 'refused', reason: 'waiting-check' })
    expect(calls.write).toBe(1)
    expect(copies().map(c => c.state)).toEqual(['unknown'])
  })

  it('a refused or failed write leaves no open copy (the next one may go)', async () => {
    approve()
    writeAnswer = { ok: false, kind: 'refused', reason: 'PERMISSION_DENIED' }
    expect((await copy())[0]).toMatchObject({ state: 'failed', reason: 'PERMISSION_DENIED' })
    writeAnswer = { ok: true }
    expect((await copy())[0].state).toBe('applied')
  })

  it('a copy left sending by a stop of the server becomes unknown, not re-sent', async () => {
    const d = approve()
    source.forCompany(CO).sheetCopies.insertCopy({
      id: 'c-left', destinationId: d.id, recordId: 'rec-1', recordVersion: 2, state: 'sending', reason: null, cause: 'correct',
      actorKind: 'human', actorId: 'u-sato', runId: null, rowNumber: 1, written: '[]', createdAt: TS, settledAt: null,
    })
    expect((await copy())[0]).toMatchObject({ state: 'refused', reason: 'waiting-check' })
    expect(calls.write).toBe(0)
    expect(copies().find(c => c.id === 'c-left')?.state).toBe('unknown')
  })

  it('two copies into one destination at once run one after the other (one header, one row)', async () => {
    approve()
    const [a, b] = await Promise.all([copy(), copy()])
    expect([a[0].state, b[0].state].sort()).toEqual(['applied', 'unchanged'])
    expect(tab!.rows).toEqual([HEADER, ['rec-1', '架空商事の研修', 'B', 1200000]])
  })

  it('the stored approval is never rewritten, only ended once; a copy stays in its destination\'s company', () => {
    const d = approve()
    expect(() => conn.prepare('UPDATE sheet_destinations SET spreadsheet_id = ? WHERE id = ?').run('other', d.id)).toThrow(/never rewritten/)
    expect(source.forCompany(CO).sheetCopies.endDestination(d.id, 'u-admin', 'off', TS)).toBe(true)
    expect(() => conn.prepare('UPDATE sheet_destinations SET end_reason = ? WHERE id = ?').run('again', d.id)).toThrow(/never rewritten/)
    conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('co-b', 'b', 'b', 'u-x', TS, TS)
    expect(() => source.forCompany('co-b').sheetCopies.insertCopy({
      id: 'c-x', destinationId: d.id, recordId: 'rec-1', recordVersion: null, state: 'pending', reason: null, cause: 'correct',
      actorKind: 'human', actorId: 'u-x', runId: null, rowNumber: null, written: null, createdAt: TS, settledAt: null,
    })).toThrow(/its destination's company/)
  })
})
