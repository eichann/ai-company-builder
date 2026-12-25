// 「この PC」 (Settings › ブラウザ操作): this PC's registration as main reports it — a state, a name and the usable
// combinations, never the PC's key — loaded when the section mounts and replaced by the answer of each press.
import { useCallback, useRef, useState } from 'react'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import type { BrowserPcResult, BrowserPcView } from '../../../../shared/browser-device'
import { getBrowserPc, registerBrowserPc, withdrawBrowserPc } from '../api'

/** `onState`: told this PC's state each time an answer brings one (the first load and every press). */
export function useBrowserPc(companyId: string, onState?: (state: BrowserPcView['state']) => void) {
  const [view, setView] = useState<BrowserPcView | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const asked = useRef(0)
  const onStateRef = useLatestRef(onState)

  const take = useCallback((n: number, r: BrowserPcResult) => {
    if (n !== asked.current) return
    if (r.ok) { setView(r.view); setMessage(null); onStateRef.current?.(r.view.state) } else setMessage(r.message)
  }, [onStateRef])

  const run = useCallback(async (call: () => Promise<BrowserPcResult>) => {
    const n = ++asked.current
    setBusy(true)
    try {
      take(n, await call())
    } catch {
      if (n === asked.current) setMessage(null)
    } finally {
      if (n === asked.current) setBusy(false)
    }
  }, [take])

  // The first load starts when the element mounts (a callback ref): the renderer's effect count is capped.
  const loadedFor = useRef<string | null>(null)
  const loadRef = useCallback((el: HTMLElement | null) => {
    if (!el || loadedFor.current === companyId) return
    loadedFor.current = companyId
    void run(() => getBrowserPc(companyId))
  }, [companyId, run])

  return {
    loadRef, view, message, busy,
    reload: () => run(() => getBrowserPc(companyId)),
    register: (label: string) => run(() => registerBrowserPc(companyId, label)),
    withdraw: () => run(() => withdrawBrowserPc(companyId)),
  }
}
