// The AI at work in a site's window, as the person sees it. While the AI has a window, a layer of ACB's own lies over its
// page: a bright glow around it, a line saying who is operating, and a pointer, there from the start, that goes to where the
// AI acts and stays there until it acts again. Once the person pressed ［見る］, each action waits for the pointer. The layer takes the person's mouse and the window takes no keyboard, so nothing of theirs gets into
// the run; both end when the window is theirs again. The layer is another page in another view: the site's page cannot
// read it, the AI's pictures of the page do not hold it, and the AI's own input goes to the site's page directly, under it.
// No Electron here (browser-window-guards.ts makes the view); shown and raised only by browser-window-show.ts.
import tokens from '../../shared/design-tokens/tokens.json'
import { readBrowserPressPoint, type BrowserBrowseAction } from '../shared/browser-browse'
import { browsePointScript } from '../shared/browser-browse-script'
import type { WindowShowing } from './browser-window-show'

/** How long the pointer takes to get there; the action starts after it, only while the person watches. */
export const GLIDE_MS = 400

export const WATCH_WORDS = 'AI が操作しています（この間、この窓は触れません）'

type Tokens = { primitive: Record<string, Record<string, { $value: string }>>; semantic: { light: Record<string, { $value: string }>; scale: Record<string, { $value: string }> } }
const t = tokens as unknown as Tokens
function token(group: 'light' | 'scale', name: string): string {
  let value = t.semantic[group][name]!.$value
  for (let ref; (ref = /^\{primitive\.([^.]+)\.([^}]+)\}$/.exec(value));) value = t.primitive[ref[1]!]![ref[2]!]!.$value
  return value
}

/** The layer's whole page: the glow, the line, the pointer (in the middle until the first `go`, its tip at the point). */
export function watchCoverPage(): string {
  const primary = token('light', 'color-primary')
  const paper = token('light', 'color-surface-raised')
  // The primary colour as light: its own hue, brighter and more vivid than a button's fill.
  const light = `oklch(from ${primary} .68 .19 h)`
  const lit = (percent: number) => `color-mix(in srgb, ${light} ${percent}%, transparent)`
  return `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;height:100%;overflow:hidden;background:transparent;cursor:default;user-select:none}
#glow{position:fixed;inset:0;box-shadow:inset 0 0 0 4px ${light},inset 0 0 14px 6px ${lit(75)},inset 0 0 44px 12px ${lit(50)}}
#line{position:fixed;left:50%;bottom:${token('scale', 'space-5')};transform:translateX(-50%);white-space:nowrap;padding:${token('scale', 'space-2')} ${token('scale', 'space-3')};border-radius:${token('scale', 'radius-control')};border:1px solid ${light};background:${token('light', 'color-selected-bg')};color:${token('light', 'color-selected-text')};font:${token('scale', 'font-size-small')} ${token('scale', 'font-family-body')}}
#at{position:fixed;left:0;top:0;transform:translate(50vw,50vh);transition:transform ${GLIDE_MS}ms ease-in-out}
#halo,#ring{position:absolute;border-radius:50%}
#halo{left:-26px;top:-22px;width:76px;height:76px;background:radial-gradient(closest-side,${lit(65)},${lit(30)} 55%,transparent)}
#at svg{position:absolute;left:-2px;top:-2px;fill:${paper};stroke:${light};stroke-width:2.2;stroke-linejoin:round;filter:drop-shadow(0 0 3px ${light}) drop-shadow(0 1px 2px ${primary})}
#ring{left:-28px;top:-28px;width:56px;height:56px;box-sizing:border-box;border:4px solid ${light};background:${lit(35)};opacity:0}
#ring.on{animation:ring 600ms ease-out ${GLIDE_MS}ms}
@keyframes ring{from{opacity:1;transform:scale(.3)}to{opacity:0;transform:scale(1)}}
@media (prefers-reduced-motion:reduce){#at{transition:none}#ring.on{animation:none}}
</style><div id="glow"></div><div id="line">${WATCH_WORDS}</div>
<div id="at"><div id="halo"></div><div id="ring"></div><svg width="36" height="44" viewBox="0 0 36 44"><path d="M2 2v30l8-7.200 5.600 13.600 6.400-2.700-5.600-13.300h11.200z"/></svg></div>
<script>function go(x,y){const at=document.getElementById('at'),ring=document.getElementById('ring');at.style.transform='translate('+x+'px,'+y+'px)';ring.classList.remove('on');ring.getBoundingClientRect();ring.classList.add('on')}</script>`
}

/**
 * Where the action about to be done will find its element, only to draw at: the action's own script, asked right after this
 * one, scrolls it into view, so its place is read a frame later. It changes nothing in the page and leaves the check of a
 * press alone (`browsePointScript` arms it, so that one is never asked beside an action). Null: gone, or not in view.
 */
const placeScript = (ref: number): string => `(async () => {
  const el = (window.__acbBrowse || [])[${JSON.stringify(ref)}]
  if (!el) return null
  await new Promise(resolve => requestAnimationFrame(resolve))
  const r = el.getBoundingClientRect()
  const x = r.left + r.width / 2, y = r.top + r.height / 2
  return el.isConnected && r.width > 0 && x >= 0 && y >= 0 && x <= innerWidth && y <= innerHeight ? JSON.stringify({ ok: true, x, y }) : null
})()`

/** What is used of the view the layer is drawn in. */
export interface CoverView {
  setBounds(bounds: { x: number; y: number; width: number; height: number }): void
  setBackgroundColor(color: string): void
  readonly webContents: { loadURL(url: string): Promise<unknown>; executeJavaScript(code: string): Promise<unknown>; close(): void }
}

/** What is used of a site's window here. */
export interface CoveredWindow<View> {
  isDestroyed(): boolean
  isFocused(): boolean
  blur(): void
  setFocusable(focusable: boolean): void
  setResizable(resizable: boolean): void
  getContentSize(): number[]
  on(event: 'resize' | 'closed', listener: () => void): unknown
  removeListener(event: 'resize' | 'closed', listener: () => void): unknown
  readonly contentView: { addChildView(view: View): void; removeChildView(view: View): void }
}

/** A window of the site as it is now, with the page in it. */
export interface WatchTarget<View> {
  win: CoveredWindow<View>
  showing: Pick<WindowShowing, 'toWatch'>
  contents: { getZoomFactor(): number }
  /** A page has come in it: an empty window is never brought up. */
  shown: boolean
}

export function createWindowWatch<View extends CoverView>({ windows, makeCover, glide = () => new Promise<void>(resolve => setTimeout(resolve, GLIDE_MS)) }: {
  /** The site's windows now: its own, then the one it opened beside itself. */
  windows: () => ReadonlyArray<WatchTarget<View>>
  makeCover: () => View
  glide?: () => Promise<void>
}) {
  let ai = false
  /** The person pressed ［見る］ while the AI had a window, and has not taken the window into their own hands since. */
  let watched = false
  const covers = new Map<CoveredWindow<View>, { view: View; brought: boolean; end(): void }>()
  const cover = ({ win }: WatchTarget<View>) => {
    if (covers.has(win) || win.isDestroyed()) return
    const view = makeCover()
    const fit = () => {
      const [width = 0, height = 0] = win.getContentSize()
      view.setBounds({ x: 0, y: 0, width, height })
    }
    const end = () => {
      covers.delete(win)
      if (!win.isDestroyed()) {
        win.removeListener('resize', fit)
        win.removeListener('closed', end)
        win.contentView.removeChildView(view)
        win.setFocusable(true)
        win.setResizable(true)
      }
      view.webContents.close()
    }
    covers.set(win, { view, brought: false, end })
    win.setFocusable(false)
    win.setResizable(false)
    // One the person was typing in when the AI took it: its keys go nowhere in the page from here.
    if (win.isFocused()) win.blur()
    view.setBackgroundColor('#00000000')
    view.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(watchCoverPage())}`).catch(() => { /* closed */ })
    win.contentView.addChildView(view)
    fit()
    win.on('resize', fit)
    win.on('closed', end)
  }
  /** Each window the AI has is covered (also one the site has opened since), and brought up once for the person watching. */
  const sync = () => {
    if (!ai) return
    for (const target of windows()) {
      cover(target)
      const covered = covers.get(target.win)
      if (!covered || !watched || !target.shown || covered.brought) continue
      covered.brought = true
      target.showing.toWatch()
    }
  }

  return {
    /** Told of every change of who has the window. */
    mode(mode: 'ai' | 'human') {
      ai = mode === 'ai'
      if (ai) sync()
      else for (const { end } of [...covers.values()]) end()
    },
    /** A window the site has just made: covered before it is on the screen. */
    sync,
    /** The person's ［見る］: true when the AI has the window (it is then only shown, without the keyboard); false: theirs to use. */
    see(): boolean {
      if (!ai) return false
      watched = true
      for (const covered of covers.values()) covered.brought = false
      sync()
      return true
    },
    /** The person has the window in their own hands: the next run is not watched unless they ask again. */
    tookIt() { if (!ai) watched = false },
    /**
     * `act`, with the pointer drawn where it acts: gone there first when the person watches; unwatched, `act` starts in this
     * very call and the pointer goes there meanwhile. The point is only asked to draw with: `act` finds and checks its own
     * place, as ever. An action at no place of its own (a key, a wait, another page) leaves the pointer where it was.
     */
    before<T>(action: BrowserBrowseAction, page: () => { contents: unknown; ask(code: string): Promise<unknown> } | null, act: () => Promise<T>): Promise<T> {
      sync()
      const ref = (action.do === 'click' || action.do === 'type' || action.do === 'select') && 'ref' in action ? action.ref : undefined
      const spot = 'x' in action && action.x !== undefined && action.y !== undefined ? { x: action.x, y: action.y } : null
      if (!ai || (ref === undefined && !spot)) return act()
      const show = async () => {
        const on = page()
        // Another page than the one the AI looked at: its numbers and points mean nothing there, and `act` refuses it.
        if (!on) return
        const at = ref === undefined ? spot : readBrowserPressPoint(await on.ask(watched ? browsePointScript(ref) : placeScript(ref)))
        const target = windows().find(w => w.contents === on.contents)
        const view = target && covers.get(target.win)?.view
        if (!at || !('x' in at) || !target || !view) return
        const zoom = target.contents.getZoomFactor()
        const go = (x: number, y: number) => { view.webContents.executeJavaScript(`go(${Math.round(x * zoom)},${Math.round(y * zoom)})`).catch(() => { /* closed */ }) }
        go(at.x, at.y)
        if (watched) await glide()
        // A drag: on to where it is let go, while it is made.
        if (action.do === 'drag') go(action.toX, action.toY)
      }
      // A pointer that could not be drawn never keeps the work from being done.
      const drawn = show().catch(() => {})
      return watched ? drawn.then(act) : act()
    },
  }
}
