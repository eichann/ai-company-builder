import { useCallback, useSyncExternalStore } from 'react'
import { MAX_TOPIC_IDS, topicRecordTitle, type ConsultationTopic, type ConsultationTopicsResult } from '../../../shared/consultation-topics'
import { getConsultationTopics } from './api'

// The records the AI names in its replies (client/shared/record-mentions.ts): what each one is shown as, asked from the
// company server through main with the member's session (`recordViews:topics` → `POST /records/topics`, the read the
// server checks exactly as it opens a record). Never the AI's words: the title is the server's, and a record the member
// cannot read — another company's, someone's 「持ち主だけ」, a list they are not on, a deleted or made-up id — is the
// server's null, shown as 「見られない記録」 with nothing else. Every mention drawn in one pass is asked in one request
// (a microtask gathers them); an answer is kept per company and asked again only when a mention is drawn anew after
// FRESH_MS (titles change, access is taken away), never on a re-render.

/** What a record named in a reply is shown as. */
export type RecordMentionLook =
  | { kind: 'pending' }
  | { kind: 'record'; title: string }
  | { kind: 'unseen' }

const PENDING: RecordMentionLook = { kind: 'pending' }
const UNSEEN: RecordMentionLook = { kind: 'unseen' }

/** The server's answer for one id → how it is shown (absent = not answered yet). */
export function recordMentionLookOf(topic: ConsultationTopic | null | undefined): RecordMentionLook {
  if (topic === undefined) return PENDING
  const title = topicRecordTitle(topic)
  return title === null ? UNSEEN : { kind: 'record', title }
}

export type RecordMentionReads = (companyId: string, recordIds: string[]) => Promise<ConsultationTopicsResult>

export const FRESH_MS = 60_000

/** One resolver: the cache, the batching and the asking. `reads` and `now` are injected so a test runs it under Node. */
export function createRecordMentionResolver(reads: RecordMentionReads, now: () => number = Date.now) {
  const known = new Map<string, Map<string, { look: RecordMentionLook; at: number }>>()
  const listeners = new Map<string, Set<() => void>>()
  const inFlight = new Set<string>()
  const queued = new Map<string, Set<string>>()
  let flushing = false
  const key = (companyId: string, id: string) => `${companyId}\n${id}`

  function flush() {
    flushing = false
    for (const [companyId, set] of queued) {
      const ids = [...set]
      for (let i = 0; i < ids.length; i += MAX_TOPIC_IDS) askOnce(companyId, ids.slice(i, i + MAX_TOPIC_IDS))
    }
    queued.clear()
  }

  function askOnce(companyId: string, ids: string[]) {
    for (const id of ids) inFlight.add(key(companyId, id))
    // Never throws into a render: a failure (offline) leaves the mentions as they were, asked again on the next drawing.
    Promise.resolve().then(() => reads(companyId, ids)).then(answer => {
      if (!answer.success) return
      const byId = known.get(companyId) ?? new Map()
      known.set(companyId, byId)
      const at = now()
      // An id left out of a successful answer could not be asked (main's own check): asked again later.
      for (const [id, topic] of Object.entries(answer.topics)) if (ids.includes(id)) byId.set(id, { look: recordMentionLookOf(topic), at })
      for (const listener of listeners.get(companyId) ?? []) listener()
    }, () => {}).finally(() => { for (const id of ids) inFlight.delete(key(companyId, id)) })
  }

  function ask(companyId: string, id: string) {
    const entry = known.get(companyId)?.get(id)
    if (inFlight.has(key(companyId, id)) || (entry && now() - entry.at < FRESH_MS)) return
    const set = queued.get(companyId) ?? new Set<string>()
    queued.set(companyId, set)
    set.add(id)
    if (!flushing) { flushing = true; queueMicrotask(flush) }
  }

  return {
    /** Drawing a mention: asks for it when not known or no longer fresh; `listener` hears every answer of the company. */
    subscribe(companyId: string, id: string, listener: () => void): () => void {
      const set = listeners.get(companyId) ?? new Set<() => void>()
      listeners.set(companyId, set)
      set.add(listener)
      ask(companyId, id)
      return () => { set.delete(listener) }
    },
    look(companyId: string, id: string): RecordMentionLook {
      return known.get(companyId)?.get(id)?.look ?? PENDING
    },
  }
}

const resolver = createRecordMentionResolver((companyId, ids) => getConsultationTopics(companyId, ids))

/** How a record named in a reply is shown now; `recordId` null (no record id could be read) is never asked. */
export function useRecordMention(companyId: string | undefined, recordId: string | null): RecordMentionLook {
  const subscribe = useCallback((listener: () => void) =>
    companyId && recordId ? resolver.subscribe(companyId, recordId, listener) : () => {}, [companyId, recordId])
  const look = () => (companyId && recordId ? resolver.look(companyId, recordId) : UNSEEN)
  return useSyncExternalStore(subscribe, look, look)
}
