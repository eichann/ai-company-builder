// What a correction changed, as the card draws it: whom it goes to, amounts and dates first, then the rest, a mail's text
// last and only its lines that differ. Everything the server said is shown somewhere: nothing is left out silently. Pure.
import type { PreparedChange } from '../../../../shared/types/prepared-press'

export interface ChangeRow {
  slot: string; label: string; before: string | null; after: string | null
  /** An amount is the largest thing said; a subject, a text and a reason are only read. */
  weight: 'amount' | 'value' | 'words'
}

/** A longer comparison than this is not worked out line by line. */
const CELLS_MAX = 4_000_000
/** What the eye tells apart: neither how much white space nor marks that are not drawn. */
const seen = (line: string): string => line.replace(/[\s\p{Cf}]+/gu, ' ').trim()

/** The lines that differ, in the text's order: each replaced line beside what stood there. [] when nothing visible differs. */
export function changedTextLines(before: string, after: string): Array<{ before: string | null; after: string | null }> {
  const [a, b] = [before.split('\n'), after.split('\n')]
  if (a.length * b.length > CELLS_MAX) return [{ before, after }]
  const same = (i: number, j: number) => seen(a[i]) === seen(b[j])
  // The longest run of kept lines from each pair on.
  const kept = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) kept[i][j] = same(i, j) ? kept[i + 1][j + 1] + 1 : Math.max(kept[i + 1][j], kept[i][j + 1])
  const rows: Array<{ before: string | null; after: string | null }> = []
  let gone: string[] = []
  let come: string[] = []
  const flush = () => {
    const [x, y] = [gone.filter(l => seen(l) !== ''), come.filter(l => seen(l) !== '')]
    for (let k = 0; k < Math.max(x.length, y.length); k++) rows.push({ before: x[k] ?? null, after: y[k] ?? null })
    gone = []
    come = []
  }
  let [i, j] = [0, 0]
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && same(i, j)) { flush(); i++; j++ }
    else if (j >= b.length || (i < a.length && kept[i + 1][j] >= kept[i][j + 1])) gone.push(a[i++])
    else come.push(b[j++])
  }
  flush()
  return rows
}

const MONEY = /金額|価格|料金|単価|[¥￥]\s?\d|\d\s?[万千]?円/
const DATE = /日付|日時|期限|期日|\d{4}-\d{2}-\d{2}|\d{1,2}[/月]\d{1,2}/
/** The mail's own words for these lines (shared/core/mail.ts `mailLines`). */
const isText = (c: PreparedChange) => c.kind === 'mail' && c.label === '本文'

function rank(c: PreparedChange): number {
  if (isText(c)) return 4
  if (c.kind === 'mail' && (c.label === '宛先' || c.label === 'CC')) return 0
  const says = `${c.label} ${c.before ?? ''} ${c.after ?? ''}`
  return MONEY.test(says) ? 1 : DATE.test(says) ? 2 : 3
}

const AMOUNT = /^[¥￥]?\s?[\d,.]+\s?[万千]?\s?円?$/
const weightOf = (c: PreparedChange): ChangeRow['weight'] =>
  isText(c) || c.label === '件名' || c.label === '理由' ? 'words' : MONEY.test(c.label) || (AMOUNT.test(c.after ?? '') && MONEY.test(c.after ?? '')) ? 'amount' : 'value'

/**
 * Whether everything the correction changed of one thing is said by its rows, so its own row may start folded: it changed,
 * it is still about the very record or mail it was about when the member asked (`was`; not known: no), and nothing of it is
 * told only by the thing itself (`more`: files, content the viewer does not read). Unsure is no: the row stays open.
 */
export function allSaid(changes: readonly PreparedChange[], now: { target: string; more: boolean }, was: string | undefined): boolean {
  return changes.length > 0 && now.target === was && !now.more
    && changes.every(c => !isText(c) || c.before === null || c.after === null || changedTextLines(c.before, c.after).length > 0)
}

export function changeRows(changes: readonly PreparedChange[]): ChangeRow[] {
  return changes.map((c, i) => ({ c, i })).sort((x, y) => rank(x.c) - rank(y.c) || x.i - y.i).flatMap(({ c }) => {
    const at = { slot: c.slot, label: c.label, weight: weightOf(c) }
    if (!isText(c) || c.before === null || c.after === null) return [{ ...at, before: c.before, after: c.after }]
    const rows = changedTextLines(c.before, c.after)
    return rows.length > 0 ? rows.map(r => ({ ...at, ...r })) : [{ ...at, before: null, after: '空白や改行だけが変わりました' }]
  })
}
