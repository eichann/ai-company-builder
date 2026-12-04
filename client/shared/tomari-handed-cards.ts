/**
 * The cards a handed consultation shows, drawn in とまり's 「頼んだこと」 (orchestrator design 2026-12-04 stage 2c, D-N4,
 * I19–I21). Pure: main reads them (`electron/features/tomari/handed-cards.ts`), the screen draws them with the chat's own
 * drawing (`appCardElement`).
 *
 * Invariants:
 * - Only kinds declared `mirrorable` (app-card.ts): their press is decided once by the server whichever screen it comes
 *   from. Every other card waiting for an answer is only counted: the member presses it in the consultation (［開く］).
 * - A card is read again from the consultation's stored history each time (the history keeps the one card): とまり keeps no
 *   copy, and what it draws is the card the consultation holds, of this company only.
 * - Pressing it is the card's own press — the same component, IPC, session and server check; the consultation it came
 *   from stays the one it belongs to.
 */

/** One handed request's cards (`tomari:handedCards`). */
export interface TomariHandedCards {
  /** The handed consultation (its ［開く］). */
  sessionId: string
  /** The latest message of it with a card (［開く］ goes there). */
  messageId: string
  /** Cards of mirrorable kinds, as reply parts (the chat's drawing reads them again). */
  parts: Array<{ type: string; id: string; data: unknown }>
  /** Cards of other kinds waiting for an answer in its latest reply with cards: pressed in the consultation. */
  others: number
}

/** How far back in a handed consultation the cards are looked for (its latest replies). */
export const TOMARI_HANDED_CARDS_MESSAGES = 20
/** At most this many requests not over yet are looked at, the latest first (each is one history read). */
export const TOMARI_HANDED_CARDS_REQUESTS = 30

export const TOMARI_HANDED_CARDS_WORDS = Object.freeze({
  others: (n: number) => `ほかに確かめてほしいカードが${n}件あります。相談を開いて押してください。`,
  open: '開く',
})
