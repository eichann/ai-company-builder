// The bridge of a plugin's screen, main's part (stage 4b, plan A5, plugin-frame.md):
//   plugins:bridge   one call a frame made, forwarded to the server with the member's session
//
// The renderer's bridge host (src/features/plugins) receives `{ id, op, args }` on the one port
// it handed the frame, and passes the call here with the plugin of the frame it created. Main
// reads the call again (`parseBridgeCall`: its shape and size, values JSON carries unchanged, never a
// `ui.*` op), refuses a package the app does not keep for that company now, and sends B6's `PluginBridgeRequest`
// (`{ pluginId, version, op, args }`) to `POST /api/companies/:companyId/plugin-bridge`, which
// decides (the op and its arguments, the person × what the company allowed the plugin × the
// operation's `via`) and records `via: plugin`. Only the main window may call. Nothing of a call is
// logged, its op's name neither (any word of the screen's): only the status and the code.
//   plugins:openOutside   a screen's ui.open { target: 'outside', recordId }: main asks the server for the record's page
//                         (`outside.page`, an op no screen may send) and opens it in the browser through the guard of
//                         every outside link (external-url.ts), https only. The URL holds the outside id and account:
//                         it never leaves main and is never logged.
//   plugins:makeDocument  a screen's documents.make: main asks the server for the page filled from the record
//                         (`compute.document`) and keeps it in the member's own 今日のフォルダ.

import { COMPANY_ID_RE } from '../../../../shared/core/plugin-declaration-rules'
import type { PluginBridgeRequest } from '../../../../shared/types/plugin-bridge'
import type { FilledDocument } from '../../../../shared/types/plugin-bridge-answers'
import type { PluginPackageRef } from '../../../shared/plugin-bridge'
import { isRecordId } from '../../../../shared/types/plugin-bridge-args'
import { BRIDGE_ERROR, parseBridgeCall, type BridgeDocumentsReadArgs, type PluginBridgeAnswer, type PluginDocumentMade } from '../../../shared/plugin-bridge-ops'
import type { ReplyPageSaveResult } from '../../../shared/reply-pages'
import type { IpcRegistrar } from '../../ipc/registrar'
import { safeLog, type SafeLog, logAnswerCode } from '../../app-log'

export interface PluginBridgeDeps {
  baseUrl: () => string
  cookies: () => string[]
  /** The app keeps this package for this company now (store.ts `keptPackage`); the server checks the grant again. */
  keeps: (pluginId: string, version: string, companyId: string) => boolean
  /** Only the main window shows plugin screens. */
  isMainWindow: (senderId: number) => boolean
  fetch?: typeof fetch
  log?: Pick<SafeLog, 'warn'>
  timeoutMs?: number
  /** The browser, through the app's one outside-link guard (external-url.ts `openAllowedLink`); only a page `outside.page` answered, https. */
  openExternal?: (url: string) => Promise<void>
  /** Milliseconds since some start (Date.now): one page a screen's plugin opens per `OUTSIDE_OPEN_GAP_MS`. */
  now?: () => number
  /**
   * A screen's run call (`runs.*`, features/plugin-steps/runs.ts): main answers it, asking the server's door itself.
   * `pressed`: the call arrived with the person's press, as the renderer's host judged it.
   */
  runs?: (companyId: string, plugin: PluginPackageRef, op: string, args: Record<string, unknown>, pressed: boolean) => Promise<PluginBridgeAnswer> | null
  /** A screen's `documents.read` (documents.ts): main reads the file on this PC, only one the server lists. */
  documents?: (companyId: string, plugin: PluginPackageRef, args: BridgeDocumentsReadArgs) => Promise<PluginBridgeAnswer>
  /** Keeps a made document in the member's 今日のフォルダ, never over another file (reply-pages/ipc.ts `createPageSaver`). */
  savePage?: (rootPath: unknown, todayFolder: unknown, title: string, html: string) => Promise<ReplyPageSaveResult>
}

/** A screen opens at most one outside page this often: browser tabs are the person's, not the screen's to fill. */
export const OUTSIDE_OPEN_GAP_MS = 2_000
/** How long main waits for the server's page: a browser opened long after the press is not what the person pressed for. */
export const OUTSIDE_ANSWER_MS = 10_000

const OFFLINE_TEXT = 'サーバーにつながっていません。つながってから、もう一度お試しください。'
const NOT_AVAILABLE_TEXT = 'この画面は、いまは使えません。'

const refuse = (code: string, message: string): Extract<PluginBridgeAnswer, { ok: false }> => ({ ok: false, error: { code, message } })
const NO_PAGE_TEXT = 'この記録は、つなぎ先の画面では開けません。'
const TOO_SOON_TEXT = '少し待ってから、もう一度お試しください。'

/** The page `outside.page` answered, as main opens it: a string, https (the opener's guard then checks it again). */
function outsidePageOf(data: unknown): string | null {
  const url = data !== null && typeof data === 'object' ? (data as { url?: unknown }).url : undefined
  if (typeof url !== 'string' || url.length > 2000) return null
  try {
    return new URL(url).protocol === 'https:' ? url : null
  } catch {
    return null
  }
}

export function createPluginBridgeApi(deps: PluginBridgeDeps) {
  const doFetch = deps.fetch ?? fetch
  const log = deps.log ?? safeLog
  const now = deps.now ?? Date.now
  /** When each plugin's screen last had an outside page opened (per company and plugin). */
  const lastOpened = new Map<string, number>()

  /**
   * One call to the server's door for a package the app keeps (the op and arguments are the server's to judge).
   * `pressed`: the person's press came with it (sent only then, so a server that does not know the mark never sees it).
   */
  async function relay(companyId: string, ref: PluginPackageRef, op: string, args: Record<string, unknown>, how: { waitMs?: number; pressed?: boolean } = {}): Promise<PluginBridgeAnswer> {
    const waitMs = how.waitMs ?? deps.timeoutMs ?? 30_000
    if (!deps.keeps(ref.id, ref.version, companyId)) return refuse(BRIDGE_ERROR.notAvailable, NOT_AVAILABLE_TEXT)
    const base = deps.baseUrl().replace(/\/+$/, '')
    const cookies = deps.cookies()
    if (!base || cookies.length === 0) return refuse(BRIDGE_ERROR.offline, OFFLINE_TEXT)
    // The op's name is the server's to know (`PluginBridgeRequest.op` is what it has today).
    const body: Omit<PluginBridgeRequest, 'op'> & { op: string; pressed?: true } = { pluginId: ref.id, version: ref.version, op, args, ...(how.pressed === true ? { pressed: true as const } : {}) }
    let res: Response
    try {
      res = await doFetch(`${base}/api/companies/${encodeURIComponent(companyId)}/plugin-bridge`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(waitMs),
        headers: { Cookie: cookies.join('; '), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    } catch {
      log.warn('[plugins] bridge: the server could not be reached')
      return refuse(BRIDGE_ERROR.offline, OFFLINE_TEXT)
    }
    const json = (await res.json().catch(() => null)) as { data?: unknown; error?: unknown; code?: unknown } | null
    if (res.ok) return { ok: true, data: json?.data ?? null }
    const code = typeof json?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(json.code) ? json.code : null
    log.warn('[plugins] bridge: answered', { status: res.status, code: logAnswerCode(code) })
    if (res.status >= 500) return refuse(BRIDGE_ERROR.failed, `サーバーでエラーが起きました（HTTP ${res.status}）。`)
    const message = typeof json?.error === 'string' ? json.error.slice(0, 500) : NOT_AVAILABLE_TEXT
    return refuse(code ?? (res.status === 404 ? BRIDGE_ERROR.notAvailable : `HTTP_${res.status}`), message)
  }

  return {
    relay,
    async call(companyId: unknown, plugin: unknown, op: unknown, args: unknown, pressedArg?: unknown): Promise<PluginBridgeAnswer> {
      // Only `true` is a press: anything else the renderer sent is none.
      const pressed = pressedArg === true
      if (typeof companyId !== 'string' || !COMPANY_ID_RE.test(companyId)) return refuse(BRIDGE_ERROR.badRequest, 'company')
      const ref = plugin as Partial<PluginPackageRef> | null
      if (!ref || typeof ref.id !== 'string' || typeof ref.version !== 'string') return refuse(BRIDGE_ERROR.badRequest, 'plugin')
      const parsed = parseBridgeCall(op, args)
      if (!parsed.ok) return refuse(parsed.error === 'unknown op' ? BRIDGE_ERROR.unknownOp : BRIDGE_ERROR.badRequest, parsed.error)
      // Opening something is the core app's screen's (it never reaches the server).
      const call = parsed.value
      if (call.to === 'app') return refuse(BRIDGE_ERROR.unknownOp, 'not a server operation')
      const pkg = { id: ref.id, version: ref.version }
      if (call.to === 'runs') {
        if (!deps.keeps(pkg.id, pkg.version, companyId)) return refuse(BRIDGE_ERROR.notAvailable, NOT_AVAILABLE_TEXT)
        return (deps.runs?.(companyId, pkg, call.op, call.args, pressed)) ?? refuse(BRIDGE_ERROR.unknownOp, 'not an operation')
      }
      if (call.to === 'documents') {
        if (!deps.keeps(pkg.id, pkg.version, companyId)) return refuse(BRIDGE_ERROR.notAvailable, NOT_AVAILABLE_TEXT)
        return deps.documents ? deps.documents(companyId, pkg, call.args) : refuse(BRIDGE_ERROR.unknownOp, 'not an operation')
      }
      return relay(companyId, pkg, call.op, call.args, { pressed })
    },

    /** A screen's `documents.make`: the page the server filled from the record, kept as it came in the member's 今日のフォルダ. */
    async makeDocument(companyId: unknown, plugin: unknown, args: unknown, rootPath: unknown, todayFolder: unknown): Promise<PluginDocumentMade> {
      if (typeof companyId !== 'string' || !COMPANY_ID_RE.test(companyId)) return refuse(BRIDGE_ERROR.badRequest, 'company')
      const ref = plugin as Partial<PluginPackageRef> | null
      if (!ref || typeof ref.id !== 'string' || typeof ref.version !== 'string') return refuse(BRIDGE_ERROR.badRequest, 'plugin')
      const parsed = parseBridgeCall('documents.make', args)
      if (!parsed.ok || parsed.value.op !== 'documents.make') return refuse(BRIDGE_ERROR.badRequest, 'args')
      if (!deps.savePage) return refuse(BRIDGE_ERROR.notAvailable, NOT_AVAILABLE_TEXT)
      const answer = await relay(companyId, { id: ref.id, version: ref.version }, 'compute.document', { ...parsed.value.args })
      if (!answer.ok) return answer
      const page = answer.data as Partial<FilledDocument> | null
      if (typeof page?.html !== 'string' || typeof page.name !== 'string') return refuse(BRIDGE_ERROR.failed, '資料を作れませんでした。もう一度お試しください。')
      const saved = await deps.savePage(rootPath, todayFolder, page.name, page.html)
      return saved.success ? { ok: true, data: { path: saved.path, name: saved.name } } : refuse(BRIDGE_ERROR.failed, saved.error)
    },

    /** A screen's ［外で開く］: the record's page on its outside service, asked and opened here; the answer holds no URL. */
    async openOutside(companyId: unknown, plugin: unknown, recordId: unknown): Promise<PluginBridgeAnswer> {
      if (typeof companyId !== 'string' || !COMPANY_ID_RE.test(companyId)) return refuse(BRIDGE_ERROR.badRequest, 'company')
      const ref = plugin as Partial<PluginPackageRef> | null
      if (!ref || typeof ref.id !== 'string' || typeof ref.version !== 'string') return refuse(BRIDGE_ERROR.badRequest, 'plugin')
      if (!isRecordId(recordId)) return refuse(BRIDGE_ERROR.badRequest, 'recordId')
      if (!deps.openExternal) return refuse(BRIDGE_ERROR.notAvailable, NOT_AVAILABLE_TEXT)
      const key = `${companyId}\n${ref.id}`
      const at = now()
      const since = at - (lastOpened.get(key) ?? -Infinity)
      // A clock set back (since < 0) never holds the screen back: only a page opened within the gap does.
      if (since >= 0 && since < OUTSIDE_OPEN_GAP_MS) return refuse(BRIDGE_ERROR.busy, TOO_SOON_TEXT)
      const held = lastOpened.get(key)
      lastOpened.set(key, at)
      // Nothing opened: the gap is not spent, so the person's next press is not held back.
      const notOpened = (answer: PluginBridgeAnswer) => {
        if (lastOpened.get(key) === at) { if (held === undefined) lastOpened.delete(key); else lastOpened.set(key, held) }
        return answer
      }
      const answer = await relay(companyId, { id: ref.id, version: ref.version }, 'outside.page', { recordId }, { waitMs: Math.min(OUTSIDE_ANSWER_MS, deps.timeoutMs ?? OUTSIDE_ANSWER_MS) })
      // The server's own words never reach the screen here: only fixed ones (nothing of the page can ride on them).
      if (!answer.ok) return notOpened(refuse(answer.error.code, answer.error.code === BRIDGE_ERROR.offline ? OFFLINE_TEXT : NO_PAGE_TEXT))
      const url = outsidePageOf(answer.data)
      if (url === null) {
        log.warn('[plugins] bridge: the outside page was not one to open')
        return notOpened(refuse(BRIDGE_ERROR.notAvailable, NO_PAGE_TEXT))
      }
      try {
        await deps.openExternal(url)
      } catch {
        log.warn('[plugins] bridge: the browser did not open the outside page')
        return notOpened(refuse(BRIDGE_ERROR.failed, 'ブラウザで開けませんでした。もう一度お試しください。'))
      }
      return { ok: true, data: null }
    },
  }
}

export function registerPluginBridgeIpc(ipc: IpcRegistrar, deps: PluginBridgeDeps): ReturnType<typeof createPluginBridgeApi> {
  const api = createPluginBridgeApi(deps)
  ipc.handle('plugins:bridge', (event, companyId, plugin, op, args, pressed) => {
    if (!deps.isMainWindow(event.sender.id)) return refuse(BRIDGE_ERROR.notAvailable, NOT_AVAILABLE_TEXT)
    return api.call(companyId, plugin, op, args, pressed)
  })
  ipc.handle('plugins:openOutside', (event, companyId, plugin, recordId) => {
    if (!deps.isMainWindow(event.sender.id)) return refuse(BRIDGE_ERROR.notAvailable, NOT_AVAILABLE_TEXT)
    return api.openOutside(companyId, plugin, recordId)
  })
  ipc.handle('plugins:makeDocument', (event, companyId, plugin, args, rootPath, todayFolder) => {
    if (!deps.isMainWindow(event.sender.id)) return refuse(BRIDGE_ERROR.notAvailable, NOT_AVAILABLE_TEXT)
    return api.makeDocument(companyId, plugin, args, rootPath, todayFolder)
  })
  return api
}
