import { useCallback, useRef } from 'react'

/** A piece counts as seen when all of it was on screen at once (a hair less: the browser rounds). */
const WHOLE = 0.95

/** A value in pieces of a few lines at most, so that the middle of a long text cannot be jumped over. */
const pieces = (value: string): string[] => value.match(/[^\n]{1,60}\n?|\n/gu) ?? [value]

/** A value that must have been on screen before the card's press counts (`useAllSeen`). */
export const inPieces = (text: string) => pieces(text).map((piece, n) => <span key={n} data-row-piece>{piece}</span>)

/**
 * What a press lets go must have been on screen: every `data-row-piece` under `ref`. `goToUnseen` moves to the first piece
 * not seen yet and says that it did; with nothing left it does nothing. Key the element by what the press sends, so other
 * content starts unseen.
 */
export function useAllSeen(): { ref: (list: HTMLElement | null) => void; goToUnseen: () => boolean } {
  // The pieces not on screen yet, in the rows' order.
  const unseen = useRef(new Set<Element>())
  const ref = useCallback((list: HTMLElement | null) => {
    if (!list || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => {
      for (const e of entries) if (e.isIntersecting && e.intersectionRatio >= WHOLE) { unseen.current.delete(e.target); observer.unobserve(e.target) }
    }, { threshold: WHOLE })
    unseen.current = new Set(list.querySelectorAll('[data-row-piece]'))
    for (const piece of unseen.current) observer.observe(piece)
  }, [])
  const goToUnseen = useCallback(() => {
    const first = unseen.current.values().next().value
    first?.scrollIntoView({ block: 'center' })
    return first !== undefined
  }, [])
  return { ref, goToUnseen }
}
