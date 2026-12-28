// How a site's window comes on the screen: the one place that shows one or brings it to the front (tests/browser-window-show.test.ts
// refuses any other in browser-window.ts). Who opened it is always said: what the AI opened never takes the keyboard, the
// screen or the front — on a Mac it lies behind every app's windows — until the person asks for it (`toFront`) or clicks it.
import type { Rect } from './browser-window-place'
import type { BrowserWindowOpener } from './features/browser/controller'
import { osAbilities } from './os-abilities'

/** What is used of the shell's window. */
export interface ShowableWindow {
  isDestroyed(): boolean
  isMinimized(): boolean
  restore(): void
  show(): void
  showInactive(): void
  moveTop(): void
  focus(): void
  setBounds(bounds: Rect): void
  setAlwaysOnTop(flag: boolean, level?: 'normal', relativeLevel?: number): void
  once(event: 'focus', listener: () => void): unknown
}

export interface WindowShowing {
  /** The window's first showing, once its page can be painted. */
  first(): void
  /** The person asked for this window: in front, with the keyboard. Only ever called for a press of theirs. */
  toFront(): void
  /** The person asked to watch the AI in it: on the screen and over the other windows, the keyboard left where it is. */
  toWatch(): void
}

/** `place`: where it goes when the person first asks for a window the AI opened (null: it stays where it is). */
export function windowShowing(win: ShowableWindow, how: { openedBy: BrowserWindowOpener; place: () => Rect | null; platform?: NodeJS.Platform }): WindowShowing {
  const { keepsWindowBehind } = osAbilities(how.platform)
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
      if (keepsWindowBehind) {
        lowered = true
        win.setAlwaysOnTop(true, 'normal', -1)
        // They clicked it themselves, where nothing covered it: an ordinary window from then on.
        win.once('focus', raise)
      }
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
    toWatch() {
      if (win.isDestroyed()) return
      const at = unasked ? how.place() : null
      raise()
      if (at) win.setBounds(at)
      if (win.isMinimized()) win.restore()
      win.showInactive()
      win.moveTop()
    },
  }
}
