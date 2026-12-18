import { useCallback, useState } from 'react'
import type { BundleChoicesResult } from '../../../../shared/tasks'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { readOpenBundles } from '../api'

/**
 * The member's open 案件・プロジェクト, read when the card shows them (`enabled`) and kept only while it is
 * on screen — never stored with the card, so a restored consultation reads them again. null while loading.
 */
export function useOpenBundles(companyId: string, enabled: boolean): BundleChoicesResult | null {
  const [result, setResult] = useState<BundleChoicesResult | null>(null)
  // One read through useIpcEvent with nothing to listen to: the renderer's effect count is capped.
  const once = useCallback((listener: (payload: undefined) => void) => { listener(undefined) }, [])
  useIpcEvent(once, () => {
    const failed: BundleChoicesResult = { success: false, offline: true, error: '一覧を読み込めませんでした。' }
    void readOpenBundles(companyId).then(r => setResult(r ?? failed), () => setResult(failed))
  }, enabled)
  return result
}
