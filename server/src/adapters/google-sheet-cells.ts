/**
 * The cells of a tab (ports/spreadsheet-cells.ts) in Google's own words: the URLs and the JSON of its
 * calls, built and read back here, and nothing else. Each call is handed to `call`, which composition wires to the
 * relay with the member's own permission (services/google-relay.ts `coreCall`): the admin's stops, the AI emergency
 * stop, the company's switch and the member's daily cap apply there, and the Google client records every call. This
 * module never reaches Google by itself.
 *
 * The calls:
 * - who may open the file: `GET /drive/v3/files/<id>/permissions` (`supportsAllDrives`: a shared drive's members come
 *   as inherited permissions), every page, judged by `fileAudience`;
 * - whose the file is (`GET /drive/v3/files/<id>`, its owners and shared drive) and its tabs' names (`GET
 *   /v4/spreadsheets/<id>`, `SHEET_NAMES_FIELDS`: never a cell);
 * - the tab's rows: `values:batchGetByDataFilter` on the tab's own id (a rename does not move it), stored values;
 * - a write: one `batchUpdate` of `updateCells` / `appendCells` on that tab, each cell a typed value (a text is never
 *   read as a formula), `beforeSend` asked right before it leaves;
 * - adding ACB's tab: one `batchUpdate` of `addSheet` (the id ACB chose) and a warning-only `addProtectedRange` on it.
 * Links: `https://docs.google.com/spreadsheets/d/<id>/…` (a bare id is taken too).
 */
import { DRIVE_OWNER_FIELDS, DRIVE_PERMISSIONS_FIELDS } from '../../shared/core/google'
import { fileAudience, fileOwnership, SHEET_NAMES_FIELDS, type FileAudience } from '../../shared/core/google-relay'
import { SHEET_TAB_WARNING, type SheetCell } from '../../shared/core/plugin-sheets-declaration'
import { MAX_SHEET_TAB_ID, type SheetCallFailure, type SheetCaller, type SheetCells, type SheetValue } from '../ports/spreadsheet-cells'

/** One call as the relay takes it (services/google-relay.ts `RelayCoreRequest`). */
export interface GoogleCoreCall {
  who: SheetCaller
  api: 'sheets' | 'drive'
  method: 'GET' | 'POST'
  path: string
  query?: Record<string, string>
  body?: unknown
  operation: string
  beforeSend?: () => boolean
}
export type GoogleCoreAnswer = { ok: true; json: unknown } | SheetCallFailure

/** Pages of a permission list read at most (100 each): more is not judged (unknown). */
const PERMISSION_PAGES = 20
const SPREADSHEET_ID_RE = /^[A-Za-z0-9_-]{10,200}$/

const LINK_RE = /^https:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{10,200})(?:[/?#].*)?$/

/**
 * Google's 400 for a request that names something the file does not hold, or already does: `INVALID_ARGUMENT`
 * (「Invalid dataFilter[0]: No grid with id」 to a read, not an empty list). The rest of each request is fixed here, so in
 * `readCells` it means the tab is not there, and in `addTab` (whose id the caller read first) that the name is taken. A
 * file that is not a Google spreadsheet is `FAILED_PRECONDITION` and stays a refusal.
 */
const INVALID: ReadonlySet<string> = new Set(['INVALID_ARGUMENT', 'badRequest'])

const cellValue = (c: SheetCell) => ('number' in c ? { userEnteredValue: { numberValue: c.number } } : { userEnteredValue: { stringValue: c.text } })

/** A list Google did not give, or did not finish: nobody is taken as known. */
const UNSURE: FileAudience = { verdict: 'unknown', groups: [], people: [], companyWide: false }

export function createGoogleSheetCells(deps: {
  call(req: GoogleCoreCall): Promise<GoogleCoreAnswer>
  /** The company's Google Workspace domain ('' when unknown: nobody is then "inside"). */
  domainOf(companyId: string): string
  /** The shared drives the company registered for writes (their ids). */
  sharedDrivesOf(companyId: string): readonly string[]
}): SheetCells {
  const log = (caller: SheetCaller) => `sheets.${caller.purpose ?? 'copy'}`
  const badId: SheetCallFailure = { ok: false, kind: 'not-sent', reason: 'bad-file-id' }
  return {
    async audience(caller, spreadsheetId, approvedGroups) {
      if (!SPREADSHEET_ID_RE.test(spreadsheetId)) return badId
      const domain = deps.domainOf(caller.companyId)
      const permissions: unknown[] = []
      let pageToken: string | null = null
      for (let page = 0; page < PERMISSION_PAGES; page++) {
        const r = await deps.call({
          who: caller, api: 'drive', method: 'GET', path: `/drive/v3/files/${spreadsheetId}/permissions`,
          query: { fields: DRIVE_PERMISSIONS_FIELDS, supportsAllDrives: 'true', pageSize: '100', ...(pageToken ? { pageToken } : {}) },
          operation: `${log(caller)}.audience`,
        })
        if (!r.ok) return r
        const body = (r.json ?? {}) as { permissions?: unknown; nextPageToken?: unknown }
        if (!Array.isArray(body.permissions)) return { ok: true, ...UNSURE }
        permissions.push(...body.permissions)
        pageToken = typeof body.nextPageToken === 'string' && body.nextPageToken !== '' ? body.nextPageToken : null
        if (pageToken === null) return { ok: true, ...fileAudience(permissions, domain, approvedGroups) }
      }
      return { ok: true, ...UNSURE }
    },

    async about(caller, spreadsheetId) {
      if (!SPREADSHEET_ID_RE.test(spreadsheetId)) return badId
      const owner = await deps.call({
        who: caller, api: 'drive', method: 'GET', path: `/drive/v3/files/${spreadsheetId}`,
        query: { fields: DRIVE_OWNER_FIELDS, supportsAllDrives: 'true' }, operation: `${log(caller)}.owner`,
      })
      if (!owner.ok) return owner
      const names = await deps.call({
        who: caller, api: 'sheets', method: 'GET', path: `/v4/spreadsheets/${spreadsheetId}`, query: { fields: SHEET_NAMES_FIELDS }, operation: `${log(caller)}.names`,
      })
      if (!names.ok) return names
      const body = (names.json ?? {}) as { properties?: { title?: unknown }; sheets?: unknown }
      // A chart alone has no cells, and an outside data source's tab takes none: rows go into neither.
      const tabs = (Array.isArray(body.sheets) ? body.sheets as Array<{ properties?: { sheetId?: unknown; title?: unknown; sheetType?: unknown; gridProperties?: { columnCount?: unknown } } }> : [])
        .flatMap(({ properties: p }) => (p && (p.sheetType === undefined || p.sheetType === 'GRID') && typeof p.title === 'string' && typeof p.gridProperties?.columnCount === 'number'
          ? [{ id: typeof p.sheetId === 'number' ? p.sheetId : 0, title: p.title, columns: p.gridProperties.columnCount }] : []))
      return { ok: true, ownership: fileOwnership(owner.json, deps.domainOf(caller.companyId), deps.sharedDrivesOf(caller.companyId)), title: typeof body.properties?.title === 'string' ? body.properties.title : '', tabs }
    },

    async readCells(caller, spreadsheetId, tabId, width) {
      if (!SPREADSHEET_ID_RE.test(spreadsheetId)) return badId
      const r = await deps.call({
        who: caller, api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${spreadsheetId}/values:batchGetByDataFilter`,
        body: {
          dataFilters: [{ gridRange: { sheetId: tabId, startRowIndex: 0, startColumnIndex: 0, endColumnIndex: width } }],
          majorDimension: 'ROWS', valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING',
        },
        operation: `${log(caller)}.read`,
      })
      if (!r.ok) return r.kind === 'refused' && INVALID.has(r.reason) ? { ok: true, rows: null } : r
      const ranges = (r.json as { valueRanges?: unknown } | null)?.valueRanges
      if (!Array.isArray(ranges) || ranges.length === 0) return { ok: true, rows: null }
      const values = (ranges[0] as { valueRange?: { values?: unknown } })?.valueRange?.values
      const rows: SheetValue[][] = Array.isArray(values)
        ? values.map(row => (Array.isArray(row) ? row.map(v => (typeof v === 'number' ? v : typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v))) : []))
        : []
      return { ok: true, rows }
    },

    async writeCells(caller, spreadsheetId, tabId, rows, beforeSend) {
      if (!SPREADSHEET_ID_RE.test(spreadsheetId)) return badId
      const requests = rows.map(row => row.at === 'append'
        ? { appendCells: { sheetId: tabId, rows: [{ values: row.cells.map(cellValue) }], fields: 'userEnteredValue' } }
        : { updateCells: { start: { sheetId: tabId, rowIndex: row.at, columnIndex: 0 }, rows: [{ values: row.cells.map(cellValue) }], fields: 'userEnteredValue' } })
      const r = await deps.call({
        who: caller, api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${spreadsheetId}:batchUpdate`, body: { requests },
        operation: `${log(caller)}.write`, beforeSend,
      })
      return r.ok ? { ok: true } : r
    },

    async addTab(caller, spreadsheetId, tabId, titles, beforeSend) {
      if (!SPREADSHEET_ID_RE.test(spreadsheetId)) return badId
      const requestsFor = (title: string) => [
        { addSheet: { properties: { sheetId: tabId, title } } },
        { addProtectedRange: { protectedRange: { range: { sheetId: tabId }, warningOnly: true, description: SHEET_TAB_WARNING } } },
      ]
      // A name the file already uses (a copied workbook, another sheet of the same label) makes the request invalid, and
      // nothing of it is applied: the next name. Any other answer, a lost one above all, is not tried again.
      let last: SheetCallFailure = { ok: false, kind: 'not-sent', reason: 'no-title' }
      for (const title of titles) {
        const r = await deps.call({
          who: caller, api: 'sheets', method: 'POST', path: `/v4/spreadsheets/${spreadsheetId}:batchUpdate`, body: { requests: requestsFor(title) },
          operation: 'sheets.copy.add-tab', beforeSend,
        })
        if (r.ok) return { ok: true }
        last = r
        if (r.kind !== 'refused' || !INVALID.has(r.reason)) break
      }
      return last
    },

    fileOf(link) {
      const s = link.trim()
      if (SPREADSHEET_ID_RE.test(s)) return s
      return LINK_RE.exec(s)?.[1] ?? null
    },

    tabOf(link) {
      const gid = /[?#&]gid=(\d{1,10})(?:[&#]|$)/.exec(link.trim())?.[1]
      return gid === undefined || Number(gid) > MAX_SHEET_TAB_ID ? null : Number(gid)
    },

    linkOf(spreadsheetId, tabId) {
      return `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/edit#gid=${tabId}`
    },
  }
}
