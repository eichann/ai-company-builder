import { useCallback, useRef } from 'react'
import type { UIMessage } from 'ai'
import type { ChatSession } from '../../../../shared/chat-history'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import { storedAppLinesToAdd } from '../keptLines'

/** How often a line that came during a reply is tried again (the reply is never replaced). */
const AFTER_REPLY_MS = 1_500

/**
 * A kept conversation (とまり's) whose store gains lines the app wrote while the tab is open: when its owner says the
 * store changed (`onStoredChange`), the stored conversation is read again and only its new app lines are appended — never
 * while a reply streams (tried again once it ended), never twice, never for another conversation the tab moved to.
 */
export function useKeptAppLines(input: {
  onStoredChange: ((listener: () => void) => () => void) | undefined
  read: (() => Promise<ChatSession | null>) | undefined
  /** The conversation the tab shows now (a read for another one is dropped). */
  conversationId: string | null
  running: boolean
  ready: boolean
  setMessages: (update: (prev: UIMessage[]) => UIMessage[]) => void
  onAdded?: (lines: readonly ChatSession['messages'][number][]) => void
}): void {
  const state = useLatestRef(input)
  const waiting = useRef<number | null>(null)
  /** Listening now: once the conversation unmounts (or stops listening), nothing is tried again or read in. */
  const alive = useRef(false)

  const merge = useCallback(() => {
    const now = state.current
    if (!alive.current || !now.read || !now.conversationId) return
    // A reply streams (or the history is not restored yet): try again after it, never in the middle of it.
    if (now.running || !now.ready) {
      if (waiting.current === null) waiting.current = window.setTimeout(() => { waiting.current = null; merge() }, AFTER_REPLY_MS)
      return
    }
    const conversationId = now.conversationId
    void now.read().then(stored => {
      const then = state.current
      if (!alive.current || !stored || stored.id !== conversationId || then.conversationId !== conversationId) return
      if (then.running || !then.ready) { merge(); return }
      const added = stored.messages.filter(m => m.appLine === true)
      let appended = false
      then.setMessages(prev => {
        const lines = storedAppLinesToAdd(prev, added)
        appended = lines.length > 0
        return appended ? [...prev, ...lines] : prev
      })
      if (appended) then.onAdded?.(added)
    }, () => {})
  }, [state])

  const { onStoredChange } = input
  const subscribe = useCallback((listener: (payload: undefined) => void) => {
    const stop = onStoredChange?.(() => listener(undefined))
    alive.current = true
    return () => {
      stop?.()
      alive.current = false
      if (waiting.current !== null) { window.clearTimeout(waiting.current); waiting.current = null }
    }
  }, [onStoredChange])
  useIpcEvent(subscribe, merge, !!onStoredChange)
}
