// 「頼む案」's press, apart from api.ts so it loads only with the card (the card is lazy: scripts/check-bundle-size.mjs).
import type { ElectronPort } from '../../../shared/ipc/electron-api'
import { askedAlready, type AskProposalCardRef } from '../../../../shared/ask-proposals'

/**
 * 「頼む案」 (ask-proposals.ts): ［頼む］ is the member's own press — every read and the create with their session in main.
 * First the record it was proposed from, read again (still the version the AI read?), then whether the member asked an
 * open やること of this title already (the task list, read fresh: pressed before, or the card shown again after a restart),
 * then the app's `tasks:create`, as the
 * task list's 「頼む」. Anything not as expected creates nothing. The AI has no path to it.
 */
export type AskProposalPort = ElectronPort<'getConsultationTopics' | 'getTaskList' | 'createTask' | 'canMembersOpen'>

export type AskProposalOutcome =
  | { kind: 'done'; recordId: string } | { kind: 'already'; recordId: string } | { kind: 'changed' } | { kind: 'gone' } | { kind: 'self' }
  | { kind: 'cannot-open' } | { kind: 'not-linkable' }
  | { kind: 'error'; text: string }

const OFFLINE_TEXT = 'サーバーにつながりませんでした。もう一度お試しください。'

export async function pressAskProposal(card: AskProposalCardRef, title: string, port: AskProposalPort = window.electronAPI): Promise<AskProposalOutcome> {
  if (card.basis) {
    // A plain read (never the card read's 「開いた」 signal): a version not answered is not the card's.
    let now
    try { now = await port.getConsultationTopics(card.companyId, [card.basis.recordId]) } catch { now = null }
    if (!now || !now.success) return { kind: 'error', text: now && !now.success ? now.error : OFFLINE_TEXT }
    const topic = now.topics[card.basis.recordId]
    if (topic === undefined) return { kind: 'error', text: OFFLINE_TEXT }
    if (topic === null) return { kind: 'gone' }
    if ((topic.own ?? topic.bundle)?.version !== card.basis.version) return { kind: 'changed' }
  }
  let list
  try { list = await port.getTaskList(card.companyId, { fresh: true }) } catch { list = null }
  if (!list || !list.success) return { kind: 'error', text: list && !list.success ? list.error : OFFLINE_TEXT }
  if (!list.data.available) return { kind: 'error', text: 'この会社では、やることの一覧を使っていません。' }
  // The member themself: no one to ask (`tasks:create` would make their own やること, not what the card says).
  if (list.data.me === card.assignee) return { kind: 'self' }
  const made = askedAlready(title, list.data.items)
  if (made) return { kind: 'already', recordId: made }
  // 「人に見てもらう」 (U5): the person must still be able to open the document, and a やること must be able to link it —
  // asked again now (the server's answer, never the card's), so a change since the card was drawn creates nothing.
  const material = card.material ?? null // only the member's own 「人に見てもらう」 card has one (in memory)
  if (material !== null) {
    let open
    try { open = await port.canMembersOpen(card.companyId, material, [card.assignee]) } catch { open = null }
    if (!open || !open.success) return { kind: 'error', text: open && !open.success ? open.error : OFFLINE_TEXT }
    if (!open.canOpen.includes(card.assignee)) return { kind: 'cannot-open' }
    if (!open.linkable) return { kind: 'not-linkable' }
  }
  const place = card.place
  let r
  try {
    r = await port.createTask(card.companyId, {
      title, assignee: card.assignee, due: card.due,
      ...('folder' in place ? { folder: place.folder } : 'bundleId' in place ? { bundleId: place.bundleId } : {}),
      ...(material !== null ? { files: [material] } : {}),
    })
  } catch { r = null }
  if (!r) return { kind: 'error', text: OFFLINE_TEXT }
  return r.success ? { kind: 'done', recordId: r.recordId } : { kind: 'error', text: r.error }
}
