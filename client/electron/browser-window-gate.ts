// The gate on a site's page (「ブラウザ操作」): the window's one DevTools connection, held by the `ai`-mode gate (every request
// of the page is paused, a write waits for a decision) or by a recording the person makes (observe only), never both. What
// must hold whatever happens, and tests/browser-window-gate.test.ts asks:
//   - a write leaves only by a yes; a write run's is never continued: its original is parked where it can reach nothing
//     before anything is awaited, and the run's own copy is sent once or not at all;
//   - when the connection goes, the run hears whether an original may have left before it was parked ("not known" is never
//     told as "not sent");
//   - a held write is failed before the gate lets the page go.
// Both holders stay in this one file because they share the connection: who attaches, who detaches and what a detach means.
// No Electron: the page comes in as the little that is used of it (`GatedPage`).
import {
  decideAiRead, decideAiWrite, hostForLog, isReadMethod, isReadPreflight, publicHostOf, offSite, onSignInHost,
  type BrowserReadDecider, type BrowserWindowMode, type BrowserWriteAttempt, type BrowserWriteDecider,
} from '../shared/browser-operation'
import {
  BROWSER_RECORDING_BINDING, BROWSER_RECORDING_BODY_MAX, BROWSER_RECORDING_SCRIPT, BROWSER_RECORDING_WORLD, createPageDebuggerOwner,
  type BrowserRecordingObservation, type BrowserRecordingObserver, type BrowserRecordSurface,
} from '../shared/browser-recorder'
import { BROWSER_AI_PAGE_SCRIPT, BROWSER_PRINT_SIGN } from '../shared/browser-browse-script'
import { builtBodySendable, heldPartsOf, type HeldPart } from '../shared/browser-attach'
import type { BrowserWorkHooks, HeldBody, HeldPageWriteAnswer, HeldWritePage } from '../shared/browser-frame-writes'
import type { BrowserWriteOutcome, BrowserWriteSteps } from '../shared/browser-runner'
import { gateIsOn, type SessionState } from './browser-window-guards'
import type { SessionRequest } from './features/browser/read-session'

/** What the gate uses of the shell's page. */
export interface GatedPage {
  isDestroyed(): boolean
  getURL(): string
  print(): void
  once(event: 'did-finish-load' | 'destroyed', listener: () => void): unknown
  removeListener(event: 'destroyed', listener: () => void): unknown
  /** Electron's own listeners of its internal event for a page's box (see `-run-dialog` below). */
  listeners(event: never): unknown[]
  removeAllListeners(event: never): unknown
  on(event: never, listener: never): unknown
  readonly debugger: {
    isAttached(): boolean
    attach(version: string): void
    detach(): void
    sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>
    on(event: 'message', listener: (event: unknown, method: string, params: Record<string, unknown>) => void): unknown
    on(event: 'detach', listener: () => void): unknown
    removeListener(event: 'message', listener: (event: unknown, method: string, params: Record<string, unknown>) => void): unknown
    removeListener(event: 'detach', listener: () => void): unknown
  }
}

/** What `ai` mode needs: the approved step's decider (none = no write) and the emergency stop. */
export interface PageGate<Page extends GatedPage = GatedPage> {
  decide?: BrowserWriteDecider
  /** A run's read rule for the page's reads of the operated host (none: reads pass). */
  decideRead?: BrowserReadDecider
  stopped: () => boolean
  /**
   * The operator's window tools (agent-browser.md "The operator's window tools"): every JavaScript dialog the page opens
   * (alert / confirm / prompt / beforeunload) is answered at once, so a page cannot hold the window: dismissed, unless
   * `onDialog` says OK to a confirm.
   */
  dismissDialogs?: boolean
  /**
   * A file chooser the page opened (never a dialog of this computer): true when the app takes it to put a stand-in there
   * (`BrowserBrowseSurface.attach`, right after its own press). Anything else is refused.
   */
  onFileChooser?: (backendNodeId: number) => boolean
  /**
   * Told of each dialog before it is answered (its kind and text as the page wrote them), so the operator hears of it ("What
   * a press did"), and the page (`on`) whose dialog it is. True: OK — taken for a `confirm` only; anything else dismisses it.
   * An OK permits no write: the page's writes are held as ever.
   */
  onDialog?: (kind: unknown, message: unknown, on: Page) => boolean
  /** A read of the operated host after an OK, asked last: false refuses it (`BrowserBrowseSurface.enter` says when). */
  readAfterOk?: BrowserReadDecider
  /** No write of that page is held any more. */
  heldOver?: (contents: Page) => void
  /**
   * Told of each write the page makes (held or refused), so a press whose click was not told says whether the page wrote.
   * `file`: it carries a file the page holds on disk (an element Chromium left without its bytes).
   */
  onPageWrite?: (file: boolean) => void
  /**
   * A write run (step ⑤b; agent-browser.md "Writes within frames, in the app"): every write the page makes is held — never
   * continued — and handed to `hooks.holdWrite` with `send`, the window's one way to send exactly that request once through
   * its write session. The page then gets the site's answer (without `Set-Cookie`) or a failure. `page`: the page that made it.
   */
  hold?: { hooks: BrowserWorkHooks; page?(contents: Page): HeldWritePage; send(request: SessionRequest, steps: BrowserWriteSteps): Promise<BrowserWriteOutcome> }
}

/** Request headers a held write's copy never carries (the session sets them, or they belong to the connection). */
const HELD_DROPPED_HEADERS = new Set(['host', 'content-length', 'content-type', 'cookie', 'cookie2', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'expect', 'accept-encoding'])
const heldHeaders = (headers: Record<string, string>): Array<[string, string]> =>
  Object.entries(headers).filter(([k]) => { const n = k.toLowerCase(); return !HELD_DROPPED_HEADERS.has(n) && !n.startsWith('proxy-') && !n.startsWith('sec-') })
/** A held write's body read at most (larger: not readable, refused); for a write carrying a file, its text parts together. */
const HELD_BODY_MAX = 1024 * 1024
/**
 * A redirect's `Location` made absolute against the address the page sent its write to. The page's request is answered at
 * its parked pause, so Chromium would resolve a relative one against `PARKED_WRITE_URL` (a form's 303 to `/next` would
 * land nowhere; independent review). An address that cannot be read is left as the site sent it.
 */
function fromPageAddress(location: string, pageUrl: string): string {
  try { return new URL(location, pageUrl).href } catch { return location }
}
/**
 * Where a held page write is pointed while the run decides it: port 1 is on Chromium's list of unsafe ports, so the
 * request fails before any connection is made (no proxy, DNS or site sees it). Never observable by the page.
 */
const PARKED_WRITE_URL = 'https://acb-parked-write.invalid:1/'
/** A request as DevTools Fetch pauses it (what the window reads of it). */
interface PausedRequest { url: string; method: string; headers?: Record<string, string>; postData?: string; postDataEntries?: Array<{ bytes?: string }>; hasPostData?: boolean }
/** Answer headers a fulfilled page request never gets: cookies (the site's are never handed back), and what no longer fits the decoded body. */
const FULFILL_DROPPED_HEADERS = new Set(['set-cookie', 'set-cookie2', 'content-encoding', 'content-length', 'transfer-encoding'])

/** A recording reads an answer's JSON key shape only up to this size. */
const RECORDING_ANSWER_MAX = 1024 * 1024
/** How long a recording waits for the window's first page before it gives up (and is discarded). */
const RECORDING_START_MS = 20_000
/** Chromium's words for a paused request it does not have (any more). */
const NO_SUCH_REQUEST = 'Invalid InterceptionId.'

/**
 * The window's ONE DevTools connection (`webContents.debugger`) and who holds it (`createPageDebuggerOwner`): the
 * `ai`-mode write gate (DevTools Fetch interception of every request) or a recording (agent-browser.md "Recording":
 * Network, Page and an isolated world's binding, observe only) — never both. Only this function attaches and detaches;
 * the recording only receives what it observes.
 */
export function createPageDebugger<Page extends GatedPage>(
  contents: Page, state: SessionState, refuse: (state: SessionState, host: string, reason: string) => void,
  { onRecordingEnded = () => {}, alive = false }: { onRecordingEnded?: () => void; alive?: boolean } = {},
) {
  const owner = createPageDebuggerOwner()
  let gate: PageGate<Page> | null = null
  // A window the site opened has its empty document from the start (`alive`): the gate goes on before its first page.
  let loaded = alive
  let pendingAttach = false
  const firstLoad: Array<() => void> = []
  contents.once('did-finish-load', () => {
    loaded = true
    if (pendingAttach) void attach()
    for (const go of firstLoad.splice(0)) go()
  })
  let recorder: BrowserRecordingObserver | null = null
  /** The recording's own isolated worlds (only their binding calls count). */
  const recordingContexts = new Set<number>()
  /** Requests whose answer is JSON (its key shape is read once it finished). */
  const jsonAnswers = new Set<string>()
  let mainFrameId: string | null = null
  /** The page's writes parked (pointed at `PARKED_WRITE_URL`), until their failure pauses again and they are held. */
  const parked = new Map<string, { request: PausedRequest; hold: NonNullable<PageGate<Page>['hold']> }>()
  /** Parked writes whose `Fetch.continueRequest` Chromium has not answered yet (a detach now may let the original go). */
  const parking = new Set<string>()
  const endRecording = (reason: 'closed' | 'lost' | 'sign-in' | 'not-held') => {
    const r = recorder
    if (!r) return
    recorder = null
    recordingContexts.clear()
    jsonAnswers.clear()
    owner.release('recording')
    try { r.ended(reason) } catch { /* the listener's own failure */ }
  }
  const onRecording = (method: string, params: Record<string, unknown>) => {
    const r = recorder
    if (!r) return
    // A sign-in page's request or page (what is typed there): never observed — the recording is discarded instead.
    const seen = method === 'Network.requestWillBeSent' ? (params.request as { url?: unknown } | undefined)?.url
      : method === 'Page.frameNavigated' ? (params.frame as { url?: unknown } | undefined)?.url
        : method === 'Page.navigatedWithinDocument' ? params.url : undefined
    // Another site's page as the window's own is never observed either.
    const page = method === 'Page.navigatedWithinDocument' || (method === 'Page.frameNavigated' && !(params.frame as { parentId?: string } | undefined)?.parentId)
    if (typeof seen === 'string' && (onSignInHost(state.signIns, seen) || (page && offSite(state, seen)))) { endForSignIn(); return }
    const observe = (o: BrowserRecordingObservation) => { try { r.observe(o) } catch { /* left out */ } }
    switch (method) {
      case 'Runtime.executionContextCreated': {
        const ctx = params.context as { id?: number; name?: string } | undefined
        if (ctx && ctx.name === BROWSER_RECORDING_WORLD && typeof ctx.id === 'number') recordingContexts.add(ctx.id)
        return
      }
      case 'Runtime.executionContextDestroyed':
        recordingContexts.delete(params.executionContextId as number)
        return
      case 'Runtime.executionContextsCleared':
        recordingContexts.clear()
        return
      case 'Runtime.bindingCalled':
        // The binding lives only in the recording's isolated world; a call from any other context is not the script's.
        if (params.name === BROWSER_RECORDING_BINDING && recordingContexts.has(params.executionContextId as number) && typeof params.payload === 'string') {
          observe({ kind: 'action', payload: params.payload.slice(0, 4000) })
        }
        return
      case 'Page.frameNavigated': {
        const frame = params.frame as { id?: string; parentId?: string; url?: string } | undefined
        if (frame && !frame.parentId && typeof frame.url === 'string') {
          mainFrameId = frame.id ?? null
          observe({ kind: 'page', url: frame.url })
        }
        return
      }
      case 'Page.navigatedWithinDocument':
        if (params.frameId === mainFrameId && typeof params.url === 'string') observe({ kind: 'page', url: params.url })
        return
      // A held window's requests are only of the kinds its hook is asked about: a page using another kind ends the showing.
      case 'Network.webTransportCreated':
        if (state.hold) endRecording('not-held')
        return
      case 'Network.requestWillBeSent': {
        const request = params.request as { url: string; method: string; headers?: Record<string, string>; postData?: string; hasPostData?: boolean; postDataEntries?: Array<{ bytes?: string }> }
        const contentType = Object.entries(request.headers ?? {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1]
        const body = request.postData ?? (request.postDataEntries ? request.postDataEntries.map(e => Buffer.from(e.bytes ?? '', 'base64').toString('utf8')).join('') : undefined)
        observe({ kind: 'request', id: String(params.requestId), method: request.method, url: request.url, resourceType: String(params.type ?? ''), contentType, body, hasBody: request.hasPostData === true || body !== undefined })
        return
      }
      case 'Network.responseReceived': {
        const response = params.response as { status: number; mimeType?: string }
        const id = String(params.requestId)
        if (/json/i.test(response.mimeType ?? '')) jsonAnswers.add(id)
        observe({ kind: 'response', id, status: response.status })
        return
      }
      case 'Network.loadingFinished': {
        const id = String(params.requestId)
        observe({ kind: 'finished', id })
        if (!jsonAnswers.delete(id) || Number(params.encodedDataLength ?? 0) > RECORDING_ANSWER_MAX) return
        // The answer's text is read here only to take its key shape; the recorder drops it at once.
        (contents.debugger.sendCommand('Network.getResponseBody', { requestId: id }) as Promise<{ body?: string; base64Encoded?: boolean }>).then(answer => {
          if (recorder !== r || typeof answer.body !== 'string') return
          const text = answer.base64Encoded ? Buffer.from(answer.body, 'base64').toString('utf8') : answer.body
          if (text.length <= RECORDING_ANSWER_MAX) observe({ kind: 'response', id, status: 0, json: text })
        }, () => { /* gone with its page */ })
        return
      }
    }
  }
  const onMessage = async (_event: unknown, method: string, params: Record<string, unknown>) => {
    // The operator's window tools: a page's dialog is answered at once, so nothing waits on it.
    if (method === 'Page.javascriptDialogOpening') {
      if (owner.holder() === 'ai' && gate?.dismissDialogs) {
        // Dismissed (alert / confirm / prompt), except a beforeunload — the page is always let go (a page cannot keep its
        // document, and the timers in it, alive by asking to stay; independent review M) — and a confirm `onDialog` says OK to.
        let ok = false
        if (params.message === BROWSER_PRINT_SIGN) refuse(state, hostForLog(contents.getURL()), 'print')
        else try { ok = gate.onDialog?.(params.type, params.message, contents) === true } catch { /* the listener's own failure: dismissed */ }
        try { await contents.debugger.sendCommand('Page.handleJavaScriptDialog', { accept: params.type === 'beforeunload' || (params.type === 'confirm' && ok) }) } catch { /* gone */ }
        return
      }
    }
    // The operator's window tools: a file chooser never opens a dialog of this computer (intercepted, refused).
    if (method === 'Page.fileChooserOpened') {
      const taken = owner.holder() === 'ai' && typeof params.backendNodeId === 'number' && gate?.onFileChooser?.(params.backendNodeId) === true
      if (!taken && owner.holder() === 'ai' && gate?.dismissDialogs) refuse(state, hostForLog(contents.getURL()), 'file-chooser')
      return
    }
    if (method !== 'Fetch.requestPaused') { onRecording(method, params); return }
    const requestId = params.requestId as string
    // Paused at the response stage: only a parked write asks for that (`interceptResponse`); it is held now.
    if (params.responseStatusCode !== undefined || params.responseErrorReason !== undefined) {
      const original = parked.get(requestId)
      parked.delete(requestId)
      // Decided by the run it was parked for, only while that run's gate still holds the window.
      if (original && state.site && state.mode === 'ai' && gate?.hold === original.hold) await holdPageWrite(requestId, original.request, original.hold)
      else { try { await contents.debugger.sendCommand('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }) } catch { /* gone */ } }
      return
    }
    const request = params.request as PausedRequest
    // The question before a read of another host is no write: nothing is sent with it (`isReadPreflight`).
    const other = publicHostOf(request.url)
    if (other && other !== state.site?.host && !request.hasPostData && isReadPreflight(request.method, request.headers ?? {})) {
      try { await contents.debugger.sendCommand('Fetch.continueRequest', { requestId }) } catch { /* the request or the window is gone */ }
      return
    }
    // A write run (step ⑤b): the page's write is held, never continued; the run decides, main sends it once or not at all.
    if (state.mode === 'ai' && !isReadMethod(request.method)) { try { gate?.onPageWrite?.(request.postDataEntries?.some(e => typeof e.bytes !== 'string') === true) } catch { /* changes nothing */ } }
    const hold = state.site && state.mode === 'ai' && gate?.hold
    if (hold && !isReadMethod(request.method)) {
      // Parked first, before anything is awaited: the page's request is pointed at an address that never connects
      // (`PARKED_WRITE_URL`, an unsafe port: refused before any connection) and paused again with that failure. If the
      // DevTools connection goes from here on (a detach, the gate let go), Chromium lets go of a request that can no
      // longer reach the site — the page gets a failure, the site never the original (agent-browser.md "Writes within
      // frames, in the app": the original never goes once parked). The page's answer is the copy's, given at that pause.
      parked.set(requestId, { request, hold })
      parking.add(requestId)
      try {
        await contents.debugger.sendCommand('Fetch.continueRequest', { requestId, url: PARKED_WRITE_URL, interceptResponse: true })
        parking.delete(requestId)
      } catch (error) {
        parked.delete(requestId)
        try { await contents.debugger.sendCommand('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }) } catch { /* gone */ }
        // Refused: the page gave the request up, or the connection is going and lets the original out. It counts as one that
        // may have gone (`onDetach`) unless Chromium said that there is no such request (any more) and the connection still
        // answers: then it was held to its end (measured: browser-write-detach-electron.test.ts). Any other words: not known.
        if (!(error instanceof Error) || error.message !== NO_SUCH_REQUEST) return
        // Asked of the browser itself: a page that is stuck answers nothing.
        try { await contents.debugger.sendCommand('Page.getNavigationHistory') } catch { return }
        parking.delete(requestId)
      }
      return
    }
    let allow = true
    let errorReason = 'BlockedByClient'
    if (isReadMethod(request.method)) {
      // A run's read rule: the page's parts, else only a declared read path.
      if (state.site && state.mode === 'ai' && gate?.decideRead) {
        allow = decideAiRead(state.site, { url: request.url, resourceType: String(params.resourceType ?? '') }, gate.decideRead)
        if (!allow) refuse(state, hostForLog(request.url), 'ai-read')
      }
      if (allow && state.site && state.mode === 'ai' && gate?.readAfterOk
        && !decideAiRead(state.site, { url: request.url, resourceType: String(params.resourceType ?? '') }, gate.readAfterOk)) {
        allow = false
        // `Aborted`: a page move given up leaves the page where it is (the other reason would show an error page).
        errorReason = 'Aborted'
        refuse(state, hostForLog(request.url), 'ai-read-after-ok')
      }
    } else {
      // A file the page holds on disk is left out of postData (Electron 45: the text parts only, no sign of the file), and a
      // large body has none: never read as the whole body here. `decide` is a write step's decider (whole-body steps; a
      // write run holds its writes above instead), and a multipart write never fits one.
      const write: BrowserWriteAttempt = {
        method: request.method, url: request.url, headers: request.headers ?? {},
        body: request.postData ?? (request.postDataEntries ? request.postDataEntries.map(e => Buffer.from(e.bytes ?? '', 'base64').toString('utf8')).join('') : undefined),
      }
      const decision = state.site && state.mode === 'ai' && gate
        ? await decideAiWrite(state.site, write, gate.decide, gate.stopped())
        : { allow: state.mode !== 'ai', reason: 'closed' as const }
      allow = decision.allow
      if (!decision.allow) refuse(state, hostForLog(request.url), `ai-write:${decision.reason}`)
    }
    try {
      if (allow) await contents.debugger.sendCommand('Fetch.continueRequest', { requestId })
      else await contents.debugger.sendCommand('Fetch.failRequest', { requestId, errorReason })
    } catch { /* the request or the window is gone */ }
  }
  /** The page's writes held now (failed before the gate lets go: Chromium would send a paused request on its own). */
  const heldIds = new Set<string>()
  async function holdPageWrite(
    requestId: string,
    request: PausedRequest,
    hold: NonNullable<PageGate<Page>['hold']>,
  ) {
    heldIds.add(requestId)
    const over = gate?.heldOver
    const fail = async () => { try { await contents.debugger.sendCommand('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }) } catch { /* gone */ } }
    try {
      const headers = request.headers ?? {}
      // The basic rule first: https on the operated host, the AI not stopped, no method-override header.
      const pre = state.site ? await decideAiWrite(state.site, { method: request.method, url: request.url, headers }, () => true, gate?.stopped() ?? true) : { allow: false as const, reason: 'host' as const }
      if (!pre.allow) { refuse(state, hostForLog(request.url), `ai-write:${pre.reason}`); await fail(); return }
      // The exact bytes the page made (a form's, a JSON's, a multipart's text parts); a stream or a large body: not readable.
      const contentType = Object.entries(headers).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? ''
      let bytes: Buffer | null = null
      let readable = true
      /**
       * A multipart write carrying a file the page holds on disk: Chromium hands each such file over as an element without
       * bytes, right after the text ending with its part's head (only the run's own stand-in can be one: the file chooser
       * is refused). Handed over as its parts, for the run to build what is sent from the copy it read; never sent as held.
       */
      let parts: HeldPart[] | null = null
      if (request.postDataEntries && request.postDataEntries.length > 0) {
        const entries = request.postDataEntries
        if (entries.every(e => typeof e.bytes === 'string')) bytes = Buffer.concat(entries.map(e => Buffer.from(e.bytes as string, 'base64')))
        else if (/^multipart\/form-data;/i.test(contentType)) {
          parts = heldPartsOf(entries.map(e => (typeof e.bytes === 'string' ? new Uint8Array(Buffer.from(e.bytes, 'base64')) : null)))
          if (!parts) readable = false
        } else readable = false
      } else if (typeof request.postData === 'string') bytes = Buffer.from(request.postData, 'utf8')
      else if (request.hasPostData === true) readable = false
      if (bytes && bytes.length > HELD_BODY_MAX) readable = false
      const body: HeldBody = parts ? { kind: 'parts', parts } : !readable ? { kind: 'unreadable' } : bytes === null || bytes.length === 0 ? { kind: 'none' } : { kind: 'text', text: bytes.toString('utf8') }
      const copy: SessionRequest = {
        method: request.method, url: request.url, ...(contentType ? { contentType } : {}), headers: heldHeaders(headers),
        ...(bytes && bytes.length > 0 ? { body: new Uint8Array(bytes) } : {}),
      }
      const notSent = (): Promise<BrowserWriteOutcome> => Promise.resolve({ sent: false, stage: 'prepare' })
      /**
       * Exactly the page's request — or, only for a write held as parts, the bytes the run built in its place (its file
       * parts from the copy the person sees on the card); never anything else. A parts write without them is not sent.
       */
      const send = (steps: BrowserWriteSteps, built?: Uint8Array): Promise<BrowserWriteOutcome> => {
        if (!parts) return built === undefined ? hold.send(copy, steps) : notSent()
        if (!builtBodySendable(built)) return notSent()
        return hold.send({ ...copy, body: built }, steps)
      }
      let answer: HeldPageWriteAnswer
      try {
        answer = await hold.hooks.holdWrite({ ...(hold.page ? { page: hold.page(contents) } : {}), method: request.method, url: request.url, contentType, body, send })
      } catch {
        answer = { kind: 'fail' }
      }
      if (answer.kind === 'fail' || !heldIds.has(requestId)) { await fail(); return }
      try {
        await contents.debugger.sendCommand('Fetch.fulfillRequest', {
          requestId, responseCode: answer.status,
          responseHeaders: answer.headers.filter(([k]) => !FULFILL_DROPPED_HEADERS.has(k.toLowerCase()))
            .map(([name, value]) => ({ name, value: answer.status >= 300 && answer.status < 400 && name.toLowerCase() === 'location' ? fromPageAddress(value, request.url) : value })),
          body: Buffer.from(answer.body).toString('base64'),
        })
      } catch { /* the page went away meanwhile */ }
    } finally {
      heldIds.delete(requestId)
      if (heldIds.size === 0) over?.(contents)
    }
  }
  /** Every write still held fails at once (the gate is about to let go, or the window goes). */
  const failHeld = async () => {
    for (const requestId of [...heldIds]) {
      heldIds.delete(requestId)
      try { await contents.debugger.sendCommand('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }) } catch { /* gone */ }
    }
  }
  const onDetach = () => {
    // Chromium lets go of every request paused here once the connection is gone. A parked write can no longer reach the
    // site (it fails, the page sees a failure); only one whose parking Chromium had not answered yet may go out as the
    // page made it. The run is told which (`BrowserWorkHooks.detached`): nothing more of it is sent either way, and a
    // write is counted unknown only when its original may have gone (independent review of #856; the parking since the
    // fix of the detach that let the original out).
    const mayHaveGone = parking.size > 0
    const hadWrite = heldIds.size > 0 || parked.size > 0 || mayHaveGone
    // Stopped before the run was handed it: said like any other stop.
    for (const { request } of parked.values()) refuse(state, hostForLog(request.url), 'ai-unchecked-write')
    heldIds.clear()
    parked.clear()
    parking.clear()
    gateIsOn(state, false)
    if (hadWrite) { try { gate?.hold?.hooks.detached?.(mayHaveGone) } catch { /* the run's own failure */ } }
    // Gone: the next attach adds the listeners again (never twice).
    try { contents.debugger.removeListener('message', onMessage); contents.debugger.removeListener('detach', onDetach) } catch { /* the window is gone */ }
    // The connection went away under a recording (the window is going, or another client took it): it is discarded.
    if (recorder) endRecording(contents.isDestroyed() ? 'closed' : 'lost')
  }
  const connect = () => {
    const dbg = contents.debugger
    if (!dbg.isAttached()) {
      dbg.attach('1.3')
      dbg.on('message', onMessage)
      dbg.on('detach', onDetach)
    }
    return dbg
  }
  const disconnect = () => {
    const dbg = contents.debugger
    if (contents.isDestroyed() || !dbg.isAttached()) return
    dbg.removeListener('message', onMessage)
    dbg.removeListener('detach', onDetach)
    dbg.detach()
  }
  // Electron's own box for a page's alert / confirm raises the window over every app's, even one behind or minimized. While
  // the gate answers the page's dialogs itself (`onMessage`) no box is made; at any other time the person gets it as ever.
  // The event is Electron's internal one: were it renamed, the box would come up again (browser-window-electron.test.ts).
  const boxes = contents.listeners('-run-dialog' as never) as Array<(...args: unknown[]) => void>
  contents.removeAllListeners('-run-dialog' as never)
  contents.on('-run-dialog' as never, ((...args: unknown[]) => {
    if (state.aiGateReady && owner.holder() === 'ai' && gate?.dismissDialogs && contents.debugger.isAttached()) return
    // A window the site opened beside the AI's work never has a box, its gate not on yet or gone: cancelled.
    const answer = args[1] as (ok: boolean, text: string) => void
    const prints = (args[0] as { messageText?: unknown }).messageText === BROWSER_PRINT_SIGN
    if (prints && state.mode === 'ai') refuse(state, hostForLog(contents.getURL()), 'print')
    if (alive || (prints && state.mode === 'ai')) { answer(false, ''); return }
    // The page is the person's again, still with the print the AI's use gave it: theirs prints.
    if (prints) { answer(true, ''); setImmediate(() => { if (!contents.isDestroyed()) contents.print() }); return }
    for (const box of boxes) box.apply(contents, args)
  }) as never)
  async function attach() {
    pendingAttach = false
    if (contents.isDestroyed() || state.mode !== 'ai' || owner.holder() !== 'ai') return
    const dbg = connect()
    await dbg.sendCommand('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] })
    if (gate?.dismissDialogs) {
      await dbg.sendCommand('Page.enable')
      await dbg.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true })
      await dbg.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: BROWSER_AI_PAGE_SCRIPT, runImmediately: true })
    }
    gateIsOn(state, state.mode === 'ai')
  }
  const setMode = async (mode: BrowserWindowMode, next?: PageGate<Page>) => {
    if (mode === 'ai') {
      // Never while a recording holds the connection: the window stays in `human` mode (a run then refuses to start).
      if (!owner.claim('ai')) return
      gate = next ?? { stopped: () => true }
      state.mode = 'ai'
      if (state.aiGateReady) return
      // Attaching to a window that has loaded nothing yet hangs: wait for the first page.
      if (loaded) await attach()
      else pendingAttach = true
      return
    }
    state.mode = 'human'
    gateIsOn(state, false)
    gate = null
    pendingAttach = false
    // A recording's connection is the recording's: `human` mode never takes it away.
    if (owner.holder() !== 'ai') return
    owner.release('ai')
    if (!contents.isDestroyed() && contents.debugger.isAttached()) {
      // A held write is failed before Fetch lets go of the page's requests (step ⑤b: never sent on its own).
      await failHeld()
      try { await contents.debugger.sendCommand('Fetch.disable') } catch { /* detaching anyway */ }
      parked.clear()
      parking.clear()
    }
    disconnect()
  }
  const letGo = () => {
    recorder = null
    recordingContexts.clear()
    jsonAnswers.clear()
    owner.release('recording')
    disconnect()
  }
  /** The window reached a sign-in page while recording: the connection is let go, the recording discarded. */
  function endForSignIn() {
    const r = recorder
    if (!r) return
    letGo()
    try { r.ended('sign-in') } catch { /* the listener's own failure */ }
    try { onRecordingEnded() } catch { /* the title only */ }
  }
  const record: BrowserRecordSurface = {
    async start(observer) {
      // Never while the AI operates the window (or is about to): the AI's gate holds the connection.
      if (contents.isDestroyed() || !state.site || state.mode === 'ai' || recorder || offSite(state, contents.getURL()) || !owner.claim('recording')) return false
      try {
        if (!loaded) {
          const ok = await new Promise<boolean>(resolve => {
            const timer = setTimeout(() => resolve(false), RECORDING_START_MS)
            firstLoad.push(() => { clearTimeout(timer); resolve(true) })
          })
          if (!ok || contents.isDestroyed() || owner.holder() !== 'recording') throw new Error('not loaded')
        }
        recorder = observer
        const dbg = connect()
        await dbg.sendCommand('Runtime.enable')
        await dbg.sendCommand('Runtime.addBinding', { name: BROWSER_RECORDING_BINDING, executionContextName: BROWSER_RECORDING_WORLD })
        await dbg.sendCommand('Page.enable')
        // The main frame's id now: a page already loaded navigates within itself (History API) before any new load.
        const tree = await dbg.sendCommand('Page.getFrameTree') as { frameTree?: { frame?: { id?: string } } }
        mainFrameId = tree.frameTree?.frame?.id ?? null
        // In the site's own documents only: a frame of another host records nothing of what is typed in it.
        const own = JSON.stringify(`https://${state.site!.host}`)
        await dbg.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: `if (self.origin === ${own}) {\n${BROWSER_RECORDING_SCRIPT}\n}`, worldName: BROWSER_RECORDING_WORLD, runImmediately: true })
        await dbg.sendCommand('Network.enable', { maxPostDataSize: BROWSER_RECORDING_BODY_MAX })
        // A held window's sends are the page's own, never passed on by the site's background program: held and recorded as one.
        if (state.hold) await dbg.sendCommand('Network.setBypassServiceWorker', { bypass: true })
        if (recorder !== observer) return false
        // The page the window shows now is the first step.
        observer.observe({ kind: 'page', url: contents.getURL() })
        return true
      } catch {
        // Could not start: nothing is kept (the recording's owner discards it) and the connection is let go.
        if (recorder === observer || recorder === null) letGo()
        return false
      }
    },
    async stop() {
      if (recorder) letGo()
    },
    active: () => recorder !== null,
  }
  /** One DevTools command for the operator's window tools: only while the `ai` gate holds the connection and is ready. */
  const commandAnswer = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
    if (contents.isDestroyed() || owner.holder() !== 'ai' || state.mode !== 'ai' || !state.aiGateReady || !contents.debugger.isAttached()) return null
    try { return (await contents.debugger.sendCommand(method, params)) ?? {} } catch { return null }
  }
  /** `commandAnswer`, saying only whether it was done. */
  const command = async (method: string, params: Record<string, unknown>): Promise<boolean> => (await commandAnswer(method, params)) !== null
  /** What the page's connection tells by this name, until the answer is called. */
  const told = (name: string, listener: (params: Record<string, unknown>) => void): (() => void) => {
    const dbg = contents.debugger
    const heardOf = (_event: unknown, method: string, params: Record<string, unknown>) => { if (method === name) listener(params) }
    dbg.on('message', heardOf)
    return () => { if (!contents.isDestroyed()) dbg.removeListener('message', heardOf) }
  }
  /** What the page reported before now has been heard: its answer comes by the same connection, after them. */
  const heard = async (): Promise<void> => { try { await contents.debugger.sendCommand('Runtime.evaluate', { expression: '0' }) } catch { /* gone */ } }
  /** The page's first load (the one an `ai` gate waits for before attaching): true once it happened, false at `ms` or the signal. */
  const firstLoaded = (signal: AbortSignal, ms: number): Promise<boolean> => new Promise(resolve => {
    if (loaded) { resolve(true); return }
    if (contents.isDestroyed() || signal.aborted) { resolve(false); return }
    let timer: ReturnType<typeof setTimeout> | undefined
    function done(ok: boolean) {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      if (!contents.isDestroyed()) contents.removeListener('destroyed', onAbort)
      resolve(ok)
    }
    function onAbort() { done(false) }
    timer = setTimeout(onAbort, ms)
    signal.addEventListener('abort', onAbort, { once: true })
    // A window closed before its first page answers at once (no wait to the end).
    contents.once('destroyed', onAbort)
    firstLoad.push(() => done(true))
  })
  return { setMode, record, command, commandAnswer, told, holding: () => heldIds.size > 0, heard, firstLoaded, windowClosed: () => endRecording('closed'), endForSignIn }
}

export type PageDebugger<Page extends GatedPage> = ReturnType<typeof createPageDebugger<Page>>
