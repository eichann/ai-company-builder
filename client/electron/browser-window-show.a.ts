// How a site's window comes on the screen: the one place that shows one or brings it to the front (tests/browser-window-show.test.ts
// refuses any other in browser-window.ts). Who opened it is always said: what the AI opened never takes the keyboard, the
// screen or the front — on a Mac it lies behind every app's windows — until the person asks for it (`toFront`) or clicks it.
import type { Rect } from './browser-window-place'
import type { BrowserWindowOpener } from './features/browser/controller'

/** What is used of the shell's window. */
export interface ShowableWindow {
  isDestroyed(): boolean
  isMinimized(): boolean
  isVisible(): boolean
  isAlwaysOnTop(): boolean
  setOpacity(opacity: number): void
  setIgnoreMouseEvents(ignore: boolean): void
  restore(): void
  show(): void
  showInactive(): void
  focus(): void
  setBounds(bounds: Rect): void
  setAlwaysOnTop(flag: boolean, level?: 'normal', relativeLevel?: number): void
  once(event: 'focus' | 'restore', listener: () => void): unknown
}

export interface WindowShowing {
  /** The window's first showing, once its page can be painted. */
  first(): void
  forAi(): void
  /** The person asked for this window: in front, with the keyboard. Only ever called for a press of theirs. */
  toFront(): void
}

/** `place`: where it goes when the person first asks for a window the AI opened (null: it stays where it is). */
export function windowShowing(win: ShowableWindow, how: { openedBy: BrowserWindowOpener; place: () => Rect | null; platform?: NodeJS.Platform }): WindowShowing {
  // Only a Mac has a level below the ordinary windows (elsewhere the call would keep the window on top of them all).
  const mac = (how.platform ?? process.platform) === 'darwin'
  /** Not yet asked for by the person. */
  let unasked = how.openedBy === 'ai'
  let lowered = false
  const raise = () => {
    unasked = false
    if (!lowered || win.isDestroyed()) return
    lowered = false
    win.setAlwaysOnTop(false)
  }
  return {
    first() {
      if (win.isDestroyed()) return
      if (how.openedBy === 'person') { win.show(); return }
      // Asked for before its page was there: it is in front already.
      if (!unasked) return
      if (mac) {
        lowered = true
        win.setAlwaysOnTop(true, 'normal', -1)
        // They clicked it themselves, where nothing covered it: an ordinary window from then on.
        win.once('focus', raise)
      }
      win.showInactive()
    },
    forAi() {
      if (win.isDestroyed() || (win.isVisible() && !win.isMinimized())) return
      const below = () => win.setAlwaysOnTop(true, 'normal', -1)
      const away = win.isMinimized()
      if (away) {
        win.setOpacity(0); win.setIgnoreMouseEvents(true)
        win.once('restore', () => { below(); if (win.isAlwaysOnTop()) { win.setOpacity(1); win.setIgnoreMouseEvents(false) } })
      }
      lowered = true
      below()
      win.showInactive()
    },
    toFront() {
      if (win.isDestroyed()) return
      const at = unasked ? how.place() : null
      raise()
      if (at) win.setBounds(at)
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    },
  }
}
