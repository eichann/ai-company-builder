/**
 * Unit Test: copying a record into ACB's own tab of a company spreadsheet (services/sheet-copies.ts; design
 * 「係数表のセルを書く op」 12/22 §9, owner decisions 12/23). The control records are the real SQLite tables; the
 * spreadsheet is a fake tab keyed by its own id.
 */
import { SHEET_RESUME_AFTER_MS } from '../../src/services/sheet-copies'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import type { CompanyDataSource } from '../../src/ports/company-data'
import type { SheetCallFailure, SheetCells, SheetValue } from '../../src/ports/spreadsheet-cells'
import type { FileAudienceVerdict } from '../../../shared/core/google-relay'
import { sheetColumns, sheetShape, type PluginSheet, type SheetCell } from '../../../shared/core/plugin-sheets-declaration'
import type { TypeDefinition } from '../../../shared/core/record-types'
import { createSheetCopyReach, createSheetCopyService, type SheetCopyActor, type SheetCopyDeps, type SheetCopyService } from '../../src/services/sheet-copies'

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
/** The type with words for its choices. */
const worded = (optionLabels: Record<string, string>) => ({ ...DEF, fields: { ...DEF.fields, confidence: { ...DEF.fields.confidence, optionLabels } } }) as TypeDefinition
/** The company's words in force; the package's type (DEF, the approval's shape) stays. */
let words: TypeDefinition

let conn: Database.Database
let source: CompanyDataSource
let tab: { rows: SheetValue[][] } | null
let verdict: FileAudienceVerdict
let calls: { audience: number; read: number; write: number }
let written: Array<Array<{ at: number | 'append'; cells: readonly SheetCell[] }>>
let writeAnswer: { ok: true } | SheetCallFailure
let readAnswer: SheetCallFailure | null
let duringWrite: (() => void) | null
let duringAudience: (() => void) | null
let duringRead: (() => void) | null
let record: { type: string; title: string; version: number; fields: Record<string, unknown> } | null
let everyone: boolean
let actorReads: boolean
let callers: Array<{ userId: string; ai: boolean }>
/** Who each read and write of the tab was made as. */
let io: Array<{ userId: string; ai: boolean }>
let runHolds: boolean
let keeper: boolean
/** Who keeps the company's spreadsheets now besides u-admin (owners and admins). */
let otherAdmins: Set<string>
/** Tabs ACB added (`addTab`), by id: TAB is the approved tab of the earlier tests. */
let added: Map<number, { title: string; rows: SheetValue[][] }>
/** The names offered for ACB's tab, per call. */
let addedNames: string[][]
let addAnswer: { ok: true } | SheetCallFailure
let clockMs: number
let runState: { generation: number; state: string }
let depsNow: SheetCopyDeps
let pluginOn: boolean
let audienceAnswer: { ok: false; kind: 'refused'; reason: string } | null
let seenGroups: Array<readonly string[]>
/** The groups the file is shared with (what `audience` reads). */
let fileGroups: string[]
let service: SheetCopyService
/** The file lets in the whole company; only the business's viewers narrow the record; the company chose those viewers. */
let companyWide: boolean
/** Each call to the file, in order: made as upkeep. */
let upkeep: boolean[] = []
let onlyViewers: boolean
let viewersChosen: boolean

const value = (c: SheetCell): SheetValue => ('number' in c ? c.number : c.text)

function fakeCells(): SheetCells {
  return {
    async audience(c, _id, approvedGroups) {
      calls.audience++; callers.push({ userId: c.userId, ai: c.ai }); upkeep.push(c.upkeep !== undefined); seenGroups.push(approvedGroups)
      duringAudience?.()
      return audienceAnswer ?? { ok: true, verdict, groups: fileGroups, people: [], companyWide }
    },
    async readCells(c, _id, tabId) {
      calls.read++; io.push({ userId: c.userId, ai: c.ai }); upkeep.push(c.upkeep !== undefined)
      duringRead?.()
      const at = tabId === TAB ? tab : added.get(tabId) ?? null
      return readAnswer ?? { ok: true, rows: at ? at.rows.map(r => [...r]) : null }
    },
    async addTab(c, _id, tabId, titles, beforeSend) {
      addedNames.push([...titles])
      io.push({ userId: c.userId, ai: c.ai }); upkeep.push(c.upkeep !== undefined)
      if (!beforeSend()) return { ok: false, kind: 'not-sent', reason: 'call-not-allowed' }
      // A lost answer may still have added it (server-error): the tab is there either way.
      if (addAnswer.ok || addAnswer.kind === 'server-error') added.set(tabId, { title: titles[0], rows: [] })
      return addAnswer
    },
    fileOf: link => (link.includes('docs.google.com/spreadsheets/d/') ? link.split('/d/')[1]!.split('/')[0]! : null),
    linkOf: (id, tabId) => `https://sheets.example/${id}#${tabId}`,
    async writeCells(c, _id, tabId, rows, beforeSend) {
      const target = tabId === TAB ? tab : added.get(tabId) ?? null
      io.push({ userId: c.userId, ai: c.ai }); upkeep.push(c.upkeep !== undefined)
      duringWrite?.()
      if (!beforeSend()) return { ok: false, kind: 'not-sent', reason: 'call-not-allowed' }
      calls.write++
      written.push(rows)
      if (writeAnswer.ok && target) {
        for (const r of rows) {
          const cells = r.cells.map(value)
          if (r.at === 'append') target.rows.push(cells)
          else { while (target.rows.length <= r.at) target.rows.push([]); target.rows[r.at] = cells }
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
const AI = { kind: 'ai' as const, userId: 'u-sato', run: { id: 'run-1', generation: 2 } }
const copy = (actor: SheetCopyActor = HUMAN) => service.copyRecord({ companyId: CO, recordId: 'rec-1', actor, cause: 'correct' })

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'u-admin', TS, TS)
  source = sqliteCompanyData(conn)
  words = DEF
  tab = { rows: [] }
  verdict = 'company'
  calls = { audience: 0, read: 0, write: 0 }
  written = []
  writeAnswer = { ok: true }
  duringWrite = null
  duringAudience = null; duringRead = null
  runHolds = true
  keeper = true
  fileGroups = []
  otherAdmins = new Set()
  added = new Map()
  addAnswer = { ok: true }
  addedNames = []
  clockMs = Date.parse(TS)
  runState = { generation: 2, state: 'running' }
  pluginOn = true
  audienceAnswer = null
  record = { type: 'deal', title: '架空商事の研修', version: 3, fields: { confidence: 'B', amount: 1200000 } }
  everyone = true
  companyWide = false; onlyViewers = false; viewersChosen = true
  actorReads = true
  readAnswer = null
  callers = []
  io = []
  seenGroups = []
  const deps: SheetCopyDeps = {
    companyData: source,
    cells: fakeCells(),
    clock: { now: () => new Date(clockMs).toISOString(), nowMs: () => clockMs },
    ids: { newId: () => crypto.randomUUID(), newToken: () => crypto.randomUUID() },
    sheetsFor: (_co, type) => (type === 'deal' && pluginOn ? [{ pluginId: 'sales', name: 'forecast', sheet: SHEET, def: DEF, words }] : []),
    recordNow: () => (record ? { ...record, fields: { ...record.fields } } : null),
    everyoneReads: () => everyone,
    onlyViewersNarrow: () => onlyViewers,
    viewersChosen: () => viewersChosen,
    actorReads: () => actorReads,
    keepsSheets: (_co, userId) => (keeper && userId === 'u-admin') || otherAdmins.has(userId),
    pluginSheets: (_co, pluginId) => (pluginId === 'sales' ? { enabled: pluginOn, sheets: [{ pluginId: 'sales', name: 'forecast', sheet: SHEET, def: DEF }] } : null),
    runNow: (_co, id) => (id === 'run-1' ? { userId: 'u-sato', generation: runState.generation, state: runHolds ? runState.state : 'waiting_person', claimExpiresAt: '2099-01-01T00:00:00.000Z' } : null),
  }
  depsNow = deps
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

  it('a choice is copied in its shown word; a row copied before in the code, or in a word changed since, is rewritten by the next copy in the same place', async () => {
    approve()
    tab!.rows = [HEADER, ['rec-9', '他の案件', 'A', 5], ['rec-1', '架空商事の研修', 'B', 1200000]]
    words = worded({ B: '中' })
    expect((await copy())[0].state).toBe('applied')
    expect(tab!.rows).toEqual([HEADER, ['rec-9', '他の案件', 'A', 5], ['rec-1', '架空商事の研修', '中', 1200000]])
    // The word changes (a new version of the plugin, or the company's own): the approval stays (the same choice, said otherwise).
    words = worded({ B: '五分' })
    expect(service.statusOf(CO, 'sales', 'rec-1')).toEqual([{ label: '係数表', status: 'behind' }])
    expect((await copy())[0].state).toBe('applied')
    expect(tab!.rows[2]).toEqual(['rec-1', '架空商事の研修', '五分', 1200000])
    expect(service.statusOf(CO, 'sales', 'rec-1')).toEqual([{ label: '係数表', status: 'copied' }])
    // Also when the last copy found the row already right (nothing was written).
    expect((await copy())[0].state).toBe('unchanged')
    words = worded({ B: '中' })
    expect(service.statusOf(CO, 'sales', 'rec-1')).toEqual([{ label: '係数表', status: 'behind' }])
  })

  it('a word changed while the copy waited outside is not sent as it was: refused, and the record shows as behind', async () => {
    approve()
    words = worded({ B: '中' })
    duringAudience = () => { words = worded({ B: '五分' }) }
    expect((await copy())[0]).toMatchObject({ state: 'refused', reason: 'changed-before-send' })
    expect(calls.write).toBe(0)
    expect(service.statusOf(CO, 'sales', 'rec-1')).toEqual([{ label: '係数表', status: 'behind' }])
  })

  it('a word changed while the copy waited in line is written in the word now', async () => {
    approve()
    words = worded({ B: '中' })
    let first = true
    duringAudience = () => { if (first) { first = false; record!.version = 4 } }
    const ahead = copy()
    const waiting = copy()
    words = worded({ B: '五分' })
    await ahead
    expect((await waiting)[0].state).toBe('applied')
    expect(tab!.rows[1]).toEqual(['rec-1', '架空商事の研修', '五分', 1200000])
  })

  it('the same values are not written again (unchanged)', async () => {
    approve()
    tab!.rows = [HEADER, ['rec-1', '架空商事の研修', 'B', 1200000]]
    expect((await copy())[0].state).toBe('unchanged')
    expect(calls.write).toBe(0)
  })

  it('an unchanged copy still asks who opens the file: shared outside since, the approval ends', async () => {
    const d = approve()
    tab!.rows = [HEADER, ['rec-1', '架空商事の研修', 'B', 1200000]]
    verdict = 'link'
    expect((await copy())[0]).toMatchObject({ state: 'refused', reason: 'audience-link' })
    expect(source.forCompany(CO).sheetCopies.destination(d.id)?.endReason).toBe('audience-link')
  })

  it('a title changed while the copy waited outside is not sent with the old one', async () => {
    approve()
    duringWrite = () => { record!.title = '架空商事の研修（改）' }
    expect((await copy())[0]).toMatchObject({ state: 'refused', reason: 'changed-before-send' })
    expect(calls.write).toBe(0)
  })

  it('a pending copy left by someone else is settled, not sent in their name', async () => {
    const d = approve()
    source.forCompany(CO).sheetCopies.insertCopy({
      id: 'c-left', destinationId: d.id, recordId: 'rec-1', recordVersion: null, state: 'pending', reason: null, cause: 'undo',
      actorKind: 'human', actorId: 'u-tanaka', runId: null, rowNumber: null, written: null, createdAt: TS, settledAt: null,
    })
    expect((await copy())[0].state).toBe('applied')
    const all = copies()
    expect(all.find(c => c.id === 'c-left')).toMatchObject({ state: 'refused', reason: 'superseded' })
    expect(all.find(c => c.state === 'applied')).toMatchObject({ actorId: 'u-sato', cause: 'correct' })
  })

  it('a pending copy of the same person is taken over (one control record)', async () => {
    const d = approve()
    source.forCompany(CO).sheetCopies.insertCopy({
      id: 'c-mine', destinationId: d.id, recordId: 'rec-1', recordVersion: null, state: 'pending', reason: null, cause: 'correct',
      actorKind: 'human', actorId: 'u-sato', runId: null, rowNumber: null, written: null, createdAt: TS, settledAt: null,
    })
    await copy()
    expect(copies().map(c => [c.id, c.state])).toEqual([['c-mine', 'applied']])
  })

  it('a record not every member reads is never copied: only ACB\'s tab is looked at (for a row to empty), nothing sent', async () => {
    approve()
    everyone = false
    expect((await copy())[0]).toMatchObject({ state: 'refused', reason: 'narrow-record' })
    expect(calls).toEqual({ audience: 0, read: 1, write: 0 })
    // Not even that for an actor who cannot read it.
    actorReads = false
    expect((await copy())[0]).toMatchObject({ state: 'refused', reason: 'narrow-record' })
    expect(calls.read).toBe(1)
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
    expect((await copy(AI))[0]).toMatchObject({ state: 'refused', reason: 'ai-stopped' })
    expect(callers).toEqual([{ userId: 'u-sato', ai: true }])
    expect(copies()[0]).toMatchObject({ actorKind: 'ai', runId: 'run-1', state: 'refused' })
    writeAnswer = { ok: true }
    await copy()
    expect(callers[1]).toEqual({ userId: 'u-sato', ai: false })
  })

  it('an approval for another shape of the declaration lapses: refused, nothing read, the approval ends (approve again)', async () => {
    const d = approve({ shape: '{"type":"deal","fields":[]}' })
    expect((await copy())[0]).toMatchObject({ state: 'refused', reason: 'shape-changed' })
    expect(calls.audience + calls.read).toBe(0)
    expect(source.forCompany(CO).sheetCopies.destination(d.id)?.endReason).toBe('shape-changed')
  })

  it('a plugin turned off while the copy waited outside is not written', async () => {
    approve()
    duringAudience = () => { pluginOn = false }
    expect((await copy())[0]).toMatchObject({ state: 'refused', reason: 'plugin-off' })
    expect(calls.write).toBe(0)
  })

  it('a plugin turned off while the tab was read is said as that, not as a record nobody can read', async () => {
    approve()
    duringRead = () => { pluginOn = false }
    expect((await copy())[0]).toMatchObject({ state: 'refused', reason: 'plugin-off' })
    expect(calls.write).toBe(0)
  })

  it('an AI\'s copy goes only while its run holds (asked again right before the write)', async () => {
    approve()
    runHolds = false
    expect((await copy(AI))[0]).toMatchObject({ state: 'refused', reason: 'run-ended' })
    expect(calls.audience + calls.read).toBe(0)
    runHolds = true
    duringWrite = () => { runHolds = false }
    expect((await copy(AI))[0]).toMatchObject({ state: 'refused', reason: 'run-ended' })
    expect(calls.write).toBe(0)
  })

  const settle = () => new Promise(r => setTimeout(r, 20))
  const entry = (more: Partial<{ action: string; actorKind: 'human' | 'ai' | 'external'; actorId: string; runId: string | null; version: number }> = {}) =>
    ({ recordId: 'rec-1', version: 3, action: 'correct', actorKind: 'human' as const, actorId: 'u-sato', runId: null, via: null, ...more })

  it('after a change: a person\'s copy goes as them; the outside\'s and the clock\'s do not', async () => {
    approve()
    service.follow(CO, entry())
    await settle()
    expect(copies()[0]).toMatchObject({ state: 'applied', cause: 'correct', actorKind: 'human', actorId: 'u-sato' })
    expect(callers.at(-1)).toMatchObject({ userId: 'u-sato', ai: false })
    const before = calls.write
    service.follow(CO, entry({ action: 'create', actorKind: 'external', actorId: 'hubspot' }))
    service.follow(CO, entry({ action: 'set_due', actorKind: 'external', actorId: 'acb:jobs' }))
    await settle()
    expect(calls.write).toBe(before)
    expect(copies()).toHaveLength(1)
  })

  it('a copy follows only its own change: a later one (another person\'s, or an import) is not sent with this permission', async () => {
    approve()
    record!.version = 4
    service.follow(CO, entry({ version: 3 }))
    await settle()
    expect(copies()[0]).toMatchObject({ state: 'refused', reason: 'superseded' })
    expect(calls.write).toBe(0)
    // Moved on while the file was asked who opens it: the last check before the write refuses it too.
    record!.version = 3
    duringAudience = () => { record!.version = 4 }
    service.follow(CO, entry({ version: 3 }))
    await settle()
    expect(calls.write).toBe(0)
  })

  it('an AI run\'s change goes while the run is the one that made it: held or finished, not re-claimed or given back', async () => {
    approve()
    runState = { generation: 2, state: 'done' }
    service.follow(CO, entry({ actorKind: 'ai', runId: 'run-1', action: 'undo' }))
    await settle()
    expect(copies()[0]).toMatchObject({ state: 'applied', actorKind: 'ai', runId: 'run-1' })
    expect(callers.at(-1)).toMatchObject({ ai: true })
    // Re-claimed (a new generation) while the copy asked who opens the file: refused before the write.
    record!.version = 4
    record!.fields = { confidence: 'A', amount: 1 }
    runState = { generation: 2, state: 'running' }
    duringAudience = () => { runState = { generation: 3, state: 'running' } }
    service.follow(CO, entry({ actorKind: 'ai', runId: 'run-1', version: 4 }))
    await settle()
    expect(copies()[0]).toMatchObject({ state: 'refused', reason: 'run-ended' })
    duringAudience = null
    // Given back to a person: not copied; a run that is gone: nothing at all.
    runHolds = false
    service.follow(CO, entry({ actorKind: 'ai', runId: 'run-1', version: 4 }))
    await settle()
    expect(copies()[0]).toMatchObject({ state: 'refused', reason: 'run-ended' })
    const n = copies().length
    service.follow(CO, entry({ actorKind: 'ai', runId: 'run-gone', version: 4 }))
    await settle()
    expect(copies()).toHaveLength(n)
  })

  it('a record that no longer goes to everyone: its row is emptied (its id kept) by who narrowed it, nothing else sent', async () => {
    approve()
    expect((await copy())[0].state).toBe('applied')
    const audiences = calls.audience
    everyone = false
    record!.version = 4
    service.follow(CO, entry({ action: 'make_private', version: 4 }))
    await settle()
    expect(copies()[0]).toMatchObject({ state: 'applied', reason: 'cleared' })
    expect(tab!.rows[1]).toEqual(['rec-1', '', '', ''])
    expect(calls.audience).toBe(audiences)
    // No row of it in the tab: nothing to write.
    const writes = calls.write
    tab!.rows = tab!.rows.slice(0, 1)
    service.follow(CO, entry({ action: 'make_private', version: 4 }))
    await settle()
    expect(copies()[0]).toMatchObject({ state: 'refused', reason: 'narrow-record' })
    expect(calls.write).toBe(writes)
  })

  it('a company with no approved destination is not looked at', async () => {
    let looked = 0
    const quiet = createSheetCopyService({ ...depsNow, recordNow: () => { looked++; return null } })
    quiet.follow(CO, entry())
    expect(await quiet.copyRecord({ companyId: CO, recordId: 'rec-1', actor: HUMAN, cause: 'correct' })).toEqual([])
    expect(looked).toBe(0)
  })

  it('a value longer than a cell holds is not copied (never cut)', async () => {
    approve()
    record!.fields = { confidence: 'x'.repeat(50001), amount: 1 }
    expect((await copy())[0]).toMatchObject({ state: 'refused', reason: 'value-too-long' })
    expect(calls.write).toBe(0)
  })

  it('a member who may not read who opens the file stops only their own copy (the approval stays)', async () => {
    const d = approve()
    audienceAnswer = { ok: false, kind: 'refused', reason: 'insufficientFilePermissions' }
    expect((await copy())[0]).toMatchObject({ state: 'refused', reason: 'audience-unreadable' })
    expect(calls.write).toBe(0)
    expect(source.forCompany(CO).sheetCopies.destination(d.id)?.endedAt).toBeNull()
  })

  it('who opens the file is asked after the tab is read, closest to the write', async () => {
    approve()
    const order: string[] = []
    duringAudience = () => order.push(`audience after ${calls.read} read`)
    await copy()
    expect(order).toEqual(['audience after 1 read'])
  })

  for (const [v, reason] of [['outside', 'audience-outside'], ['link', 'audience-link'], ['new-group', 'audience-new-group'], ['unknown', 'audience-unknown']] as const) {
    it(`a file whose openers are ${v} is not written and the approval ends with the reason`, async () => {
      const d = approve()
      verdict = v
      expect((await copy())[0]).toMatchObject({ state: 'refused', reason })
      expect(calls.write).toBe(0)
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

  it('a write answered 5xx may have been applied: unknown, never re-sent', async () => {
    approve()
    writeAnswer = { ok: false, kind: 'server-error', reason: 'server-error' }
    expect((await copy())[0].state).toBe('unknown')
  })

  it('a read that failed only failed (nothing written, the next copy may go)', async () => {
    approve()
    readAnswer = { ok: false, kind: 'server-error', reason: 'server-error' }
    expect((await copy())[0].state).toBe('failed')
    expect(calls.write).toBe(0)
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

describe('a copy cut off by a stop is made by the next sweep', () => {
  const wanted = (over: Partial<{ actorKind: 'human' | 'ai'; actorId: string; runId: string | null; recordId: string; cause: string; version: number }> = {}) => {
    const d = source.forCompany(CO).sheetCopies.liveDestination('sales', 'forecast')!
    expect(source.forCompany(CO).sheetCopies.insertCopy({
      id: `want-${Math.random().toString(36).slice(2)}`, destinationId: d.id, recordId: over.recordId ?? 'rec-1', recordVersion: over.version ?? 3, state: 'pending', reason: null,
      cause: over.cause ?? 'correct', actorKind: over.actorKind ?? 'human', actorId: over.actorId ?? 'u-sato', runId: over.runId ?? null,
      rowNumber: null, written: null, createdAt: new Date(clockMs).toISOString(), settledAt: null,
    })).toBe(true)
  }

  it('the wanted copy is written down before anything is awaited', () => {
    approve()
    service.follow(CO, { recordId: 'rec-1', version: 3, action: 'correct', actorKind: 'human', actorId: 'u-sato', runId: null, via: null } as never)
    // Synchronously, before the copy itself runs: what a restart now would leave behind.
    expect(copies()).toMatchObject([{ state: 'pending', actorId: 'u-sato', cause: 'correct', recordVersion: 3 }])
  })

  it('a later change\'s wanted copy settles an earlier one not sent yet: a stop never sends the later values as the earlier person', async () => {
    approve()
    wanted({ actorId: 'u-sato', version: 3 })
    record = { ...record!, version: 4 }
    service.follow(CO, { recordId: 'rec-1', version: 4, action: 'correct', actorKind: 'human', actorId: 'u-suzuki', runId: null, via: null } as never)
    expect(copies().find(c => c.actorId === 'u-sato')).toMatchObject({ state: 'refused', reason: 'superseded' })
    expect(copies().find(c => c.state === 'pending')).toMatchObject({ actorId: 'u-suzuki', recordVersion: 4 })
  })

  it('one whose record changed since is not made (as that person, with values they did not write)', async () => {
    approve()
    wanted({ version: 3 })
    record = { ...record!, version: 4 }
    clockMs += 3 * 60_000
    await service.sweep(CO)
    expect(calls.write).toBe(0)
    expect(copies()[0]).toMatchObject({ state: 'refused', reason: 'superseded' })
  })

  it('the vault out of reach while the tab or its openers are read: the copy stays wanted, and once it is back a sweep makes it once', async () => {
    approve()
    const vault = { ok: false as const, kind: 'not-sent' as const, reason: 'vault-unavailable' }
    const real = depsNow.cells.audience
    readAnswer = vault
    service.follow(CO, { recordId: 'rec-1', version: 3, action: 'correct', actorKind: 'human', actorId: 'u-sato', runId: null, via: null } as never)
    await vi.waitFor(() => expect(calls.read).toBe(1))
    await new Promise(r => setTimeout(r, 10))
    expect(copies()).toMatchObject([{ state: 'pending' }])
    // Still away at the next sweep, now at the second read: nothing is given up.
    readAnswer = null
    depsNow.cells.audience = async () => vault
    clockMs += SHEET_RESUME_AFTER_MS + 1000
    await service.sweep(CO)
    expect(copies()).toMatchObject([{ state: 'pending' }])
    expect(calls.write).toBe(0)
    depsNow.cells.audience = real
    await service.sweep(CO)
    await service.sweep(CO)
    expect(copies()).toMatchObject([{ state: 'applied' }])
    expect(calls.write).toBe(1)
  })

  it('stopped before a read for any other reason is still settled, and an answer lost in the write stays unknown', async () => {
    approve()
    readAnswer = { ok: false, kind: 'not-sent', reason: 'no-grant' }
    await copy()
    expect(copies()[0]).toMatchObject({ state: 'refused', reason: 'no-grant' })
    readAnswer = null
    writeAnswer = { ok: false, kind: 'unknown', reason: 'vault-unavailable' }
    await copy()
    expect(copies()[0]).toMatchObject({ state: 'unknown' })
  })

  it('an emptying a stop cut off is never made into a copy of the values', async () => {
    approve()
    wanted({ actorId: 'u-admin', cause: 'sweep' })
    clockMs += 3 * 60_000
    await service.sweep(CO)
    expect(calls.write).toBe(0)
    expect(copies()[0]).toMatchObject({ state: 'refused', reason: 'superseded', cause: 'sweep' })
  })

  it('an admin\'s emptying a stop cut off is never made into a copy of the values either', async () => {
    approve()
    wanted({ actorId: 'u-admin', cause: 'admin-empty' })
    clockMs += 3 * 60_000
    await service.sweep(CO)
    expect(calls.write).toBe(0)
    expect(copies()[0]).toMatchObject({ state: 'refused', reason: 'superseded', cause: 'admin-empty' })
  })

  it('one is made into its own place only: not into a place approved after it ended', async () => {
    const d = approve()
    wanted()
    source.forCompany(CO).sheetCopies.endDestination(d.id, 'u-admin', 'admin', TS)
    approve()
    clockMs += 3 * 60_000
    await service.sweep(CO)
    expect(calls.write).toBe(0)
    expect(copies().find(c => c.destinationId === d.id)).toMatchObject({ state: 'refused', reason: 'approval-ended' })
  })

  it('one left by a stop (a pending control record no process works on) is made as its actor, a few minutes later', async () => {
    approve()
    wanted()
    // Too fresh: it may still be on its way in this process.
    expect(await service.sweep(CO)).toBe(0)
    expect(calls.write).toBe(0)
    clockMs += 3 * 60_000
    await service.sweep(CO)
    expect(copies()[0]).toMatchObject({ state: 'applied', actorId: 'u-sato' })
    expect(tab!.rows[1]).toEqual(['rec-1', '架空商事の研修', 'B', 1200000])
  })

  it('an AI run\'s is not made (its turn at that time is not known); one whose record went away is settled, not tried every run', async () => {
    approve()
    wanted({ actorKind: 'ai', runId: 'run-1' })
    clockMs += 3 * 60_000
    await service.sweep(CO)
    expect(copies()[0]).toMatchObject({ state: 'refused', reason: 'run-ended' })
    expect(calls.write).toBe(0)
    record = null
    wanted({ recordId: 'rec-1' })
    clockMs += 3 * 60_000
    await service.sweep(CO)
    expect(copies()[0]).toMatchObject({ state: 'refused', reason: 'superseded' })
  })
})

describe('a copy whose answer was lost is settled by reading its tab back, without anyone\'s press', () => {
  const lost = async () => {
    approve()
    writeAnswer = { ok: false, kind: 'server-error', reason: 'http-500' }
    expect((await copy())[0]).toMatchObject({ state: 'unknown' })
    writeAnswer = { ok: true }
  }

  it('its cells are there: settled as landed, as the approving admin, nothing sent', async () => {
    await lost()
    tab!.rows = [[...HEADER], ['rec-1', '架空商事の研修', 'B', 1200000]]
    // Not yet: it may still land.
    expect(await service.sweep(CO)).toBe(0)
    expect(copies()[0]).toMatchObject({ state: 'unknown' })
    clockMs += 11 * 60_000
    calls = { audience: 0, read: 0, write: 0 }
    io = []
    await service.sweep(CO)
    expect(copies()[0]).toMatchObject({ state: 'checked', reason: 'landed' })
    expect(calls.write).toBe(0)
    expect(io[0]).toEqual({ userId: 'u-admin', ai: false })
    // Its next change copies again (no longer waiting for a person).
    record = { ...record!, version: 4, fields: { ...record!.fields, amount: 1300000 } }
    expect((await copy())[0]).toMatchObject({ state: 'applied' })
  })

  it('its cells are not there: settled as not landed, and the record shows as not yet in the sheet', async () => {
    await lost()
    clockMs += 11 * 60_000
    await service.sweep(CO)
    expect(copies()[0]).toMatchObject({ state: 'failed', reason: 'not-landed' })
    expect(service.statusOf(CO, 'sales', 'rec-1')).toEqual([{ label: expect.any(String), status: 'behind' }])
  })

  it('the wait counts from when the answer was lost, not from when the copy was written down', async () => {
    approve()
    const d = source.forCompany(CO).sheetCopies.liveDestination('sales', 'forecast')!
    source.forCompany(CO).sheetCopies.insertCopy({ id: 'late', destinationId: d.id, recordId: 'rec-1', recordVersion: 3, state: 'unknown', reason: 'http-500', cause: 'correct', actorKind: 'human', actorId: 'u-sato', runId: null, rowNumber: 1, written: '[]', createdAt: TS, settledAt: new Date(clockMs + 30 * 60_000).toISOString() })
    clockMs += 31 * 60_000
    await service.sweep(CO)
    expect(copies()[0]).toMatchObject({ id: 'late', state: 'unknown' })
    clockMs += 10 * 60_000
    await service.sweep(CO)
    expect(copies()[0]).toMatchObject({ id: 'late', state: 'failed', reason: 'not-landed' })
  })

  it('a send a stop cut off joins the lost answers, then is settled; a tab that is gone settles as not landed', async () => {
    approve()
    const d = source.forCompany(CO).sheetCopies.liveDestination('sales', 'forecast')!
    source.forCompany(CO).sheetCopies.insertCopy({ id: 'cut', destinationId: d.id, recordId: 'rec-1', recordVersion: 3, state: 'sending', reason: null, cause: 'correct', actorKind: 'human', actorId: 'u-sato', runId: null, rowNumber: 1, written: '[]', createdAt: TS, settledAt: null })
    clockMs += 11 * 60_000
    await service.sweep(CO)
    expect(copies()[0]).toMatchObject({ id: 'cut', state: 'unknown', reason: 'interrupted' })
    tab = null
    clockMs += 61 * 60_000
    await service.sweep(CO)
    expect(copies()[0]).toMatchObject({ id: 'cut', state: 'failed', reason: 'not-landed' })
  })

  it('one that cannot be settled waits an hour and does not hold up the others, nor read the tab every run', async () => {
    await lost()
    clockMs += 11 * 60_000
    tab!.rows[0] = ['x']
    await service.sweep(CO)
    calls = { audience: 0, read: 0, write: 0 }
    await service.sweep(CO)
    expect(calls.read).toBe(0)
    tab!.rows[0] = [...HEADER]
    clockMs += 60 * 60_000
    await service.sweep(CO)
    expect(copies()[0]).toMatchObject({ state: 'failed', reason: 'not-landed' })
  })

  it('a lost emptying that landed keeps its emptied mark', async () => {
    approve()
    expect((await copy())[0]).toMatchObject({ state: 'applied' })
    everyone = false
    writeAnswer = { ok: false, kind: 'server-error', reason: 'http-500' }
    await service.sweep(CO)
    expect(copies()[0]).toMatchObject({ state: 'unknown', cause: 'sweep' })
    writeAnswer = { ok: true }
    tab!.rows[1] = ['rec-1', '', '', '']
    everyone = true
    clockMs += 11 * 60_000
    await service.sweep(CO)
    expect(copies().find(c => c.cause === 'sweep')).toMatchObject({ state: 'checked', reason: 'cleared' })
  })

  it('a tab someone changed, or an approver no longer an admin: left for the next sweep', async () => {
    await lost()
    clockMs += 11 * 60_000
    tab!.rows[0] = ['x']
    await service.sweep(CO)
    expect(copies()[0]).toMatchObject({ state: 'unknown' })
    tab!.rows[0] = [...HEADER]
    keeper = false
    await service.sweep(CO)
    expect(copies()[0]).toMatchObject({ state: 'unknown' })
  })
})

describe('emptying the rows of records that no longer go to everyone (sweep)', () => {
  it('a place whose approval ended is still emptied, as its approver (its rows stay in the file)', async () => {
    const d = approve()
    expect((await copy())[0]).toMatchObject({ state: 'applied' })
    source.forCompany(CO).sheetCopies.endDestination(d.id, 'u-admin', 'audience-outside', TS)
    everyone = false
    io = []
    expect(await service.sweep(CO)).toBe(1)
    expect(tab!.rows[1]).toEqual(['rec-1', '', '', ''])
    expect(io.every(c => c.userId === 'u-admin' && !c.ai)).toBe(true)
  })

  it('the wait between tries holds however many copies the record has elsewhere', async () => {
    const d = approve()
    expect((await copy())[0]).toMatchObject({ state: 'applied' })
    source.forCompany(CO).sheetCopies.endDestination(d.id, 'u-admin', 'admin', TS)
    const other = approve()
    const r = source.forCompany(CO).sheetCopies
    for (let i = 0; i < 30; i++) {
      r.insertCopy({ id: `else-${i}`, destinationId: other.id, recordId: 'rec-1', recordVersion: 3, state: 'refused', reason: 'superseded', cause: 'correct', actorKind: 'human', actorId: 'u-sato', runId: null, rowNumber: null, written: null, createdAt: new Date(clockMs + 1000 + i).toISOString(), settledAt: TS })
    }
    everyone = false
    writeAnswer = { ok: false, kind: 'refused', reason: 'http-403' }
    await service.sweep(CO)
    const n = r.copiesOf('rec-1', 500).length
    clockMs += 5 * 60_000
    await service.sweep(CO)
    expect(r.copiesOf('rec-1', 500)).toHaveLength(n)
  })

  it('an approver who is no longer an admin: nothing is sent and the control records do not grow every run', async () => {
    approve()
    expect((await copy())[0]).toMatchObject({ state: 'applied' })
    everyone = false; keeper = false
    expect(await service.sweep(CO)).toBe(0)
    const n = copies().length
    for (let i = 0; i < 3; i++) { clockMs += 2 * 60 * 60_000; expect(await service.sweep(CO)).toBe(0) }
    expect(copies()).toHaveLength(n)
    expect(calls.write).toBe(1)
  })

  // A record copied while everyone read it, then narrowed by something that writes no change of its own.
  async function copiedThenNarrowed() {
    approve()
    expect((await copy())[0]).toMatchObject({ state: 'applied' })
    calls = { audience: 0, read: 0, write: 0 }; callers = []; io = []; written = []
  }
  const row1 = () => tab!.rows.find(r => r[0] === 'rec-1')

  it('a record whose readers narrowed is emptied (its id kept), as the approving admin, nothing of it sent and no audience asked', async () => {
    await copiedThenNarrowed()
    everyone = false
    expect(await service.sweep(CO)).toBe(1)
    expect(row1()).toEqual(['rec-1', '', '', ''])
    expect(calls).toMatchObject({ audience: 0, read: 2, write: 1 })
    expect(io).toEqual(Array(3).fill({ userId: 'u-admin', ai: false }))
    expect(copies()[0]).toMatchObject({ state: 'applied', reason: 'cleared', cause: 'sweep', actorKind: 'human', actorId: 'u-admin' })
  })

  it('a removed record is emptied too; one already emptied is not looked for again', async () => {
    await copiedThenNarrowed()
    record = null
    expect(await service.sweep(CO)).toBe(1)
    expect(row1()).toEqual(['rec-1', '', '', ''])
    calls = { audience: 0, read: 0, write: 0 }
    expect(await service.sweep(CO)).toBe(0)
    expect(calls).toEqual({ audience: 0, read: 0, write: 0 })
  })

  it('records everyone still reads are not touched: no call leaves', async () => {
    await copiedThenNarrowed()
    expect(await service.sweep(CO)).toBe(0)
    expect(calls).toEqual({ audience: 0, read: 0, write: 0 })
  })

  it('an admin who no longer keeps it: nothing sent, the reason kept, and the next sweep tries again', async () => {
    await copiedThenNarrowed()
    everyone = false; keeper = false
    expect(await service.sweep(CO)).toBe(0)
    expect(calls).toEqual({ audience: 0, read: 0, write: 0 })
    expect(copies()[0]).toMatchObject({ state: 'refused', reason: 'keeper-gone' })
    keeper = true
    expect(await service.sweep(CO)).toBe(1)
    expect(row1()).toEqual(['rec-1', '', '', ''])
  })

  it('the sweep\'s own emptying whose answer was lost is sent again (a blank row is safe twice) and holds up nothing', async () => {
    await copiedThenNarrowed()
    everyone = false
    writeAnswer = { ok: false, kind: 'server-error', reason: 'http-500' }
    expect(await service.sweep(CO)).toBe(0)
    expect(copies()[0]).toMatchObject({ state: 'unknown', cause: 'sweep' })
    writeAnswer = { ok: true }
    expect(await service.sweep(CO)).toBe(1)
    expect(copies()[0]).toMatchObject({ state: 'applied', reason: 'cleared' })
    expect(copies()[1]).toMatchObject({ state: 'refused', reason: 'superseded' })
    everyone = true
    expect((await copy())[0]).toMatchObject({ state: 'applied' })
  })

  it('a copy a stop left mid-send is brought to a person while its row is emptied; the row is not tried again within the hour', async () => {
    const d = approve()
    source.forCompany(CO).sheetCopies.insertCopy({ id: 'mid', destinationId: d.id, recordId: 'rec-1', recordVersion: 3, state: 'sending', reason: null, cause: 'correct', actorKind: 'human', actorId: 'u-sato', runId: null, rowNumber: 1, written: '[]', createdAt: TS, settledAt: null })
    tab!.rows = [[...HEADER], ['rec-1', '架空商事の研修', 'B', 1200000]]
    everyone = false
    readAnswer = { ok: false, kind: 'server-error', reason: 'http-500' }
    expect(await service.sweep(CO)).toBe(0)
    expect(copies()[0]).toMatchObject({ id: 'mid', state: 'unknown', reason: 'interrupted' })
    readAnswer = null
    calls = { audience: 0, read: 0, write: 0 }
    expect(await service.sweep(CO)).toBe(0)
    expect(calls.read).toBe(0)
    clockMs += 60 * 60_000
    expect(await service.sweep(CO)).toBe(1)
    expect(row1()).toEqual(['rec-1', '', '', ''])
  })

  it('a copy waiting for a person is not settled by emptying: the row is emptied around it', async () => {
    approve()
    writeAnswer = { ok: false, kind: 'server-error', reason: 'http-500' }
    expect((await copy())[0]).toMatchObject({ state: 'unknown' })
    // The lost write had landed.
    tab!.rows = [[...HEADER], ['rec-1', '架空商事の研修', 'B', 1200000]]
    writeAnswer = { ok: true }
    everyone = false
    expect(await service.sweep(CO)).toBe(1)
    expect(row1()).toEqual(['rec-1', '', '', ''])
    expect(copies()).toHaveLength(1)
    expect(copies()[0]).toMatchObject({ state: 'unknown', cause: 'correct' })
  })

  it('a copy whose answer was lost keeps the record looked at, even after a sweep that could not empty it', async () => {
    approve()
    writeAnswer = { ok: false, kind: 'server-error', reason: 'http-500' }
    expect((await copy())[0]).toMatchObject({ state: 'unknown' })
    // The lost answer had in fact landed.
    tab!.rows = [[...HEADER], ['rec-1', '架空商事の研修', 'B', 1200000]]
    writeAnswer = { ok: true }
    everyone = false; keeper = false
    expect(await service.sweep(CO)).toBe(0)
    readAnswer = { ok: false, kind: 'server-error', reason: 'http-500' }
    keeper = true
    clockMs += 60 * 60_000
    expect(await service.sweep(CO)).toBe(0)
    readAnswer = null
    clockMs += 60 * 60_000
    expect(await service.sweep(CO)).toBe(1)
    expect(row1()).toEqual(['rec-1', '', '', ''])
  })

  it('a value write whose answer was lost and that lands after its row was emptied is emptied again', async () => {
    approve()
    writeAnswer = { ok: false, kind: 'server-error', reason: 'http-500' }
    expect((await copy())[0]).toMatchObject({ state: 'unknown' })
    writeAnswer = { ok: true }
    everyone = false
    // The row is not there yet: nothing to write, and the lost copy still waits for a person.
    expect(await service.sweep(CO)).toBe(0)
    expect(calls.write).toBe(1)
    expect(copies()[0]).toMatchObject({ state: 'unknown' })
    // Then the lost write lands; it is looked at again within the hour's wait.
    tab!.rows = [[...HEADER], ['rec-1', '架空商事の研修', 'B', 1200000]]
    clockMs += 60 * 60_000
    expect(await service.sweep(CO)).toBe(1)
    expect(row1()).toEqual(['rec-1', '', '', ''])
  })

  it('every row is reached however many there are: a sweep goes on from where the last one stopped', async () => {
    const d = approve()
    const repo = source.forCompany(CO).sheetCopies
    // 2500 records copied before (more than one sweep looks at); the narrowed one sorts last.
    for (let i = 0; i < 2500; i++) {
      const recordId = i === 2499 ? 'rec-1' : `rec-0${String(i).padStart(5, '0')}`
      repo.insertCopy({ id: `c-${i}`, destinationId: d.id, recordId, recordVersion: 3, state: 'applied', reason: null, cause: 'correct', actorKind: 'human', actorId: 'u-sato', runId: null, rowNumber: i + 1, written: '[]', createdAt: TS, settledAt: TS })
    }
    tab!.rows = [[...HEADER], ['rec-1', '架空商事の研修', 'B', 1200000]]
    const reads = depsNow.everyoneReads
    depsNow.everyoneReads = (co, id) => (id === 'rec-1' ? false : reads(co, id))
    expect(await service.sweep(CO)).toBe(0)
    expect(await service.sweep(CO)).toBe(1)
    expect(row1()).toEqual(['rec-1', '', '', ''])
  })

  it('a record read by everyone again before the send is not emptied', async () => {
    await copiedThenNarrowed()
    everyone = false
    duringWrite = () => { everyone = true }
    expect(await service.sweep(CO)).toBe(0)
    expect(row1()).toEqual(['rec-1', '架空商事の研修', 'B', 1200000])
    expect(copies()[0]).toMatchObject({ state: 'refused', reason: 'reads-again' })
  })

  it('a tab someone changed is not written; a narrowed record whose row is already blank is settled without a write', async () => {
    await copiedThenNarrowed()
    everyone = false
    tab!.rows[0] = ['x']
    expect(await service.sweep(CO)).toBe(0)
    expect(calls.write).toBe(0)
    expect(copies()[0]).toMatchObject({ state: 'refused', reason: 'tab-changed' })
    tab!.rows[0] = [...HEADER]
    tab!.rows = tab!.rows.filter(r => r[0] !== 'rec-1')
    // A failed try waits an hour before the sweep tries it again (the records do not grow every run).
    expect(await service.sweep(CO)).toBe(0)
    expect(copies()).toHaveLength(2)
    clockMs += 60 * 60_000
    expect(await service.sweep(CO)).toBe(0)
    expect(calls.write).toBe(0)
    expect(copies()[0]).toMatchObject({ state: 'unchanged', reason: 'cleared' })
  })

  it('composition sweeps after every change of who reads what and on the server clock', () => {
    const src = readFileSync(resolve(__dirname, '../../src/composition.ts'), 'utf8')
    expect(src).toMatch(/const trackReaderChange[^=]*= \(companyId, cause, write\) => \{\s*const r = holdingTickets\.track\(companyId, cause, write\)\s*sweepSheetsSoon\(companyId\)/)
    expect(src).toMatch(/sheetSweep: companyId => sweepSheetsSoon\(companyId\)/)
    expect(src).toMatch(/sweepSheets = companyId => sheetCopies\.sweep\(companyId\)/)
  })
})

describe('the admin chooses where a sheet is copied, and empties what is left', () => {
  const ADMIN = { userId: 'u-admin', companyId: CO, role: 'admin' } as const
  const MEMBER = { userId: 'u-sato', companyId: CO, role: 'member' } as const
  const LINK = `https://docs.google.com/spreadsheets/d/${FILE}/edit`
  const choose = (groups: string[] = []) => service.approve(ADMIN as never, 'sales', 'forecast', LINK, groups)
  const repo = () => source.forCompany(CO).sheetCopies

  it('only an owner or an admin, only a declared sheet of an installed plugin, only a spreadsheet\'s link', async () => {
    expect(await service.sheetsView(MEMBER as never, 'sales')).toMatchObject({ ok: false, kind: 'forbidden' })
    expect(await service.approve(MEMBER as never, 'sales', 'forecast', LINK, [])).toMatchObject({ ok: false, kind: 'forbidden' })
    expect(await service.emptyNow(MEMBER as never, 'sales', 'x')).toMatchObject({ ok: false, kind: 'forbidden' })
    expect(await service.sheetsView(ADMIN as never, 'other')).toMatchObject({ ok: false, kind: 'not-found' })
    expect(await service.approve(ADMIN as never, 'sales', 'nope', LINK, [])).toMatchObject({ ok: false, kind: 'not-found' })
    expect(await service.checkFile(ADMIN as never, 'sales', 'forecast', 'https://evil.example/x')).toMatchObject({ ok: false, kind: 'bad-request' })
    expect(calls).toEqual({ audience: 0, read: 0, write: 0 })
  })

  it('who can open the file is read with the admin\'s own permission, and nothing is written', async () => {
    verdict = 'new-group'
    expect(await service.checkFile(ADMIN as never, 'sales', 'forecast', LINK)).toEqual({ ok: true, value: { verdict: 'new-group', groups: [], people: [], companyWide: false } })
    expect(callers).toEqual([{ userId: 'u-admin', ai: false }])
    expect(calls.write).toBe(0)
    expect(added.size).toBe(0)
  })

  it('choosing it adds ACB\'s tab with its header as the admin, keeps the choice, and copies go there', async () => {
    fileGroups = ['sales@div.example']
    // A group the request names that is not on the file is not kept (its later adding still stops the copies).
    const r = await choose(['sales@div.example', 'legal@div.example'])
    expect(r.ok).toBe(true)
    const d = repo().liveDestination('sales', 'forecast')!
    expect(d).toMatchObject({ spreadsheetId: FILE, approvedBy: 'u-admin', shape: sheetShape(SHEET, DEF) })
    expect(JSON.parse(d.audience)).toEqual({ groups: ['sales@div.example'] })
    expect(added.get(d.tabId)).toEqual({ title: 'ACB：係数表', rows: [HEADER] })
    // Names the file may use already (a copied workbook): the others are offered in the same call.
    expect(addedNames[0].slice(0, 3)).toEqual(['ACB：係数表', 'ACB：係数表（2）', 'ACB：係数表（3）'])
    expect(d.tabId).toBeGreaterThan(0)
    expect(io.every(c => c.userId === 'u-admin' && !c.ai)).toBe(true)
    expect(seenGroups).toEqual([['sales@div.example', 'legal@div.example']])
    expect((await copy())[0]).toMatchObject({ state: 'applied' })
    // The copies ask with the groups kept: only those on the file when it was chosen.
    expect(seenGroups.at(-1)).toEqual(['sales@div.example'])
    expect(added.get(d.tabId)!.rows[1]).toEqual(['rec-1', '架空商事の研修', 'B', 1200000])
    // Already chosen: a second choice is refused.
    expect(await choose()).toMatchObject({ ok: false, kind: 'conflict' })
  })

  it('a file whose openers changed since the check, or that is open to anyone with the link, is not chosen: nothing is added', async () => {
    verdict = 'link'
    expect(await choose()).toMatchObject({ ok: false, kind: 'conflict', body: { verdict: 'link' } })
    verdict = 'new-group'
    expect(await choose()).toMatchObject({ ok: false, kind: 'conflict', body: { verdict: 'new-group' } })
    expect(added.size).toBe(0)
    expect(repo().liveDestination('sales', 'forecast')).toBeNull()
  })

  it('a lost answer when adding the tab: it is read back and the choice goes on; a retry asks for the same tab', async () => {
    addAnswer = { ok: false, kind: 'server-error', reason: 'http-500' }
    // The header write fails the first time: nothing is kept, the tab stays.
    writeAnswer = { ok: false, kind: 'refused', reason: 'http-403' }
    expect(await choose()).toMatchObject({ ok: false })
    expect(added.size).toBe(1)
    expect(repo().liveDestination('sales', 'forecast')).toBeNull()
    writeAnswer = { ok: true }
    addAnswer = { ok: true }
    expect((await choose()).ok).toBe(true)
    // Still one tab: the retry found it.
    expect(added.size).toBe(1)
    expect([...added.keys()]).toEqual([repo().liveDestination('sales', 'forecast')!.tabId])
  })

  it('a tab already there with something else in it is not taken over; a plugin that is off is not chosen', async () => {
    pluginOn = false
    expect(await choose()).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'SHEET_PLUGIN_OFF' } })
    pluginOn = true
    addAnswer = { ok: false, kind: 'server-error', reason: 'http-500' }
    writeAnswer = { ok: false, kind: 'refused', reason: 'http-403' }
    await choose()
    const [id] = [...added.keys()]
    added.get(id!)!.rows = [['売上'], ['x']]
    writeAnswer = { ok: true }
    expect(await choose()).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'SHEET_TAB_TAKEN' } })
  })

  it('stopping keeps the rows; the sweep goes on emptying them as the approver while no approval holds the tab', async () => {
    const d = approve()
    expect((await copy())[0]).toMatchObject({ state: 'applied' })
    expect((await service.end(ADMIN as never, 'sales', 'forecast')).ok).toBe(true)
    expect(repo().destination(d.id)).toMatchObject({ endReason: 'admin', endedBy: 'u-admin' })
    expect(tab!.rows[1]).toEqual(['rec-1', '架空商事の研修', 'B', 1200000])
    everyone = false
    const view = await service.sheetsView(ADMIN as never, 'sales')
    expect(view.ok && view.value.sheets[0]).toMatchObject({ current: null, left: [{ id: d.id, toEmpty: 1, notEmptied: 0 }] })
    expect(await service.sweep(CO)).toBe(1)
    expect(tab!.rows[1]).toEqual(['rec-1', '', '', ''])
  })

  it('an ended place is still looked after when its tab is approved again (its own rows are followed by it alone)', async () => {
    const d = approve()
    expect((await copy())[0]).toMatchObject({ state: 'applied' })
    source.forCompany(CO).sheetCopies.endDestination(d.id, 'u-admin', 'admin', TS)
    approve()
    everyone = false
    expect(await service.sweep(CO)).toBe(1)
    expect(tab!.rows[1]).toEqual(['rec-1', '', '', ''])
  })

  it('a declared sheet shows the headings ACB\'s tab would get, before anything is chosen', async () => {
    const view = await service.sheetsView(ADMIN as never, 'sales')
    expect(view.ok && view.value.sheets).toMatchObject([{ name: 'forecast', declared: true, headings: HEADER, current: null }])
  })

  it('a sheet the plugin no longer declares (or a plugin gone) still shows its places, and they can be stopped and emptied', async () => {
    const d = approve()
    expect((await copy())[0]).toMatchObject({ state: 'applied' })
    everyone = false; keeper = false
    otherAdmins.add('u-admin2')
    const ADMIN2 = { ...ADMIN, userId: 'u-admin2' } as never
    depsNow.pluginSheets = () => null
    const view = await service.sheetsView(ADMIN2, 'sales')
    expect(view.ok && view.value.sheets).toMatchObject([{ name: 'forecast', declared: false, headings: [], current: { id: d.id, toEmpty: 1 } }])
    expect(await service.emptyNow(ADMIN2, 'sales', d.id)).toEqual({ ok: true, value: { emptied: 1, left: 0, reason: null } })
    expect((await service.end(ADMIN2, 'sales', 'forecast')).ok).toBe(true)
    expect(source.forCompany(CO).sheetCopies.liveDestination('sales', 'forecast')).toBeNull()
    // Choosing needs the declaration.
    expect(await service.approve(ADMIN2, 'sales', 'forecast', LINK, [])).toMatchObject({ ok: false, kind: 'not-found' })
  })

  it('every row of a large tab is reached by the admin\'s view and press, not only the first ones', async () => {
    const d = approve()
    const r = source.forCompany(CO).sheetCopies
    for (let i = 0; i < 2300; i++) {
      r.insertCopy({ id: `big-${i}`, destinationId: d.id, recordId: i === 2299 ? 'rec-1' : `rec-0${String(i).padStart(5, '0')}`, recordVersion: 3, state: 'applied', reason: null, cause: 'correct', actorKind: 'human', actorId: 'u-sato', runId: null, rowNumber: i + 1, written: '[]', createdAt: TS, settledAt: TS })
    }
    tab!.rows = [[...HEADER], ['rec-1', '架空商事の研修', 'B', 1200000]]
    const reads = depsNow.everyoneReads
    depsNow.everyoneReads = (co, id) => (id === 'rec-1' ? false : reads(co, id))
    const view = await service.sheetsView(ADMIN as never, 'sales')
    expect(view.ok && view.value.sheets[0]!.current).toMatchObject({ toEmpty: 1 })
    expect(await service.emptyNow(ADMIN as never, 'sales', d.id)).toEqual({ ok: true, value: { emptied: 1, left: 0, reason: null } })
  })

  it('a stop pressed while a choice is being made ends what the choice keeps', async () => {
    let ending: Promise<unknown> | null = null
    duringAudience = () => { ending ??= service.end(ADMIN as never, 'sales', 'forecast') }
    expect((await choose()).ok).toBe(true)
    await ending
    expect(source.forCompany(CO).sheetCopies.liveDestination('sales', 'forecast')).toBeNull()
  })

  it('a tab with ACB\'s header and rows under it is not taken over (it was never this choice\'s)', async () => {
    addAnswer = { ok: false, kind: 'server-error', reason: 'http-500' }
    writeAnswer = { ok: false, kind: 'refused', reason: 'http-403' }
    await choose()
    const [id] = [...added.keys()]
    added.get(id!)!.rows = [[...HEADER], ['rec-9', '他社', 'A', 1]]
    writeAnswer = { ok: true }; addAnswer = { ok: true }
    expect(await choose()).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'SHEET_TAB_TAKEN' } })
  })

  it('an approver who is no longer an admin: the sweep stops without growing the records; another admin empties with their own permission', async () => {
    const d = approve()
    expect((await copy())[0]).toMatchObject({ state: 'applied' })
    everyone = false; keeper = false
    expect(await service.sweep(CO)).toBe(0)
    const rows = () => (conn.prepare('SELECT COUNT(*) AS n FROM sheet_copies').get() as { n: number }).n
    const before = rows()
    expect(await service.sweep(CO)).toBe(0)
    expect(await service.sweep(CO)).toBe(0)
    expect(rows()).toBe(before)
    // Someone whose admin role ended is refused before anything, whatever their session said.
    expect(await service.emptyNow({ ...ADMIN, userId: 'u-admin2' } as never, 'sales', d.id)).toMatchObject({ ok: false, kind: 'forbidden' })
    otherAdmins.add('u-admin2')
    const view = await service.sheetsView({ ...ADMIN, userId: 'u-admin2' } as never, 'sales')
    expect(view.ok && view.value.sheets[0]!.current).toMatchObject({ toEmpty: 1, notEmptied: 1, notEmptiedReason: 'keeper-gone' })
    io = []
    expect(await service.emptyNow({ ...ADMIN, userId: 'u-admin2' } as never, 'sales', d.id)).toEqual({ ok: true, value: { emptied: 1, left: 0, reason: null } })
    expect(io.every(c => c.userId === 'u-admin2' && !c.ai)).toBe(true)
    expect(tab!.rows[1]).toEqual(['rec-1', '', '', ''])
  })

  it('the pressing admin who cannot write the file gets the reason; nothing is written with anyone else\'s permission', async () => {
    const d = approve()
    expect((await copy())[0]).toMatchObject({ state: 'applied' })
    everyone = false
    otherAdmins.add('u-admin2')
    writeAnswer = { ok: false, kind: 'refused', reason: 'http-403' }
    io = []
    expect(await service.emptyNow({ ...ADMIN, userId: 'u-admin2' } as never, 'sales', d.id)).toEqual({ ok: true, value: { emptied: 0, left: 1, reason: 'failed' } })
    expect(io.every(c => c.userId === 'u-admin2')).toBe(true)
    expect(await service.emptyNow(ADMIN as never, 'sales', 'not-a-place')).toMatchObject({ ok: false, kind: 'not-found' })
  })
})

describe('the stored approvals and copies', () => {
  it('one live destination per tab of a file, whichever sheet', () => {
    approve()
    expect(source.forCompany(CO).sheetCopies.insertDestination({
      id: 'dest-other', pluginId: 'sales', sheet: 'other_sheet', spreadsheetId: FILE, tabId: TAB,
      shape: sheetShape(SHEET, DEF), audience: '{"groups":[]}', approvedBy: 'u-admin', approvedAt: TS,
    })).toBe(false)
  })

  it('a copy keeps its destination, record and actor; a bad row throws rather than reading as taken', () => {
    const d = approve()
    const repo = source.forCompany(CO).sheetCopies
    const row = {
      id: 'c-1', destinationId: d.id, recordId: 'rec-1', recordVersion: null, state: 'pending' as const, reason: null, cause: 'correct',
      actorKind: 'human' as const, actorId: 'u-sato', runId: null, rowNumber: null, written: null, createdAt: TS, settledAt: null,
    }
    expect(repo.insertCopy(row)).toBe(true)
    expect(repo.insertCopy({ ...row, id: 'c-2' })).toBe(false)
    expect(() => conn.prepare('UPDATE sheet_copies SET record_id = ? WHERE id = ?').run('rec-2', 'c-1')).toThrow(/keeps its destination/)
    expect(() => conn.prepare('UPDATE sheet_copies SET destination_id = ? WHERE id = ?').run('dest-x', 'c-1')).toThrow(/keeps its destination/)
    expect(() => repo.insertCopy({ ...row, id: 'c-3', recordId: 'rec-3', state: 'weird' as never })).toThrow()
  })
})

describe('who reads the record (createSheetCopyReach)', () => {
  const ROW = { id: 'rec-1', type: 'deal', scopeId: null, path: null, folder: null, personalOwner: null, members: null, audience: null, removedAt: null }
  function reach(row: Record<string, unknown>, members = [{ user_id: 'u-owner', role: 'owner' }], scopes: unknown[] = []) {
    const handle = {
      records: { settings: () => ({ enabled: true }), byIds: () => [row], find: () => row, states: () => [] },
      scopes: { listWithRules: () => scopes },
      plugins: { audience: (id: string) => (id === 'sales' ? { audienceId: 'a' } : null) },
    }
    return createSheetCopyReach({
      companyData: { forCompany: () => handle } as unknown as CompanyDataSource,
      memberships: { listByCompany: () => members } as never,
      roleOf: () => 'owner',
      memberOf: (companyId, userId) => (members.some(m => m.user_id === userId) ? { companyId, userId, role: 'owner' } : null),
    })
  }
  const ROOT = { id: 'root', path: '', kind: 'company', departmentId: null, repoId: null, rules: [{ subjectType: 'everyone', subjectId: null, canRead: true, canWrite: true }] }
  it('a plain record everyone reads', () => {
    expect(reach(ROW, undefined, [ROOT]).everyoneReads(CO, 'rec-1')).toBe(true)
  })

  it('a record whose folder lets in only today\'s people is not read by everyone, even when they are everyone today', () => {
    // 営業 is read by u-owner by name (and owners read all): everyone today, nobody who joins tomorrow.
    const sales = { id: 'sales', path: '営業', kind: 'folder', departmentId: null, repoId: null, rules: [{ subjectType: 'user', subjectId: 'u-owner', canRead: true, canWrite: true }] }
    const root = { ...ROOT, rules: [] }
    expect(reach({ ...ROW, folder: '営業' }, undefined, [root, sales]).everyoneReads(CO, 'rec-1')).toBe(false)
    // A folder whose rule is everyone's is.
    expect(reach({ ...ROW, folder: '営業' }, undefined, [ROOT]).everyoneReads(CO, 'rec-1')).toBe(true)
  })

  it('a record placed in a private folder by its folder is never read by everyone', () => {
    const priv = { id: 'scope-1', path: '経営', kind: 'folder', departmentId: null, repoId: 'repo-1', rules: [] }
    expect(reach({ ...ROW, folder: '経営/案件' }, undefined, [ROOT, priv]).everyoneReads(CO, 'rec-1')).toBe(false)
  })

  it('someone no longer in the company does not read it (the member is read from access, not put together)', () => {
    expect(reach(ROW).actorReads(CO, 'u-owner', 'rec-1')).toBe(true)
    expect(reach(ROW).actorReads(CO, 'u-gone', 'rec-1')).toBe(false)
  })
  it('never a record with a narrower place of its own, even when today\'s members are all on it', () => {
    expect(reach({ ...ROW, personalOwner: 'u-owner' }).everyoneReads(CO, 'rec-1')).toBe(false)
    expect(reach({ ...ROW, members: ['u-owner'] }).everyoneReads(CO, 'rec-1')).toBe(false)
    expect(reach({ ...ROW, audience: { id: 'a', subjects: [{ type: 'everyone', id: '' }] } }).everyoneReads(CO, 'rec-1')).toBe(false)
    // A private folder every member reads today (the owner reads every one): still not copied.
    const priv = { id: 'scope-1', path: '経営', kind: 'folder', departmentId: null, repoId: 'repo-1', rules: [] }
    const inPrivate = { ...ROW, scopeId: 'scope-1', path: '経営/案件.md' }
    expect(reach(inPrivate, undefined, [{ id: 'root', path: '', kind: 'company', departmentId: null, repoId: null, rules: [] }, priv]).everyoneReads(CO, 'rec-1')).toBe(false)
  })
  it('only the business\'s own viewers narrow it: never owner-only, members-only, a private folder, a folder some cannot read, a field that names people, or another audience', () => {
    const viewers = { id: 'a', subjects: [{ type: 'department', id: 'd-sales', memberIds: [] }] }
    const narrows = (row: Record<string, unknown>, scopes: unknown[] = [ROOT], plugin = 'sales') => reach({ ...ROW, audience: viewers, ...row }, undefined, scopes).onlyViewersNarrow(CO, plugin, 'rec-1')
    expect(narrows({})).toBe(true)
    expect(reach({ ...ROW, audience: viewers }, undefined, [ROOT]).everyoneReads(CO, 'rec-1')).toBe(false)
    expect(narrows({ audience: null })).toBe(false)
    expect(narrows({ audience: { ...viewers, id: 'b' } })).toBe(false)
    expect(narrows({}, [ROOT], 'other')).toBe(false)
    expect(narrows({ personalOwner: 'u-owner' })).toBe(false)
    expect(narrows({ members: ['u-owner'] })).toBe(false)
    expect(narrows({ removedAt: TS })).toBe(false)
    expect(narrows({ scopeId: 'scope-1', path: '経営/案件.md' }, [ROOT, { id: 'scope-1', path: '経営', kind: 'folder', departmentId: null, repoId: 'repo-1', rules: [] }])).toBe(false)
    expect(narrows({ folder: '営業' }, [{ ...ROOT, rules: [] }, { id: 'sales', path: '営業', kind: 'folder', departmentId: null, repoId: null, rules: [{ subjectType: 'user', subjectId: 'u-owner', canRead: true, canWrite: true }] }])).toBe(false)
    expect(narrows({ typeAudience: { subjects: [{ type: 'field', id: 'owner', memberIds: ['u-owner'] }], draft: false } })).toBe(false)
  })
  it('a removed record, or a company without members, is not read by everyone', () => {
    expect(reach({ ...ROW, removedAt: TS }).everyoneReads(CO, 'rec-1')).toBe(false)
    expect(reach(ROW, []).everyoneReads(CO, 'rec-1')).toBe(false)
  })
})

describe('a place that takes the records only the business\'s viewers read (owner decision 12/24)', () => {
  const ADMIN = { userId: 'u-admin', companyId: CO }
  const repo = () => source.forCompany(CO).sheetCopies
  const choose = (allowed: unknown) => service.chooseViewers(ADMIN, 'sales', 'forecast', allowed)
  const viewers = async () => {
    const v = await service.sheetsView(ADMIN, 'sales')
    return v.ok ? v.value.sheets[0].current?.viewers ?? null : null
  }
  const rowOne = () => tab!.rows.find(r => r[0] === 'rec-1')
  const minutes = (n: number) => { clockMs += n * 60_000 }
  /** An approved place an admin let the viewers-only records into, with one copied. */
  async function chosenAndCopied() {
    const d = approve()
    everyone = false; onlyViewers = true
    expect((await choose(true)).ok).toBe(true)
    expect((await copy())[0]).toMatchObject({ state: 'applied' })
    expect(rowOne()).toEqual(['rec-1', '架空商事の研修', 'B', 1200000])
    minutes(5)
    calls = { audience: 0, read: 0, write: 0 }; io = []; callers = []; written = []
    return d
  }

  it('until an admin chooses it nothing changes: such a record is not copied, no opener is looked at by the sweep, and the record\'s screen is told', async () => {
    approve()
    everyone = false; onlyViewers = true
    expect((await copy())[0]).toMatchObject({ state: 'refused', reason: 'narrow-record' })
    await service.sweep(CO)
    expect(calls).toMatchObject({ audience: 0, write: 0 })
    expect(service.statusOf(CO, 'sales', 'rec-1')).toEqual([])
    expect(service.leftOutOf(CO, 'sales', 'rec-1')).toEqual(['係数表'])
    expect(await viewers()).toBeNull()
  })

  it('chosen: it is copied and its place told; one narrowed any other way still is not', async () => {
    await chosenAndCopied()
    expect(service.statusOf(CO, 'sales', 'rec-1')).toEqual([{ label: '係数表', status: 'copied' }])
    expect(service.leftOutOf(CO, 'sales', 'rec-1')).toEqual([])
    expect(service.writtenAt(CO, 'sales', 'rec-1', 3, ['amount'])).toEqual(['係数表'])
    onlyViewers = false
    expect((await copy())[0]).toMatchObject({ state: 'applied', reason: 'cleared' })
    expect(rowOne()).toEqual(['rec-1', '', '', ''])
    expect(service.leftOutOf(CO, 'sales', 'rec-1')).toEqual([])
  })

  it('stopped, or the approval ended: the rows leave, and nothing more goes in', async () => {
    await chosenAndCopied()
    expect((await choose(false)).ok).toBe(true)
    expect(await service.sweep(CO)).toBe(1)
    expect(rowOne()).toEqual(['rec-1', '', '', ''])
    expect((await copy())[0]).toMatchObject({ reason: 'cleared' })
    expect(calls.audience).toBe(0)
    expect((await choose(true)).ok).toBe(true)
    await copy()
    expect(rowOne()![1]).toBe('架空商事の研修')
    await service.end(ADMIN, 'sales', 'forecast')
    expect(await service.sweep(CO)).toBe(1)
    expect(rowOne()).toEqual(['rec-1', '', '', ''])
  })

  it('a file opened to the whole company: found by the sweep, the choice is taken back and the rows leave; what every member reads goes on', async () => {
    const d = await chosenAndCopied()
    companyWide = true
    expect(await service.sweep(CO)).toBe(1)
    expect(rowOne()).toEqual(['rec-1', '', '', ''])
    expect(repo().destination(d.id)?.endedAt).toBeNull()
    expect(await viewers()).toMatchObject({ allowed: false, by: 'acb', reason: 'company-wide' })
    everyone = true
    expect((await copy())[0]).toMatchObject({ state: 'applied' })
  })

  it('a file opened to the whole company, found by a copy: that record is not written', async () => {
    await chosenAndCopied()
    companyWide = true; record!.version = 4; record!.fields = { confidence: 'A', amount: 5 }
    expect((await copy())[0]).toMatchObject({ state: 'refused', reason: 'narrow-record' })
    expect(calls.write).toBe(0)
    expect(await viewers()).toMatchObject({ allowed: false, reason: 'company-wide' })
  })

  for (const v of ['link', 'outside', 'new-group'] as const) {
    it(`a file found ${v} by the sweep: the approval ends and the rows leave, with no copy asked for`, async () => {
      const d = await chosenAndCopied()
      verdict = v
      expect(await service.sweep(CO)).toBe(1)
      expect(rowOne()).toEqual(['rec-1', '', '', ''])
      expect(repo().destination(d.id)).toMatchObject({ endReason: `audience-${v}`, endedBy: 'acb' })
    })
  }

  it('who opens it could not be told: nothing is emptied or ended, the admin sees why, and it is asked again only after a while', async () => {
    const d = await chosenAndCopied()
    audienceAnswer = { ok: false, kind: 'refused', reason: 'forbidden' }
    expect(await service.sweep(CO)).toBe(0)
    expect(callers).toEqual([{ userId: 'u-admin', ai: false }])
    minutes(5)
    await service.sweep(CO)
    expect(calls).toEqual({ audience: 1, read: 0, write: 0 })
    expect(await viewers()).toMatchObject({ allowed: true, unseen: 'unreadable' })
    minutes(10); audienceAnswer = null; verdict = 'unknown'
    await service.sweep(CO)
    expect(calls).toEqual({ audience: 2, read: 0, write: 0 })
    expect(await viewers()).toMatchObject({ unseen: 'audience-unknown' })
    minutes(16); verdict = 'company'
    await service.sweep(CO)
    expect(await viewers()).toMatchObject({ allowed: true, unseen: null })
    expect(repo().destination(d.id)?.endedAt).toBeNull()
    expect(rowOne()![1]).toBe('架空商事の研修')
  })

  it('hundreds of rows leave in one sweep: a read, a write and a read back per 200, only their own rows and ACB\'s columns; a row every member reads and a column a person added stay', async () => {
    const d = await chosenAndCopied()
    const ids = Array.from({ length: 450 }, (_, i) => `rec-x${String(i).padStart(3, '0')}`)
    for (const recordId of [...ids, 'rec-open']) repo().insertCopy({ id: `c-${recordId}`, destinationId: d.id, recordId, recordVersion: 1, state: 'applied', reason: null, cause: 'correct', actorKind: 'human', actorId: 'u-sato', runId: null, rowNumber: null, written: '[]', createdAt: TS, settledAt: TS })
    tab!.rows = [[...HEADER], ['rec-open', '全員が見る案件', 'A', 1], ...ids.map(id => [id, '架空の案件', 'B', 2]), ['手で足した行', 'メモ', '', '']]
    depsNow.everyoneReads = (_co, id) => id === 'rec-open'
    companyWide = true
    // Its reader changes while the write waits: that one stays, the rest still goes in the same sweep.
    let first = true
    depsNow.onlyViewersNarrow = () => true
    const reads = depsNow.everyoneReads
    duringWrite = () => { if (first) { first = false; depsNow.everyoneReads = (co, id) => id === ids[0] || reads(co, id) } }
    expect(await service.sweep(CO)).toBe(449)
    expect(tab!.rows[1]).toEqual(['rec-open', '全員が見る案件', 'A', 1])
    expect(tab!.rows[2]).toEqual([ids[0], '架空の案件', 'B', 2])
    expect(tab!.rows.slice(3, -1).every((r, i) => r[0] === ids[i + 1] && r.slice(1).every(c => c === ''))).toBe(true)
    expect(tab!.rows.at(-1)).toEqual(['手で足した行', 'メモ', '', ''])
    expect(calls.read).toBe(6)
    expect(calls.write).toBe(3)
    expect(written.flat().every(r => r.cells.length === HEADER.length)).toBe(true)
  })

  it('one call per file and sweep, however many changes of readers come in between', async () => {
    await chosenAndCopied()
    for (let i = 0; i < 5; i++) await service.sweep(CO)
    expect(calls).toEqual({ audience: 1, read: 0, write: 0 })
  })

  it('cannot be chosen for a file the whole company opens, one opened wider since, a business without viewers, or by someone who is not an admin', async () => {
    approve()
    companyWide = true
    expect(await choose(true)).toMatchObject({ ok: false, body: { code: 'SHEET_COMPANY_WIDE' } })
    companyWide = false; verdict = 'outside'
    expect(await choose(true)).toMatchObject({ ok: false, body: { code: 'SHEET_AUDIENCE_CHANGED' } })
    verdict = 'company'; viewersChosen = false
    expect(await choose(true)).toMatchObject({ ok: false, body: { code: 'SHEET_NO_VIEWERS' } })
    viewersChosen = true
    expect(await choose('yes')).toMatchObject({ ok: false, kind: 'bad-request' })
    duringAudience = () => { keeper = false }
    expect(await choose(true)).toMatchObject({ ok: false, kind: 'forbidden' })
    duringAudience = null; keeper = false; otherAdmins = new Set(['u-other'])
    expect(await service.chooseViewers({ userId: 'u-other', companyId: CO }, 'sales', 'forecast', true)).toMatchObject({ ok: false, body: { code: 'SHEET_KEEPER_GONE' } })
    expect(await viewers()).toBeNull()
  })

  it('chosen together with the file, in the one press; a file the whole company opens is then refused before anything is added', async () => {
    const link = 'https://docs.google.com/spreadsheets/d/file-new/edit'
    companyWide = true
    expect(await service.approve(ADMIN, 'sales', 'forecast', link, [], true)).toMatchObject({ ok: false, body: { code: 'SHEET_COMPANY_WIDE' } })
    expect(added.size).toBe(0)
    expect((await service.approve(ADMIN, 'sales', 'forecast', link, [])).ok).toBe(true)
    expect(await viewers()).toBeNull()
    await service.end(ADMIN, 'sales', 'forecast')
    companyWide = false
    expect((await service.approve(ADMIN, 'sales', 'forecast', link, [], true)).ok).toBe(true)
    expect(await viewers()).toMatchObject({ allowed: true, by: 'u-admin', reason: null })
  })

  describe('the records there already when it is chosen', () => {
    const many = Array.from({ length: 450 }, (_, i) => `rec-y${String(i).padStart(3, '0')}`)
    const plant = (ids: string[], at = TS) => { for (const id of ids) conn.prepare(`INSERT INTO records (company_id, id, type, title, created_at, updated_at) VALUES (?, ?, 'deal', '架空', ?, ?)`).run(CO, id, at, at) }
    const settled = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setImmediate(r)) }
    const keys = () => tab!.rows.slice(1).map(r => r[0])

    it('go in right after, 200 a call, each once, and the screen counts them; nothing goes in where nobody chose, nor one that came later', async () => {
      approve()
      everyone = false; onlyViewers = true
      plant(many)
      await service.sweep(CO)
      expect(calls).toEqual({ audience: 0, read: 0, write: 0 })
      minutes(1)
      expect((await choose(true)).ok).toBe(true)
      minutes(1)
      plant(['rec-z-later'], new Date(clockMs).toISOString())
      await settled()
      await service.sweep(CO)
      expect(keys()).toEqual(many)
      expect(calls.write).toBe(3)
      expect((await viewers())!.fill).toBeNull()
      minutes(20)
      await service.sweep(CO)
      expect(calls).toMatchObject({ read: 3, write: 3 })
      expect(conn.prepare('SELECT COUNT(*) AS n FROM sheet_copies').get()).toEqual({ n: 450 })
    })

    it('stopped, or the file opened wider, midway: the rest does not go in, and what went in leaves', async () => {
      for (const how of ['stopped', 'wider'] as const) {
        tab!.rows = []; companyWide = false
        const d = approve()
        everyone = false; onlyViewers = true
        if (how === 'stopped') plant(many)
        let writes = 0
        duringWrite = () => { if (++writes === 2 && how === 'stopped') repo().addViewerChoice(d.id, { allowed: false, by: 'u-admin', reason: null, at: TS }) }
        duringAudience = () => { if (how === 'wider' && writes === 1) companyWide = true }
        await choose(true)
        await settled()
        duringWrite = null; duringAudience = null
        expect(keys()).toEqual(many.slice(0, 200))
        expect(await viewers()).toMatchObject({ allowed: false, fill: null })
        await service.sweep(CO)
        expect(keys()).toEqual(many.slice(0, 200))
        expect(tab!.rows.slice(1).every(r => r.slice(1).every(c => c === ''))).toBe(true)
        await service.end(ADMIN, 'sales', 'forecast')
      }
    })

    it('stopped, or the approver no longer an admin, while a batch waits: not even what every member reads goes in by it', async () => {
      const d = approve()
      plant(many.slice(0, 3))
      duringWrite = () => { keeper = false }
      await choose(true)
      await settled()
      expect(keys()).toEqual([])
      duringWrite = () => { repo().addViewerChoice(d.id, { allowed: false, by: 'u-admin', reason: null, at: TS }) }
      keeper = true
      minutes(15); await service.sweep(CO)
      expect(keys()).toEqual([])
      duringWrite = null
      minutes(15); await service.sweep(CO)
      expect(keys()).toEqual([])
    })

    it('one changed while the batch waits is left to its own copy; a row there already is not doubled; a person\'s row stays', async () => {
      approve()
      everyone = false; onlyViewers = true
      plant(many.slice(0, 4))
      tab!.rows = [[...HEADER], [many[1]!, '架空商事の研修', 'C', 1], ['手で足した行', 'メモ', '', ''], [many[3]!, '架空商事の研修', 'B', 1200000]]
      let first = true
      duringWrite = () => { if (first) { first = false; depsNow.recordNow = (_co, id) => (id === many[0] ? { ...record!, version: 9 } : { ...record! }) } }
      await choose(true)
      await settled()
      expect(tab!.rows.slice(1)).toEqual([[many[1], '架空商事の研修', 'B', 1200000], ['手で足した行', 'メモ', '', ''], [many[3], '架空商事の研修', 'B', 1200000], [many[2], '架空商事の研修', 'B', 1200000]])
      // The one already right is not written again.
      expect(written.flat().some(r => value(r.cells[0]!) === many[3])).toBe(false)
    })

    it('the day\'s calls used up: said on the screen, not tried again at once, and it goes on from there', async () => {
      approve()
      everyone = false; onlyViewers = true
      plant(many.slice(0, 2))
      readAnswer = { ok: false, kind: 'not-sent', reason: 'over-cap' }
      await choose(true)
      await settled()
      expect((await viewers())!.fill).toEqual({ total: 2, done: 0, refused: 0, stopped: 'over-cap' })
      const tries = calls.read
      await service.sweep(CO)
      expect(calls.read).toBe(tries)
      audienceAnswer = { ok: false, kind: 'not-sent' as never, reason: 'over-cap' }
      minutes(15); await service.sweep(CO)
      expect(await viewers()).toMatchObject({ allowed: true, unseen: 'over-cap' })
      readAnswer = null; audienceAnswer = null
      minutes(15); await service.sweep(CO)
      expect(keys()).toEqual(many.slice(0, 2))
      expect((await viewers())!.fill).toBeNull()
    })

    it('one that cannot go in by itself is counted apart, and the rest goes', async () => {
      approve()
      everyone = false; onlyViewers = true
      plant(many.slice(0, 3))
      tab!.rows = [[...HEADER], [many[0]!, 'a', '', ''], [many[0]!, 'b', '', '']]
      await choose(true)
      await settled()
      expect((await viewers())!.fill).toEqual({ total: 3, done: 2, refused: 1, stopped: null })
    })

    it('a lost answer is not sent again blindly: read back, then settled', async () => {
      approve()
      everyone = false; onlyViewers = true
      plant(many.slice(0, 3))
      writeAnswer = { ok: false, kind: 'server-error', reason: 'http-500' }
      await choose(true)
      await settled()
      // It had not landed.
      writeAnswer = { ok: true }
      calls = { audience: 0, read: 0, write: 0 }
      minutes(5); await service.sweep(CO)
      expect(calls.write).toBe(0)
      minutes(10); await service.sweep(CO)
      expect(keys()).toEqual(many.slice(0, 3))
      expect(calls).toMatchObject({ write: 1, read: 2 })
    })
  })

  it('an approver no longer an admin right before a batch leaves: no row is emptied', async () => {
    await chosenAndCopied()
    everyone = false; onlyViewers = false
    duringWrite = () => { keeper = false }
    expect(await service.sweep(CO)).toBe(0)
    expect(rowOne()![1]).toBe('架空商事の研修')
    expect(copies()[0]).toMatchObject({ state: 'refused', reason: 'keeper-gone' })
  })

  it('looking at who opens the file and emptying are upkeep, apart from the admin\'s own day; copying is not', async () => {
    approve()
    everyone = false; onlyViewers = true
    upkeep = []
    await choose(true)
    await copy()
    expect(upkeep.length).toBeGreaterThan(0)
    expect(upkeep.some(Boolean)).toBe(false)
    minutes(15); upkeep = []
    companyWide = true
    expect(await service.sweep(CO)).toBe(1)
    expect(upkeep).toEqual([true, true, true, true])
  })

  it('rows sorted by someone while the emptying waits: the record still there is not called emptied, and goes at the next sweep', async () => {
    await chosenAndCopied()
    tab!.rows.push(['rec-open', '全員が見る案件', 'A', 1])
    onlyViewers = false
    // Between the read and the write the two rows change places: the other record's row is the one emptied.
    duringWrite = () => { duringWrite = null; tab!.rows = [tab!.rows[0]!, tab!.rows[2]!, tab!.rows[1]!] }
    expect(await service.sweep(CO)).toBe(0)
    expect(tab!.rows.some(r => r[0] === 'rec-1' && r[1] !== '')).toBe(true)
    expect(copies()[0]).toMatchObject({ state: 'failed', reason: 'row-moved' })
    expect(await service.sweep(CO)).toBe(1)
    expect(tab!.rows.some(r => r[0] === 'rec-1' && r[1] !== '')).toBe(false)
  })

  it('an emptying that cannot be read back is not called done: it is looked at again at the next sweep', async () => {
    await chosenAndCopied()
    onlyViewers = false
    duringWrite = () => { readAnswer = { ok: false, kind: 'server-error', reason: 'http-500' } }
    expect(await service.sweep(CO)).toBe(0)
    expect(copies()[0]).toMatchObject({ state: 'unknown', reason: 'not-checked' })
    duringWrite = null; readAnswer = null
    await service.sweep(CO)
    expect(copies()[0]).toMatchObject({ state: 'unchanged', reason: 'cleared' })
  })

  it('a choice is never rewritten, and belongs to its place\'s company', () => {
    const d = approve()
    repo().addViewerChoice(d.id, { allowed: true, by: 'u-admin', reason: null, at: TS })
    expect(() => conn.prepare('UPDATE sheet_viewer_choices SET allowed = 0').run()).toThrow(/never rewritten/)
    expect(() => source.forCompany('co-other').sheetCopies.addViewerChoice(d.id, { allowed: true, by: 'x', reason: null, at: TS })).toThrow()
  })
})

describe('the copy follows every change once the server is put together', () => {
  it('composition hands every record writer the hook and the hook to the copy service', () => {
    const src = readFileSync(resolve(__dirname, '../../src/composition.ts'), 'utf8')
    const plugins = readFileSync(resolve(__dirname, '../../src/composition/plugins.ts'), 'utf8')
    // The engine, the service writer and the outside writer (the plugins' part) each get recordWritten next to recordChanged.
    const hooked = (text: string) => text.match(/^ {4}recordChanged,\n {4}recordWritten,$/gm)?.length
    expect([hooked(src), hooked(plugins)]).toEqual([2, 1])
    expect(src).toMatch(/wirePluginServices\(\{[^}]*\brecordChanged, recordWritten,/)
    expect(src).toMatch(/followSheets = \(companyId, entry\) => sheetCopies\.follow\(companyId, entry\)/)
  })
})

