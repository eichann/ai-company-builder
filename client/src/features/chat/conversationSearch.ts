import type { UIMessage } from 'ai'
import { appInstructionOf } from '../../../shared/app-instruction'

/**
 * ⌘F: searching the consultation on screen (chat UI memo 2026-12-16, item 5). Pure: which messages hold the words, over
 * the whole conversation — also the older messages the list has not drawn yet (messageWindow.ts) — newest first, so the
 * first hit is the one nearest the member. The words compared are what the member reads: the member's own words and the
 * AI's text (never tool inputs, the app's instructions to the AI or a card's data), NFKC and case-folded like the list's
 * search.
 */

/** The form both sides are compared in (full-width digits, half-width kana, upper case all read the same). */
export function searchKey(text: string): string {
  return text.normalize('NFKC').toLowerCase()
}

/** What the member reads of a message. */
export function readableText(message: UIMessage): string {
  if (message.role === 'user' && appInstructionOf(message)) return ''
  return message.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
}

/** The ids of the messages holding `query`, newest first; nothing for a blank query. */
export function conversationHits(messages: readonly UIMessage[], query: string): string[] {
  const needle = searchKey(query.trim())
  if (!needle) return []
  const hits: string[] = []
  for (let i = messages.length - 1; i >= 0; i--) {
    if (searchKey(readableText(messages[i])).includes(needle)) hits.push(messages[i].id)
  }
  return hits
}
