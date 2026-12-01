import { useRef, useState } from 'react'
import { useInterval } from '../../../shared/hooks/useInterval'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import { MAX_TOPIC_IDS } from '../../../../shared/consultation-topics'
import { getChatSessionSummaries, getConsultationTopics } from '../api'
import { consultationHoldOf, forgetAutomaticConsultations } from '../automaticConsultationsStore'
import { closesWhenRecordSettled, settledCandidates, SETTLED_CHECK_MS, SETTLED_FIRST_CHECK_MS } from '../settledConsultations'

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
  useInterval(() => {
    setFirst(false)
    if (checking.current || !latest.current.companyId) return
    checking.current = true
    void (async () => {
      const { companyId } = latest.current
      const candidates = settledCandidates(latest.current.tabs, await getChatSessionSummaries(companyId))
      if (candidates.length === 0) return
      const ids = [...new Set(candidates.map(c => c.recordId))].slice(0, MAX_TOPIC_IDS)
      const answer = await getConsultationTopics(companyId, ids)
      const o = latest.current
      if (!answer.success || o.companyId !== companyId) return
      const closing = candidates.filter(c => o.tabs.some(tab => tab.id === c.tabId && tab.sessionId === c.sessionId)
        && closesWhenRecordSettled(consultationHoldOf(c.tabId), c.sessionId, answer.topics[c.recordId], o.heldTabId() === c.tabId))
      for (const c of closing) o.closeTab(c.tabId)
      forgetAutomaticConsultations(companyId, o.userId, closing.map(c => c.sessionId))
    })().catch(() => undefined).finally(() => { checking.current = false })
  }, first ? SETTLED_FIRST_CHECK_MS : SETTLED_CHECK_MS)
}
