/**
 * A picture of one row of a page (a statement's line, an application and its state), for a later step of the member's: the
 * row the operator points at by its number or its words, and nothing beside it. Here is what needs no window: where the row stands and what it says
 * (`browserRowScript`, in the isolated world), and whether what the operator read off it is in the row's own words
 * (`rowSays`). What holds a secret is covered by the rules of the card's picture of filled fields (browser-filled-picture.ts).
 *
 * A secret the page writes out as plain words, or draws, is on it as it is on the person's own screen.
 */
import { FIELD_HEADING_OF } from './browser-browse-script'
import { saysScale } from './browser-point'
import { secretCovers, SECRET_PLACES_WALK, type PageBox } from './browser-filled-picture'

export const ROW_PICTURE_LIMITS = Object.freeze({ height: 400, text: 2_000, perRun: 10 })

/** The row is named by the number of an element in it, or by words only one row has (a list of bare text has no numbers). */
export type RowAt = { ref: number } | { words: string }

/** `{ view, box, text, hidden }` as JSON; `{ no }`: why there is none; null: nothing, or more than one row, is named. Scrolls the row into view. */
export const browserRowScript = (at: RowAt): string => `(() => {${FIELD_HEADING_OF}
  const ROW = 'tr, li, [role="row"]'
  const at = ${JSON.stringify(at)}
  let row
  if (at.words !== undefined) {
    const plain = t => (t || '').normalize('NFKC').replace(/\\s+/g, '')
    const want = plain(at.words)
    const rows = Array.from(document.querySelectorAll(ROW)).filter(r => want && !r.querySelector(ROW) && plain(r.innerText).includes(want))
    if (rows.length !== 1) return 'null'
    row = rows[0]
  } else {
    const el = (window.__acbBrowse || [])[at.ref]
    if (!el || !el.isConnected) return 'null'
    row = el.closest(ROW)
    // One row and nothing else: not a box outside any, nor one that holds rows of its own.
    if (!row || row.querySelector(ROW)) return 'null'
  }
  row.scrollIntoView({ block: 'center', inline: 'nearest' })
  const box = el => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height] }
  const [x, y, w, h] = box(row)
  if (w < 4 || h < 4 || h > ${ROW_PICTURE_LIMITS.height} || x < 0 || y < 0 || x + w > innerWidth + 1 || y + h > innerHeight + 1) return JSON.stringify({ no: 'size' })
  // Nothing of the page's lies over it: what is pictured there is the row.
  const up = n => n.parentNode || n.host || null
  for (const fx of [0.02, 0.25, 0.5, 0.75, 0.98]) for (const fy of [0.15, 0.5, 0.85]) {
    let hit = document.elementFromPoint(x + w * fx, y + h * fy)
    while (hit && hit.shadowRoot) { const inner = hit.shadowRoot.elementFromPoint(x + w * fx, y + h * fy); if (!inner || inner === hit) break; hit = inner }
    // What lies under the row (the table, where a short row has no cell) covers nothing.
    let under = row
    while (under && under !== hit) under = up(under)
    let part = hit
    while (part && part !== row) part = up(part)
    if (!hit || (!under && !part)) return JSON.stringify({ no: 'covered' })
  }
  ${SECRET_PLACES_WALK}
  return left < 0 ? JSON.stringify({ no: 'large' }) : JSON.stringify({ view: [innerWidth, innerHeight], box: [x, y, w, h], text: (row.innerText || '').slice(0, ${ROW_PICTURE_LIMITS.text}), hidden })
})()`

export interface RowPlace { view: readonly [number, number]; box: PageBox; text: string; covers: PageBox[] }

const numbers = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every(x => typeof x === 'number' && Number.isFinite(x))
/** Null for anything else than a row with all that is to be covered: nothing is pictured by guess. */
export function readRowPlace(answer: unknown): RowPlace | null {
  let v: { view?: unknown; box?: unknown; text?: unknown; hidden?: unknown } | null
  try { v = typeof answer === 'string' ? JSON.parse(answer) : null } catch { return null }
  if (!v || !numbers(v.view, 2) || v.view[0] <= 0 || !numbers(v.box, 4) || typeof v.text !== 'string') return null
  const covers = secretCovers(v.hidden)
  return covers && { view: [v.view[0]!, v.view[1]!], box: v.box as unknown as PageBox, text: v.text, covers }
}

/** What the operator read off a row: a day (YYYY-MM-DD), an amount, both, or neither (the row is then named by its words). */
export interface RowClaim { date: string | null; amount: number | null }
/** Whether what was read off can be nothing else in the row, each by itself; true for what was not read off. */
export interface RowSure { dateSure: boolean; amountSure: boolean }

const DAY = /(?<!\d)(?:(\d{4})\s*[-/.年]\s*)?(\d{1,2})\s*[/月]\s*(\d{1,2})日?(?!\d)|(?<!\d)(\d{4})[-.](\d{1,2})[-.](\d{1,2})(?!\d)/g

// Another money than yen.
const OTHER_MONEY = 'ドル|ユーロ|ポンド|ウォン|元'
// A number standing as a word of its own, its sign and its money with it: never part of a card number, a code or a name.
const AMOUNT = new RegExp(`^([-−▲△]?)((?:[A-Z]{0,2}\\p{Sc})?)([-−]?)(\\d+(?:\\.\\d+)?)(円|${OTHER_MONEY})?$`, 'u')

/** The numbers of the row, and whether the row itself says that one is yen, at no scale. */
function amountsIn(plain: string): Array<{ value: number; yen: boolean }> {
  const words = plain.replace(DAY, ' ').replace(/\d{4}(?: \d{4}){2,}/g, ' ').replace(/([-−▲△¥])\s+(?=[¥\d])/g, '$1').replace(/(?<=\d) (?=円)/g, '').split(/[\s|、。:]+/)
  return words.flatMap((word, i) => {
    const m = AMOUNT.exec(word)
    const yen = m !== null && (m[2] === '¥' || m[5] === '円') && !/^[十百千万億兆]/.test(words[i + 1] ?? '')
    return m ? [{ value: (m[1] || m[3] ? -1 : 1) * Number(m[4]), yen }] : []
  })
}

// Another money than yen, or a payment in parts: which number was paid, in what, is not for the app to say.
const NOT_PLAIN_YEN = new RegExp(`USD|EUR|GBP|CNY|KRW|[$€£₩]|${OTHER_MONEY}|分割|回払|回目`, 'i')

/**
 * What was read off stands in the row's own words: null if not. A day is for certain when written with its year and no
 * other day beside it. An amount, only when the row says it is yen, no scale is written, it is no payment in parts and there
 * is no other number (a balance). Else what they are is the AI's reading.
 */
export function rowSays(text: string, claim: RowClaim): RowSure | null {
  const plain = text.normalize('NFKC').replace(/(?<=\d),(?=\d{3})/g, '')
  let dateSure = true, amountSure = true
  if (claim.date !== null) {
    const days = [...plain.matchAll(DAY)].map(m => ({ year: m[1] ?? m[4], month: Number(m[2] ?? m[5]), day: Number(m[3] ?? m[6]) }))
    const [year, month, day] = claim.date.split('-').map(Number)
    const found = days.filter(d => d.month === month && d.day === day && (d.year === undefined || Number(d.year) === year))
    if (found.length === 0) return null
    dateSure = days.length === 1 && found[0]!.year !== undefined
  }
  if (claim.amount !== null) {
    const amounts = amountsIn(plain)
    const found = amounts.find(a => a.value === claim.amount)
    if (!found) return null
    amountSure = amounts.length === 1 && found.yen && !NOT_PLAIN_YEN.test(plain) && !saysScale(plain)
  }
  return { dateSure, amountSure }
}
