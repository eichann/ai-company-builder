import { useCallback, useRef } from 'react'
import type { UIMessage } from 'ai'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import {
  RELAY_TARGET_BUSY, readRelayOffer, relayTabStep, relayTargetRefusal, relayTurnOutcome, type RelayOffer,
} from '../../../../shared/relay'
import { beginRelay, onRelayOffer, onRelayWithdrawn, requeueRelay, settleRelay } from '../api'

/** What the tab is doing now, read when a relay may go (refs: never a value of an older render). */
export interface RelayTabState {
  ready: boolean
  companyId: string | null
  conversationId: string | null
  running: boolean
  /** An approval or a question waits for the person: とまり never answers for them. */
  asksPerson: boolean
  /** Something of the person's is on its way (a send reading its images, messages waiting for the turn). */
  personWaiting: boolean
  messages: readonly UIMessage[]
  /** One of the person's automatic consultations (「AI の番」): refused like main refuses a run's. */
  automatic: boolean
}

/** How the tab sends the relayed words as its next turn (true = the request went out). */
export type RelaySend = (offer: RelayOffer) => Promise<void>

/**
 * 「伝える」 in the target consultation's tab (chat-and-agents.md "Passing words to another consultation"): offers for
 * this tab's conversation wait here until it may take its next turn (`relayTabStep`), then main writes 「送るところ」
 * (`beginRelay`) and the tab sends them like any message the app sends (`appSent`, the mark in its id and metadata);
 * how the turn went (`turnFinished`) settles it, puts it back when the chat server said busy, or removes a message the
 * AI never read. One at a time; never into a running turn; an offer for another conversation is not this tab's.
 */
export function useRelayDelivery(deps: {
  read: () => RelayTabState
  send: RelaySend
  /** Takes a message that never reached the AI out of the conversation (and its saved copy). */
  drop: (messageId: string) => Promise<void>
}) {
  const depsRef = useLatestRef(deps)
  const queueRef = useRef<RelayOffer[]>([])
  const inFlightRef = useRef<{ offer: RelayOffer; finished: boolean } | null>(null)
  const startingRef = useRef(false)

  const deliverNext = useCallback(async (): Promise<void> => {
    if (startingRef.current || inFlightRef.current) return
    const { read, send } = depsRef.current
    for (;;) {
      const tab = read()
      const offer = queueRef.current.find(o => o.sessionId === tab.conversationId && o.companyId === tab.companyId)
      if (!tab.ready || !offer || !tab.companyId || !tab.conversationId) return
      const remove = () => { queueRef.current = queueRef.current.filter(o => o !== offer) }
      if (relayTargetRefusal({ sessionId: tab.conversationId, sourceSessionId: '', exists: true, automatic: tab.automatic })) {
        remove()
        void settleRelay(offer.relayId, offer.companyId, offer.sessionId, 'failed')
        continue
      }
      const step = relayTabStep({ messageIds: tab.messages.map(m => m.id), running: tab.running, asksPerson: tab.asksPerson, personWaiting: tab.personWaiting }, offer.mark)
      if (step === 'wait') return
      remove()
      if (step === 'already') {
        void settleRelay(offer.relayId, offer.companyId, offer.sessionId, 'delivered')
        continue
      }
      startingRef.current = true
      const began = await beginRelay(offer.relayId, offer.companyId, offer.sessionId).finally(() => { startingRef.current = false })
      // Refused (taken back, settled, another sign-in): not sent.
      if (!began) continue
      const flight = { offer, finished: false }
      inFlightRef.current = flight
      try { await send(offer) } catch { /* the turn's end says how it went; a send that never started is below */ }
      if (!flight.finished && inFlightRef.current === flight) {
        // Not sent (its save failed, the tab changed): back to waiting, for the next time this tab may take it.
        inFlightRef.current = null
        if (await requeueRelay(offer.relayId, offer.companyId, offer.sessionId)) queueRef.current = [offer, ...queueRef.current]
      }
      return
    }
  }, [depsRef])

  const take = useCallback((value: unknown) => {
    const offer = readRelayOffer(value)
    if (!offer) return
    const known = queueRef.current.some(o => o.relayId === offer.relayId) || inFlightRef.current?.offer.relayId === offer.relayId
    if (!known) queueRef.current = [...queueRef.current, offer]
    void deliverNext()
  }, [deliverNext])

  useIpcEvent(onRelayOffer, offer => {
    const tab = depsRef.current.read()
    if (offer?.sessionId === tab.conversationId && offer?.companyId === tab.companyId) take(offer)
  })
  useIpcEvent(onRelayWithdrawn, withdrawn => {
    queueRef.current = queueRef.current.filter(o => o.relayId !== withdrawn?.relayId)
  })

  /** The tab's turn ended (useChat's onFinish; `error` is the request's, when it failed). */
  const turnFinished = useCallback((event: { messages: readonly UIMessage[]; message: UIMessage; isError: boolean; error: unknown }) => {
    const flight = inFlightRef.current
    if (!flight || !event.messages.some(m => m.id === flight.offer.messageId)) return
    flight.finished = true
    inFlightRef.current = null
    const { offer } = flight
    const after = event.messages.slice(event.messages.findIndex(m => m.id === offer.messageId) + 1)
    const replied = after.some(m => m.role === 'assistant' && m.parts.length > 0) || (event.message.role === 'assistant' && event.message.parts.length > 0)
    const busy = event.error instanceof Error && event.error.message.includes(RELAY_TARGET_BUSY)
    const outcome = relayTurnOutcome({ status: event.isError ? 'error' : 'ready', replied, busy })
    void (async () => {
      if (outcome === 'delivered') { await settleRelay(offer.relayId, offer.companyId, offer.sessionId, 'delivered'); return }
      // It never reached the AI: out of the conversation first, so a later look for its id finds nothing.
      await depsRef.current.drop(offer.messageId)
      if (outcome === 'requeue') {
        if (await requeueRelay(offer.relayId, offer.companyId, offer.sessionId)) queueRef.current = [offer, ...queueRef.current]
        void deliverNext()
      } else {
        await settleRelay(offer.relayId, offer.companyId, offer.sessionId, 'failed')
      }
    })()
  }, [depsRef, deliverNext])

  return {
    /** An offer handed to this tab by its pane (a consultation the pane opened for it). */
    take,
    /** The tab may have become free (its turn ended, waiting messages went): try the next relay. */
    tryNext: () => { void deliverNext() },
    turnFinished,
  }
}
