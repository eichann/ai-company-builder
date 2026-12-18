import type { ChatSessionSummary } from '../../../shared/chat-history'
import { isEmptyConversation, isUnsent, normalizeSearchText, plainPreviewText, SUMMARY_PREVIEW_CHARS } from '../../../shared/chat-history-summary'
import { consultationLinkedRecord, type ConsultationTopic, type TopicRecordLook } from '../../../shared/consultation-topics'

export interface ConversationTab { id: string; title: string; sessionId: string | null }

// The blank rule lives with the summaries (main's `deleteIfBlank` applies it too).
export { isEmptyConversation, isUnsent } from '../../../shared/chat-history-summary'

/** The text a cleaned one-line preview keeps: tool markers dropped, whitespace one space. */
function oneLine(text: string): string {
  return text.replace(/\[Tool:[^\]]*\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120)
}

/**
 * A row's second line while no turn runs: the draft, else the last words of the conversation;
 * 「（まだ何も書いていません）」 only when the member has sent nothing yet. A consultation that has
 * been had but has no words to show (the app started it, its replies were only tool work) shows
 * no line rather than an invitation to start.
 */
export function conversationLine(session: ChatSessionSummary | undefined): string | undefined {
  const draft = session?.draftInput?.trim()
  if (draft) return `下書き：${oneLine(draft)}`
  // Plain words also for a summary stored before the preview was made plain (no Markdown, fences or tags).
  const preview = session?.preview ? plainPreviewText(session.preview).slice(0, SUMMARY_PREVIEW_CHARS) : ''
  if (preview) return preview
  return isUnsent(session) ? '（まだ何も書いていません）' : undefined
}

/**
 * Every record a consultation is linked to (つながり, summary `links`), its main topic first, then the others in the
 * order they were linked. The topic (`topicRecordId`) is the authority for the main one, as in the store.
 */
export function linkedRecordIds(session: Pick<ChatSessionSummary, 'topicRecordId' | 'links'> | undefined): string[] {
  const ids = session?.topicRecordId ? [session.topicRecordId] : []
  for (const link of session?.links ?? []) if (link.kind === 'record' && !ids.includes(link.id)) ids.push(link.id)
  return ids
}

/**
 * What a row shows of its links (decisions 8 and 13 of 2026-11-28): the first one the member may read — the main topic
 * when it is readable — and how many more readable ones (「ほか N 件」). A record the server did not let this member read
 * (null) or has not answered for yet (absent) is neither shown nor counted, so the count never tells of a record the
 * member cannot see.
 */
function linkMarkOf(ids: readonly string[], topics: ReadonlyMap<string, ConsultationTopic | null> | undefined): { linked: TopicRecordLook | null; moreLinks: number } {
  const readable = readableLinks(ids, topics)
  return { linked: readable[0] ?? null, moreLinks: Math.max(0, readable.length - 1) }
}

/** The linked records the server answered as readable, in `ids`' order (null or not answered yet → left out). */
export function readableLinks(ids: readonly string[], topics: ReadonlyMap<string, ConsultationTopic | null> | undefined): TopicRecordLook[] {
  return ids.flatMap(id => { const look = consultationLinkedRecord(topics?.get(id)); return look ? [look] : [] })
}

/** 「ほか N 件」 under a row's linked record, or nothing for none. */
export function moreLinksText(count: number): string | null {
  return count > 0 ? `ほか ${count} 件` : null
}

/**
 * Rows of the conversation list. Sessions are summaries (no message bodies);
 * a search over message bodies runs in the main process
 * (`searchChatSessions`) and arrives as `contentMatches`. Titles and drafts
 * are matched here, so a blank tab or a just-renamed one is found at once.
 * A row also carries, and is found by, the やること / 案件 it is about (`topics`, by topic record
 * id, from the company server: a record the member cannot read is null and never shown or matched).
 */
export function buildConversationRows(sessions: ChatSessionSummary[], tabs: ConversationTab[], query: string, contentMatches?: ReadonlySet<string>, topics?: ReadonlyMap<string, ConsultationTopic | null>) {
    const byId = new Map(sessions.map(s => [s.id, s]))
    const openIds = new Set(tabs.map(t => t.sessionId))
    const linksOf = (session: ChatSessionSummary | undefined) => { const linkIds = linkedRecordIds(session); return { linkIds, ...linkMarkOf(linkIds, topics) } }
    const open = tabs.map(tab => {
      const session = byId.get(tab.sessionId ?? '')
      return { key: tab.id, tab, session, title: session?.title ?? tab.title, ...linksOf(session) }
    })
    const past = sessions.filter(s => !openIds.has(s.id) && !isEmptyConversation(s)).map(session => ({ key: session.id, tab: undefined, session, title: session.title, ...linksOf(session) }))
    const needle = normalizeSearchText(query.trim())
    return [...open, ...past].filter(row => !needle || (row.session && contentMatches?.has(row.session.id)) ||
      [row.title, row.session?.draftInput ?? '', row.linked?.title ?? ''].some(text => normalizeSearchText(text).includes(needle)))
      .sort((a, b) => Number(!!b.tab) - Number(!!a.tab) || Number(!!b.session?.pinned) - Number(!!a.session?.pinned) ||
        // A tab with nothing stored yet is the newest (a just-started conversation on top).
        (b.session?.updatedAt ?? '\uffff').localeCompare(a.session?.updatedAt ?? '\uffff'))
}

/**
 * The line under the search box: 「N件」 for a search (the rows it shows), 「N件の相談」 otherwise — and nothing for an
 * empty list, which 「まだ相談はありません」 already says (owner decision 2026-11-28, 20番-8: never said twice).
 * 「N件の相談」 counts only consultations worth keeping (`isEmptyConversation`): the blank 「新しい相談」 a member sees
 * on the first day is not a consultation yet, so it never makes 「1件の相談」.
 */
export function listCountText(rows: readonly { session?: ChatSessionSummary }[], searching: boolean): string | null {
  const count = consultationCount(rows, searching)
  if (searching) return `${count}件`
  return count > 0 ? `${count}件の相談` : null
}

/**
 * How many consultations `rows` hold, for the count under the search box and on each group heading: a search counts
 * the rows it shows; otherwise a blank new consultation (`isEmptyConversation`) is not one yet and is left out.
 */
export function consultationCount(rows: readonly { session?: ChatSessionSummary }[], searching: boolean): number {
  return searching ? rows.length : rows.filter(row => !isEmptyConversation(row.session)).length
}

/**
 * `text` cut into the parts that match `query` the way the search does (NFKC, case-insensitive:
 * 「ｍｔｇ」 marks 「MTG」) and the rest, in order; no match → one plain part.
 */
export function markMatches(text: string, query: string): { text: string; hit: boolean }[] {
  const needle = normalizeSearchText(query.trim())
  if (!needle) return [{ text, hit: false }]
  // The normalized text with, for each of its code units, where its character starts in `text`.
  let folded = ''
  const from: number[] = []
  for (let i = 0; i < text.length;) {
    const char = String.fromCodePoint(text.codePointAt(i)!)
    const part = normalizeSearchText(char)
    for (let k = 0; k < part.length; k++) from.push(i)
    folded += part
    i += char.length
  }
  from.push(text.length)
  const parts: { text: string; hit: boolean }[] = []
  let done = 0
  for (let at = folded.indexOf(needle); at !== -1; at = folded.indexOf(needle, at + needle.length)) {
    const start = from[at]
    // A match ending inside one character's expansion (㍻ → 平成) marks that whole character.
    let j = at + needle.length
    while (j < folded.length && from[j] === from[j - 1]) j++
    const end = from[j]
    if (start < done) continue
    if (start > done) parts.push({ text: text.slice(done, start), hit: false })
    if (end > start) parts.push({ text: text.slice(start, end), hit: true })
    done = Math.max(done, end)
  }
  if (done < text.length) parts.push({ text: text.slice(done), hit: false })
  return parts.length ? parts : [{ text, hit: false }]
}

/**
 * 「AIへの相談」 for 探す ⌘K: the stored conversations under the titles the list shows, pinned first,
 * then newest; blank leftovers (never listed) are left out.
 */
export function paletteConsultations(sessions: readonly ChatSessionSummary[]): { id: string; title: string }[] {
  return sessions.filter(s => !isEmptyConversation(s) && s.title.trim())
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt.localeCompare(a.updatedAt))
    .map(s => ({ id: s.id, title: s.title }))
}

// Search runs over all sessions before pagination. Open and pinned chats always
// remain visible; the limit only controls ordinary history rows in the sidebar.
export function paginateConversationRows(rows: ReturnType<typeof buildConversationRows>, historyLimit: number) {
  let historyCount = 0
  const visibleRows = rows.filter(row => row.tab || row.session?.pinned || ++historyCount <= historyLimit)
  return { visibleRows, remaining: Math.max(0, historyCount - historyLimit) }
}

/**
 * The consultations about the record open in the middle (owner 2026-11-26, replacing the narrowed list): those linked to
 * that record itself — as their main topic or as another link (decision 7 of 2026-11-28) —, main-topic ones first, each
 * part in the list's order; not those of the things inside it (a 案件's やること's consultations show when that やること is
 * open). Shown as a small section above the full list, which stays as it is; the conversation on screen is never counted
 * as one about the record unless its links say so.
 */
export function rowsAboutRecord<T extends { session?: ChatSessionSummary; linkIds: readonly string[] }>(rows: readonly T[], recordId: string): T[] {
  const linked = rowsLinkedTo(rows, recordId)
  return [...linked.filter(row => row.session?.topicRecordId === recordId), ...linked.filter(row => row.session?.topicRecordId !== recordId)]
}

/** 「いま見ているものの相談だけ」: the rows linked to `recordId` by any link, in the list's own order. */
export function rowsLinkedTo<T extends { linkIds: readonly string[] }>(rows: readonly T[], recordId: string): T[] {
  return rows.filter(row => row.linkIds.includes(recordId))
}
