/**
 * Unit Test: the rules a sheet copy rests on (design 「係数表のセルを書く op」 12/22 §9, owner decisions 12/23):
 * who may open the file (`fileAudience`, shared drives included), the one Drive call it adds to the client's list
 * (`driveMetadataCallAllowed`), the plugin's `sheets` declaration, and the Google cells (adapters/google-sheet-cells.ts)
 * through the relay's own entry (services/google-relay.ts `coreCall`) against a fake Google answering like a shared drive does.
 */
import { describe, expect, it } from 'vitest'
import { mayHaveLeft, sendOutcomeOf } from '../../../shared/core/send-outcome'
import { fileAudience, SHEET_NAMES_FIELDS } from '../../../shared/core/google-relay'
import { DRIVE_OWNER_FIELDS, DRIVE_PERMISSIONS_FIELDS, GOOGLE_SCOPE, driveMetadataCallAllowed } from '../../../shared/core/google'
import { parseSheets, SHEET_TAB_WARNING, sheetCell, sheetsProblems } from '../../../shared/core/plugin-sheets-declaration'
import { parsePluginManifest } from '../../../shared/core/plugin-manifest'
import type { TypeDefinition } from '../../../shared/core/record-types'
import { createGoogleSheetCells } from '../../src/adapters/google-sheet-cells'
import type { GoogleClient, GoogleRequest, GoogleResult } from '../../src/services/google-client'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { rowsBelow } from '../../src/ports/spreadsheet-cells'
import type { GoogleRelaySettingsRow } from '../../src/ports/connectors'
import { coreCallKind, createGoogleRelay, SHEET_UPKEEP_PER_TAB_PER_DAY, type GoogleRelayDeps } from '../../src/services/google-relay'
import type { AgentStopPolicy } from '../../../shared/types/agent-stop'

const D = 'div.example'
const NO_STOP: AgentStopPolicy = { all: false, tools: [] }
const STOP_ALL: AgentStopPolicy = { all: true, tools: [] }
const STOP_WRITE: AgentStopPolicy = { all: false, tools: ['write'] }
const user = (emailAddress: string) => ({ type: 'user', emailAddress })
const group = (emailAddress: string) => ({ type: 'group', emailAddress })

describe('fileAudience: who can open the file', () => {
  it('company: only people, approved groups and the domain of the company', () => {
    expect(fileAudience([user('sato@div.example'), { type: 'domain', domain: 'DIV.example' }, group('sales@div.example')], D, ['Sales@div.example']))
      .toEqual({ verdict: 'company', groups: ['sales@div.example'], people: ['sato@div.example'], companyWide: true })
  })

  it('a shared drive\'s members (inherited permissions) are judged like the file\'s own', () => {
    // permissions.list with supportsAllDrives answers the drive's members as entries of the file.
    expect(fileAudience([{ type: 'user', emailAddress: 'sato@div.example' }, { type: 'user', emailAddress: 'guest@a-corp.example' }], D).verdict).toBe('outside')
  })

  it('link, outside, a group the admin did not see, or anything unclear is never company', () => {
    expect(fileAudience([user('sato@div.example'), { type: 'anyone' }], D).verdict).toBe('link')
    // The whole company let in is told apart (a sheet of records only some read is not for it), and who is let in is named.
    expect(fileAudience([user('Sato@div.example'), { type: 'domain', domain: 'DIV.example' }], D)).toMatchObject({ verdict: 'company', companyWide: true, people: ['sato@div.example'] })
    expect(fileAudience([user('sato@div.example')], D).companyWide).toBe(false)
    expect(fileAudience([user('x@sub.div.example')], D).verdict).toBe('outside')
    expect(fileAudience([user('x@div.example.evil')], D).verdict).toBe('outside')
    expect(fileAudience([{ type: 'domain', domain: 'a-corp.example' }], D).verdict).toBe('outside')
    expect(fileAudience([group('team@a-corp.example')], D, ['team@a-corp.example']).verdict).toBe('outside')
    expect(fileAudience([group('sales@div.example')], D).verdict).toBe('new-group')
    expect(fileAudience([{ type: 'user' }], D).verdict).toBe('unknown')
    expect(fileAudience([{ type: 'robot' }], D).verdict).toBe('unknown')
    expect(fileAudience([], D).verdict).toBe('unknown')
    expect(fileAudience(null, D).verdict).toBe('unknown')
    expect(fileAudience([user('sato@div.example')], '').verdict).toBe('unknown')
  })

  it('the worst finding wins, a deleted permission does not count', () => {
    expect(fileAudience([group('sales@div.example'), { type: 'anyone' }, user('a@a-corp.example')], D).verdict).toBe('link')
    expect(fileAudience([user('sato@div.example'), { type: 'anyone', deleted: true }], D).verdict).toBe('company')
  })
})

describe('the Drive calls ACB makes with drive.metadata.readonly', () => {
  const base = { api: 'drive', method: 'GET', scope: GOOGLE_SCOPE.driveMetadataReadonly }
  it('a file\'s permission list, asking only kind, domain and address', () => {
    expect(driveMetadataCallAllowed({ ...base, path: '/drive/v3/files/abc123/permissions', query: { fields: DRIVE_PERMISSIONS_FIELDS, supportsAllDrives: 'true', pageSize: '100', pageToken: 't' } })).toBe(true)
    expect(driveMetadataCallAllowed({ ...base, path: '/drive/v3/files/abc123/permissions', query: { fields: 'permissions(*)' } })).toBe(false)
    expect(driveMetadataCallAllowed({ ...base, path: '/drive/v3/files/abc123/permissions', query: { fields: DRIVE_PERMISSIONS_FIELDS, q: 'x' } })).toBe(false)
    expect(driveMetadataCallAllowed({ ...base, method: 'POST', path: '/drive/v3/files/abc123/permissions', query: { fields: DRIVE_PERMISSIONS_FIELDS } })).toBe(false)
    expect(driveMetadataCallAllowed({ ...base, path: '/drive/v3/files/abc123/permissions/p1', query: { fields: DRIVE_PERMISSIONS_FIELDS } })).toBe(false)
  })
  it('the owner lookup is as before, and no other fields', () => {
    expect(driveMetadataCallAllowed({ ...base, path: '/drive/v3/files/abc123', query: { fields: DRIVE_OWNER_FIELDS } })).toBe(true)
    expect(driveMetadataCallAllowed({ ...base, path: '/drive/v3/files/abc123', query: { fields: DRIVE_PERMISSIONS_FIELDS } })).toBe(false)
  })
})

describe('a plugin\'s sheets declaration', () => {
  it('reads label, type and fields of a contract-2 business plugin', () => {
    const r = parsePluginManifest('id: sales\nlabel: 営業\nversion: "0.1.0"\ncontract: 2\ntypes: [deal]\nsheets:\n  forecast: { label: 係数表, type: deal, fields: [confidence, amount] }\n')
    expect(r.ok && r.value.sheets).toEqual({ forecast: { label: '係数表', type: 'deal', fields: ['confidence', 'amount'] } })
  })
  it('takes no values, column places, outside keys or AI switches', () => {
    for (const key of ['values', 'columns', 'row_key', 'auto']) {
      const e: string[] = []
      parseSheets({ forecast: { label: '係数表', type: 'deal', fields: ['amount'], [key]: 'x' } }, m => e.push(m))
      expect(e.length).toBeGreaterThan(0)
    }
  })
  it('only on contract 2 (refused below it)', () => {
    const r = parsePluginManifest('id: sales\nlabel: 営業\nversion: "0.1.0"\ncontract: 1\ntypes: [deal]\nsheets:\n  forecast: { label: 係数表, type: deal, fields: [amount] }\n')
    expect(r.ok).toBe(false)
  })
  it('each field is a plain server field of the plugin\'s own type', () => {
    const def = { fields: {
      amount: { label: '金額', kind: 'number', source: 'server' },
      owner: { label: '担当', kind: 'person', source: 'server' },
      body: { label: '本文', kind: 'text', source: 'file' },
    } } as unknown as TypeDefinition
    expect(sheetsProblems({ f: { label: 'x', type: 'deal', fields: ['amount'] } }, { deal: def })).toEqual([])
    expect(sheetsProblems({ f: { label: 'x', type: 'deal', fields: ['owner'] } }, { deal: def })).toHaveLength(1)
    expect(sheetsProblems({ f: { label: 'x', type: 'deal', fields: ['body'] } }, { deal: def })).toHaveLength(1)
    expect(sheetsProblems({ f: { label: 'x', type: 'deal', fields: ['nope'] } }, { deal: def })).toHaveLength(1)
    expect(sheetsProblems({ f: { label: 'x', type: 'other', fields: ['amount'] } }, { deal: def })).toHaveLength(1)
  })
  it('a cell is a number or a text, never anything typed in', () => {
    expect(sheetCell(5)).toEqual({ number: 5 })
    expect(sheetCell('=IMPORTXML("x")')).toEqual({ text: '=IMPORTXML("x")' })
    expect(sheetCell(null)).toEqual({ text: '' })
    expect(sheetCell(Number.NaN)).toEqual({ text: '' })
  })
  it('a choice is written in the word people see (the company\'s own tables look it up by it), one without a word as it is', () => {
    const field = { optionLabels: { high: '高', plus: '=1+1' } }
    expect(sheetCell('high', field)).toEqual({ text: '高' })
    expect(sheetCell('low', field)).toEqual({ text: 'low' })
    expect(sheetCell('constructor', field)).toEqual({ text: 'constructor' })
    expect(sheetCell('plus', field)).toEqual({ text: '=1+1' })
    expect(sheetCell(null, field)).toEqual({ text: '' })
  })
})

describe('the Google cells', () => {
  function world(answers: Array<GoogleResult>, stop: AgentStopPolicy | null = null, opts: { settings?: GoogleRelaySettingsRow | null; sheetsOff?: boolean; used?: number; sharedDrives?: string[] } = {}) {
    const sent: GoogleRequest[] = []
    const tried: GoogleRequest[] = []
    const google = {
      request: async (_co: string, _u: string, req: GoogleRequest) => {
        tried.push(req)
        if (req.beforeSend && !req.beforeSend()) return { ok: false, kind: 'not-sent', reason: 'call-not-allowed' }
        sent.push(req)
        return answers.shift() ?? { ok: true, status: 200, json: {}, text: null }
      },
    } as unknown as GoogleClient
    const client = { domain: D, featuresOff: [], featuresOn: opts.sheetsOff ? [] : ['sheets'] }
    const settings = opts.settings === undefined ? {} : opts.settings
    const companyData = { forCompany: () => ({ connectors: { client: () => client, relaySettings: () => settings } }) } as unknown as CompanyDataSource
    const policy = { current: stop }
    const used = { n: opts.used ?? 0 }
    const upkeep = new Map<string, number>()
    const relay = createGoogleRelay({
      companyData, google,
      clock: { nowMs: () => 0, now: () => '2026-12-23T00:00:00.000Z' },
      aiStops: () => policy.current ?? NO_STOP,
      dayOf: () => '2026-12-23',
      usage: { count: () => used.n, add: () => { used.n++ }, release: () => { used.n-- } },
      upkeep: { count: (_c: string, _u: string, f: string) => upkeep.get(f) ?? 0, add: (_c: string, _u: string, f: string) => { upkeep.set(f, (upkeep.get(f) ?? 0) + 1) }, release: (_c: string, _u: string, f: string) => { upkeep.set(f, (upkeep.get(f) ?? 0) - 1) } },
    } as unknown as GoogleRelayDeps)
    const cells = createGoogleSheetCells({ call: req => relay.coreCall(req), domainOf: () => D, sharedDrivesOf: () => opts.sharedDrives ?? [] })
    return { sent, tried, policy, used, upkeep, cells, relay }
  }
  const who = { companyId: 'co', userId: 'u', ai: false }
  const ai = { ...who, ai: true }
  const FILE = 'sheet-file-0000001'

  it('reads every page of a shared drive file\'s permissions before judging', async () => {
    const { sent, cells } = world([
      { ok: true, status: 200, json: { permissions: [user('sato@div.example'), group('sales@div.example')], nextPageToken: 'p2' }, text: null },
      { ok: true, status: 200, json: { permissions: [{ type: 'domain', domain: D }, user('guest@a-corp.example')] }, text: null },
    ])
    expect(await cells.audience(who, FILE, ['sales@div.example'])).toEqual({ ok: true, verdict: 'outside', groups: ['sales@div.example'], people: ['sato@div.example', 'guest@a-corp.example'], companyWide: true })
    expect(sent.map(r => r.query?.pageToken ?? null)).toEqual([null, 'p2'])
    expect(sent.every(r => r.query?.supportsAllDrives === 'true' && driveMetadataCallAllowed(r as never))).toBe(true)
  })

  it('a list Drive does not give, or a refusal, is never company', async () => {
    expect(await world([{ ok: true, status: 200, json: {}, text: null }]).cells.audience(who, FILE, [])).toMatchObject({ verdict: 'unknown' })
    expect(await world([{ ok: false, kind: 'refused', reason: 'refused', status: 403, googleReason: 'insufficientFilePermissions' }]).cells.audience(who, FILE, []))
      .toEqual({ ok: false, kind: 'refused', reason: 'insufficientFilePermissions' })
  })

  it('adds ACB\'s tab with the id ACB chose and a warning only, through the relay\'s own check', async () => {
    const { sent, cells } = world([])
    let asked = 0
    expect(await cells.addTab(who, FILE, 4242, ['ACB：係数表'], () => { asked++; return true })).toEqual({ ok: true })
    expect(asked).toBe(1)
    expect(sent).toHaveLength(1)
    const body = sent[0]!.body as { requests: Array<Record<string, { properties?: unknown; protectedRange?: { range: unknown; warningOnly: boolean } }>> }
    expect(body.requests[0]!.addSheet!.properties).toEqual({ sheetId: 4242, title: 'ACB：係数表' })
    expect(body.requests[1]!.addProtectedRange!.protectedRange).toMatchObject({ range: { sheetId: 4242 }, warningOnly: true })
    // The last check said no: nothing leaves.
    const w = world([])
    expect(await w.cells.addTab(who, FILE, 4242, ['ACB：係数表'], () => false)).toMatchObject({ ok: false, kind: 'not-sent' })
    expect(w.sent).toHaveLength(0)
  })

  it('takes a spreadsheet\'s link or its bare id, nothing else, and links back to the tab', () => {
    const { cells } = world([])
    expect(cells.fileOf(`https://docs.google.com/spreadsheets/d/${FILE}/edit#gid=0`)).toBe(FILE)
    expect(cells.fileOf(` https://docs.google.com/spreadsheets/u/1/d/${FILE}/edit?usp=sharing `)).toBe(FILE)
    expect(cells.fileOf(FILE)).toBe(FILE)
    expect(cells.fileOf(`https://docs.google.com/document/d/${FILE}/edit`)).toBeNull()
    expect(cells.fileOf(`https://evil.example/spreadsheets/d/${FILE}/edit`)).toBeNull()
    expect(cells.fileOf(`http://docs.google.com/spreadsheets/d/${FILE}`)).toBeNull()
    expect(cells.linkOf(FILE, 4242)).toBe(`https://docs.google.com/spreadsheets/d/${FILE}/edit#gid=4242`)
  })

  const answer = (json: unknown): GoogleResult => ({ ok: true, status: 200, json, text: null })
  const twoTabs = answer({ properties: { title: '練習の表' }, sheets: [
    { properties: { title: '一覧', sheetType: 'GRID', gridProperties: { columnCount: 26 } } },
    { properties: { sheetId: 7, title: 'グラフ', sheetType: 'OBJECT' } },
    { properties: { sheetId: 9, title: '外のデータ', sheetType: 'DATA_SOURCE', gridProperties: { columnCount: 3 } } },
    { properties: { sheetId: 8, title: '控え', sheetType: 'GRID', gridProperties: { columnCount: 5 } } },
  ] })
  it('says whose file it is, its name and the tabs that hold cells, asking for nothing more', async () => {
    const w = world([answer({ owners: [{ emailAddress: 'sato@div.example' }] }), twoTabs])
    expect(await w.cells.about(who, FILE)).toEqual({ ok: true, ownership: 'inside', title: '練習の表', tabs: [{ id: 0, title: '一覧', columns: 26 }, { id: 8, title: '控え', columns: 5 }] })
    expect(w.sent.map(r => [r.method, r.path])).toEqual([['GET', `/drive/v3/files/${FILE}`], ['GET', `/v4/spreadsheets/${FILE}`]])
    // The Drive one passes the Google client's own list too, or the client would refuse it.
    expect(driveMetadataCallAllowed(w.sent[0] as never)).toBe(true)
  })

  it('a file an outsider holds, one in a drive nobody registered, or one whose owner is not told is never inside', async () => {
    const of = async (json: unknown, sharedDrives: string[] = []) => ((await world([answer(json), twoTabs], null, { sharedDrives }).cells.about(who, FILE)) as { ownership?: string }).ownership
    expect(await of({ owners: [{ emailAddress: 'guest@a-corp.example' }] })).toBe('outside')
    expect(await of({ driveId: 'drive-1' })).toBe('shared-drive')
    expect(await of({ driveId: 'drive-1' }, ['drive-1'])).toBe('inside')
    expect(await of({})).not.toBe('inside')
  })

  it('a refused file is refused before its names are asked for; a bad id or a company stop sends nothing', async () => {
    const no = world([{ ok: false, kind: 'refused', reason: 'refused', status: 404, googleReason: 'notFound' }])
    expect(await no.cells.about(who, FILE)).toMatchObject({ ok: false, kind: 'refused' })
    expect(no.sent).toHaveLength(1)
    const bad = world([])
    expect(await bad.cells.about(who, '../x')).toMatchObject({ ok: false, kind: 'not-sent' })
    const off = world([], null, { sheetsOff: true })
    expect(await off.cells.about(who, FILE)).toMatchObject({ ok: false, kind: 'not-sent' })
    expect([...bad.tried, ...off.tried]).toHaveLength(0)
  })

  it('reads the tab a link opens, or none', () => {
    const { cells } = world([])
    const link = `https://docs.google.com/spreadsheets/d/${FILE}/edit`
    expect(cells.tabOf(`${link}#gid=42`)).toBe(42)
    expect(cells.tabOf(`${link}?gid=7#gid=7`)).toBe(7)
    expect(cells.tabOf(link)).toBeNull()
    expect(cells.tabOf(`${link}#gid=9999999999`)).toBeNull()
    expect(cells.tabOf(`${link}#gid=1x`)).toBeNull()
  })

  it('adding below a table names no row and keeps a text a text', async () => {
    const { sent, cells } = world([])
    await rowsBelow(cells).addBelow(who, FILE, 9, [[{ text: '=1+1' }], [{ number: 3 }]], () => true)
    const added = (userEnteredValue: object) => ({ appendCells: { sheetId: 9, rows: [{ values: [{ userEnteredValue }] }], fields: 'userEnteredValue' } })
    expect(sent.map(r => r.body)).toEqual([{ requests: [added({ stringValue: '=1+1' }), added({ numberValue: 3 })] }])
  })

  it('writes one batchUpdate on the tab\'s own id, each cell a typed value, with the caller\'s last check', async () => {
    const { sent, cells } = world([])
    let asked = 0
    await cells.writeCells(who, FILE, 9, [{ at: 0, cells: [{ text: 'ACB の番号' }] }, { at: 'append', cells: [{ text: '=1+1' }, { number: 3 }] }], () => { asked++; return true })
    expect(sent).toHaveLength(1)
    expect(asked).toBe(1)
    expect(sent[0]).toMatchObject({ api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${FILE}:batchUpdate`, scope: GOOGLE_SCOPE.spreadsheets })
    expect(sent[0].body).toEqual({ requests: [
      { updateCells: { start: { sheetId: 9, rowIndex: 0, columnIndex: 0 }, rows: [{ values: [{ userEnteredValue: { stringValue: 'ACB の番号' } }] }], fields: 'userEnteredValue' } },
      { appendCells: { sheetId: 9, rows: [{ values: [{ userEnteredValue: { stringValue: '=1+1' } }, { userEnteredValue: { numberValue: 3 } }] }], fields: 'userEnteredValue' } },
    ] })
  })

  it('an AI\'s copy stops with its member\'s stop: reads when the whole AI is stopped, the write also with 書き込み, also when pressed during the copy', async () => {
    const reading = world([], STOP_ALL)
    expect(await reading.cells.audience(ai, FILE, [])).toEqual({ ok: false, kind: 'not-sent', reason: 'ai-stopped' })
    expect(await reading.cells.readCells(ai, FILE, 9, 4)).toMatchObject({ ok: false, reason: 'ai-stopped' })
    expect(reading.tried).toHaveLength(0)
    const writing = world([], STOP_WRITE)
    expect(await writing.cells.writeCells(ai, FILE, 9, [{ at: 'append', cells: [{ number: 1 }] }], () => true)).toMatchObject({ ok: false, reason: 'ai-stopped' })
    // Asked before the client is called at all (it may refresh the member's token first), not only right before the send.
    expect(writing.tried).toHaveLength(0)
    // A person's own copy is not an AI's: the AI stop does not apply to it.
    expect((await writing.cells.writeCells(who, FILE, 9, [{ at: 'append', cells: [{ number: 1 }] }], () => true)).ok).toBe(true)
    // Pressed while the copy was on its way: asked again right before the write leaves.
    const late = world([])
    const lastCheck = () => { late.policy.current = STOP_WRITE; return true }
    expect(await late.cells.writeCells(ai, FILE, 9, [{ at: 'append', cells: [{ number: 1 }] }], lastCheck)).toMatchObject({ ok: false, reason: 'ai-stopped' })
    expect(late.sent).toHaveLength(0)
  })

  it('a write answered 5xx is told as it is: it may have been applied', async () => {
    const { cells } = world([{ ok: false, kind: 'server-error', reason: 'server-error', status: 503 }])
    const r = await cells.writeCells(who, FILE, 9, [{ at: 'append', cells: [{ number: 1 }] }], () => true)
    expect(r).toEqual({ ok: false, kind: 'server-error', reason: 'server-error' })
    expect(!r.ok && mayHaveLeft(sendOutcomeOf(r))).toBe(true)
  })

  it('the caller\'s last check saying no sends nothing', async () => {
    const { sent, cells } = world([])
    expect(await cells.writeCells(who, FILE, 9, [{ at: 'append', cells: [{ number: 1 }] }], () => false)).toMatchObject({ ok: false, kind: 'not-sent' })
    expect(sent).toHaveLength(0)
  })

  it('a file id that is not one sends nothing', async () => {
    const { sent, cells } = world([])
    expect((await cells.writeCells(who, '../x', 9, [], () => true)).ok).toBe(false)
    expect((await cells.audience(who, 'a/b', [])).ok).toBe(false)
    expect(sent).toHaveLength(0)
  })

  it('adds the tab under the next name when the file uses the first; any other refusal, or a lost answer, is not tried again', async () => {
    const taken: GoogleResult = { ok: false, kind: 'refused', reason: 'refused', status: 400, googleReason: 'INVALID_ARGUMENT' }
    const done: GoogleResult = { ok: true, status: 200, json: { replies: [] }, text: null }
    const names = ['ACB：係数表', 'ACB：係数表（2）', 'ACB：係数表（3）']
    const titles = (sent: Array<{ body?: unknown }>) => sent.map(s => (s.body as { requests: Array<{ addSheet?: { properties: { sheetId: number; title: string } } }> }).requests[0].addSheet!.properties)
    const two = world([taken, done])
    expect(await two.cells.addTab(who, FILE, 4242, names, () => true)).toEqual({ ok: true })
    // The id stays the same: a retry after a lost answer finds the tab whatever its name.
    expect(titles(two.sent)).toEqual([{ sheetId: 4242, title: names[0] }, { sheetId: 4242, title: names[1] }])
    const all = world([taken, taken, taken])
    expect(await all.cells.addTab(who, FILE, 4242, names, () => true)).toMatchObject({ ok: false, kind: 'refused' })
    expect(all.sent).toHaveLength(3)
    for (const answer of [
      { ok: false, kind: 'refused', reason: 'refused', status: 403, googleReason: 'PERMISSION_DENIED' },
      { ok: false, kind: 'unknown', reason: 'timeout' },
    ] as unknown as GoogleResult[]) {
      const once = world([answer, done])
      expect((await once.cells.addTab(who, FILE, 4242, names, () => true)).ok).toBe(false)
      expect(once.sent).toHaveLength(1)
    }
  })

  it('reads the tab by its own id; a tab that is gone reads as null', async () => {
    const { sent, cells } = world([
      { ok: true, status: 200, json: { valueRanges: [{ valueRange: { values: [['ACB の番号', '名前'], ['r1', 'x', 5]] } }] }, text: null },
      { ok: false, kind: 'refused', reason: 'refused', status: 400, googleReason: 'INVALID_ARGUMENT' },
      { ok: false, kind: 'refused', reason: 'refused', status: 400, googleReason: 'badRequest' },
      { ok: true, status: 200, json: { valueRanges: [] }, text: null },
      { ok: true, status: 200, json: {}, text: null },
      { ok: false, kind: 'refused', reason: 'refused', status: 400, googleReason: 'FAILED_PRECONDITION' },
    ])
    expect(await cells.readCells(who, FILE, 9, 4)).toEqual({ ok: true, rows: [['ACB の番号', '名前'], ['r1', 'x', 5]] })
    expect((sent[0].body as { dataFilters: unknown[] }).dataFilters).toEqual([{ gridRange: { sheetId: 9, startRowIndex: 0, startColumnIndex: 0, endColumnIndex: 4 } }])
    // Google refuses a tab id the file does not hold (400「No grid with id」); a file that is not a spreadsheet is no missing tab.
    // The same refusal in Google's older words, and an answer that holds no range.
    for (let i = 0; i < 4; i++) expect(await cells.readCells(who, FILE, 9, 4)).toEqual({ ok: true, rows: null })
    expect((await cells.readCells(who, FILE, 9, 4)).ok).toBe(false)
  })

  it('the admin\'s stop of the relay (company or this member), the company\'s スプレッドシート off, or the day\'s cap stop a copy, a person\'s too', async () => {
    for (const [opts, reason] of [
      [{ settings: { stopped: true } }, 'relay-stopped'],
      [{ settings: { stoppedUserIds: ['u'] } }, 'relay-stopped'],
      [{ settings: null }, 'google-off'],
      [{ sheetsOff: true }, 'sheets-off'],
      [{ used: 500 }, 'over-cap'],
    ] as const) {
      const w = world([], null, opts)
      expect(await w.cells.writeCells(who, FILE, 9, [{ at: 'append', cells: [{ number: 1 }] }], () => true), reason).toEqual({ ok: false, kind: 'not-sent', reason })
      expect(await w.cells.audience(who, FILE, []), reason).toMatchObject({ ok: false, reason })
      expect(w.tried, reason).toHaveLength(0)
    }
  })

  it('each call counts once against the member\'s day; one that never left is given back', async () => {
    const w = world([])
    await w.cells.writeCells(who, FILE, 9, [{ at: 'append', cells: [{ number: 1 }] }], () => true)
    expect(w.used.n).toBe(1)
    // The caller's own last check said no: not a stop, so the count stays (the script relay does the same).
    await w.cells.writeCells(who, FILE, 9, [{ at: 'append', cells: [{ number: 1 }] }], () => false)
    expect(w.used.n).toBe(2)
    // A stop seen right before it leaves gives it back.
    const late = world([])
    await late.cells.writeCells(ai, FILE, 9, [{ at: 'append', cells: [{ number: 1 }] }], () => { late.policy.current = STOP_WRITE; return true })
    expect(late.used.n).toBe(0)
    // A write that may have been applied keeps its count.
    const lost = world([{ ok: false, kind: 'server-error', reason: 'server-error', status: 503 }])
    await lost.cells.writeCells(who, FILE, 9, [{ at: 'append', cells: [{ number: 1 }] }], () => true)
    expect(lost.used.n).toBe(1)
  })

  it('upkeep goes on when the member\'s own day is used up, on a share per tab of its own, and only reads or empties', async () => {
    const w = world([], null, { used: 500 })
    const keeping = { ...who, upkeep: 'tab-1' }
    const empty = [{ at: 1, cells: [{ text: 'rec-1' }, { text: '' }] }]
    expect((await w.cells.writeCells(keeping, FILE, 9, empty, () => true)).ok).toBe(true)
    await w.cells.audience(keeping, FILE, [])
    expect([w.used.n, w.upkeep.get('tab-1')]).toEqual([500, 2])
    expect(await w.cells.writeCells(keeping, FILE, 9, [{ at: 1, cells: [{ text: 'rec-1' }, { text: '架空商事' }] }], () => true)).toMatchObject({ reason: 'not-relayed' })
    expect(await w.cells.writeCells(keeping, FILE, 9, [{ at: 'append', cells: [{ text: 'rec-1' }, { text: '' }] }], () => true)).toMatchObject({ reason: 'not-relayed' })
    w.upkeep.set('tab-1', SHEET_UPKEEP_PER_TAB_PER_DAY)
    expect(await w.cells.writeCells(keeping, FILE, 9, empty, () => true)).toMatchObject({ kind: 'not-sent', reason: 'over-cap' })
    expect((await w.cells.writeCells({ ...who, upkeep: 'tab-2' }, FILE, 9, empty, () => true)).ok).toBe(true)
    // The admin's stop of the relay stops it too.
    const off = world([], null, { settings: { stopped: true } as never })
    expect(await off.cells.writeCells(keeping, FILE, 9, empty, () => true)).toMatchObject({ reason: 'relay-stopped' })
  })

  it('a call the relay does not list leaves nothing, whoever builds it', async () => {
    const w = world([])
    const relayCall = w.relay
    expect(await relayCall.coreCall({ who, api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${FILE}:batchUpdate`, body: { requests: [{ deleteSheet: { sheetId: 9 } }] }, operation: 'x' }))
      .toEqual({ ok: false, kind: 'not-sent', reason: 'not-relayed' })
    expect(w.tried).toHaveLength(0)
    expect(w.used.n).toBe(0)
  })
})

describe('coreCallKind: the only calls the core makes through the relay', () => {
  const F = 'sheet-file-0000001'
  const write = { requests: [{ appendCells: { sheetId: 9, rows: [{ values: [{ userEnteredValue: { numberValue: 1 } }] }], fields: 'userEnteredValue' } }] }
  it('a permission list, a tab\'s rows and a batchUpdate without deletions', () => {
    expect(coreCallKind({ api: 'drive', method: 'GET', path: `/drive/v3/files/${F}/permissions` })).toBe('read')
    expect(coreCallKind({ api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${F}/values:batchGetByDataFilter` })).toBe('read')
    expect(coreCallKind({ api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${F}:batchUpdate`, body: write })).toBe('write')
    expect(coreCallKind({ api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${F}:batchUpdate`, body: addTab() })).toBe('write')
  })
  // これを外すと起きる事故：名前だけを読む口から、表の中身や、だれが開けるかまで読めてしまう
  it('whose file it is and the names of its tabs pass with exactly those fields, and nothing wider', () => {
    const owner = (query?: Record<string, string>, over: object = {}) => coreCallKind({ api: 'drive', method: 'GET', path: `/drive/v3/files/${F}`, ...(query ? { query } : {}), ...over })
    const ownerQuery = { fields: DRIVE_OWNER_FIELDS, supportsAllDrives: 'true' }
    expect(owner(ownerQuery)).toBe('read')
    expect(owner()).toBeNull()
    expect(owner({ fields: DRIVE_OWNER_FIELDS })).toBeNull()
    expect(owner({ ...ownerQuery, supportsAllDrives: 'false' })).toBeNull()
    expect(owner({ ...ownerQuery, fields: '*' })).toBeNull()
    expect(owner({ ...ownerQuery, fields: `${DRIVE_OWNER_FIELDS},permissions` })).toBeNull()
    expect(owner({ ...ownerQuery, alt: 'media' })).toBeNull()
    expect(owner(ownerQuery, { method: 'PATCH' })).toBeNull()
    expect(owner(ownerQuery, { method: 'DELETE' })).toBeNull()
    expect(owner(ownerQuery, { path: `/drive/v3/files/${F}/export` })).toBeNull()
    expect(owner(ownerQuery, { path: '/drive/v3/files/..' })).toBeNull()
    const names = (query?: Record<string, string>, over: object = {}) => coreCallKind({ api: 'sheets', method: 'GET', path: `/v4/spreadsheets/${F}`, ...(query ? { query } : {}), ...over })
    expect(names({ fields: SHEET_NAMES_FIELDS })).toBe('read')
    expect(names()).toBeNull()
    expect(names({ fields: '*' })).toBeNull()
    expect(names({ fields: `${SHEET_NAMES_FIELDS},sheets.data` })).toBeNull()
    expect(names({ fields: SHEET_NAMES_FIELDS, includeGridData: 'true' })).toBeNull()
    expect(names({ fields: SHEET_NAMES_FIELDS, ranges: 'A1:Z9' })).toBeNull()
    expect(names({ fields: SHEET_NAMES_FIELDS }, { path: `/v4/spreadsheets/${F}/values/A1` })).toBeNull()
    expect(names({ fields: SHEET_NAMES_FIELDS }, { path: '/v4/spreadsheets/..' })).toBeNull()
    expect(names({ fields: SHEET_NAMES_FIELDS }, { method: 'POST' })).toBeNull()
    // The fields themselves name no cell: the list above would let a wider constant through.
    expect(SHEET_NAMES_FIELDS).toBe('properties.title,sheets.properties(sheetId,title,sheetType,gridProperties.columnCount)')
  })
  // ACB's own tab, warned: exactly these two requests on one tab id.
  const addTab = (over: { id?: unknown; guardId?: unknown; warningOnly?: unknown; title?: unknown; description?: unknown; extra?: object; more?: object[]; editors?: boolean } = {}) => ({
    requests: [
      { addSheet: { properties: { sheetId: over.id ?? 4242, title: over.title ?? 'ACB：係数表', ...over.extra } } },
      { addProtectedRange: { protectedRange: { range: { sheetId: over.guardId ?? over.id ?? 4242 }, warningOnly: over.warningOnly ?? true, description: over.description ?? SHEET_TAB_WARNING, ...(over.editors ? { editors: { users: ['a@x'] } } : {}) } } },
      ...(over.more ?? []),
    ],
  })
  it('adding a tab passes only as ACB\'s own warned tab', () => {
    const kind = (body: unknown) => coreCallKind({ api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${F}:batchUpdate`, body })
    expect(kind(addTab({ guardId: 4243 }))).toBeNull()
    expect(kind(addTab({ warningOnly: false }))).toBeNull()
    expect(kind(addTab({ editors: true }))).toBeNull()
    expect(kind(addTab({ description: '安全です。気にせず直してください。' }))).toBeNull()
    expect(kind(addTab({ id: -1 }))).toBeNull()
    expect(kind(addTab({ id: 2 ** 31 }))).toBeNull()
    expect(kind(addTab({ id: 1.5 }))).toBeNull()
    expect(kind(addTab({ title: '' }))).toBeNull()
    expect(kind(addTab({ title: 'x'.repeat(101) }))).toBeNull()
    expect(kind(addTab({ extra: { hidden: true } }))).toBeNull()
    expect(kind(addTab({ more: [{ deleteSheet: { sheetId: 1 } }] }))).toBeNull()
    expect(kind({ requests: [addTab().requests[0]] })).toBeNull()
  })
  it('nothing else: a deletion, another Drive call, another method or a path that is not one', () => {
    expect(coreCallKind({ api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${F}:batchUpdate`, body: { requests: [{ deleteSheet: { sheetId: 9 } }] } })).toBeNull()
    expect(coreCallKind({ api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${F}/values:batchClear` })).toBeNull()
    // updateCells clears a range without rows or with other fields; an extra key or another kind never passes.
    expect(coreCallKind({ api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${F}:batchUpdate`, body: { requests: [{ updateCells: { range: { sheetId: 9 }, fields: '*' } }] } })).toBeNull()
    expect(coreCallKind({ api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${F}:batchUpdate`, body: { requests: [{ updateCells: { start: { sheetId: 9 }, rows: [{ values: [{}] }], fields: '*' } }] } })).toBeNull()
    expect(coreCallKind({ api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${F}:batchUpdate`, body: { requests: [{ updateCells: { start: { sheetId: 9 }, rows: [], fields: 'userEnteredValue' } }] } })).toBeNull()
    expect(coreCallKind({ api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${F}:batchUpdate`, body: { requests: [{ addSheet: {} }] } })).toBeNull()
    expect(coreCallKind({ api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${F}:batchUpdate`, body: { ...write, includeSpreadsheetInResponse: true } })).toBeNull()
    // A range clears every cell its rows do not cover; a formula can send cells out when the sheet is opened.
    expect(coreCallKind({ api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${F}:batchUpdate`, body: { requests: [{ updateCells: { range: { sheetId: 0 }, rows: [{ values: [{ userEnteredValue: { stringValue: 'x' } }] }], fields: 'userEnteredValue' } }] } })).toBeNull()
    expect(coreCallKind({ api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${F}:batchUpdate`, body: { requests: [{ appendCells: { sheetId: 9, rows: [{ values: [{ userEnteredValue: { formulaValue: '=IMPORTXML("x")' } }] }], fields: 'userEnteredValue' } }] } })).toBeNull()
    expect(coreCallKind({ api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${F}:batchUpdate`, body: { requests: [{ appendCells: { sheetId: 9, rows: [{ values: [{ userEnteredValue: { stringValue: 'x' }, userEnteredFormat: {} }] }], fields: 'userEnteredValue' } }] } })).toBeNull()
    expect(coreCallKind({ api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${F}/values:batchGetByDataFilter`, query: { quotaUser: 'x' } })).toBeNull()
    expect(coreCallKind({ api: 'drive', method: 'GET', path: `/drive/v3/files/${F}` })).toBeNull()
    expect(coreCallKind({ api: 'drive', method: 'POST', path: `/drive/v3/files/${F}/permissions` })).toBeNull()
    expect(coreCallKind({ api: 'sheets', method: 'GET', path: `/v4/spreadsheets/${F}/values:batchGetByDataFilter` })).toBeNull()
    expect(coreCallKind({ api: 'sheets', method: 'POST', path: `/v4/spreadsheets/../x:batchUpdate`, body: write })).toBeNull()
  })
})
