import { useRef } from 'react'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { useEventListener } from '../../../shared/hooks/useEventListener'
import { useInterval } from '../../../shared/hooks/useInterval'
import { chatAttentionItems, subscribeConsultationStatuses } from '../consultationStatusStore'
import { reportChatAttention } from '../api'

/**
 * Tells main which consultations want the member (the Mac notification and the badge, chat UI memo 2026-12-16 item 3;
 * the rule is main's, client/shared/chat-attention.ts): on every status change, when the window gains or loses focus,
 * and every few seconds for the tab switched to (a report equal to the last one is not sent). The consultation shown
 * counts as looked at only while the window has the focus. The main window's chat pane only.
 */
export function useChatAttentionReport(companyId: string | undefined, shownConversationId: string | null, enabled: boolean): void {
  const last = useRef('')
  const report = () => {
    if (!enabled || !companyId) return
    const shown = typeof document !== 'undefined' && document.hasFocus() ? shownConversationId : null
    const next = { items: chatAttentionItems(), shown }
    const key = `${companyId}\n${JSON.stringify(next)}`
    if (key === last.current) return
    last.current = key
    void reportChatAttention(companyId, next)?.catch?.(() => { last.current = '' })
  }
  useIpcEvent<void>(subscribeConsultationStatuses, report, enabled)
  useEventListener(window, 'focus', report, { enabled })
  useEventListener(window, 'blur', report, { enabled })
  useInterval(report, enabled ? 3_000 : null)
}
