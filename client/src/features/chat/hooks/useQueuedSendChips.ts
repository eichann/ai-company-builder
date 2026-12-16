import { useCallback } from 'react'
import { editedQueue, insertedQueue, movedQueue, steerable, type QueuedSend } from '../queuedSends'
import type { Steering } from './useSteering'

/**
 * What the chips above the input can do with a waiting message (chat UI memo 2026-12-16 item 4): 今の作業に伝える
 * (only where the agent can steer), 直す, 消す, and their order. Item 4 is removable on its own: this hook, the chips
 * and the ⌘Enter split in `ChatConversation`'s send.
 */
export function useQueuedSendChips({ queuedSends, setQueuedSends, steerOrWait, cancelQueuedSend }: Steering, agentSteers: boolean) {
  const onEdit = useCallback((index: number, text: string) => setQueuedSends(queue => editedQueue(queue, index, text)), [setQueuedSends])
  const onMove = useCallback((from: number, to: number) => setQueuedSends(queue => movedQueue(queue, from, to)), [setQueuedSends])
  // Promoted: it leaves the chips at once; delivered, the reply shows it (「作業中に追加した指示」), else it comes back in place.
  const onPromote = useCallback((index: number) => {
    const item = queuedSends[index]
    if (!item) return
    setQueuedSends(queue => queue.filter((_, i) => i !== index))
    if (!steerOrWait(item, index)) setQueuedSends(queue => insertedQueue(queue, item, index))
  }, [queuedSends, setQueuedSends, steerOrWait])
  // One the agent already took but did not read in time is not told again: it goes with the next message.
  const canPromote = useCallback((item: QueuedSend) => agentSteers && !item.steerPartId && steerable(item), [agentSteers])
  return { items: queuedSends, canPromote, onPromote, onEdit, onMove, onRemove: cancelQueuedSend }
}
