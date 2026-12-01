/**
 * 「人に見てもらう…」 after a review (とまり design N19, piece U5): the words and the place rule of the member's own 「頼む案」
 * carrying the document (`AskProposalCardRef.material`, client/shared/ask-proposals.ts). Kept apart from the card kind so
 * the renderer loads them only with the card (scripts/check-bundle-size.mjs). Pure.
 */
import type { AskPlace } from './ask-proposals'

/** The card's extra lines when it carries a document (the 「頼む案」 card draws them). */
export const ASK_MATERIAL_WORDS = {
  material: '資料',
  cannotOpen: 'この人はいま、この資料を開けません。何も作っていません。',
  notLinkable: 'この資料は、やることにつなげられない場所にあります。何も作っていません。',
} as const

/** The review box's step. */
export const SHOW_TO_PERSON_WORDS = {
  heading: '見てもらう案',
  lead: '押すまで、だれにも届きません。［頼む］で、資料をつないだやることがあなたの操作として作られ、相手に届きます。',
  choose: 'だれに見てもらいますか？ この資料を開ける人だけを出しています。',
  reading: '開ける人を確かめています…',
  nobody: 'この資料を開けるほかの人がいません。',
  notLinkable: 'この資料は、やることにつなげられない場所（非公開のフォルダなど）にあります。資料を開ける人に、直接知らせてください。',
  failed: '開ける人を確かめられませんでした。少し待ってから、もう一度押してください。',
  title: (name: string) => `「${name}」を見る`.slice(0, 200),
  back: '戻る',
} as const

/** Where a 「人に見てもらう」 やること is seen: the document's department, or the whole company for a file at the top. */
export function showPlaceOf(document: string): AskPlace {
  const parts = document.split('/')
  return parts.length > 1 && parts[0] ? { folder: parts[0] } : { wholeCompany: true }
}
