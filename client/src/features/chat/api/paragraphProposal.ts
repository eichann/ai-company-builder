// 「段落の書き換え案」's presses (client/shared/paragraph-proposals.ts), apart from api.ts so it loads only with the card (the card
// is lazy). The card's id alone goes to main, which holds what the card stands for and does the rewrite.
import type { ElectronPort } from '../../../shared/ipc/electron-api'
import type { ParagraphRewriteOutcome } from '../../../../shared/paragraph-proposals'

export type ParagraphRewritePort = ElectronPort<'rewriteParagraph' | 'undoParagraph'>

export function pressParagraphProposal(companyId: string, cardId: string, undo: boolean, port: ParagraphRewritePort = window.electronAPI): Promise<ParagraphRewriteOutcome> {
  return undo ? port.undoParagraph(companyId, cardId) : port.rewriteParagraph(companyId, cardId)
}
