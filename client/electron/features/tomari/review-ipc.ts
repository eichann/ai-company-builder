// ③ The choice after ［レビュー完了］ (features/tomari/review.ts, piece T13). Main window only (the editor is there):
//   tomari:reviewTarget(companyId, document)                 where 「AI に直してもらう」 would go (null: とまり not shown —
//                                                            the review stays as it is today, no choice)
//   tomari:reviewHandOff(companyId, document, words, markId) the press: exactly these words, with the press's mark
//                                                            (`chat:markOwnWords` in とまり's conversation)
import type { IpcRegistrar } from '../../ipc/registrar'
import type { OwnWords } from '../../../shared/own-words'
import type { TomariReviewResult } from '../../../shared/tomari-review'
import type { TomariReview } from './review'

const str = (v: unknown, max = 1000): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
const REFUSED: TomariReviewResult = { ok: false, reason: 'not-shown' }

export function registerTomariReviewIpc(ipc: IpcRegistrar, deps: {
  review: Pick<TomariReview, 'target' | 'handOff'>
  /** The press's mark (own-words.ts `redeem`): used up, and counts only for exactly this company, conversation and text. */
  redeem: (markIds: unknown, target: { companyId: string; conversationId: string; text: string }) => OwnWords | null
  isMainWindow: (senderId: number) => boolean
}): void {
  const main = (event: { sender: { id: number } }) => deps.isMainWindow(event.sender.id)
  ipc.handle('tomari:reviewTarget', (event, companyId, document) =>
    (main(event) && str(companyId, 200) && str(document) ? deps.review.target(companyId, document) : null))
  ipc.handle('tomari:reviewHandOff', async (event, companyId, document, words, markId) => {
    let used = false
    const redeem = (conversationId: string, text: string) => {
      used = true
      return deps.redeem([markId], { companyId: String(companyId), conversationId, text })
    }
    try {
      if (!main(event) || !str(companyId, 200) || !str(document) || typeof words !== 'string' || !str(markId, 100)) return REFUSED
      return await deps.review.handOff({ companyId, document, words, redeem })
    } finally {
      // A press refused before its mark was asked still uses it up: it never lingers as the member's words for later.
      if (!used && str(markId, 100)) deps.redeem([markId], { companyId: '', conversationId: '', text: '' })
    }
  })
}
