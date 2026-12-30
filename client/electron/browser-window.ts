// The in-app browser window of 「ブラウザ操作」 (agent-browser.md "The app's window"). Shell layer:
// with main.ts, preload.ts, electron-adapter.ts, voice-input.ts, doc-view.ts and browser-window-guards.ts,
// the only code that imports Electron. Kept apart from electron-adapter.ts because it is one security surface of its own,
// tested in a real Electron (tests/browser-window-electron.test.ts loads exactly this file). The sessions, the windows and
// the guards on both are browser-window-guards.ts's to make; this file is what the window does.
//
// A window shows one admin-approved site, in an in-memory session of its own, with nothing of the
// app in reach: no preload, no IPC, sandboxed. Its session has ONE request hook and ONE response
// header hook (Electron keeps only the last listener of each, so browser-window-guards.ts alone
// installs them) and a proxy that sends every connection not to the site's hosts to a local
// proxy of the app's own, which connects to public addresses only (browser-public-proxy.ts; what the
// request hook cannot see: preconnect, reporting, WebRTC's TCP). The person browses any public https
// address, as their login moves; the AI's window stays on the site, reads the page's parts from anywhere
// public and sends only to the site. Popups, downloads, permissions, client certificates and certificate
// errors are refused, and nothing is handed to the system browser or another app. In `ai` mode
// every request of the page is paused through DevTools Fetch: a write goes out only when the
// injected decider says yes (a run's never does), a read of the operated host only when the run's
// read rule says so. Main's own requests (a run's, the preview's) never go through the page nor this
// session: page-less sessions of their own, the read session and the write session, one request at
// a time each with the window's login (features/browser/read-session.ts; agent-browser.md "The
// operator and the preview"); in `ai` mode the window's session refuses every request from outside
// its page. A site's declared login helpers (a CAPTCHA) work only in `human` mode: entering `ai` mode
// shuts them (the request rule, the frames' navigation and the proxy) and refuses to start while a
// frame of another origin is still in the page (agent-browser.md "Login helpers"). A recording is discarded before the
// window reaches another site or a sign-in provider (「ログインの時に移る先」: what is typed there is never observed), and an
// AI run does not start while the window is on a sign-in provider or moving off the site; left on another site, the window
// is taken back to its own first.
// The window's DevTools connection has one holder at a time (browser-window-gate.ts): the `ai`-mode gate, or a recording
// the person makes (agent-browser.md "Recording": observe only, the person's requests go out as in `human` mode).
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { dialog, nativeImage, screen, type BrowserWindow, type WebContents, type WebContentsView } from 'electron'
import { createSiteGuards, receiveFiles, type SecondWindow, type SignInHooks } from './browser-window-guards'
import { createPageDebugger, type PageGate } from './browser-window-gate'
import { createSitePages, EMPTY_PAGE, NOT_PUT, type OperatedPage } from './browser-window-pages'
import { putHeld, unnamedPlaceKey } from '../shared/browser-attach'
import { dragAt, dropAt, insertText, pressAt, pressEditKey, pressKey } from './browser-window-input'
import { osAbilities } from './os-abilities'
import { SITE_WINDOW_MIN, SITE_WINDOW_SIZE, siteWindowPlace, type Rect } from './browser-window-place'
import { windowShowing } from './browser-window-show'
import { createWindowWatch } from './browser-window-watch'
import { HELD_WINDOW_TITLES } from '../shared/browser-show/example-card'
import { HELD_WINDOW_LOGIN_SCRIPT, heldWindow, type HeldQuestion } from './browser-send-hold'
import { browserStartUrl, type BrowserSiteSetting } from '../../shared/core/browser-operation'
import type { BrowserSignInProvider } from '../../shared/core/browser-sign-ins'
import { exploreAddressProblem, type BrowserLoginHelper } from '../../shared/core/plugin-browser-declaration'
import {
  BROWSER_WORDS, foreignFrameCount, frameSeenByPageGate, hostForLog, isReadMethod, navigationAllowed, offSite, onSignInHost, refusedMoveWords, type BrowserReadDecider, type BrowserWindowMode,
} from '../shared/browser-operation'
import type { BrowserGateDecision, BrowserPreviewSurface, BrowserRunSurface, BrowserSessionRequest } from '../shared/browser-runner'
import type { BrowserShell, BrowserWindowHandle, BrowserWindowSpec } from './features/browser/controller'
import type { LookPage } from '../shared/browser-look'
import { BROWSER_RECORDING_WINDOW_TITLE, type BrowserRecordSurface } from '../shared/browser-recorder'
import {
  browserStoppedWord, type BrowserStoppedWord,
  browserAccountMarkerScript, browserDialog, isBrowserPlainKey, keyMayChangePage, readBrowserAim, readBrowserFieldsNow, readBrowserFileField, readBrowserPressed, readBrowserPressPoint, readBrowserScrolled, readBrowserState, readBrowserDateKind, dateFieldValue, readBrowserTypedValue, sameDomainPath, typedResult, fieldNow, BROWSER_ACT_LIMITS, BROWSER_BROWSE_LIMITS,
  type BrowserActDialog, type BrowserActResult, type BrowserAim, type BrowserAimRefusal, type BrowserBrowseAction, type BrowserBrowseSurface,
} from '../shared/browser-browse'
import {
  BROWSE_CLICKED_SCRIPT, BROWSE_SCROLLED_SCRIPT, BROWSE_TYPED_VALUE_SCRIPT, browseAimScript, browseDropScript, browseFieldsNowScript, browseFileFieldScript, browseFileHeldScript, browseFocusScript, browseHasWordsScript, browsePointScript, browseScrollScript, browseSelectScript, browseStateScript, browsePutDateScript, BROWSE_DATE_KIND_SCRIPT,
} from '../shared/browser-browse-script'
import { FILLED_PICTURE_LIMITS, paintFilledPicture, type FilledPicturePlan } from '../shared/browser-filled-picture'
import { browserStopScreen } from '../shared/browser-operator-trail'
import { drawScreenMarks, screenMarks } from '../shared/browser-screen-marks'
import { settlePage } from './features/browser/page-settle'
import { exactRead, type SessionRequest } from './features/browser/read-session'
import { BROWSER_POINT_SCRIPT, browserPointMarkScript, readBrowserPageWords, readMarkedShown } from '../shared/browser-point'
import { workWindowSend } from '../shared/browser-frame-writes'
import type { BrowserWriteOutcome, BrowserWriteSteps } from '../shared/browser-runner'
import { appLog } from './app-log'
import { isStandIn } from './features/browser/attach-files'
import { createRefusedFrames } from './browser-refused-frames'

/** What `ai` mode needs of the window's page. */
export type BrowserAiGate = PageGate<WebContents>

/** What a page loads to draw itself (DevTools' resource types): the only reads of the site that pass between an OK and its write. */
const PAGE_PART_TYPES = new Set(['Stylesheet', 'Script', 'Image', 'Font', 'Media'])

export interface BrowserShellWindow extends BrowserWindowHandle {
  readonly webContents: WebContents
  /** `human` (default) or `ai` with its gate; the gate attaches after the first page load. */
  setMode(mode: BrowserWindowMode, gate?: BrowserAiGate): Promise<void>
  run: BrowserRunSurface
  preview: BrowserPreviewSurface
  record: BrowserRecordSurface
  browse: BrowserBrowseSurface
}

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
/** How long a run waits for the first page of a window it opened again (then it goes on, and the run's own checks decide). */
const RUN_WINDOW_LOAD_MS = 20_000

/** A refused move is told to the person at most once in this long (a page retrying does not pile up notices). */
const SIGN_IN_NOTICE_MS = 10_000

const withoutFragment = (url: string): string => url.split('#', 1)[0]!

/** The page a window shows, if it may stay on it (the site's host and limit), else where the site starts. */
const shownOrStart = (site: BrowserSiteSetting, shown: string): string => (sameDomainPath(shown, site.host) !== null && navigationAllowed(site, shown, true) ? shown : browserStartUrl(site))

/** Where the window opens, from ACB's own window — also while another app is in front (none: the system places it). */
function placeBeside(acb: BrowserWindow | null | undefined): Rect | null {
  if (!acb || acb.isDestroyed()) return null
  const app = acb.getBounds()
  const own = screen.getDisplayMatching(app)
  return siteWindowPlace(app, [own, ...screen.getAllDisplays().filter(d => d.id !== own.id)].map(d => d.workArea), screen.getCursorScreenPoint())
}

/** Why the operator did not get the page (`browse.enter`): fixed words for the log, never anything of the page's. */
type NotEntered = 'window-closed' | 'recording' | 'sign-in' | 'gate-off' | 'page-gone' | 'worker-not-removed'
  | 'load-timeout' | 'load-failed' | 'no-new-page' | 'not-reopened' | 'gate-lost'
/** The last load the app made: what went wrong, Chromium's error name alone, and whether the page's document was ready. */
interface LoadSeen { why: 'load-timeout' | 'load-failed' | 'no-new-page'; error: string; dom: 'ready' | 'not' | '-' }
/** Chromium's name of a failed load (`ERR_ABORTED`…), else `-`: never the error's message, which carries the address. */
const loadErrorName = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' && /^ERR_[A-Z0-9_]+$/.test(code) ? code : '-'
}

/** The plan's part of a screenshot, covered and lined on its own pixels before it is made smaller and a JPEG (browser-filled-picture.ts): in memory only. */
function developFilled(png: string, plan: FilledPicturePlan) {
  let image = nativeImage.createFromBuffer(Buffer.from(png, 'base64'))
  if (image.isEmpty()) return null
  let part = plan.part
  if (!plan.beyond) {
    const scale = image.getSize().width / plan.view[0]
    const [x, y] = [Math.floor(part[0] * scale), Math.floor(part[1] * scale)]
    const [width, height] = [Math.min(image.getSize().width - x, Math.ceil(part[2] * scale)), Math.min(image.getSize().height - y, Math.ceil(part[3] * scale))]
    if (width < 1 || height < 1) return null
    image = image.crop({ x, y, width, height })
    part = [x / scale, y / scale, width / scale, height / scale]
  }
  const { width, height } = image.getSize()
  const bitmap = image.toBitmap()
  // Another pixel layout than the one painted on: nothing is covered by guess.
  if (bitmap.length !== width * height * 4) return null
  paintFilledPicture(bitmap, width, height, { ...plan, part })
  const painted = nativeImage.createFromBitmap(bitmap, { width, height })
  const small = width > FILLED_PICTURE_LIMITS.width ? painted.resize({ width: FILLED_PICTURE_LIMITS.width, quality: 'good' }) : painted
  const screen = browserStopScreen({ mediaType: 'image/jpeg', data: small.toJPEG(FILLED_PICTURE_LIMITS.quality) }, bytes => Buffer.from(bytes).toString('base64'))
  return screen && { screen, missing: plan.missing }
}

/** The kind of a frame's address, for the log: never the address. */
function frameUrlKind(url: string): string {
  if (url === '') return 'empty'
  if (url === 'about:blank' || url === 'about:srcdoc') return url.replace(':', '-')
  const scheme = /^(data|blob|https|chrome-error):/i.exec(url)
  return scheme ? scheme[1].toLowerCase() : 'other'
}

/** The page's frame elements whose document it cannot reach (another origin or opaque), each as fixed words. */
const HELD_APART_FRAMES_SCRIPT = `(() => {
  const found = []
  const walk = root => {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) walk(el.shadowRoot)
      if (!el.matches('iframe, frame, object, embed') || el.contentDocument) continue
      const src = el.getAttribute('src') || ''
      const kind = el.hasAttribute('srcdoc') ? 'srcdoc' : src === '' ? 'none' : /^about:/i.test(src) ? 'about' : /^data:/i.test(src) ? 'data' : /^blob:/i.test(src) ? 'blob' : /^https:|^\\/\\//i.test(src) ? 'https' : 'other'
      const sandbox = el.hasAttribute('sandbox') ? 'yes' : 'no'
      const box = el.getBoundingClientRect(), style = getComputedStyle(el)
      const size = box.width <= 1 || box.height <= 1 || style.display === 'none' || style.visibility === 'hidden' ? 'zero' : 'drawn'
      found.push('src=' + kind + ' sandbox=' + sandbox + ' size=' + size)
    }
  }
  walk(document)
  return found
})()`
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
  const guards = createSiteGuards(log)
  const { refuse } = guards
  // A domain's login helpers come with its site (the controller composes them: the company's 「詳しい設定」, else the
  // bundled fallback; agent-browser.md "A domain's parts and login helpers"); `loginHelpers` only for a site without.
  const helpersOf = (site: BrowserSiteSetting & { loginHelpers?: readonly BrowserLoginHelper[] }) => site.loginHelpers ?? options.loginHelpers?.(site.host) ?? []
  // A domain's sign-in providers come with its site too (the controller composes them from the company's setting).
  const signInsOf = (site: BrowserSiteSetting & { signIns?: readonly BrowserSignInProvider[] }) => site.signIns ?? []
  /** Said over the window the person is in; otherwise (the AI has it, or they work elsewhere) without taking the front. */
  const tell = (win: BrowserWindow, words: string) => {
    if (win.isDestroyed() || !win.isFocused()) { options.notify?.(BROWSER_WORDS.section, words); return }
    void dialog.showMessageBox(win, { type: 'info', message: words, buttons: [BROWSER_WORDS.closeNotice] }).catch(() => { /* closed */ })
  }

  return {
    open(spec) {
      const site = guards.site(spec.partition)
      const { state } = site
      state.site = spec.site
      state.helpers = helpersOf(spec.site)
      state.signIns = signInsOf(spec.site)
      state.blocked.drain()
      state.onBlocked = spec.onBlocked ?? null
      state.onRefused = null
      state.hold = null
      // A look's window is never the person's: what the site left running (its worker) is refused from its first moment.
      state.mode = spec.look ? 'ai' : 'human'
      const signIn: SignInHooks = {
        mainTarget: null,
        refusedTarget: null,
        // Both set once the window and its page's debugger exist (just below): a navigation cannot come before.
        reached: () => {},
        refused: () => {},
      }
      // Set once the page is there to be operated (below): nothing of it asks for a window before.
      let beside: (details: Electron.HandlerDetails) => SecondWindow | 'kept' | null = () => null
      const win = site.window({
        ...SITE_WINDOW_SIZE,
        minWidth: SITE_WINDOW_MIN.width,
        minHeight: SITE_WINDOW_MIN.height,
        // Only as it opens: from then on it is where the member puts it.
        ...(options.show === false ? {} : placeBeside(options.appWindow?.())),
        title: `${BROWSER_WORDS.section} — ${spec.site.host}`,
        show: false,
      }, signIn, details => beside(details), options.show !== false)
      // From its opening on: one made while the person logs in would still be there afterwards.
      state.sockets = !spec.loginFrom
      // What `leftOver` asks: false until each is known.
      let finished = false
      let touched = false
      let touchedAt = 0
      let onScreen = true
      const touch = () => { touched = true; touchedAt = Date.now() }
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
      // The title says whose window it is, and first of all where it is whenever that is another site (the person's login
      // moving, or a page that led them away): there is no address bar to say it.
      let titled = `${BROWSER_WORDS.section} — ${spec.site.host}`
      const retitle = (words = titled) => {
        titled = words
        if (win.isDestroyed()) return
        const at = offSite(state, contents.getURL()) ? new URL(contents.getURL()).host : null
        win.setTitle(at ? `${BROWSER_WORDS.addressNow}${at} — ${words}` : words)
      }
      // The AI's own presses and keys come here as well, while it has the window; it never turns a wheel or uses a trackpad.
      contents.on('input-event', (_event, input) => { if (/^(mouseWheel|gesture|touch)/.test(input.type) || (state.mode === 'human' && /^(mouseDown|rawKeyDown|keyDown|char)$/.test(input.type))) touch() })
      const pageDebugger = createPageDebugger(contents, state, refuse, { onRecordingEnded: () => retitle(`${BROWSER_WORDS.section} — ${spec.site.host}`) })
      signIn.reached = () => pageDebugger.endForSignIn()
      let lastNotice = 0
      // Told while the person was not in the window (a first load's redirect comes before the window is on the screen): the
      // notification may never be seen, so it is said over the window as they get to it, unless another page opened meanwhile.
      let unseen: string | null = null
      signIn.refused = words => {
        const now = Date.now()
        if (win.isDestroyed()) return
        // The latest is what is kept for them, also one not told now.
        unseen = win.isFocused() ? null : words
        if (now - lastNotice < SIGN_IN_NOTICE_MS) return
        lastNotice = now
        tell(win, words)
      }
      win.on('focus', () => {
        const words = unseen
        unseen = null
        if (words !== null && state.mode === 'human') tell(win, words)
      })
      contents.on('did-navigate', () => { unseen = null; retitle() })
      const closed = () => state.contentsId !== contentsId || win.isDestroyed() || !state.site
      let browsing = false
      const browseReady = () => browsing && !closed() && !contents.isDestroyed() && state.mode === 'ai' && state.aiGateReady
      // Set once the watch is there (below): no window is made before.
      let secondMade = () => {}
      const pages = createSitePages<BrowserWindow, WebContents>({
        contents, debugger: pageDebugger, state, refuse, closed, touch, usable: browseReady,
        title: `${BROWSER_WORDS.section} — ${spec.site.host}${BROWSER_WORDS.siteWindowTitle}`,
        // Never beside a held window (`spec.loginFrom`): one window is what it promises to hold. Nor beside a look's, which presses nothing.
        opensSecond: !spec.loginFrom && !spec.look,
        elsewhere: spec.onElsewhere,
        visible: options.show !== false,
        develop: developFilled,
        secondMade: () => secondMade(),
      })
      const { first, operated, inWorld } = pages
      beside = pages.beside
      // The layer over the page while the AI has the window, and what ［見る］ shows then (browser-window-watch.ts).
      const watch = createWindowWatch<WebContentsView>({
        makeCover: guards.cover,
        windows: () => {
          const second = pages.secondWindow()
          return [{ win, showing, contents, shown: true }, ...(second ? [second] : [])]
        },
      })
      secondMade = watch.sync
      win.on('focus', () => watch.tookIt())
      /**
       * The mode, and the proxy to match: entering `ai` the request rule and the frames' navigation
       * refuse the login helpers at once (`state.mode` is set before any await), then the proxy drops
       * them and the session's open connections are closed (a pooled one would keep the old route).
       * Back in `human` they work again.
       */
      const setMode = async (mode: BrowserWindowMode, gate?: BrowserAiGate) => {
        if (mode === 'human') pages.closeSecond()
        await pageDebugger.setMode(mode, gate)
        // A look's window is never on the screen: nothing to show or keep the person's hands off.
        if (!spec.look) watch.mode(state.mode)
        await site.matchMode(contentsId, mode)
      }
      // The run's gate for its own requests (read and write sessions); none outside a run.
      let runGate: ((request: BrowserSessionRequest) => BrowserGateDecision) | null = null
      const revoke = () => {
        if (site.shut(contentsId, pages.closeSecond)) runGate = null
      }
      /** The unseen frames already written to the log: the runner asks many times a run. */
      const unseenFrames = new Set<string>()
      /**
       * What a frame element the page holds apart is like, for the log line above: fixed words only, never an address or
       * anything the page wrote. Elements in a closed shadow root are not found (the two counts then differ).
       */
      const logHeldApart = async (): Promise<void> => {
        const facts = await inWorld(HELD_APART_FRAMES_SCRIPT).catch(() => null)
        const lines = Array.isArray(facts) ? facts.filter((f): f is string => typeof f === 'string' && /^[a-z =:-]+$/.test(f)).slice(0, 8) : []
        const line = `[browser] frame elements the page holds apart: ${lines.length} (${lines.join('; ')})`
        if (!unseenFrames.has(line)) { unseenFrames.add(line); log.warn(line) }
      }
      /** No frame but ones the page's write gate sees (`foreignFrameCount`); a closed window or a failed look: not clean. */
      const pageClean = (): boolean => {
        try {
          if (closed() || contents.isDestroyed()) return false
          const second = pages.second()
          return [contents, ...(second ? [second.contents] : [])].every(c => {
            const main = c.mainFrame
            const subframes = main.framesInSubtree.filter(f => f !== main).map(f => ({ origin: f.origin, processId: f.processId, url: f.url, direct: f.parent === main }))
            // Which frame stopped the AI (its kind and host, never the address): nothing else says it.
            if (state.mode === 'ai') for (const f of subframes.filter(f => !frameSeenByPageGate(state.site!, main.processId, f))) {
              const line = `[browser] a frame the write gate does not see (${f.origin === 'null' ? 'opaque' : 'other-origin'} ${hostForLog(f.url)} url=${frameUrlKind(f.url)} child=${f.direct ? 'direct' : 'nested'})`
              if (!unseenFrames.has(line)) { unseenFrames.add(line); log.warn(line); void logHeldApart() }
            }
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
      // Both written below, with the window's own loading.
      let backToSite: () => Promise<unknown> = async () => {}
      let loadAfresh: () => Promise<unknown> = async () => {}
      /**
       * Before the AI gets the window: a move off the site in progress settles first (at most `settleMs`), then the window
       * must not be off the site. The mode is set right after, with no wait between: a move the person starts then is the
       * `ai` rule's (refused).
       */
      const offSignIn = async (): Promise<boolean> => {
        const until = Date.now() + BROWSER_BROWSE_LIMITS.settleMs
        while (!closed() && signingIn() && contents.isLoading() && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 100))
        // Left on another site by the person's browsing (not a sign-in screen the company listed): back to the site first.
        if (!closed() && state.mode === 'human' && !contents.isLoading() && offSite(state, contents.getURL()) && !onSignInHost(state.signIns, contents.getURL())) {
          await backToSite()
        }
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
          // A frame the person's browsing left in the page goes with its document: loaded afresh under the gate, where
          // no frame of another site is let in again.
          if (!pageClean() && state.site) {
            await setMode('ai', { decide: () => false, stopped: hooks.stopped })
            await loadAfresh()
          }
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
          return site.read({ method, url }, asks, undefined, () => !closed())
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
          return site.write({ method, url, contentType, body }, asks, steps, () => !closed())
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
          return site.read({ method: 'GET', url }, exactRead(url), signal, () => !closed())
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
        // With another window opened on the login meanwhile, what was refused and who hears of it are that one's.
        if (state.contentsId === null) {
          guards.flush(state)
          state.onBlocked = null
        }
        spec.onClosed()
      })
      // Nothing loads before the session's connections are routed: the site's hosts or the refusing proxy.
      // A look and a window of one read begin empty: their one page is opened under the AI's gate, and the site's start page is
      // never asked for (one that moves to a host not listed would end them before that page).
      void (spec.loginFrom ? site.carryLogin(spec.loginFrom, spec.site.host) : Promise.resolve()).then(() => site.route(spec.site)).then(
        () => { if (!win.isDestroyed() && state.contentsId === contentsId) return win.loadURL(spec.look || spec.startAt ? EMPTY_PAGE : browserStartUrl(spec.site)) },
        error => {
          log.warn(`[browser] the window's connections could not be limited; not opened (${error instanceof Error ? error.message : 'unknown'})`)
          revoke()
          if (!win.isDestroyed()) win.destroy()
        },
      ).catch(() => { /* refused or offline: the window says so */ })
      // The operator's window tools (agent-browser.md "The operator's window tools"): reading only — the `ai` gate with a
      // decider that refuses every write, dialogs dismissed; the page read and acted on from an isolated world (its script
      // cannot see or replace what is used), presses and typing as real input through the gate's DevTools connection.
      const aimNow = async (action: BrowserBrowseAction): Promise<BrowserAim> => {
        if (pages.changed()) return { ok: false, why: 'moved' }
        const code = browseAimScript(action)
        return code === null ? { ok: false, why: 'nothing' } : readBrowserAim(await inWorld(code))
      }
      const pause = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
        if (signal.aborted) { resolve(); return }
        const timer = setTimeout(done, ms)
        function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
        signal.addEventListener('abort', done, { once: true })
      })
      let loadSeen: LoadSeen = { why: 'load-failed', error: '-', dom: '-' }
      /**
       * A navigation main starts, bounded: it ends at the signal or after `settleMs`, the load then stopped (a page that never
       * finishes loading cannot keep a stopped run waiting). False when it did not load.
       */
      const navigate = async (start: () => Promise<void>, signal: AbortSignal): Promise<boolean> => {
        const cut = new AbortController()
        const onStop = () => cut.abort()
        signal.addEventListener('abort', onStop, { once: true })
        const timer = setTimeout(onStop, BROWSER_BROWSE_LIMITS.settleMs)
        // The app moves the window now: where the person was going before is no longer a move in progress (`signingIn`).
        signIn.mainTarget = null
        const seen: LoadSeen = loadSeen = { why: 'load-failed', error: '-', dom: 'not' }
        const ready = () => { seen.dom = 'ready' }
        contents.on('dom-ready', ready)
        try {
          // A window closed meanwhile throws on the load itself (not only in its promise): that is a load that did not end.
          const loading = (() => { try { return start() } catch (error) { return Promise.reject(error) } })()
          const ended = await Promise.race([
            loading.then(() => true, error => { seen.error = loadErrorName(error); return false }),
            new Promise<false>(resolve => { if (cut.signal.aborted) resolve(false); else cut.signal.addEventListener('abort', () => resolve(false), { once: true }) }),
          ])
          // Read before `stop`, which ends the load with an error of its own.
          if (!ended && cut.signal.aborted) seen.why = 'load-timeout'
          if (!ended && !contents.isDestroyed()) contents.stop()
          return ended
        } finally {
          clearTimeout(timer)
          signal.removeEventListener('abort', onStop)
          if (!contents.isDestroyed()) contents.removeListener('dom-ready', ready)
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
        site.forgetWorker().then(() => resolve(true), () => resolve(false))
      })
      /** Loads `url`: true once the load ended and a new document is there. */
      const loadDocument = async (url: string, signal: AbortSignal): Promise<boolean> => !contents.isDestroyed() && !signal.aborted
        && changesDocument(url === EMPTY_PAGE, async changed => {
          if (!(await navigate(() => contents.loadURL(url), signal))) return false
          if (changed()) return true
          loadSeen.why = 'no-new-page'
          return false
        })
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
       * An address with a fragment, opened from an empty page, both seen to load (from its own page it would only move within
       * it). `kept`: the page not seen to be emptied. `emptied`: it was, and the address did not open, asked twice.
       */
      const openFromEmpty = async (url: string, signal: AbortSignal): Promise<'fresh' | 'kept' | 'emptied'> => {
        const kept = contents.navigationHistory.getActiveIndex()
        if (!(await loadDocument(EMPTY_PAGE, signal))) return 'kept'
        const opened = (await loadDocument(url, signal)) || ((await loadDocument(EMPTY_PAGE, signal)) && (await loadDocument(url, signal)))
        if (!opened) return 'emptied'
        tidyBack(url, kept)
        return 'fresh'
      }
      /**
       * The page around the AI's use of the window is always opened afresh, and this is the one place that does it (`enter`,
       * `leave`), in `ai` mode with the gate as it is: `fresh` only once a new document of `url` was seen to load (a GET: a
       * form's answer is asked again as a page, never its form sent again). An address with a fragment is opened from an
       * empty page, both seen to load; the login and the fragment stay. It opens as on a first visit, without the site's service
       * worker (`withoutWorker`). `kept`: not opened afresh, the page not seen to be
       * emptied. `emptied`: the page was seen to go, and its address did not open, asked twice — all within `settleMs`.
       */
      const openAfresh = async (url: string, workerStayed?: () => void): Promise<'fresh' | 'kept' | 'emptied'> => {
        const signal = AbortSignal.timeout(BROWSER_BROWSE_LIMITS.settleMs)
        signIn.refusedTarget = null
        if (!(await withoutWorker(signal))) { workerStayed?.(); return 'kept' }
        if (!url.includes('#')) return (await loadDocument(url, signal)) ? 'fresh' : 'kept'
        return openFromEmpty(url, signal)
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
      backToSite = () => navigate(() => contents.loadURL(browserStartUrl(state.site!)), AbortSignal.timeout(BROWSER_BROWSE_LIMITS.settleMs))
      loadAfresh = () => openAfresh(shownOrStart(state.site!, contents.getURL()))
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
      /** The page's writes so far in this run (held or refused by the gate), and those of them carrying a file. */
      let pageWrites = 0
      let fileWrites = 0
      /** Waiting for the chooser the app's own press opens (`attach`); null: every chooser is refused. */
      let chooser: ((backendNodeId: number) => void) | null = null
      /** Whether the operator did anything in this run (then the page is loaded afresh before the member gets it back). */
      let actedOnPage = false
      /** Why the page did not open, only when it is known: the site asked for a login, or sent the window to an address not registered. */
      const whyNotOpened = (): string => (signIn.refusedTarget === null ? ''
        : onSignInHost(state.signIns, signIn.refusedTarget) ? SITE_ASKED_LOGIN : refusedMoveWords(state, signIn.refusedTarget))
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
      /** The address the approved work began at (opened afresh then); null: no approved work is under way. */
      let workBegan: string | null = null
      /**
       * The address of the page shown, when it was opened by asking for it (a link, an address gone to: no redirect of the
       * site's) and no approved write has gone from it since. Asking for it once more is the same request as the
       * operator's; a page the site led on to, or one the work was done on, is a page to show.
       */
      let openedByAsking: string | null = null
      /** The navigation under way (or the last one) is not a plain asking: the site led on, or it is an approved write's answer. */
      let ledOn = false
      /** An approved write went since the operator last did something: where the page goes after it is the site's own showing of it. */
      let sentSinceActed = false
      contents.on('did-start-navigation', event => { if (event.isMainFrame && !event.isSameDocument) ledOn = sentSinceActed })
      contents.on('did-redirect-navigation', event => { if (event.isMainFrame) ledOn = true })
      contents.on('did-navigate', (_event, url) => { openedByAsking = ledOn ? null : withoutFragment(url) })
      // While the operator has the window (and while it is given back), a page's beforeunload never keeps its document.
      contents.on('will-prevent-unload', event => { if (browsing || actedOnPage) event.preventDefault() })
      /** The operator's use's frames (`browser-refused-frames.ts`); null while the operator does not have the window. */
      let frames: { of: ReturnType<typeof createRefusedFrames>; unhear: () => void } | null = null
      const endFrames = () => { frames?.unhear(); frames = null }
      // After the guards' own listener: what it refused is prevented by now.
      contents.on('will-frame-navigate', event => { frames?.of.navigated(event) })
      /** `openAfresh`, then the empty frames that load was left with are taken out (`browser-refused-frames.ts`). */
      const openForOperator = async (url: string, stopped: () => boolean, workerStayed: () => void): Promise<'fresh' | 'kept' | 'emptied'> => {
        endFrames()
        // A page that saw an element go is loaded afresh before the member gets it back, as one the operator acted on.
        const of = createRefusedFrames({ command: pageDebugger.commandAnswer, heard: pageDebugger.heard, removing: () => { actedOnPage = true }, log: line => log.warn(line), stopped })
        frames = { of, unhear: pageDebugger.told('Page.frameRequestedNavigation', params => of.asked(String(params.frameId), String(params.url))) }
        const opened = await openAfresh(url, workerStayed)
        if (opened === 'fresh' && browseReady()) await of.afterLoad()
        return opened
      }
      /**
       * After an action: a moment, then until the page stops loading (at most `settleMs`). A window closed meanwhile is never
       * asked again (`settlePage`); the caller's `browseReady()` then ends the action as failed.
       */
      const settle = async (signal: AbortSignal, mayNavigate: boolean, page: OperatedPage<WebContents> = first) => {
        await settlePage(page.contents, signal, mayNavigate, { pause, settleMs: BROWSER_BROWSE_LIMITS.settleMs })
        // Another window opened or closed meanwhile: that page settles too.
        const opening = pages.second()
        if (opening && !opening.shown) {
          // Its first page, or its going (a load cut off by that never answers), for as long as a window's first page is given.
          for (const end = performance.now() + RUN_WINDOW_LOAD_MS; pages.second() === opening && !opening.settled && !signal.aborted && performance.now() < end;) await pause(100, signal)
        }
        const now = operated()
        if (now.contents !== page.contents) await settlePage(now.contents, signal, true, { pause, settleMs: BROWSER_BROWSE_LIMITS.settleMs })
      }
      /** A write run's held write, sent once through the window's write session (exactly the page's request: step ⑤b). */
      const sendHeld = async (request: SessionRequest, steps: BrowserWriteSteps): Promise<BrowserWriteOutcome> => {
        if (closed()) return { sent: false, stage: 'prepare' }
        // Only while the gate still holds the page (the window's write gate gone: nothing more of the run is sent).
        const asks = (r: BrowserSessionRequest) => state.contentsId === contentsId && state.mode === 'ai' && state.aiGateReady && r.url === request.url && r.method === request.method
        const outcome = await site.write(request, asks, steps, () => !closed())
        // The page the work was done on, or the write's own answer about to be shown.
        if (outcome.sent) { openedByAsking = null; ledOn = sentSinceActed = true }
        // What the OK was for went out: the page goes on with the site's answer (its reads pass again).
        if (outcome.sent && okUnsent) { okUnsent.answered = 'ok'; okUnsent = null }
        return outcome
      }
      /** That page's viewport as drawn, at most `imageWidth` wide; null: not made, or the gate does not hold the window. */
      const capture = async (on: OperatedPage<WebContents>): Promise<{ image: Electron.NativeImage; width: number; height: number } | null> => {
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
      /** Whatever the operator does in the page may have it send: what is asked of it then is made ready first (`during`). */
      const readyFor = (does: BrowserBrowseSurface & Required<Pick<BrowserBrowseSurface, 'attach'>>): BrowserBrowseSurface =>
        ({ ...does, act: (...a) => { sentSinceActed = false; return pages.during(() => watch.before(a[0], () => pages.aimed(a[1]), () => does.act(...a)), a[0]) }, attach: (...a) => { sentSinceActed = false; return pages.during(() => does.attach(...a)) } })
      /** `browse.enter`'s work. It can refuse only with a word: the log line below then says which step it was. */
      const enterPage = async (...[stopped, work, files]: Parameters<BrowserBrowseSurface['enter']>): Promise<true | NotEntered> => {
        finished = false
        if (closed()) return 'window-closed'
        if (pageDebugger.record.active()) return 'recording'
        if (!(await offSignIn())) return closed() ? 'window-closed' : 'sign-in'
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
          onPageWrite: file => { pageWrites++; if (file) fileWrites++ },
          onFileChooser: node => { const take = chooser; chooser = null; take?.(node); return take !== null },
          // A write run: the page's writes are held for the run, and a Skill's never-read addresses are refused.
          ...(work ? {
            // A run under test (事前テスト) is given no way to send: its held writes are failed, whatever decides them.
            heldOver: pages.heldOver,
            hold: { hooks: work, page: pages.heldPage, send: workWindowSend(work, sendHeld) },
            decideRead: read => { try { const u = new URL(read.url); return !work.neverRead(`${u.pathname}${u.search}`) } catch { return false } },
          } : {}),
        }
        pages.begin(gate, work?.accountMarker ? [browserAccountMarkerScript(work.accountMarker)] : [])
        await setMode('ai', gate)
        browsing = !closed() && state.mode === 'ai' && state.aiGateReady
        if (browsing && signingIn()) { browsing = false; await setMode('human'); return 'sign-in' }
        if (!browsing || !state.site) return closed() ? 'window-closed' : 'gate-off'
        // The page is loaded afresh under the gate before the operator sees it (independent review): what the page held
        // open from the member's time — a WebSocket, a stream, a timer — is gone, so no press of the operator's can write
        // through it. A GET of the address it shows (else the site's start page); a load that does not end refuses the run.
        // A page another site asked for (other-site.ts) is taken here alone, with the gate on; a run that may write never has it.
        const asked = work ? null : spec.startAt?.()
        // The page it was opened for is gone (too old, replaced): no other page is read in its place.
        if (spec.startAt && !work && !asked) { browsing = false; return 'page-gone' }
        const url = spec.look ? `https://${state.site.host}${spec.look.path}` : asked ?? shownOrStart(state.site, contents.getURL())
        const kept = contents.navigationHistory.getActiveIndex()
        loadSeen = { why: 'load-failed', error: '-', dom: '-' }
        let workerKept = true
        const opened = await openForOperator(url, stopped, () => { workerKept = false })
        // A window of one run is never given to the person with a page another site chose: `leave` closes it.
        if (opened === 'emptied' && spec.startAt) { browsing = false; return 'not-reopened' }
        if (opened === 'emptied') {
          const failed = loadSeen
          // The AI does not start; the person gets the address back as they would open it (a login can go on there). The
          // earlier page is gone and nothing was done in this one, so `human` mode comes first: the site may ask them to sign in.
          // Again from an empty page (the second try may have got halfway).
          if (!closed() && contents.getURL() !== EMPTY_PAGE) await loadDocument(EMPTY_PAGE, AbortSignal.timeout(BROWSER_BROWSE_LIMITS.settleMs))
          browsing = false
          await setMode('human')
          if (closed() || !(await openForPerson(url, kept))) closeInstead()
          loadSeen = failed
          return 'not-reopened'
        }
        browsing = opened === 'fresh' && browseReady()
        if (browsing && confirmed) workBegan = url
        // A run that may write has another use for the site's answers, and receives none.
        if (browsing && files && !work) receiveFiles(state, files)
        if (browsing) return true
        if (opened === 'fresh') return closed() ? 'window-closed' : 'gate-lost'
        return workerKept ? loadSeen.why : 'worker-not-removed'
      }
      const browse: BrowserBrowseSurface = readyFor({
        async enter(...asked) {
          const from = performance.now()
          loadSeen = { why: 'load-failed', error: '-', dom: '-' }
          const entered = await enterPage(...asked)
          if (entered === true) return true
          log.warn(`[browser] the operator did not get the page step=${entered} error=${loadSeen.error} dom=${loadSeen.dom} ms=${Math.round(performance.now() - from)}`)
          return false
        },
        async leave() {
          endFrames()
          receiveFiles(state, null)
          pages.end()
          const began = workBegan
          workBegan = null
          state.onRefused = null
          confirmed = null
          okUnsent = null
          // A window of one run goes with it, the gate still on: nothing of that page runs as the person's.
          if (spec.startAt) { actedOnPage = browsing = false; revoke(); if (!win.isDestroyed()) win.destroy(); return }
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
              const shown = contents.getURL()
              // The approved work ended at an address opened by asking for it: the site is not asked for it a second time by
              // the app. The person gets the page the work began at, and 「戻る」 does not ask for it either.
              const back = began !== null && withoutFragment(shown) === openedByAsking && withoutFragment(shown) !== withoutFragment(began)
              const at = contents.navigationHistory.getActiveIndex()
              opened = await openAfresh(back ? began : shownOrStart(state.site, shown))
              if (back && opened === 'fresh') tidyBack(shown, at)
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
        // The account marker's content, digested here (never kept, logged or sent as itself); asked while a write is held too.
        async accountMarker(meta: string) {
          const v = browseReady() ? await pages.whileHeld(browserAccountMarkerScript(meta), contents) : null
          return typeof v === 'string' && v !== '' && v.length <= 512 ? createHash('sha256').update(v, 'utf8').digest('hex') : null
        },
        snapshot: () => pages.look(),
        rowPicture: async at => (browseReady() && !pages.changed() ? pages.rowPicture(at).catch(() => null) : null),
        // The screen for the operator (agent-browser.md "The operator sees the screen"): the page's viewport as drawn
        // (DevTools `Page.captureScreenshot` over the gate's connection), made at most `imageWidth` wide, the snapshot's numbered marks drawn onto the pixels (never into the page),
        // as JPEG — in memory only: never written to disk, logged or sent anywhere but the operator's stdin.
        async screenshot(page) {
          if (!browseReady()) return null
          try {
            // The marks are of the page last looked at: with another one shown before or after the picture, there is none.
            const on = pages.aimed()
            if (pages.changed()) return null
            const drawn = await capture(on)
            if (!drawn || !on.still()) return null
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
        async act(action, signal, { reopen = false } = {}) {
          const result = (r: BrowserActResult): BrowserActResult => {
            pressMayOk = null
            const dialogs = dialogsSeen.splice(0)
            const appStopped = [...stoppedNow]
            stoppedNow.clear()
            const window = pages.newlyShown()
            // The one lasting trace of why nothing was done (a run's answers are not kept): fixed words only, nothing of the page.
            if (r.outcome !== 'ok' || appStopped.length > 0) log.warn(`[browser] an action was not done as asked (do=${action.do} outcome=${r.outcome} why=${r.why ?? '-'} stopped=${appStopped.join(',') || '-'})`)
            return { ...r, ...(dialogs.length > 0 ? { dialogs } : {}), ...(appStopped.length > 0 ? { appStopped } : {}), ...(window ? { window } : {}) }
          }
          const failed = () => result({ outcome: 'failed' })
          const refused = (why: BrowserAimRefusal) => result({ outcome: 'refused', why })
          if (!browseReady() || signal.aborted) return failed()
          const at = pages.aimed(signal)
          /** Nothing was put in: the page aimed at is not the one shown any more, or it was stopped, or gave no answer where to. */
          const lost = () => (at.still() || !browseReady() || signal.aborted ? failed() : refused('moved'))
          /** Put in only when `said` is true: `lost` when it was never sent, failed when no answer came after it (it may be in). */
          const unsure = (said: unknown) => (said === NOT_PUT ? lost() : failed())
          if ((action.do === 'click' || action.do === 'type' || action.do === 'select' || action.do === 'scroll') && pages.changed()) return refused('moved')
          if (action.do !== 'wait') { actedOnPage = true; state.files?.over() }
          // A scroll is no new thing asked of the page: what a confirm's OK still holds back stays held back.
          if (action.do !== 'wait' && action.do !== 'scroll') okUnsent = null
          /** Real input the run that receives files hears of right before it goes in; when none went in, there was no press. */
          const pressing = (by: 'mouse' | 'key', enter: () => boolean): boolean => {
            state.files?.press(at.contents.id, by)
            const went = enter()
            if (!went) state.files?.over()
            return went
          }
          /** A press whose page may have its one confirm answered OK. */
          const press = (x: number, y: number): boolean => {
            pressMayOk = at.contents
            return pressing('mouse', () => pressAt(at, x, y))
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
            case 'drag': {
              const aimed = await aimNow(action)
              if (!aimed.ok) return at.still() ? refused(aimed.why) : lost()
              // A drag is a press: its confirm, what it sends and whether it wrote are a press's.
              pressMayOk = at.contents
              const from = { x: Math.round(action.x), y: Math.round(action.y) }
              const to = { x: Math.round(action.toX), y: Math.round(action.toY) }
              state.files?.press(at.contents.id, 'mouse')
              const went = await dragAt(at, from, to, async () => (await at.ask(browseDropScript(to.x, to.y))) === true)
              if (went === NOT_PUT) state.files?.over()
              if (went !== true) return unsure(went)
              break
            }
            case 'click': {
              if (!('ref' in action)) {
                // By position: hit-tested again right before the press; the press lands on that very point.
                const aimed = await aimNow(action)
                if (!aimed.ok) return at.still() ? refused(aimed.why) : lost()
                if (!press(Math.round(action.x), Math.round(action.y))) return lost()
                pressed = await reached()
                break
              }
              const point = readBrowserPressPoint(await at.ask(browsePointScript(action.ref)))
              if (!point) return lost()
              if (!point.ok) return at.still() ? refused(point.why) : lost()
              if (!press(Math.round(point.x), Math.round(point.y))) return lost()
              pressed = await reached()
              break
            }
            case 'type': {
              // Without a ref: into the element that has the focus, only when it is a text field (never a password or file).
              if (!('ref' in action)) {
                const aimed = await aimNow(action)
                if (!aimed.ok) return at.still() ? refused(aimed.why) : lost()
              } else {
                const focused = await at.ask(browseFocusScript(action.ref))
                if (focused === 'moved' || focused === 'disabled' || focused === 'not-editable' || focused === 'password' || focused === 'file') return refused(focused)
                if (focused !== true) return lost()
              }
              // A date field takes no typing: the date the words name, in the field's own form; words that name no whole
              // date put nothing in, and say so (never typed as they are, which would leave it empty unseen).
              const dateKind = readBrowserDateKind(await at.ask(BROWSE_DATE_KIND_SCRIPT))
              if (dateKind) {
                const value = dateFieldValue(dateKind, action.text)
                if (value === null) return result({ outcome: 'ok', typed: { result: 'date-not-understood' } })
                const put = await at.ask(browsePutDateScript(value))
                if (put !== true) return unsure(put)
                typed = value
                break
              }
              const put = await insertText(at, action.text)
              if (put !== true) return unsure(put)
              typed = action.text
              break
            }
            case 'select': {
              const chosen = await at.ask(browseSelectScript(action.ref, action.option))
              if (chosen === 'moved' || chosen === 'disabled' || chosen === 'no-such-option' || chosen === 'several-options') return refused(chosen)
              if (chosen !== true) return unsure(chosen)
              break
            }
            case 'go': {
              // Only an address of the operated domain (the window's navigation rule refuses any other as well).
              const host = state.site?.host
              const url = host ? `https://${host}${action.path}` : ''
              if (!host || sameDomainPath(url, host) === null || !navigationAllowed(state.site!, url, true)) return failed()
              // An address is the window's own to go to: the site's second window is done with.
              pages.closeSecond()
              const now = contents.getURL()
              // The page shown, with what follows its `#` (a screen of its own on many sites; the operator is never told it).
              if (reopen && now.includes('#') && sameDomainPath(now, host) === sameDomainPath(url, host)) {
                if (await openFromEmpty(now, AbortSignal.any([signal, AbortSignal.timeout(BROWSER_BROWSE_LIMITS.settleMs)])) !== 'fresh') return failed()
              } else if (!(await navigate(() => contents.loadURL(url), signal))) return failed()
              break
            }
            case 'back':
              if (!at.contents.navigationHistory.canGoBack()) {
                // Nothing before it in the site's second window: back to the page that opened it.
                if (at.contents === first.contents) return failed()
                pages.closeSecond()
                break
              }
              at.contents.navigationHistory.goBack()
              break
            case 'key': {
              // Checked again right before it; Enter is a press (its confirm, what it sends and the page it opens are a press's).
              const aimed = await aimNow(action)
              if (!aimed.ok) return at.still() ? refused(aimed.why) : lost()
              const enter = action.key === 'Enter'
              if (enter) pressMayOk = at.contents
              const { key } = action
              if (isBrowserPlainKey(key)) {
                if (!pressing('key', () => pressKey(at, key))) return lost()
              } else {
                state.files?.press(at.contents.id, 'key')
                const went = await pressEditKey(at, key, osAbilities().editsByCommand)
                if (went === NOT_PUT) state.files?.over()
                if (went !== true) return unsure(went)
              }
              // The button Enter pressed (a form's own too), when it pressed one.
              const clicked = enter ? await reached() : undefined
              if (clicked !== 'none') pressed = clicked
              break
            }
            case 'scroll': {
              const went = async (a: Parameters<typeof browseScrollScript>[0]) => { const said = await at.ask(browseScrollScript(a)); return said === null || said === NOT_PUT ? null : readBrowserAim(said) }
              let place = await went(action)
              // Words a list only loads (or draws) further down: gone on down for, until they come, there is no more, the
              // time is up, or the page writes something (the operator sees that first).
              if ('text' in action) {
                const until = Date.now() + BROWSER_BROWSE_LIMITS.scrollSeekMs
                for (let ends = 0; place && !place.ok && place.why === 'no-such-text' && ends < 2 && Date.now() < until && pageWrites === writesBefore;) {
                  if (!(await went({ to: 'down' }))) { place = null; break }
                  ends = readBrowserScrolled(await at.ask(BROWSE_SCROLLED_SCRIPT))?.result === 'moved' ? 0 : ends + 1
                  await pause(BROWSER_BROWSE_LIMITS.scrollSeekEveryMs, signal)
                  place = await went(action)
                }
              }
              if (!place) return lost()
              if (!place.ok) return refused(place.why)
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
          // Deleting can change what the site holds as a press can (a list's own delete key): waited for and told of the same way.
          const mayWrite = action.do === 'drag' || (action.do === 'key' && keyMayChangePage(action.key))
          await settle(signal, mayWrite || action.do === 'click' || action.do === 'back', at)
          if (!browseReady()) return failed()
          const done: BrowserActResult = { outcome: 'ok' }
          if (action.do === 'scroll') done.scrolled = readBrowserScrolled(await inWorld(BROWSE_SCROLLED_SCRIPT))
          // A click the page took after the first moments (a busy machine) is still told: read once more once it settled
          // (the capture stays armed until a click comes; Codex review).
          if (pressed === 'none') pressed = readBrowserPressed(await inWorld(BROWSE_CLICKED_SCRIPT, at.contents))
          if (pressed !== undefined) done.pressed = pressed
          // No click told: whether the page wrote meanwhile (so the operator does not press again blindly).
          if (pressed === 'none' || mayWrite) done.pageWrite = pageWrites > writesBefore
          // What the field holds once the page settled, against what was typed (a cut, an empty date field, a refusal).
          if (typed !== null) done.typed = typedResult(typed, readBrowserTypedValue(await inWorld(BROWSE_TYPED_VALUE_SCRIPT, at.contents)))
          // A choice too: the page may have put the select back, or taken it away.
          if (action.do === 'select') done.typed = fieldNow(action, readBrowserFieldsNow(await pages.inWorldNow(browseFieldsNowScript([action.ref]), at.contents), 1)?.[0] ?? null)
          // A press on a tick box, radio or option: what it is now (a second press would un-tick what was meant).
          if (action.do === 'click' && 'ref' in action) {
            const state = readBrowserState(await inWorld(browseStateScript(action.ref), at.contents))
            if (state) done.state = state
          }
          return result(done)
        },
        // Read only, of the page the refs are of; not read while it goes on with a held write.
        async fieldsNow(refs) {
          return browseReady() && !pages.changed() ? readBrowserFieldsNow(await pages.inWorldNow(browseFieldsNowScript(refs), operated().contents), refs.length) : null
        },
        // A write run's file (design 「ブラウザの添付」 12-23): only a stand-in of main's (zeros, inside its folder), told to the
        // run (`hold`) before it goes in — the page may send it at once. Into the file field the snapshot showed (found again
        // through DevTools by its place among the page's file fields; checked after: the field holds exactly it), into the
        // chooser the app's own press of another element opens, or dropped on a point.
        async attach(target, standIn, signal, hold) {
          const no = (why: 'moved' | 'not-file' | 'no-field' | 'failed') => ({ ok: false as const, why })
          if (!browseReady() || signal.aborted) return no('failed')
          // Files go into the window's own page only.
          if (operated() !== first || pages.changed()) return no('moved')
          const page = pages.aimed(signal)
          const lost = () => no(browseReady() && !signal.aborted ? 'moved' : 'failed')
          const root = options.standInRoot?.()
          // The checked file's real place is what goes in (a link swapped in after the check changes nothing).
          const real = root ? await isStandIn(standIn, root) : null
          if (!real) return no('failed')
          /** A file put by a chooser or a drop, held first: under the field's name, or under where it was put when it has none. */
          const elsewhere = async (field: string, put: () => Promise<boolean>, clear?: () => Promise<unknown>) => {
            const key = field || unnamedPlaceKey(target)
            // Stopped, or another page, while the place was waited for: nothing goes in.
            if (!page.still()) return lost()
            actedOnPage = true
            const done = await putHeld({ hold: () => hold(key), put, clear, stands: async () => { await settle(signal, false); return browseReady() } })
            return done === 'ok' ? { ok: true as const, field: key } : no(done)
          }
          if (typeof target !== 'number') {
            const aimed = await aimNow({ do: 'click', x: target.x, y: target.y })
            if (!page.still()) return lost()
            if (!aimed.ok) return no('not-file')
            return elsewhere('', () => dropAt(page, { x: target.x, y: target.y }, real))
          }
          const ref = target
          const at = readBrowserFileField(await page.ask(browseFileFieldScript(ref)))
          if (!page.still()) return lost()
          if (!at.ok && at.why === 'not-file') {
            const point = readBrowserPressPoint(await page.ask(browsePointScript(ref)))
            if (!point?.ok || !page.still()) return lost()
            let done: (node: number | null) => void = () => {}
            const opened = new Promise<number | null>(resolve => { done = resolve })
            chooser = done
            state.files?.over()
            const late = setTimeout(() => done(null), BROWSER_BROWSE_LIMITS.chooserMs)
            actedOnPage = true
            const node = pressAt(page, Math.round(point.x), Math.round(point.y)) ? await opened : null
            clearTimeout(late)
            chooser = null
            if (node === null) return browseReady() && !signal.aborted ? no('not-file') : no('failed')
            const about = await pageDebugger.commandAnswer('DOM.describeNode', { backendNodeId: node }) as { node?: { attributes?: unknown } } | null
            const attributes = Array.isArray(about?.node?.attributes) ? about.node.attributes as string[] : []
            const name = attributes.findIndex((a, i) => i % 2 === 0 && a === 'name')
            const set = (files: string[]) => pageDebugger.command('DOM.setFileInputFiles', { files, backendNodeId: node })
            return elsewhere(name === -1 ? '' : attributes[name + 1] ?? '', () => set([real]), () => set([]))
          }
          if (!at.ok) return at
          const doc = await pageDebugger.commandAnswer('DOM.getDocument', { depth: 0 }) as { root?: { nodeId?: unknown } } | null
          const docId = doc?.root?.nodeId
          if (typeof docId !== 'number') return no('failed')
          const found = await pageDebugger.commandAnswer('DOM.querySelectorAll', { nodeId: docId, selector: 'input[type=file i]' }) as { nodeIds?: unknown } | null
          const ids = found?.nodeIds
          const nodeId = Array.isArray(ids) && ids.length === at.count ? ids[at.index] : undefined
          if (typeof nodeId !== 'number') return no('moved')
          if (!page.still()) return lost()
          actedOnPage = true
          const sentBefore = fileWrites
          const undo = hold(at.field)
          if (!undo) return no('no-field')
          if (!(await pageDebugger.command('DOM.setFileInputFiles', { files: [real], nodeId }))) { undo(); return no('failed') }
          const size = (await fs.promises.stat(real).catch(() => null))?.size
          const stayed = size !== undefined && (await inWorld(browseFileHeldScript(ref, path.basename(real), size), page.contents)) === true
          await settle(signal, false)
          // A page that sends a file as it is chosen may empty its field at once: the file is then with a write the run
          // holds, built from the copy kept for this field, so it is not let go. Nothing sent: the field is not where it was
          // meant to go (the page moved its fields meanwhile), so it is taken out again, never left in another field.
          if (!stayed && fileWrites === sentBefore) {
            await pageDebugger.command('DOM.setFileInputFiles', { files: [], nodeId })
            undo()
            return no('moved')
          }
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
        async dropRefusedFrames() { if (browseReady()) await frames?.of.afterUnclean() },
        choices: pages.choices,
        inSiteWindow: () => operated() !== first,
        signingIn,
        closed,
      })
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
            const page = pages.aimed(signal)
            for (let left = [...lines]; left.length > 0;) {
              const answer = await page.ask(browserPointMarkScript(left))
              const [now, shown] = [readBrowserPageWords(answer), readMarkedShown(answer)]
              if (!now || lines.some(line => JSON.stringify(now.lines[line]) !== JSON.stringify(words.lines[line]))) return null
              const drawn = await capture(page)
              // One line that cannot be shown is a place nobody could confirm.
              if (!drawn || !page.still() || !shown[0]) return null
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
      if (spec.loginFrom) retitle(title)
      // The title says while the window records (the page cannot change it: page-title-updated is refused).
      const record: BrowserRecordSurface = {
        async start(observer) {
          if (closed()) return false
          const ok = await pageDebugger.record.start(observer)
          if (ok && !spec.loginFrom) retitle(`${title}${BROWSER_RECORDING_WINDOW_TITLE}`)
          return ok
        },
        async stop() {
          await pageDebugger.record.stop()
          retitle(title)
        },
        active: () => pageDebugger.record.active(),
        signingIn,
      }
      // A held window (browser-send-hold.ts): what a recording observes it through starts the hold and ends with the window.
      const holding = (): BrowserRecordSurface => {
        const settled = () => AbortSignal.timeout(BROWSER_BROWSE_LIMITS.settleMs)
        const held = heldWindow(record, {
          site: spec.site.host,
          sample: () => `${browserStartUrl(spec.site)}?acb=${randomUUID()}`,
          empty: async () => (await withoutWorker(settled())) && (await loadDocument(EMPTY_PAGE, settled())),
          cutOff: () => site.routeNowhere(),
          trySend: async url => {
            await Promise.race([
              contents.executeJavaScript(`fetch(${JSON.stringify(url)}, { method: 'POST', mode: 'no-cors' }).then(() => {}, () => {})`),
              new Promise(resolve => setTimeout(resolve, HELD_SAMPLE_MS)),
            ])
          },
          connect: () => site.route(spec.site),
          open: () => loadDocument(browserStartUrl(spec.site), settled()),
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
            if (ok) retitle(`${HELD_WINDOW_TITLES.holding} — ${spec.site.host}`)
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
        // While the AI has it, ［見る］ only shows it: the keyboard stays where it is.
        focus: () => { touch(); if (watch.see()) return; showing.toFront(); const second = pages.second(); if (second?.shown) second.showing.toFront() },
        // The app closes it: the session refuses everything at once, and no page handler
        // (beforeunload) can keep the window open.
        close() {
          revoke()
          if (!win.isDestroyed()) win.destroy()
        },
        updateSite(changed: BrowserSiteSetting) {
          if (state.contentsId !== contentsId) return
          state.site = changed
          state.helpers = helpersOf(changed)
          state.signIns = signInsOf(changed)
          void site.route(changed).catch(() => {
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
        person: since => (since === undefined ? spec.openedBy === 'person' || touched : touchedAt >= since),
        // A run that opened the window again waits for its page before entering it (agent-browser.md "The window a run needs").
        whenLoaded: signal => pageDebugger.firstLoaded(signal, RUN_WINDOW_LOAD_MS),
      }
    },

    clearPartition: partition => guards.clear(partition),
  }
}
