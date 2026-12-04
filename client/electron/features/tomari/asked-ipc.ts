// 「頼んだこと」 above the inbox (features/tomari/asked.ts, piece T12). Main window only (the inbox is there):
//   tomari:asked(companyId)                              the member's 「頼んだこと」 (null: とまり not shown)
//   tomari:answer(companyId, requestId, words, markId)   ① ［伝える］ on a row: the words to the handed consultation's next turn,
//                                                        with the press's mark (`chat:markOwnWords` in とまり's conversation)
//   tomari:cardAnswered(companyId, cardId)               a settle card in とまり's conversation was pressed or declined
//   tomari:clearAsked(companyId, requestId)              a 済みました row put away (［確認した］, or opened)
//   tomari:askSummary(companyId, groupId, markId)        ［まとめを聞く］ under a group's 「全部終わった」 line (stage 1b), with
//                                                        the press's mark for the app's words in とまり's conversation
//   tomari:handedCards(companyId)                        the cards handed consultations show (stage 2c: mirrorable kinds)
//   tomari:made(companyId, root)                         what each handed consultation made, checked now (stage 2b, I18)
//   tomari:openMade(companyId, root, requestId, itemId, markId)  ［開く］ on one (ids only; main re-reads and re-checks)
//   tomari:finish(companyId, groupId, action, seen, markId)  ［仕上げる］／［ある分で仕上げる］／［やめる］ on a group's finishing
//                                                        (stage 2a): `seen` = the finished members shown, with the press's mark
import type { IpcRegistrar } from '../../ipc/registrar'
import type { OwnWords } from '../../../shared/own-words'
import type { TomariAsked } from './asked'
import type { TomariRelay } from './relay'
import type { TomariAnswerResult, TomariFinishPressResult, TomariSummaryAsk } from '../../../shared/tomari-asked'
import { tomariMadeOpenText, type TomariMadeOpenResult, type TomariMadeShown } from '../../../shared/tomari-made'
import type { TomariMade } from './made'
import type { TomariHandedCards } from '../../../shared/tomari-handed-cards'
import type { TomariHandedCardsView } from './handed-cards'

const str = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
const REFUSED: TomariAnswerResult = { ok: false, reason: 'not-shown' }

export function registerTomariAskedIpc(ipc: IpcRegistrar, deps: {
  asked: Pick<TomariAsked, 'view' | 'cardAnswered' | 'clear' | 'askSummary' | 'pressFinish'>
  relay: Pick<TomariRelay, 'answer'>
  /** The press's mark (own-words.ts `redeem`): used up, and counts only for exactly this company, conversation and text. */
  redeem: (markIds: unknown, target: { companyId: string; conversationId: string; text: string }) => OwnWords | null
  isMainWindow: (senderId: number) => boolean
  /** The cards handed consultations show (stage 2c). Absent: none. */
  handedCards?: Pick<TomariHandedCardsView, 'view'>
  /** What handed consultations made (stage 2b). Absent: none shown. */
  made?: Pick<TomariMade, 'shownFor' | 'open'>
  /** とまり's conversation for the member signed in now (where a press is marked). */
  conversationIdOf?: (companyId: string) => string | null
  shown?: (companyId: string) => Promise<boolean>
}): void {
  const main = (event: { sender: { id: number } }) => deps.isMainWindow(event.sender.id)
  ipc.handle('tomari:asked', (event, companyId) => (main(event) && str(companyId) ? deps.asked.view(companyId) : null))
  ipc.handle('tomari:answer', async (event, companyId, requestId, words, markId) => {
    let used = false
    const redeem = (conversationId: string, text: string) => {
      used = true
      return deps.redeem([markId], { companyId: String(companyId), conversationId, text })
    }
    try {
      if (!main(event) || !str(companyId) || !str(requestId) || typeof words !== 'string' || !str(markId, 100)) return REFUSED
      return await deps.relay.answer({ companyId, requestId, words, redeem })
    } finally {
      // A press refused before its mark was asked still uses it up: it never lingers as the member's words for later.
      if (!used && str(markId, 100)) deps.redeem([markId], { companyId: '', conversationId: '', text: '' })
    }
  })
  ipc.handle('tomari:cardAnswered', (event, companyId, cardId) => main(event) && str(companyId) && str(cardId) ? deps.asked.cardAnswered(companyId, cardId) : false)
  ipc.handle('tomari:askSummary', async (event, companyId, groupId, markId): Promise<TomariSummaryAsk> => {
    let used = false
    const redeem = (conversationId: string, text: string) => {
      used = true
      return deps.redeem([markId], { companyId: String(companyId), conversationId, text })
    }
    try {
      if (!main(event) || !str(companyId) || !str(groupId) || !str(markId, 100)) return { ok: false, reason: 'not-shown' }
      return await deps.asked.askSummary(companyId, groupId, redeem)
    } finally {
      // Refused before its mark was asked: used up all the same (it never lingers as the member's press).
      if (!used && str(markId, 100)) deps.redeem([markId], { companyId: '', conversationId: '', text: '' })
    }
  })
  // The cards handed consultations show (stage 2c): mirrorable kinds as reply parts, the rest counted.
  ipc.handle('tomari:handedCards', async (event, companyId): Promise<Record<string, TomariHandedCards>> =>
    main(event) && str(companyId) && deps.handedCards ? deps.handedCards.view(companyId) : {})
  // What handed consultations made (stage 2b): ids and company paths main checked now (I18), for the folder on screen.
  ipc.handle('tomari:made', async (event, companyId, root): Promise<Record<string, TomariMadeShown>> => {
    if (!main(event) || !str(companyId) || !str(root, 4096) || !deps.made || !(await deps.shown?.(companyId).catch(() => false))) return {}
    return deps.made.shownFor(companyId, root)
  })
  // ［開く］ on one: ids only (main reads the record again), with the press's mark — never a path from the screen.
  ipc.handle('tomari:openMade', async (event, companyId, root, requestId, itemId, markId): Promise<TomariMadeOpenResult> => {
    let used = false
    try {
      if (!main(event) || !str(companyId) || !str(root, 4096) || !str(requestId) || !str(itemId) || !str(markId, 100) || !deps.made) return { ok: false, reason: 'not-shown' }
      const conversationId = deps.conversationIdOf?.(companyId)
      used = true
      if (!conversationId || !deps.redeem([markId], { companyId, conversationId, text: tomariMadeOpenText(requestId, itemId) })) return { ok: false, reason: 'not-shown' }
      return await deps.made.open(companyId, root, requestId, itemId)
    } finally {
      if (!used && str(markId, 100)) deps.redeem([markId], { companyId: '', conversationId: '', text: '' })
    }
  })
  ipc.handle('tomari:finish', async (event, companyId, groupId, action, seen, markId): Promise<TomariFinishPressResult> => {
    let used = false
    const redeem = (conversationId: string, text: string) => {
      used = true
      return deps.redeem([markId], { companyId: String(companyId), conversationId, text })
    }
    try {
      if (!main(event) || !str(companyId) || !str(groupId) || (action !== 'start' && action !== 'cancel') || !str(markId, 100)
        || !Array.isArray(seen) || seen.length > 32 || !seen.every(id => str(id))) return { ok: false, reason: 'not-shown' }
      return await deps.asked.pressFinish(companyId, groupId, action, seen as string[], redeem)
    } finally {
      if (!used && str(markId, 100)) deps.redeem([markId], { companyId: '', conversationId: '', text: '' })
    }
  })
  ipc.handle('tomari:clearAsked', (event, companyId, requestId) => main(event) && str(companyId) && str(requestId) ? deps.asked.clear(companyId, requestId) : false)
}
