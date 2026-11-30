import { useCallback, useRef, useState } from 'react'
import type { TomariSettingsChange, TomariSettingsView } from '../../../../shared/tomari-settings'
import { getTomariSettings, isTomariShown, setTomariSettings } from '../api'

/**
 * とまり's settings on this PC (main keeps them per account), read when the section mounts; a change shows what main
 * kept. A null view = nobody signed in (the part shows nothing). `shown` is main's one gate for this company: the
 * settings beyond 「とまりを使う」 show only where とまり shows (asked again after the switch changed).
 */
export function useTomariSettings(companyId: string) {
  const [view, setView] = useState<TomariSettingsView | null>(null)
  const [shown, setShown] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const askShown = useCallback(() => isTomariShown(companyId).then(setShown), [companyId])

  // The first load starts when the section's element mounts (a callback ref: the renderer's effect count is capped).
  const started = useRef(false)
  const loadRef = useCallback((el: HTMLElement | null) => {
    if (!el || started.current) return
    started.current = true
    void Promise.all([getTomariSettings().then(setView), askShown()])
      .catch(() => setError('とまりの設定を読めませんでした。'))
  }, [askShown])

  const change = useCallback(async (next: TomariSettingsChange) => {
    setBusy(true)
    setError(null)
    try {
      const v = await setTomariSettings(next)
      if (v) setView(v)
      else setError('保存できませんでした。もう一度選んでください。')
      if ('enabled' in next) await askShown()
    } catch {
      setError('保存できませんでした。もう一度選んでください。')
    } finally {
      setBusy(false)
    }
  }, [askShown])

  return { loadRef, view, shown, error, busy, change }
}
