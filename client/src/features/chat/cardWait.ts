import { createContext } from 'react'

/** What a card that waits for the member's press reads of the conversation it is in, and tells it. Null outside one. */
export interface CardWait {
  /** When that card stops waiting (ISO), from the app's one list of waiting cards; null: not known in this window. */
  until: (cardId: string) => string | null
  /** The member's own words in this consultation now (never the app's or the AI's). */
  written: () => readonly string[]
  /** The part of a card that waits is drawn now, or is gone. */
  onWaits: (el: HTMLElement, waits: boolean) => void
}
export const CardWaitContext = createContext<CardWait | null>(null)
