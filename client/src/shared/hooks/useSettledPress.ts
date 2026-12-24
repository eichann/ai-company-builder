import { useCallback, useRef, useState } from 'react'
import { useInView } from './useInView'

/** How long what a press sends stays on screen before the press counts: longer than a second click, shorter than reading it. */
const SETTLE_MS = 1000
const LOOK_MS = 250

/**
 * The person has the whole element before them: in the window in front, its top and its bottom on screen, and nothing of
 * this page (a dialog, a menu, the edge of a scrolling pane) over them.
 */
export function inPlainSight(el: HTMLElement | null): boolean {
  if (!el || !document.hasFocus()) return false
  const r = el.getBoundingClientRect()
  return [r.top + 2, r.bottom - 2].every(y => el.contains(document.elementFromPoint(r.left + r.width / 2, y)))
}

/**
 * A button whose one press cannot be taken back: only a press meant for what is shown counts. The button (and what
 * `also` says must be seen with it) has been in plain sight for `SETTLE_MS`, and is so at the press; the rest of a double
 * click and a key held down never count. A press too early is answered (`onEarly`), never swallowed, and when it was too early
 * because part of the button (or of `also`) is hidden, the button is brought to the middle of the screen: looking a
 * moment and pressing again is then enough. Assistive tools hear that it is not ready. Key the component that uses it by
 * what the press sends, so other content is a new button.
 */
export function useSettledPress({ also, onPress, onEarly }: { also?: () => boolean; onPress: () => void; onEarly: () => void }) {
  const [settled, setSettled] = useState(false)
  const button = useRef<HTMLButtonElement | null>(null)
  const timer = useRef<number>()
  // The press that went (its own second click asks nothing more).
  const went = useRef(false)
  const seen = () => (also ? also() : true) && inPlainSight(button.current)
  // The observer only says when to look (not while it is scrolled away); what counts is `seen`.
  const watch = useInView<HTMLButtonElement>(inView => {
    window.clearInterval(timer.current)
    if (!inView) { setSettled(false); return }
    // Looked at again and again, not once at the end: a second spent behind a dialog or another window is not a second read.
    let ms = 0
    timer.current = window.setInterval(() => {
      ms = seen() ? ms + LOOK_MS : 0
      if (ms < SETTLE_MS) return
      window.clearInterval(timer.current)
      setSettled(true)
    }, LOOK_MS)
  })
  const ref = useCallback((el: HTMLButtonElement | null) => { button.current = el; watch(el) }, [watch])
  return {
    ref,
    'aria-disabled': !settled || undefined,
    onKeyDown: (e: React.KeyboardEvent) => { if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault() },
    onClick: (e: React.MouseEvent) => {
      const second = e.detail > 1
      if (second && went.current) return
      went.current = !second && settled && seen()
      if (went.current) { onPress(); return }
      if (!seen()) button.current?.scrollIntoView({ block: 'center' })
      onEarly()
    },
  }
}
