import { useCallback, useRef, useState } from 'react'
import type { MemberQuestions } from '../../../../shared/types/run-questions'
import { useIpcEvent } from '../../shared/hooks/useIpcEvent'
import { myQuestions, onQuestionsChanged } from './api'

const NONE: MemberQuestions = { asked: [], waiting: [] }

/**
 * The member's questions of 「人に聞いて続ける」 now, whichever 受け箱 they have: for the work's page and the やること list.
 * What was read last stays while the server is not reached.
 */
export function useMyQuestions(companyId: string | undefined): MemberQuestions {
  const [read, setRead] = useState<{ companyId: string; value: MemberQuestions } | null>(null)
  const reading = useRef<{ companyId: string; again: boolean } | null>(null)
  const load = useCallback(async (id: string) => {
    // Several signals of one change: one more read after the one on its way, never several.
    if (reading.current?.companyId === id) { reading.current.again = true; return }
    const mine = { companyId: id, again: false }
    reading.current = mine
    do {
      mine.again = false
      const value = await myQuestions(id).catch(() => null)
      if (value && reading.current === mine) setRead({ companyId: id, value })
    } while (mine.again && reading.current === mine)
    if (reading.current === mine) reading.current = null
  }, [])
  // Read once at the start, then whenever they may have changed.
  const subscribe = useCallback((listener: (at: undefined) => void) => {
    listener(undefined)
    return onQuestionsChanged(change => { if (change.companyId === companyId) listener(undefined) })
  }, [companyId])
  useIpcEvent(subscribe, () => { if (companyId) void load(companyId) }, !!companyId)
  return read && read.companyId === companyId ? read.value : NONE
}
