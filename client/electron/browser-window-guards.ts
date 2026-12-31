// The guards of a site's window (「ブラウザ操作」), and the one place that makes what they guard: the session a site's
// window shows, the window itself (the site's own second one too), and the page-less sessions of main's own requests
// (features/browser/read-session.ts). None of them comes out of here without its guards, and the session never comes out at
// all: browser-window.ts works through `SiteGuards`, and takes neither `session`, `BrowserWindow` nor `net` from Electron
// (tests/browser-window-guards.test.ts holds both, and sees each guard on). What the window is for, and why each of these is
// refused, is told at the top of browser-window.ts.
//
// Electron keeps only the last listener of each of a session's hooks, so they are installed here and nowhere else.
import net from 'node:net'
import { BrowserWindow, WebContentsView, net as electronNet, session, type Session, type WebContents, type WebFrameMain } from 'electron'
import type { BrowserSiteSetting } from '../../shared/core/browser-operation'
import type { BrowserBlockedLoad } from '../../shared/core/browser-blocked-hosts'
import {
  blockedLoadOf, browserProxyScript, createBlockedCollector, browserReadPartition, browserWritePartition, browserResponseHeaders, createRefusalTally, decideWindowRequest,
  BROWSER_WORDS, frameSeenByPageGate, hostForLog, isReadMethod, isReadPreflight, navigationAllowed, offSite, onSignInHost, personBrowses, proxyHelperHosts, proxyLetsSockets, publicHostOf, refusedMoveWords, windowNavigationAllowed,
  type BrowserWindowMode, type BrowserWindowState,
} from '../shared/browser-operation'
import type { ArrivingFile, BrowserFileDoor, ElsewhereAnswer } from '../shared/browser-receive'
import type { BrowserSessionRequest, BrowserWriteOutcome, BrowserWriteSteps } from '../shared/browser-runner'
import { BROWSER_RECORDING_BODY_MAX } from '../shared/browser-recorder'
import type { SendHold } from './browser-send-hold'
import { startPublicProxy, type PublicProxy } from './browser-public-proxy'
import { answeredFile, DETOUR_REDIRECTS, detourAllowed } from './features/browser/detour-file'
import { BrowserNotSentError, createSessionLanes, throughSession, writeThroughSession, type PagelessSession, type SessionAnswer, type SessionRequest } from './features/browser/read-session'

const RUN_REQUEST_MS = 30_000
const RUN_ANSWER_MAX = 5 * 1024 * 1024

/** The answer's headers as pairs, `Set-Cookie` left out (what the site sets is never handed back to a page or a window). */
function answerHeaders(headers: Record<string, string | string[]>): Array<[string, string]> {
  const out: Array<[string, string]> = []
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === 'set-cookie' || name.toLowerCase() === 'set-cookie2') continue
    for (const v of Array.isArray(value) ? value : [value]) out.push([name, v])
  }
  return out
}

/**
 * One request through a session, its answer or a rejection (no answer). A redirect is an answer: its
 * status is returned and it is not followed (a redirect after a save points back at a page; reading
 * it is the runner's own, declared read). With `beforeSend` (a run's write, 6b-2c), it is asked
 * synchronously right before `request.end` — no await between them —: false, a throw, or anything
 * failing before the request is ended rejects with `BrowserNotSentError` (the request never left);
 * every failure after `request.end` is an ordinary rejection (it may have left).
 */
function sendOnce(ses: Session, r: SessionRequest, signal?: AbortSignal, beforeSend?: () => boolean): Promise<SessionAnswer> {
  return new Promise((resolve, reject) => {
    let done = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let request: Electron.ClientRequest | null = null
    const finish = (fn: () => void) => { if (!done) { done = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); fn() } }
    function onAbort() { finish(() => { request?.abort(); reject(new Error('aborted')) }) }
    let made: Electron.ClientRequest
    try {
      made = electronNet.request({ method: r.method, url: r.url, session: ses, credentials: 'include', redirect: 'manual', cache: 'no-store' })
      request = made
      signal?.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(() => finish(() => { made.abort(); reject(new Error('no answer in time')) }), RUN_REQUEST_MS)
      made.on('redirect', (status, _method, _url, headers) => finish(() => { made.abort(); resolve({ status, body: '', headers: answerHeaders(headers ?? {}), bytes: new Uint8Array() }) }))
      made.on('response', response => {
        const chunks: Buffer[] = []
        let size = 0
        // An answer larger than any page a checker reads is refused whole (never read cut short).
        response.on('data', chunk => {
          size += chunk.length
          if (size > RUN_ANSWER_MAX) finish(() => { made.abort(); reject(new Error('answer too large')) })
          else chunks.push(chunk)
        })
        response.on('end', () => finish(() => {
          const bytes = Buffer.concat(chunks)
          resolve({ status: response.statusCode, body: bytes.toString('utf8'), headers: answerHeaders(response.headers), bytes: new Uint8Array(bytes) })
        }))
        response.on('error', () => finish(() => reject(new Error('answer cut off'))))
      })
      made.on('error', () => finish(() => reject(new Error('no answer'))))
      made.on('abort', () => finish(() => reject(new Error('aborted'))))
      if (r.contentType) made.setHeader('content-type', r.contentType)
      // A page's held write (step ⑤b): the headers its script set, as it set them (a refused one: never sent).
      for (const [name, value] of r.headers ?? []) made.setHeader(name, value)
    } catch {
      finish(() => { request?.abort(); reject(new BrowserNotSentError('the request could not be made')) })
      return
    }
    // The last check of a run's write: nothing awaits between it and the request leaving.
    let go = true
    if (beforeSend) { try { go = beforeSend() === true } catch { go = false } }
    if (!go) {
      finish(() => { made.abort(); reject(new BrowserNotSentError('stopped right before sending')) })
      return
    }
    made.end(typeof r.body === 'string' || r.body === undefined ? r.body : Buffer.from(r.body))
  })
}

/**
 * The one request for a file on another host (features/browser/detour-file.ts): a GET through a session that holds nothing,
 * without cookies, sign-in or referrer. Every address of it, the ones it is sent on to as well, passes the session's request
 * hook before it leaves. Null: no file (nothing but a file's answer is read).
 */
function askForFile(ses: Session, url: string, signal: AbortSignal): Promise<ElsewhereAnswer | null> {
  return new Promise(resolve => {
    if (signal.aborted) { resolve(null); return }
    let request: Electron.ClientRequest
    try {
      request = electronNet.request({ method: 'GET', url, session: ses, credentials: 'omit', redirect: 'manual', cache: 'no-store', referrerPolicy: 'no-referrer' })
    } catch { resolve(null); return }
    let answered = false
    let hops = 0
    /** Where the answer comes from: the last address asked. */
    let at = url
    const none = () => { resolve(null); request.abort() }
    signal.addEventListener('abort', none, { once: true })
    request.on('redirect', (_status, _method, next) => { at = next; if (++hops > DETOUR_REDIRECTS) none(); else request.followRedirect() })
    request.on('response', response => {
      answered = true
      let cutOff = false
      let ends: ((whole: boolean) => void) | null = null
      const broken = () => { cutOff = true; ends?.(false) }
      // Heard from the start: it may be cut before anybody reads it.
      response.on('error', broken)
      response.on('aborted', broken)
      const file = answeredFile(response.statusCode, response.headers)
      const host = publicHostOf(at)
      if (!file || !host) { none(); return }
      resolve({
        ...file,
        host,
        pipe(piece, end) {
          ends = end
          if (cutOff) { end(false); return }
          response.on('data', piece)
          response.on('end', () => end(true))
        },
      })
    })
    // After the answer began, the answer says how it ended (an abort would take that word away).
    request.on('error', () => { if (!answered) none() })
    request.end()
  })
}

/** The body Chromium hands the request hook: plain bytes only (a file or a blob = unknown). */
function uploadBody(data: Electron.UploadData[] | undefined): string | undefined {
  if (!data || data.length === 0) return undefined
  if (data.some(d => d.file !== undefined || d.blobUUID !== undefined || !d.bytes)) return undefined
  return Buffer.concat(data.map(d => d.bytes)).toString('utf8')
}

/** A body carrying a file, the file left out: a held window's recording reads the names of its fields from it. */
function bodyAroundFiles(data: Electron.UploadData[] | undefined): string | undefined {
  if (!data?.some(d => d.file !== undefined || d.blobUUID !== undefined)) return undefined
  const text = Buffer.concat(data.map(d => (d.file === undefined && d.blobUUID === undefined ? d.bytes ?? Buffer.alloc(0) : Buffer.alloc(0))))
  return text.length <= BROWSER_RECORDING_BODY_MAX ? text.toString('utf8') : undefined
}

export interface SessionState extends BrowserWindowState {
  /** The webContents of the window showing this session now (null: none). Given and taken here alone (`window`, `shut`). */
  readonly contentsId: number | null
  tally: ReturnType<typeof createRefusalTally>
  flushTimer: ReturnType<typeof setTimeout> | null
  /** 「外部の読み込み先」 refused since the last flush (`blockedLoadOf`). */
  blocked: ReturnType<typeof createBlockedCollector>
  /**
   * The site's own second window, open beside the one the AI operates (`openSecond`): judged by a state of its own, and
   * nothing of it leaves before its gate holds it. Null: none.
   */
  second: SecondWindowState | null
  /** The open window's `spec.onBlocked`, told at each flush (null: no window, or it asked for none). */
  onBlocked: ((found: BrowserBlockedLoad[]) => void) | null
  /** Told each refusal while the operator has the window (null: it has not), to tell it what the app stopped. */
  onRefused: ((reason: string, resourceType?: string) => void) | null
  /** The hold of a window opened to show work without sending it (browser-send-hold.ts); null: an ordinary window. */
  hold: SendHold | null
  /**
   * False from the opening of a held window on: it lets out only what the request hook is asked about, and a connection kept
   * open is no request, from the page or a worker. Here and not a caller's to pass, so no way of making the route forgets it.
   */
  sockets: boolean
  /** The writes the site has not answered yet, by the request's id. */
  sending: Set<number>
  /** The run that can receive a file a press brings (`receiveFiles`); null: every download is refused. The second window's is the first one's. */
  readonly files: BrowserFileDoor | null
  /** One GET for a file on another host, through the site's own page-less session for that (`askForFile`). */
  askElsewhere(url: string, signal: AbortSignal): Promise<ElsewhereAnswer | null>
}
/** The state as this file keeps it: which window has the session, and whether its page's gate is on, are written here alone. */
type OwnedState = { -readonly [K in keyof SessionState]: SessionState[K] }

/**
 * The page's gate is on (from here on it sees what the page asks for), or it is not any more. The one place this is
 * written, for the site's own second window too: what may only last as long as the gate ends here.
 */
export function gateIsOn(state: SessionState, on: boolean): void {
  (state as OwnedState).aiGateReady = on
  // The window's own gate: its second window goes as soon as it has handed out a file.
  if (!on && Object.prototype.hasOwnProperty.call(state, 'files')) receiveFiles(state, null)
}

/** The run that receives files from here on (null: none), until the window's gate goes. The one before it is over. */
export function receiveFiles(state: SessionState, door: BrowserFileDoor | null): void {
  state.files?.end()
  ;(state as OwnedState).files = door
}

/** The state of a window the site opened (`openSecond`). */
export interface SecondWindowState extends SessionState {
  /** A move of it began before its gate was on, and its request has not come yet (kept here alone). */
  movedEarly: boolean
  /** Told of a move whose request was stopped before the gate was on; set by the window's opener (unset: stopped all the same). */
  moveStopped(method: string, url: string): void
  /** Told of a file it brought, once that was received or refused; inside the browser's own event. */
  fileCame(): void
}

/** The site's own second window, allowed: its title, and who is told once it is made, with the state it is judged by. */
export interface SecondWindow {
  title: string
  opened(win: BrowserWindow, own: SecondWindowState): void
}

const REFUSAL_LOG_MS = 10_000

/** What the window's guards tell about sign-in pages (set by `open`, which owns the recording and the notices). */
export interface SignInHooks {
  /** The main frame is going to a sign-in page (allowed): a recording is discarded now. */
  reached(): void
  /** A move of the main frame was refused while the person operates: tell them (`refusedMoveWords`). */
  refused(words: string): void
  /** Where the main frame was last allowed to go (a move in progress). */
  mainTarget: string | null
  /** Where the site last sent the main frame that was refused (a page not opened then says why). */
  refusedTarget: string | null
}

/**
 * Did this request come from a frame of the window's page that the page's write gate sees (the operated
 * origin, the main frame's process)? A frame that is gone, another window's or not known: no.
 */
function fromPageFrame(state: SessionState, contents: WebContents | undefined, frame: WebFrameMain | null | undefined): boolean {
  try {
    if (!state.site || !contents || contents.isDestroyed() || contents.id !== state.contentsId || !frame) return false
    return frameSeenByPageGate(state.site, contents.mainFrame.processId, { origin: frame.origin, processId: frame.processId })
  } catch {
    return false
  }
}

/**
 * The proxy every connection to a host the site does not list is sent to: on 127.0.0.1, it answers
 * 403 to whatever it is asked and closes, so nothing goes further (a closed port could let a client
 * try another way). The HTML viewer's document session sends every connection there too (doc-view.ts).
 */
export function startRefusingProxy(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer(socket => {
      socket.on('error', () => {})
      socket.once('data', () => socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'))
      socket.setTimeout(5_000, () => socket.destroy())
    })
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.unref()
      resolve((server.address() as net.AddressInfo).port)
    })
  })
}

/** Never the app pages' preferences (they carry the app's preload): nothing of the app in a site's window. */
const sitePreferences = (ses: Session): Electron.WebPreferences => ({
  session: ses,
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  webviewTag: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  plugins: false,
  navigateOnDragDrop: false,
  safeDialogs: true,
  spellcheck: false,
  // The AI works in it wherever the member put it, behind others or in the Dock, and it is never brought up for that.
  // From the start: a page once stopped there is not painted again until its window is shown.
  backgroundThrottling: false,
  // Not offered to the sites opened here.
  disableBlinkFeatures: 'FetchLaterAPI',
})

/** One site's login on this computer: its session, reached only through here, and the windows and requests that use it. */
export interface SiteGuards {
  /** What every request and every move is judged by. One per session, for the whole app run. */
  readonly state: SessionState
  /**
   * The site's window: made with the settings of a site's window and no other, all its guards on, and the one the session
   * answers to from now on. `beside`: whether the site's own second window may open for this asking (null: refused).
   */
  /** `shown`: whether the shell puts windows on the screen (a window opened for the person follows). */
  window(options: Omit<Electron.BrowserWindowConstructorOptions, 'webPreferences' | 'webContents'>, signIn: SignInHooks, beside: (details: Electron.HandlerDetails) => SecondWindow | 'kept' | null, shown: boolean): BrowserWindow
  /**
   * That window is done with: `first`, then the session refuses everything at once. False, and nothing is done, for a window
   * that no longer has the session (another was opened after it).
   */
  shut(contentsId: number, first: () => void): boolean
  /** Limits the session's connections to the site's hosts; rejects when that was not done (then nothing may be loaded). */
  route(hosts: BrowserSiteSetting): Promise<void>
  /** The connections to match a changed mode, while that window has the session: with the AI, those made before are closed. */
  matchMode(contentsId: number, mode: BrowserWindowMode): Promise<void>
  /** Every connection of the session to the refusing proxy, the site's own included; the open ones are closed. */
  routeNowhere(): Promise<void>
  /** The login of another session (the member's ordinary window's) copied in: the cookies the site itself is sent. */
  carryLogin(from: string, host: string): Promise<void>
  /** Takes away the site's service worker registration, and nothing else. */
  forgetWorker(): Promise<void>
  /** One read of main's own, through a session without a page that lets out only what `allow` says (`throughSession`). */
  read(request: SessionRequest, allow: (request: BrowserSessionRequest) => boolean, signal: AbortSignal | undefined, stillOpen: () => boolean): Promise<SessionAnswer>
  /** One write of a run's, the same way through a session of its own (`writeThroughSession`). */
  write(request: SessionRequest, allow: (request: BrowserSessionRequest) => boolean, steps: BrowserWriteSteps, stillOpen: () => boolean): Promise<BrowserWriteOutcome>
}

export function createSiteGuards(log: Pick<Console, 'warn'>) {
  const states = new Map<string, OwnedState>()
  let refusingProxy: Promise<number> | null = null
  /** One lane per page-less session name, for the whole app run (a reopened window's too). */
  const lanes = createSessionLanes()

  const flush = (state: SessionState) => {
    if (state.flushTimer) { clearTimeout(state.flushTimer); state.flushTimer = null }
    for (const line of state.tally.drain()) log.warn(`[browser] ${line}`)
    // What the window refused that the admin could add, told with the log's rhythm (never per request).
    const found = state.blocked.drain()
    if (found.length > 0) {
      try { state.onBlocked?.(found) } catch { /* the controller's report never breaks the window */ }
    }
  }
  const refuse = (state: SessionState, host: string, reason: string, resourceType?: string) => {
    state.tally.add(host, reason)
    state.onRefused?.(reason, resourceType)
    state.flushTimer ??= setTimeout(() => flush(state), REFUSAL_LOG_MS)
  }

  /** The way out to unlisted public hosts, one per window session: cut as that window goes to the AI. */
  const publicProxies = new Map<OwnedState, Promise<PublicProxy>>()
  const publicProxy = (state: SessionState) => {
    let proxy = publicProxies.get(state as OwnedState)
    if (!proxy) {
      proxy = startPublicProxy({ refused: host => refuse(state, host, 'private-address') })
      publicProxies.set(state as OwnedState, proxy)
    }
    return proxy
  }
  const cutPublic = async (state: SessionState) => (await publicProxies.get(state as OwnedState))?.cut()
  /**
   * Points the session's proxy at the site's hosts (DIRECT) and, for the rest, at the refusing proxy — or, for the
   * window's own session (`state` given), at the one that connects to public addresses only. That session also sends its
   * login helpers and sign-in hosts DIRECT and lets new WebSockets through, in `human` mode only, as the mode is when the
   * script is made (after the waits for the ports); a page-less session never.
   */
  async function routeOnly(ses: Session, site: BrowserSiteSetting, state?: SessionState) {
    refusingProxy ??= startRefusingProxy()
    const port = await refusingProxy
    const others = state ? (await publicProxy(state)).port : port
    const script = browserProxyScript(site, port, state ? proxyHelperHosts(state) : [], state ? proxyLetsSockets(state) : false, others)
    await ses.setProxy({ mode: 'pac_script', pacScript: `data:application/x-ns-proxy-autoconfig;base64,${Buffer.from(script).toString('base64')}` })
  }

  /** Every connection of the session to the refusing proxy, the site's own included; the open ones are closed. */
  async function routeNowhere(ses: Session) {
    refusingProxy ??= startRefusingProxy()
    await ses.setProxy({ mode: 'fixed_servers', proxyRules: `127.0.0.1:${await refusingProxy}`, proxyBypassRules: '<-loopback>' })
    await ses.closeAllConnections()
  }

  /** The login of the member's ordinary window, copied into a held window's own session: the cookies the site itself is sent. */
  async function carryLogin(from: string, to: Session, site: string) {
    for (const c of await guarded(from).ses.cookies.get({})) {
      const host = (c.domain ?? '').replace(/^\./, '')
      if (!(site === host || (!c.hostOnly && site.endsWith(`.${host}`)))) continue
      await to.cookies.set({
        url: `${c.secure ? 'https' : 'http'}://${host}${c.path ?? '/'}`, name: c.name, value: c.value, path: c.path,
        ...(c.hostOnly ? {} : { domain: c.domain }), secure: c.secure, httpOnly: c.httpOnly,
        ...(c.expirationDate ? { expirationDate: c.expirationDate } : {}), sameSite: c.sameSite,
      }).catch(() => { /* one that cannot be copied: the person logs in again */ })
    }
  }

  /**
   * The session a file on another host is asked for through: nothing in it, every permission refused, only GETs to what
   * `detourAllowed` allows, and every host through the proxy that connects to public addresses alone.
   */
  function elsewhereSession(partition: string): OwnedState['askElsewhere'] {
    let ready: Session | null = null
    const askThrough = async (url: string, signal: AbortSignal): Promise<ElsewhereAnswer | null> => {
      try {
        // The window's own state: there from the moment anything can ask.
        const state = states.get(partition)!
        if (!ready) {
          const ses = session.fromPartition(`acb-elsewhere:${partition}`)
          ses.webRequest.onBeforeRequest((details, callback) => {
            const ok = details.method === 'GET' && detourAllowed(state, details.url)
            if (!ok) refuse(state, hostForLog(details.url), 'file-elsewhere')
            callback({ cancel: !ok })
          })
          ses.setPermissionRequestHandler((_c, _p, callback) => callback(false))
          ses.setPermissionCheckHandler(() => false)
          ready = ses
        }
        await ready.clearStorageData()
        await ready.clearCache()
        await ready.clearAuthCache()
        await ready.setProxy({ mode: 'fixed_servers', proxyRules: `127.0.0.1:${(await publicProxy(state)).port}`, proxyBypassRules: '<-loopback>' })
        return await askForFile(ready, url, signal)
      } catch {
        return null
      }
    }
    // Heard from the start: making the session ready may take its time, and nobody waits for it once the press is over.
    return (url, signal) => new Promise(resolve => {
      if (signal.aborted) { resolve(null); return }
      signal.addEventListener('abort', () => resolve(null), { once: true })
      void askThrough(url, signal).then(resolve)
    })
  }

  /**
   * A move or a new window of a page the AI operates, refused just now: while that window's gate holds it, the run's receiver
   * may have the app ask for a file at the address instead. The refusal itself stands, and is told, either way.
   */
  function askedElsewhere(state: SessionState, contents: WebContents, url: string, ofSite: () => boolean): void {
    try {
      const { files } = state
      if (!files || state.mode !== 'ai' || !state.aiGateReady || contents.id !== state.contentsId || !detourAllowed(state, url) || !ofSite()) return
      files.elsewhere(contents.id, signal => state.askElsewhere(url, signal))
    } catch { /* nothing is asked */ }
  }
  /** The move was begun by a main frame showing the operated site: not by another site's frame in it, and not by nobody. */
  const byTheSite = (state: SessionState, initiator: WebFrameMain | null | undefined) => () =>
    !!initiator && !initiator.parent && initiator.origin === `https://${state.site?.host}`
  /** A new window names no frame: its referrer does, and one without is nobody's. */
  const referredBySite = (state: SessionState, referrer: string) => () => new URL(referrer).origin === `https://${state.site?.host}`

  /** The partition's session with its guards, installed once per session (also one only cleared). */
  function guarded(partition: string): { ses: Session; state: OwnedState } {
    const ses = session.fromPartition(partition)
    let state = states.get(partition)
    if (state) return { ses, state }
    const created: OwnedState = {
      site: null, mode: 'human', aiGateReady: false, helpers: [], signIns: [], contentsId: null, tally: createRefusalTally(), flushTimer: null,
      blocked: createBlockedCollector(), onBlocked: null, onRefused: null, second: null, hold: null, sockets: true, sending: new Set(), files: null,
      askElsewhere: elsewhereSession(partition),
    }
    states.set(partition, created)
    state = created
    // The one request hook of this session. With no window (site null) it refuses everything:
    // a service worker left running must not reach anywhere.
    /** Writes of a page the AI operates that this session let by for the page's gate to hold. */
    const gatedWrites = new Set<number>()
    /** OPTIONS of the AI's page to another host, let by to have its headers read: only the question before a read goes on. */
    const questions = new Set<number>()
    const decide = (of: SessionState, details: Electron.OnBeforeRequestListenerDetails, callback: (response: Electron.CallbackResponse) => void) => {
      const request = {
        url: details.url, method: details.method, resourceType: details.resourceType,
        fromWindow: details.webContentsId !== undefined && details.webContentsId === of.contentsId,
        // Only `ai` mode asks it (another frame's request is not the gate's to see then).
        pageFrame: of.mode === 'ai' ? fromPageFrame(of, details.webContents, details.frame) : true,
        body: uploadBody(details.uploadData),
        hasBody: (details.uploadData?.length ?? 0) > 0,
      }
      const decision = decideWindowRequest(of, request)
      // Another host's OPTIONS in `ai` mode sends nothing and is no write: its headers decide, right before it leaves.
      if (decision.allow && of.mode === 'ai' && details.method === 'OPTIONS' && publicHostOf(details.url) !== of.site?.host) {
        questions.add(details.id)
        callback({ cancel: false })
        return
      }
      if (!decision.allow) {
        // Collected only: the request is refused all the same (nothing is ever allowed from here).
        const found = blockedLoadOf(decision, request)
        if (found) created.blocked.add(found)
        refuse(created, hostForLog(details.url), decision.reason, details.resourceType)
      }
      if (decision.allow && !isReadMethod(details.method)) created.sending.add(details.id)
      if (decision.allow && isReadMethod(details.method) && details.webContentsId !== undefined) created.files?.read({ id: details.id, window: details.webContentsId, url: details.url, type: details.resourceType })
      if (decision.allow && created.hold?.take({ ...request, body: bodyAroundFiles(details.uploadData) }, goes => callback({ cancel: !goes }))) return
      if (decision.allow && of.mode === 'ai' && !isReadMethod(details.method)) gatedWrites.add(details.id)
      callback({ cancel: !decision.allow })
    }
    // The page's gate holds a write after this session let it by; a page that goes in between (it sends and closes itself)
    // takes its gate along, and Chromium would let the write go out. One that has no page any more stops here.
    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      if (questions.delete(details.id) && !isReadPreflight(details.method, details.requestHeaders)) {
        refuse(created, hostForLog(details.url), 'host', details.resourceType)
        callback({ cancel: true })
        return
      }
      const gone = gatedWrites.delete(details.id) && (!details.webContents || details.webContents.isDestroyed())
      if (gone) refuse(created, hostForLog(details.url), 'ai-unchecked-write')
      callback({ cancel: gone })
    })
    ses.webRequest.onBeforeRequest((details, callback) => {
      const second = created.second
      if (!second || details.webContentsId === undefined || details.webContentsId !== second.contentsId) { decide(created, details, callback); return }
      // Nothing leaves it before its gate is on, a read neither: the gate would not see what set out earlier.
      const move = details.resourceType === 'mainFrame'
      if (second.aiGateReady && !(move && second.movedEarly)) { decide(second, details, callback); return }
      refuse(created, hostForLog(details.url), isReadMethod(details.method) ? 'ai-unchecked-window' : 'ai-unchecked-write')
      if (move) {
        second.movedEarly = false
        second.moveStopped(details.method, details.url)
      }
      callback({ cancel: true })
    })
    const over = (details: { id: number }) => { questions.delete(details.id); created.sending.delete(details.id); created.files?.answered(details.id) }
    ses.webRequest.onCompleted(over)
    ses.webRequest.onErrorOccurred(over)
    // The one response header hook: no reporting endpoints, no DNS prefetch of a page's links.
    ses.webRequest.onHeadersReceived((details, callback) => {
      callback({ responseHeaders: browserResponseHeaders(details.responseHeaders ?? {}, details.resourceType) })
    })
    // The one yes to a download: a file a press of a run's AI brought, while the gate holds the window (receive-file.ts).
    const received = (item: ArrivingFile, contents: WebContents | undefined): boolean => {
      const { files, site: operated, second } = created
      if (!files || !operated || !contents || created.mode !== 'ai' || !created.aiGateReady) return false
      try {
        // Only from a window whose own gate holds it, the site's second one too.
        const window = contents.id
        if (window !== created.contentsId && !(second?.contentsId === window && second.aiGateReady)) return false
        return files.take(item, { window, origin: `https://${operated.host}`, onSite: url => navigationAllowed(operated, url, true) })
      } catch {
        return false
      }
    }
    ses.on('will-download', (event, item, contents) => {
      if (!received(item, contents)) {
        event.preventDefault()
        refuse(created, hostForLog(item.getURL()), 'download')
      }
      if (created.second && created.second.contentsId === contents?.id) created.second.fileCame()
    })
    // Set after the app's own `guardEverySession` handler (session-created): these replace it.
    ses.setPermissionRequestHandler((_contents, permission, callback) => {
      refuse(created, 'permission', permission)
      callback(false)
    })
    ses.setPermissionCheckHandler(() => false)
    ses.setDevicePermissionHandler(() => false)
    return { ses, state }
  }

  const wipeSession = async (ses: Session) => {
    await ses.closeAllConnections().catch(() => {})
    await ses.clearStorageData().catch(() => {})
    await ses.clearCache().catch(() => {})
  }

  /**
   * A page-less session of a window (its read or write session): its one request hook is set per
   * request (Electron keeps the last listener; the lane runs one request at a time), the site's proxy
   * rule, every permission refused, the window's cookies for exactly the request's address copied in.
   */
  function pageless(partition: string, windowSession: Session, state: SessionState, label: string): PagelessSession {
    const ses = session.fromPartition(partition)
    return {
      wipe: () => wipeSession(ses),
      async guard(allow: (request: BrowserSessionRequest) => boolean) {
        ses.webRequest.onBeforeRequest((details, callback) => {
          let ok = false
          // Whatever the asker allows, never outside the site and its limit.
          try { ok = !!state.site && navigationAllowed(state.site, details.url, true) && allow({ method: details.method, url: details.url, body: uploadBody(details.uploadData) }) === true } catch { ok = false }
          if (!ok) refuse(state, hostForLog(details.url), label)
          callback({ cancel: !ok })
        })
        ses.setPermissionRequestHandler((_c, _p, callback) => callback(false))
        ses.setPermissionCheckHandler(() => false)
        if (!state.site) throw new Error('window closed')
        await routeOnly(ses, state.site)
      },
      async copyCookies(url: string) {
        const host = new URL(url).hostname
        for (const c of await windowSession.cookies.get({ url })) {
          await ses.cookies.set({
            url: `https://${host}${c.path ?? '/'}`, name: c.name, value: c.value, path: c.path,
            ...(c.hostOnly ? {} : { domain: c.domain }), secure: c.secure, httpOnly: c.httpOnly,
            ...(c.expirationDate ? { expirationDate: c.expirationDate } : {}), sameSite: c.sameSite,
          })
        }
      },
      send: (request, signal, beforeSend) => sendOnce(ses, request, signal, beforeSend),
    }
  }

  /** `opens`: whether the site's own window may open now, and how (absent, or null: refused). */
  function guardContents(contents: WebContents, state: SessionState, signIn: SignInHooks, opens?: (details: Electron.HandlerDetails) => Electron.WindowOpenHandlerResponse | 'kept' | null) {
    // The mode at the moment of the navigation: a login helper's frame and a sign-in page only in `human` mode.
    const allowed = (url: string, mainFrame: boolean) => {
      const ok = windowNavigationAllowed(state, url, mainFrame)
      if (ok && mainFrame) signIn.mainTarget = url
      // Before the request leaves: a recording never observes a sign-in page (what is typed there), nor any other site's.
      if (ok && (onSignInHost(state.signIns, url) || (mainFrame && offSite(state, url)))) signIn.reached()
      return ok
    }
    // WebRTC never sends UDP itself; its TCP goes through the session's proxy (refused off the site).
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    contents.setWindowOpenHandler(details => {
      const opened = opens?.(details)
      if (opened && opened !== 'kept') return opened
      // A form's send into a new window is no download. One kept for another site's read is that read's alone.
      if (opened !== 'kept' && !details.postBody) askedElsewhere(state, contents, details.url, referredBySite(state, details.referrer?.url))
      refuse(state, hostForLog(details.url), 'popup')
      return { action: 'deny' }
    })
    // Every frame's navigation, the main frame's included (it also covers what `will-navigate` sees).
    contents.on('will-frame-navigate', event => {
      if (allowed(event.url, event.isMainFrame)) return
      event.preventDefault()
      if (event.isMainFrame) askedElsewhere(state, contents, event.url, byTheSite(state, event.initiator))
      refuse(state, hostForLog(event.url), event.isMainFrame ? 'navigation' : 'frame-navigation')
      // A move to another site refused (also one tried without https): the person is told, rather than left on a page that
      // does nothing, or on an empty one.
      if (!event.isMainFrame || state.mode !== 'human') return
      // http counts as another site too; an address for the computer's own apps (mailto: and so on) is left unsaid.
      if (offSite(state, event.url.replace(/^http:/i, 'https:'))) signIn.refused(refusedMoveWords(state, event.url))
    })
    contents.on('will-redirect', event => {
      if (allowed(event.url, event.isMainFrame)) return
      event.preventDefault()
      if (event.isMainFrame) askedElsewhere(state, contents, event.url, byTheSite(state, event.initiator))
      refuse(state, hostForLog(event.url), 'redirect')
      if (event.isMainFrame) signIn.refusedTarget = event.url
      // The site (or a sign-in page) sent the window elsewhere — often a login screen not written yet: said, not a blank page.
      if (event.isMainFrame && state.mode === 'human') signIn.refused(refusedMoveWords(state, event.url))
    })
    // A page may write any address of its host in the bar without a request (the History API). While the AI operates, one
    // outside the site's limit ends the window: nothing it shows is taken for a page of the limit.
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame || state.mode !== 'ai' || !state.site?.within || navigationAllowed(state.site, url, true)) return
      refuse(state, hostForLog(url), 'outside-limit')
      contents.close()
    })
    // No bypass of a certificate the system does not trust.
    contents.on('certificate-error', (event, url, _error, _certificate, callback) => {
      event.preventDefault()
      callback(false)
      refuse(state, hostForLog(url), 'certificate')
    })
    // Never a client certificate of this computer.
    contents.on('select-client-certificate', (event, url, _list, callback) => {
      event.preventDefault()
      // No certificate = the request goes on without one (the app-level event types it optional).
      ;(callback as (certificate?: unknown) => void)()
      refuse(state, hostForLog(url), 'client-certificate')
    })
    contents.on('input-event', (_event, input) => state.files?.input(contents.id, input.type))
    // HTTP authentication prompts and webviews are not offered.
    contents.on('login', (event, _details, _authInfo, callback) => { event.preventDefault(); callback() })
    contents.on('will-attach-webview', event => event.preventDefault())
  }

  /** The size is the site's to ask for; nothing else of a window is (its place, on top of others, full screen). */
  function sizeOnly(made: Electron.BrowserWindowConstructorOptions): Electron.BrowserWindowConstructorOptions {
    const asked = { ...made }
    for (const key of Object.keys(asked)) if (!['webContents', 'width', 'height', 'webPreferences'].includes(key)) delete asked[key as keyof typeof asked]
    return asked
  }

  /**
   * A window the site's page opens while the person browses (a login or a statement on another host): the same session
   * and so the same rules for every request and move; no gate and nothing of the AI's — it is closed before the AI has
   * the window (`closePersons`). Its title says where it is. It opens no window of its own.
   */
  function openForPerson(ses: Session, state: SessionState, url: string, open: Set<BrowserWindow>, show: boolean): Electron.WindowOpenHandlerResponse {
    return {
      action: 'allow',
      overrideBrowserWindowOptions: { webPreferences: sitePreferences(ses) },
      createWindow: made => {
        const titled = (at: string) => `${BROWSER_WORDS.addressNow}${new URL(at).host}`
        const win = new BrowserWindow({ ...sizeOnly(made), show, title: titled(url) })
        const contents = win.webContents
        open.add(win)
        win.on('closed', () => { open.delete(win) })
        win.on('page-title-updated', event => event.preventDefault())
        contents.on('did-navigate', (_event, at) => { if (!win.isDestroyed()) win.setTitle(titled(at)) })
        guardContents(contents, state, { reached() {}, refused() {}, mainTarget: null, refusedTarget: null })
        return contents
      },
    }
  }

  /** The site's own second window: everything the first one's state says, but its own page and gate; its opener hears of it once its guards are on. */
  function openBeside(ses: Session, state: SessionState, may: SecondWindow): Electron.WindowOpenHandlerResponse {
    return {
      action: 'allow',
      overrideBrowserWindowOptions: { webPreferences: sitePreferences(ses) },
      createWindow: made => {
        // The size is the site's to ask for; nothing else of a window is (its place, on top of others, full screen).
        const win = new BrowserWindow({ ...sizeOnly(made), show: false, title: may.title })
        const contents = win.webContents
        // Without the first window's gate it reaches nowhere.
        const own: SecondWindowState = Object.create(state, {
          site: { get: () => (state.mode === 'ai' && state.aiGateReady ? state.site : null) },
          mode: { value: 'ai', writable: true }, aiGateReady: { value: false, writable: true }, contentsId: { value: contents.id },
          movedEarly: { value: false, writable: true }, moveStopped: { value: () => {}, writable: true }, fileCame: { value: () => {}, writable: true },
        }) as SecondWindowState
        guardContents(contents, own, { reached() {}, refused() {}, mainTarget: null, refusedTarget: null })
        contents.on('will-frame-navigate', event => {
          if (!own.aiGateReady && event.isMainFrame && !event.defaultPrevented) own.movedEarly = true
        })
        state.files?.opened(contents.id)
        may.opened(win, own)
        return contents
      },
    }
  }

  /**
   * The view ACB's own layer over a site's page is drawn in while the AI has it (browser-window-watch.ts): no preload, its own memory session, nothing of the site's.
   * Painted wherever the window is, as the page under it (`sitePreferences`): it is mostly made in a window that lies behind the others.
   */
  const cover = () => new WebContentsView({ webPreferences: { partition: 'acb-watch-layer', sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })

  function site(partition: string): SiteGuards {
    const { ses, state } = guarded(partition)
    const readKey = browserReadPartition(partition)
    const writeKey = browserWritePartition(partition)
    const reads = pageless(readKey, ses, state, 'read-session')
    const writes = pageless(writeKey, ses, state, 'ai-write-session')
    /** The windows open for the person alone (`openForPerson`), one at a time. */
    const persons = new Set<BrowserWindow>()
    const closePersons = () => { for (const win of [...persons]) if (!win.isDestroyed()) win.destroy() }
    return {
      state,
      window(options, signIn, beside, shown) {
        const win = new BrowserWindow({ ...options, webPreferences: sitePreferences(ses) })
        gateIsOn(state, false)
        state.contentsId = win.webContents.id
        win.on('closed', closePersons)
        guardContents(win.webContents, state, signIn, details => {
          const may = beside(details)
          if (may === 'kept') return may
          if (may) return openBeside(ses, state, may)
          if (!personBrowses(state) || persons.size > 0 || !windowNavigationAllowed(state, details.url, true)) return null
          return openForPerson(ses, state, details.url, persons, shown)
        })
        return win
      },
      shut(contentsId, first) {
        if (state.contentsId !== contentsId) return false
        first()
        closePersons()
        state.hold?.end()
        state.site = null
        state.mode = 'human'
        gateIsOn(state, false)
        state.contentsId = null
        return true
      },
      route: hosts => routeOnly(ses, hosts, state),
      async matchMode(contentsId, mode) {
        if (state.contentsId !== contentsId || !state.site) return
        if (mode === 'ai') closePersons()
        await routeOnly(ses, state.site, state)
        if (mode === 'ai') { await ses.closeAllConnections(); await cutPublic(state) }
      },
      routeNowhere: async () => { await routeNowhere(ses); await cutPublic(state) },
      carryLogin: (from, host) => carryLogin(from, ses, host),
      forgetWorker: () => ses.clearStorageData({ storages: ['serviceworkers'] }),
      read: (request, allow, signal, stillOpen) => throughSession(lanes, readKey, reads, request, allow, signal, stillOpen),
      write: (request, allow, steps, stillOpen) => writeThroughSession(lanes, writeKey, writes, request, allow, steps, stillOpen),
    }
  }

  return {
    site,
    cover,
    refuse,
    flush,
    /** The login of that partition, gone: cookies, storage, caches and workers. */
    async clear(partition: string) {
      const { ses } = guarded(partition)
      await ses.clearStorageData()
      await ses.clearCache()
      await ses.clearAuthCache()
      await ses.clearData()
      // Its page-less sessions are empty between requests; cleared again after the one running, if any.
      for (const name of [browserReadPartition(partition), browserWritePartition(partition)]) {
        await lanes.run(name, () => wipeSession(session.fromPartition(name)))
      }
    },
  }
}
