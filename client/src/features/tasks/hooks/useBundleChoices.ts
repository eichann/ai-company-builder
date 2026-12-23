import { useCallback, useState } from 'react'
import type { BundleChoice, BundleChoicesResult } from '../../../../shared/tasks'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import { getBundleChoices, getLikelyBundles } from '../api'

const FAILED: BundleChoicesResult = { success: false, offline: true, error: '表示できませんでした。' }
const SEARCH_DELAY_MS = 250

/** The まとまり the member may choose from, read once when the chooser opens (null while loading). */
export function useBundleChoices(companyId: string, enabled = true): BundleChoicesResult | null {
  const [result, setResult] = useState<BundleChoicesResult | null>(null)
  // The one read through useIpcEvent with nothing to listen to: the renderer's effect count is capped.
  const once = useCallback((listener: (payload: undefined) => void) => { listener(undefined) }, [])
  useIpcEvent(once, () => {
    void getBundleChoices(companyId).then(r => setResult(r ?? FAILED), () => setResult(FAILED))
  }, enabled)
  return result
}

/** The まとまり likely for this meeting, read once when the chooser opens (null while loading; none when they cannot be read). */
export function useLikelyBundles(companyId: string, meetingId: string): BundleChoice[] | null {
  const [likely, setLikely] = useState<BundleChoice[] | null>(null)
  const once = useCallback((listener: (id: string) => void) => { listener(meetingId) }, [meetingId])
  useIpcEvent(once, id => { void getLikelyBundles(companyId, id).then(setLikely, () => setLikely([])) })
  return likely
}

/**
 * The まとまり the server finds by these words (any of them), a moment after the last change. `bundles` is empty until
 * the answer for exactly these words is here (an earlier one never shows under later words); `failed`: it could not be read.
 */
export function useBundleSearch(companyId: string, words: readonly string[], enabled = true): { bundles: BundleChoice[]; searching: boolean; failed: string | null } {
  const asked = [...new Set(words.map(w => w.trim()).filter(Boolean))]
  const key = JSON.stringify([companyId, asked])
  const latest = useLatestRef(key)
  const on = enabled && asked.length > 0
  const [answer, setAnswer] = useState<{ key: string; bundles: BundleChoice[]; failed: string | null } | null>(null)
  // `key` makes a new subscription, which is the delay itself: changing the words cancels the one waiting.
  const afterPause = useCallback((listener: (payload: string) => void) => {
    const timer = setTimeout(() => listener(key), SEARCH_DELAY_MS)
    return () => clearTimeout(timer)
  }, [key])
  useIpcEvent(afterPause, of => {
    void Promise.all(asked.map(w => getBundleChoices(companyId, w).catch(() => FAILED))).then(all => {
      // A slower answer to words since changed never replaces the current one's.
      if (latest.current !== of) return
      const found = new Map<string, BundleChoice>()
      for (const r of all) if (r?.success) for (const b of r.bundles) found.set(b.id, b)
      const failure = all.find(r => !r?.success)
      setAnswer({ key: of, bundles: [...found.values()], failed: failure && !failure.success ? failure.error : null })
    })
  }, on)
  if (!on) return { bundles: [], searching: false, failed: null }
  return answer?.key === key ? { bundles: answer.bundles, searching: false, failed: answer.failed } : { bundles: [], searching: true, failed: null }
}
