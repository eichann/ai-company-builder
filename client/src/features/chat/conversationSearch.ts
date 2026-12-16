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
export function matchRanges(text: string, query: string, limit = 500): Array<[start: number, end: number]> {
  const needle = searchKey(query.trim())
  if (!needle) return []
  let key = ''
  const from: Array<[number, number]> = []
  for (let i = 0; i < text.length;) {
    const size = (text.codePointAt(i) ?? 0) > 0xffff ? 2 : 1
    const part = searchKey(text.slice(i, i + size))
    key += part
    for (let k = 0; k < part.length; k++) from.push([i, i + size])
    i += size
  }
  const ranges: Array<[number, number]> = []
  for (let at = key.indexOf(needle); at >= 0 && ranges.length < limit; at = key.indexOf(needle, at + needle.length)) {
    ranges.push([from[at][0], from[at + needle.length - 1][1]])
  }
  return ranges
}
