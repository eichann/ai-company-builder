import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { UIMessage } from 'ai'
import type { AuthMode } from '../../../../shared/agent'
import { agentCan } from '../../../../shared/agents/registry'
import type { ChatServerClient } from '../chatServerClient'
import { insertedQueue, mergeQueuedSends, returnedToInput, steerable, steerPartId, unreadSteerParts, withoutSteerParts, type QueuedSend, type SendWhileWorking } from '../queuedSends'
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
   * Into the running turn when the agent can take it (true), else false and nothing is done. One the agent did not
   * read in time waits after all — at `at` when given (a chip keeps its place), else last.
   */
  const steerOrWait = useCallback((item: QueuedSend, at?: number): boolean => {
    const sessionId = appSessionIdRef.current
    if (!agentCan(authModeRef.current, 'steering') || !sessionId || !steerable(item)) return false
    void chatServer.steer(sessionId, item.text).then(response => {
      if (response.status === 'delivered') return
      const back = { ...item, ...(response.id ? { steerPartId: steerPartId(response.id) } : {}) }
      setQueuedSends(queue => insertedQueue(queue, back, at ?? queue.length))
    })
    return true
  }, [chatServer, authModeRef, appSessionIdRef])

  /** A message sent during a running turn: `now` (⌘Enter) steers it when the agent can; otherwise it waits. */
  const sendWhileRunning = useCallback((item: QueuedSend, how: SendWhileWorking) => {
    if (how === 'now' && steerOrWait(item)) return
    setQueuedSends(queue => [...queue, item])
  }, [steerOrWait])

  /** 消す: the waiting message is not sent; it goes back into the input, its images and files too (never lost). */
  const cancelQueuedSend = useCallback((index: number) => {
    const item = queuedSends[index]
    if (!item) return
    setQueuedSends(queue => queue.filter((_, i) => i !== index))
    returnToInput(inputApiRef.current, [item])
    inputApiRef.current?.focus()
  }, [queuedSends, inputApiRef])

  return { queuedSends, setQueuedSends, lastTurnAbortedRef, sendWhileRunning, steerOrWait, cancelQueuedSend }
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
