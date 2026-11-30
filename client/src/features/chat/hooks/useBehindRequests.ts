import { useCallback, useRef, useState } from 'react'
import type { ChatInputRequest } from '../components/ChatConversation'
import { consultationStatusOf, subscribeConsultationStatuses } from '../consultationStatusStore'
import { claimHiddenStart, deleteChatSession, onHiddenStart, reportHiddenStatus } from '../api'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'

export interface BehindRequestsOptions {
  companyId: string
  /** This pane takes main's starts (the main window's main pane only). */
  takesStarts: boolean
  openBackgroundTab: () => string
  closeTab: (tabId: string) => void
}

/**
 * Requests for tabs behind the shown one: 「AI の番」's runs (`deliver`) and the consultations main asks to start there
 * (main's `features/chat/hidden-starts.ts`, とまり's hand-offs). One request per tab, so two starting at once never take
 * each other's place. A started consultation's tab claims once with its conversation id; an answered claim is followed
 * (`follow`); a claim main refuses discards the tab and its empty stored copy, as 「AI の番」 does.
 */
export function useBehindRequests({ companyId, takesStarts, openBackgroundTab, closeTab }: BehindRequestsOptions) {
  const [requests, setRequests] = useState<Readonly<Record<string, ChatInputRequest>>>({})
  const deliver = useCallback((tabId: string, request: ChatInputRequest) => setRequests(map => ({ ...map, [tabId]: request })), [])
  // One stable callback per tab: a memoised chat whose request did not change does not re-render.
  const consumers = useRef(new Map<string, () => void>())
  const consumedFor = useCallback((tabId: string) => {
    let consume = consumers.current.get(tabId)
    if (!consume) {
      consume = () => setRequests(map => {
        if (!(tabId in map)) return map
        const next = { ...map }
        delete next[tabId]
        return next
      })
      consumers.current.set(tabId, consume)
    }
    return consume
  }, [])
  const closeTabRef = useLatestRef(closeTab)

  useIpcEvent(onHiddenStart, ({ startId, companyId: forCompany, title }) => {
    if (!takesStarts || forCompany !== companyId) return
    const tabId = openBackgroundTab()
    deliver(tabId, {
      kind: 'hiddenStart', title,
      claim: async conversationId => {
        const claimed = conversationId ? await claimHiddenStart(startId, conversationId).catch(() => null) : null
        if (!claimed) {
          closeTabRef.current(tabId)
          if (conversationId) void deleteChatSession(companyId, conversationId).catch(() => undefined)
          return null
        }
        follow(tabId, startId)
        return claimed
      },
    })
  })

  return { requestFor: (tabId: string): ChatInputRequest | undefined => requests[tabId], consumedFor, deliver }
}

/**
 * Tells main each change of the tab's status — its state and kind, as today's rule derives them for the list
 * (consultationStatus.ts), and that it moved — watched outside React like 「この作業をする」's tab. A status that goes away is the tab gone
 * (closed, left for a window of its own — main tells the two apart — or the pane gone with it): `closed`, and the watch
 * stops.
 */
function follow(tabId: string, startId: string): void {
  let told = ''
  let seen = false
  const stop = subscribeConsultationStatuses(check)
  function check(): void {
    const status = consultationStatusOf(tabId)
    if (!status) {
      if (!seen) return
      stop()
      void reportHiddenStatus(startId, 'closed').catch(() => undefined)
      return
    }
    seen = true
    // A new line (its AI moved on) is told too, without its words: main keeps when it last moved (⑤).
    const key = `${status.state}:${status.kind ?? ''}:${status.line}`
    if (key === told) return
    told = key
    void reportHiddenStatus(startId, { state: status.state, ...(status.kind ? { kind: status.kind } : {}), line: '' }).catch(() => undefined)
  }
  check()
}
