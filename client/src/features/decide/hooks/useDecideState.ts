import { useCallback, useState } from 'react'
import { DECIDE_NONE, type DecideState } from '../../../../shared/decide-inbox'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { getDecideState, subscribeDecide } from '../api'

/**
 * The company's 「決めること」 as main last read it, while `enabled` (the switch on): main reads it on the title bar's
 * watcher's moments and tells when it may have changed. Off: nothing is asked and main forgets it.
 */
export function useDecideState(companyId: string | undefined, enabled: boolean): DecideState {
  const [state, setState] = useState<{ companyId: string | undefined; value: DecideState }>({ companyId, value: DECIDE_NONE })
  const subscribe = useCallback((listener: (payload: undefined) => void) =>
    companyId ? subscribeDecide(companyId, () => listener(undefined)) : undefined, [companyId])
  useIpcEvent(subscribe, () => {
    if (!companyId) return
    void getDecideState(companyId).then(value => setState({ companyId, value }), () => {})
  }, enabled && !!companyId)
  // Another company's answer, or one read before the switch went off, never shows here.
  return enabled && state.companyId === companyId ? state.value : DECIDE_NONE
}
