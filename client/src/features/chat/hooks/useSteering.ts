import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { UIMessage } from 'ai'
import type { AuthMode } from '../../../../shared/agent'
import { agentCan } from '../../../../shared/agents/registry'
import { canSteerText } from '../../../../shared/steer'
import type { ChatServerClient } from '../chatServerClient'
import { editedQueue, mergeQueuedSends, movedQueue, returnedToInput, steerPartId, unreadSteerParts, withoutSteerParts, type QueuedSend, type SendWhileWorking } from '../queuedSends'
import type { ChatInputApi } from './useChatDraft'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'

/** Messages that did not go out return to the composer whole: text, images and file references. */
export function returnToInput(input: ChatInputApi | null, items: readonly QueuedSend[]): void {
  if (!input) return
  const back = returnedToInput({ text: input.getValue(), ...input.getAttachments() }, items)
  input.setValue(back.text)
  input.setAttachments({ files: back.files, filePaths: back.filePaths })
}

export interface SteeringOptions {
  chatServer: ChatServerClient
  authModeRef: MutableRefObject<AuthMode>
  appSessionIdRef: MutableRefObject<string | null>
  inputApiRef: MutableRefObject<ChatInputApi | null>
}

/**
 * Messages sent while the AI works (shared/steer.ts): pushed into the running
 * turn when the agent can steer (registry capability `steering`) and the text
 * qualifies, otherwise — or when the agent did not read it in time — they wait
 * above the input (`queuedSends`). Called before useChat: its onFinish records
 * in `lastTurnAbortedRef` how the turn ended (a ref: read by the flush effect
 * of the same commit, nothing renders from it). The flush itself is
 * useQueuedSendFlush, called once the send function exists.
 */
export function useSteering({ chatServer, authModeRef, appSessionIdRef, inputApiRef }: SteeringOptions) {
  // Sends that wait for the running turn to end: no steering available, or
  // the agent did not read the instruction before the turn ended.
  const [queuedSends, setQueuedSends] = useState<QueuedSend[]>([])
  // The last turn was stopped or failed: waiting sends go back into the input.
  const lastTurnAbortedRef = useRef(false)

  /**
   * A message sent during a running turn: 「今の作業に足す」 steers it into the turn when the agent can take it (else it
   * waits, as before); 「終わってから送る」 waits for the turn to end whatever the agent can do.
   */
  const sendWhileRunning = useCallback((item: QueuedSend, how: SendWhileWorking = 'add') => {
    const sessionId = appSessionIdRef.current
    if (how === 'add' && agentCan(authModeRef.current, 'steering') && sessionId && !item.files?.length && !item.filePaths?.length && canSteerText(item.text)) {
      void chatServer.steer(sessionId, item.text).then(response => {
        if (response.status === 'delivered') return
        setQueuedSends(queue => [...queue, { ...item, ...(response.id ? { steerPartId: steerPartId(response.id) } : {}) }])
      })
    } else {
      setQueuedSends(queue => [...queue, item])
    }
  }, [chatServer, authModeRef, appSessionIdRef])

  /** 取り消す: the waiting message goes back into the input, its images and files too. */
  const cancelQueuedSend = useCallback((index: number) => {
    const item = queuedSends[index]
    if (!item) return
    setQueuedSends(queue => queue.filter((_, i) => i !== index))
    returnToInput(inputApiRef.current, [item])
    inputApiRef.current?.focus()
  }, [queuedSends, inputApiRef])

  /** 直す: a waiting message's words replaced (its images and files stay); empty words are refused (取り消す is for that). */
  const editQueuedSend = useCallback((index: number, text: string) => {
    setQueuedSends(queue => editedQueue(queue, index, text))
  }, [])

  /** 上へ／下へ: the order the waiting messages go out in (they go as one message, in this order). */
  const moveQueuedSend = useCallback((index: number, by: -1 | 1) => {
    setQueuedSends(queue => movedQueue(queue, index, by))
  }, [])

  return { queuedSends, setQueuedSends, lastTurnAbortedRef, sendWhileRunning, cancelQueuedSend, editQueuedSend, moveQueuedSend }
}

export type Steering = ReturnType<typeof useSteering>

/**
 * The turn ended: waiting sends go out together as the next message — or,
 * after a stop or an error, back into the input (with their attachments). An instruction the agent did
 * not read leaves the reply first (it is sent again as a normal message).
 */
export function useQueuedSendFlush(
  { queuedSends, setQueuedSends, lastTurnAbortedRef }: Steering,
  status: string,
  send: (text: string, files?: File[], filePaths?: string[], ownWordsMarks?: string[]) => Promise<void>,
  setMessages: (update: (messages: UIMessage[]) => UIMessage[]) => void,
  inputApiRef: MutableRefObject<ChatInputApi | null>,
  /** Nothing waits and no turn runs (「伝える」's next relay may go: useRelayDelivery). */
  onIdle?: () => void,
): void {
  const onIdleRef = useLatestRef(onIdle)
  useEffect(() => {
    if ((status === 'ready' || status === 'error') && queuedSends.length === 0) onIdleRef.current?.()
    if ((status !== 'ready' && status !== 'error') || queuedSends.length === 0) return
    const unread = unreadSteerParts(queuedSends)
    if (unread.size) {
      setMessages(current => withoutSteerParts(current, unread))
    }
    if (status === 'error' || lastTurnAbortedRef.current) {
      returnToInput(inputApiRef.current, queuedSends)
      setQueuedSends([])
      return
    }
    // All of them as one message: one more turn, not a race of several.
    const merged = mergeQueuedSends(queuedSends)
    setQueuedSends([])
    // Their marks were issued at the presses that sent them; nobody pressed now (shared/own-words.ts).
    void send(merged.text, merged.files, merged.filePaths, merged.ownWordsMarks ?? [])
  }, [status, queuedSends, send, setMessages, inputApiRef, lastTurnAbortedRef, setQueuedSends, onIdleRef])
}
