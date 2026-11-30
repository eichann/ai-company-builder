import { useCallback, useRef, useState } from 'react'
import type { TomariSettingsChange, TomariSettingsView } from '../../../../shared/tomari-settings'
import { getTomariSettings, isTomariShown, setTomariSettings } from '../api'

/**
 * とまり's settings on this PC (main keeps them per account), read when the section mounts — only when とまり shows for
 * the member in this company (main's one gate) — ; a change shows what main kept. A null view = not shown, or nobody
 * signed in (the part shows nothing).
 */
export function useTomariSettings(companyId: string) {
  const [view, setView] = useState<TomariSettingsView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // The first load starts when the section's element mounts (a callback ref: the renderer's effect count is capped).
  const started = useRef(false)
  const loadRef = useCallback((el: HTMLElement | null) => {
    if (!el || started.current) return
    started.current = true
    void isTomariShown(companyId).then(shown => {
      if (shown) return getTomariSettings().then(setView)
    }).catch(() => setError('とまりの設定を読めませんでした。'))
  }, [companyId])

  const change = useCallback(async (next: TomariSettingsChange) => {
    setBusy(true)
    setError(null)
    try {
      const v = await setTomariSettings(next)
      if (v) setView(v)
      else setError('保存できませんでした。もう一度選んでください。')
    } catch {
      setError('保存できませんでした。もう一度選んでください。')
    } finally {
      setBusy(false)
    }
  }, [])

  return { loadRef, view, error, busy, change }
}
