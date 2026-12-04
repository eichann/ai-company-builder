import type { ChatSessionSummary } from '../../../shared/chat-history'
import type { ElectronPort } from '../../shared/ipc/electron-api'
import { getChatSessionSummaries, onChatHistoryChanged } from './api'

// The company's conversation summaries (「AIへの相談」's list, a record's 「つながっているもの」, each open tab's own
// title and topic), read through ONE reader per window: every change notice (`chatHistory:changed`) used to make each
// of them ask main for the whole list (~400 KB with 900 conversations) on its own, and the open tabs' saves at startup
// made that 450 requests in the owner's startup of 0.7.8 (2026-12-04). Now one request is in flight at a time per
// company; notices and asks that arrive meanwhile share ONE follow-up request, which starts after the last of them.
//
// Freshness: a notice makes the next answer come from a request started after it. Callers that must see their own
// write right away (the synchronous save before 「discard a blank conversation」, a record's 「相談する」) keep
// asking main directly (`getChatSessionSummaries`): an event can arrive after the reply of a synchronous call.

export type ChatSummariesPort = ElectronPort<'getChatSessionSummaries' | 'onChatHistoryChanged'>

export interface ChatSummariesListener {
  next(summaries: ChatSessionSummary[]): void
  error?(error: unknown): void
}

interface Entry {
  /** Change notices seen for this company (the generation a request starts from). */
  generation: number
  /** The latest answer and the generation its request started at. */
  data: ChatSessionSummary[] | null
  dataGeneration: number
  running: { promise: Promise<ChatSessionSummary[]>; generation: number } | null
  /** One request queued behind the running one: every ask and notice meanwhile shares it. */
  queued: Promise<ChatSessionSummary[]> | null
  listeners: Set<ChatSummariesListener>
}

export function createChatSummariesStore(port: () => ChatSummariesPort) {
  const entries = new Map<string, Entry>()
  let unsubscribe: (() => void) | null = null

  function entryOf(companyId: string): Entry {
    let entry = entries.get(companyId)
    if (!entry) {
      entry = { generation: 0, data: null, dataGeneration: -1, running: null, queued: null, listeners: new Set() }
      entries.set(companyId, entry)
    }
    // One notice listener for the window, from the first use on (generations are counted from then).
    unsubscribe ??= port().onChatHistoryChanged(change => {
      const changed = entries.get(change.companyId)
      if (!changed) return
      changed.generation += 1
      if (changed.listeners.size > 0) void fresh(change.companyId, changed).catch(() => undefined)
    })
    return entry
  }

  function start(companyId: string, entry: Entry): Promise<ChatSessionSummary[]> {
    const generation = entry.generation
    const promise = Promise.resolve().then(() => port().getChatSessionSummaries(companyId))
    entry.running = { promise, generation }
    promise.then(summaries => {
      if (generation >= entry.dataGeneration) { entry.data = summaries; entry.dataGeneration = generation }
      for (const listener of [...entry.listeners]) listener.next(summaries)
    }, error => {
      for (const listener of [...entry.listeners]) listener.error?.(error)
    }).finally(() => { if (entry.running?.promise === promise) entry.running = null })
    return promise
  }

  /** An answer from a request that starts now, or after the running one (shared by everyone asking meanwhile). */
  function fresh(companyId: string, entry: Entry): Promise<ChatSessionSummary[]> {
    if (!entry.running) return start(companyId, entry)
    if (!entry.queued) {
      const queued = entry.running.promise.catch(() => undefined).then(() => {
        entry.queued = null
        return start(companyId, entry)
      })
      entry.queued = queued
    }
    return entry.queued
  }

  return {
    /**
     * The summaries as of now: the last answer when no change was noticed since its request started, else the running
     * request when it started after the last notice, else a new (or the queued) request.
     */
    read(companyId: string): Promise<ChatSessionSummary[]> {
      const entry = entryOf(companyId)
      if (entry.data && entry.dataGeneration === entry.generation && !entry.queued) return Promise.resolve(entry.data)
      if (entry.running && entry.running.generation === entry.generation && !entry.queued) return entry.running.promise
      return fresh(companyId, entry)
    },
    /** An answer from a request started after this call (a tab whose own conversation was just changed elsewhere). */
    readFresh(companyId: string): Promise<ChatSessionSummary[]> {
      return fresh(companyId, entryOf(companyId))
    },
    /** Every answer from now on (the first right away, from the last one when it is still current); returns the stop. */
    subscribe(companyId: string, listener: ChatSummariesListener): () => void {
      const entry = entryOf(companyId)
      entry.listeners.add(listener)
      if (entry.data && entry.dataGeneration === entry.generation && !entry.running && !entry.queued) {
        const current = entry.data
        void Promise.resolve().then(() => { if (entry.listeners.has(listener)) listener.next(current) })
      } else if (!entry.running || entry.running.generation !== entry.generation) void fresh(companyId, entry).catch(() => undefined)
      return () => { entry.listeners.delete(listener) }
    },
  }
}

/** The window's one reader (the chat's data layer, `api.ts`, asked when first used). */
const windowPort: ChatSummariesPort = {
  getChatSessionSummaries: companyId => getChatSessionSummaries(companyId),
  onChatHistoryChanged: callback => onChatHistoryChanged(callback),
}
export const chatSummaries = createChatSummariesStore(() => windowPort)
