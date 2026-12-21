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
import { MAX_BRIDGE_ARGS_CHARS, bridgeArgsProblem, bridgeArgsRefusal, isCompanyPath, isObj, isRecordId } from '../../shared/types/plugin-bridge-args'
import { PLUGIN_BRIDGE_OPS, type PluginBridgeOp } from '../../shared/types/plugin-bridge'

/**
 * The envelope's version a frame is told in the hello (`{ type: 'acb-bridge', bridge }`): the message shape, which bridge
 * 2 did not change — so a screen of bridge 1 that checks it still starts. Which ops a screen has is its declaration's
 * `ui.bridge` (`APP_BRIDGE_VERSIONS`).
 */
export const APP_BRIDGE_VERSION = 1
/**
 * Every bridge version this app speaks (`ui.bridge` in the declaration): a screen of any of them is shown. The app's
 * own list, not the server's newest (`PLUGIN_BRIDGE_VERSION`): a version the server takes on is not one this app can send.
 */
export const APP_BRIDGE_VERSIONS: readonly number[] = [1, 2, 3]
/** The app's own part of a screen (`ui.app`) this app has: a screen that needs a later one is not shown. */
export const APP_UI_VERSION = 1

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

/** Read one call's op and arguments; `error` is `unknown op` for an op the bridge does not have. */
export function parseBridgeCall(op: unknown, args: unknown): Parsed<BridgeCall> {
  if (typeof op !== 'string' || !BRIDGE_OPS.includes(op)) return { ok: false, error: 'unknown op' }
  const a = args === undefined ? {} : args
  if (!isObj(a)) return { ok: false, error: 'args must be an object' }
  if (op === 'ui.open') {
    let size = 0
    try { size = JSON.stringify(a).length } catch { return { ok: false, error: 'args must be JSON' } }
    if (size > MAX_BRIDGE_ARGS_CHARS) return { ok: false, error: 'args too large' }
    const ui = uiOpenArgs(a)
    return ui.ok ? { ok: true, value: { op: 'ui.open', args: ui.value } } : ui
  }
  const problem = bridgeArgsProblem(op as PluginBridgeOp, a)
  if (problem) return { ok: false, error: problem.kind === 'unknown-keys' ? `unknown keys: ${problem.keys.slice(0, 5).join(', ')}` : bridgeArgsRefusal(problem).body.error }
  return { ok: true, value: { op: op as PluginBridgeOp, args: a } }
}
