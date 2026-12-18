import { useCallback, useRef, useState } from 'react'
import { DECIDE_NONE, type DecideState } from '../../../../shared/decide-inbox'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { getDecideState, subscribeDecide } from '../api'

/**
 * The company's 「決めること」 as main last read it, while `enabled` (the switch on): main reads it on the title bar's
 * watcher's moments and tells when it may have changed. Off: nothing is asked and main forgets it — and so does this
 * hook: each time it is turned on it starts from nothing, and a read asked before never lands (Codex review of PR B).
 */
export function useDecideState(companyId: string | undefined, enabled: boolean, handed = false): DecideState {
  const [state, setState] = useState<{ companyId: string | undefined; value: DecideState }>({ companyId, value: DECIDE_NONE })
  const era = useRef(0)
  const subscribe = useCallback((listener: (payload: number) => void) => {
    if (!companyId) return undefined
    const mine = ++era.current
    setState({ companyId, value: DECIDE_NONE })
    const stop = subscribeDecide(companyId, () => listener(mine), handed)
    return () => { era.current++; stop() }
  }, [companyId, handed])
  useIpcEvent(subscribe, (asked: number) => {
    if (!companyId) return
    void getDecideState(companyId).then(value => { if (asked === era.current) setState({ companyId, value }) }, () => {})
  }, enabled && !!companyId)
  // Another company's answer, or one read before the switch went off, never shows here.
  return enabled && state.companyId === companyId ? state.value : DECIDE_NONE
}
