import type { ChatSessionSummary } from '../../../shared/chat-history'
import type { ConsultationTopic } from '../../../shared/consultation-topics'
import type { ConsultationHold } from './aiTurns'

// Consultations the app started about a record (an automatic 「AI の番」) move to 「終わったもの」 once that record is
// settled, however and wherever it was settled (owner FB 2026-12-01 #54: a 来た連絡 settled in the inbox, by mail or on
// another PC closed nothing, and 212 stayed open). Closing is a member's close: the history stays, nothing is deleted,
// and closing one already closed does nothing — so the same pass over the backlog is safe to run again.

/** How often open automatic consultations are checked against their records (a few reads of the member's own records). */
export const SETTLED_CHECK_MS = 3 * 60_000
/** The first check after the panel opens (the backlog of earlier versions goes then). */
export const SETTLED_FIRST_CHECK_MS = 10_000

export interface SettledCandidate { tabId: string; sessionId: string; recordId: string }

/** The open tabs whose conversation the app started about a record and the member never wrote in (by the summary). */
export function settledCandidates(tabs: ReadonlyArray<{ id: string; sessionId: string | null }>, summaries: readonly ChatSessionSummary[]): SettledCandidate[] {
  const byId = new Map(summaries.map(s => [s.id, s]))
  return tabs.flatMap(tab => {
    const s = tab.sessionId ? byId.get(tab.sessionId) : undefined
    return s?.aiOnly && s.automaticRecordId && !s.pinned ? [{ tabId: tab.id, sessionId: s.id, recordId: s.automaticRecordId }] : []
  })
}

/**
 * The records one pass reads (at most `max`, the topics call's limit) and where the next pass starts: in turns, so a
 * backlog of more than `max` records still pending never keeps the ones after them from ever being read (Codex review).
 */
export function nextBatch(recordIds: readonly string[], cursor: number, max: number): { ids: string[]; cursor: number } {
  if (recordIds.length <= max) return { ids: [...recordIds], cursor: 0 }
  const start = cursor % recordIds.length
  const ids = [...recordIds.slice(start), ...recordIds.slice(0, start)].slice(0, max)
  return { ids, cursor: (start + ids.length) % recordIds.length }
}

/**
 * Whether a candidate closes now: its record is in a final state (read from the server; not readable or not known → no),
 * and the tab holds nothing of the member's — still the same conversation, history read, no user message but the app's
 * automatic start (`onlyAutomatic`), no draft or anything unsent, nothing running — and it is neither the tab in front
 * (the member is reading it) nor the one a run still holds (`held`: its settle decides).
 */
export function closesWhenRecordSettled(hold: ConsultationHold | undefined, sessionId: string, topic: ConsultationTopic | null | undefined, held: boolean): boolean {
  if (held || topic?.own?.final !== true || !hold?.onlyAutomatic) return false
  return hold.ready && hold.conversationId === sessionId && !hold.busy && !hold.draft.trim() && hold.unsent === 0 && !hold.shown
    && hold.userMessageIds.length > 0
}
