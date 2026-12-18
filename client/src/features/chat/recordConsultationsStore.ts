import { useCallback, useSyncExternalStore } from 'react'
import type { ChatSessionSummary } from '../../../shared/chat-history'
import type { LinkedConsultation } from '../../shared/ui/consultationLinks'
import { chatSummaries } from './chatSummariesStore'
import { onChatHistoryChanged } from './api'
import { linkedRecordIds } from './conversationRows'
import { subscribeArchivedLinked } from './hooks/useArchivedConsultations'
import { withArchived } from '../../../shared/task-consult'

// The consultations about each record, for a record's 「つながっているもの」: read from this PC's history when the first
// screen asks, and again whenever that company's history changes (one reader for the window: chatSummariesStore.ts).

/**
 * Consultations linked to each record, by record id: those whose main topic (主な話題) it is first, then those that
 * link it otherwise (decision 7 of 2026-11-28), each part newest first. Only a main one is `main` (the card's
 * 「このやることから外す」 takes a topic off; another link is taken off elsewhere).
 */
export function consultationsByRecord(sessions: readonly ChatSessionSummary[]): ReadonlyMap<string, LinkedConsultation[]> {
  const out = new Map<string, LinkedConsultation[]>()
  for (const s of [...sessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    for (const id of linkedRecordIds(s)) {
      out.set(id, [...(out.get(id) ?? []), { sessionId: s.id, title: s.title, updatedAt: s.updatedAt, main: id === s.topicRecordId, ...(s.archived ? { archived: true } : {}) }])
    }
  }
  for (const [id, list] of out) out.set(id, [...list.filter(c => c.main), ...list.filter(c => !c.main)])
  return out
}

const NONE: ReadonlyMap<string, LinkedConsultation[]> = new Map()
const byCompany = new Map<string, ReadonlyMap<string, LinkedConsultation[]>>()

function subscribeTo(companyId: string, listener: () => void): () => void {
  // The window's one summaries reader (chatSummariesStore.ts): on subscribing and after each change notice. Those put
  // away and linked to a record are listed as well (opening one brings it back), read again only when the archive may
  // have changed; a live one wins over its archived copy.
  let live: readonly ChatSessionSummary[] | null = null
  let archived: readonly ChatSessionSummary[] = []
  const update = () => {
    if (!live) return
    byCompany.set(companyId, consultationsByRecord(withArchived(live, archived)))
    listener()
  }
  const offLive = chatSummaries.subscribe(companyId, { next: s => { live = s; update() } })
  const offArchived = subscribeArchivedLinked(companyId, list => { archived = list.items; update() })
  // A deleted one goes at once (the archive is read again a few seconds later).
  const offDeleted = onChatHistoryChanged(change => {
    if (change.companyId !== companyId || !change.deletedSessionId || !archived.some(s => s.id === change.deletedSessionId)) return
    archived = archived.filter(s => s.id !== change.deletedSessionId)
    update()
  })
  return () => { offLive(); offArchived(); offDeleted() }
}

export function useLinkedConsultations(companyId: string | undefined): ReadonlyMap<string, LinkedConsultation[]> {
  const subscribe = useCallback((listener: () => void) => (companyId ? subscribeTo(companyId, listener) : () => {}), [companyId])
  return useSyncExternalStore(subscribe, () => (companyId ? byCompany.get(companyId) ?? NONE : NONE))
}
