/**
 * The cells of ACB's own tab (ports/sheet-cells.ts) through the one Google client (services/google-client.ts), with the
 * member's own Google permission — never a stored company key — so every Google switch applies (operator stop,
 * company Google off, the company's スプレッドシート off, the member's grant gone, stopped or turned off).
 *
 * The calls, and nothing else:
 * - who may open the file: `GET /drive/v3/files/<id>/permissions` (`supportsAllDrives`: a shared drive's members come
 *   as inherited permissions), every page, judged by `fileAudience`;
 * - the tab's rows: `values:batchGetByDataFilter` on the tab's own id (a rename does not move it), stored values;
 * - a write: one `batchUpdate` of `updateCells` / `appendCells` on that tab, each cell a typed value (a text is never
 *   read as a formula), `beforeSend` asked right before it leaves.
 * An AI's copy (`caller.ai`) asks the member's emergency stop before each call and again right before a write leaves:
 * a read stops with the relay's read path, a write with its write path (書き込み stops it).
 */
import { aiStopCovers } from '../../shared/core/agent-stop'
import type { AgentStopPolicy } from '../../shared/types/agent-stop'
import { DRIVE_PERMISSIONS_FIELDS, GOOGLE_SCOPE } from '../../shared/core/google'
import { fileAudience } from '../../shared/core/google-relay'
import type { SheetCell } from '../../shared/core/plugin-sheets-declaration'
import type { CompanyDataSource } from '../ports/company-data'
import type { SheetCallFailure, SheetCaller, SheetCells, SheetValue } from '../ports/sheet-cells'
import type { GoogleClient, GoogleResult } from '../services/google-client'

/** Pages of a permission list read at most (100 each): more is not judged (unknown). */
const PERMISSION_PAGES = 20
const SPREADSHEET_ID_RE = /^[A-Za-z0-9_-]{10,200}$/

function failure(r: Extract<GoogleResult, { ok: false }>): SheetCallFailure {
  switch (r.kind) {
    case 'not-sent': return { ok: false, kind: 'not-sent', reason: String(r.reason) }
    case 'refused': return { ok: false, kind: 'refused', reason: r.googleReason ? r.googleReason.slice(0, 60) : `status-${r.status ?? 0}` }
    case 'unknown': return { ok: false, kind: 'unknown', reason: String(r.reason) }
    default: return { ok: false, kind: 'failed', reason: r.kind }
  }
}

const cellValue = (c: SheetCell) => ('number' in c ? { userEnteredValue: { numberValue: c.number } } : { userEnteredValue: { stringValue: c.text } })

export function createGoogleSheetCells(deps: { google: GoogleClient; companyData: CompanyDataSource; aiStops(who: { companyId: string; userId: string }): AgentStopPolicy }): SheetCells {
  const { google } = deps
  const badId: SheetCallFailure = { ok: false, kind: 'not-sent', reason: 'bad-file-id' }
  const stopped: SheetCallFailure = { ok: false, kind: 'not-sent', reason: 'ai-stopped' }
  /** An AI's call while its member's stop covers it (a write: 書き込み too). */
  const aiStopped = (caller: SheetCaller, write: boolean) =>
    caller.ai && (write ? aiStopCovers(deps.aiStops(caller), 'google-relay-write') : aiStopCovers(deps.aiStops(caller), 'google-relay'))
  return {
    async audience(caller, spreadsheetId, approvedGroups) {
      if (!SPREADSHEET_ID_RE.test(spreadsheetId)) return badId
      if (aiStopped(caller, false)) return stopped
      const domain = deps.companyData.forCompany(caller.companyId).connectors.client()?.domain ?? ''
      const permissions: unknown[] = []
      let pageToken: string | null = null
      for (let page = 0; page < PERMISSION_PAGES; page++) {
        const r = await google.request(caller.companyId, caller.userId, {
          api: 'drive', method: 'GET', path: `/drive/v3/files/${spreadsheetId}/permissions`,
          query: { fields: DRIVE_PERMISSIONS_FIELDS, supportsAllDrives: 'true', pageSize: '100', ...(pageToken ? { pageToken } : {}) },
          scope: GOOGLE_SCOPE.driveMetadataReadonly, feature: 'sheets', operation: 'sheets.copy.audience',
        })
        if (!r.ok) return failure(r)
        const body = (r.json ?? {}) as { permissions?: unknown; nextPageToken?: unknown }
        if (!Array.isArray(body.permissions)) return { ok: true, verdict: 'unknown', groups: [] }
        permissions.push(...body.permissions)
        pageToken = typeof body.nextPageToken === 'string' && body.nextPageToken !== '' ? body.nextPageToken : null
        if (pageToken === null) return { ok: true, ...fileAudience(permissions, domain, approvedGroups) }
      }
      return { ok: true, verdict: 'unknown', groups: [] }
    },

    async readTab(caller, spreadsheetId, tabId, width) {
      if (!SPREADSHEET_ID_RE.test(spreadsheetId)) return badId
      if (aiStopped(caller, false)) return stopped
      const r = await google.request(caller.companyId, caller.userId, {
        api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${spreadsheetId}/values:batchGetByDataFilter`,
        body: {
          dataFilters: [{ gridRange: { sheetId: tabId, startRowIndex: 0, startColumnIndex: 0, endColumnIndex: width } }],
          majorDimension: 'ROWS', valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING',
        },
        scope: GOOGLE_SCOPE.spreadsheets, feature: 'sheets', operation: 'sheets.copy.read',
      })
      if (!r.ok) return r.kind === 'unknown' ? { ok: false, kind: 'failed', reason: 'read-lost' } : failure(r)
      const ranges = (r.json as { valueRanges?: unknown } | null)?.valueRanges
      if (!Array.isArray(ranges) || ranges.length === 0) return { ok: true, rows: null }
      const values = (ranges[0] as { valueRange?: { values?: unknown } })?.valueRange?.values
      const rows: SheetValue[][] = Array.isArray(values)
        ? values.map(row => (Array.isArray(row) ? row.map(v => (typeof v === 'number' ? v : typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v))) : []))
        : []
      return { ok: true, rows }
    },

    async write(caller, spreadsheetId, tabId, rows, beforeSend) {
      if (!SPREADSHEET_ID_RE.test(spreadsheetId)) return badId
      if (aiStopped(caller, true)) return stopped
      const requests = rows.map(row => row.at === 'append'
        ? { appendCells: { sheetId: tabId, rows: [{ values: row.cells.map(cellValue) }], fields: 'userEnteredValue' } }
        : { updateCells: { start: { sheetId: tabId, rowIndex: row.at, columnIndex: 0 }, rows: [{ values: row.cells.map(cellValue) }], fields: 'userEnteredValue' } })
      const r = await google.request(caller.companyId, caller.userId, {
        api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${spreadsheetId}:batchUpdate`, body: { requests },
        scope: GOOGLE_SCOPE.spreadsheets, feature: 'sheets', operation: 'sheets.copy.write',
        beforeSend: () => beforeSend() && !aiStopped(caller, true),
      })
      if (!r.ok && r.kind === 'not-sent' && aiStopped(caller, true)) return stopped
      // A write answered 5xx may still have been applied: not known, never sent again blindly.
      if (!r.ok && r.kind === 'server-error') return { ok: false, kind: 'unknown', reason: 'server-error' }
      return r.ok ? { ok: true } : failure(r)
    },
  }
}
