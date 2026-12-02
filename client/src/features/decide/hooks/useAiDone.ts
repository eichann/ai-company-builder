import { useCallback, useRef, useState } from 'react'
import { AI_DONE_NONE, type AiDoneState } from '../../../../shared/decide-inbox'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { getAiDone, subscribeAiDone } from '../api'

/**
 * 「AI が済ませたもの」 of the company, read again each time main read 決めること (its own moments; no clock here), while
 * `enabled` (the new 受け箱 on). `reload` reads it now (after 「決めることに戻す」). Another company's answer, or one asked
 * before the switch went off, never shows.
 */
export function useAiDone(companyId: string | undefined, enabled: boolean): { state: AiDoneState; reload: () => void } {
  const [state, setState] = useState<{ companyId: string | undefined; value: AiDoneState }>({ companyId, value: AI_DONE_NONE })
  const era = useRef(0)
  const read = useCallback((asked: number) => {
    if (!companyId) return
    void getAiDone(companyId).then(value => { if (asked === era.current) setState({ companyId, value }) }, () => {})
  }, [companyId])
  const subscribe = useCallback((listener: (payload: number) => void) => {
    if (!companyId) return undefined
    const mine = ++era.current
    // Each time it is turned on it starts from nothing (like 決めること itself).
    setState({ companyId, value: AI_DONE_NONE })
    const stop = subscribeAiDone(companyId, () => listener(mine))
    return () => { era.current++; stop() }
  }, [companyId])
  useIpcEvent(subscribe, read, enabled && !!companyId)
  const reload = useCallback(() => read(era.current), [read])
  return { state: enabled && state.companyId === companyId ? state.value : AI_DONE_NONE, reload }
}
