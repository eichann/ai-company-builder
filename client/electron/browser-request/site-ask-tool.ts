/**
 * The consultation AI's `browser_site_ask` (client/shared/browser-access.ts): the site a request needs is not one the
 * company registered → a card for the person to ask the admins with. It asks nothing itself: it draws, and answers fixed
 * words. Not behind pc-first.ts: this PC's registration goes with the person's press.
 */
import { z } from 'zod'
import type { AppCardSink } from '../../shared/app-card'
import { BROWSER_ACCESS_WORDS, readAccessAsks } from '../../shared/browser-access'
import type { BrowserAccessAsk } from '../../../shared/types/browser-access-requests'

export const browserSiteAskSchema = z.object({
  sites: z.array(z.object({
    address: z.string().describe('サイトの住所。ユーザーが言ったもの・見せたものだけ（推測しない）。The address the user gave; never guess one.'),
    level: z.enum(['read', 'write']).describe('read＝見るだけ、write＝入力や変更もする。頼まれた仕事に足りる低い方。The lower one that is enough for the task.'),
    purpose: z.string().describe('使う理由を1行で（120文字まで）。管理者が読む。ユーザーの頼みから、何のためかを普段の言葉で。Why, one line for the admin.'),
  })).describe('要るサイト（10件まで、まとめて1回で）。The sites needed, all in one call.'),
})

export interface BrowserSiteAskTool { description: string; execute(args: unknown): Promise<string> }

/** Draws the card, or says why not (features/browser/access.ts `offer`). */
export type BrowserSiteAskOffer = (input: { companyId: string; conversationId: string | null; asks: BrowserAccessAsk[]; onAppCard: AppCardSink }) => Promise<string>

export function createBrowserSiteAskTool(offer: BrowserSiteAskOffer, turn: { companyId: string; conversationId: string | null; onAppCard: AppCardSink }): BrowserSiteAskTool {
  const W = BROWSER_ACCESS_WORDS.ai
  let shown = false
  return {
    description: 'ユーザーに頼まれた仕事に、会社のブラウザ操作にまだ登録されていないサイト（ほかの道具の「頼めるサイト」に無いサイト）が要るとき、「管理者に頼む」カードを相談に出す。住所・見るだけか変えてよいか・使う理由の案を渡す。' +
      '頼むのはユーザー、決めるのは管理者で、あなたはカードを出すだけ。サイトは開かない。住所が分からなければ、先にユーザーに聞く。要るサイトは1回にまとめる。\n' +
      'When the task needs a site the company has not registered (not in the other tools\' lists), show the user a card to ask the administrators with. You only draw the card; the user presses it.',
    async execute(args) {
      if (shown) return W.once
      const asks = readAccessAsks((args as { sites?: unknown } | null)?.sites)
      if (!asks) return W.badInput
      try {
        return await offer({ ...turn, asks, onAppCard: part => { shown = true; turn.onAppCard(part) } })
      } catch {
        return W.noCard
      }
    },
  }
}
