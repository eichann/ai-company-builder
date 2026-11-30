/**
 * 「知らせる案」's press (client/shared/nudge-proposals.ts): the reading of the server's answer to `POST /nudges` and the
 * card's words. Kept apart from the card's kind so that only the card (a lazy chunk) and main load them.
 * Pure: main, the renderer and tests use it.
 */
import { FEATURE_OFF } from '../../shared/core/features'
import { NUDGE_REFUSALS } from '../../shared/types/notifications'
import type { NudgeOutcome } from './nudge-proposals'

/** The server's answer to `POST /nudges` as an outcome (an answer it does not know: an error with its status, never "sent"). */
export function nudgeOutcomeOf(status: number, body: unknown): NudgeOutcome {
  const b = (body && typeof body === 'object' ? body : {}) as { success?: unknown; data?: { sent?: unknown }; code?: unknown }
  if (status === 200 && b.success === true && b.data?.sent === true) return { kind: 'sent' }
  switch (b.code) {
    case NUDGE_REFUSALS.alreadyToday: return { kind: 'alreadyToday' }
    case NUDGE_REFUSALS.notWaiting: return { kind: 'notWaiting' }
    case NUDGE_REFUSALS.cannotRead: return { kind: 'cannotRead' }
    case NUDGE_REFUSALS.notFound: return { kind: 'gone' }
    case FEATURE_OFF.code: return { kind: 'off' }
  }
  // An older server without the route answers 404 with no code.
  return { kind: 'error', text: status === 404 ? NUDGE_PROPOSAL_WORDS.olderServer : `知らせられませんでした（サーバーの応答 ${status}）。` }
}

/** The card's words (the app's, never the AI's). */
export const NUDGE_PROPOSAL_WORDS = {
  heading: (name: string | null) => name ? `${name}さんに知らせる案（AI から）` : '知らせる案（AI から）',
  lead: '押すまで、だれにも届きません。［知らせる］を押すと、相手の ACB に「催促が届きました」と知らせが届きます。届くのは、あなたの名前とやることの件名だけです。',
  record: 'やること',
  person: '知らせる相手',
  personReading: '（読み込み中）',
  personGone: '（この人はいま会社のメンバーにいません）',
  personUnknown: '（この人を確かめられませんでした）',
  once: '同じやることで同じ人に知らせられるのは、1日1回までです。',
  open: 'やることを開く',
  press: '知らせる',
  pressing: '知らせています…',
  decline: 'やめる',
  done: (name: string) => `${name}さんに知らせました。相手の ACB の受け箱に届いています。`,
  declined: '知らせないことにしました（何も届いていません）。',
  alreadyToday: 'この人には、このやることについて今日はもう知らせています。明日になれば、また知らせられます。',
  notWaiting: 'このやることは、いまこの人を待っていないため、知らせていません。やることを開いて、いまの担当を確かめてください。',
  cannotRead: 'この人はこのやることを見られないため、知らせていません。',
  gone: 'このやることが見つかりません（消えたか、見られなくなっています）。何も届いていません。',
  off: 'このやることの種類では、知らせを送らない設定になっています。何も届いていません。',
  olderServer: '会社のサーバーがまだこの知らせに対応していません。何も届いていません。',
} as const

