import { useRef, useState } from 'react'
import { useInterval } from '../../../shared/hooks/useInterval'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import { MAX_TOPIC_IDS } from '../../../../shared/consultation-topics'
import { getConsultationTopics } from '../api'
import { chatSummaries } from '../chatSummariesStore'
import { consultationHoldOf, forgetAutomaticConsultations } from '../automaticConsultationsStore'

/** How often open automatic consultations are checked against their records (a few reads of the member's own records). */
const SETTLED_CHECK_MS = 3 * 60_000
/** The first check after the panel opens (the backlog of earlier versions goes then). */
const SETTLED_FIRST_CHECK_MS = 10_000

interface Options {
  companyId: string
  userId: string
  tabs: ReadonlyArray<{ id: string; sessionId: string | null }>
  closeTab: (tabId: string) => void
  /** The tab a 「AI の番」 run holds now (its settle closes it). */
  heldTabId: () => string | null
}

/**
 * Closes the open consultations the app started about a record once that record is settled (settledConsultations.ts):
 * a first pass soon after the panel opens (the backlog), then every few minutes. One pass at a time; a failed read
 * closes nothing.
 */
export function useSettledConsultationsClose(options: Options): void {
  const latest = useLatestRef(options)
  const [first, setFirst] = useState(true)
  const checking = useRef(false)
  const cursor = useRef(0)
  useInterval(() => {
    setFirst(false)
    if (checking.current || !latest.current.companyId) return
    checking.current = true
    void (async () => {
      const { companyId } = latest.current
      // The rules load with the first check, not at start (startup budget, testing.md).
      const { closesWhenRecordSettled, nextBatch, settledCandidates } = await import('../settledConsultations')
      const candidates = settledCandidates(latest.current.tabs, await chatSummaries.read(companyId))
      if (candidates.length === 0) return
      const batch = nextBatch([...new Set(candidates.map(c => c.recordId))], cursor.current, MAX_TOPIC_IDS)
      cursor.current = batch.cursor
      const ids = batch.ids
      const answer = await getConsultationTopics(companyId, ids)
      const o = latest.current
      if (!answer.success || o.companyId !== companyId) return
      const closing = candidates.filter(c => ids.includes(c.recordId) && o.tabs.some(tab => tab.id === c.tabId && tab.sessionId === c.sessionId)
        && closesWhenRecordSettled(consultationHoldOf(c.tabId), c.sessionId, answer.topics[c.recordId], o.heldTabId() === c.tabId))
      for (const c of closing) o.closeTab(c.tabId)
      forgetAutomaticConsultations(companyId, o.userId, closing.map(c => c.sessionId))
    })().catch(() => undefined).finally(() => { checking.current = false })
  }, first ? SETTLED_FIRST_CHECK_MS : SETTLED_CHECK_MS)
}
