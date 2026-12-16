import type { UIMessage } from 'ai'
import { STEER_PART_TYPE, canSteerText } from '../../../shared/steer'
import { QUEUED_SENDS_SEPARATOR } from '../../../shared/own-words'

// Messages the member sends while the AI works (shared/steer.ts): pushed into
// the running turn when the agent can take them, otherwise they wait above the
// input until the turn ends. Pure rules; the hook is useSteering.

/** What a message that waits for the running turn to end carries. */
export interface QueuedSendContent {
  text: string
  files?: File[]
  filePaths?: string[]
  /** Its `data-steer` part, when the agent took it but did not read it in time. */
  steerPartId?: string
  /** 「本人の頼み」: main's mark for this text, issued at the press that sent it (shared/own-words.ts). */
  ownWordsMark?: string
}

/**
 * A message that waits for the running turn to end. `id` stays the same while it waits (chips act on it by id, so a
 * chip removed or moved meanwhile never makes an action land on another one). `hold`: the queue does not go out while
 * one is being told to the running work (`steering`, the answer not back yet) or put right (`editing`).
 */
export interface QueuedSend extends QueuedSendContent {
  id: string
  hold?: 'steering' | 'editing'
}

let lastQueuedSendId = 0
/** A new waiting message, with its own id. */
export function queuedSend(content: QueuedSendContent): QueuedSend {
  lastQueuedSendId += 1
  return { ...content, id: `queued-${lastQueuedSendId}` }
}

/** The one with `id` changed by `change`; the others as they are. */
export function updatedQueue(queue: readonly QueuedSend[], id: string, change: (item: QueuedSend) => QueuedSend): QueuedSend[] {
  return queue.map(item => item.id === id ? change(item) : item)
}

/** The item without its hold. */
export function released(item: QueuedSend): QueuedSend {
  const { hold: _hold, ...rest } = item
  void _hold
  return rest
}

/** Nothing may go out yet: one is being told to the running work, or put right. */
export const queueHeld = (queue: readonly QueuedSend[]) => queue.some(item => !!item.hold)

/**
 * How a message sent while the AI works goes (chat UI memo 2026-12-16 item 4, owner FB on PR #1256): `after`
 * 「終わってから送る」 — the send button (and ⇧⌘Enter): it waits above the input as a chip; `now` 「今の作業に伝える」 — ⌘Enter,
 * or a chip's button: into the running turn when the agent can take it, else it waits all the same.
 */
export type SendWhileWorking = 'now' | 'after'

/** What can go into the running turn at all (the agent's capability aside): words only, no images or files. */
export function steerable(item: QueuedSendContent): boolean {
  return !item.files?.length && !item.filePaths?.length && canSteerText(item.text)
}

/**
 * A waiting message's words changed (直す), and it no longer waits for that. Only the words: its images, files and steer
 * part stay; empty words or an id that is not there change no words. The member's mark was issued for the words pressed
 * (own-words.ts), so an edited message carries none: it goes out as the app's, like any message whose words are not
 * the ones pressed.
 */
export function editedQueue(queue: readonly QueuedSend[], id: string, text: string): QueuedSend[] {
  return updatedQueue(queue, id, item => {
    if (!text.trim() || text === item.text) return released(item)
    const { ownWordsMark: _mark, ...rest } = released(item)
    void _mark
    return { ...rest, text }
  })
}

/** The waiting message `id` moved to place `to` (a drag, or Alt+↑/↓ on a chip); a place outside the queue moves nothing. */
export function movedQueue(queue: readonly QueuedSend[], id: string, to: number): QueuedSend[] {
  const from = queue.findIndex(item => item.id === id)
  if (from < 0 || to < 0 || to >= queue.length || to === from) return [...queue]
  const next = queue.filter((_, i) => i !== from)
  next.splice(to, 0, queue[from])
  return next
}

/** The part id the chat server gave a steered instruction (`data-steer`). */
export const steerPartId = (steerId: string) => `steer-${steerId}`

/** Steered instructions the agent never read: their bubbles leave the reply (they are sent again). */
export function unreadSteerParts(queue: readonly QueuedSendContent[]): Set<string> {
  return new Set(queue.flatMap(item => item.steerPartId ? [item.steerPartId] : []))
}

/** The messages without those parts (assistant messages only); the same array when there are none. */
export function withoutSteerParts(messages: UIMessage[], ids: ReadonlySet<string>): UIMessage[] {
  if (!ids.size) return messages
  return messages.map(m => m.role !== 'assistant' ? m : { ...m, parts: m.parts.filter(p => !(p.type === STEER_PART_TYPE && ids.has((p as { id?: string }).id ?? ''))) })
}

/** All waiting messages as one: one more turn, not a race of several. */
export function mergeQueuedSends(queue: readonly QueuedSendContent[]): { text: string; files?: File[]; filePaths?: string[]; ownWordsMarks?: string[] } {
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

/** The input after waiting texts go back into it (after a stop or an error, or 消す). */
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
 * The composer after messages that did not go out come back into it (消す,
 * a stop or an error, a send cut short): what it already holds first, then each
 * message in order — texts as draftWith, every image kept (none dropped, no
 * limit), file references once each, like mergeQueuedSends.
 */
export function returnedToInput(input: ComposerContents, items: readonly QueuedSendContent[]): ComposerContents {
  return {
    text: draftWith(input.text, items.map(item => item.text)),
    files: [...input.files, ...items.flatMap(item => item.files ?? [])],
    filePaths: [...new Set([...input.filePaths, ...items.flatMap(item => item.filePaths ?? [])])],
  }
}
