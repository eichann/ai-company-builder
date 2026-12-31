/**
 * The Google relay with the member's own permission (「本人の許可で中継する」, owner decision
 * 2026-11-04, `.claude/rules/google-connector.md` "The relay").
 *
 * A script on the member's PC calls `$ACB_GOOGLE_BASE_URL/sheets/v4/spreadsheets/…` (or, since
 * 2026-11-24 (U2'), `$ACB_GOOGLE_BASE_URL/docs/v1/documents/…`) with the broker token the app hands
 * out (`ACB_GOOGLE_API_KEY`). The key broker's relay
 * (services/broker-relay.ts) checks the token and hands the call here with the token's member;
 * this module sends it through the one Google client (google-client.ts) **with that member's own
 * Google permission** — never a stored company key, never a service account — so every Google
 * switch applies (operator stop, company Google off, the company's スプレッドシート off, the
 * member's grant gone or stopped, the member's own 「やめる」).
 *
 * Before anything leaves ACB, in order: the path (only `/sheets/…` or `/docs/…`, `checkUpstreamPath`), the
 * company-wide and the per-member stop, method-override headers, the call (only
 * `parseSheetsCall`'s / `parseDocsCall`'s list — never a clear or delete), the query parameters, the
 * body (a batchUpdate with any delete / clear / replace / merge or an unlisted request kind is
 * refused), for a write who owns the sheet or Doc (only a sheet owned inside the company's Workspace domain — B-H1, owner
 * decision 2026-11-04: an AI led by a mail must not copy company content into an outsider's sheet),
 * and the member's daily cap. No person is asked (the ledger records every call: who, when, which
 * spreadsheet and range, the result — never cell contents).
 *
 * Also the admin's settings (owner/admin) and the member's own view (records of their own calls).
 */
import { METHOD_OVERRIDE_HEADERS } from '../../shared/core/upstream-path'
import { mayHaveLeft, sendOutcomeOf, type SendFailureKind } from '../../shared/core/send-outcome'
import { checkUpstreamPath } from '../../shared/core/upstream-path'
import { SHEET_TAB_WARNING } from '../../shared/core/plugin-sheets-declaration'
import { AI_STOPPED_WORDS, aiStopCovers } from '../../shared/core/agent-stop'
import type { AgentStopPolicy } from '../../shared/types/agent-stop'
import { DRIVE_OWNER_FIELDS, GOOGLE_API_HOSTS, GOOGLE_SCOPE, googleCompanyFeatureOn, googleCompanySwitched } from '../../shared/core/google'
import {
  GOOGLE_RELAY_CAP, GOOGLE_RELAY_OPERATIONS, GOOGLE_RELAY_REFUSALS_PER_DAY, GOOGLE_RELAY_SERVICES, GOOGLE_RELAY_SERVICE_FEATURE, RELAY_SHARED_DRIVES_MAX, RELAY_SHARED_DRIVE_NAME_MAX,
  checkDocsBatchUpdate, checkSheetsBatchUpdate, docsPathParts, docsQuery, fileOwnership, isDocsDeletionKind, isGoogleRelayCap, isGoogleRelayService, parseDocsCall, parseSharedDriveInput, parseSheetsCall,
  googleGrantMessage, SHEET_NAMES_FIELDS, sheetsPathParts, sheetsQuery, type GoogleRelayOperation, type GoogleRelayService,
} from '../../shared/core/google-relay'
import type { GoogleChangeAction, GoogleRelayAdminView, GoogleRelayMember, GoogleRelayRecord, GoogleRelaySharedDrive, GoogleUnavailableReason, MyGoogleRelay } from '../../shared/types/google'
import type { AccountDirectory } from '../ports/accounts'
import type { AgentEventRow } from '../ports/agent-events'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { ConnectorChangeRow, ConnectorRepository, GoogleRelaySettingsRow } from '../ports/connectors'
import { MAX_SHEET_TAB_ID } from '../ports/spreadsheet-cells'
import { requireFullAccess, type Member } from './access'
import type { PersonRelay, PersonRelayCall, PersonRelayResult, RelayErrorCode } from './broker-relay'
import type { GoogleClient, GoogleResult } from './google-client'
import { ok, refuse, type Outcome } from './outcome'
import { VAULT_UNAVAILABLE } from '../ports/secret-cipher'
import { KEY_VAULT_BUSY } from '../../shared/core/vault-words'
import { readLimited } from '../lib/read-limited'

export const GOOGLE_RELAY_FORBIDDEN = 'Only owners and admins can manage the Google relay'
/** The relay service's id under /api/broker/ and in `ACB_GOOGLE_*`. */
export const GOOGLE_RELAY_BROKER_SERVICE = 'google'
/** The AI-action-log tool of a relayed call (one line per call, by broker-relay.ts). */
export const GOOGLE_RELAY_TOOL = `broker:${GOOGLE_RELAY_BROKER_SERVICE}`
/** A JSON body is read up to this size (a script's rows; Google's own request limit is larger). */
const MAX_BODY_BYTES = 10 * 1024 * 1024
const OVERRIDE_HEADERS = new Set(METHOD_OVERRIDE_HEADERS)
const ADMIN_RECORDS = 100
const OWN_RECORDS = 50
/** A sheet found inside the company is not looked up again for this long (per company, member, sheet). */
const INSIDE_CACHE_MS = 10 * 60 * 1000
const INSIDE_CACHE_MAX = 2000
/** The refusal of a write into a sheet not owned inside the company (B-H1). */
export const OUTSIDE_SHEET_MESSAGE = '会社の外の人が持っている表には書き込めません。会社の Google アカウントの人が持っている表を使ってください（読むことはできます）。'
/** The same for a Doc (U2'). */
export const OUTSIDE_DOCUMENT_MESSAGE = '会社の外の人が持っているドキュメントには書き込めません。会社の Google アカウントの人が持っているドキュメントを使ってください（読むことはできます）。'

/** Each relay service in the member's words: what it calls a file, and the switch's name in 設定 → Google. */
const SERVICE_WORDS: Record<GoogleRelayService, { thing: string; name: string; feature: string; scope: string; api: 'sheets' | 'docs'; outside: RelayErrorCode }> = {
  sheets: { thing: '表', name: 'スプレッドシート', feature: 'スプレッドシートを中継で使う', scope: GOOGLE_SCOPE.spreadsheets, api: 'sheets', outside: 'ACB_OUTSIDE_SHEET' },
  docs: { thing: 'ドキュメント', name: 'ドキュメント', feature: 'ドキュメントを中継で使う', scope: GOOGLE_SCOPE.documents, api: 'docs', outside: 'ACB_OUTSIDE_DOCUMENT' },
}
const sharedDriveMessage = (service: GoogleRelayService) => `この${SERVICE_WORDS[service].thing}は、会社に登録されていない共有ドライブにあるため、中継では書き込めません。管理者に「API キー → 本人の許可で中継する」でこの共有ドライブを登録してもらってください（読むことはできます）。`

/**
 * A call the core makes for itself with one member's own Google permission (a sheet copy, services/sheet-copies.ts,
 * through adapters/google-sheet-cells.ts): no script and no broker token, so it skips the HTTP checks of `relay`, but
 * passes the same admin stops, AI emergency stop (only when `ai`), company switch and daily cap (upkeep: its own), and only the few calls
 * `coreCallKind` lists leave. Every call is recorded by the Google client (the AI action log), never its cells.
 */
export interface RelayCoreRequest {
  /** `upkeep`: looking after a tab (ports/spreadsheet-cells.ts `SheetCaller`): only what `keepsUp` allows, on the tab's own share. */
  who: { companyId: string; userId: string; ai: boolean; upkeep?: string }
  api: 'sheets' | 'drive'
  method: 'GET' | 'POST'
  path: string
  query?: Record<string, string>
  body?: unknown
  /** The log's operation name (`sheets.copy.write`), never a value. */
  operation: string
  /** Asked right before the call leaves (nothing awaited after it): false → not sent. */
  beforeSend?: () => boolean
}
export type RelayCoreResult =
  | { ok: true; json: unknown }
  /** The Google client's own words (shared/core/send-outcome.ts): the caller asks `mayHaveLeft` of a write. */
  | { ok: false; kind: SendFailureKind; reason: string }

const CORE_FILE_ID = /^[A-Za-z0-9_-]{10,200}$/
const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const sameKeys = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).length === keys.length && keys.every(k => k in o)
/** A cell that holds one plain value: a text or a number (never a formula, a format or anything else). */
const plainCell = (c: unknown) => isPlain(c) && sameKeys(c, ['userEnteredValue']) && isPlain(c.userEnteredValue)
  && ((sameKeys(c.userEnteredValue, ['stringValue']) && typeof c.userEnteredValue.stringValue === 'string')
    || (sameKeys(c.userEnteredValue, ['numberValue']) && typeof c.userEnteredValue.numberValue === 'number'))
/**
 * A batchUpdate that only writes plain values into given cells: each request exactly one `appendCells`
 * `{sheetId, rows, fields}` or `updateCells` `{start, rows, fields}` with `fields: 'userEnteredValue'`, every cell
 * `plainCell`. An `updateCells` with a `range` (it clears what its rows do not cover), without rows, with other
 * fields, or a formula never passes.
 */
function onlyWritesValues(body: unknown): boolean {
  if (!isPlain(body) || !sameKeys(body, ['requests']) || !Array.isArray(body.requests) || body.requests.length === 0 || body.requests.length > 1000) return false
  return body.requests.every(r => {
    if (!isPlain(r) || Object.keys(r).length !== 1) return false
    const op = isPlain(r.appendCells) && sameKeys(r.appendCells, ['sheetId', 'rows', 'fields']) ? r.appendCells
      : isPlain(r.updateCells) && sameKeys(r.updateCells, ['start', 'rows', 'fields']) ? r.updateCells : null
    if (!op || op.fields !== 'userEnteredValue' || !Array.isArray(op.rows) || op.rows.length === 0) return false
    return op.rows.every(row => isPlain(row) && sameKeys(row, ['values']) && Array.isArray(row.values) && row.values.length > 0 && row.values.every(plainCell))
  })
}

const boundedText = (v: unknown, max: number) => typeof v === 'string' && v.length > 0 && v.length <= max
/**
 * A batchUpdate that only adds ACB's own tab: exactly an `addSheet` `{properties: {sheetId, title}}` and an
 * `addProtectedRange` over that same whole tab that only warns (`warningOnly: true`, ACB's one wording), nothing else. The tab
 * id is chosen by the caller (so a retry after a lost answer asks for the same tab, never a second one).
 */
function onlyAddsTab(body: unknown): boolean {
  if (!isPlain(body) || !sameKeys(body, ['requests']) || !Array.isArray(body.requests) || body.requests.length !== 2) return false
  const [add, guard] = body.requests as unknown[]
  if (!isPlain(add) || !sameKeys(add, ['addSheet']) || !isPlain(add.addSheet) || !sameKeys(add.addSheet, ['properties'])) return false
  const p = add.addSheet.properties
  if (!isPlain(p) || !sameKeys(p, ['sheetId', 'title']) || !Number.isInteger(p.sheetId) || (p.sheetId as number) < 0 || (p.sheetId as number) > MAX_SHEET_TAB_ID || !boundedText(p.title, 100)) return false
  if (!isPlain(guard) || !sameKeys(guard, ['addProtectedRange']) || !isPlain(guard.addProtectedRange) || !sameKeys(guard.addProtectedRange, ['protectedRange'])) return false
  const r = guard.addProtectedRange.protectedRange
  return isPlain(r) && sameKeys(r, ['range', 'warningOnly', 'description']) && r.warningOnly === true && r.description === SHEET_TAB_WARNING
    && isPlain(r.range) && sameKeys(r.range, ['sheetId']) && r.range.sheetId === p.sheetId
}

/**
 * The core's calls, and nothing else: who may open a file (Drive's permission list; the Google client checks its query
 * and fields), whose it is, the names of it and its tabs, a tab's rows by its id, a batchUpdate that only writes values
 * (`onlyWritesValues`: never a delete or a clear), and one that only adds ACB's own tab with a warning (`onlyAddsTab`). null: not one of them.
 */
export function coreCallKind(r: Pick<RelayCoreRequest, 'api' | 'method' | 'path' | 'body' | 'query'>): 'read' | 'write' | null {
  const seg = r.path.split('/')
  if (r.api === 'drive') {
    // Whose file it is: the same one lookup the script relay makes before a write (`ownerRefusal`), its fields and no other.
    if (r.method === 'GET' && seg.length === 5 && seg[0] === '' && seg[1] === 'drive' && seg[2] === 'v3' && seg[3] === 'files' && CORE_FILE_ID.test(seg[4])
      && !!r.query && sameKeys(r.query, ['fields', 'supportsAllDrives']) && r.query.fields === DRIVE_OWNER_FIELDS && r.query.supportsAllDrives === 'true') return 'read'
    return r.method === 'GET' && seg.length === 6 && seg[0] === '' && seg[1] === 'drive' && seg[2] === 'v3' && seg[3] === 'files' && CORE_FILE_ID.test(seg[4]) && seg[5] === 'permissions' ? 'read' : null
  }
  // The names of the file and its tabs, and how wide each is: those fields and nothing else (never a cell).
  if (r.api === 'sheets' && r.method === 'GET') {
    return seg.length === 4 && seg[0] === '' && seg[1] === 'v4' && seg[2] === 'spreadsheets' && CORE_FILE_ID.test(seg[3])
      && !!r.query && sameKeys(r.query, ['fields']) && r.query.fields === SHEET_NAMES_FIELDS ? 'read' : null
  }
  // Any other Sheets call takes no query parameters (the Drive one's are checked by the Google client's own list).
  if (r.method !== 'POST' || (r.query && Object.keys(r.query).length > 0) || seg[0] !== '' || seg[1] !== 'v4' || seg[2] !== 'spreadsheets') return null
  if (seg.length === 5 && CORE_FILE_ID.test(seg[3]) && seg[4] === 'values:batchGetByDataFilter') return 'read'
  if (seg.length === 4 && seg[3].endsWith(':batchUpdate') && CORE_FILE_ID.test(seg[3].slice(0, -':batchUpdate'.length))) {
    return onlyWritesValues(r.body) || onlyAddsTab(r.body) ? 'write' : null
  }
  return null
}

/**
 * Upkeep calls a day for one tab, apart from the member's own cap. A look every 15 minutes is about 100 (a page of the
 * file's openers each); emptying 200 rows is three. The rest is room; past it the tab's upkeep stops for the day.
 */
export const SHEET_UPKEEP_PER_TAB_PER_DAY = 300

/** An upkeep call only reads, or empties rows: every row it writes keeps its first cell (the record's id) and blanks the others. */
function keepsUp(r: Pick<RelayCoreRequest, 'body'>, kind: 'read' | 'write'): boolean {
  if (kind === 'read') return true
  const { requests } = r.body as { requests: Array<{ updateCells?: { rows: Array<{ values: Array<{ userEnteredValue: { stringValue?: unknown } }> }> } }> }
  return requests.every(q => q.updateCells?.rows.every(row => row.values.slice(1).every(c => c.userEnteredValue.stringValue === '')) === true)
}

export interface GoogleRelayDeps {
  companyData: CompanyDataSource
  google: GoogleClient
  accounts: AccountDirectory
  clock: Clock
  ids: IdGenerator
  /** Why Google cannot be used by the company now (google-connector.ts), null when it can. */
  unavailable(companyId: string): Promise<GoogleUnavailableReason | null>
  isMember(companyId: string, userId: string): boolean
  /** The member's relayed calls counted for a day (the key broker's daily use, its own row per member). */
  usage: {
    count(companyId: string, userId: string, day: string): number
    add(companyId: string, userId: string, day: string): void
    /** Give back one call counted for the day that never left (refused by the stop right before it was sent). */
    release(companyId: string, userId: string, day: string): void
  }
  /** The upkeep calls counted for a day per member and tab (`SHEET_UPKEEP_PER_TAB_PER_DAY`), never in `usage`. */
  upkeep: { count(companyId: string, userId: string, tabKey: string, day: string): number; add(companyId: string, userId: string, tabKey: string, day: string): void; release(companyId: string, userId: string, tabKey: string, day: string): void }
  /** The member's refused calls counted for a day (only for how many are recorded). */
  refusals: { count(companyId: string, userId: string, day: string): number; add(companyId: string, userId: string, day: string): void }
  /**
   * The emergency stop in force for the member (the company's and their own, merged: `agentStops.policyFor`), judged
   * by `aiStopCovers` (path `google-relay`, a write `google-relay-write`, which 書き込み stops too); asked before the body
   * and again right before the call leaves.
   */
  aiStops(who: { companyId: string; userId: string }): AgentStopPolicy
  /** The caps' day of a moment (the key broker's: Japan by default). */
  dayOf(ms: number): string
  /** The relay's lines in the AI action log, newest first (one member, or everyone with null). */
  records(companyId: string, userId: string | null, limit: number): AgentEventRow[]
}

const enc = (v: unknown) => new TextEncoder().encode(JSON.stringify(v))
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The services a company has turned on (its client exists and is on). */
function servicesOn(connectors: ConnectorRepository): GoogleRelayService[] {
  const client = connectors.client()
  if (!client) return []
  return GOOGLE_RELAY_SERVICES.filter(s => googleCompanyFeatureOn(GOOGLE_RELAY_SERVICE_FEATURE[s], { ...client, readIncomingAllowed: false }))
}

/**
 * Whether the company offers the person relay now (for token issue: the app then hands scripts
 * `ACB_GOOGLE_*`). Every call is decided again; this only decides whether the variables appear.
 */
export function googleRelayOffered(companyData: CompanyDataSource, companyId: string): string[] {
  const connectors = companyData.forCompany(companyId).connectors
  const client = connectors.client()
  return client?.enabled && servicesOn(connectors).length > 0 ? [GOOGLE_RELAY_BROKER_SERVICE] : []
}

/**
 * The member's own permission is missing or stopped: the only refusal the member can fix themselves, so its words end with
 * the marker the chat turns into 「設定を開く」 (B3, `googleGrantMessage`). Status and code stay as they were.
 */
function notAllowed(service: GoogleRelayService, message: string): { status: number; code: RelayErrorCode; message: string } {
  return { status: 403, code: 'ACB_GOOGLE_NOT_ALLOWED', message: googleGrantMessage(message, service) }
}

/** A not-sent reason of the Google client → the relay's refusal (nothing left ACB). */
function notSentRefusal(reason: string, service: GoogleRelayService): { status: number; code: RelayErrorCode; message: string } {
  const w = SERVICE_WORDS[service]
  switch (reason) {
    case 'operator-stopped': return { status: 403, code: 'ACB_STOPPED', message: 'いまは Google を使えません（運用担当者が止めています）。' }
    case 'not-configured':
    case 'off': return { status: 403, code: 'ACB_GOOGLE_OFF', message: `管理者が Google（または${w.name}の中継）を止めています。` }
    case 'vault-off': return { status: 503, code: 'ACB_BROKER_OFF', message: 'サーバーの準備ができていないため、Google の中継を使えません。管理者に確かめてください。' }
    case VAULT_UNAVAILABLE: return { status: 503, code: 'ACB_BROKER_OFF', message: KEY_VAULT_BUSY.error }
    case 'not-member': return { status: 403, code: 'ACB_NOT_MEMBER', message: 'この会社のメンバーではないため、中継できません。' }
    case 'feature-off': return notAllowed(service, `あなたが「${w.feature}」をやめています。使うときは、アプリの「設定 → Google」で［許可する］を押してください。`)
    case 'no-grant':
    case 'grant-revoked':
    case 'grant-stopped':
    case 'scope-not-granted': return notAllowed(service, `この作業には、あなたの Google の許可が必要です。アプリの「設定 → Google」で「${w.feature}」の［許可する］を押してください。`)
    case 'timeout': return { status: 504, code: 'ACB_UPSTREAM_TIMEOUT', message: 'Google からの返事が時間内に来ませんでした。' }
    case 'call-not-allowed': return { status: 403, code: 'ACB_NOT_RELAYED', message: 'この操作は、ACB の中継では通しません。' }
    default: return { status: 502, code: 'ACB_UPSTREAM_UNREACHABLE', message: 'Google につながりませんでした。時間をおいてもう一度お試しください。' }
  }
}

/** Google's answer in Google's own error shape (so client libraries read it); never Google's message. */
function googleError(status: number, googleStatus: string, message: string): Uint8Array {
  return enc({ error: { code: status, status: googleStatus, message } })
}

function resultBody(result: Extract<GoogleResult, { ok: true }>): Uint8Array {
  if (result.json !== null && result.json !== undefined) return enc(result.json)
  return enc(result.text === null || result.text === '' ? {} : { text: result.text })
}

/** One AI-action-log line → the records' line (who, when, which sheet and range or Doc, the result). */
function recordOf(row: AgentEventRow, names: Map<string, { name: string | null } | undefined>): GoogleRelayRecord {
  const t = (isObject(row.target) ? row.target : {}) as { path?: unknown; operation?: unknown; status?: unknown; host?: unknown }
  const path = typeof t.path === 'string' ? t.path : ''
  const service: GoogleRelayService = t.host === GOOGLE_API_HOSTS.docs ? 'docs' : 'sheets'
  const operation = typeof t.operation === 'string' && (GOOGLE_RELAY_OPERATIONS as readonly string[]).includes(t.operation) ? t.operation as GoogleRelayOperation : null
  const status = typeof t.status === 'number' ? t.status : null
  const parts = service === 'docs' ? { spreadsheetId: null, range: null } : sheetsPathParts(path)
  const documentId = service === 'docs' ? docsPathParts(path).documentId : null
  let result: GoogleRelayRecord['result']
  let reason: GoogleRelayRecord['reason'] = null
  if (row.decision === 'stopped') { result = 'refused'; reason = 'stopped' } else if (row.decision === 'guard-denied') {
    result = 'refused'
    reason = row.guardReason === 'no-deletion' ? 'deletion'
      : row.guardReason === 'over-cap' ? 'over-cap'
        : row.guardReason === 'key-not-available' ? 'not-allowed'
          : row.guardReason === 'destination-not-allowed' ? 'not-relayed'
            : row.guardReason === 'outside-owner' ? 'outside' : 'other'
  } else if (status !== null && status >= 200 && status < 300) result = 'ok'
  else if (status !== null && status >= 400 && status < 500 && status !== 429) result = 'google-refused'
  else result = 'error'
  return {
    id: row.id, at: row.at, userId: row.userId, memberName: names.get(row.userId)?.name ?? null,
    service, operation, spreadsheetId: parts.spreadsheetId, range: parts.range ? parts.range.slice(0, 120) : null, documentId,
    status, result, reason,
  }
}

export function createGoogleRelay(deps: GoogleRelayDeps) {
  const { companyData, google, accounts, clock, ids } = deps
  const connectorsOf = (companyId: string) => companyData.forCompany(companyId).connectors
  const capOf = (s: GoogleRelaySettingsRow) => (isGoogleRelayCap(s.capPerMemberPerDay) ? s.capPerMemberPerDay : GOOGLE_RELAY_CAP.default)

  function change(action: GoogleChangeAction, by: string, userId: string | null, detail: Record<string, unknown>): ConnectorChangeRow {
    return { id: ids.newId(), provider: 'google', action, userId, at: clock.now(), by, change: JSON.stringify(detail) }
  }

  function records(companyId: string, userId: string | null, limit: number): GoogleRelayRecord[] {
    const rows = deps.records(companyId, userId, limit)
    const names = accounts.byIds([...new Set(rows.map(r => r.userId))])
    return rows.map(r => recordOf(r, names))
  }

  /**
   * Allowed: an active grant holding the service's permissions, not turned off by the member. A
   * grant from before the owner lookup (B-H1: no `drive.metadata.readonly`) still reads, but shows
   * as not allowed, so the app offers ［許可する］ again (a released app too) and writes can pass.
   */
  function allowedBy(connectors: ConnectorRepository, userId: string, service: GoogleRelayService): { allowed: boolean; turnedOff: boolean; at: string | null } {
    const grant = connectors.grant('google', userId)
    const has = grant?.status === 'active' && grant.scopes.includes(SERVICE_WORDS[service].scope)
    const turnedOff = !!has && grant!.featuresOff.includes(GOOGLE_RELAY_SERVICE_FEATURE[service])
    const canWrite = !!has && grant!.scopes.includes(GOOGLE_SCOPE.driveMetadataReadonly)
    return { allowed: canWrite && !turnedOff, turnedOff, at: has ? grant!.updatedAt : null }
  }

  async function adminViewOf(companyId: string): Promise<GoogleRelayAdminView> {
    const connectors = connectorsOf(companyId)
    const settings = connectors.relaySettings() ?? {}
    const on = servicesOn(connectors)
    const day = deps.dayOf(clock.nowMs())
    const stoppedIds = settings.stoppedUserIds ?? []
    const userIds = [...new Set([
      ...connectors.grants('google').filter(g => GOOGLE_RELAY_SERVICES.some(s => g.scopes.includes(SERVICE_WORDS[s].scope))).map(g => g.userId),
      ...stoppedIds,
    ])].filter(u => deps.isMember(companyId, u))
    const people = accounts.byIds(userIds)
    const reason = await deps.unavailable(companyId)
    return {
      available: reason === null,
      reason,
      services: GOOGLE_RELAY_SERVICES.map(service => ({ service, on: on.includes(service) })),
      capPerMemberPerDay: capOf(settings),
      stopped: settings.stopped === true,
      members: userIds.map((userId): GoogleRelayMember => {
        const each = GOOGLE_RELAY_SERVICES.map(s => ({ s, a: allowedBy(connectors, userId, s) }))
        const allowedServices = each.filter(x => x.a.allowed).map(x => x.s)
        return {
          userId, memberName: people.get(userId)?.name ?? null, memberEmail: people.get(userId)?.email ?? null,
          allowed: allowedServices.length > 0, allowedServices, allowedAt: each.find(x => x.a.at)?.a.at ?? null,
          stopped: stoppedIds.includes(userId), usedToday: deps.usage.count(companyId, userId, day),
        }
      }),
      records: records(companyId, null, ADMIN_RECORDS),
      sharedDrives: sharedDrivesOf(settings),
    }
  }

  function sharedDrivesOf(settings: GoogleRelaySettingsRow): GoogleRelaySharedDrive[] {
    const drives = settings.sharedDrives ?? []
    const names = accounts.byIds([...new Set(drives.map(d => d.addedBy))])
    return drives.map(d => ({ ...d, addedByName: names.get(d.addedBy)?.name ?? null }))
  }

  /** A registry change applies to the next write: forget this company's cached owner answers. */
  function forgetCompany(companyId: string): void {
    for (const k of [...insideUntil.keys()]) if (k.startsWith(`${companyId}\n`)) insideUntil.delete(k)
  }

  /** Files (sheets, Docs) found owned inside the company: `company\nmember\ndomain\nfile` → until (ms). Only `inside` is kept. */
  const insideUntil = new Map<string, number>()

  /**
   * B-H1: may this member's write go into this sheet or Doc? Drive (with the member's own
   * `drive.metadata.readonly`, named for the service's feature: each relay's own switches decide
   * its lookup) names its owner; only an owner of the company's Workspace domain passes
   * (`fileOwnership`). Anything unsure refuses: the server must not allow when unsure.
   */
  async function ownerRefusal(who: PersonRelayCall['who'], service: GoogleRelayService, fileId: string, meta: Partial<PersonRelayResult>): Promise<PersonRelayResult | null> {
    const w = SERVICE_WORDS[service]
    const connectors = connectorsOf(who.companyId)
    const domain = connectors.client()?.domain ?? ''
    const sharedDrives = (connectors.relaySettings()?.sharedDrives ?? []).map(d => d.driveId)
    const key = `${who.companyId}\n${who.userId}\n${domain}\n${fileId}`
    const now = clock.nowMs()
    const until = insideUntil.get(key)
    if (until !== undefined && until > now) return null
    insideUntil.delete(key)
    const looked = await google.request(who.companyId, who.userId, {
      api: 'drive',
      method: 'GET',
      path: `/drive/v3/files/${fileId}`,
      query: { fields: DRIVE_OWNER_FIELDS, supportsAllDrives: 'true' },
      scope: GOOGLE_SCOPE.driveMetadataReadonly,
      feature: GOOGLE_RELAY_SERVICE_FEATURE[service],
      operation: `${service}.owner`,
      recordedByCaller: true,
      beforeSend: () => !aiStopped(who, true),
    })
    if (!looked.ok) {
      if (looked.kind === 'not-sent') {
        if (aiStopped(who, true)) return out(403, 'ACB_STOPPED', AI_STOPPED_WORDS, meta)
        if (looked.reason === 'scope-not-granted') {
          const r = notAllowed(service, `${w.thing}に書き込む前に、その${w.thing}が会社のものか確かめる許可が必要になりました。アプリの「設定 → Google」で「${w.feature}」の［許可する］を押してください（読むことはいまのままできます）。`)
          return out(r.status, r.code, r.message, meta)
        }
        const r = notSentRefusal(looked.reason, service)
        return out(r.status, r.code, r.message, meta)
      }
      if (looked.kind === 'refused') {
        // Drive answers 404 for a file the member cannot open: refused like Sheets refuses a write
        // the member may not make (403), nothing written.
        return { status: 403, body: googleError(403, 'PERMISSION_DENIED', `Google が断りました（あなたにはこの${w.thing}を編集・閲覧する権限がないか、${w.thing}が見つかりません）。`), bytesIn: meta.bytesIn ?? 0, ...meta }
      }
      const status = looked.kind === 'rate-limited' ? 429 : 502
      return { status, body: googleError(status, status === 429 ? 'RESOURCE_EXHAUSTED' : 'UNAVAILABLE', 'Google が混み合っているか、使えませんでした。時間をおいてもう一度お試しください。'), bytesIn: meta.bytesIn ?? 0, ...meta }
    }
    const owner = fileOwnership(looked.json, domain, sharedDrives)
    if (owner === 'shared-drive') return out(403, w.outside, sharedDriveMessage(service), meta)
    if (owner !== 'inside') return out(403, w.outside, service === 'docs' ? OUTSIDE_DOCUMENT_MESSAGE : OUTSIDE_SHEET_MESSAGE, meta)
    if (insideUntil.size >= INSIDE_CACHE_MAX) insideUntil.delete(insideUntil.keys().next().value!)
    insideUntil.set(key, now + INSIDE_CACHE_MS)
    return null
  }

  /**
   * The member's AI is stopped for this path now (asked again inside the Google client right before each request leaves).
   * A write into a Sheet or Doc changes a file outside: its own path, which a stop of 書き込み covers too.
   */
  const aiStopped = (who: PersonRelayCall['who'], write: boolean) => write
    ? aiStopCovers(deps.aiStops(who), 'google-relay-write')
    : aiStopCovers(deps.aiStops(who), 'google-relay')

  type Out = (status: number, code: RelayErrorCode, message: string, extra?: Partial<PersonRelayResult>) => PersonRelayResult
  const out: Out = (status, code, message, extra = {}) => ({ status, body: new Uint8Array(0), refusal: { code, message }, bytesIn: 0, ...extra })

  /**
   * The stops and the company's service switch, read fresh: asked before the body is read and
   * again right before the call leaves (a stop pressed while a large body arrives applies).
   */
  function stopNow(who: PersonRelayCall['who'], service: GoogleRelayService, write: boolean, meta: Partial<PersonRelayResult>): { settings: GoogleRelaySettingsRow } | { refused: PersonRelayResult } {
    if (aiStopped(who, write)) return { refused: out(403, 'ACB_STOPPED', AI_STOPPED_WORDS, meta) }
    const connectors = connectorsOf(who.companyId)
    const settings = connectors.relaySettings()
    if (!settings) return { refused: out(403, 'ACB_GOOGLE_OFF', 'この会社では Google がつながっていません。管理者に確かめてください。', meta) }
    if (settings.stopped) return { refused: out(403, 'ACB_STOPPED', '管理者が Google の中継を止めています。再開されるまで使えません。', meta) }
    if ((settings.stoppedUserIds ?? []).includes(who.userId)) {
      return { refused: out(403, 'ACB_STOPPED', '管理者が、あなたの Google の中継を止めています。再開されるまで使えません。', meta) }
    }
    if (!servicesOn(connectors).includes(service)) {
      return { refused: out(403, 'ACB_GOOGLE_OFF', `この会社では、${SERVICE_WORDS[service].name}の中継を使っていません。管理者に確かめてください。`, meta) }
    }
    return { settings }
  }

  /** One recognised call of either service, in the shape the checks below share. */
  type RelayCall = { operation: GoogleRelayOperation; fileId: string; write: boolean; batch: boolean }

  /** The service's call from its method and path, or why it is refused (`parseSheetsCall` / `parseDocsCall`). */
  function parseCall(service: GoogleRelayService, method: string, path: string): { ok: true; call: RelayCall } | { ok: false; refusal: 'deletion' | 'not-relayed' } {
    if (service === 'docs') {
      const p = parseDocsCall(method, path)
      return p.ok ? { ok: true, call: { operation: p.call.operation, fileId: p.call.documentId, write: p.call.write, batch: p.call.operation === 'documents.batchUpdate' } } : p
    }
    const p = parseSheetsCall(method, path)
    return p.ok ? { ok: true, call: { operation: p.call.operation, fileId: p.call.spreadsheetId, write: p.call.write, batch: p.call.operation === 'spreadsheets.batchUpdate' } } : p
  }

  async function relayOnce(call: PersonRelayCall): Promise<PersonRelayResult> {
    {
      const { who } = call

      // 1. Where: only a relay service's API (Sheets, Docs), a plain path. The path sent on is the
      // raw path without its first segment (whatever its spelling, `%73heets` included).
      const checked = checkUpstreamPath(call.rawPath)
      if (!checked) return out(400, 'ACB_BAD_PATH', '宛先のパスの書き方が正しくありません。')
      const decodedSegs = checked.decoded.split('/')
      const service = decodedSegs[1]
      if (!isGoogleRelayService(service)) {
        return out(403, 'ACB_NOT_RELAYED', 'Google の中継は、いまスプレッドシート（/sheets/v4/spreadsheets/…）とドキュメント（/docs/v1/documents/…）だけです。')
      }
      const w = SERVICE_WORDS[service]
      const apiPath = `/${call.rawPath.split('/').slice(2).join('/')}`
      const apiDecoded = `/${decodedSegs.slice(2).join('/')}`
      // A Docs path has nothing to escape (ids are plain): one spelled with escapes (`%3AbatchUpdate`)
      // would be judged decoded here and sent raw, so it is refused before anything is counted.
      if (service === 'docs' && apiPath !== apiDecoded) return out(400, 'ACB_BAD_PATH', '宛先のパスの書き方が正しくありません。')
      const parsed = parseCall(service, call.method, apiDecoded)
      const meta = { host: GOOGLE_API_HOSTS[w.api], path: apiDecoded.slice(0, 200), ...(parsed.ok ? { operation: parsed.call.operation } : {}) }
      const write = parsed.ok && parsed.call.write

      // 2. The admin's stops, the AI emergency stop and the company's service switch.
      const first = stopNow(who, service, write, meta)
      if ('refused' in first) return first.refused

      // 3. What: a listed call, never a deletion; listed query parameters only.
      if (call.headers.some(([n]) => OVERRIDE_HEADERS.has(n))) return out(403, 'ACB_NOT_RELAYED', 'この操作は、ACB の中継では通しません。', meta)
      if (!parsed.ok) {
        return parsed.refusal === 'deletion'
          ? out(403, 'ACB_DELETE_REFUSED', '表・シート・セルの中身を消す操作は、ACB の中継では通しません。', meta)
          : out(403, 'ACB_NOT_RELAYED', service === 'docs'
            ? 'この操作は、ACB の中継では通しません（ドキュメントを読む・書き足す、整える、だけです）。'
            : 'この操作は、ACB の中継では通しません（読む・書き換える・行を足す、などだけです）。', meta)
      }
      const query = parsed.call.operation === 'documents.get' || parsed.call.operation === 'documents.batchUpdate'
        ? docsQuery(parsed.call.operation, call.query)
        : sheetsQuery(call.query)
      if (!query.ok) return out(400, 'ACB_NOT_RELAYED', `「${query.name}」の指定は、ACB の中継では使えません。`, meta)

      // 4. The body of a write: JSON, bounded; a batchUpdate only with allowed request kinds.
      let json: unknown
      let bytesIn = 0
      if (parsed.call.write) {
        if (!call.body) return out(400, 'ACB_NOT_RELAYED', '書き込む内容（JSON）がありません。', meta)
        const declared = Number(call.headers.find(([n]) => n === 'content-length')?.[1] ?? NaN)
        if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return out(413, 'ACB_TOO_LARGE', '送る内容が大きすぎます。', meta)
        const bytes = await readLimited(call.body, MAX_BODY_BYTES)
        if (!bytes) return out(413, 'ACB_TOO_LARGE', '送る内容が大きすぎます。', meta)
        bytesIn = bytes.byteLength
        try { json = JSON.parse(new TextDecoder().decode(bytes)) as unknown } catch { json = undefined }
        if (!isObject(json)) return out(400, 'ACB_NOT_RELAYED', '書き込む内容を JSON として読めませんでした。', { ...meta, bytesIn })
        if (parsed.call.batch) {
          const kinds = service === 'docs' ? checkDocsBatchUpdate(json) : checkSheetsBatchUpdate(json)
          if (!kinds.ok) {
            if (kinds.refusal === 'deletion') {
              const named = service === 'docs' ? kinds.kinds.filter(isDocsDeletionKind) : kinds.kinds.filter(k => /^(delete|clear)/i.test(k))
              return out(403, 'ACB_DELETE_REFUSED', service === 'docs'
                ? `ドキュメントの中身を消す・置き換える・まとめる操作（${named.join('、')}）は、ACB の中継では通しません。`
                : `表・シート・行や列を消す操作（${named.join('、')}）は、ACB の中継では通しません。`, { ...meta, bytesIn })
            }
            if (kinds.refusal === 'not-relayed') return out(403, 'ACB_NOT_RELAYED', `この操作（${kinds.kinds.join('、')}）は、ACB の中継では通しません。`, { ...meta, bytesIn })
            return out(400, 'ACB_NOT_RELAYED', service === 'docs'
              ? '書き込む内容の形が正しくありません（requests に1つずつ操作を並べてください。ほかに使えるのは writeControl だけです）。'
              : '書き込む内容の形が正しくありません（requests に1つずつ操作を並べてください）。', { ...meta, bytesIn })
          }
        }
      }

      // 5. A write only into a file owned inside the company's Workspace (B-H1). Reads are not
      // checked: reading an outside file sends nothing of the company's out.
      if (parsed.call.write) {
        const refused = await ownerRefusal(who, service, parsed.call.fileId, { ...meta, bytesIn })
        if (refused) return refused
      }

      // 6. The stops again (the body may have taken a while), then the member's daily cap — one
      // count for every relay service together (counted before the call leaves, like the key
      // broker's caps).
      const again = stopNow(who, service, write, { ...meta, bytesIn })
      if ('refused' in again) return again.refused
      const day = deps.dayOf(clock.nowMs())
      const cap = capOf(again.settings)
      if (deps.usage.count(who.companyId, who.userId, day) >= cap) {
        return out(429, 'ACB_OVER_CAP', `Google の中継の、今日の上限（${cap} 回）に達しました。明日になるのを待つか、管理者に上限を見直してもらってください。`, { ...meta, bytesIn })
      }
      deps.usage.add(who.companyId, who.userId, day)

      // 7. Google, with this member's own permission (every Google switch is checked there first). A stop seen right
      // before the call leaves is remembered: released a moment later, the refusal still says so and gives the count back.
      let stoppedAtSend = false
      const result = await google.request(who.companyId, who.userId, {
        api: w.api,
        method: call.method as 'GET' | 'POST' | 'PUT',
        path: apiPath,
        query: query.query,
        ...(json !== undefined ? { body: json } : {}),
        scope: w.scope,
        feature: GOOGLE_RELAY_SERVICE_FEATURE[service],
        operation: `${service}.${parsed.call.operation}`,
        recordedByCaller: true,
        // A stop pressed while the member's access token is refreshed (or a retry waits) stops the call too.
        beforeSend: () => {
          stoppedAtSend = aiStopped(who, write)
          return !stoppedAtSend
        },
      })
      if (result.ok) return { status: result.status, body: resultBody(result), bytesIn, ...meta }
      if (result.kind === 'not-sent') {
        if (stoppedAtSend || aiStopped(who, write)) {
          deps.usage.release(who.companyId, who.userId, day)
          return out(403, 'ACB_STOPPED', AI_STOPPED_WORDS, { ...meta, bytesIn })
        }
        const r = notSentRefusal(result.reason, service)
        return out(r.status, r.code, r.message, { ...meta, bytesIn })
      }
      if (result.kind === 'refused') {
        const status = result.status ?? 400
        const message = status === 403
          ? `Google が断りました（あなたにはこの${w.thing}を編集・閲覧する権限がないか、許可が足りません）。`
          : status === 404 ? `Google が断りました（${w.thing}が見つかりません）。` : 'Google が断りました。'
        return { status, body: googleError(status, result.googleReason ?? 'FAILED_PRECONDITION', message), bytesIn, ...meta }
      }
      // A write Google may have applied (its answer lost, or a 5xx) is never answered "try again": a script that does
      // writes twice (#1279). A read that failed changed nothing, and asking again later is right.
      if (parsed.call.write && mayHaveLeft(sendOutcomeOf(result))) {
        return { status: 504, body: googleError(504, 'DEADLINE_EXCEEDED', `Google に届いたか分かりません。${w.thing}を確かめてから、必要ならもう一度お試しください。`), bytesIn, ...meta }
      }
      const status = result.kind === 'rate-limited' ? 429 : 502
      return { status, body: googleError(status, status === 429 ? 'RESOURCE_EXHAUSTED' : 'UNAVAILABLE', 'Google が混み合っているか、使えませんでした。時間をおいてもう一度お試しください。'), bytesIn, ...meta }
    }
  }

  const relay: PersonRelay = {
    async relay(call: PersonRelayCall): Promise<PersonRelayResult> {
      const result = await relayOnce(call)
      if (!result.refusal) return result
      // Refusals do not count against the cap: past a day's limit they are still refused, not recorded.
      const day = deps.dayOf(clock.nowMs())
      deps.refusals.add(call.who.companyId, call.who.userId, day)
      return deps.refusals.count(call.who.companyId, call.who.userId, day) > GOOGLE_RELAY_REFUSALS_PER_DAY ? { ...result, unrecorded: true } : result
    },
  }

  /** The admin's stops, the company's switch and (an AI's call) the emergency stop, read fresh; null when the call may go. */
  function coreStopped(who: RelayCoreRequest['who'], write: boolean): { reason: string } | { settings: GoogleRelaySettingsRow } {
    if (who.ai && (write ? aiStopCovers(deps.aiStops(who), 'google-relay-write') : aiStopCovers(deps.aiStops(who), 'google-relay'))) return { reason: 'ai-stopped' }
    const connectors = connectorsOf(who.companyId)
    const settings = connectors.relaySettings()
    if (!settings) return { reason: 'google-off' }
    if (settings.stopped || (settings.stoppedUserIds ?? []).includes(who.userId)) return { reason: 'relay-stopped' }
    if (!servicesOn(connectors).includes('sheets')) return { reason: 'sheets-off' }
    return { settings }
  }

  /** See `RelayCoreRequest`. */
  async function coreCall(req: RelayCoreRequest): Promise<RelayCoreResult> {
    const kind = coreCallKind(req)
    if (kind === null) return { ok: false, kind: 'not-sent', reason: 'not-relayed' }
    const write = kind === 'write'
    const first = coreStopped(req.who, write)
    if ('reason' in first) return { ok: false, kind: 'not-sent', reason: first.reason }
    const day = deps.dayOf(clock.nowMs())
    const { companyId, userId } = req.who
    const { upkeep } = req.who
    if (upkeep !== undefined && !keepsUp(req, kind)) return { ok: false, kind: 'not-sent', reason: 'not-relayed' }
    const [used, cap] = upkeep === undefined ? [deps.usage.count(companyId, userId, day), capOf(first.settings)] : [deps.upkeep.count(companyId, userId, upkeep, day), SHEET_UPKEEP_PER_TAB_PER_DAY]
    if (used >= cap) return { ok: false, kind: 'not-sent', reason: 'over-cap' }
    if (upkeep === undefined) deps.usage.add(companyId, userId, day)
    else deps.upkeep.add(companyId, userId, upkeep, day)
    let stoppedAtSend: string | null = null
    const result = await google.request(req.who.companyId, req.who.userId, {
      api: req.api, method: req.method, path: req.path,
      ...(req.query ? { query: req.query } : {}),
      ...(req.body !== undefined ? { body: req.body } : {}),
      scope: req.api === 'drive' ? GOOGLE_SCOPE.driveMetadataReadonly : GOOGLE_SCOPE.spreadsheets,
      feature: GOOGLE_RELAY_SERVICE_FEATURE.sheets,
      operation: req.operation,
      beforeSend: () => {
        // The caller's own last check first (it may take a moment), then the stops: the very last thing before it leaves.
        if (req.beforeSend && !req.beforeSend()) return false
        const now = coreStopped(req.who, write)
        stoppedAtSend = 'reason' in now ? now.reason : null
        return stoppedAtSend === null
      },
    })
    if (result.ok) return { ok: true, json: result.json }
    if (result.kind === 'not-sent') {
      // Given back only for a stop seen right before it left (like the script relay): a read the client tried again
      // may have gone out once before.
      if (stoppedAtSend !== null) {
        if (upkeep === undefined) deps.usage.release(companyId, userId, day)
        else deps.upkeep.release(companyId, userId, upkeep, day)
        return { ok: false, kind: 'not-sent', reason: stoppedAtSend }
      }
      return { ok: false, kind: 'not-sent', reason: String(result.reason) }
    }
    return { ok: false, kind: result.kind, reason: result.googleReason ? result.googleReason.slice(0, 60) : String(result.reason) }
  }

  return {
    /** The person relay the key broker's relay hands `/api/broker/google/…` to. */
    relay,

    /** The core's own calls with a member's permission (a sheet copy): `RelayCoreRequest`. */
    coreCall,

    /** GET …/google/relay (owner/admin). */
    async adminView(member: Member): Promise<Outcome<GoogleRelayAdminView>> {
      const allowed = requireFullAccess(member, GOOGLE_RELAY_FORBIDDEN)
      if (!allowed.ok) return allowed
      return ok(await adminViewOf(member.companyId))
    },

    /** PUT …/google/relay { services?, capPerMemberPerDay?, stopped? } (owner/admin). */
    async save(member: Member, body: unknown): Promise<Outcome<GoogleRelayAdminView>> {
      const allowed = requireFullAccess(member, GOOGLE_RELAY_FORBIDDEN)
      if (!allowed.ok) return allowed
      if (!isObject(body)) return refuse('bad-request', 'Body must be a JSON object')
      const { services, capPerMemberPerDay, stopped } = body
      if (services === undefined && capPerMemberPerDay === undefined && stopped === undefined) {
        return refuse('bad-request', 'services, capPerMemberPerDay or stopped is required')
      }
      if (services !== undefined && (!isObject(services) || !Object.entries(services).every(([k, v]) => isGoogleRelayService(k) && typeof v === 'boolean'))) {
        return refuse('bad-request', `services must map ${GOOGLE_RELAY_SERVICES.join(', ')} to true or false`)
      }
      if (capPerMemberPerDay !== undefined && !isGoogleRelayCap(capPerMemberPerDay)) {
        return refuse('bad-request', `1人1日の上限は ${GOOGLE_RELAY_CAP.min}〜${GOOGLE_RELAY_CAP.max} 回で指定してください。`, { code: 'BAD_CAP' })
      }
      if (stopped !== undefined && typeof stopped !== 'boolean') return refuse('bad-request', 'stopped must be true or false')
      const connectors = connectorsOf(member.companyId)
      let client = connectors.client()
      if (!client) return refuse('not-found', 'Google の登録がまだありません。先に「つなぎ先 → Google」で登録してください。', { code: 'NOT_CONFIGURED' })
      for (const [service, on] of Object.entries((services ?? {}) as Record<GoogleRelayService, boolean>) as Array<[GoogleRelayService, boolean]>) {
        const feature = GOOGLE_RELAY_SERVICE_FEATURE[service]
        if (googleCompanyFeatureOn(feature, { ...client, readIncomingAllowed: false }) === on) continue
        connectors.setClientFeatures(googleCompanySwitched(client, feature, on), clock.now(), member.userId, change('features', member.userId, null, { feature, on }))
        client = connectors.client()!
      }
      if (capPerMemberPerDay !== undefined || stopped !== undefined) {
        const before = connectors.relaySettings() ?? {}
        const after: GoogleRelaySettingsRow = {
          ...before,
          ...(capPerMemberPerDay !== undefined ? { capPerMemberPerDay: capPerMemberPerDay as number } : {}),
          ...(stopped !== undefined ? { stopped: stopped as boolean } : {}),
        }
        if (capOf(after) !== capOf(before) || (after.stopped === true) !== (before.stopped === true)) {
          connectors.setRelaySettings(after, clock.now(), member.userId, change('relay', member.userId, null, {
            before: { capPerMemberPerDay: capOf(before), stopped: before.stopped === true },
            after: { capPerMemberPerDay: capOf(after), stopped: after.stopped === true },
          }))
        }
      }
      return ok(await adminViewOf(member.companyId))
    },

    /** PUT …/google/relay/members/:userId { stopped } (owner/admin): one member's relay stops / resumes. */
    async setMemberStopped(member: Member, userId: string, body: unknown): Promise<Outcome<GoogleRelayAdminView>> {
      const allowed = requireFullAccess(member, GOOGLE_RELAY_FORBIDDEN)
      if (!allowed.ok) return allowed
      if (!isObject(body) || typeof body.stopped !== 'boolean') return refuse('bad-request', 'stopped must be true or false')
      const connectors = connectorsOf(member.companyId)
      const settings = connectors.relaySettings()
      // Another company's member answers exactly like an unknown one.
      if (!deps.isMember(member.companyId, userId)) return refuse('not-found', 'Member not found')
      if (!settings) return refuse('not-found', 'Google の登録がまだありません。先に「つなぎ先 → Google」で登録してください。', { code: 'NOT_CONFIGURED' })
      const before = settings.stoppedUserIds ?? []
      const has = before.includes(userId)
      if (has !== body.stopped) {
        const stoppedUserIds = body.stopped ? [...before, userId] : before.filter(u => u !== userId)
        connectors.setRelaySettings({ ...settings, stoppedUserIds }, clock.now(), member.userId, change('relay-member', member.userId, userId, { stopped: body.stopped }))
      }
      return ok(await adminViewOf(member.companyId))
    },

    /**
     * POST …/google/relay/shared-drives { drive, name? } (owner/admin): a shared drive whose sheets
     * the relay may write into (B-H1, owner decision 2026-11-05). `drive` is its id or its address.
     */
    async addSharedDrive(member: Member, body: unknown): Promise<Outcome<GoogleRelayAdminView>> {
      const allowed = requireFullAccess(member, GOOGLE_RELAY_FORBIDDEN)
      if (!allowed.ok) return allowed
      if (!isObject(body)) return refuse('bad-request', 'Body must be a JSON object')
      const driveId = parseSharedDriveInput(body.drive)
      if (!driveId) return refuse('bad-request', '共有ドライブのアドレス（https://drive.google.com/drive/folders/…）か ID を入れてください。', { code: 'BAD_DRIVE' })
      if (body.name !== undefined && typeof body.name !== 'string') return refuse('bad-request', 'name must be a string')
      const name = typeof body.name === 'string' && body.name.trim() !== '' ? body.name.trim().slice(0, RELAY_SHARED_DRIVE_NAME_MAX) : null
      const connectors = connectorsOf(member.companyId)
      const settings = connectors.relaySettings()
      if (!settings) return refuse('not-found', 'Google の登録がまだありません。先に「つなぎ先 → Google」で登録してください。', { code: 'NOT_CONFIGURED' })
      const drives = settings.sharedDrives ?? []
      if (drives.some(d => d.driveId === driveId)) return ok(await adminViewOf(member.companyId))
      if (drives.length >= RELAY_SHARED_DRIVES_MAX) return refuse('bad-request', `登録できる共有ドライブは ${RELAY_SHARED_DRIVES_MAX} 個までです。`, { code: 'TOO_MANY_DRIVES' })
      const at = clock.now()
      connectors.setRelaySettings({ ...settings, sharedDrives: [...drives, { driveId, name, addedAt: at, addedBy: member.userId }] }, at, member.userId,
        change('relay-drive', member.userId, null, { driveId, name, added: true }))
      forgetCompany(member.companyId)
      return ok(await adminViewOf(member.companyId))
    },

    /** DELETE …/google/relay/shared-drives/:driveId (owner/admin): writes into its sheets are refused again. */
    async removeSharedDrive(member: Member, driveId: string): Promise<Outcome<GoogleRelayAdminView>> {
      const allowed = requireFullAccess(member, GOOGLE_RELAY_FORBIDDEN)
      if (!allowed.ok) return allowed
      const connectors = connectorsOf(member.companyId)
      const settings = connectors.relaySettings()
      const drives = settings?.sharedDrives ?? []
      const gone = drives.find(d => d.driveId === driveId)
      if (!settings || !gone) return refuse('not-found', 'その共有ドライブは登録されていません。', { code: 'DRIVE_NOT_FOUND' })
      connectors.setRelaySettings({ ...settings, sharedDrives: drives.filter(d => d.driveId !== driveId) }, clock.now(), member.userId,
        change('relay-drive', member.userId, null, { driveId, name: gone.name, added: false }))
      forgetCompany(member.companyId)
      return ok(await adminViewOf(member.companyId))
    },

    /** GET …/me/google/relay (any member): what the company offers, the member's permission, their own records. */
    async my(member: Member): Promise<Outcome<MyGoogleRelay>> {
      const connectors = connectorsOf(member.companyId)
      const settings = connectors.relaySettings() ?? {}
      const reason = await deps.unavailable(member.companyId)
      const on = servicesOn(connectors)
      return ok({
        available: reason === null,
        reason,
        services: GOOGLE_RELAY_SERVICES.map(service => {
          const a = allowedBy(connectors, member.userId, service)
          return { service, offered: reason === null && on.includes(service), allowed: a.allowed, turnedOff: a.turnedOff }
        }),
        stopped: settings.stopped ? 'company' : (settings.stoppedUserIds ?? []).includes(member.userId) ? 'member' : null,
        capPerDay: capOf(settings),
        usedToday: deps.usage.count(member.companyId, member.userId, deps.dayOf(clock.nowMs())),
        records: records(member.companyId, member.userId, OWN_RECORDS),
      })
    },
  }
}

export type GoogleRelay = ReturnType<typeof createGoogleRelay>
