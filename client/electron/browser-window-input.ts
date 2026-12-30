// The real input into a site's page (「ブラウザ操作」), and the one place that makes any: a press, a drag, a key and words, taken
// by the page as a person's (tests/browser-window-pages.test.ts holds that no other file of the window does). What goes down
// comes up: in the same call, with no wait between, or — a drag, whose page says first what it carries — however the wait ends.
// Where is the caller's to have asked (browser-window.ts `act`); whether the page is still the one it asked is seen to here,
// right before anything goes in: there is no input without it.
import type { BrowserEditKey, BrowserPlainKey } from '../shared/browser-browse'
import { NOT_PUT } from './browser-window-pages'

/** Electron's names for the keys that go in as the window's own input. */
const KEY_CODES: Readonly<Record<BrowserPlainKey, string>> = { Enter: 'Return', Escape: 'Escape', Tab: 'Tab', ArrowDown: 'Down', ArrowUp: 'Up', ArrowLeft: 'Left', ArrowRight: 'Right' }

/**
 * The keys that select and delete, as a page is told them, and the editing command a Mac's field needs with each: a key alone
 * brings none there, and Home and End would not move in a line. Elsewhere Chromium does it by itself.
 */
interface EditKey { key: string; code: string; vk: number; mod?: true; shift?: true; mac: string }
const EDIT_KEYS: Readonly<Record<BrowserEditKey, EditKey>> = {
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8, mac: 'deleteBackward' },
  Delete: { key: 'Delete', code: 'Delete', vk: 46, mac: 'deleteForward' },
  Home: { key: 'Home', code: 'Home', vk: 36, mac: 'moveToLeftEndOfLine' },
  End: { key: 'End', code: 'End', vk: 35, mac: 'moveToRightEndOfLine' },
  'Mod+A': { key: 'a', code: 'KeyA', vk: 65, mod: true, mac: 'selectAll' },
  'Shift+ArrowLeft': { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37, shift: true, mac: 'moveLeftAndModifySelection' },
  'Shift+ArrowRight': { key: 'ArrowRight', code: 'ArrowRight', vk: 39, shift: true, mac: 'moveRightAndModifySelection' },
  'Shift+ArrowUp': { key: 'ArrowUp', code: 'ArrowUp', vk: 38, shift: true, mac: 'moveUpAndModifySelection' },
  'Shift+ArrowDown': { key: 'ArrowDown', code: 'ArrowDown', vk: 40, shift: true, mac: 'moveDownAndModifySelection' },
  'Shift+Home': { key: 'Home', code: 'Home', vk: 36, shift: true, mac: 'moveToLeftEndOfLineAndModifySelection' },
  'Shift+End': { key: 'End', code: 'End', vk: 35, shift: true, mac: 'moveToRightEndOfLineAndModifySelection' },
}

type RealInput =
  | { type: 'mouseMove'; x: number; y: number; button?: 'left'; modifiers?: Array<'leftbuttondown'> }
  | { type: 'mouseDown' | 'mouseUp'; x: number; y: number; button: 'left'; clickCount: number }
  | { type: 'keyDown' | 'char' | 'keyUp'; keyCode: string }

/** The page an action was begun on, with its gate (browser-window-pages.ts `aimed` makes it). */
export interface InputPage {
  /** The operator still has the window, nothing stopped the action, and this page, not gone on to another, is the one shown. */
  still(): boolean
  readonly contents: { isDestroyed(): boolean; sendInputEvent(event: RealInput): void; getZoomFactor(): number }
  readonly debugger: {
    command(method: string, params: Record<string, unknown>): Promise<boolean>
    /** Told of each thing of this name the page's connection says, until the answer is called. */
    told(name: string, listener: (params: Record<string, unknown>) => void): () => void
  }
}

/**
 * All of `events` in this one call, or none (false) when the page is not the one aimed at any more. A page that went at one
 * of them (a press may close its window) is asked nothing more; what went down comes up whatever else happens at it.
 */
function enter(page: InputPage, events: readonly RealInput[]): boolean {
  if (!page.still()) return false
  for (const event of events) send(page, event)
  return true
}

/** One event into the page, while it is there. */
function send({ contents }: InputPage, event: RealInput): void {
  if (contents.isDestroyed()) return
  // A point is the caller's in the page's CSS pixels; the shell takes it in the window's, which a zoomed window (⌘+ / ⌘−,
  // kept per site) makes another: unscaled, the press lands on something other than what was checked.
  const zoom = contents.getZoomFactor()
  const placed = (event: RealInput): RealInput => ('x' in event ? { ...event, x: Math.round(event.x * zoom), y: Math.round(event.y * zoom) } : event)
  contents.sendInputEvent(placed(event))
}

/** A real press of the page's own input (trusted, as a person's) at a point of its viewport. */
export const pressAt = (page: InputPage, x: number, y: number): boolean => enter(page, [
  { type: 'mouseMove', x, y },
  { type: 'mouseDown', x, y, button: 'left', clickCount: 1 },
  { type: 'mouseUp', x, y, button: 'left', clickCount: 1 },
])

/**
 * Steps of a drag on its way; how long a page that has taken them all has to say it carries something, and how long it has to
 * take them.
 */
const DRAG_STEPS = 8
const DRAG_TAKEN_MS = 5_000
const HELD: Array<'leftbuttondown'> = ['leftbuttondown']
const DRAG_TOLD_MS = 200
interface Point { x: number; y: number }
const OUTSIDE: Point = { x: -20, y: -20 }
/** A move there, answered once the page has taken everything that went in before it; false: not within the time it has. */
async function taken({ debugger: held }: InputPage, at: Point, down: boolean): Promise<boolean> {
  let slow: NodeJS.Timeout | undefined
  const said = await Promise.race([
    held.command('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at, ...(down ? { button: 'left', buttons: 1 } : {}) }),
    new Promise<false>(resolve => { slow = setTimeout(() => resolve(false), DRAG_TAKEN_MS) }),
  ])
  clearTimeout(slow)
  return said
}
/**
 * Pressed at one point, moved to another and let go there. A page's own drag (`draggable`) stays in the page: the computer's
 * is never begun, so nothing is carried out of the window. Let go whatever happens: outside the page when it is stopped on the way
 * (at its start it would be a press of what is there, at its end the drag itself) — a page that acts on a release anywhere
 * may still act, and what it sends is held like any write. `open` looks at where it is let go again before each thing the page
 * is handed of what it carries; a path of a file on this computer is never among that.
 */
export async function dragAt(page: InputPage, from: Point, to: Point, open: () => Promise<boolean>): Promise<boolean | typeof NOT_PUT> {
  if (!page.still() || !(await page.debugger.command('Input.setInterceptDrags', { enabled: true }))) return NOT_PUT
  let carried: unknown = null
  let told: () => void = () => {}
  const off = page.debugger.told('Input.dragIntercepted', ({ data }) => { carried = { ...(data as Record<string, unknown>), files: [] }; told() })
  let done = false
  let down = false
  const drag = (type: string, at: Point) => page.debugger.command('Input.dispatchDragEvent', { type, ...at, data: carried })
  try {
    const on = (i: number): Point => ({ x: Math.round(from.x + (to.x - from.x) * i / DRAG_STEPS), y: Math.round(from.y + (to.y - from.y) * i / DRAG_STEPS) })
    down = enter(page, [
      { type: 'mouseMove', ...from }, { type: 'mouseDown', ...from, button: 'left', clickCount: 1 },
      ...Array.from({ length: DRAG_STEPS }, (_, i) => ({ type: 'mouseMove', ...on(i + 1), button: 'left', modifiers: HELD }) as const),
    ])
    if (!down) return NOT_PUT
    // A busy page's drag has begun by the time it has taken the moves: it is not mistaken for none.
    if (!(await taken(page, to, true))) return false
    if (carried === null) await new Promise<void>(resolve => { const timer = setTimeout(resolve, DRAG_TOLD_MS); told = () => { clearTimeout(timer); resolve() } })
    if (!page.still()) return false
    if (carried !== null) for (const type of ['dragEnter', 'dragOver', 'drop']) if (!(await open()) || !page.still() || !(await drag(type, to))) return false
    done = true
    return true
  } finally {
    let over = true
    if (down) {
      const known = carried !== null
      if (known && !done) await drag('dragCancel', from)
      const at = done ? to : OUTSIDE
      if (!page.contents.isDestroyed()) {
        if (!done) send(page, { type: 'mouseMove', ...at, button: 'left', modifiers: HELD })
        send(page, { type: 'mouseUp', ...at, button: 'left', clickCount: 1 })
        over = await taken(page, at, false)
        // A drag the page only told of as it took the release is ended too.
        if (!known && carried !== null) await drag('dragCancel', from)
      }
    }
    off()
    // Kept off until the page has taken the release: one still busy would begin the computer's drag. It goes with the connection.
    if (over) await page.debugger.command('Input.setInterceptDrags', { enabled: false })
  }
}

/** One key to what has the focus in the page. */
export const pressKey = (page: InputPage, key: BrowserPlainKey): boolean => enter(page, [
  { type: 'keyDown', keyCode: KEY_CODES[key] },
  ...(key === 'Enter' ? [{ type: 'char', keyCode: KEY_CODES[key] } as const] : []),
  { type: 'keyUp', keyCode: KEY_CODES[key] },
])

/**
 * A key that selects or deletes, over the gate's connection: Chromium hands such a key to the page alone, so what the page
 * leaves is never taken by the app's menu or the computer, as `sendInputEvent`'s would be. `mac`: the system needs the editing
 * command with it (os-abilities.ts). Both ways of it go in before either is waited for.
 */
export async function pressEditKey(page: InputPage, name: BrowserEditKey, mac: boolean): Promise<boolean | typeof NOT_PUT> {
  if (!page.still()) return NOT_PUT
  const { key, code, vk, mod, shift, mac: command } = EDIT_KEYS[name]
  const about = { key, code, windowsVirtualKeyCode: vk, modifiers: (mod ? (mac ? 4 : 2) : 0) | (shift ? 8 : 0) }
  const [down] = await Promise.all([
    page.debugger.command('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...about, ...(mac ? { commands: [command] } : {}) }),
    page.debugger.command('Input.dispatchKeyEvent', { type: 'keyUp', ...about }),
  ])
  return down
}

/** Words into what has the focus, over the gate's connection (`not-put`: not the page aimed at any more, nothing was sent; false: sent, and not known to be in). */
export const insertText = async (page: InputPage, text: string): Promise<boolean | typeof NOT_PUT> => (!page.still() ? NOT_PUT : page.debugger.command('Input.insertText', { text }))

/**
 * A file dropped at a point, as one dragged in from the computer is. `standIn` is the one path ever carried into a page from
 * here: a stand-in of the app's (zeros, `attach` checks it is one), never a file of the person's.
 */
export async function dropAt(page: InputPage, at: Point, standIn: string): Promise<boolean> {
  const data = { items: [], files: [standIn], dragOperationsMask: 1 }
  for (const type of ['dragEnter', 'dragOver', 'drop']) if (!page.still() || !(await page.debugger.command('Input.dispatchDragEvent', { type, ...at, data }))) return false
  return true
}
