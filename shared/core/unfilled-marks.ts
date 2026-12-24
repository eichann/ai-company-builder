/**
 * The marks an AI leaves in a draft where it could not know something: 「（要確認：日程）」. The app's own instructions tell
 * it to write this form and no other (`client/tests/unfilled-marks.test.ts` walks them), so the mark is recognised, not
 * guessed, and the card shows each one as a box to fill in where it stands (`unfilledMarks`).
 *
 * An AI may still write it another way, so what stops a send is wider (`marksLeft`): 「要確認」 in any bracket — closed or
 * not, over a line's end, before or after what is missing —, after ※, or before a colon. The server refuses to send a
 * text that holds one unless the person said so (`leaveUnfilled`). It only asks once more, so it may ask too often;
 * a box, which replaces text, may not guess.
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

/** 「要確認」 as a word of its own (「要確認事項」 is a list's name). */
const WORD_RE = /要確認(?!事項)/g
const OPEN = '（(【［[〔「『'
const CLOSE = '）)】］]〕」』'
/** How far back a bracket or ※ before 「要確認」 is looked for. */
const NEAR = 60

/** Is this 「要確認」 (at `at`) inside a bracket opened before it, after a ※ on its line, or before a colon? */
function marked(text: string, at: number): boolean {
  if (/^[ 　]*[:：]/.test(text.slice(at + 3, at + 8))) return true
  let closed = 0
  for (let i = at - 1; i >= 0 && i >= at - NEAR; i--) {
    if (CLOSE.includes(text[i])) closed++
    else if (OPEN.includes(text[i]) && closed-- === 0) return true
  }
  const line = text.slice(Math.max(text.lastIndexOf('\n', at) + 1, at - NEAR), at)
  return line.includes('※')
}

/** Every mark still in a text, in any of its forms: what is missing (「日程」) where the form says it, and whether it has a box. */
export function marksLeft(text: string): Array<{ what: string; box: boolean }> {
  const boxes = unfilledMarks(text)
  return [...text.matchAll(WORD_RE)].flatMap((m): Array<{ what: string; box: boolean }> => {
    const at = m.index
    const box = boxes.find(b => b.start <= at && at < b.end)
    // One box holds one mark, however often the word stands in it.
    if (box) return text.indexOf('要確認', box.start) === at ? [{ what: box.what, box: true }] : []
    return marked(text, at) ? [{ what: '', box: false }] : []
  })
}

/**
 * A text that must not leave yet: the member's words when any mark is still in what goes (its first mark named), else
 * null. One rule and one sentence for every place that refuses such a send (a mail's own send, a set's one press).
 */
export function unfilledLeftText(...texts: string[]): string | null {
  const left = texts.flatMap(t => marksLeft(t))
  if (left.length === 0) return null
  const what = left[0]!.what
  return `「要確認」の印${what ? `（${what}）` : ''}が残っています。書き直してから送ってください。何も送っていません。`
}
