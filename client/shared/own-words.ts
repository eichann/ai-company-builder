/**
 * 「本人の頼み」 — the person's own words for exactly one turn (とまり T4; chat-and-agents.md "The person's own words").
 *
 * A turn counts as the person's own request only when main issued a mark for it at a real press of theirs (Enter or a
 * click on the app's own window, `electron/features/chat/own-words.ts`) and the chat server redeemed that mark, once,
 * for this conversation and exactly this text. Nothing the model writes, no document, no other consultation and no
 * line the app inserts can make one. Pure: main, the renderer and tests use these rules.
 */
/** How long after the press main still issues the mark (the send leaves within milliseconds of it). */
export const OWN_WORDS_PRESS_MS = 5_000
/** How long an issued mark waits for its turn (a message sent while the AI works waits for that turn to end). */
export const OWN_WORDS_MARK_TTL_MS = 60 * 60_000
/** Longest text a mark is issued for (a pasted document is still the person's message; beyond this, none). */
export const OWN_WORDS_MAX_CHARS = 200_000
/** Most marks one turn redeems (messages that waited for the turn go out together as one). */
export const OWN_WORDS_MAX_MARKS = 20
/**
 * Messages that waited for a running turn go out as one, joined by this (`queuedSends.ts` `mergeQueuedSends`); the
 * chat server joins the marks' texts the same way, so the merged message is the person's own words only when it is
 * exactly their messages.
 */
export const QUEUED_SENDS_SEPARATOR = '\n\n'

/**
 * The person's own words of one turn: the texts of the marks this turn redeemed, in order. Made only by main's mark
 * store (`redeem`); the chat server holds it for the turn it started and nowhere else.
 */
export interface OwnWords {
  readonly kind: 'own-words'
  readonly texts: readonly string[]
}

/**
 * An app line in a conversation (とまり's 「終わりました」 and the like, AI SDK `metadata.appLine`): something the app
 * wrote, never the person's words, and never a reason for the AI to start a turn — the chat server refuses a request
 * that ends with one.
 */
export function appLineOf(message: { metadata?: unknown }): boolean {
  const metadata = message.metadata
  return !!metadata && typeof metadata === 'object' && (metadata as { appLine?: unknown }).appLine === true
}

/** For comparing a fragment with the person's text: NFC, every run of white space one space, no ends. */
function comparable(text: string): string {
  return text.normalize('NFC').replace(/\s+/gu, ' ').trim()
}

/**
 * Whether `fragment` is a verbatim part of one of the person's texts this turn — checked by the app, not by the AI
 * (とまり T6 「伝える」 delivers such a fragment without asking; anything else — reworded, added to, thought of, or
 * read in another consultation — becomes a proposal the person must press). Only white space and Unicode
 * normalisation may differ; a fragment never spans two of the texts. Empty or no own words: false.
 */
export function isOwnWordsFragment(fragment: string, ownWords: OwnWords | null | undefined): boolean {
  if (!ownWords || typeof fragment !== 'string') return false
  const part = comparable(fragment)
  if (!part) return false
  return ownWords.texts.some(text => comparable(text).includes(part))
}
