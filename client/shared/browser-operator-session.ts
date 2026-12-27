/**
 * What an operator that stays for a whole piece of work is told: everything once, then what changed. Pure.
 *
 * It is the operator of `BROWSER_OPERATOR_WORK_PREVIEW_PROMPT` and `BROWSER_OPERATOR_WORK_PROMPT`, with the same rules and
 * the same answers, one after the other. Remembering gives it no right: what may be sent, where it may go and what the
 * person sees are the app's, asked at every step as before.
 */
import { BROWSER_OPERATOR_WORK_PREVIEW_PROMPT, BROWSER_OPERATOR_WORK_PROMPT } from './browser-frame-writes'

export const BROWSER_OPERATOR_SESSION_PROMPT = [
  'あなたは1つの仕事を、下見から最後まで続けて受け持つ。1通に、答えの JSON を1つだけ返す。すると、した後の画面が次の1通で届く。前に見た画面は覚えていてよい。',
  '1通目には全部が入っている。次からは、page（いまの画面）のほかは、変わった物だけが入っている。無い物は前と同じ、null は無くなった物。history は、新しい行と変わった行だけ。',
  'phase が work に変わった1通には、また全部が入っている。計画は人が承認した。画面は開き直してあり、下見で入れた物は残っていない。前の番号は使わない。',
  '',
  '# phase が preview の間',
  BROWSER_OPERATOR_WORK_PREVIEW_PROMPT,
  '',
  '# phase が work の間',
  BROWSER_OPERATOR_WORK_PROMPT,
].join('\n')

/** Told every time, changed or not: the page as it is now, and which part of the work this is. */
const ALWAYS: readonly string[] = ['phase', 'page', 'round', 'roundsLeft']
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** `now` for one that was told `before` (null: nothing yet). Another part of the work is told whole: its history starts anew. */
export function operatorSessionMaterial(before: unknown, now: unknown): unknown {
  if (!isObject(before) || !isObject(now) || before.phase !== now.phase) return now
  const told: Record<string, unknown> = {}
  for (const key of new Set([...Object.keys(now), ...Object.keys(before)])) {
    const [was, is] = [before[key], now[key]]
    if (key === 'history' && Array.isArray(was) && Array.isArray(is)) {
      const news = is.filter((entry, i) => !same(entry, was[i]))
      if (news.length > 0) told.history = news
    } else if (ALWAYS.includes(key) || !same(was, is)) told[key] = is === undefined ? null : is
  }
  return told
}
