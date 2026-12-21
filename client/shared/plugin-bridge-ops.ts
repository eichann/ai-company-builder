/**
 * The calls a plugin's screen may make on its bridge, as the app reads them
 * (stage 4b A5, `.claude/rules/plugin-frame.md`): the server's ops
 * (`shared/types/plugin-bridge.ts` `PLUGIN_BRIDGE_OPS`, B6) plus `ui.open`,
 * which the core screen handles itself and never sends. Each op's arguments
 * have exactly the keys the server takes, so a frame cannot slip in anything
 * the list does not name (an actor, provenance, attachments, another plugin);
 * deeper rules (types, `via`, the person's rights) are the server's. Pure;
 * used by the renderer's bridge host and again by main before sending.
 */
import { RECORD_ID_RE } from '../../shared/core/records'
import { normalizeRecordTitle, TAG_MAX_LENGTH, TAGS_MAX_COUNT } from '../../shared/core/record-types'
import { PLUGIN_BRIDGE_OPS, PLUGIN_BRIDGE_VERSION, type PluginBridgeOp } from '../../shared/types/plugin-bridge'

/**
 * The envelope's version a frame is told in the hello (`{ type: 'acb-bridge', bridge }`): the message shape, which bridge
 * 2 did not change — so a screen of bridge 1 that checks it still starts. Which ops a screen has is its declaration's
 * `ui.bridge` (`APP_BRIDGE_VERSIONS`).
 */
export const APP_BRIDGE_VERSION = 1
/** Every bridge version this app speaks (`ui.bridge` in the declaration): a screen of any of them is shown. */
export const APP_BRIDGE_VERSIONS: readonly number[] = Array.from({ length: PLUGIN_BRIDGE_VERSION }, (_, i) => i + 1)

/** Handled by the core app's screen (opens what the person may open there); never sent to the server. */
export const BRIDGE_LOCAL_OPS = ['ui.open'] as const
export type BridgeLocalOp = typeof BRIDGE_LOCAL_OPS[number]
/** Every op a frame may call: the server's and the local ones. */
export const BRIDGE_OPS: readonly string[] = [...PLUGIN_BRIDGE_OPS, ...BRIDGE_LOCAL_OPS]

/** `ui.open`: open something in the core app (only what the person may open there). */
export type BridgeUiOpenArgs =
  | { target: 'record'; recordId: string }
  | { target: 'file'; path: string }
  | { target: 'consultation'; recordId: string }

/** A call after its arguments were read: a server op with its args, or `ui.open`. */
export type BridgeCall =
  | { op: PluginBridgeOp; args: Record<string, unknown> }
  | { op: 'ui.open'; args: BridgeUiOpenArgs }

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

const NAME_RE = /^[a-z][a-z0-9_]{0,63}$/
const MAX_TEXT = 2000
const MAX_PATH = 1000
/** Arguments of one call, as JSON. */
export const MAX_BRIDGE_ARGS_CHARS = 64_000

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }
type FieldValue = string | number | boolean | null

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
/** A list with no holes, each item passing `ok` (`[].every` skips holes, which JSON then sends as null). */
function listOf(v: unknown, max: number, ok: (x: unknown) => boolean, min = 0): boolean {
  if (!Array.isArray(v) || v.length < min || v.length > max) return false
  for (let i = 0; i < v.length; i++) if (!(i in v) || !ok(v[i])) return false
  return true
}
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
const isName = (v: unknown): v is string => typeof v === 'string' && NAME_RE.test(v)
const isRecordId = (v: unknown): v is string => typeof v === 'string' && RECORD_ID_RE.test(v)
/** A member id as the server names people (an opaque account id: plain characters, bounded). */
const isMemberId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(v)
/** A create's own id from the screen (the same id again is the same create). */
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,64}$/
const extraKeys = (o: Record<string, unknown>, allowed: readonly string[]): string | null => {
  const extra = Object.keys(o).filter(k => !allowed.includes(k))
  return extra.length > 0 ? `unknown keys: ${extra.slice(0, 5).join(', ')}` : null
}
const isFieldValue = (v: unknown): v is FieldValue => v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))
/** A company path as the person sees it: relative, `/`-separated, no `.` / `..` segments. */
const isCompanyPath = (p: unknown): p is string =>
  str(p, MAX_PATH) && !/[\0\\]/.test(p) && !p.startsWith('/') && p.split('/').every(seg => seg !== '' && seg !== '.' && seg !== '..')
const fieldValues = (v: unknown): boolean =>
  isObj(v) && Object.keys(v).length <= 100 && Object.entries(v).every(([k, x]) => NAME_RE.test(k) && isFieldValue(x))
const stateList = (v: unknown): boolean => listOf(v, 50, isName)
/** A 業務の関数's answer as the screen showed it: its name, the values, the answer (the server checks it against its own run). */
const isComputed = (v: unknown): boolean => isObj(v) && !extraKeys(v, ['name', 'input', 'answer']) && isName(v.name) && (v.input === undefined || fieldValues(v.input)) && isObj(v.answer)
// The value shapes of `fields` are the records query's (the server checks them); here only the names.
const fieldFilter = (v: unknown): boolean => isObj(v) && Object.keys(v).length <= 50 && Object.keys(v).every(k => NAME_RE.test(k))
const linkValues = (v: unknown): boolean =>
  isObj(v) && Object.keys(v).length <= 50 && Object.entries(v).every(([k, x]) => NAME_RE.test(k) &&
    (x === null || isRecordId(x) || listOf(x, 200, isRecordId)))

/** Each server op's keys (B6's `PluginBridgeRequest` args) and the check of each value the app can make. */
const SERVER_ARGS: Record<PluginBridgeOp, { required: readonly string[]; checks: Record<string, (v: unknown) => boolean> }> = {
  'records.query': {
    required: ['type'],
    checks: {
      type: isName,
      state: stateList,
      fields: fieldFilter,
      linkedTo: v => isObj(v) && !extraKeys(v, ['id', 'hops']) && isRecordId(v.id) && (v.hops === undefined || v.hops === 1 || v.hops === 2),
      link: v => isObj(v) && !extraKeys(v, ['name', 'id']) && isName(v.name) && isRecordId(v.id),
      sort: v => isObj(v) && !extraKeys(v, ['field', 'order']) && isName(v.field) && (v.order === undefined || v.order === 'asc' || v.order === 'desc'),
      text: v => str(v, 200),
      limit: v => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 200,
      offset: v => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 10_000,
      countOnly: v => typeof v === 'boolean',
    },
  },
  'records.get': { required: ['recordId'], checks: { recordId: isRecordId } },
  'records.act': {
    required: ['recordId', 'action', 'expectedVersion'],
    checks: {
      recordId: isRecordId,
      action: isName,
      expectedVersion: v => Number.isInteger(v) && (v as number) >= 0,
      note: v => str(v, MAX_TEXT),
      args: fieldValues,
      links: linkValues,
      // An action marked `decision`: what it rests on (references; the server checks the shape).
      decision: isObj,
      // Bridge 3: the 業務の関数's answer the screen showed ({ name, input?, answer }); the server computes it again.
      computed: isComputed,
    },
  },
  'approvals.request': {
    required: ['recordId', 'operation', 'input'],
    checks: {
      recordId: v => v === null || isRecordId(v),
      operation: isName,
      // The operation's own body (`{ expectedVersion, fields, note?, basis? }`, or a create's).
      input: isObj,
      computed: isComputed,
    },
  },
  // Bridge 2 (shared/types/plugin-bridge.ts `PLUGIN_BRIDGE_V2_OPS`).
  'records.count': { required: ['type'], checks: { type: isName, by: isName, state: stateList, fields: fieldFilter } },
  'records.sum': { required: ['type', 'field'], checks: { type: isName, field: isName, by: isName, state: stateList, fields: fieldFilter } },
  'people.names': { required: ['ids'], checks: { ids: v => listOf(v, 200, isMemberId, 1) } },
  'me.roles': { required: [], checks: {} },
  'records.create': {
    required: ['type', 'title', 'requestId'],
    checks: {
      type: isName,
      // The one rule for a title (the engine's): NFC, trimmed, 1–200 characters, one line.
      title: v => !('error' in normalizeRecordTitle(v)),
      requestId: v => typeof v === 'string' && REQUEST_ID_RE.test(v),
      // A value of each kind, or a list of tags (a tags field).
      fields: v => isObj(v) && Object.keys(v).length <= 100 && Object.entries(v).every(([k, x]) => NAME_RE.test(k) &&
        (isFieldValue(x) || listOf(x, TAGS_MAX_COUNT, t => typeof t === 'string' && t.length >= 1 && t.length <= TAG_MAX_LENGTH))),
      links: linkValues,
      folder: isCompanyPath,
      computed: isComputed,
    },
  },
  // Bridge 3: a 業務の関数 by name, on plain values (each value's kind is the server's to check against the declaration).
  'compute.run': { required: ['name'], checks: { name: isName, input: fieldValues } },
}

/** A server op's argument keys and which are required, as this app checks them (compared with the server's contract in tests). */
export function bridgeArgKeys(op: PluginBridgeOp): { keys: readonly string[]; required: readonly string[] } {
  const a = SERVER_ARGS[op]
  return { keys: Object.keys(a.checks), required: a.required }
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

/** Read one call's op and arguments; `error` is `unknown op` for an op the bridge does not have. */
export function parseBridgeCall(op: unknown, args: unknown): Parsed<BridgeCall> {
  if (typeof op !== 'string' || !BRIDGE_OPS.includes(op)) return { ok: false, error: 'unknown op' }
  const a = args === undefined ? {} : args
  if (!isObj(a)) return { ok: false, error: 'args must be an object' }
  let size = 0
  try { size = JSON.stringify(a).length } catch { return { ok: false, error: 'args must be JSON' } }
  if (size > MAX_BRIDGE_ARGS_CHARS) return { ok: false, error: 'args too large' }
  if (op === 'ui.open') {
    const ui = uiOpenArgs(a)
    return ui.ok ? { ok: true, value: { op: 'ui.open', args: ui.value } } : ui
  }
  const shape = SERVER_ARGS[op as PluginBridgeOp]
  const extra = extraKeys(a, Object.keys(shape.checks))
  if (extra) return { ok: false, error: extra }
  for (const key of shape.required) if (!(key in a)) return { ok: false, error: key }
  for (const [key, value] of Object.entries(a)) if (!shape.checks[key](value)) return { ok: false, error: key }
  return { ok: true, value: { op: op as PluginBridgeOp, args: a } }
}
