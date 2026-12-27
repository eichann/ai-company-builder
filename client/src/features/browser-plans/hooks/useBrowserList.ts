import { useCallback, useState, useSyncExternalStore } from 'react'
import type { BrowserListAction, BrowserListResult, BrowserListView } from '../../../../shared/browser-list-card'
import { useEventListener } from '../../../shared/hooks/useEventListener'
import { useInterval } from '../../../shared/hooks/useInterval'
import { actBrowserList, getBrowserList, type BrowserListOutbound, type BrowserListReads } from '../api'
import { WRITE_CARD_LIVE_REFRESH_MS } from '../model'

const UNREADABLE = 'この一覧のカードを読み込めませんでした。'
interface Shown { view: BrowserListView | null; message: string | null }

/** Main's answers, the newest asked wins; a refusal keeps the card that was shown. */
function createListReads() {
  let shown: Shown = { view: null, message: null }
  let asked = 0
  let listener: (() => void) | null = null
  const ask = async (answer: () => Promise<BrowserListResult>) => {
    const mine = ++asked
    const r = await answer().catch((): BrowserListResult => ({ ok: false, message: UNREADABLE }))
    if (mine !== asked) return
    const next: Shown = r.ok ? { view: r.view, message: null } : { view: shown.view, message: r.message }
    // Nothing moved: the card is not drawn again (a cell being put right keeps its cursor).
    if (JSON.stringify(next) === JSON.stringify(shown)) return
    shown = next
    listener?.()
  }
  return {
    ask, shown: () => shown,
    subscribe(read: () => Promise<BrowserListResult>, l: () => void) {
      listener = l
      void ask(read)
      return () => { listener = null }
    },
  }
}

/** One list's card as main holds it: read when first shown, every 2 seconds while a row is on its way, and after each act. */
export function useBrowserList(companyId: string, cardId: string, port?: BrowserListReads & BrowserListOutbound) {
  const [store] = useState(createListReads)
  const read = useCallback(() => (port ? getBrowserList(companyId, cardId, port) : getBrowserList(companyId, cardId)), [companyId, cardId, port])
  const shown = useSyncExternalStore(useCallback((l: () => void) => store.subscribe(read, l), [store, read]), store.shown, store.shown)
  const again = () => { void store.ask(read) }
  // Shown in two places (受け箱 too), a card at rest is read again when the window comes back.
  useEventListener(window, 'focus', again)
  // Stopped by the person while a row is out: how that row ended is still to come, and may be for them to answer.
  const view = shown.view
  const moving = view && (view.busy || view.about?.checking || view.phase === 'first' || view.phase === 'running' || Object.values(view.states).some(r => r.state === 'sending'))
  useInterval(again, moving ? WRITE_CARD_LIVE_REFRESH_MS : null)
  const act = (action: BrowserListAction) => store.ask(() => (port ? actBrowserList(companyId, cardId, action, port) : actBrowserList(companyId, cardId, action)))
  return { ...shown, act }
}
