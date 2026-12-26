/**
 * The calls a plugin's screen may make on its bridge, as the app reads them. The app relays: a server op goes to the
 * server as it is, and the server alone knows its ops, their arguments and what the person may do
 * (server/src/services/operations/door.ts), so a new op there needs no new app. Read here, and only here:
 * - the message's shape and size, and that JSON carries every value unchanged (the server cannot see that one was not);
 * - every `ui.*` op and `screen.context`, which are the app's own: `ui.open` and `screen.context` are read exactly, any
 *   other `ui.*` is refused and never sent.
 * Pure; used by the renderer's bridge host and again by main before sending.
 */
import { MAX_BRIDGE_ARGS_CHARS, isCompanyPath, isObj, isRecordId } from '../../shared/types/plugin-bridge-args'
import { ONTOLOGY_NAME_RE } from '../../shared/core/record-types'
import type { RUN_OPS } from '../../shared/core/run-events'
import { NOT_PRESSED, PRESS_NEEDS_UI_APP } from '../../shared/types/plugin-bridge'
import { readConsultEventsArgs } from './screen-events'
import type { FullPath } from './pc-path'

/**
 * The envelope's version a frame is told in the hello (`{ type: 'acb-bridge', bridge }`): the message shape. Which ops a
 * screen has is its declaration's `ui.bridge`, which the server reads (when it takes the plugin, and at each call).
 */
export const APP_BRIDGE_VERSION = 1
/**
 * The app's own part of a screen (`ui.app`: the `ui.*` ops, the places, the file kinds, the hello) this app has.
 * 2 (app 0.9.0): it holds a screen's runs (`runs.*`, shared/core/run-events.ts), answered by main (features/plugin-steps/runs.ts).
 * 3 (the release after 0.9.0): it opens a record's outside page itself (`ui.open { target: 'outside' }`, main asks the
 * server's `outside.page`) and never relays that op from a screen; the server answers it only to a part-3 screen
 * (shared/types/plugin-bridge.ts `OUTSIDE_PAGE_NEEDS_UI_APP`), as 0.9.0 would hand the URL over.
 */
export const APP_UI_VERSION = 3

/**
 * A business plugin's run (`runs.*`, and `ui.confirm`: the core's send sheet for the run's open confirm): main holds it
 * (the consultation is on this PC); main asks the server's door itself.
 */
export const isRunOp = (op: unknown): boolean => typeof op === 'string' && (op.startsWith('runs.') || op === 'ui.confirm')

/**
 * Handled by the core app's screen; never sent to the server. Told in the hello (`appOps`): a screen calls an app op
 * other than `ui.open` only when the hello lists it (an older app does not list it, and would send it on to the server,
 * which does not know it, and show 「使えません」).
 */
export const BRIDGE_LOCAL_OPS = ['ui.open', 'screen.context', 'consult.events', 'documents.read', 'consult.open', 'ui.confirm', 'ui.open_mail', 'documents.make'] as const
export type BridgeLocalOp = typeof BRIDGE_LOCAL_OPS[number]
/** The app's own ops, known or not: a later app's `ui.`, `documents.` or `consult.` op is not the server's to answer. */
export const isAppOp = (op: unknown): boolean => typeof op === 'string' && (op.startsWith('ui.') || op.startsWith('documents.') || op.startsWith('consult.') || op === 'screen.context')

/**
 * `documents.read` (係 C3): a file the plugin's step made for a record, read on this PC (its content is in the person's
 * `.personal/`, never on the server). `path` is one the server lists for the record (`records.made_files`); main reads it.
 */
export interface BridgeDocumentsReadArgs {
  recordId: string
  path: string
}

/**
 * `documents.make`: one of the plugin's `documents` (見積書…) made from the record, kept in the person's own 今日のフォルダ
 * and opened, on their press. The record and the document's name only: what it holds is the record's and the server's.
 */
export interface BridgeDocumentsMakeArgs {
  recordId: string
  document: string
}

/**
 * `consult.open` (係 C4): open the side consultation about the record with one paragraph of a document `documents.read`
 * gave, quoted in the composer above the person's own words (nothing is sent; their draft stays). No free text: the app
 * reads the document again and quotes the paragraph as it is now, only when the version is the one the screen showed.
 */
export interface BridgeConsultOpenArgs {
  recordId: string
  path: string
  version: string
  paragraphId: string
}
const DOCUMENT_VERSION_RE = /^[0-9a-f]{32}$/
const PARAGRAPH_ID_RE = /^[0-9a-f]{16}(?:-[1-9][0-9]{0,3})?$/

/**
 * `screen.context` (run-event contract version 2, #1386): what the screen says it shows now — the record, the names of
 * the fields on view, the records selected. Names and ids only, never values: the consultation's AI reads them again
 * with the person's rights (main drops what they cannot read). A screen's say, not proof of what the person looks at.
 */
export interface BridgeScreenContext {
  recordId: string | null
  fields: string[]
  selected: string[]
}
export const SCREEN_CONTEXT_MAX_FIELDS = 40
export const SCREEN_CONTEXT_MAX_SELECTED = 50

/**
 * Server ops only the app itself asks, never relayed from a screen: `outside.page`'s answer holds the outside id and
 * account (the page's URL), which no screen is handed. A screen asks `ui.open { target: 'outside' }` and main opens it.
 * `compute.document` is what main asks for a screen's `documents.make`: one way to a document, on a person's press.
 */
export const BRIDGE_APP_ONLY_SERVER_OPS = ['outside.page', 'compute.document'] as const

/** `ui.open`: open something in the core app (only what the person may open there); `outside`: the record's page on its outside service, in the browser. */
export type BridgeUiOpenArgs =
  | { target: 'record'; recordId: string }
  | { target: 'file'; path: string }
  | { target: 'consultation'; recordId: string
    /** `consult.open` only (never a screen's `ui.open`): the paragraph quoted, with where it is from. */
    quote?: { source: string; text: string } }
  | { target: 'outside'; recordId: string }
/** What the core app's screen opens itself (`outside` is main's: plugins:openOutside). */
export type BridgeUiOpenInApp = Exclude<BridgeUiOpenArgs, { target: 'outside' }>
/** What a frame asks the core's screen for: `new_document` is `documents.make`'s (never a screen's `ui.open`), made and then opened. */
export type BridgeFrameOpen = BridgeUiOpenInApp | ({ target: 'new_document'; plugin: { id: string; version: string } } & BridgeDocumentsMakeArgs)

/**
 * `ui.open_mail` (v3 段15): open one of the member's mails (`records.mails`' id) in ACB's own window — the inbox's card,
 * where only the member's press sends. The app opens it and says nothing back of it: the card reads the mail with the
 * member's own session, and whether it went is not the screen's to hear (it reads `records.mails` again).
 */
export interface BridgeOpenMailArgs { recordId: string }
const MAIL_RECORD_PREFIX = 'outbound_message-'

/** A call as read: one for the server (its op's name and arguments not looked into), a run's, `ui.open`, `screen.context`, or a document's (main reads it). */
export type BridgeCall =
  | { to: 'server'; op: string; args: Record<string, unknown> }
  | { to: 'runs'; op: string; args: Record<string, unknown> }
  | { to: 'app'; op: 'ui.open'; args: BridgeUiOpenArgs }
  | { to: 'app'; op: 'screen.context'; args: BridgeScreenContext }
  | { to: 'app'; op: 'consult.events'; args: { after: number; version: number } }
  | { to: 'app'; op: 'ui.open_mail'; args: BridgeOpenMailArgs }
  | { to: 'documents'; op: 'documents.read'; args: BridgeDocumentsReadArgs }
  | { to: 'app'; op: 'consult.open'; args: BridgeConsultOpenArgs }
  | { to: 'app'; op: 'documents.make'; args: BridgeDocumentsMakeArgs }

/** What a call answers (main → renderer → frame, with the frame's `id` added). */
export type PluginBridgeAnswer =
  | { ok: true; data: unknown }
  | { ok: false; error: { code: string; message: string } }

/** A document made for a screen (`plugins:makeDocument`): where it is on this PC, for the app to open it. */
export type PluginDocumentMade = { ok: true; data: { path: FullPath; name: string } } | Extract<PluginBridgeAnswer, { ok: false }>

/** Codes the app itself answers with (the server's own codes, `PLUGIN_BRIDGE_REFUSED` first, pass through). */
export const BRIDGE_ERROR = {
  badRequest: 'BAD_REQUEST',
  unknownOp: 'UNKNOWN_OP',
  busy: 'BUSY',
  notAvailable: 'NOT_AVAILABLE',
  offline: 'OFFLINE',
  failed: 'FAILED',
  /** Something only a person starts was asked with nobody pressing, or from a screen not seen (pressed.ts `pressedAndSeen`). */
  notPressed: NOT_PRESSED.code,
} as const

/** The fixed words of `NOT_PRESSED`: the screen may show them as they are (nothing of the screen's rides on them). */
export const NOT_PRESSED_TEXT = NOT_PRESSED.error
/**
 * From `PRESS_NEEDS_UI_APP` on, what changes something or takes the person somewhere happens only on their press: the
 * app marks a call that arrives with a press on the screen they see (`pressed: true`), the server's door refuses a
 * changing op without it, and the app refuses its own such ops (`appOpNeedsPress`). Older screens work as they did.
 */
export { PRESS_NEEDS_UI_APP }

/**
 * The ops the app answers itself (its own, and a run's held by main) and whether each needs the person's press from
 * `PRESS_NEEDS_UI_APP` on. Every one is listed (the type asks for each): a new app op is decided here. `runs.start` is
 * not: the server's door decides it with its other ops, from the op's kind, and the app only carries the mark.
 * Stopping is never held back: a person can always stop what runs.
 */
export const APP_OP_NEEDS_PRESS: Readonly<Record<BridgeLocalOp | Exclude<keyof typeof RUN_OPS, 'runs.start'>, boolean>> = {
  'ui.open': true,
  'ui.open_mail': true,
  'consult.open': true,
  'documents.make': true,
  'ui.confirm': true,
  'runs.answer': true,
  'runs.open': true,
  'runs.stop': false,
  'runs.list': false,
  'runs.events': false,
  'screen.context': false,
  'consult.events': false,
  'documents.read': false,
}
export const appOpNeedsPress = (op: string): boolean => Object.prototype.hasOwnProperty.call(APP_OP_NEEDS_PRESS, op) && APP_OP_NEEDS_PRESS[op as keyof typeof APP_OP_NEEDS_PRESS]

/** The fixed words where this app (or the demo page) cannot open a record's outside page. */
export const OUTSIDE_NOT_HERE_TEXT = 'この画面からは、つなぎ先の画面を開けません。'

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }

const extraKeys = (o: Record<string, unknown>, allowed: readonly string[]): string | null => {
  const extra = Object.keys(o).filter(k => !allowed.includes(k))
  return extra.length > 0 ? `unknown keys: ${extra.slice(0, 5).join(', ')}` : null
}

function uiOpenArgs(a: Record<string, unknown>): Parsed<BridgeUiOpenArgs> {
  if (a.target === 'record' || a.target === 'consultation' || a.target === 'outside') {
    const extra = extraKeys(a, ['target', 'recordId'])
    if (extra) return { ok: false, error: extra }
    if (!isRecordId(a.recordId)) return { ok: false, error: 'recordId' }
    return { ok: true, value: { target: a.target, recordId: a.recordId } }
  }
  if (a.target === 'file') {
    const extra = extraKeys(a, ['target', 'path'])
    if (extra) return { ok: false, error: extra }
    if (!isCompanyPath(a.path)) return { ok: false, error: 'path' }
    return { ok: true, value: { target: 'file', path: a.path } }
  }
  return { ok: false, error: 'target' }
}

function openMailArgs(a: Record<string, unknown>): Parsed<BridgeOpenMailArgs> {
  const extra = extraKeys(a, ['recordId'])
  if (extra) return { ok: false, error: extra }
  if (!isRecordId(a.recordId) || !a.recordId.startsWith(MAIL_RECORD_PREFIX)) return { ok: false, error: 'recordId' }
  return { ok: true, value: { recordId: a.recordId } }
}

/** `screen.context`'s arguments, exactly (also main's check of what the renderer hands the consultation). */
export function parseScreenContext(a: unknown): Parsed<BridgeScreenContext> {
  if (!isObj(a)) return { ok: false, error: 'args must be an object' }
  const extra = extraKeys(a, ['recordId', 'fields', 'selected'])
  if (extra) return { ok: false, error: extra }
  const recordId = a.recordId ?? null
  if (recordId !== null && !isRecordId(recordId)) return { ok: false, error: 'recordId' }
  const fields = a.fields ?? []
  if (!Array.isArray(fields) || fields.length > SCREEN_CONTEXT_MAX_FIELDS || !fields.every(f => typeof f === 'string' && ONTOLOGY_NAME_RE.test(f))) return { ok: false, error: 'fields' }
  if (recordId === null && fields.length > 0) return { ok: false, error: 'fields' }
  const selected = a.selected ?? []
  if (!Array.isArray(selected) || selected.length > SCREEN_CONTEXT_MAX_SELECTED || !selected.every(isRecordId)) return { ok: false, error: 'selected' }
  return { ok: true, value: { recordId, fields: [...new Set(fields as string[])], selected: [...new Set(selected as string[])] } }
}

/** An op's name on the wire: lower-case words with dots between (`records.query`), 64 characters at most. */
const OP_RE = /^(?=.{3,64}$)[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/

/**
 * What keeps `args` from reaching the server as they are, or null. JSON writes not-a-number, a hole in a list and
 * `undefined` as an empty value or as nothing, and a date or another object as something else: the server would take
 * what it got for what the screen meant (an amount emptied). Walked without recursion and counted (values and
 * characters), so a value that goes round ends; a long list, or an object of another kind, is refused before its
 * places are listed, because this runs in the app's window and a frame may send anything.
 */
function notCarried(args: Record<string, unknown>): 'args too large' | 'args must be JSON' | null {
  const rest: unknown[] = [args]
  let chars = 0
  for (let seen = 0; rest.length > 0; seen++) {
    if (seen + rest.length + chars > MAX_BRIDGE_ARGS_CHARS) return 'args too large'
    const v = rest.pop()
    if (typeof v === 'string') { chars += v.length; continue }
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) continue
    if (typeof v !== 'object') return 'args must be JSON'
    const list = Array.isArray(v)
    if (list && v.length > MAX_BRIDGE_ARGS_CHARS) return 'args too large'
    if (!list && !isPlain(v)) return 'args must be JSON'
    const names = Object.keys(v)
    // A list holds each of its places, and nothing else by name.
    if (list && (names.length !== v.length || names.some((n, i) => n !== String(i)))) return 'args must be JSON'
    for (const n of names) {
      if (!list) chars += n.length
      rest.push((v as Record<string, unknown>)[n])
    }
  }
  if (chars > MAX_BRIDGE_ARGS_CHARS) return 'args too large'
  try { return JSON.stringify(args).length > MAX_BRIDGE_ARGS_CHARS ? 'args too large' : null } catch { return 'args must be JSON' }
}
/** An object of names and values only (of any window's `Object`), not a date, a map, a typed list… */
function isPlain(v: object): boolean {
  const proto = Object.getPrototypeOf(v) as object | null
  return proto === null || Object.getPrototypeOf(proto) === null
}

/** Read one call; `error` is `unknown op` for a name that is none, or an app op this app does not have. */
export function parseBridgeCall(op: unknown, args: unknown): Parsed<BridgeCall> {
  if (typeof op !== 'string' || !OP_RE.test(op) || (isAppOp(op) && !(BRIDGE_LOCAL_OPS as readonly string[]).includes(op))) return { ok: false, error: 'unknown op' }
  if ((BRIDGE_APP_ONLY_SERVER_OPS as readonly string[]).includes(op)) return { ok: false, error: 'unknown op' }
  const a = args === undefined ? {} : args
  if (!isObj(a)) return { ok: false, error: 'args must be an object' }
  const lost = notCarried(a)
  if (lost) return { ok: false, error: lost }
  if (isRunOp(op)) return { ok: true, value: { to: 'runs', op, args: a } }
  if (op === 'consult.events') {
    const ce = readConsultEventsArgs(a)
    return ce ? { ok: true, value: { to: 'app', op, args: ce } } : { ok: false, error: 'after, version' }
  }
  if (op === 'consult.open') {
    const extra = extraKeys(a, ['recordId', 'path', 'version', 'paragraphId'])
    if (extra) return { ok: false, error: extra }
    if (!isRecordId(a.recordId)) return { ok: false, error: 'recordId' }
    if (!isCompanyPath(a.path)) return { ok: false, error: 'path' }
    if (typeof a.version !== 'string' || !DOCUMENT_VERSION_RE.test(a.version)) return { ok: false, error: 'version' }
    if (typeof a.paragraphId !== 'string' || !PARAGRAPH_ID_RE.test(a.paragraphId)) return { ok: false, error: 'paragraphId' }
    return { ok: true, value: { to: 'app', op, args: { recordId: a.recordId, path: a.path, version: a.version, paragraphId: a.paragraphId } } }
  }
  if (op === 'documents.read') {
    const extra = extraKeys(a, ['recordId', 'path'])
    if (extra) return { ok: false, error: extra }
    if (!isRecordId(a.recordId)) return { ok: false, error: 'recordId' }
    if (!isCompanyPath(a.path)) return { ok: false, error: 'path' }
    return { ok: true, value: { to: 'documents', op, args: { recordId: a.recordId, path: a.path } } }
  }
  if (op === 'documents.make') {
    const extra = extraKeys(a, ['recordId', 'document'])
    if (extra) return { ok: false, error: extra }
    if (!isRecordId(a.recordId)) return { ok: false, error: 'recordId' }
    if (typeof a.document !== 'string' || !ONTOLOGY_NAME_RE.test(a.document)) return { ok: false, error: 'document' }
    return { ok: true, value: { to: 'app', op, args: { recordId: a.recordId, document: a.document } } }
  }
  if (op === 'screen.context') {
    const sc = parseScreenContext(a)
    return sc.ok ? { ok: true, value: { to: 'app', op, args: sc.value } } : sc
  }
  if (op === 'ui.open_mail') {
    const m = openMailArgs(a)
    return m.ok ? { ok: true, value: { to: 'app', op, args: m.value } } : m
  }
  if (op !== 'ui.open') return { ok: true, value: { to: 'server', op, args: a } }
  const ui = uiOpenArgs(a)
  return ui.ok ? { ok: true, value: { to: 'app', op, args: ui.value } } : ui
}
