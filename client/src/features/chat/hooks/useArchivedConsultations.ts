import { useCallback, useRef, useSyncExternalStore } from 'react'
import type { ArchivedList, ArchivedSearchResult, ChatHistoryChange, ChatSessionSummary } from '../../../../shared/chat-history'
import { getArchivedChatSessions, getArchivedChatSessionsAbout, getPreviousChatVersions, onChatHistoryChanged, searchArchivedChatSessions } from '../api'

// The consultations put away (「しまったもの」, chat-ui-and-history.md "The archive"), as the list shows them: those about
// the record viewed now (「この件の相談」) and those a search finds. Main reads them from the archive on demand; a change
// that may move one in or out (put away, brought back, deleted) reads them again. Saves and patches of live ones do not.
// External stores (no effect): the answer is kept by key, read while a screen subscribes.

const ARCHIVE_SEARCH_WAIT_MS = 200
// 「しまったもの（N件）」 is asked a moment after the list shows: reading the archive's index is never on the startup path.
const ARCHIVE_LIST_WAIT_MS = 1_500
const ARCHIVE_LINKED_WAIT_MS = 5_000
const NONE: readonly ChatSessionSummary[] = []
const KEPT_ANSWERS = 20

function movesArchive(change: ChatHistoryChange): boolean {
  return change.kind === undefined || change.kind === 'archive' || change.kind === 'restore' || change.kind === 'delete'
}

/**
 * One answer per key, read again while subscribed when the archive may have changed. An answer from before such a
 * change is never shown again (it may name a consultation deleted since): only answers of the company's current
 * round count, and a change starts a new round even for keys no screen shows now.
 */
function archiveReadStore<T>(read: (companyId: string, arg: string) => Promise<T | null>, waitMs: number) {
  const answers = new Map<string, { round: number; answer: T }>()
  const rounds = new Map<string, number>()
  const watched = new Set<string>()
  const roundOf = (companyId: string) => rounds.get(companyId) ?? 0
  return {
    get: (companyId: string, key: string) => {
      const kept = answers.get(key)
      return kept && kept.round === roundOf(companyId) ? kept.answer : undefined
    },
    subscribe(companyId: string, arg: string, key: string, listener: () => void): () => void {
      // The rounds are counted from the first screen on, whether or not one shows now.
      if (!watched.has(companyId)) {
        watched.add(companyId)
        onChatHistoryChanged(change => {
          if (change.companyId !== companyId || !movesArchive(change)) return
          rounds.set(companyId, roundOf(companyId) + 1)
          // Answers of the round before are dropped, not only hidden (they may name a consultation deleted now).
          for (const key of [...answers.keys()]) if (key.startsWith(`${companyId}\u0000`)) answers.delete(key)
        })
      }
      let alive = true
      let timer: ReturnType<typeof setTimeout> | undefined
      const ask = () => {
        clearTimeout(timer)
        const round = roundOf(companyId)
        timer = setTimeout(() => {
          Promise.resolve().then(() => read(companyId, arg)).then(answer => {
            if (!alive || answer === null || round !== roundOf(companyId)) return
            answers.delete(key)
            answers.set(key, { round, answer })
            // Only the last few answers are kept (each search word is a key).
            while (answers.size > KEPT_ANSWERS) answers.delete(answers.keys().next().value as string)
            listener()
          }, () => undefined)
        }, waitMs)
      }
      ask()
      // Registered after the round counter, so the round has moved when this asks again.
      const off = onChatHistoryChanged(change => { if (change.companyId === companyId && movesArchive(change)) { ask(); listener() } })
      return () => { alive = false; clearTimeout(timer); off() }
    },
  }
}

// A failed read answers none: these lists only show; starting a consultation reads the archive itself (ChatPanel).
const about = archiveReadStore<readonly ChatSessionSummary[]>((companyId, recordId) => getArchivedChatSessionsAbout(companyId, [recordId]).catch(() => []), 0)
// Typing on calls the search before it off in main as well (one search per page at a time): that one answers null.
const found = archiveReadStore<ArchivedSearchResult>((companyId, query) => searchArchivedChatSessions(companyId, query), ARCHIVE_SEARCH_WAIT_MS)

/** The archived consultations about `recordId` (none while unread, on failure, or without a record). */
export function useArchivedAbout(companyId: string, recordId: string | null): readonly ChatSessionSummary[] {
  const key = `${companyId}\u0000${recordId ?? ''}`
  const subscribe = useCallback((listener: () => void) => (recordId ? about.subscribe(companyId, recordId, key, listener) : () => {}), [companyId, recordId, key])
  return useSyncExternalStore(subscribe, () => (recordId ? about.get(companyId, key) ?? NONE : NONE))
}

/** The archive's answer to the list's search (null while none: no words, not answered yet, or it failed). */
export function useArchivedSearch(companyId: string, query: string): ArchivedSearchResult | null {
  const trimmed = query.trim()
  const key = `${companyId}\u0000${trimmed}`
  const subscribe = useCallback((listener: () => void) => (trimmed ? found.subscribe(companyId, trimmed, key, listener) : () => {}), [companyId, trimmed, key])
  return useSyncExternalStore(subscribe, () => (trimmed ? found.get(companyId, key) ?? null : null))
}

// The newest put away and how many (`<limit>` or `linked`), and the copies kept aside.
const lists = archiveReadStore<ArchivedList>((companyId, arg) => getArchivedChatSessions(companyId, { limit: Number(arg) || 0 }), ARCHIVE_LIST_WAIT_MS)
// A record's 「つながっているもの」 is mounted with the app: its archive read waits well past startup.
const linkedLists = archiveReadStore<ArchivedList>(companyId => getArchivedChatSessions(companyId, { limit: 100_000, linked: true }), ARCHIVE_LINKED_WAIT_MS)
const previous = archiveReadStore<ReadonlyArray<{ key: string; summary: ChatSessionSummary }>>(companyId => getPreviousChatVersions(companyId).catch(() => []), 0)

/** 「しまったもの」: the newest `limit` put away, how many, and the last sweep (null while unread or on failure). */
export function useArchivedList(companyId: string, limit: number): ArchivedList | null {
  const arg = String(limit)
  const key = `${companyId}\u0000list:${arg}`
  const subscribe = useCallback((listener: () => void) => (companyId ? lists.subscribe(companyId, arg, key, listener) : () => {}), [companyId, arg, key])
  const answer = useSyncExternalStore(subscribe, () => (companyId ? lists.get(companyId, key) ?? null : null))
  // The count alone (no rows) stays while it is read again after a change: the row at the bottom does not blink.
  const last = useRef<{ key: string; answer: ArchivedList } | null>(null)
  if (answer) last.current = { key, answer }
  return answer ?? (limit === 0 && last.current?.key === key ? last.current.answer : null)
}

/** Every consultation put away that is linked to a record (a record's 「つながっているもの」 lists them too). */
export function subscribeArchivedLinked(companyId: string, listener: (list: ArchivedList) => void): () => void {
  const key = `${companyId}\u0000list:linked`
  return linkedLists.subscribe(companyId, 'linked', key, () => { const answer = linkedLists.get(companyId, key); if (answer) listener(answer) })
}

const NO_PREVIOUS: ReadonlyArray<{ key: string; summary: ChatSessionSummary }> = []

/** The copies kept aside (「（前の版）」), while `enabled` (the 「しまったもの」 screen shows). */
export function usePreviousVersions(companyId: string, enabled: boolean): ReadonlyArray<{ key: string; summary: ChatSessionSummary }> {
  const key = `${companyId}\u0000previous`
  const subscribe = useCallback((listener: () => void) => (enabled && companyId ? previous.subscribe(companyId, '', key, listener) : () => {}), [companyId, enabled, key])
  return useSyncExternalStore(subscribe, () => (enabled ? previous.get(companyId, key) ?? NO_PREVIOUS : NO_PREVIOUS))
}
