/**
 * The core app's end of a plugin screen's bridge (stage 4b, plan A5,
 * plugin-frame.md). Pure apart from `MessageChannel` (a browser and Node
 * global), so it is tested under Node.
 *
 * - `handOver(frameWindow)` creates one `MessageChannel` and posts one end to
 *   the frame with the hello message. Once per host: a second call (the frame
 *   loaded again, or anything else) hands nothing.
 * - Only messages on that port are read; the window's own `message` events
 *   are never listened to, so `parent.postMessage` from the frame reaches
 *   nothing.
 * - Each message is read with `parseBridgeMessage` (its shape, not the
 *   server's ops); refused ones are answered with the reason and go nowhere.
 *   `ui.*` ops are the core screen's (`open`, `open_mail`); every other op goes to main
 *   (`call`), which adds the session — the frame never sees it.
 * - An op the app or the server does not have is told to the screen's place
 *   (`onMissing`), so the person reads that an update is needed.
 * - At most `maxInFlight` calls at once (`BUSY` beyond).
 */
import { BRIDGE_ERROR, BRIDGE_LOCAL_OPS, isAppOp, OUTSIDE_NOT_HERE_TEXT, type BridgeConsultOpenArgs, type BridgeOpenMailArgs, type BridgeScreenContext, type BridgeUiOpenArgs, type BridgeUiOpenInApp, type PluginBridgeAnswer } from '../../../shared/plugin-bridge-ops'
import { bridgeHello, parseBridgeMessage, type BridgeCallId, type BridgeFrameContext, type BridgeReply } from '../../../shared/plugin-bridge'

/** What the host needs of the frame's window: only `postMessage`. */
export interface FrameTarget {
  postMessage(message: unknown, targetOrigin: string, transfer: Transferable[]): void
}

export type MissingOp = 'app' | 'server'

export interface BridgeHostDeps {
  /** A server operation, sent through main (`plugins:bridge`). */
  call: (op: string, args: unknown) => Promise<PluginBridgeAnswer>
  /** `ui.open`: the core app opens it, only what the person may open. */
  open: (target: BridgeUiOpenInApp) => PluginBridgeAnswer | Promise<PluginBridgeAnswer>
  /** `ui.open { target: 'outside' }`: main asks for the record's outside page and opens it (`plugins:openOutside`). */
  openOutside?: (recordId: string) => Promise<PluginBridgeAnswer>
  /**
   * `ui.open_mail`: ACB's own window for one of the member's mails, where only their press sends. Without it the screen is
   * told the op is not here. The answer never says what the window found (the screen reads `records.mails` again).
   */
  openMail?: (target: BridgeOpenMailArgs) => void
  /**
   * `screen.context`: keep what the screen says it shows, for the consultation's next message. The answer is the same
   * whatever is kept (the screen never learns what the person can read: main checks that when it is used).
   */
  screenContext?: (context: BridgeScreenContext) => void
  /** `consult.events`: this frame's marks from the consultation's AI after `after` (screenContext.ts). */
  consultEvents?: (after: number) => unknown[]
  /** Where the frame is shown, handed once in the hello (A6). */
  context?: BridgeFrameContext
  /** The screen called an op this app (a `ui.*` one) or the server does not have. */
  onMissing?: (where: MissingOp) => void
  maxInFlight?: number
  /**
   * The plugin kit's one-file demo only (client/tests/plugin-demo): app ops of the run-event contract this app does
   * not have yet (`ui.confirm`…), answered by the page's stand-in and listed in the hello's `appOps`
   * as the app will list them once it has them. Never a name this app handles itself (`BRIDGE_LOCAL_OPS`): once the
   * app says it can, the app answers. The app never passes it: there such ops stay unknown and never reach main.
   */
  demoStandIns?: DemoStandIns
}

/** The demo page's answerer for app ops this app does not have yet (see `demoStandIns`). */
export interface DemoStandIns {
  names: readonly string[]
  call: (op: string, args: unknown) => Promise<PluginBridgeAnswer>
}

/** The stand-in's names this app does not answer itself: the app's own reading always wins. */
export const standInNames = (s: DemoStandIns | undefined): string[] =>
  s ? s.names.filter(n => !(BRIDGE_LOCAL_OPS as readonly string[]).includes(n)) : []

/** How soon a screen asks `consult.events` again (a screen's watcher follows the answer). */
export const CONSULT_EVENTS_RETRY_MS = 2000

/** The most of a paragraph quoted in the composer (the rest is cut, said with 「…」). */
export const CONSULT_QUOTE_MAX = 2000
const DOCUMENT_CHANGED: PluginBridgeAnswer = { ok: false, error: { code: 'DOCUMENT_CHANGED', message: '文書が変わりました。読み直してから、もう一度お試しください。' } }

/**
 * `consult.open`: the document read again through main (`documents.read`: every check of that read again, and its one
 * refusal as it is), the paragraph taken as it is now — only when the version is the one the screen showed — and the
 * consultation about the record opened with it quoted. The screen's words never reach the composer.
 */
export async function consultOpen(args: BridgeConsultOpenArgs, deps: Pick<BridgeHostDeps, 'call' | 'open'>): Promise<PluginBridgeAnswer> {
  const read = await deps.call('documents.read', { recordId: args.recordId, path: args.path })
  if (!read.ok) return read
  const doc = read.data as { version?: unknown; paragraphs?: unknown } | null
  if (doc?.version !== args.version || !Array.isArray(doc.paragraphs)) return DOCUMENT_CHANGED
  const paragraph = (doc.paragraphs as Array<{ id?: unknown; text?: unknown }>).find(p => p?.id === args.paragraphId)
  if (!paragraph || typeof paragraph.text !== 'string') return DOCUMENT_CHANGED
  const text = paragraph.text.length > CONSULT_QUOTE_MAX ? `${paragraph.text.slice(0, CONSULT_QUOTE_MAX)}…` : paragraph.text
  const source = args.path.split('/').pop() ?? args.path
  return deps.open({ target: 'consultation', recordId: args.recordId, quote: { source, text } })
}

/** One `consult.open` per frame within this time: a screen calling it over and over does not keep taking the person's tab. */
export const CONSULT_OPEN_GAP_MS = 3000
const CONSULT_OPEN_BUSY: PluginBridgeAnswer = { ok: false, error: { code: BRIDGE_ERROR.busy, message: '少し待ってから、もう一度お試しください。' } }

export function createBridgeHost(deps: BridgeHostDeps & { now?: () => number }) {
  const maxInFlight = deps.maxInFlight ?? 8
  const standIns = standInNames(deps.demoStandIns)
  const now = deps.now ?? Date.now
  let lastConsultOpen = -Infinity
  let port: MessagePort | null = null
  let handed = false
  let closed = false
  let inFlight = 0

  const reply = (id: BridgeCallId, answer: PluginBridgeAnswer) => {
    if (closed || !port) return
    const message: BridgeReply = { id, ...answer }
    port.postMessage(message)
  }

  function screenContext(context: BridgeScreenContext): PluginBridgeAnswer {
    // A hint: with nobody to keep it, the screen is told it is not there, without the 「使えません」 line.
    if (!deps.screenContext) {
      return { ok: false, error: { code: BRIDGE_ERROR.unknownOp, message: 'not on this screen' } }
    }
    deps.screenContext(context)
    return { ok: true, data: { accepted: true } }
  }

  function openOn(target: BridgeUiOpenArgs): PluginBridgeAnswer | Promise<PluginBridgeAnswer> {
    if (target.target !== 'outside') return deps.open(target)
    return deps.openOutside ? deps.openOutside(target.recordId) : { ok: false, error: { code: BRIDGE_ERROR.notAvailable, message: OUTSIDE_NOT_HERE_TEXT } }
  }

  function openMail(target: BridgeOpenMailArgs): PluginBridgeAnswer {
    if (!deps.openMail) return { ok: false, error: { code: BRIDGE_ERROR.unknownOp, message: 'not on this screen' } }
    deps.openMail(target)
    return { ok: true, data: null }
  }

  function consultEvents(after: number): PluginBridgeAnswer {
    if (!deps.consultEvents) return { ok: false, error: { code: BRIDGE_ERROR.unknownOp, message: 'not on this screen' } }
    return { ok: true, data: { events: deps.consultEvents(after), retryAfterMs: CONSULT_EVENTS_RETRY_MS } }
  }

  async function onMessage(data: unknown): Promise<void> {
    const m = data as { id?: unknown; op?: unknown; args?: unknown } | null
    if (deps.demoStandIns && m && typeof m === 'object' && typeof m.op === 'string' && standIns.includes(m.op) && (typeof m.id === 'string' || typeof m.id === 'number')) {
      const id = m.id
      if (inFlight >= maxInFlight) { reply(id, { ok: false, error: { code: BRIDGE_ERROR.busy, message: 'too many calls at once' } }); return }
      inFlight++
      try { reply(id, await deps.demoStandIns.call(m.op, m.args ?? {})) } catch { reply(id, { ok: false, error: { code: BRIDGE_ERROR.failed, message: 'the call failed' } }) } finally { inFlight-- }
      return
    }
    const envelope = parseBridgeMessage(data)
    if (!envelope.ok) {
      if (envelope.code === BRIDGE_ERROR.unknownOp && isAppOp((data as { op?: unknown }).op)) deps.onMissing?.('app')
      if (envelope.id !== null) reply(envelope.id, { ok: false, error: { code: envelope.code, message: envelope.message } })
      return
    }
    if (inFlight >= maxInFlight) {
      reply(envelope.id, { ok: false, error: { code: BRIDGE_ERROR.busy, message: 'too many calls at once' } })
      return
    }
    inFlight++
    try {
      const { call } = envelope
      // A server op and a run (`runs.*`, held by main) go to main; the app's own ops are answered here.
      const answer = call.to !== 'app' ? await deps.call(call.op, call.args)
        : call.op === 'ui.open' ? await openOn(call.args)
          : call.op === 'ui.open_mail' ? openMail(call.args)
            : call.op === 'screen.context' ? screenContext(call.args)
              : call.op === 'consult.open' ? await (now() - lastConsultOpen < CONSULT_OPEN_GAP_MS ? CONSULT_OPEN_BUSY : (lastConsultOpen = now(), consultOpen(call.args, deps)))
              : consultEvents(call.args.after)
      if (call.to === 'server' && !answer.ok && answer.error.code === BRIDGE_ERROR.unknownOp) deps.onMissing?.('server')
      reply(envelope.id, answer)
    } catch {
      reply(envelope.id, { ok: false, error: { code: BRIDGE_ERROR.failed, message: 'the call failed' } })
    } finally {
      inFlight--
    }
  }

  return {
    /** Hand the frame its one port. True only the first time. */
    handOver(frame: FrameTarget | null | undefined): boolean {
      if (handed || closed || !frame) return false
      handed = true
      const channel = new MessageChannel()
      port = channel.port1
      port.onmessage = (event: MessageEvent) => { void onMessage(event.data) }
      // The frame's origin is opaque (sandboxed without allow-same-origin): `*` is the only target
      // that reaches it. What is sent is the hello and the port, nothing of the app's.
      const hello = bridgeHello(deps.context)
      frame.postMessage(standIns.length > 0 ? { ...hello, appOps: [...hello.appOps, ...standIns] } : hello, '*', [channel.port2])
      return true
    },
    /** The frame is gone: no more answers; the port is closed. */
    close(): void {
      closed = true
      if (port) { port.onmessage = null; port.close() }
      port = null
    },
  }
}

export type BridgeHost = ReturnType<typeof createBridgeHost>
