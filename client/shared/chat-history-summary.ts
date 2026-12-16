import type { ChatSession, ChatSessionSummary } from './chat-history'
import { linksOf, summaryLinks } from './consultation-links'
import { automaticStartRecordId, isAutomaticStartText } from './automatic-start'
import { replyAnswerText, splitReply, type ReplyPart } from './reply-answer'
import { RESTORED_TOOL_PART_TYPE } from './tool-display'

/** Longest preview kept in a summary (the sidebar shows one truncated line). */
export const SUMMARY_PREVIEW_CHARS = 120

/**
 * The sidebar's one-line preview: the last words of the last message that has any — for a reply, its answer
 * (`reply-answer.ts`: the words after its last tool call, what the AI said once its work was done), tool markers and runs
 * of whitespace removed. A reply's earlier texts are the AI's notes to itself while working, often English (staging
 * 2026-11-29: 「Retry tasks without minutes link.」 headed the row of a consultation that ended in a Japanese summary);
 * a reply with no answer (only tool work, or an answer without any Japanese) is skipped for the words before it.
 */
export function sessionPreview(session: Pick<ChatSession, 'messages'>): string {
  for (let i = session.messages.length - 1; i >= 0; i--) {
    const message = session.messages[i]
    // The app's instruction to the AI is not the member's words (app-instruction.ts).
    if (message.id === '1' || message.appInstruction || !message.content.trim() || isAutomaticStart(message)) continue
    const words = message.role === 'assistant' ? storedReplyAnswer(message.content) : message.content
    // Fenced blocks go first over the whole text (one linear pass), then only a bounded head is cleaned: a reply can be
    // tens of KB and only 120 characters are shown.
    const line = plainPreviewText(withoutFencedBlocks(words).slice(0, SUMMARY_PREVIEW_CHARS * 8)).slice(0, SUMMARY_PREVIEW_CHARS)
    if (line) return line
  }
  return ''
}

/** A stored reply's answer: its `[Tool: …]` markers read as the tool calls they were (one rule, `splitReply`). */
function storedReplyAnswer(content: string): string {
  const parts = content.split(/\[Tool:[^\]]*\]/).flatMap((text, i): ReplyPart[] => (i === 0 ? [{ type: 'text', text }] : [{ type: RESTORED_TOOL_PART_TYPE }, { type: 'text', text }]))
  return replyAnswerText(parts, splitReply(parts, 'ended'))
}

/**
 * Fenced code blocks (``` or ~~~, any info string such as `acb-slide`) removed whole; one cut off by the end goes to the
 * end. With lines, a fence opens and closes only on a line of its own (as Markdown reads it: backticks inside the code
 * never close it); a stored preview has no lines left, so there any run of three closes the one that opened.
 */
function withoutFencedBlocks(text: string): string {
  if (!text.includes('\n')) return withoutFencesInOneLine(text)
  const kept: string[] = []
  let fence: string | null = null
  for (const line of text.split('\n')) {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null
      continue
    }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (open) fence = open[1]
    else kept.push(line)
  }
  return kept.join('\n')
}

function withoutFencesInOneLine(text: string): string {
  const open = /(`{3,}|~{3,})/g
  let out = ''
  let from = 0
  for (let m = open.exec(text); m; m = open.exec(text)) {
    out += text.slice(from, m.index) + ' '
    const close = text.indexOf(m[1], m.index + m[1].length)
    if (close < 0) return out
    from = close + m[1].length
    open.lastIndex = from
  }
  return out + text.slice(from)
}

/**
 * The words of a reply as one plain line for the consultation list (staging 2026-11-29: rows showed `**`, a whole
 * ```` ```acb-slide <div style=… ```` block and inline-code backticks): tool markers, fenced blocks (a rich reply's slide or
 * diagram is no words), HTML tags, Markdown emphasis, heading / list / quote marks and link targets removed, inline code
 * kept as its text, whitespace one space. Display only: what is stored in a conversation is never changed.
 */
export function plainPreviewText(text: string): string {
  // Inline code is its words as written: set aside first, so neither the tag nor the emphasis rules touch `a<b`.
  const code: string[] = []
  const words = withoutFencedBlocks(text.replace(/\[Tool:[^\]]*\]/g, ' '))
    .replace(/`+([^`]*)`+/g, (_, inner: string) => `${code.push(inner) - 1}`)
    .replace(/`/g, '')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/<((?:https?|mailto):[^<>\s]+)>/g, '$1')
    // A tag, or one cut off by the end of a stored preview (`<div style=…`: a name, then nothing or an attribute);
    // never 「a < b」 or 「a<b です」.
    .replace(/<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?>/g, ' ')
    .replace(/<[A-Za-z][A-Za-z0-9-]*(?:\s+[\w:-]+=[^<>]*)?$/, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)?/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)?/g, '$1')
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d+[.)][ \t]+)/gm, '')
    .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
    .replace(/\*(\S(?:[^*]*?\S)?)\*/g, '$1')
    .replace(/(^|[^\p{L}\p{N}_])_(\S(?:[^_]*?\S)?)_(?![\p{L}\p{N}_])/gu, '$1$2')
    .replace(/\*\*|~~/g, '')
  return words.replace(/(\d+)/g, (_, i: string) => code[Number(i)] ?? '').replace(/\s+/g, ' ').trim()
}

type StoredMessage = ChatSession['messages'][number]

/** The app's own automatic first message (automatic-start.ts): its instructions, never the member's words. */
function isAutomaticStart(message: StoredMessage): boolean {
  return message.role === 'user' && message.appSent === true && isAutomaticStartText(message.content)
}

/**
 * Started by the app and never written in by the member: at least one user message, every one the app's automatic start,
 * no words steered into a reply and no draft (the draft is the member's too).
 */
function aiOnlyOf(session: ChatSession): Pick<ChatSessionSummary, 'aiOnly' | 'automaticRecordId'> {
  const users = session.messages.filter(message => message.role === 'user')
  const first = users[0]
  const recordId = first && isAutomaticStart(first) ? automaticStartRecordId(first.content) : null
  const aiOnly = users.length > 0 && users.every(isAutomaticStart) && !session.draftInput?.trim()
    && !session.messages.some(message => (message.steerInstructions?.length ?? 0) > 0)
  return { ...(aiOnly ? { aiOnly: true as const } : {}), ...(recordId ? { automaticRecordId: recordId } : {}) }
}

/**
 * Started by the app and ended without the member (archive memo §5, owner decision 2): every user message is one the app
 * sent in the member's place, the first is the app's automatic start (an AI の番, a 来た連絡's judgement, a scheduled job,
 * an outside work: automatic-start.ts), nothing was steered and there is no draft. A Skill's ［実行］ (`chat.newConsultation`:
 * `appSent`, but not an automatic start) and anything the member wrote in are the member's (the 14-day rule).
 */
export function isAppStarted(session: Pick<ChatSession, 'messages' | 'draftInput'>): boolean {
  const users = session.messages.filter(message => message.role === 'user')
  return users.length > 0 && isAutomaticStart(users[0]) && users.every(message => message.appSent === true)
    && !session.draftInput?.trim() && !session.messages.some(message => (message.steerInstructions?.length ?? 0) > 0)
}

/** Nothing sent yet: no stored conversation, or one without a member's message (a draft may exist). */
export function isUnsent(session: Pick<ChatSessionSummary, 'sent'> | undefined): boolean {
  return !session || session.sent === false
}

/**
 * Unsent, no draft, never renamed or pinned: nothing worth keeping once its tab is closed. The one rule of a blank
 * conversation, for the list (renderer) and `deleteIfBlank` (main, which decides on the live copy).
 */
export function isEmptyConversation(session: Pick<ChatSessionSummary, 'sent' | 'draftInput' | 'pinned' | 'titleAutoGenerated'> | undefined): boolean {
  return isUnsent(session) && !session?.draftInput?.trim() && !session?.pinned && session?.titleAutoGenerated !== false
}

/** Everything the session lists need, without the message bodies. */
export function summarizeSession(session: ChatSession): ChatSessionSummary {
  return {
    id: session.id,
    companyId: session.companyId,
    title: session.title,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    messageCount: session.messages.length,
    sent: session.messages.some(message => message.role === 'user'),
    preview: sessionPreview(session),
    ...(session.draftInput ? { draftInput: session.draftInput } : {}),
    ...(session.titleAutoGenerated !== undefined ? { titleAutoGenerated: session.titleAutoGenerated } : {}),
    ...(session.pinned !== undefined ? { pinned: session.pinned } : {}),
    ...(session.pinnedAt !== undefined ? { pinnedAt: session.pinnedAt } : {}),
    ...(session.snoozedUntil ? { snoozedUntil: session.snoozedUntil } : {}),
    ...(session.revision !== undefined ? { revision: session.revision } : {}),
    ...(session.topicRecordId ? { topicRecordId: session.topicRecordId } : {}),
    ...withLinks(summaryLinks(linksOf(session))),
    ...aiOnlyOf(session),
  }
}

function withLinks(links: ChatSessionSummary['links']): Pick<ChatSessionSummary, 'links'> {
  return links ? { links } : {}
}

/** Search normalisation shared by the sidebar (titles, drafts) and the store (message bodies). */
export function normalizeSearchText(text: string): string {
  return text.normalize('NFKC').toLocaleLowerCase()
}
