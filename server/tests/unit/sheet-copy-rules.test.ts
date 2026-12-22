/**
 * Unit Test: the rules a sheet copy rests on (design 「係数表のセルを書く op」 12/22 §9, owner decisions 12/23):
 * who may open the file (`fileAudience`, shared drives included), the one Drive call it adds to the client's list
 * (`driveMetadataCallAllowed`), the plugin's `sheets` declaration, and the Google cells (adapters/google-sheet-cells.ts)
 * against a fake Google answering like a shared drive does.
 */
import { describe, expect, it } from 'vitest'
import { fileAudience } from '../../../shared/core/google-relay'
import { DRIVE_OWNER_FIELDS, DRIVE_PERMISSIONS_FIELDS, GOOGLE_SCOPE, driveMetadataCallAllowed } from '../../../shared/core/google'
import { parseSheets, sheetCell, sheetsProblems } from '../../../shared/core/plugin-sheets-declaration'
import { parsePluginManifest } from '../../../shared/core/plugin-manifest'
import type { TypeDefinition } from '../../../shared/core/record-types'
import { createGoogleSheetCells } from '../../src/adapters/google-sheet-cells'
import type { GoogleClient, GoogleRequest, GoogleResult } from '../../src/services/google-client'
import type { CompanyDataSource } from '../../src/ports/company-data'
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
      .toEqual({ verdict: 'company', groups: ['sales@div.example'] })
  })

  it('a shared drive\'s members (inherited permissions) are judged like the file\'s own', () => {
    // permissions.list with supportsAllDrives answers the drive's members as entries of the file.
    expect(fileAudience([{ type: 'user', emailAddress: 'sato@div.example' }, { type: 'user', emailAddress: 'guest@a-corp.example' }], D).verdict).toBe('outside')
  })

  it('link, outside, a group the admin did not see, or anything unclear is never company', () => {
    expect(fileAudience([user('sato@div.example'), { type: 'anyone' }], D).verdict).toBe('link')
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
})

describe('the Google cells', () => {
  function world(answers: Array<GoogleResult>, stop: AgentStopPolicy | null = null) {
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
    const companyData = { forCompany: () => ({ connectors: { client: () => ({ domain: D }) } }) } as unknown as CompanyDataSource
    const policy = { current: stop }
    return { sent, tried, policy, cells: createGoogleSheetCells({ google, companyData, aiStops: () => policy.current ?? NO_STOP }) }
  }
  const who = { companyId: 'co', userId: 'u', ai: false }
  const ai = { ...who, ai: true }
  const FILE = 'sheet-file-0000001'

  it('reads every page of a shared drive file\'s permissions before judging', async () => {
    const { sent, cells } = world([
      { ok: true, status: 200, json: { permissions: [user('sato@div.example'), group('sales@div.example')], nextPageToken: 'p2' }, text: null },
      { ok: true, status: 200, json: { permissions: [{ type: 'domain', domain: D }, user('guest@a-corp.example')] }, text: null },
    ])
    expect(await cells.audience(who, FILE, ['sales@div.example'])).toEqual({ ok: true, verdict: 'outside', groups: ['sales@div.example'] })
    expect(sent.map(r => r.query?.pageToken ?? null)).toEqual([null, 'p2'])
    expect(sent.every(r => r.query?.supportsAllDrives === 'true' && driveMetadataCallAllowed(r as never))).toBe(true)
  })

  it('a list Drive does not give, or a refusal, is never company', async () => {
    expect(await world([{ ok: true, status: 200, json: {}, text: null }]).cells.audience(who, FILE, [])).toMatchObject({ verdict: 'unknown' })
    expect(await world([{ ok: false, kind: 'refused', reason: 'refused', status: 403, googleReason: 'insufficientFilePermissions' }]).cells.audience(who, FILE, []))
      .toEqual({ ok: false, kind: 'refused', reason: 'insufficientFilePermissions' })
  })

  it('writes one batchUpdate on the tab\'s own id, each cell a typed value, with the caller\'s last check', async () => {
    const { sent, cells } = world([])
    let asked = 0
    await cells.write(who, FILE, 9, [{ at: 0, cells: [{ text: 'ACB の番号' }] }, { at: 'append', cells: [{ text: '=1+1' }, { number: 3 }] }], () => { asked++; return true })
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
    expect(await reading.cells.readTab(ai, FILE, 9, 4)).toMatchObject({ ok: false, reason: 'ai-stopped' })
    expect(reading.tried).toHaveLength(0)
    const writing = world([], STOP_WRITE)
    expect(await writing.cells.write(ai, FILE, 9, [{ at: 'append', cells: [{ number: 1 }] }], () => true)).toMatchObject({ ok: false, reason: 'ai-stopped' })
    // Asked before the client is called at all (it may refresh the member's token first), not only right before the send.
    expect(writing.tried).toHaveLength(0)
    // A person's own copy is not an AI's: the AI stop does not apply to it.
    expect((await writing.cells.write(who, FILE, 9, [{ at: 'append', cells: [{ number: 1 }] }], () => true)).ok).toBe(true)
    // Pressed while the copy was on its way: asked again right before the write leaves.
    const late = world([])
    const lastCheck = () => { late.policy.current = STOP_WRITE; return true }
    expect(await late.cells.write(ai, FILE, 9, [{ at: 'append', cells: [{ number: 1 }] }], lastCheck)).toMatchObject({ ok: false, reason: 'ai-stopped' })
    expect(late.sent).toHaveLength(0)
  })

  it('a write answered 5xx is unknown (it may have been applied), never failed', async () => {
    const { cells } = world([{ ok: false, kind: 'server-error', reason: 'server-error', status: 503 }])
    expect(await cells.write(who, FILE, 9, [{ at: 'append', cells: [{ number: 1 }] }], () => true)).toEqual({ ok: false, kind: 'unknown', reason: 'server-error' })
  })

  it('the caller\'s last check saying no sends nothing', async () => {
    const { sent, cells } = world([])
    expect(await cells.write(who, FILE, 9, [{ at: 'append', cells: [{ number: 1 }] }], () => false)).toMatchObject({ ok: false, kind: 'not-sent' })
    expect(sent).toHaveLength(0)
  })

  it('a file id that is not one sends nothing', async () => {
    const { sent, cells } = world([])
    expect((await cells.write(who, '../x', 9, [], () => true)).ok).toBe(false)
    expect((await cells.audience(who, 'a/b', [])).ok).toBe(false)
    expect(sent).toHaveLength(0)
  })

  it('reads the tab by its own id; a tab that is gone reads as null', async () => {
    const { sent, cells } = world([
      { ok: true, status: 200, json: { valueRanges: [{ valueRange: { values: [['ACB の番号', '名前'], ['r1', 'x', 5]] } }] }, text: null },
      { ok: true, status: 200, json: { valueRanges: [] }, text: null },
    ])
    expect(await cells.readTab(who, FILE, 9, 4)).toEqual({ ok: true, rows: [['ACB の番号', '名前'], ['r1', 'x', 5]] })
    expect((sent[0].body as { dataFilters: unknown[] }).dataFilters).toEqual([{ gridRange: { sheetId: 9, startRowIndex: 0, startColumnIndex: 0, endColumnIndex: 4 } }])
    expect(await cells.readTab(who, FILE, 9, 4)).toEqual({ ok: true, rows: null })
  })
})
