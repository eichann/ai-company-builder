import { useCallback, useRef } from 'react'
import { useLatestRef } from './useLatestRef'

/** All of it, but for a rounded pixel. */
const WHOLE = 0.995

/**
 * Tells `onChange` whether an element is in view (inside every scrolling ancestor; one not rendered is not), kept current
 * with an IntersectionObserver — and false when the element goes. Returns a callback ref for the element (no effect):
 * render the element only while it should count, and its going says so. Without IntersectionObserver: false.
 * `whole`: only while all of it is.
 */
export function useInView<T extends Element>(onChange: (inView: boolean) => void, whole = false): (element: T | null) => void {
  const latest = useLatestRef(onChange)
  const observerRef = useRef<IntersectionObserver | null>(null)
  return useCallback((element: T | null) => {
    observerRef.current?.disconnect()
    observerRef.current = null
    if (!element || typeof IntersectionObserver === 'undefined') { latest.current(false); return }
    const observer = new IntersectionObserver(entries => {
      const last = entries[entries.length - 1]
      if (last) latest.current(whole ? last.intersectionRatio >= WHOLE : last.isIntersecting)
    }, whole ? { threshold: [0, WHOLE, 1] } : undefined)
    observer.observe(element)
    observerRef.current = observer
  }, [latest, whole])
}
