import { useCallback } from 'react'
import { editedQueue, movedQueue, released, steerable, updatedQueue, type QueuedSend } from '../queuedSends'
import type { Steering } from './useSteering'

/**
 * What the chips above the input can do with a waiting message (chat UI memo 2026-12-16 item 4): 今の作業に伝える
 * (only where the agent can steer), 直す, 消す, and their order. Every action names the message by its id, never by its
 * place. Item 4 is removable on its own: this hook, the chips and the ⌘Enter split in `ChatConversation`'s send.
 */
export function useQueuedSendChips({ queuedSends, setQueuedSends, steerOrWait, cancelQueuedSend }: Steering, agentSteers: boolean) {
  // While it is put right the queue does not go out: the turn ending meanwhile waits for 決める or やめる.
  const onEditStart = useCallback((id: string) => setQueuedSends(queue => updatedQueue(queue, id, item => item.hold ? item : { ...item, hold: 'editing' })), [setQueuedSends])
  const onEditEnd = useCallback((id: string, text?: string) => setQueuedSends(queue => text === undefined
    ? updatedQueue(queue, id, item => item.hold === 'editing' ? released(item) : item)
    : editedQueue(queue, id, text)), [setQueuedSends])
  const onMove = useCallback((id: string, to: number) => setQueuedSends(queue => movedQueue(queue, id, to)), [setQueuedSends])
  // Promoted: it stays in place, held, until the answer is back; delivered, the reply shows it (「作業中に追加した指示」).
  const onPromote = useCallback((id: string) => {
    const item = queuedSends.find(it => it.id === id)
    if (item && !item.hold) steerOrWait(item)
  }, [queuedSends, steerOrWait])
  // One the agent already took but did not read in time is not told again: it goes with the next message.
  const canPromote = useCallback((item: QueuedSend) => agentSteers && !item.hold && !item.steerPartId && steerable(item), [agentSteers])
  return { items: queuedSends, canPromote, onPromote, onEditStart, onEditEnd, onMove, onRemove: cancelQueuedSend }
}
