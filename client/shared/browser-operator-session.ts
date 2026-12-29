/**
 * What an operator that stays for a whole piece of work is told: everything once, then what changed. Pure.
 *
 * It is the operator of `BROWSER_OPERATOR_WORK_PREVIEW_PROMPT` and `BROWSER_OPERATOR_WORK_PROMPT`, with the same rules and
 * the same answers, one after the other. Remembering gives it no right: what may be sent, where it may go and what the
 * person sees are the app's, asked at every step as before.
 */
import { OPERATOR_HAND_LINES, OPERATOR_REASON_LINE } from './browser-browse'
import { BROWSER_OPERATOR_WORK_PREVIEW_PROMPT, BROWSER_OPERATOR_WORK_PROMPT, WORK_GETS_BOTH } from './browser-frame-writes'

/** What stands for `OPERATOR_REASON_LINE`: it remembers, so it writes itself no notes, and its picture comes when it is needed. */
const SESSION_REASON_LINE = 'どの答えにも "reason":"<理由。20字まで>" を足す。前の事は覚えているので notes は書かない。'
const lean = (prompt: string) => prompt.replace(OPERATOR_REASON_LINE, SESSION_REASON_LINE).replace(WORK_GETS_BOTH, 'JSON を受け取り')

export const BROWSER_OPERATOR_SESSION_PROMPT = [
  'あなたは1つの仕事を、下見から最後まで続けて受け持つ。1通に、答えの JSON を1つだけ返す。すると、した後の画面が次の1通で届く。前に見た画面は覚えていてよい。',
  '1通目には全部が入っている。次からは、page（いまの画面）のほかは、変わった物だけが入っている。無い物は前と同じ、null は無くなった物。history は、新しい行と変わった行だけ。',
  '画面の画像は、初めと、画面が移った時と、頼んだ時だけ付く。目で見ないと決められない時は、答えに "see":true を足すと、した後の画面の画像が次の1通に付く。x と y で位置を書けるのは、その1通に画像が付いている時だけ。',
  '一覧や表が画面の端まで続いている時は、その先を見てから「最後」「全部」「無い」と言う。',
  'phase が work に変わった1通には、また全部が入っている。計画は人が承認した。画面は開き直してあり、下見で入れた物は残っていない。前の番号は使わない。',
  'ref は、いま届いた1通の page.elements の番号だけ。同じ部品は同じ番号のまま。前の番号がいまの page.elements に無ければ、その部品はもう無いか、別の物になった。画像の赤枠の番号を使うのは、その1通に画像が付いている時だけ。',
  '',
  '# phase が preview の間',
  lean(BROWSER_OPERATOR_WORK_PREVIEW_PROMPT),
  '',
  '# phase が work の間',
  lean(BROWSER_OPERATOR_WORK_PROMPT),
  '',
  '# どちらの間も使える、ほかの手',
  ...OPERATOR_HAND_LINES,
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

/** How the picture of the screen goes with the steps so far: what of the work it was last told, and whether it goes along every time there. */
export interface OperatorSight { place: unknown; always: boolean; asked: boolean }

/**
 * Whether the picture goes with `now`: the first time, on another page or part of the work, when it was asked for (`see`), and
 * every time once the operator has worked by position on that page (a picture the page draws itself is worked by eye).
 */
export function operatorSessionShows(sight: OperatorSight | null, now: unknown): boolean {
  return sight === null || sight.asked || sight.always || !same(sight.place, placeOf(now))
}
const placeOf = (m: unknown) => (isObject(m) ? [m.phase, isObject(m.page) ? m.page.address : null] : null)

/** What the operator's answer to `now` says of the picture. The answer itself stays as it is, for the one parser to judge. */
export function operatorSightAfter(sight: OperatorSight | null, now: unknown, text: string): OperatorSight {
  const place = placeOf(now)
  return {
    place, asked: /"see"\s*:\s*true/.test(text),
    always: /"x"\s*:\s*\d/.test(text) || (sight !== null && sight.always && same(sight.place, place)),
  }
}

/** The material of a step no picture goes with: no size of one either, so that nothing is pointed at in an old one. */
export function withoutPicture(material: unknown): unknown {
  if (!isObject(material) || !isObject(material.page)) return material
  const page = { ...material.page }
  delete page.screen
  return { ...material, page }
}
