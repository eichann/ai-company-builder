import type { UIMessage } from 'ai'
import { referenceFromTool, type ConsultationReference } from '../../../shared/consultation-reference'
import type { ChatSession } from '../../../shared/chat-history'
import type { GenerateTitleRequest } from '../../../shared/chat-server-api'
import { REVIEW_PART_TYPE, readReviewRecord, type ReviewRecord } from '../../../shared/review-request'
import { appCardKindOf, appCardPartsOf, storedAppCardsOf } from '../../../shared/app-card-kinds'
import { FILE_LINKED_PART_TYPE, readFileLinkedPart, type FileLinkedPart } from '../../../shared/consultation-task'
import { restoreTextWithChoices, storedChoiceFromPart, storedSteerFromPart, type StoredChoicePrompt, type StoredSteer } from './choiceHistory'
import { restoredNotOpenedLine } from '../../../shared/browser-not-ready'
import { FAILED_TOOL_LINE, RESTORED_TOOL_PART_TYPE, TOOL_MARKER_RE, restoredToolLine, storedToolLine, type StoredToolLine } from '../../../shared/tool-display'
import { toolRowOf } from './toolRows'
import { appInstructionOf, appSentOf, readAppInstruction } from '../../../shared/app-instruction'
import { isAutomaticStartText } from '../../../shared/automatic-start'
import { appLineOf } from '../../../shared/own-words'
import { droppedRecordsOf, readDroppedRecords } from '../../../shared/record-drop'
import { relayMarkOf } from '../../../shared/relay'
import { SECOND_OPINION_PART_TYPE, readSecondOpinionRecord, type SecondOpinionRecord } from '../../../shared/agents/second-opinion'

// Conversion between the chat's live messages (AI SDK UIMessage) and the
// stored history (shared/chat-history.ts ChatSession). Pure; the history
// store and its fingerprints depend on the exact output, so keep it stable.

export type SessionMessage = ChatSession['messages'][0]

/** Autosave cadence (was 1 s; every tick re-serialised whole conversations in every tab). */
export const AUTOSAVE_INTERVAL_MS = 4000

export function uiMessageToSessionMessage(msg: UIMessage, timestamp: Date): SessionMessage {
  let content = ''
  let thinking: string | undefined
  const consultationReferences: ConsultationReference[] = []
  const choicePrompts: StoredChoicePrompt[] = []
  const steerInstructions: StoredSteer[] = []
  const reviewRequests: ReviewRecord[] = []
  // The app's cards (app-card-kinds.ts), each in its kind's field, and in the order the tools produced them (restored in that order).
  const { fields: appCards, order: cardOrder } = storedAppCardsOf(msg.parts as ReadonlyArray<{ type: string; data?: unknown }>)
  const linkedFiles: FileLinkedPart[] = []
  const secondOpinions: SecondOpinionRecord[] = []
  const toolLines: Record<string, StoredToolLine> = {}
  const worked = new Set<string>()
  // Which of the reply's markers were calls that did not work, so a restored row never reads as done.
  const failedCalls: number[] = []
  let calls = 0
  const appInstruction = appInstructionOf(msg)
  const droppedRecords = droppedRecordsOf(msg)
  // 「とまりが伝えました」: the mark the message's id carries (relay.ts), stored as its field too.
  const relay = relayMarkOf(msg)
  for (const part of msg.parts) {
    if (appCardKindOf(part.type)) continue
    if (part.type === FILE_LINKED_PART_TYPE) {
      const linked = readFileLinkedPart((part as { data?: unknown }).data)
      if (linked && !linkedFiles.some(l => l.path === linked.path)) linkedFiles.push(linked)
      continue
    }
    if (part.type === SECOND_OPINION_PART_TYPE) {
      const record = readSecondOpinionRecord((part as { data?: unknown }).data)
      if (record && !secondOpinions.some(r => r.id === record.id)) secondOpinions.push(record)
      continue
    }
    if (part.type === REVIEW_PART_TYPE) {
      const review = readReviewRecord((part as { data?: unknown }).data)
      if (review && !reviewRequests.some(r => r.id === review.id)) reviewRequests.push(review)
      continue
    }
    // seq: the record's place among this reply's questions and instructions.
    const seq = choicePrompts.length + steerInstructions.length
    const choice = storedChoiceFromPart(part as { type: string; data?: unknown }, content.length, choicePrompts, seq)
    if (choice) { choicePrompts.push(choice); continue }
    const steer = storedSteerFromPart(part as { type: string; data?: unknown }, content.length, steerInstructions, seq)
    if (steer) { steerInstructions.push(steer); continue }
    const p = part as { type: string; toolName?: string; output?: unknown; data?: ConsultationReference }
    const ref = p.type === 'data-consultation-reference' ? p.data : referenceFromTool(p.toolName || p.type.replace(/^tool-/, ''), p.output)
    if (ref && !consultationReferences.some(r => r.id === ref.id)) consultationReferences.push(ref)
    if (part.type === 'text') content += part.text
    if (part.type === 'reasoning') thinking = (thinking || '') + part.text
    // Tool calls are kept as `[Tool: name]` markers (the hand-off compares this text), plus the labels of the app's tools.
    const row = toolRowOf(part)
    if (row) {
      content += `\n[Tool: ${row.toolName}]`
      const failed = !!row.failure || !!row.line.failed || row.state === 'output-error'
      if (failed) failedCalls.push(calls)
      calls++
      const stored = failed ? undefined : storedToolLine(row.toolName, row.line)
      // One label a tool: a call that did its work speaks for the ones that were stopped (browserPcOpen.ts).
      if (stored && !(row.line.stopped && worked.has(row.toolName))) toolLines[row.toolName] = stored
      if (!row.line.stopped) worked.add(row.toolName)
    }
  }
  return {
    id: msg.id,
    role: msg.role as 'user' | 'assistant',
    content,
    timestamp: timestamp.toISOString(),
    thinking,
    ...(consultationReferences.length ? { consultationReferences } : {}),
    ...(choicePrompts.length ? { choicePrompts } : {}),
    ...(steerInstructions.length ? { steerInstructions } : {}),
    ...(reviewRequests.length ? { reviewRequests } : {}),
    ...appCards,
    ...(cardOrder.length > 1 ? { cardOrder } : {}),
    ...(linkedFiles.length ? { linkedFiles } : {}),
    ...(secondOpinions.length ? { secondOpinions } : {}),
    ...(Object.keys(toolLines).length ? { toolLines } : {}),
    ...(failedCalls.length ? { failedCalls } : {}),
    ...(appInstruction ? { appInstruction } : {}),
    ...(appSentOf(msg) ? { appSent: true as const } : {}),
    ...(appLineOf(msg) ? { appLine: true as const } : {}),
    ...(droppedRecords.length ? { droppedRecords } : {}),
    ...(relay ? { relay } : {}),
  }
}

// Converted messages, per UIMessage object: while a reply streams only its own
// object changes (@ai-sdk/react replaces just the last message), so an
// autosave converts one message instead of the whole conversation.
const sessionMessageCache = new WeakMap<UIMessage, { at: number; images?: string[]; referenceFiles?: string[]; value: SessionMessage }>()

export function sessionMessageFor(msg: UIMessage, timestamp: Date, images?: string[], referenceFiles?: string[]): SessionMessage {
  const cached = sessionMessageCache.get(msg)
  if (cached && cached.at === timestamp.getTime() && cached.images === images && cached.referenceFiles === referenceFiles) return cached.value
  const value = {
    ...uiMessageToSessionMessage(msg, timestamp),
    ...(images ? { images } : {}),
    ...(referenceFiles ? { referenceFiles } : {}),
  }
  sessionMessageCache.set(msg, { at: timestamp.getTime(), images, referenceFiles, value })
  return value
}

/**
 * What an autosave compares to skip a save that would change nothing: the words and parts of the conversation, the
 * draft, the AI's session and the reply style (title and topic are metadata, changed by patch). Computed the same way
 * for a session the tab is about to save and for one it just restored, so a restored conversation is not written back
 * unchanged (every open tab did that at each start: a save, a change notice and a list re-read per tab).
 */
export function saveFingerprint(session: Pick<ChatSession, 'id' | 'messages' | 'draftInput' | 'claudeSessionId' | 'agentSession' | 'replyStyle'>): string {
  return JSON.stringify([session.id, session.messages, session.draftInput ?? '', session.claudeSessionId || undefined, session.agentSession, session.replyStyle === 'rich' ? 'rich' : undefined])
}

/** Same objects in the same order (Object.is): nothing a save is built from changed. */
export function sameSaveInputs(a: unknown[] | null, b: unknown[]): boolean {
  return !!a && a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
}

export function sessionMessageToUIMessage(msg: SessionMessage): UIMessage {
  const parts: UIMessage['parts'] = []
  if (msg.thinking) {
    parts.push({ type: 'reasoning' as const, text: msg.thinking })
  }
  // Answered (or closed) choice prompts come back collapsed, with the member's answer, where they were asked.
  const toolCalls = { n: 0 }
  const failed = new Set(Array.isArray(msg.failedCalls) ? msg.failedCalls : [])
  for (const part of restoreTextWithChoices(msg.content, msg.choicePrompts, msg.steerInstructions)) {
    if (part.type === 'text') parts.push(...restoreToolMarkers(part.text, msg.toolLines, toolCalls, failed))
    else parts.push(part)
  }
  for (const ref of msg.consultationReferences || []) parts.push({ type: 'data-consultation-reference', data: ref })
  const cards = appCardPartsOf(msg) as unknown as UIMessage['parts']
  parts.push(...inCardOrder(cards, msg.cardOrder))
  for (const stored of msg.linkedFiles || []) {
    const linked = readFileLinkedPart(stored)
    if (linked) parts.push({ type: FILE_LINKED_PART_TYPE, id: `file-linked-${linked.path}`, data: linked })
  }
  for (const stored of msg.secondOpinions || []) {
    const record = readSecondOpinionRecord(stored)
    if (record) parts.push({ type: SECOND_OPINION_PART_TYPE, id: `second-opinion-${record.id}`, data: record })
  }
  for (const review of msg.reviewRequests || []) {
    const record = readReviewRecord(review)
    if (record) parts.push({ type: REVIEW_PART_TYPE, id: `review-${record.id}`, data: record })
  }
  const appInstruction = readAppInstruction(msg.appInstruction)
  const droppedRecords = readDroppedRecords(msg.droppedRecords)
  // A relayed message stays the app's (`appSent`) even when an older app's re-save kept only its id.
  const relay = relayMarkOf(msg)
  const appSent = msg.appSent === true || relay !== null
  return {
    id: msg.id,
    role: msg.role as 'user' | 'assistant',
    ...(appInstruction || appSent || msg.appLine === true || droppedRecords.length
      ? { metadata: { ...(appInstruction ? { appInstruction } : {}), ...(appSent ? { appSent: true } : {}), ...(msg.appLine === true ? { appLine: true } : {}), ...(droppedRecords.length ? { droppedRecords } : {}), ...(relay ? { relay } : {}) } } : {}),
    parts,
  }
}

/** A stored text with its `\n[Tool: name]` markers turned back into tool rows (saved again as the same markers). */
export function restoreToolMarkers(text: string, toolLines: SessionMessage['toolLines'], counter = { n: 0 }, failed: ReadonlySet<number> = new Set()): UIMessage['parts'] {
  const parts: UIMessage['parts'] = []
  let from = 0
  for (const match of text.matchAll(TOOL_MARKER_RE)) {
    const at = match.index ?? 0
    if (at > from) parts.push({ type: 'text', text: text.slice(from, at) })
    const toolName = match[1]
    const line = failed.has(counter.n) ? FAILED_TOOL_LINE
      : restoredNotOpenedLine(toolName, toolLines?.[toolName]?.label) ?? restoredToolLine(toolName, toolLines?.[toolName])
    parts.push({ type: RESTORED_TOOL_PART_TYPE, id: `tool-call-${counter.n++}`, data: { toolName, line } } as UIMessage['parts'][number])
    from = at + match[0].length
  }
  if (from === 0) return [{ type: 'text', text }]
  if (from < text.length) parts.push({ type: 'text', text: text.slice(from) })
  return parts
}

/** Cards in their stored order (`cardOrder`); a card it does not name keeps its place after the named ones. */
export function inCardOrder(cards: UIMessage['parts'], order: string[] | undefined): UIMessage['parts'] {
  if (!Array.isArray(order) || order.length === 0) return cards
  const rank = (part: UIMessage['parts'][number]) => {
    const i = order.indexOf((part as { id?: string }).id ?? '')
    return i === -1 ? order.length : i
  }
  return cards.map((part, i) => ({ part, i })).sort((a, b) => rank(a.part) - rank(b.part) || a.i - b.i).map(x => x.part)
}

/** The plain text of a message (its text parts). */
export function messageText(msg: UIMessage): string {
  let text = ''
  for (const part of msg.parts) {
    if (part.type === 'text') text += part.text
  }
  return text
}

/** The app's automatic first message (automatic-start.ts): its instructions to the AI, never the member's words. */
export function isAutomaticStartMessage(msg: UIMessage): boolean {
  return msg.role === 'user' && appSentOf(msg) && isAutomaticStartText(messageText(msg))
}

/** What the member wrote in the conversation themselves: never the app's words sent for them, nor its instructions. */
export function memberWords(messages: readonly UIMessage[]): string[] {
  return messages.filter(m => m.role === 'user' && !appSentOf(m) && !appInstructionOf(m)).map(messageText).filter(text => text !== '')
}

/** A new conversation's first message: the assistant's greeting (id '1'). */
export function greetingMessages(text: string): UIMessage[] {
  return [{ id: '1', role: 'assistant' as const, parts: [{ type: 'text' as const, text }] }]
}

/**
 * The transcript sent for title generation: the greeting left out, the next
 * six messages, empty ones dropped.
 */
export function titleTranscript(messages: UIMessage[]): GenerateTitleRequest['messages'] {
  return messages.slice(1, 7).filter(m => !appInstructionOf(m)).map(m => ({
    role: m.role as 'user' | 'assistant',
    content: messageText(m),
  })).filter(m => m.content.trim().length > 0)
}
