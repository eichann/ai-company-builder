/**
 * A table's words beside the words a site's field offers (「初級」 and 「初級講座」): which of them mean the same is the AI's
 * judgment alone, asked once a column, of an AI without tools. It answers with numbers of what it was shown, so a choice the
 * page does not offer cannot come out of it; what the site is sent for it is read off the page by the app
 * (browser-choices.ts). The member sees every pair on the first row's card before anything leaves.
 *
 * Pure. Removing the feature: this file, electron/features/browser/choice-match.ts and `chosen` of the list; such a row is
 * then left out with what can be chosen.
 */
import { outsideValue, type OutsideValue } from '../../shared/core/outside-text'
import { OPERATOR_OUTSIDE_LINE } from './browser-browse'

/** More choices than this are not shown to it: the rows are then left out. */
export const CHOICE_MATCH_LIMITS = Object.freeze({ ms: 60_000, choices: 500 })

export interface ChoiceMatch { request: string; field: string; words: readonly string[]; choices: readonly string[] }

export const BROWSER_CHOICE_MATCH_PROMPT = [
  'あなたは、表の言葉を、サイトの選ぶ欄の候補に合わせる係。JSON を1つ受け取り、次の1つの JSON だけを返す。',
  '{"choices":[<choices の番号か null>, …]}',
  'words の1つずつについて、同じ物を指す choices の番号（1から）を、words と同じ順に同じ数だけ返す。',
  '書き方や略し方が違うだけで、同じ物だと言い切れる時だけ番号を返す。',
  '次の時は null にする。同じ物が choices に無い。当てはまりそうな候補が2つ以上あり、request（本人の頼み）からも1つに決まらない。広さ・段・日・場所・数などが違う。',
  '近いだけの候補を選ばない。違う物が入るより、null のほうがよい。null にした言葉は、本人に聞く。',
  OPERATOR_OUTSIDE_LINE,
].join('\n')

/** All the AI is given. */
export const choiceMatchMaterial = (q: ChoiceMatch): { request: OutsideValue; field: OutsideValue; words: OutsideValue[]; choices: Array<{ n: number; text: OutsideValue }> } => ({
  request: outsideValue(q.request), field: outsideValue(q.field), words: q.words.map(outsideValue), choices: q.choices.map((c, i) => ({ n: i + 1, text: outsideValue(c) })),
})

/** Its answer read strictly: for each word the choice it means, in the page's own words; null for a word that has none. Another form is no answer. */
export function readChoiceMatch(text: string, q: Pick<ChoiceMatch, 'words' | 'choices'>): Array<string | null> | null {
  let v: unknown
  try { v = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')) } catch { return null }
  const picks = v && typeof v === 'object' ? (v as { choices?: unknown }).choices : null
  if (!Array.isArray(picks) || picks.length !== q.words.length) return null
  if (!picks.every(n => n === null || (Number.isSafeInteger(n) && (n as number) >= 1 && (n as number) <= q.choices.length))) return null
  return (picks as Array<number | null>).map(n => (n === null ? null : q.choices[n - 1]))
}
