import { useSyncExternalStore } from 'react'
import { sameStatus, type ConsultationStatus } from './consultationStatus'
import type { ChatAttentionReport } from '../../../shared/chat-attention'

// Each open tab's status for the 「AIへの相談」 list (lib/consultationStatus.ts),
// keyed by tab id. A tab publishes only when its derived status changes, so a
// streaming reply does not re-render the list per chunk.

type Listener = () => void
const listeners = new Set<Listener>()
let statuses: ReadonlyMap<string, ConsultationStatus> = new Map()
/** The conversation each tab holds now (tab id → conversation id), for readers that know a consultation by its id. */
let conversations: ReadonlyMap<string, string> = new Map()

function subscribe(listener: Listener) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function replace(next: ReadonlyMap<string, ConsultationStatus>, nextConversations: ReadonlyMap<string, string> = conversations) {
  statuses = next
  conversations = nextConversations
  for (const listener of listeners) listener()
}

/** `conversationId`: the conversation the tab holds now (absent: not known yet). */
export function publishConsultationStatus(tabId: string, status: ConsultationStatus, conversationId?: string | null) {
  const current = statuses.get(tabId)
  const sameConversation = (conversations.get(tabId) ?? null) === (conversationId ?? null)
  if (current && sameStatus(current, status) && sameConversation) return
  const nextConversations = sameConversation ? conversations : new Map(conversations)
  if (!sameConversation) {
    const m = nextConversations as Map<string, string>
    if (conversationId) m.set(tabId, conversationId); else m.delete(tabId)
  }
  // A new map either way: readers of either list take the change.
  replace(new Map(statuses).set(tabId, status), nextConversations)
}

export function clearConsultationStatus(tabId: string) {
  if (!statuses.has(tabId) && !conversations.has(tabId)) return
  const next = new Map(statuses)
  next.delete(tabId)
  const nextConversations = new Map(conversations)
  nextConversations.delete(tabId)
  replace(next, nextConversations)
}

/** One tab's status now (outside React: an action that depends on it). */
export function consultationStatusOf(tabId: string): ConsultationStatus | undefined {
  return statuses.get(tabId)
}

/** Whether any open tab's status passes `test` now (outside React: the company switch asks before stopping an AI). */
export function someConsultationStatus(test: (status: ConsultationStatus) => boolean): boolean {
  for (const status of statuses.values()) if (test(status)) return true
  return false
}

/** Told after any tab's status changed (outside React: a consultation that closes itself once its work is done). */
export function subscribeConsultationStatuses(listener: () => void): () => void {
  return subscribe(listener)
}

export function useConsultationStatuses(): ReadonlyMap<string, ConsultationStatus> {
  return useSyncExternalStore(subscribe, () => statuses)
}

/**
 * The status of the open tab holding this conversation (outside React: a reader that knows a consultation by its id —
 * the app hands it, with `subscribeConsultationStatuses`, to とまり's 「頼んだこと」). Not one shown in a window of its own.
 */
export function consultationStatusOfConversation(conversationId: string): ConsultationStatus | undefined {
  for (const [tabId, id] of conversations) if (id === conversationId) return statuses.get(tabId)
  return undefined
}

/**
 * What the Mac notification and the badge count (client/shared/chat-attention.ts): each open tab's consultation that
 * waits for the member (an approval, a question, a 「確認をお願いします」, a failure) or whose reply came while the member
 * looked elsewhere — conversation ids only.
 */
export function chatAttentionItems(): ChatAttentionReport['items'] {
  const items: ChatAttentionReport['items'] = []
  for (const [tabId, status] of statuses) {
    const conversationId = conversations.get(tabId)
    if (!conversationId) continue
    if (status.state === 'needs-you' || status.state === 'failed') items.push({ conversationId, kind: 'waits' })
    else if (status.state === 'unseen') items.push({ conversationId, kind: 'done' })
  }
  return items
}
