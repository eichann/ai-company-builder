import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { UIMessage } from 'ai'
import type { AuthMode } from '../../../../shared/agent'
import { agentCan } from '../../../../shared/agents/registry'
import type { ChatServerClient } from '../chatServerClient'
import { mergeQueuedSends, queueHeld, queuedSend, released, returnedToInput, steerable, steerPartId, unreadSteerParts, updatedQueue, withoutSteerParts, type QueuedSend, type QueuedSendContent, type SendWhileWorking } from '../queuedSends'
import type { ChatInputApi } from './useChatDraft'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'

/** Messages that did not go out return to the composer whole: text, images and file references. */
export function returnToInput(input: ChatInputApi | null, items: readonly QueuedSendContent[]): void {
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

  // Steer parts of waiting messages the member removed (消す): they leave the reply (useQueuedSendFlush has setMessages).
  const [droppedSteerParts, setDroppedSteerParts] = useState<string[]>([])

  /**
   * Into the running turn when the agent can take it (true), else false and nothing is done. Until the answer is back
   * the message waits in its place, held (the queue does not go out, so it can never be sent twice or into another
   * consultation); delivered, it leaves the queue (the reply shows it), else it waits like the others.
   */
  const steerOrWait = useCallback((item: QueuedSend): boolean => {
    const sessionId = appSessionIdRef.current
    if (!agentCan(authModeRef.current, 'steering') || !sessionId || !steerable(item)) return false
    const held: QueuedSend = { ...item, hold: 'steering' }
    setQueuedSends(queue => queue.some(it => it.id === item.id) ? updatedQueue(queue, item.id, () => held) : [...queue, held])
    void chatServer.steer(sessionId, item.text).then(response => {
      setQueuedSends(queue => response.status === 'delivered'
        ? queue.filter(it => it.id !== item.id)
        : updatedQueue(queue, item.id, it => ({ ...released(it), ...(response.id ? { steerPartId: steerPartId(response.id) } : {}) })))
    })
    return true
  }, [chatServer, authModeRef, appSessionIdRef])

  /** A message sent during a running turn: `now` (⌘Enter) steers it when the agent can; otherwise it waits. */
  const sendWhileRunning = useCallback((content: QueuedSendContent, how: SendWhileWorking) => {
    const item = queuedSend(content)
    if (how === 'now' && steerOrWait(item)) return
    setQueuedSends(queue => [...queue, item])
  }, [steerOrWait])

  /**
   * 消す: the waiting message is not sent; it goes back into the input, its images and files too (never lost). One the
   * agent took but did not read leaves the reply as well. One being told to the work right now stays (its answer decides).
   */
  const cancelQueuedSend = useCallback((id: string) => {
    const item = queuedSends.find(it => it.id === id)
    if (!item || item.hold === 'steering') return
    setQueuedSends(queue => queue.filter(it => it.id !== id))
    if (item.steerPartId) setDroppedSteerParts(parts => [...parts, item.steerPartId!])
    returnToInput(inputApiRef.current, [item])
    inputApiRef.current?.focus()
  }, [queuedSends, inputApiRef])

  return { queuedSends, setQueuedSends, lastTurnAbortedRef, sendWhileRunning, steerOrWait, cancelQueuedSend, droppedSteerParts, setDroppedSteerParts }
}

export type Steering = ReturnType<typeof useSteering>

/**
 * The turn ended: waiting sends go out together as the next message — or,
 * after a stop or an error, back into the input (with their attachments) — once none is held (being told to the work,
 * or put right). An instruction the agent did
 * not read leaves the reply first (it is sent again as a normal message).
 */
export function useQueuedSendFlush(
  { queuedSends, setQueuedSends, lastTurnAbortedRef, droppedSteerParts, setDroppedSteerParts }: Steering,
  status: string,
  send: (text: string, files?: File[], filePaths?: string[], ownWordsMarks?: string[]) => Promise<unknown>,
  setMessages: (update: (messages: UIMessage[]) => UIMessage[]) => void,
  inputApiRef: MutableRefObject<ChatInputApi | null>,
  /** Nothing waits and no turn runs (「伝える」's next relay may go: useRelayDelivery). */
  onIdle?: () => void,
): void {
  const onIdleRef = useLatestRef(onIdle)
  useEffect(() => {
    // A removed message's steer part leaves the reply at once and again when the turn ends (a streamed chunk rebuilds the
    // reply meanwhile); only then are the ids let go.
    if (droppedSteerParts.length) {
      setMessages(current => withoutSteerParts(current, new Set(droppedSteerParts)))
      if (status === 'ready' || status === 'error') setDroppedSteerParts([])
    }
    if ((status === 'ready' || status === 'error') && queuedSends.length === 0) onIdleRef.current?.()
    if ((status !== 'ready' && status !== 'error') || queuedSends.length === 0 || queueHeld(queuedSends)) return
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
  }, [status, queuedSends, send, setMessages, inputApiRef, lastTurnAbortedRef, setQueuedSends, onIdleRef, droppedSteerParts, setDroppedSteerParts])
}
