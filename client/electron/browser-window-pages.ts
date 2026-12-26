// The pages of a site's window the operator works in (「ブラウザ操作」): the window's own, and the second one the site may open
// beside it. Which of the two is shown now is told here alone, and so is what goes with it: the second one's opening behind
// its own gate and its end, what was last looked at (a number or a point of it counts on no other page), and the reading of a
// page from main's own world. It takes the little it uses of a window and a page, and nothing of Electron.
import { BROWSER_FIELD_HEADINGS_SCRIPT, BROWSER_BROWSE_WORLD, BROWSER_SNAPSHOT_SCRIPT } from '../shared/browser-browse-script'
import { joinFieldHeadings, readBrowserFieldHeadings, readBrowserPageSnapshot, type BrowserActResult, type BrowserFieldHeading, type BrowserPageSnapshot } from '../shared/browser-browse'
import type { HeldWritePage } from '../shared/browser-frame-writes'
import { isReadMethod, navigationAllowed } from '../shared/browser-operation'
import { BROWSER_POINT_SCRIPT, readBrowserPageWords } from '../shared/browser-point'
import { createPageDebugger, type GatedPage, type PageDebugger, type PageGate } from './browser-window-gate'
import type { SecondWindowState, SessionState } from './browser-window-guards'
import { windowShowing, type ShowableWindow, type WindowShowing } from './browser-window-show'

/** The empty page a window has before its first one. */
export const EMPTY_PAGE = 'about:blank'
/** The site's own window opens within this long after a real press (Chromium's own span for one press), and its gate is on within the next. */
const SECOND_WINDOW_PRESS_MS = 5_000
const SECOND_WINDOW_GATE_MS = 10_000
/** A first page broken off may be a file on its way: the browser says so within this long, and of a window gone by then it names none. */
const SECOND_WINDOW_FILE_MS = 1_000
/** How long a script of main's own world is waited for. */
const SCRIPT_MS = 5_000

/** The answer in place of the page's own: nothing was sent to it, so nothing was put in. */
export const NOT_PUT = 'not-put'

/** What is used of a page, beside what its gate does. */
export type SitePage = GatedPage & {
  readonly session: { once(event: 'will-download', listener: () => void): unknown; removeListener(event: 'will-download', listener: () => void): unknown }
  isLoading(): boolean
  isLoadingMainFrame(): boolean
  stop(): void
  loadURL(url: string, options: { httpReferrer: PageReferrer }): Promise<void>
  executeJavaScriptInIsolatedWorld(world: number, scripts: Array<{ code: string }>): Promise<unknown>
  on(event: 'did-navigate', listener: (event: unknown, url: string) => void): unknown
  on(event: 'did-fail-load', listener: (event: unknown, code: number, words: string, url: string, isMainFrame: boolean) => void): unknown
  on(event: 'input-event', listener: (event: unknown, input: { type: string }) => void): unknown
  on(event: 'will-prevent-unload', listener: (event: { preventDefault(): void }) => void): unknown
  once(event: 'did-stop-loading' | 'destroyed', listener: () => void): unknown
  removeListener(event: 'did-stop-loading' | 'destroyed', listener: () => void): unknown
}
/** What is used of a window. */
export interface SiteWindow<Page extends SitePage> extends ShowableWindow {
  readonly webContents: Page
  destroy(): void
  on(event: 'page-title-updated', listener: (event: { preventDefault(): void }) => void): unknown
  on(event: 'closed', listener: () => void): unknown
}
/** The page a window was asked from, handed on as it came. */
interface PageReferrer {
  url: string
  policy: 'default' | 'unsafe-url' | 'no-referrer-when-downgrade' | 'no-referrer' | 'origin' | 'strict-origin-when-cross-origin' | 'same-origin' | 'strict-origin'
}
/** What the site asks a window with. */
interface Asked { url: string; referrer: PageReferrer; postBody?: unknown }

/** The page the operator works in, with the gate that holds it. */
export interface OperatedPage<Page extends SitePage> { readonly contents: Page; readonly debugger: PageDebugger<Page> }

/** That page as an action or a picture was begun on it. */
export interface AimedPage<Page extends SitePage> extends OperatedPage<Page> {
  /** Nothing ended it, and this page is the one shown, not gone on to another document. */
  still(): boolean
  /**
   * A script of main's own world in that page, only while it is `still` and not loading: `not-put` when it never ran, null
   * when it was sent and gave no answer (what it does may be done).
   */
  ask(code: string): Promise<unknown>
}

export interface SecondPage<Page extends SitePage> extends OperatedPage<Page> {
  readonly showing: WindowShowing
  /** A page of the site has come in it: from then on it is the one the operator is shown. */
  readonly shown: boolean
  /** Its gate is on and its first page has come or failed (it may still be empty, for the site to give it an address later). */
  readonly settled: boolean
}

export function createSitePages<Window extends SiteWindow<Page>, Page extends SitePage>({ contents, debugger: pageDebugger, state, refuse, closed, touch, usable, title, opensSecond, visible }: {
  /** The window's own page and its gate. */
  contents: Page
  debugger: PageDebugger<Page>
  state: SessionState
  refuse: Parameters<typeof createPageDebugger>[2]
  /** The window is gone, or no longer has the session. */
  closed: () => boolean
  /** The person did something to a window of the site. */
  touch: () => void
  /** The operator has the window and the gate holds it: a page is read then only. */
  usable: () => boolean
  /** The second window's title. */
  title: string
  /** Whether the site may open a second window at all. */
  opensSecond: boolean
  /** The shell's windows are on the screen. */
  visible: boolean
}) {
  /**
   * The site's own second window (a page or a picker it opens beside itself): one at a time, only while the operator has
   * the window, only from a real press there (the AI's or the person's), only on the operated host. It shares the login
   * and every guard: judged by a state of its own that is nothing without the first window's gate, no request of it
   * leaves before its own gate is on (the session's request hook, browser-window-guards.ts), and its writes are held for the
   * same run. It opens no other window.
   */
  let second: ({ -readonly [K in keyof SecondPage<Page>]: SecondPage<Page>[K] } & { win: Window }) | null = null
  /** The gate the operator's use holds the window with; null outside of it. */
  let operatorGate: PageGate<Page> | null = null
  /** Whether the operator was told that the second window is what it is shown. */
  let toldSecond = false
  /**
   * The document each window shows now, one object for as long as it is there: another one comes with a move to another page
   * (`did-navigate`; to an error page, `did-fail-load`), and what was seen of the one before counts on it no more. A move within the page (the History API, a
   * `#`) keeps it: there each element is asked whether it is still what was seen (browser-browse-script.ts `same`).
   * `headings`: what it called its fields when the operator last looked (no value; memory only): a held write's card needs
   * them once that page is gone or does not answer.
   */
  interface SeenDocument { headings: ReadonlyMap<string, BrowserFieldHeading> | null }
  const documents = new WeakMap<Page, SeenDocument>()
  const documentOf = (on: Page): SeenDocument => {
    const at = documents.get(on) ?? { headings: null }
    documents.set(on, at)
    return at
  }
  const watchDocument = (on: Page) => {
    on.on('did-navigate', () => documents.delete(on))
    // A load only broken off (-3, ERR_ABORTED) leaves the page where it is.
    on.on('did-fail-load', (_event, code, _words, _url, isMainFrame) => { if (isMainFrame && code !== -3) documents.delete(on) })
  }
  watchDocument(contents)
  /** The last real press or key in the first window (a page's script makes none). */
  let lastInput = -Infinity
  contents.on('input-event', (_event, input) => { if (input.type === 'mouseDown' || input.type === 'rawKeyDown' || input.type === 'keyDown') lastInput = performance.now() })
  function closeSecond() {
    const s = second
    second = null
    state.second = null
    if (s && !s.win.isDestroyed()) s.win.destroy()
  }
  function openSecond(details: Asked): { title: string; opened(win: Window, own: SecondWindowState): void } | null {
    const gate = operatorGate
    if (!gate || !opensSecond || closed() || second?.shown || state.mode !== 'ai' || !state.aiGateReady || performance.now() - lastInput > SECOND_WINDOW_PRESS_MS) return null
    // A form sent into a new window would set out before its gate is on.
    if (details.postBody) return null
    const empty = details.url === '' || details.url === EMPTY_PAGE
    if (!empty && !navigationAllowed(state.site!, details.url, true)) return null
    // One window for one press.
    lastInput = -Infinity
    return {
      title,
      opened: (w, own) => {
        const c = w.webContents
        // Its going (a picker that saves and closes) is not the run's: what it holds is still the run's to decide, and its
        // original cannot go. Only one that may have gone out ends the sending, as in the first window.
        const hold = gate.hold && { ...gate.hold, hooks: { ...gate.hold.hooks, detached: (mayHaveGone: boolean) => { if (mayHaveGone) gate.hold?.hooks.detached?.(true) } } }
        // Never two: one still empty gives way.
        closeSecond()
        const page = { win: w, showing: windowShowing(w, { openedBy: 'ai', place: () => null }), contents: c, debugger: createPageDebugger(c, own, refuse, { alive: true }), shown: false, settled: false }
        second = page
        state.second = own
        // A move that begins before the gate is on is stopped unasked, whenever its request comes (`moveStopped`), and opened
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
            // Whoever takes a file has to be told which window brought it: this one stays until then, and
            // is not closed inside the browser's own event for the file.
            if (state.files && !c.isDestroyed()) await new Promise<void>(resolve => {
              let timer: ReturnType<typeof setTimeout> | undefined
              // Kept: a page that is gone has no session to ask for.
              const ses = c.session
              const over = () => { clearTimeout(timer); ses.removeListener('will-download', over); setImmediate(resolve) }
              timer = setTimeout(over, SECOND_WINDOW_FILE_MS)
              ses.once('will-download', over)
              c.once('destroyed', over)
            })
            // Its first page never came (refused, offline): no empty window is left in the operator's way.
            if (second === page && !page.shown && mine === opening) closeSecond()
          }
          page.settled = !own.movedEarly
        }
        own.moveStopped = (method, url) => {
          // Broken off, not failed: an error page would come in the window's place, and the site's hold on it would be gone.
          if (!c.isDestroyed()) c.stop()
          if (!isReadMethod(method)) { setImmediate(() => { if (second === page) closeSecond() }); return }
          waiting = url
          if (gated) void openWaiting()
        }
        watchDocument(c)
        c.on('did-navigate', (_event, url) => { if (url !== '' && url !== EMPTY_PAGE) page.shown = true })
        let late: ReturnType<typeof setTimeout> | undefined
        const ready = Promise.race([
          page.debugger.setMode('ai', { ...gate, ...(hold ? { hold } : {}) }).then(() => own.aiGateReady, () => false),
          new Promise<boolean>(resolve => { late = setTimeout(() => resolve(false), SECOND_WINDOW_GATE_MS) }),
        ]).finally(() => clearTimeout(late))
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
        if (visible) page.showing.first()
      },
    }
  }
  /** The page the operator works in: the site's second window while one is open, else the window's own. */
  const first: OperatedPage<Page> = { contents, debugger: pageDebugger }
  const operated = (): OperatedPage<Page> => (second?.shown && !second.contents.isDestroyed() ? second : first)
  const inWorld = async (code: string, on: Page = operated().contents): Promise<unknown> => {
    if (!usable() || on.isDestroyed()) return null
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        on.executeJavaScriptInIsolatedWorld(BROWSER_BROWSE_WORLD, [{ code }]),
        new Promise(resolve => { timer = setTimeout(() => resolve(null), SCRIPT_MS) }),
      ])
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }
  /** The page itself has loaded (true), or not within the time a script is given (Electron keeps a script until then). */
  const loaded = async (on: Page): Promise<boolean> => {
    if (on.isDestroyed() || !on.isLoadingMainFrame()) return true
    await new Promise<void>(resolve => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const done = () => {
        clearTimeout(timer)
        on.removeListener('did-stop-loading', done)
        on.removeListener('destroyed', done)
        resolve()
      }
      timer = setTimeout(done, SCRIPT_MS)
      on.once('did-stop-loading', done)
      on.once('destroyed', done)
    })
    return on.isDestroyed() || !on.isLoadingMainFrame()
  }
  const readFields = async (on: Page) => {
    const text = await inWorld(BROWSER_FIELD_HEADINGS_SCRIPT, on)
    return typeof text === 'string' ? readBrowserFieldHeadings(text) : null
  }
  const heldPage = (on: Page): HeldWritePage => {
    const at = documentOf(on)
    return {
      async headings() {
        const now = await readFields(on)
        // Gone, not answering, or another page by now: as that page was last seen.
        return now === null || documents.get(on) !== at ? at.headings : joinFieldHeadings(at.headings, now)
      },
      behind: () => !on.isDestroyed() && operated().contents !== on,
      gone: () => on.isDestroyed(),
      siteWindow: on !== contents,
      snapshot: async () => { const text = await inWorld(BROWSER_SNAPSHOT_SCRIPT, on); return state.site ? readBrowserPageSnapshot(text, state.site.host) : null },
      words: async () => readBrowserPageWords(await inWorld(BROWSER_POINT_SCRIPT, on)),
      window: on,
    }
  }
  /** The document the operator was last shown: its numbers and points mean nothing on another one. */
  let shownDocument: SeenDocument | null = null
  return {
    first, operated, inWorld, heldPage, closeSecond,
    beside: openSecond,
    /** The second window while there is one, its page there or not. */
    second: (): SecondPage<Page> | null => second,
    /**
     * The page shown now, for one action or picture (ended by `signal`, or with the operator's use). What waited in between
     * asks `still` again; whatever goes into the page does by itself (`ask`, browser-window-input.ts).
     */
    aimed(signal?: AbortSignal): AimedPage<Page> {
      const { contents: on, debugger: held } = operated()
      const at = documentOf(on)
      const still = () => usable() && !signal?.aborted && operated().contents === on && documentOf(on) === at
      return { contents: on, debugger: held, still, ask: async code => (await loaded(on) && still() ? inWorld(code, on) : NOT_PUT) }
    },
    /** The operator's use of the window begins, held by `gate`. */
    begin(gate: PageGate<Page>) {
      operatorGate = gate
      // A press before this use is not one in it.
      lastInput = -Infinity
      shownDocument = null
      toldSecond = false
    },
    /** It is over. */
    end() {
      operatorGate = null
      closeSecond()
    },
    /** The page shown now, looked at: its numbers and points count until another one is shown. */
    async look(): Promise<BrowserPageSnapshot | null> {
      const read = async () => {
        const page = operated().contents
        const at = documentOf(page)
        return { page, at, seen: await Promise.all([inWorld(BROWSER_SNAPSHOT_SCRIPT, page), readFields(page)]) }
      }
      let { page, at, seen } = await read()
      // Another page came while this one was read: which of them the words are of is not known, so once more.
      if (operated().contents !== page || documentOf(page) !== at) ({ page, at, seen } = await read())
      const [text, fields] = seen
      if (fields && documents.get(page) === at) at.headings = joinFieldHeadings(at.headings, fields)
      shownDocument = at
      return state.site ? readBrowserPageSnapshot(text, state.site.host) : null
    },
    /** Another page is shown than the one last looked at. */
    changed: () => shownDocument !== null && shownDocument !== documentOf(operated().contents),
    /** Which window is shown, when the operator was not told yet; it is now. */
    newlyShown(): BrowserActResult['window'] {
      const inSecond = operated() !== first
      const window = inSecond === toldSecond ? undefined : inSecond ? 'site-opened-new-window-now-shown' as const : 'new-window-closed-first-window-shown' as const
      toldSecond = inSecond
      return window
    },
  }
}
