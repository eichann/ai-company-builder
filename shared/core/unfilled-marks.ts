/**
 * The marks an AI leaves in a draft where it could not know something: 「（要確認：日程）」. The app's own instructions tell
 * it to write this form and no other (`client/tests/unfilled-marks.test.ts` walks them), so the mark is recognised, not
 * guessed: the server refuses to send a text that still holds one unless the person said so (`leaveUnfilled`), and the
 * card shows each one as a box to fill in where it stands.
 */
export interface UnfilledMark {
  start: number
  end: number
  /** What is missing (「日程」); empty for a bare 「（要確認）」. */
  what: string
}

// Brackets and colon in either width; one pair of brackets inside (「（要確認：日程（来週））」). Never past a line's end.
const MARK_RE = /[（(][ 　]*要確認(?:[ 　]*[:：]((?:[^（）()\n]|[（(][^（）()\n]*[）)])*)|[ 　]*)[）)]/g

export function unfilledMarks(text: string): UnfilledMark[] {
  return [...text.matchAll(MARK_RE)].map(m => ({ start: m.index, end: m.index + m[0].length, what: (m[1] ?? '').trim() }))
}

/** The text with the nth mark replaced by the nth value; a mark whose value is blank or absent stays. */
export function fillMarks(text: string, values: readonly (string | undefined)[]): string {
  let out = ''
  let at = 0
  unfilledMarks(text).forEach((m, i) => {
    const value = values[i]?.trim()
    if (!value) return
    out += text.slice(at, m.start) + value
    at = m.end
  })
  return out + text.slice(at)
}
