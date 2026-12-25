// Which values of a write the member wrote in the consultation themselves: compared by machine, never the AI's word for it.
// On a single write's card a display aid only (which rows to look at first). For a list whose write is the person's to send,
// which rows one press may stand for (own-rows.ts): a yes said wrongly would let a row by without its own card.
// When unsure the answer is no, so a row is marked rather than left unmarked.

const KIND: ReadonlyArray<RegExp> = [/[0-9]/, /[A-Za-z]/, /[\p{sc=Han}々]/u, /[\p{sc=Katakana}ー]/u]
const kindOf = (c: string | undefined) => (c === undefined ? -1 : KIND.findIndex(re => re.test(c)))

/** One spelling: full and half width, spaces, digit grouping, and a whole date's ways of writing it. */
export function plainText(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, '').replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
    .replace(/(?<!\d)(\d{4})[年/.-](\d{1,2})[月/.-](\d{1,2})(?!\d)日?/g, (_, y: string, m: string, d: string) => `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`)
}

/** A cell as one spelling of its value: saved again by another program (「1,200円」「2027/2/1」) it is still the same. */
export const sameSpelling = (value: string): string => plainText(value).replace(/^[¥]?(-?\d+(?:\.\d+)?)円?$/, '$1')

/**
 * Whether `value`, as the card shows it, stands in one of `texts` as a word of its own: 「3000」 is not in 「13000」, nor
 * 「部長」 in 「営業部長」. Never said to be there: a value of one letter, a number of one or two digits (it is in any date) or
 * one followed by a unit of time, and a value in hiragana alone (「あり」 is in 「ありがとう」, 「しない」 in 「送信しないで」:
 * nothing tells where such a word begins or ends).
 */
export function writtenByMember(value: string, texts: readonly string[]): boolean {
  const v = plainText(value).replace(/^(-?\d+)円$/, '$1')
  if (v.length < 2 || /^-?\d{1,2}$/.test(v)) return false
  if (!/[\p{L}\p{N}]/u.test(v.replace(/[\p{sc=Hiragana}ー]/gu, ''))) return false
  const number = /^-?\d+$/.test(v)
  return texts.some(raw => {
    const text = plainText(raw)
    for (let at = text.indexOf(v); at !== -1; at = text.indexOf(v, at + 1)) {
      const before = text[at - 1]
      const after = text[at + v.length]
      if (kindOf(before) !== -1 && kindOf(before) === kindOf(v[0])) continue
      if (kindOf(after) !== -1 && kindOf(after) === kindOf(v[v.length - 1])) continue
      // Cut short in the middle of a name (「みほん」 of 「みほん食品」): not the word they wrote.
      if (kindOf(after) >= 2 && /\p{sc=Hiragana}$/u.test(v)) continue
      if (number && (/[.,\-/:]$/.test(text.slice(0, at)) || /^([年月日時分秒:/\-万億千]|[.,]\d)/.test(text.slice(at + v.length)))) continue
      return true
    }
    return false
  })
}

/** Whether `value` stands nowhere in `texts`, not even inside another word: then, and only then, it may be said that they did not write it. */
export const absentFrom = (value: string, texts: readonly string[]): boolean => !texts.some(t => plainText(t).includes(plainText(value)))
