import type { UIMessage } from 'ai'
import { appInstructionOf } from '../../../shared/app-instruction'
import { isAutomaticStartMessage } from './chatSessionMessages'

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

/** What the member reads of a message: not the app's instructions to the AI, nor an automatic start (drawn as one line). */
export function readableText(message: UIMessage): string {
  if (message.role === 'user' && (appInstructionOf(message) || isAutomaticStartMessage(message))) return ''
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

/**
 * Where `query` stands in `text` as drawn, compared as `searchKey` compares (so 「123」 marks 「１２３」): each character's
 * key is mapped back to the character it came from, and a range never ends inside one.
 */
/** A character with the marks that join it (combining marks, half-width ﾞ ﾟ). */
const CHARACTER = /[^\p{M}\uFF9E\uFF9F][\p{M}\uFF9E\uFF9F]*|[\s\S]/gu

export function matchRanges(text: string, query: string, limit = 500): Array<[start: number, end: number]> {
  const needle = searchKey(query.trim())
  if (!needle) return []
  // Per user-perceived character, so a mark that joins the one before it (ｶﾞ, か + ゙) folds with it, as in the search.
  let key = ''
  const from: Array<[number, number]> = []
  for (const match of text.matchAll(CHARACTER)) {
    const segment = match[0]
    const index = match.index ?? 0
    const part = searchKey(segment)
    key += part
    for (let k = 0; k < part.length; k++) from.push([index, index + segment.length])
  }
  const ranges: Array<[number, number]> = []
  for (let at = key.indexOf(needle); at >= 0 && ranges.length < limit; at = key.indexOf(needle, at + needle.length)) {
    ranges.push([from[at][0], from[at + needle.length - 1][1]])
  }
  return ranges
}
