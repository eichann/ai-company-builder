/**
 * The calls a plugin's screen may make on its bridge, as the app reads them. The app relays: a server op goes to the
 * server as it is, and the server alone knows its ops, their arguments and what the person may do
 * (server/src/services/operations/door.ts), so a new op there needs no new app. Read here, and only here:
 * - the message's shape and size, and that JSON carries every value unchanged (the server cannot see that one was not);
 * - every `ui.*` op, which is the app's own: `ui.open` is read exactly, any other is refused and never sent.
 * Pure; used by the renderer's bridge host and again by main before sending.
 */
import { MAX_BRIDGE_ARGS_CHARS, isCompanyPath, isObj, isRecordId } from '../../shared/types/plugin-bridge-args'

/**
 * The envelope's version a frame is told in the hello (`{ type: 'acb-bridge', bridge }`): the message shape. Which ops a
 * screen has is its declaration's `ui.bridge`, which the server reads (when it takes the plugin, and at each call).
 */
export const APP_BRIDGE_VERSION = 1
/**
 * The app's own part of a screen (`ui.app`: the `ui.*` ops, the places, the file kinds, the hello) this app has.
 * 2: it holds a screen's runs (`runs.*`, shared/core/run-events.ts), answered by main (features/plugin-steps/runs.ts).
 */
export const APP_UI_VERSION = 2

/** A business plugin's run (`runs.*`): main holds it (the consultation is on this PC); main asks the server's door itself. */
export const isRunOp = (op: unknown): boolean => typeof op === 'string' && op.startsWith('runs.')

/** Handled by the core app's screen (opens what the person may open there); never sent to the server. */
export const BRIDGE_LOCAL_OPS = ['ui.open'] as const
export type BridgeLocalOp = typeof BRIDGE_LOCAL_OPS[number]
/** The app's own ops, known or not: a later app's `ui.` op is not the server's to answer. */
export const isAppOp = (op: unknown): boolean => typeof op === 'string' && op.startsWith('ui.')

/** `ui.open`: open something in the core app (only what the person may open there). */
export type BridgeUiOpenArgs =
  | { target: 'record'; recordId: string }
  | { target: 'file'; path: string }
  | { target: 'consultation'; recordId: string }

/** A call as read: one for the server (its op's name and arguments not looked into), or `ui.open`. */
export type BridgeCall =
  | { to: 'server'; op: string; args: Record<string, unknown> }
  | { to: 'runs'; op: string; args: Record<string, unknown> }
  | { to: 'app'; op: 'ui.open'; args: BridgeUiOpenArgs }

/** What a call answers (main → renderer → frame, with the frame's `id` added). */
export type PluginBridgeAnswer =
  | { ok: true; data: unknown }
  | { ok: false; error: { code: string; message: string } }

/** Codes the app itself answers with (the server's own codes, `PLUGIN_BRIDGE_REFUSED` first, pass through). */
export const BRIDGE_ERROR = {
  badRequest: 'BAD_REQUEST',
  unknownOp: 'UNKNOWN_OP',
  busy: 'BUSY',
  notAvailable: 'NOT_AVAILABLE',
  offline: 'OFFLINE',
  failed: 'FAILED',
} as const

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }

const extraKeys = (o: Record<string, unknown>, allowed: readonly string[]): string | null => {
  const extra = Object.keys(o).filter(k => !allowed.includes(k))
  return extra.length > 0 ? `unknown keys: ${extra.slice(0, 5).join(', ')}` : null
}

function uiOpenArgs(a: Record<string, unknown>): Parsed<BridgeUiOpenArgs> {
  if (a.target === 'record' || a.target === 'consultation') {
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
  if (typeof op !== 'string' || !OP_RE.test(op) || (isAppOp(op) && op !== 'ui.open')) return { ok: false, error: 'unknown op' }
  const a = args === undefined ? {} : args
  if (!isObj(a)) return { ok: false, error: 'args must be an object' }
  const lost = notCarried(a)
  if (lost) return { ok: false, error: lost }
  if (isRunOp(op)) return { ok: true, value: { to: 'runs', op, args: a } }
  if (op !== 'ui.open') return { ok: true, value: { to: 'server', op, args: a } }
  const ui = uiOpenArgs(a)
  return ui.ok ? { ok: true, value: { to: 'app', op, args: ui.value } } : ui
}
