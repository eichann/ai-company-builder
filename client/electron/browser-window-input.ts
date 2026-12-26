// The real input into a site's page (「ブラウザ操作」), and the one place that makes any: a press, a key and words, taken by the
// page as a person's (tests/browser-window-pages.test.ts holds that no other file of the window does). Each goes in whole:
// what goes down comes up in the same call, with no wait between, so a stop cannot leave anything held down. Whether the
// page may be pressed now, and where, is the caller's to have asked right before (browser-window.ts `act`).
import type { BrowserKey } from '../shared/browser-browse'

/** Electron's names for the operator's keys. */
const KEY_CODES: Readonly<Record<BrowserKey, string>> = { Enter: 'Return', Escape: 'Escape', Tab: 'Tab', ArrowDown: 'Down', ArrowUp: 'Up', ArrowLeft: 'Left', ArrowRight: 'Right' }

type RealInput =
  | { type: 'mouseMove'; x: number; y: number }
  | { type: 'mouseDown' | 'mouseUp'; x: number; y: number; button: 'left'; clickCount: number }
  | { type: 'keyDown' | 'char' | 'keyUp'; keyCode: string }

/** What is used of the page and of its gate. */
export interface InputPage {
  readonly contents: { isDestroyed(): boolean; sendInputEvent(event: RealInput): void }
  readonly debugger: { command(method: string, params: Record<string, unknown>): Promise<boolean> }
}

/** All of `events` in this one call; a page that went at one of them (a press may close its window) is asked nothing more. */
function enter({ contents }: InputPage, events: readonly RealInput[]): void {
  for (const event of events) if (!contents.isDestroyed()) contents.sendInputEvent(event)
}

/** A real press of the page's own input (trusted, as a person's) at a point of its viewport. */
export const pressAt = (page: InputPage, x: number, y: number): void => enter(page, [
  { type: 'mouseMove', x, y },
  { type: 'mouseDown', x, y, button: 'left', clickCount: 1 },
  { type: 'mouseUp', x, y, button: 'left', clickCount: 1 },
])

/** One key to what has the focus in the page. */
export const pressKey = (page: InputPage, key: BrowserKey): void => enter(page, [
  { type: 'keyDown', keyCode: KEY_CODES[key] },
  ...(key === 'Enter' ? [{ type: 'char', keyCode: KEY_CODES[key] } as const] : []),
  { type: 'keyUp', keyCode: KEY_CODES[key] },
])

/** Words into what has the focus, over the gate's connection (false: it no longer holds the page, or the page took none). */
export const insertText = (page: InputPage, text: string): Promise<boolean> => page.debugger.command('Input.insertText', { text })
