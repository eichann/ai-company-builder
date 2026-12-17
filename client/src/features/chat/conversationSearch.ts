import type { UIMessage } from 'ai'
import { appInstructionOf } from '../../../shared/app-instruction'
import { isAutomaticStartMessage } from './chatSessionMessages'
import { recordMentionOf } from '../../../shared/record-mentions'
import { PENDING_RECORD_TEXT } from './recordMentions'
import { hasRichBlock } from './richReply'
import { relayMarkOf, relayPartsOf } from '../../../shared/relay'
import { readSteerRecord, STEER_PART_TYPE, steerShownText } from '../../../shared/steer'

/**
 * ⌘F: searching the consultation on screen (chat UI memo 2026-12-16, item 5). Pure: which messages hold the words, over
 * the whole conversation — also the older messages the list has not drawn yet (messageWindow.ts) — newest first, so the
 * first hit is the one nearest the member. The words compared are what the member reads: the member's own words as
 * typed, the AI's text as drawn (`DrawnWords`) and an instruction added while the AI worked as drawn (`steerShownText`)
 * — never tool inputs, the app's instructions to the AI or a card's data —, NFKC and case-folded like the list's search.
 */

/** How the AI's text is drawn: as Markdown or as typed (「マークダウンで表示」), and a record it names (`recordMentionWordsNow`). */
export interface DrawnWords { markdown: boolean; mention: (recordId: string | null) => string }

// `[件名](acb-record:<id>)`: the brackets are never drawn, only the record (client/shared/record-mentions.ts).
const MENTION = /\[((?:[^\]\\]|\\.)*)\]\(\s*([^)\s]+)\s*\)/g
const FENCE = /(^|\n)(```|~~~)[\s\S]*?(\n\2[^\n]*(?=\n|$)|$)/g

/** A record address however the Markdown spells it (character references, escapes) — the drawing decodes them. */
function namesRecord(text: string): boolean {
  const decoded = text
    .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
    .replace(/&#([0-9]+);?/g, (_, d: string) => String.fromCodePoint(Math.min(parseInt(d, 10), 0x10ffff)))
    .replace(/&colon;/gi, ':')
    .replace(/\\(.)/g, '$1')
  // A named character reference inside a link's address may spell one too: read as one (fail closed).
  return /acb-record/i.test(decoded) || /\]\([^)]*&[a-z][a-z0-9]*;/i.test(text)
}

/**
 * A reply drawn as Markdown, as far as a search needs it: each record it names reads as drawn — its words now, or
 * 「記録」 in a reply drawn as a rich frame (`hasRichBlock`), which never asks for titles. A fenced block is drawn as
 * written. Fail closed: a record address left in any other shape (a title, `<…>`, a reference, an encoded scheme,
 * brackets inside the words) may hide the AI's words on screen, so the whole part is not searched rather than matched
 * on words the member never sees.
 */
function drawnMarkdown(text: string, mention: DrawnWords['mention']): string {
  const rich = hasRichBlock(text)
  const fenced: string[] = []
  const outside = text.replace(FENCE, block => { fenced.push(block); return '\uE000' })
  const shown = outside.replace(MENTION, (whole, _w: string, href: string) => {
    const named = recordMentionOf(href)
    return named ? (rich ? PENDING_RECORD_TEXT : mention(named.recordId)) : whole
  })
  if (namesRecord(shown)) return ''
  let i = 0
  return shown.replace(/\uE000/g, () => fenced[i++] ?? '')
}

/** A relayed message as its bubble draws it (RelayedMessage): the words, the basis and the quote, never the frame. */
function relayedText(message: UIMessage): string | null {
  const mark = relayMarkOf(message)
  if (!mark) return null
  const text = message.parts.flatMap(p => (p.type === 'text' ? [p.text] : [])).join('')
  const parts = relayPartsOf(mark.from, text)
  return [parts.words, parts.basis, parts.quote].filter((x): x is string => x !== null).join('\n')
}

/** The form both sides are compared in (full-width digits, half-width kana, upper case all read the same). */
export function searchKey(text: string): string {
  return text.normalize('NFKC').toLowerCase()
}

/** What the member reads of a message: not the app's instructions to the AI, nor an automatic start (drawn as one line). */
export function readableText(message: UIMessage, drawn: DrawnWords): string {
  if (message.role === 'user' && (appInstructionOf(message) || isAutomaticStartMessage(message))) return ''
  const relayed = relayedText(message)
  if (relayed !== null) return relayed
  return message.parts.flatMap(part => {
    // The member's own words are drawn as typed; the AI's as Markdown unless the member turned that off.
    if (part.type === 'text') return [message.role === 'assistant' && drawn.markdown ? drawnMarkdown(part.text, drawn.mention) : part.text]
    if (part.type === STEER_PART_TYPE) {
      const record = readSteerRecord((part as { data?: unknown }).data)
      return record ? [steerShownText(record)] : []
    }
    return []
  }).join('\n')
}

/** The ids of the messages holding `query`, newest first; nothing for a blank query. */
export function conversationHits(messages: readonly UIMessage[], query: string, drawn: DrawnWords): string[] {
  const needle = searchKey(query.trim())
  if (!needle) return []
  const hits: string[] = []
  for (let i = messages.length - 1; i >= 0; i--) {
    if (searchKey(readableText(messages[i], drawn)).includes(needle)) hits.push(messages[i].id)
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
