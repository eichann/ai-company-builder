import { useCallback, useRef, useState } from 'react'
import { readInsightTuning, type InsightTuning } from '../../../../../shared/core/insights'
import { getInsightTuning, setInsightTuning } from '../api'

const SAVE_FAILED = '保存できませんでした。もう一度変えてください。'

/**
 * 気づき's tuning of this company on this PC (main keeps it per account × company), read when the part mounts. A change
 * is asked of the one rule first (`readInsightTuning`): out of bounds → nothing sent, the last kept value stays shown.
 * Null = nobody signed in (the part shows nothing).
 */
export function useInsightTuning(companyId: string) {
  const [tuning, setTuning] = useState<InsightTuning | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // The first load starts when the part's element mounts (a callback ref: the renderer's effect count is capped).
  const started = useRef(false)
  const loadRef = useCallback((el: HTMLElement | null) => {
    if (!el || started.current) return
    started.current = true
    getInsightTuning(companyId).then(setTuning).catch(() => setError('気づきの細かい設定を読めませんでした。'))
  }, [companyId])

  /** Keep a whole tuning; true when main kept it. */
  const change = useCallback(async (next: InsightTuning): Promise<boolean> => {
    setError(null)
    if (!readInsightTuning(next)) { setError('その値は選べません。'); return false }
    setBusy(true)
    try {
      const kept = await setInsightTuning(companyId, next)
      if (kept) { setTuning(kept); return true }
      setError(SAVE_FAILED)
      return false
    } catch {
      setError(SAVE_FAILED)
      return false
    } finally {
      setBusy(false)
    }
  }, [companyId])

  return { loadRef, tuning, error, busy, change }
}
