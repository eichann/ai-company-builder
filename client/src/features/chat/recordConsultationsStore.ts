import { useCallback, useSyncExternalStore } from 'react'
import type { ChatSessionSummary } from '../../../shared/chat-history'
import type { LinkedConsultation } from '../../shared/ui/consultationLinks'
import { getChatSessionSummaries, onChatHistoryChanged } from './api'
import { linkedRecordIds } from './conversationRows'

// The consultations about each record, for a record's 「つながっているもの」: read from this PC's history when the first
// screen asks, and again whenever that company's history changes.

/**
 * Consultations linked to each record, by record id: those whose main topic (主な話題) it is first, then those that
 * link it otherwise (decision 7 of 2026-11-28), each part newest first. Only a main one is `main` (the card's
 * 「このやることから外す」 takes a topic off; another link is taken off elsewhere).
 */
export function consultationsByRecord(sessions: readonly ChatSessionSummary[]): ReadonlyMap<string, LinkedConsultation[]> {
  const out = new Map<string, LinkedConsultation[]>()
  for (const s of [...sessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    for (const id of linkedRecordIds(s)) {
      out.set(id, [...(out.get(id) ?? []), { sessionId: s.id, title: s.title, updatedAt: s.updatedAt, main: id === s.topicRecordId }])
    }
  }
  for (const [id, list] of out) out.set(id, [...list.filter(c => c.main), ...list.filter(c => !c.main)])
  return out
}

const NONE: ReadonlyMap<string, LinkedConsultation[]> = new Map()
const byCompany = new Map<string, ReadonlyMap<string, LinkedConsultation[]>>()

function subscribeTo(companyId: string, listener: () => void): () => void {
  let alive = true
  const read = () => {
    getChatSessionSummaries(companyId).then(s => {
      if (!alive) return
      byCompany.set(companyId, consultationsByRecord(s))
      listener()
    }, () => {})
  }
  read()
  const off = onChatHistoryChanged(change => { if (change.companyId === companyId) read() })
  return () => { alive = false; off() }
}

export function useLinkedConsultations(companyId: string | undefined): ReadonlyMap<string, LinkedConsultation[]> {
  const subscribe = useCallback((listener: () => void) => (companyId ? subscribeTo(companyId, listener) : () => {}), [companyId])
  return useSyncExternalStore(subscribe, () => (companyId ? byCompany.get(companyId) ?? NONE : NONE))
}
