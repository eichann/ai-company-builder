// The in-app browser window of 「ブラウザ操作」 (agent-browser.md "The app's window"). Shell layer:
// with main.ts, preload.ts, electron-adapter.ts and voice-input.ts, the only code that imports
// Electron. Kept apart from electron-adapter.ts because it is one security surface of its own,
// tested in a real Electron (tests/browser-window-electron.test.ts loads exactly this file).
//
// A window shows one admin-approved site, in an in-memory session of its own, with nothing of the
// app in reach: no preload, no IPC, sandboxed. Its session has ONE request hook and ONE response
// header hook (Electron keeps only the last listener of each, so they are installed here and
// nowhere else) and a proxy that sends every connection not to the site's hosts to a local
// refusing proxy (what the request hook cannot see: preconnect, reporting, WebRTC's TCP). Popups,
// downloads, permissions, client certificates, navigations off the operated host and certificate
// errors are refused, and nothing is handed to the system browser or another app. In `ai` mode
// every request of the page is paused through DevTools Fetch: a write goes out only when the
// injected decider says yes (a run's never does), a read of the operated host only when the run's
// read rule says so. Main's own requests (a run's, the preview's) never go through the page nor this
// session: page-less sessions of their own, the read session and the write session, one request at
// a time each with the window's login (features/browser/read-session.ts; agent-browser.md "The
// operator and the preview"); in `ai` mode the window's session refuses every request from outside
// its page. A site's declared login helpers (a CAPTCHA) work only in `human` mode: entering `ai` mode
// shuts them (the request rule, the frames' navigation and the proxy) and refuses to start while a
// frame of another origin is still in the page (agent-browser.md "Login helpers"). A site's sign-in providers (「ログインの
// 時に移る先」: the company account screens its login moves to) likewise only in `human` mode, the main page included: a
// recording is discarded before the window reaches one (what is typed there is never observed), an AI run does not start
// while the window is on one or moving there, and a move the window refuses from one is told to the person.
// The window's DevTools connection has one holder at a time (`createPageDebugger`): the `ai`-mode gate, or a recording
// the person makes (agent-browser.md "Recording": observe only, the person's requests go out as in `human` mode).
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { BrowserWindow, dialog, nativeImage, net as electronNet, screen, session, type Session, type WebContents, type WebFrameMain } from 'electron'
import { SITE_WINDOW_MIN, SITE_WINDOW_SIZE, siteWindowPlace, type Rect } from './browser-window-place'
import { windowShowing, type WindowShowing } from './browser-window-show'
import { HELD_WINDOW_TITLES } from '../shared/browser-show/example-card'
import { HELD_WINDOW_LOGIN_SCRIPT, heldWindow, type HeldQuestion, type SendHold } from './browser-send-hold'
import { normalizeBrowserHost, type BrowserSiteSetting } from '../../shared/core/browser-operation'
import type { BrowserSignInProvider } from '../../shared/core/browser-sign-ins'
import { exploreAddressProblem, type BrowserLoginHelper } from '../../shared/core/plugin-browser-declaration'
import {
  BROWSER_WORDS, blockedLoadOf, browserProxyScript, createBlockedCollector, browserReadPartition, browserWritePartition, browserResponseHeaders, createRefusalTally, decideAiRead, decideAiWrite, decideWindowRequest,
  foreignFrameCount, frameSeenByPageGate, hostForLog, isReadMethod, onSignInHost, proxyHelperHosts, proxyLetsSockets, navigationAllowed, windowNavigationAllowed,
  type BrowserReadDecider, type BrowserWindowMode, type BrowserWindowState, type BrowserWriteAttempt, type BrowserWriteDecider,
} from '../shared/browser-operation'
import type { BrowserGateDecision, BrowserPreviewSurface, BrowserRunSurface, BrowserSessionRequest } from '../shared/browser-runner'
import type { BrowserShell, BrowserWindowHandle, BrowserWindowSpec } from './features/browser/controller'
import type { LookPage } from '../shared/browser-look'
import {
  BROWSER_RECORDING_BINDING, BROWSER_RECORDING_SCRIPT, BROWSER_RECORDING_WINDOW_TITLE, BROWSER_RECORDING_WORLD, createPageDebuggerOwner,
  type BrowserRecordingObservation, type BrowserRecordingObserver, type BrowserRecordSurface,
} from '../shared/browser-recorder'
import {
  browserStoppedWord, type BrowserStoppedWord,
  browserAccountMarkerScript, browserDialog, readBrowserAim, readBrowserFileField, joinFieldHeadings, readBrowserFieldHeadings, type BrowserFieldHeading, readBrowserPageSnapshot, readBrowserPressed, readBrowserPressPoint, readBrowserScrolled, readBrowserState, readBrowserDateKind, dateFieldValue, readBrowserTypedValue, sameDomainPath, typedResult, BROWSER_ACT_LIMITS, BROWSER_BROWSE_LIMITS,
  type BrowserActDialog, type BrowserActResult, type BrowserAim, type BrowserAimRefusal, type BrowserBrowseAction, type BrowserBrowseSurface,
  type BrowserKey,
} from '../shared/browser-browse'
import {
  BROWSE_CLICKED_SCRIPT, BROWSE_SCROLLED_SCRIPT, BROWSE_TYPED_VALUE_SCRIPT, BROWSER_BROWSE_WORLD, BROWSER_FIELD_HEADINGS_SCRIPT, BROWSER_NO_PRINT_SCRIPT, BROWSER_PRINT_SIGN, BROWSER_SNAPSHOT_SCRIPT, browseAimScript, browseFileFieldScript, browseFileHeldScript, browseFocusScript, browseHasWordsScript, browsePointScript, browseScrollScript, browseSelectScript, browseStateScript, browsePutDateScript, BROWSE_DATE_KIND_SCRIPT,
} from '../shared/browser-browse-script'
import { drawScreenMarks, screenMarks } from '../shared/browser-screen-marks'
import { settlePage } from './features/browser/page-settle'
import { BrowserNotSentError, createSessionLanes, exactRead, throughSession, writeThroughSession, type PagelessSession, type SessionAnswer, type SessionRequest } from './features/browser/read-session'
import { BROWSER_POINT_SCRIPT, browserPointMarkScript, readBrowserPageWords, readMarkedShown } from '../shared/browser-point'
import { workWindowSend, type BrowserWorkHooks, type HeldBody, type HeldPageWriteAnswer, type HeldWritePage } from '../shared/browser-frame-writes'
import { builtBodySendable, heldPartsOf, type HeldPart } from '../shared/browser-attach'
import type { BrowserWriteOutcome, BrowserWriteSteps } from '../shared/browser-runner'
import { appLog } from './app-log'
import { isStandIn } from './features/browser/attach-files'
import type { BrowserBlockedLoad } from '../../shared/core/browser-blocked-hosts'

/** Electron's names for the operator's keys. */
const KEY_CODES: Readonly<Record<BrowserKey, string>> = { Enter: 'Return', Escape: 'Escape', Tab: 'Tab', ArrowDown: 'Down', ArrowUp: 'Up', ArrowLeft: 'Left', ArrowRight: 'Right' }

/** What `ai` mode needs: the approved step's decider (none = no write) and the emergency stop. */
export interface BrowserAiGate {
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
   * Told of each dialog before it is answered (its kind and text as the page wrote them), so the operator hears of it ("What
   * a press did"), and the page (`on`) whose dialog it is. True: OK — taken for a `confirm` only; anything else dismisses it.
   * An OK permits no write: the page's writes are held as ever.
   */
  onDialog?: (kind: unknown, message: unknown, on: WebContents) => boolean
  /** A read of the operated host after an OK, asked last: false refuses it (`BrowserBrowseSurface.enter` says when). */
  readAfterOk?: BrowserReadDecider
  /** Told of each write the page makes (held or refused), so a press whose click was not told says whether the page wrote. */
  onPageWrite?: () => void
  /**
   * A write run (step ⑤b; agent-browser.md "Writes within frames, in the app"): every write the page makes is held — never
   * continued — and handed to `hooks.holdWrite` with `send`, the window's one way to send exactly that request once through
   * its write session. The page then gets the site's answer (without `Set-Cookie`) or a failure. `page`: the page that made it.
   */
  hold?: { hooks: BrowserWorkHooks; page?(contents: WebContents): HeldWritePage; send(request: SessionRequest, steps: BrowserWriteSteps): Promise<BrowserWriteOutcome> }
}

/** What a page loads to draw itself (DevTools' resource types): the only reads of the site that pass between an OK and its write. */
const PAGE_PART_TYPES = new Set(['Stylesheet', 'Script', 'Image', 'Font', 'Media'])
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

export interface BrowserShellWindow extends BrowserWindowHandle {
  readonly webContents: WebContents
  /** `human` (default) or `ai` with its gate; the gate attaches after the first page load. */
  setMode(mode: BrowserWindowMode, gate?: BrowserAiGate): Promise<void>
  run: BrowserRunSurface
  preview: BrowserPreviewSurface
  record: BrowserRecordSurface
  browse: BrowserBrowseSurface
}

const RUN_REQUEST_MS = 30_000
const RUN_ANSWER_MAX = 5 * 1024 * 1024
/** A recording reads an answer's JSON key shape only up to this size, and a request body's field names up to the next. */
const RECORDING_ANSWER_MAX = 1024 * 1024
const RECORDING_BODY_MAX = 64 * 1024
/** How long a recording waits for the window's first page before it gives up (and is discarded). */
const RECORDING_START_MS = 20_000
/** The empty page `openAfresh` goes through. */
const EMPTY_PAGE = 'about:blank'
/** A held window's one send made on purpose: how long it may take to fail. */
const HELD_SAMPLE_MS = 5_000
/** The page is asked whether a press is still on its way at most this long (one waiting for its own send answers nothing). */
const HELD_HEARD_MS = 500
/** A page that draws its login a moment after it loaded is still seen as one. */
const HELD_LOGIN_LOOK_MS = 1_000
const HELD_LOGIN_WORLD = 1_207
/** Said when the site's page could not be opened again and its window was closed. */
const PAGE_NOT_REOPENED = 'サイトのページを開き直せなかったため、サイトの窓を閉じました。もう一度開いて、ページを確かめてください。'
/** Said before it when the site was sending the window to its sign-in page. */
const SITE_ASKED_LOGIN = 'サイトへのログインが要りました。'
/** The site's own window opens within this long after a real press (Chromium's own span for one press), and its gate is on within the next. */
const SECOND_WINDOW_PRESS_MS = 5_000
const SECOND_WINDOW_GATE_MS = 10_000
/** How long a run waits for the first page of a window it opened again (then it goes on, and the run's own checks decide). */
const RUN_WINDOW_LOAD_MS = 20_000

/**
 * One request through a session, its answer or a rejection (no answer). A redirect is an answer: its
 * status is returned and it is not followed (a redirect after a save points back at a page; reading
 * it is the runner's own, declared read). With `beforeSend` (a run's write, 6b-2c), it is asked
 * synchronously right before `request.end` — no await between them —: false, a throw, or anything
 * failing before the request is ended rejects with `BrowserNotSentError` (the request never left);
 * every failure after `request.end` is an ordinary rejection (it may have left).
 */
/** The answer's headers as pairs, `Set-Cookie` left out (what the site sets is never handed back to a page or a window). */
function answerHeaders(headers: Record<string, string | string[]>): Array<[string, string]> {
  const out: Array<[string, string]> = []
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === 'set-cookie' || name.toLowerCase() === 'set-cookie2') continue
    for (const v of Array.isArray(value) ? value : [value]) out.push([name, v])
  }
  return out
}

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
  return text.length <= RECORDING_BODY_MAX ? text.toString('utf8') : undefined
}

interface SessionState extends BrowserWindowState {
  /** The webContents of the window showing this session now (null: none). */
  contentsId: number | null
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
}
/** The state of a window the site opened (`openSecond`). */
interface SecondWindowState extends SessionState {
  /** A move of it began before its gate was on, and its request has not come yet. */
  movedEarly: boolean
  /** The request of such a move, stopped. */
  moveStopped(method: string, url: string): void
}

const REFUSAL_LOG_MS = 10_000
/** A refused move is told to the person at most once in this long (a page retrying does not pile up notices). */
const SIGN_IN_NOTICE_MS = 10_000

/** An https page of a host other than the window's site (an error page or an empty document is not). */
function offSite(state: Pick<BrowserWindowState, 'site'>, url: string): boolean {
  if (!state.site) return false
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && normalizeBrowserHost(u.hostname) !== state.site.host
  } catch {
    return false
  }
}

/** What the window's guards tell about sign-in pages (set by `open`, which owns the recording and the notices). */
interface SignInHooks {
  /** The main frame is going to a sign-in page (allowed): a recording is discarded now. */
  reached(): void
  /** A move of the main frame was refused while the person operates: tell them (words of `BROWSER_WORDS`). */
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

/** Where the window opens, from ACB's own window — also while another app is in front (none: the system places it). */
function placeBeside(acb: BrowserWindow | null | undefined): Rect | null {
  if (!acb || acb.isDestroyed()) return null
  const app = acb.getBounds()
  const own = screen.getDisplayMatching(app)
  return siteWindowPlace(app, [own, ...screen.getAllDisplays().filter(d => d.id !== own.id)].map(d => d.workArea), screen.getCursorScreenPoint())
}

export function createBrowserWindowShell(options: {
  log?: Pick<Console, 'warn'>
  show?: boolean
  /** ACB's own window, which a site's window opens beside. */
  appWindow?: () => BrowserWindow | null
  /** Tells the person without taking the front (a notification): what a window has to say while they are not in it. */
  notify?: (title: string, words: string) => void
  /** Asks the person, over a held window, whether one stopped send goes (true). Absent: every one is stopped. */
  askSend?: (win: BrowserWindow, about: HeldQuestion, signal: AbortSignal) => Promise<boolean>
  /** Login helpers for a site that does not carry its own (`BrowserWindowSite.loginHelpers`); none = none. */
  loginHelpers?: (host: string) => readonly BrowserLoginHelper[]
  /**
   * main's own folder for a write run's stand-ins (attach-files.ts): the only files the window ever puts into a page, each
   * checked to be one (`isStandIn`). Absent: nothing is attached.
   */
  standInRoot?: () => string
} = {}): BrowserShell & { open(spec: BrowserWindowSpec): BrowserShellWindow } {
  const log = options.log ?? appLog
  // A domain's login helpers come with its site (the controller composes them: the company's 「詳しい設定」, else the
  // bundled fallback; agent-browser.md "A domain's parts and login helpers"); `loginHelpers` only for a site without.
  const helpersOf = (site: BrowserSiteSetting & { loginHelpers?: readonly BrowserLoginHelper[] }) => site.loginHelpers ?? options.loginHelpers?.(site.host) ?? []
  // A domain's sign-in providers come with its site too (the controller composes them from the company's setting).
  const signInsOf = (site: BrowserSiteSetting & { signIns?: readonly BrowserSignInProvider[] }) => site.signIns ?? []
  const states = new Map<string, SessionState>()
  let refusingProxy: Promise<number> | null = null
  /** One lane per page-less session name, for the whole app run (a reopened window's too). */
  const lanes = createSessionLanes()
  /** Said over the window the person is in; otherwise (the AI has it, or they work elsewhere) without taking the front. */
  const tell = (win: BrowserWindow, words: string) => {
    if (win.isDestroyed() || !win.isFocused()) { options.notify?.(BROWSER_WORDS.section, words); return }
    void dialog.showMessageBox(win, { type: 'info', message: words, buttons: [BROWSER_WORDS.closeNotice] }).catch(() => { /* closed */ })
  }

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

  /**
   * Points the session's proxy at the site's hosts (DIRECT) and the refusing proxy (the rest). The
   * window's own session (`state` given) also sends its login helpers and the connections kept open DIRECT, in
   * `human` mode only, as the mode is when the script is made (after the wait for the port); a page-less session never.
   */
  async function routeOnly(ses: Session, site: BrowserSiteSetting, state?: SessionState) {
    refusingProxy ??= startRefusingProxy()
    const port = await refusingProxy
    const script = browserProxyScript(site, port, state ? proxyHelperHosts(state) : [], state ? proxyLetsSockets(state) : false)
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

  /** The partition's session with its guards, installed once per session (also one only cleared). */
  function guarded(partition: string): { ses: Session; state: SessionState } {
    const ses = session.fromPartition(partition)
    let state = states.get(partition)
    if (state) return { ses, state }
    const created: SessionState = {
      site: null, mode: 'human', aiGateReady: false, helpers: [], signIns: [], contentsId: null, tally: createRefusalTally(), flushTimer: null,
      blocked: createBlockedCollector(), onBlocked: null, onRefused: null, second: null, hold: null, sockets: true, sending: new Set(),
    }
    states.set(partition, created)
    state = created
    // The one request hook of this session. With no window (site null) it refuses everything:
    // a service worker left running must not reach anywhere.
    /** Writes of a page the AI operates that this session let by for the page's gate to hold. */
    const gatedWrites = new Set<number>()
    const decide = (of: SessionState, details: Electron.OnBeforeRequestListenerDetails, callback: (response: Electron.CallbackResponse) => void) => {
      const request = {
        url: details.url, method: details.method, resourceType: details.resourceType,
        fromWindow: details.webContentsId !== undefined && details.webContentsId === of.contentsId,
        // Only `ai` mode asks it (another frame's request is not the gate's to see then).
        pageFrame: of.mode === 'ai' ? fromPageFrame(of, details.webContents, details.frame) : true,
        body: uploadBody(details.uploadData),
      }
      const decision = decideWindowRequest(of, request)
      if (!decision.allow) {
        // Collected only: the request is refused all the same (nothing is ever allowed from here).
        const found = blockedLoadOf(decision, request)
        if (found) created.blocked.add(found)
        refuse(created, hostForLog(details.url), decision.reason, details.resourceType)
      }
      if (decision.allow && !isReadMethod(details.method)) created.sending.add(details.id)
      if (decision.allow && created.hold?.take({ ...request, body: bodyAroundFiles(details.uploadData) }, goes => callback({ cancel: !goes }))) return
      if (decision.allow && of.mode === 'ai' && !isReadMethod(details.method)) gatedWrites.add(details.id)
      callback({ cancel: !decision.allow })
    }
    // The page's gate holds a write after this session let it by; a page that goes in between (it sends and closes itself)
    // takes its gate along, and Chromium would let the write go out. One that has no page any more stops here.
    ses.webRequest.onBeforeSendHeaders((details, callback) => {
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
      if (move) second.moveStopped(details.method, details.url)
      callback({ cancel: true })
    })
    ses.webRequest.onCompleted(details => { created.sending.delete(details.id) })
    ses.webRequest.onErrorOccurred(details => { created.sending.delete(details.id) })
    // The one response header hook: no reporting endpoints, no DNS prefetch of a page's links.
    ses.webRequest.onHeadersReceived((details, callback) => {
      callback({ responseHeaders: browserResponseHeaders(details.responseHeaders ?? {}, details.resourceType) })
    })
    ses.on('will-download', (event, item) => {
      event.preventDefault()
      refuse(created, hostForLog(item.getURL()), 'download')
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
          try { ok = allow({ method: details.method, url: details.url, body: uploadBody(details.uploadData) }) === true } catch { ok = false }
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
  function guardContents(contents: WebContents, state: SessionState, signIn: SignInHooks, opens?: (details: Electron.HandlerDetails) => Electron.WindowOpenHandlerResponse | null) {
    // The mode at the moment of the navigation: a login helper's frame and a sign-in page only in `human` mode.
    const allowed = (url: string, mainFrame: boolean) => {
      const ok = windowNavigationAllowed(state, url, mainFrame)
      if (ok && mainFrame) signIn.mainTarget = url
      // Before the request leaves: a recording never observes a sign-in page (what is typed there).
      if (ok && onSignInHost(state.signIns, url)) signIn.reached()
      return ok
    }
    // WebRTC never sends UDP itself; its TCP goes through the session's proxy (refused off the site).
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    contents.setWindowOpenHandler(details => {
      const opened = opens?.(details)
      if (opened) return opened
      refuse(state, hostForLog(details.url), 'popup')
      return { action: 'deny' }
    })
    // Every frame's navigation, the main frame's included (it also covers what `will-navigate` sees).
    contents.on('will-frame-navigate', event => {
      if (allowed(event.url, event.isMainFrame)) return
      event.preventDefault()
      refuse(state, hostForLog(event.url), event.isMainFrame ? 'navigation' : 'frame-navigation')
      // Refused while the person logs in on a sign-in page: they are told, rather than left on a page that does nothing.
      if (event.isMainFrame && state.mode === 'human' && onSignInHost(state.signIns, contents.getURL())) signIn.refused(BROWSER_WORDS.signInOff)
    })
    contents.on('will-redirect', event => {
      if (allowed(event.url, event.isMainFrame)) return
      event.preventDefault()
      refuse(state, hostForLog(event.url), 'redirect')
      if (event.isMainFrame) signIn.refusedTarget = event.url
      // The site (or a sign-in page) sent the window elsewhere — often a login screen not written yet: said, not a blank page.
      if (event.isMainFrame && state.mode === 'human') {
        signIn.refused(onSignInHost(state.signIns, contents.getURL()) ? BROWSER_WORDS.signInOff : BROWSER_WORDS.redirectOff)
      }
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
    // HTTP authentication prompts and webviews are not offered.
    contents.on('login', (event, _details, _authInfo, callback) => { event.preventDefault(); callback() })
    contents.on('will-attach-webview', event => event.preventDefault())
  }

  /**
   * The window's ONE DevTools connection (`webContents.debugger`) and who holds it (`createPageDebuggerOwner`): the
   * `ai`-mode write gate (DevTools Fetch interception of every request) or a recording (agent-browser.md "Recording":
   * Network, Page and an isolated world's binding, observe only) — never both. Only this function attaches and detaches;
   * the recording only receives what it observes.
   */
  function createPageDebugger(contents: WebContents, state: SessionState, onRecordingEnded: () => void = () => {}, alive = false) {
    const owner = createPageDebuggerOwner()
    let gate: BrowserAiGate | null = null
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
    const parked = new Map<string, { request: PausedRequest; hold: NonNullable<BrowserAiGate['hold']> }>()
    /** Parked writes whose `Fetch.continueRequest` Chromium has not answered yet (a detach now may let the original go). */
    const parking = new Set<string>()
    /** A parking Chromium refused since the connection was made (the connection may be going: its original may have gone). */
    let parkingFailed = false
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
      if (typeof seen === 'string' && onSignInHost(state.signIns, seen)) { endForSignIn(); return }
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
          contents.debugger.sendCommand('Network.getResponseBody', { requestId: id }).then((answer: { body?: string; base64Encoded?: boolean }) => {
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
        if (owner.holder() === 'ai' && gate?.dismissDialogs) refuse(state, hostForLog(contents.getURL()), 'file-chooser')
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
      // A write run (step ⑤b): the page's write is held, never continued; the run decides, main sends it once or not at all.
      if (state.mode === 'ai' && !isReadMethod(request.method)) { try { gate?.onPageWrite?.() } catch { /* changes nothing */ } }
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
        } catch {
          parking.delete(requestId)
          parked.delete(requestId)
          parkingFailed = true
          try { await contents.debugger.sendCommand('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }) } catch { /* gone */ }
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
      hold: NonNullable<BrowserAiGate['hold']>,
    ) {
      heldIds.add(requestId)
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
      const mayHaveGone = parking.size > 0 || parkingFailed
      const hadWrite = heldIds.size > 0 || parked.size > 0 || mayHaveGone
      // Stopped before the run was handed it: said like any other stop.
      for (const { request } of parked.values()) refuse(state, hostForLog(request.url), 'ai-unchecked-write')
      heldIds.clear()
      parked.clear()
      parking.clear()
      state.aiGateReady = false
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
      parkingFailed = false
      await dbg.sendCommand('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] })
      if (gate?.dismissDialogs) {
        await dbg.sendCommand('Page.enable')
        await dbg.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true })
        await dbg.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: BROWSER_NO_PRINT_SCRIPT, runImmediately: true })
      }
      state.aiGateReady = state.mode === 'ai'
    }
    const setMode = async (mode: BrowserWindowMode, next?: BrowserAiGate) => {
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
      state.aiGateReady = false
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
          await dbg.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: BROWSER_RECORDING_SCRIPT, worldName: BROWSER_RECORDING_WORLD, runImmediately: true })
          await dbg.sendCommand('Network.enable', { maxPostDataSize: RECORDING_BODY_MAX })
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
    /** The same, saying only whether it was done. */
    const command = async (method: string, params: Record<string, unknown>): Promise<boolean> => (await commandAnswer(method, params)) !== null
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
    return { setMode, record, command, commandAnswer, heard, firstLoaded, windowClosed: () => endRecording('closed'), endForSignIn }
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

  return {
    open(spec) {
      const { ses, state } = guarded(spec.partition)
      state.site = spec.site
      state.helpers = helpersOf(spec.site)
      state.signIns = signInsOf(spec.site)
      state.blocked.drain()
      state.onBlocked = spec.onBlocked ?? null
      state.onRefused = null
      state.hold = null
      // A look's window is never the person's: what the site left running (its worker) is refused from its first moment.
      state.mode = spec.look ? 'ai' : 'human'
      state.aiGateReady = false
      const win = new BrowserWindow({
        ...SITE_WINDOW_SIZE,
        minWidth: SITE_WINDOW_MIN.width,
        minHeight: SITE_WINDOW_MIN.height,
        // Only as it opens: from then on it is where the member puts it.
        ...(options.show === false ? {} : placeBeside(options.appWindow?.())),
        title: `${BROWSER_WORDS.section} — ${spec.site.host}`,
        show: false,
        webPreferences: sitePreferences(ses),
      })
      // From its opening on: one made while the person logs in would still be there afterwards.
      state.sockets = !spec.loginFrom
      // What `leftOver` asks: false until each is known.
      let finished = false
      let touched = false
      let onScreen = true
      const touch = () => { touched = true }
      // On a Mac both are told when others' windows cover it wholly, or it comes out again; elsewhere only by hiding or minimizing it.
      win.on('hide', () => { onScreen = false })
      win.on('show', () => { onScreen = true })
      win.on('focus', touch)
      win.on('will-move', touch)
      win.on('will-resize', touch)
      win.on('minimize', touch)
      win.on('restore', touch)
      const showing = windowShowing(win, { openedBy: spec.openedBy, place: () => placeBeside(options.appWindow?.()) })
      const contents = win.webContents
      const contentsId = contents.id
      state.contentsId = contentsId
      let lastNotice = 0
      const signIn: SignInHooks = {
        mainTarget: null,
        refusedTarget: null,
        // Set once the page's debugger exists (just below): a navigation cannot come before.
        reached: () => {},
        refused: words => {
          const now = Date.now()
          if (win.isDestroyed() || now - lastNotice < SIGN_IN_NOTICE_MS) return
          lastNotice = now
          tell(win, words)
        },
      }
      guardContents(contents, state, signIn, details => openSecond(details))
      // The AI's own presses and keys come here as well, while it has the window; it never turns a wheel or uses a trackpad.
      contents.on('input-event', (_event, input) => { if (/^(mouseWheel|gesture|touch)/.test(input.type) || (state.mode === 'human' && /^(mouseDown|rawKeyDown|keyDown|char)$/.test(input.type))) touch() })
      const pageDebugger = createPageDebugger(contents, state, () => { if (!win.isDestroyed()) win.setTitle(`${BROWSER_WORDS.section} — ${spec.site.host}`) })
      signIn.reached = () => pageDebugger.endForSignIn()
      /**
       * The mode, and the proxy to match: entering `ai` the request rule and the frames' navigation
       * refuse the login helpers at once (`state.mode` is set before any await), then the proxy drops
       * them and the session's open connections are closed (a pooled one would keep the old route).
       * Back in `human` they work again.
       */
      const setMode = async (mode: BrowserWindowMode, gate?: BrowserAiGate) => {
        if (mode === 'human') closeSecond()
        await pageDebugger.setMode(mode, gate)
        if (state.contentsId !== contentsId || !state.site) return
        await routeOnly(ses, state.site, state)
        if (mode === 'ai') await ses.closeAllConnections()
      }
      // The run's gate for its own requests (read and write sessions); none outside a run.
      let runGate: ((request: BrowserSessionRequest) => BrowserGateDecision) | null = null
      const readKey = browserReadPartition(spec.partition)
      const writeKey = browserWritePartition(spec.partition)
      const reads = pageless(readKey, ses, state, 'read-session')
      const writes = pageless(writeKey, ses, state, 'ai-write-session')
      const revoke = () => {
        if (state.contentsId !== contentsId) return
        closeSecond()
        state.hold?.end()
        state.site = null
        state.mode = 'human'
        state.aiGateReady = false
        state.contentsId = null
        runGate = null
      }
      const closed = () => state.contentsId !== contentsId || win.isDestroyed() || !state.site
      /**
       * The site's own second window (a page or a picker it opens beside itself): one at a time, only while the operator has
       * the window, only from a real press there (the AI's or the person's), only on the operated host. It shares the login
       * and every guard: judged by a state of its own that is nothing without the first window's gate, no request of it
       * leaves before its own gate is on (`guarded`), and its writes are held for the same run. It opens no other window.
       */
      let second: {
        win: BrowserWindow; showing: WindowShowing; contents: WebContents; debugger: ReturnType<typeof createPageDebugger>
        /** A page of the site has come in it: from then on it is the one the operator is shown. */
        shown: boolean
        /** Its gate is on and its first page has come or failed (it may still be empty, for the site to give it an address later). */
        settled: boolean
      } | null = null
      /** The gate the operator's use holds the window with; null outside of it. */
      let operatorGate: BrowserAiGate | null = null
      /** Whether the operator was told that the second window is what it is shown. */
      let toldSecond = false
      /**
       * What each window's present page called its fields when the operator last looked (no value; memory only, gone with the
       * page): a held write's card needs it once that page is gone or does not answer.
       */
      interface FieldsSeen { headings: ReadonlyMap<string, BrowserFieldHeading> | null }
      const fieldsSeen = new WeakMap<WebContents, FieldsSeen>()
      contents.on('did-navigate', () => fieldsSeen.delete(contents))
      /** The last real press or key in the first window (a page's script makes none). */
      let lastInput = -Infinity
      contents.on('input-event', (_event, input) => { if (input.type === 'mouseDown' || input.type === 'rawKeyDown' || input.type === 'keyDown') lastInput = performance.now() })
      function closeSecond() {
        const s = second
        second = null
        state.second = null
        if (s && !s.win.isDestroyed()) s.win.destroy()
      }
      function openSecond(details: Electron.HandlerDetails): Electron.WindowOpenHandlerResponse | null {
        const gate = operatorGate
        // Never beside a held window (`spec.loginFrom`): one window is what it promises to hold. Nor beside a look's, which presses nothing.
        if (!gate || spec.loginFrom || spec.look || closed() || second?.shown || state.mode !== 'ai' || !state.aiGateReady || performance.now() - lastInput > SECOND_WINDOW_PRESS_MS) return null
        // A form sent into a new window would set out before its gate is on.
        if (details.postBody) return null
        const empty = details.url === '' || details.url === EMPTY_PAGE
        if (!empty && !navigationAllowed(state.site!, details.url, true)) return null
        // One window for one press.
        lastInput = -Infinity
        const webPreferences = sitePreferences(ses)
        return {
          action: 'allow',
          overrideBrowserWindowOptions: { webPreferences },
          createWindow: made => {
            // The size is the site's to ask for; nothing else of a window is (its place, on top of others, full screen).
            const asked: Electron.BrowserWindowConstructorOptions = { ...made }
            for (const key of Object.keys(asked)) if (!['webContents', 'width', 'height', 'webPreferences'].includes(key)) delete asked[key as keyof typeof asked]
            const w = new BrowserWindow({ ...asked, show: false, title: `${BROWSER_WORDS.section} — ${spec.site.host}${BROWSER_WORDS.siteWindowTitle}` })
            const c = w.webContents
            // Everything the first window's state says, but its own page and gate; without the first's gate it reaches nowhere.
            const own: SecondWindowState = Object.create(state, {
              site: { get: () => (state.mode === 'ai' && state.aiGateReady ? state.site : null) },
              mode: { value: 'ai', writable: true }, aiGateReady: { value: false, writable: true }, contentsId: { value: c.id },
              movedEarly: { value: false, writable: true }, moveStopped: { value: moveStopped },
            }) as SecondWindowState
            guardContents(c, own, { reached() {}, refused() {}, mainTarget: null, refusedTarget: null })
            // Its going (a picker that saves and closes) is not the run's: what it holds is still the run's to decide, and its
            // original cannot go. Only one that may have gone out ends the sending, as in the first window.
            const hold = gate.hold && { ...gate.hold, hooks: { ...gate.hold.hooks, detached: (mayHaveGone: boolean) => { if (mayHaveGone) gate.hold?.hooks.detached?.(true) } } }
            // Never two: one still empty gives way.
            closeSecond()
            const page = { win: w, showing: windowShowing(w, { openedBy: 'ai', place: () => null }), contents: c, debugger: createPageDebugger(c, own, undefined, true), shown: false, settled: false }
            second = page
            state.second = own
            // A move that begins before the gate is on is stopped unasked, whenever its request comes (`guarded`), and opened
            // again behind the gate: only a read, known by its method. One that sends cannot be: it closes the window, and the operator hears.
            let waiting: string | null = null
            let gated = false
            let opening = 0
            const openWaiting = async () => {
              const to = waiting
              waiting = null
              const mine = ++opening
              try {
                if (to !== null) await c.loadURL(to, { httpReferrer: details.referrer })
              } catch {
                // The end of the move broken off may be taken for this one's: known once the window stops loading.
                if (!c.isDestroyed() && c.isLoading()) await new Promise<void>(resolve => { c.once('did-stop-loading', () => resolve()); c.once('destroyed', () => resolve()) })
                // Its first page never came (refused, offline): no empty window is left in the operator's way.
                if (second === page && !page.shown && mine === opening) closeSecond()
              }
              page.settled = !own.movedEarly
            }
            function moveStopped(method: string, url: string) {
              own.movedEarly = false
              // Broken off, not failed: an error page would come in the window's place, and the site's hold on it would be gone.
              if (!c.isDestroyed()) c.stop()
              if (!isReadMethod(method)) { setImmediate(() => { if (second === page) closeSecond() }); return }
              waiting = url
              if (gated) void openWaiting()
            }
            c.on('did-navigate', (_event, url) => { fieldsSeen.delete(c); if (url !== '' && url !== EMPTY_PAGE) page.shown = true })
            c.on('will-frame-navigate', event => {
              if (!own.aiGateReady && event.isMainFrame && !event.defaultPrevented) own.movedEarly = true
            })
            const ready = Promise.race([
              page.debugger.setMode('ai', { ...gate, ...(hold ? { hold } : {}) }).then(() => own.aiGateReady, () => false),
              new Promise<boolean>(resolve => { setTimeout(() => resolve(false), SECOND_WINDOW_GATE_MS) }),
            ])
            void ready.then(async ok => {
              if (second !== page) return
              // The operator's use may have ended between the site's asking and here.
              if (!ok || operatorGate !== gate) { closeSecond(); return }
              gated = true
              await openWaiting()
            })
            c.on('will-prevent-unload', event => event.preventDefault())
            // The person's wheel there is theirs as much as on the first (as above).
            c.on('input-event', (_event, input) => { if (/^(mouseWheel|gesture|touch)/.test(input.type)) touch() })
            w.on('page-title-updated', event => event.preventDefault())
            w.on('closed', () => { if (second === page) { second = null; state.second = null } })
            // The AI's, whoever opened the first: behind every app's windows and without the keyboard. Out of sight when the shell's windows are.
            if (options.show !== false) page.showing.first()
            return c
          },
        }
      }
      /** No frame but ones the page's write gate sees (`foreignFrameCount`); a closed window or a failed look: not clean. */
      const pageClean = (): boolean => {
        try {
          if (closed() || contents.isDestroyed()) return false
          return [contents, ...(second ? [second.contents] : [])].every(c => {
            const main = c.mainFrame
            const subframes = main.framesInSubtree.filter(f => f !== main).map(f => ({ origin: f.origin, processId: f.processId }))
            return foreignFrameCount(state.site!, main.processId, subframes) === 0
          })
        } catch {
          return false
        }
      }
      /**
       * Off the site: the main page on (or moving to) an https page of another host — a sign-in page, also one the admin
       * has since removed —, or a frame of the page on a sign-in page. Never the AI's nor a recording's to see.
       */
      const signingIn = (): boolean => {
        if (closed() || contents.isDestroyed()) return false
        if (offSite(state, contents.getURL())) return true
        if (contents.isLoading() && signIn.mainTarget !== null && offSite(state, signIn.mainTarget)) return true
        try {
          const main = contents.mainFrame
          return main.framesInSubtree.some(f => f !== main && onSignInHost(state.signIns, f.url))
        } catch {
          return true
        }
      }
      /**
       * Before the AI gets the window: a move off the site in progress settles first (at most `settleMs`), then the window
       * must not be off the site. The mode is set right after, with no wait between: a move the person starts then is the
       * `ai` rule's (refused).
       */
      const offSignIn = async (): Promise<boolean> => {
        const until = Date.now() + BROWSER_BROWSE_LIMITS.settleMs
        while (!closed() && signingIn() && contents.isLoading() && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 100))
        return !closed() && !signingIn()
      }
      /** Entered `ai` mode but a move that was already on its way reached a sign-in page: back to the person. */
      const leftForSignIn = async (): Promise<boolean> => {
        if (!signingIn()) return false
        await setMode('human')
        return true
      }
      const run: BrowserRunSurface = {
        async enterAi(hooks) {
          if (closed()) return false
          if (!(await offSignIn())) return false
          // The run's gate on its own requests (through the read and write sessions), then the page's gate.
          runGate = hooks.sessionRequest
          await setMode('ai', { decide: () => false, decideRead: hooks.pageRead, stopped: hooks.stopped })
          if (await leftForSignIn()) { runGate = null; return false }
          // Frames the gate does not see are the runner's to ask (`pageClean`, at every check up to the send).
          return !closed() && state.mode === 'ai' && state.aiGateReady
        },
        pageClean,
        signingIn,
        async leaveAi() {
          runGate = null
          if (state.contentsId === contentsId) await setMode('human')
        },
        // Never through the page nor the window's session: no script of the page sees, changes or answers it.
        async request({ method, path }) {
          if (closed() || !path.startsWith('/')) throw new Error('window closed')
          const gate = runGate
          if (!gate) throw new Error('no run')
          if (!isReadMethod(method)) throw new Error('a write goes through write()')
          const url = `https://${state.site!.host}${path}`
          // This window's own run only: the session's window is still this one and in `ai` mode.
          const asks = (r: BrowserSessionRequest) => state.contentsId === contentsId && state.mode === 'ai' && r.url === url && gate(r).allow
          // A read through the read session (page-less: a worker of the page cannot ask the same path
          // and have its answer taken for main's, design memo §33 2-4).
          return throughSession(lanes, readKey, reads, { method, url }, asks, undefined, () => !closed())
        },
        async write({ method, path, contentType, body }, steps) {
          const gate = runGate
          if (closed() || !path.startsWith('/') || !gate || isReadMethod(method)) return { sent: false, stage: 'prepare' }
          const url = `https://${state.site!.host}${path}`
          const asks = (r: BrowserSessionRequest) => state.contentsId === contentsId && state.mode === 'ai' && r.url === url && gate(r).allow
          // A write goes on a connection of its own (agent-browser.md "The runner"): Chromium resends a
          // request whose reused keep-alive connection dropped before the answer — below the request
          // hook, so the gate's "once" never sees it (verified on Electron 45: one lost answer reached
          // the site 12 times). The window's write session (one per window session, in memory: it does
          // not pile up) has its connections closed and its storage cleared before and after each
          // write, so it never holds an idle connection to reuse; it carries the window's login (the
          // cookies for the write's own address, path-scoped ones included), the site's proxy rule and
          // ONE request hook, the run's gate (Electron keeps the last one: replaced each write). What
          // the site sets in its answer (Set-Cookie) is not carried back to the window (decision: the
          // runner re-reads with the window's own login; a rotated cookie stays the window's). The
          // session is prepared first; then `steps.ready` (the permit), then `steps.beforeSend`
          // synchronously right before the request leaves (6b-2c, `sendOnce`).
          return writeThroughSession(lanes, writeKey, writes, { method, url, contentType, body }, asks, steps, () => !closed())
        },
        closed,
      }
      // The preview reads through the read session only: the window keeps its mode, page and the
      // member's typing (design memo §33 2-4); only exactly that address, GET.
      const preview: BrowserPreviewSurface = {
        async read(address, signal) {
          // A fixed path, and a query only of plain `name=value` pairs: no fragment, `..`, `//` or
          // percent-encoding (the preview builds the address from the declaration, `explorePath`).
          // Never while the person records (the AI reads nothing then: agent-browser.md "Recording").
          if (closed() || pageDebugger.record.active() || exploreAddressProblem(address)) throw new Error('window closed')
          const url = `https://${state.site!.host}${address}`
          return throughSession(lanes, readKey, reads, { method: 'GET', url }, exactRead(url), signal, () => !closed())
        },
        closed,
      }
      // The title always names the site, whatever the page calls itself.
      win.on('page-title-updated', event => event.preventDefault())
      if (options.show !== false && !spec.look) win.once('ready-to-show', () => showing.first())
      win.on('closed', () => {
        // A recording in progress is discarded with its window.
        pageDebugger.windowClosed()
        revoke()
        flush(state)
        state.onBlocked = null
        spec.onClosed()
      })
      // Nothing loads before the session's connections are routed: the site's hosts or the refusing proxy.
      void (spec.loginFrom ? carryLogin(spec.loginFrom, ses, spec.site.host) : Promise.resolve()).then(() => routeOnly(ses, spec.site, state)).then(
        () => { if (!win.isDestroyed() && state.contentsId === contentsId) return win.loadURL(spec.look ? EMPTY_PAGE : `https://${spec.site.host}/`) },
        error => {
          log.warn(`[browser] the window's connections could not be limited; not opened (${error instanceof Error ? error.message : 'unknown'})`)
          revoke()
          if (!win.isDestroyed()) win.destroy()
        },
      ).catch(() => { /* refused or offline: the window says so */ })
      // The operator's window tools (agent-browser.md "The operator's window tools"): reading only — the `ai` gate with a
      // decider that refuses every write, dialogs dismissed; the page read and acted on from an isolated world (its script
      // cannot see or replace what is used), presses and typing as real input through the gate's DevTools connection.
      let browsing = false
      const browseReady = () => browsing && !closed() && !contents.isDestroyed() && state.mode === 'ai' && state.aiGateReady
      /** The page the operator works in: the site's second window while one is open, else the window's own. */
      interface OperatedPage { contents: WebContents; debugger: ReturnType<typeof createPageDebugger> }
      const first: OperatedPage = { contents, debugger: pageDebugger }
      const operated = (): OperatedPage => (second?.shown && !second.contents.isDestroyed() ? second : first)
      const inWorld = async (code: string, on: WebContents = operated().contents): Promise<unknown> => {
        if (!browseReady() || on.isDestroyed()) return null
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          return await Promise.race([
            on.executeJavaScriptInIsolatedWorld(BROWSER_BROWSE_WORLD, [{ code }]),
            new Promise(resolve => { timer = setTimeout(() => resolve(null), 5_000) }),
          ])
        } catch {
          return null
        } finally {
          clearTimeout(timer)
        }
      }
      const fieldsOf = (on: WebContents): FieldsSeen => {
        const at = fieldsSeen.get(on) ?? { headings: null }
        fieldsSeen.set(on, at)
        return at
      }
      const readFields = async (on: WebContents) => {
        const text = await inWorld(BROWSER_FIELD_HEADINGS_SCRIPT, on)
        return typeof text === 'string' ? readBrowserFieldHeadings(text) : null
      }
      const heldPage = (on: WebContents): HeldWritePage => {
        const at = fieldsOf(on)
        return {
          async headings() {
            const now = await readFields(on)
            // Gone, not answering, or another page by now: as that page was last seen.
            return now === null || fieldsSeen.get(on) !== at ? at.headings : joinFieldHeadings(at.headings, now)
          },
          behind: () => !on.isDestroyed() && operated().contents !== on,
          gone: () => on.isDestroyed(),
          siteWindow: on !== contents,
          snapshot: async () => { const text = await inWorld(BROWSER_SNAPSHOT_SCRIPT, on); return state.site ? readBrowserPageSnapshot(text, state.site.host) : null },
          words: async () => readBrowserPageWords(await inWorld(BROWSER_POINT_SCRIPT, on)),
          window: on,
        }
      }
      /** The page the operator was last shown: its numbers and points mean nothing on another one. */
      let shownPage: WebContents | null = null
      const pageChanged = () => shownPage !== null && shownPage !== operated().contents
      const aimNow = async (action: BrowserBrowseAction): Promise<BrowserAim> => {
        if (pageChanged()) return { ok: false, why: 'moved' }
        const code = browseAimScript(action)
        return code === null ? { ok: false, why: 'nothing' } : readBrowserAim(await inWorld(code))
      }
      const pause = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
        if (signal.aborted) { resolve(); return }
        const timer = setTimeout(done, ms)
        function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
        signal.addEventListener('abort', done, { once: true })
      })
      /**
       * A navigation main starts, bounded: it ends at the signal or after `settleMs`, the load then stopped (a page that never
       * finishes loading cannot keep a stopped run waiting). False when it did not load.
       */
      const navigate = async (start: () => Promise<void>, signal: AbortSignal): Promise<boolean> => {
        const cut = new AbortController()
        const onStop = () => cut.abort()
        signal.addEventListener('abort', onStop, { once: true })
        const timer = setTimeout(onStop, BROWSER_BROWSE_LIMITS.settleMs)
        try {
          // A window closed meanwhile throws on the load itself (not only in its promise): that is a load that did not end.
          const loading = (() => { try { return start() } catch (error) { return Promise.reject(error) } })()
          const ended = await Promise.race([
            loading.then(() => true, () => false),
            new Promise<false>(resolve => { if (cut.signal.aborted) resolve(false); else cut.signal.addEventListener('abort', () => resolve(false), { once: true }) }),
          ])
          if (!ended && !contents.isDestroyed()) contents.stop()
          return ended
        } finally {
          clearTimeout(timer)
          signal.removeEventListener('abort', onStop)
        }
      }
      /** Runs `load` and tells whether the main frame changed documents on the way (to the empty page or to one of the site's: `empty`). */
      const changesDocument = async <T>(empty: boolean, load: (changed: () => boolean) => Promise<T>): Promise<T> => {
        let changed = false
        // Told for a new document only (a move within the page is `did-navigate-in-page`).
        const onNavigate = (_event: unknown, at: string) => { if ((at === EMPTY_PAGE) === empty) changed = true }
        contents.on('did-navigate', onNavigate)
        try {
          return await load(() => changed)
        } finally {
          if (!contents.isDestroyed()) contents.removeListener('did-navigate', onNavigate)
        }
      }
      /**
       * Takes away the site's service worker registration, and nothing else: the login, what the site keeps and its caches
       * stay, and the site registers it again for the person. False when that was not seen to be done before `signal`.
       */
      const withoutWorker = (signal: AbortSignal): Promise<boolean> => new Promise(resolve => {
        signal.addEventListener('abort', () => resolve(false), { once: true })
        ses.clearStorageData({ storages: ['serviceworkers'] }).then(() => resolve(true), () => resolve(false))
      })
      /** Loads `url`: true once the load ended and a new document is there. */
      const loadDocument = async (url: string, signal: AbortSignal): Promise<boolean> => !contents.isDestroyed() && !signal.aborted
        && changesDocument(url === EMPTY_PAGE, async changed => (await navigate(() => contents.loadURL(url), signal)) && changed())
      /** 「戻る」 as it was with `kept` entries before the page's: the empty page and the entries this page replaces go. */
      const tidyBack = (url: string, kept: number) => {
        // Tidying only: an entry that stays changes nothing about the new page (going back to it opens an empty page).
        try {
          const history = contents.navigationHistory
          for (;;) {
            const before = history.getActiveIndex() - 1
            const at = before >= 0 ? history.getEntryAtIndex(before)?.url : undefined
            if (!(at === EMPTY_PAGE || (at === url && before >= kept)) || !history.removeEntryAtIndex(before)) break
          }
        } catch { /* the entries stay */ }
      }
      /**
       * The page around the AI's use of the window is always opened afresh, and this is the one place that does it (`enter`,
       * `leave`), in `ai` mode with the gate as it is: `fresh` only once a new document of `url` was seen to load (a GET: a
       * form's answer is asked again as a page, never its form sent again). An address with a fragment is opened from an
       * empty page, both seen to load; the login and the fragment stay. It opens as on a first visit, without the site's service
       * worker (`withoutWorker`). `kept`: not opened afresh, the page not seen to be
       * emptied. `emptied`: the page was seen to go, and its address did not open, asked twice — all within `settleMs`.
       */
      const openAfresh = async (url: string): Promise<'fresh' | 'kept' | 'emptied'> => {
        const signal = AbortSignal.timeout(BROWSER_BROWSE_LIMITS.settleMs)
        signIn.refusedTarget = null
        if (!(await withoutWorker(signal))) return 'kept'
        if (!url.includes('#')) return (await loadDocument(url, signal)) ? 'fresh' : 'kept'
        const kept = contents.navigationHistory.getActiveIndex()
        if (!(await loadDocument(EMPTY_PAGE, signal))) return 'kept'
        const opened = (await loadDocument(url, signal)) || ((await loadDocument(EMPTY_PAGE, signal)) && (await loadDocument(url, signal)))
        if (!opened) return 'emptied'
        tidyBack(url, kept)
        return 'fresh'
      }
      /**
       * The address for the person themselves, in `human` mode, once the earlier page was seen to go (`emptied`) and the AI did
       * nothing: true once a page is there (the site's, or its sign-in page) — it goes on loading as any page they open.
       * `kept`: where the page was in 「戻る」.
       */
      const openForPerson = (url: string, kept: number): Promise<boolean> => changesDocument(false, async changed => {
        let ended = false
        const until = Date.now() + BROWSER_BROWSE_LIMITS.settleMs
        contents.loadURL(url).then(() => { ended = true }, () => { ended = true })
        while (!closed() && !changed() && !ended && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 50))
        if (closed() || !changed()) return false
        tidyBack(url, kept)
        return true
      })
      /** The page's dialogs since the last action's result, told with the next result ("What a press did"). */
      const dialogsSeen: BrowserActDialog[] = []
      /** The write run's own record of a confirm answered OK (`BrowserWorkHooks.confirmed`); null: every confirm is cancelled. */
      let confirmed: ((text: string) => void) | null = null
      /** The page of a press of the operator's under way that has not had its one OK yet: only a confirm of that page may be answered OK. */
      let pressMayOk: WebContents | null = null
      /**
       * The confirm answered OK whose write has not been sent yet. Until it is (or the operator does the next thing), the
       * page's own reads of the site are refused: a site that deletes by a plain address behind 「削除しますか？」 would
       * otherwise change something no frame, promise or press was asked about. The page's parts still load.
       */
      let okUnsent: BrowserActDialog | null = null
      /** What the app stopped, not told yet; the page's own data from another site once per run (a page asks it over and over). */
      const stoppedNow = new Set<BrowserStoppedWord>()
      let otherDataTold = false
      const tellStopped = (reason: string, resourceType?: string) => {
        const word = browserStoppedWord(reason, resourceType)
        if (!word || (word === 'data-from-other-site-stopped' && otherDataTold)) return
        if (word === 'data-from-other-site-stopped') otherDataTold = true
        stoppedNow.add(word)
      }
      const answerDialog = (kind: unknown, message: unknown, on: WebContents, stopped: () => boolean): boolean => {
        const d = browserDialog(kind, message)
        // Past the told dialogs: neither told nor OK (an OK is always told).
        if (!d || dialogsSeen.length >= BROWSER_ACT_LIMITS.dialogs) return false
        const ok = d.kind === 'confirm' && confirmed !== null && pressMayOk === on && !stopped()
        if (ok) {
          pressMayOk = null
          d.answered = 'ok'
          okUnsent = d
          confirmed?.(d.text)
        }
        dialogsSeen.push(d)
        return ok
      }
      const readAfterOk: BrowserReadDecider = read => {
        if (!okUnsent || PAGE_PART_TYPES.has(read.resourceType)) return true
        okUnsent.answered = 'ok-read-stopped'
        return false
      }
      /** The page's writes so far in this run (held or refused by the gate). */
      let pageWrites = 0
      /** Whether the operator did anything in this run (then the page is loaded afresh before the member gets it back). */
      let actedOnPage = false
      /** Why the page did not open, only when it is known: the site asked for a login, or sent the window to an address not registered. */
      const whyNotOpened = (): string => (signIn.refusedTarget === null ? ''
        : onSignInHost(state.signIns, signIn.refusedTarget) ? SITE_ASKED_LOGIN : BROWSER_WORDS.redirectOff)
      /** The window goes instead of being handed back with its page (its login stays: the next run opens it again), and the person is told. */
      const closeInstead = () => {
        log.warn('[browser] the page could not be loaded afresh around the operator; the window is closed')
        const message = `${whyNotOpened()}${PAGE_NOT_REOPENED}`
        actedOnPage = false
        browsing = false
        const open = !win.isDestroyed()
        revoke()
        if (!open) return
        win.destroy()
        // The window is gone, so there is nothing to say it over; a box of its own would come up over the person's work.
        tell(win, message)
      }
      // While the operator has the window (and while it is given back), a page's beforeunload never keeps its document.
      contents.on('will-prevent-unload', event => { if (browsing || actedOnPage) event.preventDefault() })
      /**
       * After an action: a moment, then until the page stops loading (at most `settleMs`). A window closed meanwhile is never
       * asked again (`settlePage`); the caller's `browseReady()` then ends the action as failed.
       */
      const settle = async (signal: AbortSignal, mayNavigate: boolean, page: OperatedPage = first) => {
        await settlePage(page.contents, signal, mayNavigate, { pause, settleMs: BROWSER_BROWSE_LIMITS.settleMs })
        // Another window opened or closed meanwhile: that page settles too.
        const opening = second
        if (opening && !opening.shown) {
          // Its first page, or its going (a load cut off by that never answers), for as long as a window's first page is given.
          for (const end = performance.now() + RUN_WINDOW_LOAD_MS; second === opening && !opening.settled && !signal.aborted && performance.now() < end;) await pause(100, signal)
        }
        const now = operated()
        if (now.contents !== page.contents) await settlePage(now.contents, signal, true, { pause, settleMs: BROWSER_BROWSE_LIMITS.settleMs })
      }
      /** A write run's held write, sent once through the window's write session (exactly the page's request: step ⑤b). */
      const sendHeld = async (request: SessionRequest, steps: BrowserWriteSteps): Promise<BrowserWriteOutcome> => {
        if (closed()) return { sent: false, stage: 'prepare' }
        // Only while the gate still holds the page (the window's write gate gone: nothing more of the run is sent).
        const asks = (r: BrowserSessionRequest) => state.contentsId === contentsId && state.mode === 'ai' && state.aiGateReady && r.url === request.url && r.method === request.method
        const outcome = await writeThroughSession(lanes, writeKey, writes, request, asks, steps, () => !closed())
        // What the OK was for went out: the page goes on with the site's answer (its reads pass again).
        if (outcome.sent && okUnsent) { okUnsent.answered = 'ok'; okUnsent = null }
        return outcome
      }
      /** That page's viewport as drawn, at most `imageWidth` wide; null: not made, or the gate does not hold the window. */
      const capture = async (on: OperatedPage): Promise<{ image: Electron.NativeImage; width: number; height: number } | null> => {
        if (!browseReady()) return null
        // Through the gate's own DevTools connection (works for a window behind others too, where capturePage may fail),
        // only while the gate holds the window.
        let timer: ReturnType<typeof setTimeout> | undefined
        const answer = await Promise.race([
          on.debugger.commandAnswer('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }),
          new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 5_000) }),
        ]).finally(() => clearTimeout(timer))
        const data = (answer as { data?: unknown } | null)?.data
        if (typeof data !== 'string' || !browseReady()) return null
        const captured = nativeImage.createFromBuffer(Buffer.from(data, 'base64'))
        if (captured.isEmpty()) return null
        const image = captured.getSize().width > BROWSER_BROWSE_LIMITS.imageWidth ? captured.resize({ width: BROWSER_BROWSE_LIMITS.imageWidth, quality: 'good' }) : captured
        return { image, ...image.getSize() }
      }
      const browse: BrowserBrowseSurface = {
        async enter(stopped, work) {
          finished = false
          if (closed() || pageDebugger.record.active()) return false
          if (!(await offSignIn())) return false
          confirmed = work?.confirmed ?? null
          pressMayOk = null
          okUnsent = null
          stoppedNow.clear()
          otherDataTold = false
          state.onRefused = tellStopped
          const gate: BrowserAiGate = {
            decide: () => false, stopped, dismissDialogs: true,
            onDialog: (kind, message, on) => answerDialog(kind, message, on, stopped),
            readAfterOk,
            onPageWrite: () => { pageWrites++ },
            // A write run: the page's writes are held for the run, and a Skill's never-read addresses are refused.
            ...(work ? {
              // A run under test (事前テスト) is given no way to send: its held writes are failed, whatever decides them.
              hold: { hooks: work, page: heldPage, send: workWindowSend(work, sendHeld) },
              decideRead: read => { try { const u = new URL(read.url); return !work.neverRead(`${u.pathname}${u.search}`) } catch { return false } },
            } : {}),
          }
          operatorGate = gate
          // A press before this use is not one in it.
          lastInput = -Infinity
          shownPage = null
          toldSecond = false
          await setMode('ai', gate)
          browsing = !closed() && state.mode === 'ai' && state.aiGateReady
          if (browsing && signingIn()) { browsing = false; await setMode('human'); return false }
          if (!browsing || !state.site) return false
          // The page is loaded afresh under the gate before the operator sees it (independent review): what the page held
          // open from the member's time — a WebSocket, a stream, a timer — is gone, so no press of the operator's can write
          // through it. A GET of the address it shows (else the site's start page); a load that does not end refuses the run.
          const host = state.site.host
          const shown = contents.getURL()
          const url = spec.look ? `https://${host}${spec.look.path}` : sameDomainPath(shown, host) !== null ? shown : `https://${host}/`
          const kept = contents.navigationHistory.getActiveIndex()
          const opened = await openAfresh(url)
          if (opened === 'emptied') {
            // The AI does not start; the person gets the address back as they would open it (a login can go on there). The
            // earlier page is gone and nothing was done in this one, so `human` mode comes first: the site may ask them to sign in.
            // Again from an empty page (the second try may have got halfway).
            if (!closed() && contents.getURL() !== EMPTY_PAGE) await loadDocument(EMPTY_PAGE, AbortSignal.timeout(BROWSER_BROWSE_LIMITS.settleMs))
            browsing = false
            await setMode('human')
            if (closed() || !(await openForPerson(url, kept))) closeInstead()
            return false
          }
          browsing = opened === 'fresh' && browseReady()
          return browsing
        },
        async leave() {
          operatorGate = null
          closeSecond()
          state.onRefused = null
          confirmed = null
          okUnsent = null
          // What the operator's presses started on the page (a timer that sends later, an autosave, a retry) must not go out
          // once the member has the window back: while the write gate still holds, the page is loaded afresh (a GET of the
          // address it shows, else the site's start page) — that document and its timers are gone. A load that does not end
          // in time is stopped, and the window is then emptied rather than handed back with that document.
          // The page cannot refuse to go (a beforeunload is let go: `will-prevent-unload` and the dialog handler). When the
          // fresh load cannot be made under the gate — the gate gone, the load refused or not ending — the window is closed
          // instead of handed back with that document (its login stays: the next run opens it again, agent-browser.md "The window a run needs"; review M, L1).
          if (actedOnPage) {
            let opened: 'fresh' | 'kept' | 'emptied' = 'kept'
            signIn.refusedTarget = null
            if (browseReady() && state.site) {
              const host = state.site.host
              const now = contents.getURL()
              opened = await openAfresh(sameDomainPath(now, host) !== null ? now : `https://${host}/`)
            }
            if (opened !== 'fresh' || !browseReady()) { closeInstead(); return }
          }
          actedOnPage = false
          browsing = false
          if (state.contentsId === contentsId) await setMode('human')
        },
        finished: () => { finished = true },
        // The page's words row by row, read as the snapshot is (the isolated world): nothing of the page is changed or allowed by it.
        words: async () => readBrowserPageWords(await inWorld(BROWSER_POINT_SCRIPT)),
        shownWindow: () => operated().contents,
        // The account marker's content, digested here (never kept, logged or sent as itself).
        async accountMarker(meta: string) {
          const v = await inWorld(browserAccountMarkerScript(meta), contents)
          return typeof v === 'string' && v !== '' && v.length <= 512 ? createHash('sha256').update(v, 'utf8').digest('hex') : null
        },
        async snapshot() {
          const page = operated().contents
          const at = fieldsOf(page)
          const [text, fields] = await Promise.all([inWorld(BROWSER_SNAPSHOT_SCRIPT, page), readFields(page)])
          if (fields) at.headings = joinFieldHeadings(at.headings, fields)
          shownPage = page
          return state.site ? readBrowserPageSnapshot(text, state.site.host) : null
        },
        // The screen for the operator (agent-browser.md "The operator sees the screen"): the page's viewport as drawn
        // (DevTools `Page.captureScreenshot` over the gate's connection), made at most `imageWidth` wide, the snapshot's numbered marks drawn onto the pixels (never into the page),
        // as JPEG — in memory only: never written to disk, logged or sent anywhere but the operator's stdin.
        async screenshot(page) {
          if (!browseReady()) return null
          try {
            // The marks are of the page last looked at: with another one shown before or after the picture, there is none.
            const on = operated()
            if (pageChanged()) return null
            const drawn = await capture(on)
            if (!drawn || operated() !== on) return null
            const { image, width, height } = drawn
            const bitmap = image.toBitmap()
            drawScreenMarks(bitmap, width, height, screenMarks(page, width, height))
            const jpeg = nativeImage.createFromBitmap(bitmap, { width, height }).toJPEG(BROWSER_BROWSE_LIMITS.imageQuality)
            return jpeg.length > 0 ? { mediaType: 'image/jpeg' as const, data: new Uint8Array(jpeg), width, height } : null
          } catch {
            return null
          }
        },
        // A press by position / a typing without a ref: the isolated world's hit-test against the snapshot it made (never
        // the page's script): a point off the viewport, a frame, a file field or its label, a password field, nothing
        // editable focused, or a page that moved since the snapshot is refused (agent-browser.md "Pressing by position").
        aim: aimNow,
        // One action and what it did (agent-browser.md "What a press did"): a ref is acted on only while its element is still
        // what the snapshot showed (its role, its name, its row's words) and — for a press — is itself on top where it is
        // pressed; otherwise nothing is done and the answer is `refused` (`moved` / `covered`). A press tells the element its
        // click reached, typing what the field holds afterwards, and every action the page's dialogs (each dismissed, but a
        // write run's press may have its confirm answered OK, once: `answerDialog`).
        async act(action, signal) {
          const result = (r: BrowserActResult): BrowserActResult => {
            pressMayOk = null
            const dialogs = dialogsSeen.splice(0)
            const appStopped = [...stoppedNow]
            stoppedNow.clear()
            const inSecond = operated() !== first
            const window = inSecond === toldSecond ? undefined : inSecond ? 'site-opened-new-window-now-shown' as const : 'new-window-closed-first-window-shown' as const
            toldSecond = inSecond
            return { ...r, ...(dialogs.length > 0 ? { dialogs } : {}), ...(appStopped.length > 0 ? { appStopped } : {}), ...(window ? { window } : {}) }
          }
          const failed = () => result({ outcome: 'failed' })
          const refused = (why: BrowserAimRefusal) => result({ outcome: 'refused', why })
          if (!browseReady() || signal.aborted) return failed()
          const at = operated()
          if ((action.do === 'click' || action.do === 'type' || action.do === 'select' || action.do === 'scroll') && pageChanged()) return refused('moved')
          if (action.do !== 'wait') actedOnPage = true
          // A scroll is no new thing asked of the page: what a confirm's OK still holds back stays held back.
          if (action.do !== 'wait' && action.do !== 'scroll') okUnsent = null
          /** A real press of the window's own input (trusted, as a person's), only while the gate holds the window. */
          const pressAt = (x: number, y: number) => {
            pressMayOk = at.contents
            if (at.contents.isDestroyed()) return
            at.contents.sendInputEvent({ type: 'mouseMove', x, y })
            at.contents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
            // The press may have closed the window it was on.
            if (!at.contents.isDestroyed()) at.contents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
          }
          /** The element the click reached: asked a few times (the input reaches the page a moment later), before the page settles. */
          const reached = async (): Promise<BrowserActResult['pressed']> => {
            let seen: BrowserActResult['pressed']
            for (let i = 0; i < 6 && !signal.aborted; i++) {
              await pause(50, signal)
              seen = readBrowserPressed(await inWorld(BROWSE_CLICKED_SCRIPT, at.contents))
              if (seen !== 'none') return seen
            }
            return seen
          }
          let pressed: BrowserActResult['pressed']
          let typed: string | null = null
          const writesBefore = pageWrites
          switch (action.do) {
            case 'click': {
              if (!('ref' in action)) {
                // By position: hit-tested again right before the press; the press lands on that very point.
                const aimed = await aimNow(action)
                if (!aimed.ok) return refused(aimed.why)
                if (!browseReady()) return failed()
                pressAt(Math.round(action.x), Math.round(action.y))
                pressed = await reached()
                break
              }
              const point = readBrowserPressPoint(await inWorld(browsePointScript(action.ref), at.contents))
              if (!point) return failed()
              if (!point.ok) return refused(point.why)
              if (!browseReady()) return failed()
              pressAt(Math.round(point.x), Math.round(point.y))
              pressed = await reached()
              break
            }
            case 'type': {
              // Without a ref: into the element that has the focus, only when it is a text field (never a password or file).
              if (!('ref' in action)) {
                const aimed = await aimNow(action)
                if (!aimed.ok) return refused(aimed.why)
              } else {
                const focused = await inWorld(browseFocusScript(action.ref), at.contents)
                if (focused === 'moved' || focused === 'disabled') return refused(focused)
                if (focused !== true) return failed()
              }
              // A date field takes no typing: the date the words name, in the field's own form; words that name no whole
              // date put nothing in, and say so (never typed as they are, which would leave it empty unseen).
              const dateKind = readBrowserDateKind(await inWorld(BROWSE_DATE_KIND_SCRIPT, at.contents))
              if (dateKind) {
                const value = dateFieldValue(dateKind, action.text)
                if (value === null) return result({ outcome: 'ok', typed: { result: 'date-not-understood' } })
                if ((await inWorld(browsePutDateScript(value), at.contents)) !== true) return failed()
                typed = value
                break
              }
              if (!(await at.debugger.command('Input.insertText', { text: action.text }))) return failed()
              typed = action.text
              break
            }
            case 'select': {
              const chosen = await inWorld(browseSelectScript(action.ref, action.option), at.contents)
              if (chosen === 'moved' || chosen === 'disabled' || chosen === 'no-such-option' || chosen === 'several-options') return refused(chosen)
              if (chosen !== true) return failed()
              break
            }
            case 'go': {
              // Only an address of the operated domain (the window's navigation rule refuses any other as well).
              const host = state.site?.host
              const url = host ? `https://${host}${action.path}` : ''
              if (!host || sameDomainPath(url, host) === null) return failed()
              // An address is the window's own to go to: the site's second window is done with.
              closeSecond()
              if (!(await navigate(() => contents.loadURL(url), signal))) return failed()
              break
            }
            case 'back':
              if (!at.contents.navigationHistory.canGoBack()) {
                // Nothing before it in the site's second window: back to the page that opened it.
                if (at === first) return failed()
                closeSecond()
                break
              }
              at.contents.navigationHistory.goBack()
              break
            case 'key': {
              // Checked again right before it; Enter is a press (its confirm, what it sends and the page it opens are a press's).
              const aimed = await aimNow(action)
              if (!aimed.ok) return refused(aimed.why)
              if (!browseReady()) return failed()
              const enter = action.key === 'Enter'
              if (enter) pressMayOk = at.contents
              const keyCode = KEY_CODES[action.key]
              at.contents.sendInputEvent({ type: 'keyDown', keyCode })
              if (enter) at.contents.sendInputEvent({ type: 'char', keyCode })
              at.contents.sendInputEvent({ type: 'keyUp', keyCode })
              // The button Enter pressed (a form's own too), when it pressed one.
              const clicked = enter ? await reached() : undefined
              if (clicked !== 'none') pressed = clicked
              break
            }
            case 'scroll': {
              const went = async (a: Parameters<typeof browseScrollScript>[0]) => { const at = await inWorld(browseScrollScript(a)); return at === null ? null : readBrowserAim(at) }
              let at = await went(action)
              // Words a list only loads (or draws) further down: gone on down for, until they come, there is no more, the
              // time is up, or the page writes something (the operator sees that first).
              if ('text' in action) {
                const until = Date.now() + BROWSER_BROWSE_LIMITS.scrollSeekMs
                for (let ends = 0; at && !at.ok && at.why === 'no-such-text' && ends < 2 && Date.now() < until && pageWrites === writesBefore;) {
                  if (!(await went({ to: 'down' }))) return failed()
                  ends = readBrowserScrolled(await inWorld(BROWSE_SCROLLED_SCRIPT))?.result === 'moved' ? 0 : ends + 1
                  await pause(BROWSER_BROWSE_LIMITS.scrollSeekEveryMs, signal)
                  if (signal.aborted) return failed()
                  at = await went(action)
                }
              }
              if (!at) return failed()
              if (!at.ok) return refused(at.why)
              break
            }
            case 'wait':
              if ('text' in action) {
                const until = Date.now() + BROWSER_BROWSE_LIMITS.waitTextSeconds * 1000
                while (browseReady() && !signal.aborted) {
                  if ((await inWorld(browseHasWordsScript(action.text))) === true) return result({ outcome: 'ok' })
                  if (Date.now() >= until) return refused('no-such-text')
                  await pause(BROWSER_BROWSE_LIMITS.waitTextEveryMs, signal)
                }
                return failed()
              }
              await pause(Math.min(action.seconds, BROWSER_BROWSE_LIMITS.waitSeconds) * 1000, signal)
              return browseReady() ? result({ outcome: 'ok' }) : failed()
          }
          await settle(signal, action.do === 'click' || action.do === 'back' || (action.do === 'key' && action.key === 'Enter'), at)
          if (!browseReady()) return failed()
          const done: BrowserActResult = { outcome: 'ok' }
          if (action.do === 'scroll') done.scrolled = readBrowserScrolled(await inWorld(BROWSE_SCROLLED_SCRIPT))
          // A click the page took after the first moments (a busy machine) is still told: read once more once it settled
          // (the capture stays armed until a click comes; Codex review).
          if (pressed === 'none') pressed = readBrowserPressed(await inWorld(BROWSE_CLICKED_SCRIPT, at.contents))
          if (pressed !== undefined) done.pressed = pressed
          // No click told: whether the page wrote meanwhile (so the operator does not press again blindly).
          if (pressed === 'none' || (action.do === 'key' && action.key === 'Enter')) done.pageWrite = pageWrites > writesBefore
          // What the field holds once the page settled, against what was typed (a cut, an empty date field, a refusal).
          if (typed !== null) done.typed = typedResult(typed, readBrowserTypedValue(await inWorld(BROWSE_TYPED_VALUE_SCRIPT, at.contents)))
          // A press on a tick box, radio or option: what it is now (a second press would un-tick what was meant).
          if (action.do === 'click' && 'ref' in action) {
            const state = readBrowserState(await inWorld(browseStateScript(action.ref), at.contents))
            if (state) done.state = state
          }
          return result(done)
        },
        // A write run's file (design 「ブラウザの添付」 12-23): only a stand-in of main's (zeros, inside its folder), only into
        // the file field the snapshot showed (found again through DevTools by its place among the page's file fields), told
        // to the run (`hold`) before it goes in — the page may send it at once. Checked after: the field holds exactly it.
        async attach(ref, standIn, signal, hold) {
          const no = (why: 'moved' | 'not-file' | 'failed') => ({ ok: false as const, why })
          if (!browseReady() || signal.aborted) return no('failed')
          // Files go into the window's own page only.
          if (operated() !== first || pageChanged()) return no('moved')
          const root = options.standInRoot?.()
          // The checked file's real place is what goes in (a link swapped in after the check changes nothing).
          const real = root ? await isStandIn(standIn, root) : null
          if (!real) return no('failed')
          const at = readBrowserFileField(await inWorld(browseFileFieldScript(ref)))
          if (!at.ok) return at
          const doc = await pageDebugger.commandAnswer('DOM.getDocument', { depth: 0 }) as { root?: { nodeId?: unknown } } | null
          const docId = doc?.root?.nodeId
          if (typeof docId !== 'number') return no('failed')
          const found = await pageDebugger.commandAnswer('DOM.querySelectorAll', { nodeId: docId, selector: 'input[type=file i]' }) as { nodeIds?: unknown } | null
          const ids = found?.nodeIds
          const nodeId = Array.isArray(ids) && ids.length === at.count ? ids[at.index] : undefined
          if (typeof nodeId !== 'number') return no('moved')
          if (!browseReady() || signal.aborted) return no('failed')
          actedOnPage = true
          const undo = hold(at.field)
          if (!(await pageDebugger.command('DOM.setFileInputFiles', { files: [real], nodeId }))) { undo(); return no('failed') }
          const size = (await fs.promises.stat(real).catch(() => null))?.size
          if (size === undefined || (await inWorld(browseFileHeldScript(ref, path.basename(real), size))) !== true) {
            // Not where it was meant to go (the page moved its fields meanwhile): taken out again, never left in another field.
            await pageDebugger.command('DOM.setFileInputFiles', { files: [], nodeId })
            undo()
            return no('moved')
          }
          await settle(signal, false)
          if (browseReady()) return { ok: true as const, field: at.field }
          await pageDebugger.command('DOM.setFileInputFiles', { files: [], nodeId })
          undo()
          return no('failed')
        },
        // Where the window is now, whoever holds it (a login card's check that the person left the sign-in page: D-2).
        address: () => (closed() || contents.isDestroyed() ? null : contents.getURL() || null),
        // After a write run's held writes were answered (the page goes on with the site's answer): the same settle.
        async settled(signal) {
          if (!browseReady() || signal.aborted) return
          await settle(signal, false, operated())
        },
        pageClean,
        inSiteWindow: () => operated() !== first,
        signingIn,
        closed,
      }
      /**
       * The one page of a look, read under the gate from its first request on. Nothing here presses, types or goes on to another
       * page, and the window ends with `close`, never handed to the person: what the page would send as it goes is refused.
       */
      const look = async (signal: AbortSignal): Promise<LookPage | 'need-login' | null> => {
        if (!(await pageDebugger.firstLoaded(signal, RUN_WINDOW_LOAD_MS))) return null
        const opened = await browse.enter(() => signal.aborted)
        if (signIn.refusedTarget !== null && onSignInHost(state.signIns, signIn.refusedTarget)) return 'need-login'
        if (!opened) return null
        return {
          snapshot: () => browse.snapshot(),
          words: async () => (await browse.words?.()) ?? null,
          async pictures(lines, words) {
            const pictures: string[] = []
            for (let left = [...lines]; left.length > 0;) {
              const answer = await inWorld(browserPointMarkScript(left))
              const [now, shown] = [readBrowserPageWords(answer), readMarkedShown(answer)]
              if (!now || lines.some(line => JSON.stringify(now.lines[line]) !== JSON.stringify(words.lines[line]))) return null
              const drawn = await capture(first)
              // One line that cannot be shown is a place nobody could confirm.
              if (!drawn || !shown[0]) return null
              pictures.push(`data:image/jpeg;base64,${drawn.image.toJPEG(BROWSER_BROWSE_LIMITS.imageQuality).toString('base64')}`)
              left = left.filter((_, i) => !shown[i])
            }
            return pictures
          },
          writesRefused: () => pageWrites,
          signIn: () => signingIn() || (signIn.refusedTarget !== null && onSignInHost(state.signIns, signIn.refusedTarget)),
          pageClean,
          closed,
          close: async () => { revoke(); if (!win.isDestroyed()) win.destroy() },
        }
      }
      const title = spec.loginFrom ? `${HELD_WINDOW_TITLES.notYet} — ${spec.site.host}` : `${BROWSER_WORDS.section} — ${spec.site.host}`
      if (spec.loginFrom) win.setTitle(title)
      // The title says while the window records (the page cannot change it: page-title-updated is refused).
      const record: BrowserRecordSurface = {
        async start(observer) {
          if (closed()) return false
          const ok = await pageDebugger.record.start(observer)
          if (ok && !spec.loginFrom && !win.isDestroyed()) win.setTitle(`${title}${BROWSER_RECORDING_WINDOW_TITLE}`)
          return ok
        },
        async stop() {
          await pageDebugger.record.stop()
          if (!win.isDestroyed()) win.setTitle(title)
        },
        active: () => pageDebugger.record.active(),
        signingIn,
      }
      // A held window (browser-send-hold.ts): what a recording observes it through starts the hold and ends with the window.
      const holding = (): BrowserRecordSurface => {
        const settled = () => AbortSignal.timeout(BROWSER_BROWSE_LIMITS.settleMs)
        const held = heldWindow(record, {
          site: spec.site.host,
          sample: () => `https://${spec.site.host}/?acb=${randomUUID()}`,
          empty: async () => (await withoutWorker(settled())) && (await loadDocument(EMPTY_PAGE, settled())),
          cutOff: () => routeNowhere(ses),
          trySend: async url => {
            await Promise.race([
              contents.executeJavaScript(`fetch(${JSON.stringify(url)}, { method: 'POST', mode: 'no-cors' }).then(() => {}, () => {})`),
              new Promise(resolve => setTimeout(resolve, HELD_SAMPLE_MS)),
            ])
          },
          connect: () => routeOnly(ses, spec.site, state),
          open: () => loadDocument(`https://${spec.site.host}/`, settled()),
          stay: () => contents.stop(),
          heard: () => Promise.race([pageDebugger.heard(), new Promise<void>(resolve => setTimeout(resolve, HELD_HEARD_MS))]),
          ask: (about, signal) => options.askSend?.(win, about, signal) ?? Promise.resolve(false),
          // Not inside the page's own event that ended it.
          close: () => { setImmediate(() => { revoke(); if (!win.isDestroyed()) win.destroy() }) },
        })
        state.hold = held.hold
        return {
          ...held.record,
          async start(observer) {
            const ok = await held.record.start(observer)
            // Its title is how the person tells it from their ordinary window of the site, where a press really sends.
            if (ok && !win.isDestroyed()) win.setTitle(`${HELD_WINDOW_TITLES.holding} — ${spec.site.host}`)
            return ok
          },
          // Not known (the page did not open): asked for, never taken as logged in.
          needsLogin: async () => {
            if (!(await pageDebugger.firstLoaded(AbortSignal.timeout(RUN_WINDOW_LOAD_MS), RUN_WINDOW_LOAD_MS))) return true
            await new Promise(resolve => setTimeout(resolve, HELD_LOGIN_LOOK_MS))
            if (closed() || signingIn() || offSite(state, contents.getURL())) return true
            return contents.executeJavaScriptInIsolatedWorld(HELD_LOGIN_WORLD, [{ code: HELD_WINDOW_LOGIN_SCRIPT }]).then(r => r !== false, () => true)
          },
          front: () => showing.toFront(),
        }
      }
      return {
        webContents: contents,
        // The person's own press: the site's second window comes with it once it has a page, so they see where the AI is.
        focus: () => { touch(); showing.toFront(); if (second?.shown) second.showing.toFront() },
        // The app closes it: the session refuses everything at once, and no page handler
        // (beforeunload) can keep the window open.
        close() {
          revoke()
          if (!win.isDestroyed()) win.destroy()
        },
        updateSite(site: BrowserSiteSetting) {
          if (state.contentsId !== contentsId) return
          state.site = site
          state.helpers = helpersOf(site)
          state.signIns = signInsOf(site)
          // A sign-in page the admin has just removed: no recording goes on there, and the window goes back to the site.
          if (!contents.isDestroyed() && offSite(state, contents.getURL()) && !onSignInHost(state.signIns, contents.getURL())) {
            pageDebugger.endForSignIn()
            void contents.loadURL(`https://${site.host}/`).catch(() => { /* refused or offline: the window says so */ })
          }
          void routeOnly(ses, site, state).catch(() => {
            log.warn('[browser] the window\'s connections could not be limited to the changed site; closed')
            revoke()
            if (!win.isDestroyed()) win.destroy()
          })
        },
        setMode,
        run,
        preview,
        record: spec.loginFrom ? holding() : record,
        // A look's window has none, as `BrowserWindowHandle` says; the harness alone reads this narrower type, and opens no look with it.
        browse: (spec.look ? undefined : browse) as BrowserBrowseSurface,
        ...(spec.look ? { look } : {}),
        leftOver: () => spec.openedBy === 'ai' && finished && !touched && !onScreen && !closed() && state.mode === 'human' && !contents.isLoading()
          && state.sending.size === 0 && !pageDebugger.record.active(),
        // A run that opened the window again waits for its page before entering it (agent-browser.md "The window a run needs").
        whenLoaded: signal => pageDebugger.firstLoaded(signal, RUN_WINDOW_LOAD_MS),
      }
    },

    async clearPartition(partition) {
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
