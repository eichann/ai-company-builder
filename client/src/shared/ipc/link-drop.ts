// ACB foundation: 「落とすと、つながります」 on a record — the tasks feature (card, list rows) and the
// records feature (record card, 案件) both take drops, so the port is shared. Small ports over the
// IPC contract; every function takes its port last, defaulting to window.electronAPI.
import type { DroppedThing } from '../../../shared/link-drop'
import type { ChatMetadataPatch } from '../../../shared/chat-history'
import type { ElectronPort } from './electron-api'

/** Linking what was dropped (the server decides), and 取り消す right after. */
export type LinkDrops = ElectronPort<'dropLinkOnRecord' | 'undoTaskAction'>
/**
 * A consultation dropped on a record becomes a consultation about it, or is linked to it as well (this PC's history only;
 * `useLinkDrop`); the summaries say whether it links that record already.
 */
export type ConsultationTopics = ElectronPort<'patchChatSession' | 'getChatSessionSummaries'>

export function dropLinkOnRecord(companyId: string, targetId: string, dropped: DroppedThing, link?: string, port: LinkDrops = window.electronAPI) {
  return port.dropLinkOnRecord(companyId, targetId, dropped, link)
}

export function undoDropLink(companyId: string, recordId: string, version: number, port: LinkDrops = window.electronAPI) {
  return port.undoTaskAction(companyId, recordId, version, version)
}

/** A change of the consultation's topic or links (`ifTopicRecordId`: only while its topic is still that). */
export function patchConsultation(companyId: string, sessionId: string, changes: ChatMetadataPatch, port: ConsultationTopics = window.electronAPI) {
  return port.patchChatSession(companyId, sessionId, changes)
}

/**
 * The stored consultation's topic now and whether it links `recordId` by a link besides the topic (null: not found, or the
 * history could not be read — the caller goes by what the drag carried).
 */
export async function consultationLinkState(companyId: string, sessionId: string, recordId: string, port: ConsultationTopics = window.electronAPI): Promise<{ topic: string | null; linked: boolean } | null> {
  const summaries = await Promise.resolve().then(() => port.getChatSessionSummaries(companyId)).catch(() => null)
  const session = summaries?.find(s => s.id === sessionId)
  if (!session) return null
  return { topic: session.topicRecordId ?? null, linked: !!session.links?.some(link => link.kind === 'record' && link.id === recordId && !link.main) }
}
