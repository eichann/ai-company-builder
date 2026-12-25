import { useCallback, useRef } from 'react'

/** What the conversation tells a card that waits for the member, and hears from it. */
export interface CardWaitAround {
  /** When the wait ends (ISO), as the app's one list of waiting cards says; null: not on it, or not known here. */
  until: string | null
  /** What the member wrote in this consultation themselves (never the app's words or the AI's). */
  written: () => readonly string[]
  /** The part that waits is on the card now, or is gone. */
  onWaits: (el: HTMLElement, waits: boolean) => void
}

type WaitRef = (el: HTMLElement | null) => void

/**
 * The part of a card that waits for the member, told to the conversation when it is drawn and when it goes (which brings it
 * into view). `waitRef` is for a part that is drawn only while it waits. `stopRef` is for a stopped card's question, which
 * stays in the history after its answer: it waits only while the app's list has the card, so an old one is never gone to.
 */
export function useCardWait(wait: CardWaitAround | undefined): { waitRef: WaitRef; stopRef: WaitRef | undefined } {
  const waiting = useRef<HTMLElement | null>(null)
  const onWaits = wait?.onWaits
  const waitRef = useCallback((el: HTMLElement | null) => {
    if (waiting.current) onWaits?.(waiting.current, false)
    waiting.current = el
    if (el) onWaits?.(el, true)
  }, [onWaits])
  return { waitRef, stopRef: wait && wait.until !== null ? waitRef : undefined }
}
