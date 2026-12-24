import { useEffect, useState } from 'react'
import type { UIMessage } from 'ai'
import type { AgentInteraction } from '../../../../shared/agent-interaction'
import { deriveConsultationStatus, holdsWaitingCard, runningSubagentId, type WaitingCard } from '../consultationStatus'
import { useAgentProgress } from '../agentStatusStore'
import { clearConsultationStatus, publishConsultationStatus } from '../consultationStatusStore'
import { registerConsultationHold } from '../automaticConsultationsStore'
import type { ConsultationHold } from '../aiTurns'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'

const NO_CARDS: readonly WaitingCard[] = []

/**
 * Publishes this tab's status for the 「AIへの相談」 list. A turn that ends
 * while the member looks at another conversation is 「結果が届いています」
 * (unseen); it stays so while the member reads it and becomes done once they
 * move on to another conversation. It also lets an automatic run's end, or its
 * record's end, read what the tab holds before closing it (`readHold`).
 */
export function useConsultationStatus({ tabId, conversationId, isShown, status, approval, interaction, messages, waitingCards = NO_CARDS, rootPath, readHold }: {
  tabId: string
  /** The conversation the tab holds now (null: none saved yet). */
  conversationId?: string | null
  isShown: boolean
  status: string
  approval?: { toolName: string; toolInput?: Record<string, unknown> }
  interaction?: AgentInteraction
  messages: UIMessage[]
  /** The app's cards that wait for the member's press now, whichever conversation holds them. */
  waitingCards?: readonly WaitingCard[]
  rootPath?: string
  /** What the tab holds now (draft, attachments, a running turn, the member's own messages). */
  readHold?: () => ConsultationHold
}) {
  const hold = useLatestRef(readHold)
  const running = status === 'submitted' || status === 'streaming'
  const [unseen, setUnseen] = useState(false)
  // Compared with the previous render while rendering (no effect): a turn that
  // ends while the tab is not shown is unseen; leaving the tab clears it.
  const [previous, setPrevious] = useState({ running, isShown })
  if (previous.running !== running || previous.isShown !== isShown) {
    setPrevious({ running, isShown })
    let next = unseen
    if (running !== previous.running) next = running ? false : (!isShown || next)
    if (previous.isShown && !isShown) next = false
    if (next !== unseen) setUnseen(next)
  }

  const lastMessage = messages[messages.length - 1]
  const progressLine = useAgentProgress(runningSubagentId(lastMessage) ?? '')
  const derived = deriveConsultationStatus({ status, approval, interaction, cardWaits: holdsWaitingCard(messages, waitingCards), lastMessage, progressLine, unseen, rootPath })
  const { state, kind, line } = derived
  useEffect(() => {
    publishConsultationStatus(tabId, { state, kind, line }, conversationId)
  }, [tabId, state, kind, line, conversationId])
  // The list forgets the tab when it closes.
  useEffect(() => {
    const unregister = registerConsultationHold(tabId, () => hold.current?.() ?? { ready: false, conversationId: null, draft: '', unsent: 0, busy: true, userMessageIds: [], shown: false })
    return () => { clearConsultationStatus(tabId); unregister() }
  }, [tabId, hold])
}
