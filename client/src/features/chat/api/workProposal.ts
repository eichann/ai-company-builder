// 「任せる案」's press (client/shared/work-proposals.ts), apart from api.ts so it loads only with the card (the card is lazy:
// scripts/check-bundle-size.mjs). The work is made with the member's own session in main (`works:create`).
import type { ElectronPort } from '../../../shared/ipc/electron-api'
import { workInputOfCard, WORKS_NOT_READ_TEXT, WORKS_OFFLINE_TEXT, type WorkAct, type WorkBrief, type WorkCreateResult, type WorkProposalCardRef, type WorkStartResult, type WorkWithdrawResult } from '../../../../shared/work-proposals'
import type { WorkRunPlace } from '../../../../../shared/core/works'

export type WorkProposalPort = ElectronPort<'createWork' | 'getWorkStart' | 'actOnWork' | 'withdrawWork'>

/** ［任せる］: the card as shown with the place it said; never thrown (an unreachable main is said as offline). */
export async function pressWorkProposal(card: WorkProposalCardRef, place: WorkRunPlace, port: WorkProposalPort = window.electronAPI): Promise<WorkCreateResult> {
  try {
    return await port.createWork(card.companyId, workInputOfCard(card, place))
  } catch {
    return { success: false, offline: true, code: null, error: WORKS_OFFLINE_TEXT }
  }
}

/** What the card may offer now, and the work it already made; never thrown. */
export async function readWorkStart(card: WorkProposalCardRef, port: WorkProposalPort = window.electronAPI): Promise<WorkStartResult> {
  try {
    return await port.getWorkStart(card.companyId, card.kind, card.id)
  } catch {
    return { success: false, error: WORKS_NOT_READ_TEXT }
  }
}

/** ［止める］ / ［クラウドで始める］ on the work the card made; never thrown. */
export async function actOnWork(card: WorkProposalCardRef, work: WorkBrief, act: WorkAct, port: WorkProposalPort = window.electronAPI): Promise<WorkCreateResult> {
  try {
    return await port.actOnWork(card.companyId, work.id, act, work.version)
  } catch {
    return { success: false, offline: true, code: null, error: WORKS_NOT_READ_TEXT }
  }
}

/** ［やめる］ after a press whose answer never came; never thrown. */
export async function withdrawWorkProposal(card: WorkProposalCardRef, port: WorkProposalPort = window.electronAPI): Promise<WorkWithdrawResult> {
  try {
    return await port.withdrawWork(card.companyId, workInputOfCard(card))
  } catch {
    return { success: false }
  }
}
