/**
 * What 「手順ができました」 says about the 送らない試し of its draft (design 「送らない試しと何サイトもまたぐ」 12-23 §2): built by
 * the app from the server's result for exactly the card's draft version — never the AI's words, never a value. The outcome's
 * own sentence is the one 事前テスト already says (`workTrialHeadline`: one vocabulary for both); this adds what only a draft
 * needs: no result yet, a draft changed since its trial, the person-confirm headings, what a trial never tries, and that a
 * request sent anyway carries the result to the admin (owner decision 12-23: the button stays).
 *
 * Pure: main, the renderer and tests use it.
 */
import { browserDraftTrialFits, type BrowserDraftTrialResult } from '../../../shared/core/browser-trial'
import { workTrialHeadline, workTrialNext, type WorkTrialNextKind } from '../browser-frame-writes'

export const DRAFT_TRIAL_WORDS = {
  /** The section's label on 「手順ができました」. */
  title: '送らない試し',
  none: 'まだ送らない試しをしていません。',
  changed: '手順を直したあとは、まだ試していません。',
  /** A write the person presses in ACB, with the headings its card will show (labels the Skill declares, never a value). */
  personChecks: (headings: readonly string[]) => `本番では、送る前にあなたが中身を確かめます（${headings.join('・')}）。`,
  /** What a trial never tries: said with every result, so a green one is never read as more than it is. */
  untried: 'まだ確かめていない所：送ったあとの画面と、2つ目からの書き込み。',
  /** A result that is not green: the button stays, and the admin sees the result with the request. */
  sentAnyway: '会社で使えるように頼むと、この試しの結果も管理者に伝わります。',
  /** The press that hands the reason to the AI in this consultation (the member's own message, sent by the app). */
  fixPress: 'AI に直してもらう',
  retryPress: 'AI にもう一度試してもらう',
  /** What the press sends: fixed words and the result's own sentence (never a value). */
  fixAsk: (headline: string) => `送らない試しが止まりました。${headline}手順の下書きを直して、もう一度送らない試しをしてください。`,
  retryAsk: '送らない試しを、もう一度してください。',
  /** Where the card has no way to send (outside a consultation): the same ask, said to the member. */
  askHere: 'この相談で、AI に「手順を直して、もう一度試して」と頼んでください。',
} as const
const W = DRAFT_TRIAL_WORDS

/** How the card marks the section: passed, passed with something to know, not passed, or nothing to say yet. */
export type DraftTrialTone = 'ok' | 'note' | 'stop' | 'none'

export interface DraftTrialSection {
  tone: DraftTrialTone
  lines: string[]
  /** What to do next when it did not pass (null: it passed, or nothing to say yet). */
  next: { kind: WorkTrialNextKind; text: string } | null
}

/**
 * The card's section for the draft at `now` from the latest result the server answered for this draft (null: none). A
 * result for another version says only that the draft changed since (never its old outcome).
 */
export function draftTrialSection(latest: Pick<BrowserDraftTrialResult, 'draftId' | 'draftVersion' | 'outcome' | 'code' | 'card'> | null, now: { draftId: string; draftVersion: string }): DraftTrialSection {
  if (latest === null || latest.draftId !== now.draftId) return { tone: 'none', lines: [W.none], next: null }
  if (!browserDraftTrialFits(latest, now)) return { tone: 'none', lines: [W.changed], next: null }
  const lines = [workTrialHeadline(latest)]
  const headings = latest.card ?? []
  const passed = latest.outcome === 'would_permit' || latest.outcome === 'would_ask'
  if (passed && headings.length > 0) lines.push(W.personChecks(headings))
  lines.push(W.untried)
  if (!passed) lines.push(W.sentAnyway)
  return { tone: !passed ? 'stop' : latest.outcome === 'would_ask' || headings.length > 0 ? 'note' : 'ok', lines, next: workTrialNext(latest) }
}
