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
 * - Calls past what runs at once wait their turn (client/shared/bridge-turns.ts); `BUSY` for what is not run.
 * - Whether the person pressed is asked once, as a call arrives (`pressed`), never when its turn comes: a press while it
 *   waited is another one. For a screen of `ui.app` 3 on (`pressFirst`), a call that arrives so is marked for main and the
 *   server (`call`'s `pressed`), and the app's own ops that change something or take the person somewhere are refused
 *   without it (`appOpNeedsPress`). A message's own say that it was pressed is not read.
 */
import { appOpNeedsPress, BRIDGE_ERROR, BRIDGE_LOCAL_OPS, isAppOp, NOT_PRESSED_TEXT, OUTSIDE_NOT_HERE_TEXT, type BridgeConsultOpenArgs, type BridgeDocumentsMakeArgs, type BridgeOpenMailArgs, type BridgeScreenContext, type BridgeUiOpenArgs, type BridgeUiOpenInApp, type PluginBridgeAnswer } from '../../../shared/plugin-bridge-ops'
import { bridgeHello, parseBridgeMessage, type BridgeCallId, type BridgeFrameContext, type BridgeReply } from '../../../shared/plugin-bridge'
import { consultOpenWith } from '../../../shared/document-paragraphs'
import { BRIDGE_BUSY, createBridgeTurns } from '../../../shared/bridge-turns'
import { BRIDGE_OPS_NEEDING_PRESS } from '../../../../shared/types/plugin-bridge'

/** What the host needs of the frame's window: only `postMessage`. */
export interface FrameTarget {
  postMessage(message: unknown, targetOrigin: string, transfer: Transferable[]): void
}

export type MissingOp = 'app' | 'server'

export interface BridgeHostDeps {
  /**
   * A server operation or a run's, sent through main (`plugins:bridge`). `pressed`: it arrived with the person's press on
   * the screen they see, for a `pressFirst` screen only (else always false).
   */
  call: (op: string, args: unknown, pressed: boolean) => Promise<PluginBridgeAnswer>
  /** Has the person just pressed on this screen, and is it seen (pressed.ts `pressedAndSeen`)? Absent: never. */
  pressed?: () => boolean
  /** The screen's package declares `ui.app` 3 or later (`PRESS_NEEDS_UI_APP`), read from its verified package, never the frame. */
  pressFirst?: boolean
  /** `ui.open`: the core app opens it, only what the person may open. */
  open: (target: BridgeUiOpenInApp) => PluginBridgeAnswer | Promise<PluginBridgeAnswer>
  /**
   * `ui.open { target: 'outside' }`: main asks for the record's outside page and opens it (`plugins:openOutside`), only on
   * a person's press (`pressed`), whatever the screen's `ui.app`.
   */
  openOutside?: { open: (recordId: string) => Promise<PluginBridgeAnswer> }
  /** `documents.make`: made, kept in the person's own folder and opened, only on their press, whatever the screen's `ui.app`. */
  makeDocument?: (args: BridgeDocumentsMakeArgs) => PluginBridgeAnswer | Promise<PluginBridgeAnswer>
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
  /** `pressed` as the host's `call` is given it. */
  call: (op: string, args: unknown, pressed: boolean) => Promise<PluginBridgeAnswer>
}

/** The stand-in's names this app does not answer itself: the app's own reading always wins. */
export const standInNames = (s: DemoStandIns | undefined): string[] =>
  s ? s.names.filter(n => !(BRIDGE_LOCAL_OPS as readonly string[]).includes(n)) : []

/** How soon a screen asks `consult.events` again (a screen's watcher follows the answer). */
export const CONSULT_EVENTS_RETRY_MS = 2000

/** The most of a paragraph quoted in the composer (the rest is cut, said with 「…」). */
/**
 * `consult.open`: the document read again through main, the paragraph taken as it is now, only for the version the screen
 * showed (client/shared/document-paragraphs.ts `consultOpenWith`, the one rule the plugin kit answers with too).
 */
export const consultOpen = (args: BridgeConsultOpenArgs, deps: Pick<BridgeHostDeps, 'call' | 'open'>): Promise<PluginBridgeAnswer> =>
  consultOpenWith(args, { call: (op, a) => deps.call(op, a, false), open: deps.open })
export { CONSULT_QUOTE_MAX } from '../../../shared/document-paragraphs'

/** One `consult.open` per frame within this time: a screen calling it over and over does not keep taking the person's tab. */
export const CONSULT_OPEN_GAP_MS = 3000

const NOT_HERE: PluginBridgeAnswer = { ok: false, error: { code: BRIDGE_ERROR.unknownOp, message: 'not on this screen' } }

export function createBridgeHost(deps: BridgeHostDeps & { now?: () => number }) {
  const turns = createBridgeTurns()
  const standIns = standInNames(deps.demoStandIns)
  const now = deps.now ?? Date.now
  let lastConsultOpen = -Infinity
  let port: MessagePort | null = null
  let handed = false
  let closed = false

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
    return deps.openOutside ? deps.openOutside.open(target.recordId) : { ok: false, error: { code: BRIDGE_ERROR.notAvailable, message: OUTSIDE_NOT_HERE_TEXT } }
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

  const refuseUnpressed = (id: BridgeCallId) => { reply(id, { ok: false, error: { code: BRIDGE_ERROR.notPressed, message: NOT_PRESSED_TEXT } }) }

  function onMessage(data: unknown): void {
    const pressed = deps.pressed?.() === true
    const marked = deps.pressFirst === true && pressed
    const m = data as { id?: unknown; op?: unknown; args?: unknown } | null
    if (deps.demoStandIns && m && typeof m === 'object' && typeof m.op === 'string' && standIns.includes(m.op) && (typeof m.id === 'string' || typeof m.id === 'number')) {
      const id = m.id
      const { op, args } = m as { op: string; args?: unknown }
      const { demoStandIns } = deps
      if (deps.pressFirst === true && appOpNeedsPress(op) && !pressed) return refuseUnpressed(id)
      inTurn(id, op, () => demoStandIns.call(op, args ?? {}, marked))
      return
    }
    const envelope = parseBridgeMessage(data)
    if (!envelope.ok) {
      if (envelope.code === BRIDGE_ERROR.unknownOp && isAppOp((data as { op?: unknown }).op)) deps.onMissing?.('app')
      if (envelope.id !== null) reply(envelope.id, { ok: false, error: { code: envelope.code, message: envelope.message } })
      return
    }
    const { id, call } = envelope
    const needsPress = call.op === 'documents.make' || (call.op === 'ui.open' && call.args.target === 'outside' && deps.openOutside) || (deps.pressFirst === true && appOpNeedsPress(call.op))
    if (needsPress && !pressed) return refuseUnpressed(id)
    inTurn(id, call.op, async () => {
      // A server op and a run (`runs.*`, held by main) go to main; the app's own ops are answered here.
      // The mark rides only on what changes something: a server from before it refuses the field (400), so a read never carries it.
      const answer = call.to !== 'app' ? await deps.call(call.op, call.args, marked && (BRIDGE_OPS_NEEDING_PRESS as readonly string[]).includes(call.op))
        : call.op === 'ui.open' ? await openOn(call.args)
          : call.op === 'ui.open_mail' ? openMail(call.args)
            : call.op === 'screen.context' ? screenContext(call.args)
              : call.op === 'consult.open' ? await (now() - lastConsultOpen < CONSULT_OPEN_GAP_MS ? BRIDGE_BUSY : (lastConsultOpen = now(), consultOpen(call.args, deps)))
                : call.op === 'documents.make' ? await (deps.makeDocument?.(call.args) ?? NOT_HERE)
                  : consultEvents(call.args.after)
      if (call.to === 'server' && !answer.ok && answer.error.code === BRIDGE_ERROR.unknownOp) deps.onMissing?.('server')
      return answer
    })
  }

  /** Answer one call in its turn: what `ask` gives, a failure said as one, or `BUSY` when it is not run. */
  function inTurn(id: BridgeCallId, op: string, ask: () => Promise<PluginBridgeAnswer>): void {
    turns.take(op, async () => {
      let answer: PluginBridgeAnswer
      try { answer = await ask() } catch { answer = { ok: false, error: { code: BRIDGE_ERROR.failed, message: 'the call failed' } } }
      reply(id, answer)
    }, () => { reply(id, BRIDGE_BUSY) })
  }

  return {
    /** Hand the frame its one port. True only the first time. */
    handOver(frame: FrameTarget | null | undefined): boolean {
      if (handed || closed || !frame) return false
      handed = true
      const channel = new MessageChannel()
      port = channel.port1
      port.onmessage = (event: MessageEvent) => { onMessage(event.data) }
      // The frame's origin is opaque (sandboxed without allow-same-origin): `*` is the only target
      // that reaches it. What is sent is the hello and the port, nothing of the app's.
      const hello = bridgeHello(deps.context)
      frame.postMessage(standIns.length > 0 ? { ...hello, appOps: [...hello.appOps, ...standIns] } : hello, '*', [channel.port2])
      return true
    },
    /** The frame is gone: what waits never runs, no more answers; the port is closed. */
    close(): void {
      closed = true
      turns.close()
      if (port) { port.onmessage = null; port.close() }
      port = null
    },
  }
}

export type BridgeHost = ReturnType<typeof createBridgeHost>
