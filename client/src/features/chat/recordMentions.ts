import { useCallback, useSyncExternalStore } from 'react'
import { MAX_TOPIC_IDS, topicRecordTitle, type ConsultationTopic, type ConsultationTopicsResult } from '../../../shared/consultation-topics'
import { useAuthStore } from '../../stores/authStore'
import { getConsultationTopics } from './api'

// The records the AI names in its replies (client/shared/record-mentions.ts): what each one is shown as, asked from the
// company server through main with the member's session (`recordViews:topics` → `POST /records/topics`, the read the
// server checks exactly as it opens a record). Never the AI's words: the title is the server's, and a record the member
// cannot read — another company's, someone's 「持ち主だけ」, a list they are not on, a deleted or made-up id — is the
// server's null, shown as 「見られない記録」 with nothing else. Every mention drawn in one pass is asked in one request
// (a microtask gathers them); an answer is kept per member and company and asked again only when a mention is drawn anew after
// FRESH_MS (titles change, access is taken away), never on a re-render.

/** What a record named in a reply is shown as. */
export type RecordMentionLook =
  | { kind: 'pending' }
  | { kind: 'record'; title: string }
  | { kind: 'unseen' }

/** Shown for a record the member cannot read, and for an id no record has: one answer, no title, no hint. */
export const UNSEEN_RECORD_TEXT = '見られない記録'
/** Shown while the title is being asked. */
export const PENDING_RECORD_TEXT = '記録'

/** The words a mention is drawn as (RecordMention) — what ⌘F searches too. */
export function recordMentionWords(look: RecordMentionLook): string {
  return look.kind === 'record' ? look.title : look.kind === 'unseen' ? UNSEEN_RECORD_TEXT : PENDING_RECORD_TEXT
}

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
  const queued = new Map<string, { companyId: string; ids: Set<string> }>()
  let flushing = false
  // Kept per member and company: after a sign-out another member never sees the titles the first one could read.
  const scopeOf = (viewer: string, companyId: string) => `${viewer}\n${companyId}`
  const key = (scope: string, id: string) => `${scope}\n${id}`

  function flush() {
    flushing = false
    for (const [scope, { companyId, ids: set }] of queued) {
      const ids = [...set]
      for (let i = 0; i < ids.length; i += MAX_TOPIC_IDS) askOnce(scope, companyId, ids.slice(i, i + MAX_TOPIC_IDS))
    }
    queued.clear()
  }

  function askOnce(scope: string, companyId: string, ids: string[]) {
    for (const id of ids) inFlight.add(key(scope, id))
    // Never throws into a render: a failure (offline) leaves the mentions as they were, asked again on the next drawing.
    Promise.resolve().then(() => reads(companyId, ids)).then(answer => {
      if (!answer.success) return
      const byId = known.get(scope) ?? new Map()
      known.set(scope, byId)
      const at = now()
      // An id left out of a successful answer could not be asked (main's own check): asked again later.
      for (const [id, topic] of Object.entries(answer.topics)) if (ids.includes(id)) byId.set(id, { look: recordMentionLookOf(topic), at })
      for (const listener of listeners.get(scope) ?? []) listener()
    }, () => {}).finally(() => { for (const id of ids) inFlight.delete(key(scope, id)) })
  }

  function ask(scope: string, companyId: string, id: string) {
    const entry = known.get(scope)?.get(id)
    if (inFlight.has(key(scope, id)) || (entry && now() - entry.at < FRESH_MS)) return
    const waiting = queued.get(scope) ?? { companyId, ids: new Set<string>() }
    queued.set(scope, waiting)
    waiting.ids.add(id)
    if (!flushing) { flushing = true; queueMicrotask(flush) }
  }

  return {
    /** Drawing a mention: asks for it when not known or no longer fresh; `listener` hears every answer of the company. */
    subscribe(viewer: string, companyId: string, id: string, listener: () => void): () => void {
      const scope = scopeOf(viewer, companyId)
      const set = listeners.get(scope) ?? new Set<() => void>()
      listeners.set(scope, set)
      set.add(listener)
      ask(scope, companyId, id)
      return () => { set.delete(listener) }
    },
    look(viewer: string, companyId: string, id: string): RecordMentionLook {
      return known.get(scopeOf(viewer, companyId))?.get(id)?.look ?? PENDING
    },
    /**
     * The look without asking, only while fresh (a search over messages not drawn): an answer older than FRESH_MS may be
     * of a record the member no longer reads, so it reads as not asked yet.
     */
    lookFresh(viewer: string, companyId: string, id: string): RecordMentionLook {
      const entry = known.get(scopeOf(viewer, companyId))?.get(id)
      return entry && now() - entry.at < FRESH_MS ? entry.look : PENDING
    },
    /** Hears every answer of the company without asking for anything (the search's hits follow the titles drawn). */
    listen(viewer: string, companyId: string, listener: () => void): () => void {
      const scope = scopeOf(viewer, companyId)
      const set = listeners.get(scope) ?? new Set<() => void>()
      listeners.set(scope, set)
      set.add(listener)
      return () => { set.delete(listener) }
    },
  }
}

const resolver = createRecordMentionResolver((companyId, ids) => getConsultationTopics(companyId, ids))

/** What a mention reads as now for this member and company, without asking (⌘F; not fresh or not asked yet: 「記録」). */
export function recordMentionWordsNow(viewer: string, companyId: string | undefined, recordId: string | null): string {
  return recordMentionWords(companyId && recordId ? resolver.lookFresh(viewer, companyId, recordId) : UNSEEN)
}

let answers = 0
/** A number that changes with every answer of the company's titles, so the search reads them again. */
export function useRecordMentionAnswers(companyId: string | undefined): number {
  const viewer = useAuthStore(s => s.user?.id ?? '')
  const subscribe = useCallback((listener: () => void) =>
    companyId ? resolver.listen(viewer, companyId, () => { answers++; listener() }) : () => {}, [viewer, companyId])
  return useSyncExternalStore(subscribe, () => answers, () => answers)
}

/** How a record named in a reply is shown now; `recordId` null (no record id could be read) is never asked. */
export function useRecordMention(companyId: string | undefined, recordId: string | null): RecordMentionLook {
  const viewer = useAuthStore(s => s.user?.id ?? '')
  const subscribe = useCallback((listener: () => void) =>
    companyId && recordId ? resolver.subscribe(viewer, companyId, recordId, listener) : () => {}, [viewer, companyId, recordId])
  const look = () => (companyId && recordId ? resolver.look(viewer, companyId, recordId) : UNSEEN)
  return useSyncExternalStore(subscribe, look, look)
}
