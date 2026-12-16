import { useCallback, useRef } from 'react'
import type { UIMessage } from 'ai'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import {
  readRelayOffer, relayRequestRefusal, relayTabStep, relayTargetRefusal, relayTurnOutcome, type RelayOffer,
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
  /** Something of the person's is on its way (a send reading its images, messages waiting for the turn, an edit). */
  personWaiting: boolean
  messages: readonly UIMessage[]
  /** One of the person's automatic consultations (「AI の番」): refused like main refuses a run's. */
  automatic: boolean
}

/** How the tab sends the relayed words as its next turn (resolves when that turn is over, or when it did not go). */
export type RelaySend = (offer: RelayOffer) => Promise<void>

/** The wait before a relay the chat server called busy is tried again: 1 s, doubling, at most 30 s. */
const RELAY_BUSY_WAIT_MS = 1_000
const RELAY_BUSY_WAIT_MAX_MS = 30_000

/**
 * 「伝える」 in the target consultation's tab (chat-and-agents.md "Passing words to another consultation"): offers for
 * this tab's conversation wait here until it may take its next turn (`relayTabStep`), then main writes 「送るところ」
 * (`beginRelay`), the tab looks again, and sends them like any message the app sends (`appSent`, the mark in its id
 * and metadata). How the turn went (`turnFinished`, `relayTurnOutcome`) settles it, puts it back after a wait when the
 * chat server said busy, removes a message the AI never read, or leaves one it may have read (「届いたか分からない」).
 * One at a time; never into a running turn; an offer for another conversation is not this tab's.
 */
export function useRelayDelivery(deps: {
  read: () => RelayTabState
  send: RelaySend
  /** Takes a message that never reached the AI out of the conversation (and its saved copy); false = not saved. */
  drop: (messageId: string) => Promise<boolean>
  /**
   * Takes out of a reply the part showing words main pushed into the running turn that its AI did not read
   * (`RelayOffer.unreadSteerPartId`): they go as the next turn instead, never shown twice.
   */
  dropSteerPart?: (partId: string) => void
}) {
  const depsRef = useLatestRef(deps)
  const queueRef = useRef<RelayOffer[]>([])
  const inFlightRef = useRef<{ offer: RelayOffer; finished: boolean } | null>(null)
  // From the first look until the offer is in flight or back in the queue: one relay at a time, never two.
  const startingRef = useRef(false)
  /** Busy answers per relay, and when it may be tried again (nothing, not even the tab becoming free, tries it sooner). */
  const busyCountsRef = useRef(new Map<string, number>())
  const notBeforeRef = useRef(new Map<string, number>())

  const backInQueue = useCallback((offer: RelayOffer) => {
    if (!queueRef.current.some(o => o.relayId === offer.relayId)) queueRef.current = [offer, ...queueRef.current]
  }, [])

  const deliverNext = useCallback(async (): Promise<void> => {
    if (startingRef.current || inFlightRef.current) return
    startingRef.current = true
    try {
      const { read, send } = depsRef.current
      const isThis = (tab: RelayTabState, offer: RelayOffer) => tab.ready && tab.conversationId === offer.sessionId && tab.companyId === offer.companyId
      const stepOf = (tab: RelayTabState, offer: RelayOffer) =>
        relayTabStep({ messageIds: tab.messages.map(m => m.id), running: tab.running, asksPerson: tab.asksPerson, personWaiting: tab.personWaiting }, offer.mark)
      for (;;) {
        const tab = read()
        const offer = queueRef.current.find(o => isThis(tab, o) && (notBeforeRef.current.get(o.relayId) ?? 0) <= Date.now())
        if (!offer || !tab.conversationId) return
        queueRef.current = queueRef.current.filter(o => o !== offer)
        if (relayTargetRefusal({ sessionId: tab.conversationId, sourceSessionId: '', exists: true, automatic: tab.automatic })) {
          void settleRelay(offer.relayId, offer.companyId, offer.sessionId, 'failed')
          continue
        }
        const step = stepOf(tab, offer)
        if (step === 'wait') { backInQueue(offer); return }
        if (step === 'already') {
          void settleRelay(offer.relayId, offer.companyId, offer.sessionId, 'delivered')
          continue
        }
        const began = await beginRelay(offer.relayId, offer.companyId, offer.sessionId)
        // Refused (taken back, settled, another sign-in): never sent. Later: still this tab's, tried when it is free.
        if (began === 'refused') continue
        if (began === 'later') { backInQueue(offer); return }
        // The tab may have changed during the call (another conversation, the person pressed send): not now.
        const now = read()
        if (!isThis(now, offer) || stepOf(now, offer) !== 'deliver') {
          if (await requeueRelay(offer.relayId, offer.companyId, offer.sessionId)) backInQueue(offer)
          return
        }
        const flight = { offer, finished: false }
        inFlightRef.current = flight
        startingRef.current = false
        try { await send(offer) } catch { /* the turn's end says how it went; a send that never started is below */ }
        if (!flight.finished && inFlightRef.current === flight) {
          // Not sent (its save failed, the tab changed at the last moment): back to waiting for this tab's next turn.
          inFlightRef.current = null
          if (await requeueRelay(offer.relayId, offer.companyId, offer.sessionId)) backInQueue(offer)
        }
        return
      }
    } finally {
      startingRef.current = false
    }
  }, [depsRef, backInQueue])

  const take = useCallback((value: unknown) => {
    const offer = readRelayOffer(value)
    if (!offer) return
    // Pushed into a turn that ended before its AI read them: out of the conversation at once (never shown as read, never
    // kept as 「届いていた」), whether they go next or are taken back.
    if (offer.unreadSteerPartId) depsRef.current.dropSteerPart?.(offer.unreadSteerPartId)
    const known = queueRef.current.some(o => o.relayId === offer.relayId) || inFlightRef.current?.offer.relayId === offer.relayId
    if (!known) queueRef.current = [...queueRef.current, offer]
    void deliverNext()
  }, [depsRef, deliverNext])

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
    const outcome = relayTurnOutcome({ status: event.isError ? 'error' : 'ready', replied, refusal: event.isError ? relayRequestRefusal(event.error) : null })
    void (async () => {
      if (outcome === 'delivered' || outcome === 'unsure') {
        busyCountsRef.current.delete(offer.relayId)
        notBeforeRef.current.delete(offer.relayId)
        await settleRelay(offer.relayId, offer.companyId, offer.sessionId, outcome)
        return
      }
      // It never reached the AI: out of the conversation first, so a later look for its id finds nothing. If that
      // cannot be saved it stays 「送るところ」 (after a restart 「届いたか分からない」), never 「伝えられなかった」 with it still there.
      if (!await depsRef.current.drop(offer.messageId)) return
      if (outcome === 'failed') { await settleRelay(offer.relayId, offer.companyId, offer.sessionId, 'failed'); return }
      if (!await requeueRelay(offer.relayId, offer.companyId, offer.sessionId)) return
      backInQueue(offer)
      // Busy: tried again only after a wait that grows — never at once, so a server still busy is not asked in a loop.
      const count = (busyCountsRef.current.get(offer.relayId) ?? 0) + 1
      const wait = Math.min(RELAY_BUSY_WAIT_MAX_MS, RELAY_BUSY_WAIT_MS * 2 ** (count - 1))
      busyCountsRef.current.set(offer.relayId, count)
      notBeforeRef.current.set(offer.relayId, Date.now() + wait)
      setTimeout(() => { void deliverNext() }, wait)
    })()
  }, [depsRef, deliverNext, backInQueue])

  return {
    /** An offer handed to this tab by its pane (a consultation the pane opened for it). */
    take,
    /** The tab may have become free (its turn ended, waiting messages went): try the next relay. */
    tryNext: () => { void deliverNext() },
    turnFinished,
  }
}
