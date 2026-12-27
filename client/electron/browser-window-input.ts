// The real input into a site's page (「ブラウザ操作」), and the one place that makes any: the mouse, a key, the wheel and words, taken by
// the page as a person's (tests/browser-window-pages.test.ts holds that no other file of the window does). What goes down comes
// up: in the same call, with no wait between, or — a drag, whose page says first what is carried — whatever ends the wait.
// Where is the caller's to have asked (browser-window.ts `act`); whether the page is still the one it asked is seen to here,
// right before anything goes in: there is no input without it. What of it reaches the app or the computer: nothing
// (tests/browser-hands-electron.test.ts, a real window).
import type { BrowserKey, BrowserKeyPress } from '../shared/browser-browse'
import { NOT_PUT } from './browser-window-pages'

/** Electron's names for the operator's keys, and the number a page is told each by. */
const KEY_CODES: Readonly<Record<BrowserKey, readonly [string, number]>> = {
  Enter: ['Return', 13], Escape: ['Escape', 27], Tab: ['Tab', 9], ArrowDown: ['Down', 40], ArrowUp: ['Up', 38], ArrowLeft: ['Left', 37], ArrowRight: ['Right', 39],
  Backspace: ['Backspace', 8], Delete: ['Delete', 46], Home: ['Home', 36], End: ['End', 35], PageUp: ['PageUp', 33], PageDown: ['PageDown', 34], Space: ['Space', 32],
}
/**
 * What a Mac's text field does of a key with others held: the Mac's own editing command, which a key alone does not bring
 * (AppKit's standard key bindings). Elsewhere Chromium does it by itself.
 */
const MAC_COMMANDS: Readonly<Record<string, string>> = {
  'Mod+A': 'selectAll', 'Mod+Z': 'undo', 'Mod+Shift+Z': 'redo',
  'Mod+ArrowLeft': 'moveToLeftEndOfLine', 'Mod+ArrowRight': 'moveToRightEndOfLine', 'Mod+ArrowUp': 'moveToBeginningOfDocument', 'Mod+ArrowDown': 'moveToEndOfDocument',
  'Mod+Shift+ArrowLeft': 'moveToLeftEndOfLineAndModifySelection', 'Mod+Shift+ArrowRight': 'moveToRightEndOfLineAndModifySelection',
  'Mod+Shift+ArrowUp': 'moveToBeginningOfDocumentAndModifySelection', 'Mod+Shift+ArrowDown': 'moveToEndOfDocumentAndModifySelection',
  'Shift+ArrowLeft': 'moveLeftAndModifySelection', 'Shift+ArrowRight': 'moveRightAndModifySelection', 'Shift+ArrowUp': 'moveUpAndModifySelection', 'Shift+ArrowDown': 'moveDownAndModifySelection',
  'Shift+Home': 'moveToBeginningOfDocumentAndModifySelection', 'Shift+End': 'moveToEndOfDocumentAndModifySelection',
  'Alt+ArrowLeft': 'moveWordLeft', 'Alt+ArrowRight': 'moveWordRight', 'Alt+Shift+ArrowLeft': 'moveWordLeftAndModifySelection', 'Alt+Shift+ArrowRight': 'moveWordRightAndModifySelection',
  'Mod+Backspace': 'deleteToBeginningOfLine', 'Alt+Backspace': 'deleteWordBackward', 'Alt+Delete': 'deleteWordForward', 'Shift+Backspace': 'deleteBackward',
}

type RealInput =
  | { type: 'mouseMove'; x: number; y: number; button?: 'left'; modifiers?: Array<'leftbuttondown'> }
  | { type: 'mouseDown' | 'mouseUp'; x: number; y: number; button: 'left' | 'right'; clickCount: number }
  | { type: 'keyDown' | 'char' | 'keyUp'; keyCode: string }
  | { type: 'mouseWheel'; x: number; y: number; deltaX: number; deltaY: number; canScroll: true }

/** The page an action was begun on, with its gate (browser-window-pages.ts `aimed` makes it). */
export interface InputPage {
  /** The operator still has the window, nothing stopped the action, and this page, not gone on to another, is the one shown. */
  still(): boolean
  readonly contents: { isDestroyed(): boolean; sendInputEvent(event: RealInput): void }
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
function enter({ contents, still }: InputPage, events: readonly RealInput[]): boolean {
  if (!still()) return false
  for (const event of events) if (!contents.isDestroyed()) contents.sendInputEvent(event)
  return true
}

/** A real press of the page's own input (trusted, as a person's) at a point of its viewport: twice, or with the right button, when `how` says so. */
export const pressAt = (page: InputPage, x: number, y: number, { times = 1, button = 'left' }: { times?: 1 | 2; button?: 'left' | 'right' } = {}): boolean => enter(page, [
  { type: 'mouseMove', x, y },
  ...(times === 2 ? [1, 2] : [1]).flatMap(clickCount => [
    { type: 'mouseDown', x, y, button, clickCount } as const,
    { type: 'mouseUp', x, y, button, clickCount } as const,
  ]),
])

/** The mouse over a point, nothing pressed. */
export const hoverAt = (page: InputPage, x: number, y: number): boolean => enter(page, [{ type: 'mouseMove', x: x + 1, y }, { type: 'mouseMove', x, y }])

/** The wheel turned over a point of the page, `by` pixels down (up when below 0). */
export const turnWheel = (page: InputPage, { x, y, by }: { x: number; y: number; by: number }): boolean => enter(page, [
  { type: 'mouseMove', x, y },
  { type: 'mouseWheel', x, y, deltaX: 0, deltaY: -by, canScroll: true },
])

/** Steps of a drag on its way, and how long the page has to say it carries something. */
const DRAG_STEPS = 8
const HELD: Array<'leftbuttondown'> = ['leftbuttondown']
const DRAG_TOLD_MS = 200
interface Point { x: number; y: number }
const OUTSIDE: Point = { x: -20, y: -20 }
/**
 * Pressed at one point, moved to another and let go there. A page's own drag (`draggable`) stays in the page: the computer's
 * is never begun, so nothing is carried out of the window. Let go whatever happens: outside the page when it is stopped on the way
 * (at its start it would be a press of what is there, at its end the drag itself).
 */
export async function dragAt(page: InputPage, from: Point, to: Point): Promise<boolean | typeof NOT_PUT> {
  if (!page.still() || !(await page.debugger.command('Input.setInterceptDrags', { enabled: true }))) return NOT_PUT
  let carried: unknown = null
  let told: () => void = () => {}
  const off = page.debugger.told('Input.dragIntercepted', ({ data }) => { carried = data; told() })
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
    await new Promise<void>(resolve => { const timer = setTimeout(resolve, DRAG_TOLD_MS); told = () => { clearTimeout(timer); resolve() } })
    if (!page.still()) return false
    if (carried !== null) for (const type of ['dragEnter', 'dragOver', 'drop']) if (!(await drag(type, to))) return false
    done = true
    return true
  } finally {
    off()
    if (down) {
      if (carried !== null && !done) await drag('dragCancel', from)
      const at = done ? to : OUTSIDE
      if (!page.contents.isDestroyed()) {
        if (!done) page.contents.sendInputEvent({ type: 'mouseMove', ...at, button: 'left', modifiers: HELD })
        page.contents.sendInputEvent({ type: 'mouseUp', ...at, button: 'left', clickCount: 1 })
      }
    }
    await page.debugger.command('Input.setInterceptDrags', { enabled: false })
  }
}

/** One key to what has the focus in the page. */
export const pressKey = (page: InputPage, key: BrowserKey): boolean => enter(page, [
  { type: 'keyDown', keyCode: KEY_CODES[key][0] },
  ...(key === 'Enter' ? [{ type: 'char', keyCode: KEY_CODES[key][0] } as const] : key === 'Space' ? [{ type: 'char', keyCode: ' ' } as const] : []),
  { type: 'keyUp', keyCode: KEY_CODES[key][0] },
])

/**
 * A key with others held, over the gate's connection: Chromium hands such a key to the page alone, so what the page leaves is
 * never taken by the app's menu (closing the window, quitting) or the computer, as `sendInputEvent`'s would be. Both ways of
 * it go in before either is waited for.
 */
export async function pressKeys(page: InputPage, { mod, alt, shift, key }: BrowserKeyPress, mac = process.platform === 'darwin'): Promise<boolean | typeof NOT_PUT> {
  if (!page.still()) return NOT_PUT
  const letter = key.length === 1
  const about = {
    key: letter && !shift ? key.toLowerCase() : key === 'Space' ? ' ' : key, code: !letter ? key : /\d/.test(key) ? `Digit${key}` : `Key${key}`,
    windowsVirtualKeyCode: letter ? key.charCodeAt(0) : KEY_CODES[key as BrowserKey][1],
    modifiers: (alt ? 1 : 0) | (mod ? (mac ? 4 : 2) : 0) | (shift ? 8 : 0),
  }
  const command = mac ? MAC_COMMANDS[`${mod ? 'Mod+' : ''}${alt ? 'Alt+' : ''}${shift ? 'Shift+' : ''}${key}`] : undefined
  const enters = key === 'Enter'
  const [down] = await Promise.all([
    page.debugger.command('Input.dispatchKeyEvent', { type: enters ? 'keyDown' : 'rawKeyDown', ...about, ...(enters ? { text: '\r' } : {}), ...(command ? { commands: [command] } : {}) }),
    page.debugger.command('Input.dispatchKeyEvent', { type: 'keyUp', ...about }),
  ])
  return down
}

/** Words into what has the focus, over the gate's connection (`not-put`: not the page aimed at any more, nothing was sent; false: sent, and not known to be in). */
export const insertText = async (page: InputPage, text: string): Promise<boolean | typeof NOT_PUT> => (!page.still() ? NOT_PUT : page.debugger.command('Input.insertText', { text }))
