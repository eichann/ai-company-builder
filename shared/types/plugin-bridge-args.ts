/**
 * The arguments of each op of a plugin screen's bridge, one copy: the server's door refuses by it
 * (services/operations/door.ts), and the app and the plugin kit read a call with it before sending. Exactly these
 * keys, so a screen cannot slip in anything the list does not name (an actor, provenance, attachments, another
 * plugin). A server sees a value only as JSON made it (NaN is null there, a hole in a list too): that a value is the
 * same after JSON is the sender's to check, before it sends. What a value means (types, `via`, the person's rights) is the operation's own. Pure.
 */
import { RECORD_ID_RE } from '../core/records'
import { normalizeRecordTitle, TAG_MAX_LENGTH, TAGS_MAX_COUNT } from '../core/record-types'
import type { PluginBridgeOp } from './plugin-bridge'

const NAME_RE = /^[a-z][a-z0-9_]{0,63}$/
const MAX_TEXT = 2000
const MAX_PATH = 1000
/** Arguments of one call, as JSON. */
export const MAX_BRIDGE_ARGS_CHARS = 64_000
/** The whole request (`PluginBridgeRequest`), in bytes: the arguments above in the widest characters, and room for the rest. */
export const MAX_BRIDGE_REQUEST_BYTES = 256 * 1024

type FieldValue = string | number | boolean | null

export const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
/** A list with no holes, each item passing `ok` (`[].every` skips holes, which JSON then sends as null). */
function listOf(v: unknown, max: number, ok: (x: unknown) => boolean, min = 0): boolean {
  if (!Array.isArray(v) || v.length < min || v.length > max) return false
  for (let i = 0; i < v.length; i++) if (!(i in v) || !ok(v[i])) return false
  return true
}
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
const isName = (v: unknown): v is string => typeof v === 'string' && NAME_RE.test(v)
export const isRecordId = (v: unknown): v is string => typeof v === 'string' && RECORD_ID_RE.test(v)
/** A member id as the server names people (an opaque account id: plain characters, bounded). */
const isMemberId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(v)
/** A create's own id from the screen (the same id again is the same create). */
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,64}$/
/** Whether `o` has a key besides `allowed`. */
const hasOthers = (o: Record<string, unknown>, allowed: readonly string[]): boolean => Object.keys(o).some(k => !allowed.includes(k))
const isFieldValue = (v: unknown): v is FieldValue => v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))
/** A company path as the person sees it: relative, `/`-separated, no `.` / `..` segments. */
export const isCompanyPath = (p: unknown): p is string =>
  str(p, MAX_PATH) && !/[\0\\]/.test(p) && !p.startsWith('/') && p.split('/').every(seg => seg !== '' && seg !== '.' && seg !== '..')
const fieldValues = (v: unknown): boolean =>
  isObj(v) && Object.keys(v).length <= 100 && Object.entries(v).every(([k, x]) => NAME_RE.test(k) && isFieldValue(x))
const stateList = (v: unknown): boolean => listOf(v, 50, isName)
/** A 業務の関数's answer as the screen showed it: its name, the values, the answer (the server checks it against its own run). */
const isComputed = (v: unknown): boolean => isObj(v) && !hasOthers(v, ['name', 'input', 'answer']) && isName(v.name) && (v.input === undefined || fieldValues(v.input)) && isObj(v.answer)
// The value shapes of `fields` are the records query's (the server checks them); here only the names.
const fieldFilter = (v: unknown): boolean => isObj(v) && Object.keys(v).length <= 50 && Object.keys(v).every(k => NAME_RE.test(k))
const linkValues = (v: unknown): boolean =>
  isObj(v) && Object.keys(v).length <= 50 && Object.entries(v).every(([k, x]) => NAME_RE.test(k) &&
    (x === null || isRecordId(x) || listOf(x, 200, isRecordId)))

/** Each op's keys (`PluginBridgeRequest` args), which are required, and the check of each value. A new op does not compile without its row. */
const BRIDGE_ARGS: Record<PluginBridgeOp, { required: readonly string[]; checks: Record<string, (v: unknown) => boolean> }> = {
  'records.query': {
    required: ['type'],
    checks: {
      type: isName,
      state: stateList,
      fields: fieldFilter,
      linkedTo: v => isObj(v) && !hasOthers(v, ['id', 'hops']) && isRecordId(v.id) && (v.hops === undefined || v.hops === 1 || v.hops === 2),
      link: v => isObj(v) && !hasOthers(v, ['name', 'id']) && isName(v.name) && isRecordId(v.id),
      sort: v => isObj(v) && !hasOthers(v, ['field', 'order']) && isName(v.field) && (v.order === undefined || v.order === 'asc' || v.order === 'desc'),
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
  'compute.document': { required: ['recordId', 'document'], checks: { recordId: isRecordId, document: isName } },
  // Bridge 4: a person's step as a run (shared/core/run-events.ts `RUN_OPS`).
  'outside.page': { required: ['recordId'], checks: { recordId: isRecordId } },
  'runs.start': { required: ['recordId', 'step', 'requestId'], checks: { recordId: isRecordId, step: isName, requestId: v => typeof v === 'string' && REQUEST_ID_RE.test(v) } },
  'runs.list': { required: ['recordId'], checks: { recordId: isRecordId } },
  // Bridge 4: what a screen reads around a record.
  'records.linked': { required: ['recordId'], checks: { recordId: isRecordId } },
  'me.person': { required: [], checks: {} },
  'approvals.status': { required: ['recordId'], checks: { recordId: isRecordId } },
  // Bridge 4: 「その場で直す」 and ［元に戻す］ (an update operation's own body; the server checks each field).
  'records.correct': {
    required: ['recordId', 'operation', 'expectedVersion', 'fields'],
    checks: {
      recordId: isRecordId,
      operation: isName,
      expectedVersion: v => Number.isInteger(v) && (v as number) >= 0,
      fields: v => isObj(v) && Object.keys(v).length >= 1 && Object.keys(v).length <= 30 && Object.entries(v).every(([k, x]) => NAME_RE.test(k) && isFieldValue(x)),
    },
  },
  'records.undo': { required: ['recordId', 'operationId'], checks: { recordId: isRecordId, operationId: v => typeof v === 'string' && REQUEST_ID_RE.test(v), fields: v => listOf(v, 50, isName, 1) && new Set(v as string[]).size === (v as string[]).length } },
  // Bridge 4: where the plugin's writes on a record went.
  'records.history': { required: ['recordId'], checks: { recordId: isRecordId } },
  'records.trail': { required: ['recordId'], checks: { recordId: isRecordId } },
  'changes.since': { required: ['type'], checks: { type: isName, cursor: v => typeof v === 'string' && v.length <= 100 } },
  // Bridge 4: what the plugin's own step made for a record.
  'records.made_files': { required: ['recordId'], checks: { recordId: isRecordId } },
  // An OK for an action (`input`: the action's body `{ expectedVersion, args?, note? }`), and a request's state.
  'records.ok_needed': { required: ['recordId', 'action', 'input'], checks: { recordId: isRecordId, action: isName, input: isObj } },
  'records.request_ok': { required: ['recordId', 'action', 'input'], checks: { recordId: isRecordId, action: isName, input: isObj } },
  'records.ok_status': { required: ['approvalId'], checks: { approvalId: isRecordId } },
  // Bridge 4: the member's own mails about a record (v3 段15).
  'records.mails': { required: ['recordId'], checks: { recordId: isRecordId } },
}

/** A server op's argument keys and which are required, compared with the contract's in tests. */
export function bridgeArgKeys(op: PluginBridgeOp): { keys: readonly string[]; required: readonly string[] } {
  const a = BRIDGE_ARGS[op]
  return { keys: Object.keys(a.checks), required: a.required }
}

/** What is wrong with a call's arguments, told from the arguments alone (no grant, record or right was looked at). */
export type BridgeArgsProblem =
  | { kind: 'shape' | 'json' | 'size' }
  | { kind: 'unknown-keys'; keys: string[] }
  /** `key`: one of the op's own argument names (missing, or its value of another shape). */
  | { kind: 'value'; key: string }

export function bridgeArgsProblem(op: PluginBridgeOp, args: unknown): BridgeArgsProblem | null {
  if (!isObj(args)) return { kind: 'shape' }
  let size = 0
  try { size = JSON.stringify(args).length } catch { return { kind: 'json' } }
  if (size > MAX_BRIDGE_ARGS_CHARS) return { kind: 'size' }
  const { required, checks } = BRIDGE_ARGS[op]
  const names = Object.keys(checks)
  const unknown = Object.keys(args).filter(k => !names.includes(k))
  if (unknown.length > 0) return { kind: 'unknown-keys', keys: unknown }
  const bad = [...required.filter(k => !Object.prototype.hasOwnProperty.call(args, k)), ...Object.entries(args).filter(([k, v]) => !checks[k](v)).map(([k]) => k)][0]
  return bad === undefined ? null : { kind: 'value', key: bad }
}

/** The refusal of a problem, for a screen's author: the argument's own name at most, never what the call gave. */
export function bridgeArgsRefusal(p: BridgeArgsProblem): { kind: 'bad-request' | 'too-large'; body: { error: string; code: 'BAD_REQUEST' } } {
  const error = p.kind === 'value' ? p.key : p.kind === 'size' ? 'args too large' : p.kind === 'shape' ? 'args must be an object' : p.kind === 'json' ? 'args must be JSON' : 'unknown keys'
  return { kind: p.kind === 'size' ? 'too-large' : 'bad-request', body: { error, code: 'BAD_REQUEST' } }
}
