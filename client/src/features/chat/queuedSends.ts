import type { UIMessage } from 'ai'
import { STEER_PART_TYPE, canSteerText } from '../../../shared/steer'
import { QUEUED_SENDS_SEPARATOR } from '../../../shared/own-words'

// Messages the member sends while the AI works (shared/steer.ts): pushed into
// the running turn when the agent can take them, otherwise they wait above the
// input until the turn ends. Pure rules; the hook is useSteering.

/** A message that waits for the running turn to end. */
export interface QueuedSend {
  text: string
  files?: File[]
  filePaths?: string[]
  /** Its `data-steer` part, when the agent took it but did not read it in time. */
  steerPartId?: string
  /** 「本人の頼み」: main's mark for this text, issued at the press that sent it (shared/own-words.ts). */
  ownWordsMark?: string
}

/**
 * How a message sent while the AI works goes (chat UI memo 2026-12-16 item 4, owner FB on PR #1256): `after`
 * 「終わってから送る」 — the send button (and ⇧⌘Enter): it waits above the input as a chip; `now` 「今の作業に伝える」 — ⌘Enter,
 * or a chip's button: into the running turn when the agent can take it, else it waits all the same.
 */
export type SendWhileWorking = 'now' | 'after'

/** What can go into the running turn at all (the agent's capability aside): words only, no images or files. */
export function steerable(item: QueuedSend): boolean {
  return !item.files?.length && !item.filePaths?.length && canSteerText(item.text)
}

/** `item` put back at `at` (clamped to the queue): a chip whose 「今の作業に伝える」 did not reach the AI keeps its place. */
export function insertedQueue(queue: readonly QueuedSend[], item: QueuedSend, at: number): QueuedSend[] {
  const index = Math.max(0, Math.min(at, queue.length))
  return [...queue.slice(0, index), item, ...queue.slice(index)]
}

/**
 * A waiting message's words changed (直す). Only the words: its images, files and steer part stay; empty words or an index
 * that is not there leave the queue as it was. The member's mark was issued for the words pressed (own-words.ts), so an
 * edited message carries none: it goes out as the app's, like any message whose words are not the ones pressed.
 */
export function editedQueue(queue: readonly QueuedSend[], index: number, text: string): QueuedSend[] {
  const item = queue[index]
  if (!item || !text.trim() || text === item.text) return [...queue]
  const { ownWordsMark: _mark, ...rest } = item
  void _mark
  return queue.map((it, i) => i === index ? { ...rest, text } : it)
}

/** A waiting message moved to place `to` (a drag, or Alt+↑/↓ on a chip); a place outside the queue moves nothing. */
export function movedQueue(queue: readonly QueuedSend[], from: number, to: number): QueuedSend[] {
  if (!queue[from] || to < 0 || to >= queue.length || to === from) return [...queue]
  const next = queue.filter((_, i) => i !== from)
  next.splice(to, 0, queue[from])
  return next
}

/** The part id the chat server gave a steered instruction (`data-steer`). */
export const steerPartId = (steerId: string) => `steer-${steerId}`

/** Steered instructions the agent never read: their bubbles leave the reply (they are sent again). */
export function unreadSteerParts(queue: readonly QueuedSend[]): Set<string> {
  return new Set(queue.flatMap(item => item.steerPartId ? [item.steerPartId] : []))
}

/** The messages without those parts (assistant messages only); the same array when there are none. */
export function withoutSteerParts(messages: UIMessage[], ids: ReadonlySet<string>): UIMessage[] {
  if (!ids.size) return messages
  return messages.map(m => m.role !== 'assistant' ? m : { ...m, parts: m.parts.filter(p => !(p.type === STEER_PART_TYPE && ids.has((p as { id?: string }).id ?? ''))) })
}

/** All waiting messages as one: one more turn, not a race of several. */
export function mergeQueuedSends(queue: readonly QueuedSend[]): { text: string; files?: File[]; filePaths?: string[]; ownWordsMarks?: string[] } {
  const files = queue.flatMap(item => item.files ?? [])
  const filePaths = [...new Set(queue.flatMap(item => item.filePaths ?? []))]
  // The merged message is the person's own words only when every part of it is (the chat server joins the marks' texts
  // with the same separator and compares).
  const marks = queue.map(item => item.ownWordsMark)
  const ownWordsMarks = marks.length > 0 && marks.every((mark): mark is string => !!mark) ? marks : undefined
  return {
    text: queue.map(item => item.text).join(QUEUED_SENDS_SEPARATOR),
    files: files.length ? files : undefined,
    filePaths: filePaths.length ? filePaths : undefined,
    ...(ownWordsMarks ? { ownWordsMarks } : {}),
  }
}

/** The input after waiting texts go back into it (after a stop or an error, or 取り消す). */
export function draftWith(draft: string, texts: readonly string[]): string {
  return [draft, ...texts].filter(text => text.trim()).join('\n\n')
}

/** What the composer holds: its text and what is attached. */
export interface ComposerContents {
  text: string
  files: File[]
  filePaths: string[]
}

/**
 * The composer after messages that did not go out come back into it (取り消す,
 * a stop or an error, a send cut short): what it already holds first, then each
 * message in order — texts as draftWith, every image kept (none dropped, no
 * limit), file references once each, like mergeQueuedSends.
 */
export function returnedToInput(input: ComposerContents, items: readonly QueuedSend[]): ComposerContents {
  return {
    text: draftWith(input.text, items.map(item => item.text)),
    files: [...input.files, ...items.flatMap(item => item.files ?? [])],
    filePaths: [...new Set([...input.filePaths, ...items.flatMap(item => item.filePaths ?? [])])],
  }
}
