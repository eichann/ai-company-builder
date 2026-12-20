// 「任せる案」's press (client/shared/work-proposals.ts), apart from api.ts so it loads only with the card (the card is lazy:
// scripts/check-bundle-size.mjs). The work is made with the member's own session in main (`works:create`).
import type { ElectronPort } from '../../../shared/ipc/electron-api'
import { workInputOfCard, WORKS_OFFLINE_TEXT, type WorkCreateResult, type WorkProposalCardRef } from '../../../../shared/work-proposals'
import type { WorkRunPlace } from '../../../../../shared/core/works'

export type WorkProposalPort = ElectronPort<'createWork'>

/** ［任せる］: the card as shown with the place chosen; never thrown (an unreachable main is said as offline). */
export async function pressWorkProposal(card: WorkProposalCardRef, place: WorkRunPlace, port: WorkProposalPort = window.electronAPI): Promise<WorkCreateResult> {
  try {
    return await port.createWork(card.companyId, workInputOfCard(card, place))
  } catch {
    return { success: false, offline: true, code: null, error: WORKS_OFFLINE_TEXT }
  }
}
