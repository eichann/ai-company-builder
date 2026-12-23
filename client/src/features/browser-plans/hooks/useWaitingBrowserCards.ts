import { useCallback, useState, useSyncExternalStore } from 'react'
import type { BrowserWaitingCard, BrowserWaitingListResult } from '../../../../shared/browser-waiting-cards'
import { useEventListener } from '../../../shared/hooks/useEventListener'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { listWaitingBrowserCards, onWaitingBrowserCardsChanged, type BrowserWaitingReads } from '../api'

const NONE: readonly BrowserWaitingCard[] = []
type Shown = { companyId: string; cards: readonly BrowserWaitingCard[] }

/** The last answer; each (re)subscription with a new key is one read, and only the newest read is taken. */
function createWaitingReads() {
  let shown: Shown | null = null
  let newest = ''
  return {
    shown: () => shown,
    subscribe(key: string, companyId: string, reads: BrowserWaitingReads | undefined, listener: () => void) {
      newest = key
      const put = (cards: readonly BrowserWaitingCard[]) => {
        if (newest !== key) return
        // The same list again (most reads: none waits) keeps what is shown, so the screen is not drawn again for it.
        if (shown?.companyId === companyId && JSON.stringify(shown.cards) === JSON.stringify(cards)) return
        shown = { companyId, cards }
        listener()
      }
      void (reads ? listWaitingBrowserCards(companyId, reads) : listWaitingBrowserCards(companyId))
        // A failed read, or an answer that is not one (an app part without the list), shows none.
        .then(r => r as BrowserWaitingListResult | undefined, () => undefined).then(r => put(r?.ok ? r.cards : NONE))
      return () => {}
    },
  }
}

/**
 * The member's 「ブラウザ操作」 cards that wait for them now (automation redesign 12-23 §3-2): read from main's memory when
 * the company is shown, whenever main says the list moved (a card began or stopped waiting) and when the window comes to
 * the front. Nothing is asked of the server. A failed read shows none (the consultation's own card is still there).
 */
export function useWaitingBrowserCards(companyId: string | undefined, reads?: BrowserWaitingReads): readonly BrowserWaitingCard[] {
  const [store] = useState(createWaitingReads)
  const [tick, setTick] = useState(0)
  const again = () => setTick(n => n + 1)
  const key = `${companyId ?? ''}|${tick}`
  const subscribe = useCallback((listener: () => void) => (companyId ? store.subscribe(key, companyId, reads, listener) : () => {}), [store, key, companyId, reads])
  const shown = useSyncExternalStore(subscribe, store.shown, store.shown)
  const changed = useCallback((listener: (change: { companyId: string }) => void) => (reads ? onWaitingBrowserCardsChanged(listener, reads) : onWaitingBrowserCardsChanged(listener)), [reads])
  useIpcEvent(changed, change => { if (change.companyId === companyId) again() }, !!companyId)
  useEventListener(window, 'focus', again)
  return shown && shown.companyId === companyId ? shown.cards : NONE
}
