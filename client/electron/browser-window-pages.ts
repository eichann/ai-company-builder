// The pages of a site's window the operator works in (「ブラウザ操作」): the window's own, and the second one the site may open
// beside it. Which of the two is shown now is told here alone, and so is what goes with it: the second one's opening behind
// its own gate and its end, what was last looked at (a number or a point of it counts on no other page), and the reading of a
// page from main's own world. It takes the little it uses of a window and a page, and nothing of Electron.
import { randomUUID } from 'node:crypto'
import {
  BROWSER_BROWSE_WORLD, BROWSER_FIELD_HEADINGS_SCRIPT, BROWSER_HELD_READS_OVER_SCRIPT, BROWSER_HELD_READS_SCRIPT,
  browserHeldCallScript, browserHeldReadScript, browserHeldWaitScript, browserSnapshotFrom,
} from '../shared/browser-browse-script'
import { joinFieldHeadings, readBrowserFieldHeadings, readBrowserPageSnapshot, type BrowserActResult, type BrowserBrowseAction, type BrowserFieldHeading, type BrowserPageSnapshot } from '../shared/browser-browse'
import { BROWSER_CHOICES_SCRIPT, choicesAfter, readPageChoices, type ChoicesSeen, type PageChoices } from '../shared/browser-choices'
import { BROWSER_ENTERED_TOOK_SCRIPT, browserEnteredFromScript, browserEnteringScript, enteringOf, readBrowserEntered, readBrowserEntering, type EnteredField } from '../shared/browser-entered'
import type { HeldWritePage } from '../shared/browser-frame-writes'
import { isReadMethod, navigationAllowed } from '../shared/browser-operation'
import { BROWSER_FILLED_PLACES_SCRIPT, borderBox, closedFieldNodes, FILLED_PICTURE_LIMITS, filledPicturePlan, readFilledPlaces, type FilledPicture, type FilledPicturePlan } from '../shared/browser-filled-picture'
import { BROWSER_POINT_SCRIPT, readBrowserPageWords } from '../shared/browser-point'
import { browserRowScript, readRowPlace, type RowAt } from '../shared/browser-row-picture'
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
/**
 * How long a reading of a page whose write is held is waited for (measured on a real window: 0.7 s for 2,000 lines and two
 * frames), and how often each can be had for one action (the login is asked before the card, before the permit and in it).
 */
const HELD_READ_MS = 3_000
const HELD_READS = 6

/** The answer in place of the page's own: nothing was sent to it, so nothing was put in. */
export const NOT_PUT = 'not-put'

/** What is used of a page, beside what its gate does. */
export type SitePage = GatedPage & {
  isLoading(): boolean
  isLoadingMainFrame(): boolean
  getZoomFactor(): number
  stop(): void
  loadURL(url: string, options: { httpReferrer: PageReferrer }): Promise<void>
  executeJavaScriptInIsolatedWorld(world: number, scripts: Array<{ code: string }>): Promise<unknown>
  readonly mainFrame: { executeJavaScript(code: string): Promise<unknown> }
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

/** One reading made ready in a page: `name` is called once and known to nobody before; `came`: it was answered. */
interface HeldReading { readonly code: string; readonly name: string; came: boolean; readonly said: Promise<unknown> }

export function createSitePages<Window extends SiteWindow<Page>, Page extends SitePage>({ contents, debugger: pageDebugger, state, refuse, closed, touch, usable, title, opensSecond, elsewhere, visible, secondMade, develop }: {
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
  /** A press asked for a new window on an address that is not this site's (refused here all the same). True: kept for that site's own read. */
  elsewhere?: (url: string) => boolean
  /** The shell's windows are on the screen. */
  visible: boolean
  /** A screenshot (base64 PNG: the viewport, or the plan's own part) as the picture the plan asks for, covered and in memory only; null: none. */
  develop: (png: string, plan: FilledPicturePlan) => Exclude<FilledPicture, null | 'failed'> | null
  /** A second window was just made, not yet on the screen. */
  secondMade: () => void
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
   * them once that page is gone or does not answer. `ready`: what can still be read of it while its write is held.
   */
  interface SeenDocument {
    headings: ReadonlyMap<string, BrowserFieldHeading> | null
    ready: HeldReading[]
    /** `closedNodes` as the action now began, once the use entered something here; null: not asked. */
    closed: Promise<number[] | null> | null
  }
  /** What the operator's use entered in each document so far, the documents in the order it met them (memory only: browser-entered.ts). */
  const entered = new Map<SeenDocument, readonly EnteredField[]>()
  /** What the fields one chooses from offered when last looked at in the operator's use, by name (`choicesAfter`), and as each document last had them. */
  let choices: PageChoices = new Map()
  const choicesAt = new WeakMap<SeenDocument, PageChoices>()
  const noteChoices = (at: SeenDocument, now: ChoicesSeen) => { choices = choicesAfter(choices, now); choicesAt.set(at, choices) }
  const documents = new WeakMap<Page, SeenDocument>()
  const documentOf = (on: Page): SeenDocument => {
    const at = documents.get(on) ?? { headings: null, ready: [], closed: null }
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
  /** The press an address of another host was last told for (`elsewhere`), and the one whose address was kept. */
  let toldInput = -Infinity
  let keptInput = -Infinity
  contents.on('input-event', (_event, input) => { if (input.type === 'mouseDown' || input.type === 'rawKeyDown' || input.type === 'keyDown') lastInput = performance.now() })
  function closeSecond() {
    const s = second
    second = null
    state.second = null
    if (s && !s.win.isDestroyed()) s.win.destroy()
  }
  function openSecond(details: Asked): { title: string; opened(win: Window, own: SecondWindowState): void } | 'kept' | null {
    const gate = operatorGate
    if (!gate || !opensSecond || closed() || second?.shown || state.mode !== 'ai' || !state.aiGateReady || performance.now() - lastInput > SECOND_WINDOW_PRESS_MS) return null
    // A form sent into a new window would set out before its gate is on.
    if (details.postBody) return null
    const empty = details.url === '' || details.url === EMPTY_PAGE
    // Refused here as ever (the press is not spent), and told once for one press.
    if (!empty && !navigationAllowed(state.site!, details.url, true)) {
      if (toldInput !== lastInput) { toldInput = lastInput; if (elsewhere?.(details.url)) keptInput = lastInput }
      return keptInput === lastInput ? 'kept' : null
    }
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
        let fileCame = false
        own.fileCame = () => { fileCame = true }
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
            if (state.files && !fileCame && !c.isDestroyed()) await new Promise<void>(resolve => {
              const timer = setTimeout(resolve, SECOND_WINDOW_FILE_MS)
              own.fileCame = () => { clearTimeout(timer); setImmediate(resolve) }
              c.once('destroyed', () => { clearTimeout(timer); resolve() })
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
        secondMade()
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
  /** What this use asks of a page while a write is held: told as it begins, so no order of asking matters. */
  let heldCodes: readonly string[] = []
  const debuggerOf = (on: Page) => (on === contents ? pageDebugger : second?.contents === on ? second.debugger : null)
  const holds = (on: Page): boolean => debuggerOf(on)?.holding() === true
  /** The fields in parts of a page that no script of it can look into (closed shadow roots); null: not known. */
  const closedNodes = async (on: Page) => closedFieldNodes((await debuggerOf(on)?.commandAnswer('DOM.getDocument', { depth: -1, pierce: true }) as { root?: unknown } | null | undefined)?.root)
  /**
   * Before an action: what will be asked of the page if a form of it is held then, made ready while the page still takes
   * scripts. Not waited for: whatever the action asks of the page comes after it.
   */
  const makeReady = (on: Page) => {
    if (!operatorGate?.hold || !usable() || on.isDestroyed() || on.isLoadingMainFrame()) return
    const at = documentOf(on)
    at.closed = (entered.get(at)?.length ?? 0) > 0 ? closedNodes(on) : null
    const run = (code: string) => on.executeJavaScriptInIsolatedWorld(BROWSER_BROWSE_WORLD, [{ code }]).catch(() => null)
    void run(BROWSER_HELD_READS_SCRIPT)
    for (const code of heldCodes) void run(browserHeldReadScript(code))
    documentOf(on).ready = heldCodes.flatMap((code, i) => Array.from({ length: HELD_READS }, () => {
      const name = randomUUID()
      const reading: HeldReading = { code, name, came: false, said: run(browserHeldWaitScript(name, i)).then(said => { reading.came = true; return said }) }
      return reading
    }))
  }
  const letGo = (on: Page) => {
    const at = documents.get(on)
    if (!at || at.ready.length === 0) return
    at.ready = []
    if (!on.isDestroyed()) void on.executeJavaScriptInIsolatedWorld(BROWSER_BROWSE_WORLD, [{ code: BROWSER_HELD_READS_OVER_SCRIPT }]).catch(() => {})
  }
  /** The page the operator does something in now. */
  let acting: Page | null = null
  /** Nothing stays ready in a page once the action is over and no write of it is held. */
  const tidy = (on: Page) => { if (acting !== on && !holds(on)) letGo(on) }
  /**
   * A script that only reads, asked of a page whose write may be held: the one way to ask such a page. Electron keeps every
   * script of its own until a page has loaded, and a page whose form is held counts as loading until it is answered: there
   * the page is only given the name to call, and what was made ready in main's own world before answers. Null: not read (nothing
   * ready, no answer in time, one that came before it was called for, another document by now), never "the same" or "none".
   */
  const whileHeld = async (code: string, on: Page): Promise<unknown> => {
    if (!usable() || on.isDestroyed()) return null
    if (!holds(on) || !on.isLoadingMainFrame()) return inWorld(code, on)
    const at = documentOf(on)
    const reading = at.ready.find(r => r.code === code)
    if (!reading) return null
    at.ready = at.ready.filter(r => r !== reading)
    if (reading.came) return null
    let timer: ReturnType<typeof setTimeout> | undefined
    // A frame that is gone is refused at once, not in its promise.
    try { on.mainFrame.executeJavaScript(browserHeldCallScript(reading.name)).catch(() => {}) } catch { return null }
    const said = await Promise.race([reading.said, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), HELD_READ_MS) })])
    clearTimeout(timer)
    return usable() && documents.get(on) === at ? said : null
  }
  /**
   * What a page says of itself now, asked only where it can answer at once: null of one loading behind its own held write,
   * where nothing is asked at all (only `heldPage` and the login's mark are asked there, by `whileHeld`).
   */
  const inWorldNow = async (code: string, on: Page): Promise<unknown> => (!on.isDestroyed() && holds(on) && on.isLoadingMainFrame() ? null : inWorld(code, on))
  /** After an action: what it changed on its page, or on the one its window closed over. */
  const noteEntered = async (on: Page, at: SeenDocument, words: string) => {
    if (!usable()) return
    const closed = on.isDestroyed()
    const page = closed ? operated().contents : on
    const doc = closed ? documentOf(page) : at
    const now = readBrowserEntered(await inWorldNow(closed ? browserEnteredFromScript(words) : BROWSER_ENTERED_TOOK_SCRIPT, page))
    if (now && documents.get(page) === doc) entered.set(doc, now)
  }
  const readFields = async (read: (code: string) => Promise<unknown>) => {
    const text = await read(BROWSER_FIELD_HEADINGS_SCRIPT)
    return typeof text === 'string' ? readBrowserFieldHeadings(text) : null
  }
  /** The number after the last one given in this window, whichever page or window of the site it was on: none is given twice. */
  let nextRef = 0
  const readSnapshot = async (ask: (code: string) => Promise<unknown>): Promise<BrowserPageSnapshot | null> => {
    const text = await ask(browserSnapshotFrom(nextRef))
    const page = state.site ? readBrowserPageSnapshot(text, state.site.host) : null
    for (const e of page?.elements ?? []) nextRef = Math.max(nextRef, e.ref + 1)
    return page
  }
  /**
   * That part of a page as drawn, with what stands where asked before and after it: a page that moved meanwhile is taken
   * once more, then none is. Nothing of the page is changed, and nothing of the write waits for it but its card.
   */
  /** The boxes of the fields no script can look into; null: they are not all known, and no picture is taken past them. */
  const closedBoxes = async (on: Page) => {
    const nodes = await closedNodes(on)
    if (!nodes || (nodes.length > 0 && on.getZoomFactor() !== 1)) return null
    const boxes = await Promise.all(nodes.map(async backendNodeId => borderBox(await debuggerOf(on)?.commandAnswer('DOM.getBoxModel', { backendNodeId }))))
    return boxes.every(b => b !== null) ? boxes : null
  }
  const pictureOf = async (on: Page, at: SeenDocument, read: (code: string) => Promise<unknown>, sent: ReadonlySet<string>): Promise<FilledPicture> => {
    const held = debuggerOf(on)
    // The fields no script can look into; null: they are not all known, and no picture is taken past them.
    const closed = async () => {
      // A page whose form is held answers nothing of itself: what was seen before the action, enough when there is none.
      if (on.isLoadingMainFrame()) return (await at.closed)?.length === 0 ? [] : null
      return closedBoxes(on)
    }
    const planned = async () => {
      const seen = readFilledPlaces(await read(BROWSER_FILLED_PLACES_SCRIPT))
      if (!seen || seen.fields.length === 0) return seen && { places: seen, plan: null }
      const more = await closed()
      if (!more) return null
      const places = { ...seen, covers: [...seen.covers, ...more] }
      return { places, plan: filledPicturePlan(places, sent) }
    }
    for (let tries = 0; held && tries < 2; tries++) {
      const before = await planned()
      if (!before) return 'failed'
      const { places, plan } = before
      if (plan === null || plan === 'failed') return plan
      const [x, y, width, height] = plan.part
      // A zoomed page's own pixels are not the drawing's: only its screen is taken then.
      if (plan.beyond && on.getZoomFactor() !== 1) return 'failed'
      const answer = await held.commandAnswer('Page.captureScreenshot', {
        format: 'png', captureBeyondViewport: plan.beyond, ...(plan.beyond ? { clip: { x: x + places.scroll[0], y: y + places.scroll[1], width, height, scale: 1 } } : {}),
      }) as { data?: unknown } | null
      if (typeof answer?.data !== 'string') return 'failed'
      const after = await planned()
      if (!usable() || on.isDestroyed() || documents.get(on) !== at) return 'failed'
      if (JSON.stringify(after?.places) === JSON.stringify(places)) return develop(answer.data, plan) ?? 'failed'
    }
    return 'failed'
  }
  /** The page a held write came from. */
  const heldPage = (on: Page): HeldWritePage => {
    const at = documentOf(on)
    const read = (code: string) => whileHeld(code, on)
    return {
      async headings() {
        const now = await readFields(read)
        // Gone, not answering, or another page by now: as that page was last seen.
        return now === null || documents.get(on) !== at ? at.headings : joinFieldHeadings(at.headings, now)
      },
      async entered() {
        const now = readBrowserEntered(await read(BROWSER_ENTERED_TOOK_SCRIPT))
        if (now && documents.get(on) === at) entered.set(at, now)
        // The same field on a later page is the later one's; one of another page is not on this one.
        const all = new Map([...entered].flatMap(([d, fields]) => fields.map(f => [f.key, { ...f, here: f.here && d === at }] as const)))
        return now === null && all.size === 0 ? null : [...all.values()]
      },
      async choices() {
        const now = readPageChoices(await read(BROWSER_CHOICES_SCRIPT))
        const was = choicesAt.get(at) ?? new Map()
        // Gone by now: as that page was last seen.
        if (documents.get(on) !== at || on.isDestroyed()) return new Map(was)
        if (now) noteChoices(at, now)
        return now ? new Map(choices) : was.size === 0 && choices.size === 0 ? new Map() : null
      },
      async picture(sent) {
        let timer: ReturnType<typeof setTimeout> | undefined
        // One that comes later is dropped: nobody waits for it any more.
        return Promise.race([
          pictureOf(on, at, read, sent).catch(() => 'failed' as const),
          new Promise<'failed'>(resolve => { timer = setTimeout(() => resolve('failed'), FILLED_PICTURE_LIMITS.ms) }),
        ]).finally(() => clearTimeout(timer))
      },
      behind: () => !on.isDestroyed() && operated().contents !== on,
      gone: () => on.isDestroyed(),
      siteWindow: on !== contents,
      snapshot: () => readSnapshot(read),
      words: async () => readBrowserPageWords(await read(BROWSER_POINT_SCRIPT)),
      window: on,
    }
  }
  /** The document the operator was last shown: its numbers and points mean nothing on another one. */
  let shownDocument: SeenDocument | null = null
  /** The row an element of the page shown stands in (browser-row-picture.ts): its own box alone, the same before and after the picture. */
  const rowPicture = async (named: RowAt): Promise<{ jpeg: Uint8Array; text: string } | null> => {
    const { contents: on, debugger: held } = operated()
    const at = documentOf(on)
    const still = () => usable() && !on.isDestroyed() && operated().contents === on && documentOf(on) === at && shownDocument === at
    const look = async () => {
      if (!still()) return null
      const row = readRowPlace(await inWorld(browserRowScript(named), on))
      const closed = row && await closedBoxes(on)
      return row && closed ? { ...row, covers: [...row.covers, ...closed] } : null
    }
    const before = await look()
    if (!before) return null
    const answer = await held.commandAnswer('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }) as { data?: unknown } | null
    if (typeof answer?.data !== 'string' || JSON.stringify(await look()) !== JSON.stringify(before) || !still()) return null
    // A pixel inside its box on every side: no neighbouring row's edge is taken.
    const [x, y, w, h] = before.box
    const drawn = develop(answer.data, { view: before.view, part: [x + 1, y + 1, w - 2, h - 2], beyond: false, lines: [], covers: before.covers, missing: 0 })
    return drawn ? { jpeg: Buffer.from(drawn.screen.base64, 'base64'), text: before.text } : null
  }
  return {
    first, operated, inWorld, inWorldNow, whileHeld, heldPage, closeSecond, rowPicture,
    /** No write of that page is held any more. */
    heldOver: tidy,
    /** One action of the operator, with what may be asked of its page while a write is held made ready before it. */
    async during<T>(action: () => Promise<T>, does?: BrowserBrowseAction): Promise<T> {
      // A page still loading takes nothing yet, the action's own scripts neither.
      if (operatorGate?.hold && usable()) await loaded(operated().contents)
      const on = operated().contents
      const at = documentOf(on)
      const entering = operatorGate?.hold && does ? enteringOf(does) : null
      const before = entering && readBrowserEntering(await inWorldNow(browserEnteringScript(entering), on))
      if (before) entered.set(at, before.fields)
      makeReady(on)
      acting = on
      try { return await action() } finally {
        if (before) await noteEntered(on, at, before.words)
        acting = null
        tidy(on)
      }
    },
    beside: openSecond,
    /** The second window while there is one, its page there or not. */
    second: (): SecondPage<Page> | null => second,
    /** It with its window: what the watch covers. */
    secondWindow: () => second && { win: second.win, showing: second.showing, contents: second.contents, shown: second.shown },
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
    /** The operator's use of the window begins, held by `gate`; `asks`: what `whileHeld` is asked in it beside a held write's own page. */
    begin(gate: PageGate<Page>, asks: readonly string[]) {
      operatorGate = gate
      heldCodes = [BROWSER_FIELD_HEADINGS_SCRIPT, BROWSER_POINT_SCRIPT, BROWSER_ENTERED_TOOK_SCRIPT, BROWSER_CHOICES_SCRIPT, BROWSER_FILLED_PLACES_SCRIPT, ...asks]
      entered.clear()
      choices = new Map()
      // A press before this use is not one in it.
      lastInput = -Infinity
      shownDocument = null
      toldSecond = false
    },
    /** It is over. */
    end() {
      operatorGate = null
      entered.clear()
      closeSecond()
    },
    /** The page shown now, looked at: its numbers and points count until another one is shown. */
    async look(): Promise<BrowserPageSnapshot | null> {
      const read = async () => {
        const page = operated().contents
        const at = documentOf(page)
        return { page, at, seen: await Promise.all([readSnapshot(code => inWorld(code, page)), readFields(code => inWorld(code, page)), operatorGate?.hold ? inWorld(BROWSER_CHOICES_SCRIPT, page).then(readPageChoices) : null]) }
      }
      let { page, at, seen } = await read()
      // Another page came while this one was read: which of them the words are of is not known, so once more.
      if (operated().contents !== page || documentOf(page) !== at) ({ page, at, seen } = await read())
      const [shown, fields, offered] = seen
      if (offered) noteChoices(at, offered)
      if (fields && documents.get(page) === at) at.headings = joinFieldHeadings(at.headings, fields)
      shownDocument = at
      return shown
    },
    /** What the fields one chooses from offered in the operator's use (kept until the next one begins). */
    choices: () => new Map(choices),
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
