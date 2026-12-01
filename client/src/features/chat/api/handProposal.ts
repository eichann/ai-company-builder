// 「渡す案」's press (client/shared/hand-proposals.ts), apart from api.ts so it loads only with the card (the card is lazy:
// scripts/check-bundle-size.mjs). Every read and the action are the member's own, with their session in main.
import type { ElectronPort } from '../../../shared/ipc/electron-api'
import type { HandProposalCardRef } from '../../../../shared/hand-proposals'
import { topicRecordTitle } from '../../../../shared/consultation-topics'

export type HandProposalPort = ElectronPort<'getConsultationTopics' | 'getTaskList' | 'actOnTask'>

export type HandProposalOutcome =
  | { kind: 'done' } | { kind: 'changed' } | { kind: 'gone' } | { kind: 'self' } | { kind: 'note-needed' }
  | { kind: 'error'; text: string }

const OFFLINE_TEXT = 'サーバーにつながりませんでした。もう一度お試しください。'

/** The record's title as the member reads it now (a plain read): null = not readable (gone), undefined = not known. */
export async function readHandRecordTitle(companyId: string, recordId: string, port: Pick<HandProposalPort, 'getConsultationTopics'> = window.electronAPI): Promise<string | null | undefined> {
  let r
  try { r = await port.getConsultationTopics(companyId, [recordId]) } catch { return undefined }
  if (!r.success) return undefined
  const t = r.topics[recordId]
  return t === null ? null : t === undefined ? undefined : topicRecordTitle(t) ?? ''
}

/**
 * ［渡す］: the record read again as a plain read (`recordViews:topics`, never the card read's 「開いた」 signal) — another
 * version, or gone, does nothing —, the member themself refused as the person, then the app's `tasks:act` at exactly the
 * card's version with the card's person and the note as shown. The server decides who may, as for the record's own buttons;
 * a version changed in between answers `VERSION_CONFLICT`, read as changed. The AI has no path to it.
 */
export async function pressHandProposal(card: HandProposalCardRef, note: string | null, port: HandProposalPort = window.electronAPI): Promise<HandProposalOutcome> {
  if (card.noteRequired && !note?.trim()) return { kind: 'note-needed' }
  let now
  try { now = await port.getConsultationTopics(card.companyId, [card.recordId]) } catch { now = null }
  if (!now || !now.success) return { kind: 'error', text: now && !now.success ? now.error : OFFLINE_TEXT }
  const topic = now.topics[card.recordId]
  if (topic === undefined) return { kind: 'error', text: OFFLINE_TEXT }
  if (topic === null) return { kind: 'gone' }
  if ((topic.own ?? topic.bundle)?.version !== card.version) return { kind: 'changed' }
  let list
  try { list = await port.getTaskList(card.companyId, { fresh: true }) } catch { list = null }
  if (!list || !list.success) return { kind: 'error', text: list && !list.success ? list.error : OFFLINE_TEXT }
  if (list.data.me === card.person) return { kind: 'self' }
  let r
  try {
    r = await port.actOnTask(card.companyId, card.recordId, {
      action: card.action, expectedVersion: card.version, args: { [card.arg]: card.person },
      ...(note?.trim() ? { note: note.trim() } : {}),
    })
  } catch { r = null }
  if (!r) return { kind: 'error', text: OFFLINE_TEXT }
  if (r.success) return { kind: 'done' }
  return r.code === 'VERSION_CONFLICT' ? { kind: 'changed' } : { kind: 'error', text: r.error }
}
