// とまり's conversation and memory in the main process (features/tomari/conversation-ipc.ts, piece T10): small ports,
// each function taking its port last (default window.electronAPI). Kept in とまり's own file on this PC, never in the
// chat history; records are by id, and their titles are read again with the member's permission when shown.
import type { ElectronPort } from '../../shared/ipc/electron-api'
import type { ChatSaveReceipt, ChatSession } from '../../../shared/chat-history'
import type { TomariOpenResult, TomariScreenView } from '../../../shared/tomari-screen'
import type { ConsultationTopic } from '../../../shared/consultation-topics'
import type { TomariCallKey } from '../../../shared/tomari-settings'

export type TomariReads = ElectronPort<'openTomari' | 'getTomariSession' | 'getTomariView' | 'onTomariChanged' | 'getConsultationTopics'>
export type TomariWrites = ElectronPort<'saveTomariSession' | 'flushTomariSession' | 'setTomariMemoLine' | 'forgetTomariMemoLine' | 'forgetAllTomari' | 'continueTomari'>

/** とまり's conversation id for this member in this company, or not offered (main's one gate: stage 1, the owner with 気づき on). */
export async function openTomari(companyId: string, reads: TomariReads = window.electronAPI): Promise<TomariOpenResult> {
  try { return (await reads.openTomari(companyId)) ?? { offered: false, reason: 'no-answer' } } catch { return { offered: false, reason: 'unreachable' } }
}

export const getTomariSession = (companyId: string, conversationId: string, reads: TomariReads = window.electronAPI): Promise<ChatSession | null> =>
  reads.getTomariSession(companyId, conversationId)

export const saveTomariSession = (companyId: string, session: ChatSession, writes: TomariWrites = window.electronAPI): Promise<ChatSaveReceipt> =>
  writes.saveTomariSession(companyId, session)

/** The synchronous save on unload (as the chat history's flush). */
export const flushTomariSession = (companyId: string, session: ChatSession, writes: TomariWrites = window.electronAPI): ChatSaveReceipt =>
  writes.flushTomariSession(companyId, session)

export async function getTomariView(companyId: string, reads: TomariReads = window.electronAPI): Promise<TomariScreenView | null> {
  try { return (await reads.getTomariView(companyId)) ?? null } catch { return null }
}

/** `listener` hears when this company's とまり changed outside the screen. Unsubscribing stops it. */
export function subscribeTomari(companyId: string, listener: () => void, reads: TomariReads = window.electronAPI): () => void {
  let active = true
  const stop = reads.onTomariChanged(change => { if (active && change.companyId === companyId) listener() })
  return () => { active = false; stop?.() }
}

/** The memo's records as the member may read them now (null: not readable any more; never a title kept by とまり). */
export async function readMemoRecords(companyId: string, recordIds: string[], reads: TomariReads = window.electronAPI): Promise<Record<string, ConsultationTopic | null> | null> {
  if (!recordIds.length) return {}
  try {
    const answer = await reads.getConsultationTopics(companyId, recordIds)
    return answer?.success ? answer.topics : null
  } catch { return null }
}

const refused = async <T>(run: () => Promise<T | null>): Promise<T | null> => { try { return await run() } catch { return null } }

export const setTomariMemoLine = (companyId: string, lineId: string, text: string, writes: TomariWrites = window.electronAPI) =>
  refused(() => writes.setTomariMemoLine(companyId, lineId, text))

export const forgetTomariMemoLine = (companyId: string, lineId: string, writes: TomariWrites = window.electronAPI) =>
  refused(() => writes.forgetTomariMemoLine(companyId, lineId))

export const forgetAllTomari = (companyId: string, conversationId: string, writes: TomariWrites = window.electronAPI) =>
  refused(() => writes.forgetAllTomari(companyId, conversationId))

/** Reading the member's key that calls とまり (T14 keeps it in main per account). */
export type TomariKeyReads = ElectronPort<'getTomariSettings'>

/** The member's chosen call key; null = none chosen (the platform's default) or not readable now. */
export async function readTomariCallKey(reads: TomariKeyReads = window.electronAPI): Promise<TomariCallKey | null> {
  try { return (await reads.getTomariSettings())?.settings.callKey ?? null } catch { return null }
}

export async function continueTomari(companyId: string, conversationId: string, writes: TomariWrites = window.electronAPI): Promise<boolean> {
  try { return await writes.continueTomari(companyId, conversationId) } catch { return false }
}
