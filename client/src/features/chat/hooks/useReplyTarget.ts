import { useCallback, useState } from 'react'
import type { RecordThreadResult } from '../../../../shared/threads'
import type { OutboundMailResult } from '../../../../shared/outbound-mail'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { readReplyRecipients, readReplyThread, type ReplyTargetReads } from '../api'

export interface ReplyPlace {
  /** The 連絡's thread as the server reads it now (its channel; the other side's newest message). */
  thread: RecordThreadResult
  /** Mail only: the thread's people the server offers (null for Slack, or not read). */
  recipients: OutboundMailResult | null
}

/**
 * Where a reply written on a 連絡's card goes, read once when the box opens (null while loading): the thread, then for a
 * mail its people. The caller keys the component by the 連絡's id.
 */
export function useReplyTarget(companyId: string, interactionId: string, reads?: ReplyTargetReads): ReplyPlace | null {
  const [target, setTarget] = useState<ReplyPlace | null>(null)
  // A read with nothing to listen to goes through useIpcEvent: the renderer's effect count is capped.
  const once = useCallback((listener: (payload: undefined) => void) => { listener(undefined) }, [])
  useIpcEvent(once, () => {
    void (async () => {
      const thread: RecordThreadResult = await readReplyThread(companyId, interactionId, reads)
        .then(r => r ?? { success: false as const, none: true as const }, () => ({ success: false as const, none: false as const, offline: true, error: '表示できませんでした。' }))
      const mail = thread.success && thread.thread.channel === 'email' && !thread.thread.unavailable
      const recipients: OutboundMailResult | null = mail
        ? await readReplyRecipients(companyId, interactionId, reads).catch(() => ({ success: false as const, offline: true, code: null, error: '表示できませんでした。' }))
        : null
      setTarget({ thread, recipients })
    })()
  })
  return target
}
