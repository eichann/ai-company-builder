// The real input into a site's page (「ブラウザ操作」), and the one place that makes any: a press, a key and words, taken by the
// page as a person's (tests/browser-window-pages.test.ts holds that no other file of the window does). Each goes in whole:
// what goes down comes up in the same call, with no wait between, so a stop cannot leave anything held down. Where is the
// caller's to have asked (browser-window.ts `act`); whether the page is still the one it asked is seen to here, right
// before anything goes in: there is no input without it.
import type { BrowserKey } from '../shared/browser-browse'
import { NOT_PUT } from './browser-window-pages'

/** Electron's names for the operator's keys. */
const KEY_CODES: Readonly<Record<BrowserKey, string>> = { Enter: 'Return', Escape: 'Escape', Tab: 'Tab', ArrowDown: 'Down', ArrowUp: 'Up', ArrowLeft: 'Left', ArrowRight: 'Right' }

type RealInput =
  | { type: 'mouseMove'; x: number; y: number }
  | { type: 'mouseDown' | 'mouseUp'; x: number; y: number; button: 'left'; clickCount: number }
  | { type: 'keyDown' | 'char' | 'keyUp'; keyCode: string }

/** The page an action was begun on, with its gate (browser-window-pages.ts `aimed` makes it). */
export interface InputPage {
  /** The operator still has the window, nothing stopped the action, and this page, not gone on to another, is the one shown. */
  still(): boolean
  readonly contents: { isDestroyed(): boolean; sendInputEvent(event: RealInput): void; getZoomFactor(): number }
  readonly debugger: { command(method: string, params: Record<string, unknown>): Promise<boolean> }
}

/**
 * All of `events` in this one call, or none (false) when the page is not the one aimed at any more. A page that went at one
 * of them (a press may close its window) is asked nothing more; what went down comes up whatever else happens at it.
 */
function enter({ contents, still }: InputPage, events: readonly RealInput[]): boolean {
  if (!still()) return false
  // A point is the caller's in the page's CSS pixels; the shell takes it in the window's, which a zoomed window (⌘+ / ⌘−,
  // kept per site) makes another: unscaled, the press lands on something other than what was checked.
  const zoom = contents.getZoomFactor()
  const placed = (event: RealInput): RealInput => ('x' in event ? { ...event, x: Math.round(event.x * zoom), y: Math.round(event.y * zoom) } : event)
  for (const event of events) if (!contents.isDestroyed()) contents.sendInputEvent(placed(event))
  return true
}

/** A real press of the page's own input (trusted, as a person's) at a point of its viewport. */
export const pressAt = (page: InputPage, x: number, y: number): boolean => enter(page, [
  { type: 'mouseMove', x, y },
  { type: 'mouseDown', x, y, button: 'left', clickCount: 1 },
  { type: 'mouseUp', x, y, button: 'left', clickCount: 1 },
])

/** One key to what has the focus in the page. */
export const pressKey = (page: InputPage, key: BrowserKey): boolean => enter(page, [
  { type: 'keyDown', keyCode: KEY_CODES[key] },
  ...(key === 'Enter' ? [{ type: 'char', keyCode: KEY_CODES[key] } as const] : []),
  { type: 'keyUp', keyCode: KEY_CODES[key] },
])

/** Words into what has the focus, over the gate's connection (`not-put`: not the page aimed at any more, nothing was sent; false: sent, and not known to be in). */
export const insertText = async (page: InputPage, text: string): Promise<boolean | typeof NOT_PUT> => (!page.still() ? NOT_PUT : page.debugger.command('Input.insertText', { text }))
