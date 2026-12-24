/**
 * Reading a value off outside material (a site's page; later a file's rows) with an AI that only **points**: it is shown
 * numbered lines and answers which line and which words on it hold each asked item. The app reads the value from its own copy
 * of that line, so nothing the AI (or a text talking to it) writes can become a value; what cannot be read for certain is
 * 「分からない」 (`unsure`), never a guess. Which page or file, who asks and what happens with a value are the callers'.
 *
 * What a value may be is decided here alone (`PointItem` asks, `readPointedValue` reads, `PointValue` leaves): a number, a
 * date, one of the choices the caller listed, or an identifier. A line's free words are never a value. A wrong row cannot be
 * noticed here: the line a value came from is handed back for the person's screen (`line`), never for a record or an AI.
 *
 * No site word and no business word. Pure.
 */
import { outsideValue, type OutsideValue } from '../../shared/core/outside-text'
import { OPERATOR_OUTSIDE_LINE, dateFieldValue, type BrowserPageWords } from './browser-browse'

export const BROWSER_POINT_LIMITS = Object.freeze({ code: 32, digits: 15, evidence: 200 })
const L = BROWSER_POINT_LIMITS

export type PointItem = {
  /** The item as the material writes its heading. */
  label: string
} & (
  | { kind: 'number' }
  | { kind: 'date' }
  /** `words`: how the material writes this choice; `value`: the caller's own id for it, the only thing that is answered. */
  | { kind: 'choice'; choices: ReadonlyArray<{ value: string; words: readonly string[] }> }
  /** Whichever stands there: a number, a date or an identifier. */
  | { kind: 'any' }
)
export type PointValue =
  | { kind: 'number'; value: number }
  /** YYYY-MM-DD */
  | { kind: 'date'; value: string }
  | { kind: 'choice'; value: string }
  /**
   * An identifier (R-1042, 0012) as its letters, never as a number: letters, digits, `-` and `_`, at least one digit, no
   * space. Outside text still: an AI other than the one that types it is told only that there is one.
   */
  | { kind: 'code'; value: string }
  | { kind: 'unsure' }

// ── The page's words ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The page's fixed words, run in the window's isolated world: one line per row of a table with all its cells (an empty one
 * too, so none moves), and one per whatever else is drawn side by side (a block's own words each), which is never a row. A
 * table that only lays out the page (a row within a cell, a cell of many blocks) or a cell shared by several rows gives no
 * row. A link's words stand in ‹ ›: they may name the thing, never its state (a link drawn as a button). What could be
 * chosen is not what is: a select, radio, tick box or option gives only the chosen one's words, as a place of its own; a
 * button, tab, menu and text field give nothing.
 * `frames`: a frame of the same site is shown, whose words are not here.
 */
export const BROWSER_POINT_SCRIPT = `(() => {
  const MAX = 30000
  const SKIP = 'script,style,noscript,template,head,button,textarea,datalist,iframe,frame,object,embed,svg,canvas,nav,[role=navigation],[role=button],[role=tab],[role=menu],[role=menubar]'
  const PICK = '[role=radio],[role=option],[role=checkbox],[role=switch],[role=menuitemradio],[role=menuitemcheckbox]'
  const ROW = 'tr,[role=row]'
  const CELL = 'td,th,[role=cell],[role=gridcell],[role=columnheader],[role=rowheader]'
  const BLOCKS = 4
  const places = []
  let run = '', mixed = false, size = 0, top = Infinity, bottom = -Infinity
  const drawn = box => { const r = box.getBoundingClientRect(); if (r.height > 0) { top = Math.min(top, r.top); bottom = Math.max(bottom, r.bottom) } }
  const flush = cell => {
    const text = run.replace(/\\s+/g, ' ').trim()
    if (text && !mixed && size <= MAX) {
      const place = { text, cell, top, bottom, line: 0 }
      places.push(place)
      if (cell) cell.places.push(place)
      size += text.length + 1
    }
    run = ''
    mixed = false
    top = Infinity
    bottom = -Infinity
  }
  const alone = (text, cell, el) => { flush(cell); run = String(text || ''); drawn(el); flush(cell) }
  const kidsOf = el => (el.shadowRoot || (el.tagName === 'SLOT' && el.assignedNodes().length > 0 ? { childNodes: el.assignedNodes() } : el)).childNodes
  const walk = (el, row, cell, link) => {
    const shown = getComputedStyle(el).visibility === 'visible'
    for (const node of kidsOf(el)) {
      if (node.nodeType === 3) {
        if (!shown) continue
        const words = node.data.trim() !== '' && size <= MAX
        run += link && words ? '‹' + node.data.trim() + '›' : node.data
        if (words) { const range = document.createRange(); range.selectNodeContents(node); drawn(range) }
        continue
      }
      if (node.nodeType !== 1) continue
      const display = getComputedStyle(node).display
      if (display === 'none' || (display !== 'contents' && node.checkVisibility && !node.checkVisibility())) continue
      const tag = node.tagName
      if (tag === 'BR') { flush(cell); continue }
      if (tag === 'SELECT') {
        const chosen = Array.from(node.selectedOptions)
        alone(chosen.length === 1 ? chosen[0].text : '', cell, node)
        continue
      }
      if (tag === 'INPUT') {
        // A tick box or radio with no label of its own: the words around it are its choices, so none of them is taken.
        if ((node.type === 'radio' || node.type === 'checkbox') && node.labels.length === 0) mixed = true
        continue
      }
      if (node.matches(SKIP)) { flush(cell); continue }
      const input = tag === 'LABEL' && node.control && (node.control.type === 'radio' || node.control.type === 'checkbox') ? node.control : null
      if (input || node.matches(PICK)) {
        const on = input ? input.checked : (node.getAttribute('aria-checked') || node.getAttribute('aria-selected')) === 'true'
        if (!input && !node.textContent.trim()) mixed = true
        else alone(on ? node.innerText : '', cell, node)
        continue
      }
      const linked = link || node.matches('a[href],[role=link]')
      // Pieces drawn in one flow are one place, so 「承認」 beside 「未」 is never read alone.
      const isRow = node.matches(ROW), isCell = row && node.matches(CELL)
      if (!isRow && !isCell && (display === 'contents' || display.startsWith('inline'))) { walk(node, row, cell, linked); continue }
      flush(cell)
      if (isRow) {
        for (let outer = cell; outer; outer = outer.row.cell) outer.row.data = false
        walk(node, { cell, cells: [], data: true }, cell, linked)
      } else if (isCell) {
        const own = { row, places: [] }
        row.cells.push(own)
        if (node.rowSpan > 1) row.data = false
        walk(node, null, own, linked)
        flush(own)
      } else walk(node, row, cell, linked)
      flush(cell)
    }
  }
  if (document.body) { walk(document.body, null, null, false); flush(null) }
  const rowOf = p => (p.cell && p.cell.row.data && p.cell.row.cells.every(c => c.places.length <= BLOCKS) ? p.cell.row : null)
  const loose = places.filter(p => !rowOf(p))
  loose.forEach((p, i) => { p.line = i })
  // One line for all that stands side by side outside a table's rows, whatever drew it so (a flex row, a float): the first one's line.
  const lineOf = p => { while (loose[p.line] !== p) p = loose[p.line]; return p }
  const join = (a, b) => { a = lineOf(a); b = lineOf(b); if (a.line < b.line) b.line = a.line; else a.line = b.line }
  const byTop = loose.filter(p => p.bottom > p.top).sort((a, b) => a.top - b.top)
  byTop.forEach((a, i) => {
    for (let j = i + 1; j < byTop.length && byTop[j].top < a.bottom; j++) {
      const b = byTop[j]
      if (Math.min(a.bottom, b.bottom) - b.top > Math.min(a.bottom - a.top, b.bottom - b.top) / 2) join(a, b)
    }
  })
  const lines = new Map()
  for (const p of places) {
    const row = rowOf(p)
    if (row) { if (!lines.has(row)) lines.set(row, { row: true, places: row.cells.map(c => c.places.map(x => x.text).join(' ')) }); continue }
    const first = lineOf(p)
    if (lines.has(first)) lines.get(first).places.push(p.text)
    else lines.set(first, { row: false, places: [p.text] })
  }
  const frames = Array.from(document.querySelectorAll('iframe, frame')).some(f => {
    const r = f.getBoundingClientRect()
    if (r.width <= 1 || r.height <= 1) return false
    try { return new URL(f.src || 'about:blank', location.href).protocol === 'about:' || new URL(f.src, location.href).host === location.host } catch (e) { return true }
  })
  return JSON.stringify({ lines: Array.from(lines.values()), truncated: size > MAX, frames })
})()`

export function readBrowserPageWords(answer: unknown): BrowserPageWords | null {
  try {
    const v = JSON.parse(String(answer)) as Partial<BrowserPageWords> | null
    const ok = Array.isArray(v?.lines) && v.lines.every(l => Array.isArray(l?.places) && l.places.every(p => typeof p === 'string'))
    if (!ok || v.lines!.reduce((n, l) => n + l.places.join('').length, 0) > 60_000) return null
    return { lines: v.lines!.map(l => ({ row: l.row === true, places: [...l.places] })), truncated: v.truncated !== false, frames: v.frames !== false }
  } catch { return null }
}

// ── Reading a value where the AI pointed ────────────────────────────────────────────────────────────────────────────

/** Compared in one form: full-width letters and digits as the narrow ones, every kind of dash as one, brackets as outside text shows them. */
export const said = (s: string): string => outsideValue(s.normalize('NFKC').replace(/[\u2010-\u2015\u2212]/g, '-')).outside.replace(/\s+/g, ' ').trim()

const CELLS = ' | '
const LINK_MARKS = /[‹›]/g
/** A line as the AI is shown it and as its answer is checked; `cells`: a table row's, else null. */
export interface PointLine { text: string; cells: string[] | null }
/** `truncated`: more was there than is held. */
export interface PointPage { lines: PointLine[]; truncated: boolean }
export function pointPage(words: Pick<BrowserPageWords, 'lines' | 'truncated'>): PointPage {
  const lines = words.lines.map(l => {
    const places = l.places.map(said)
    return { text: (l.row ? places : places.filter(p => p !== '')).join(CELLS).trim(), cells: l.row ? places : null }
  })
  return { lines: lines.filter(l => l.text.replace(/[ |]/g, '') !== ''), truncated: words.truncated }
}

export interface Span { from: number; to: number }
export function spansOf(line: string, words: string): Span[] {
  const found: Span[] = []
  for (let at = line.indexOf(words); words !== '' && at >= 0; at = line.indexOf(words, at + 1)) found.push({ from: at, to: at + words.length })
  return found
}

/** One answer the line gives, and where it stands on it. */
type Reading = Span & { value: PointValue }

const DATE_RE = /(?<!\p{N})\d{4} ?(?:[-/.]|年) ?\d{1,2} ?(?:[-/.]|月) ?\d{1,2}(?!\p{N})/gu
/**
 * A number standing alone: not a part of a date, a time, a code (R-1042), a part of 1万2000, a negative in brackets' style
 * (▲) or an end of a range (100〜200, 100 - 200).
 */
const NUMBER_RE = /(?<![\p{N}A-Za-z.,/_▲△年月-]|\p{N}:|[兆億万千百] ?|[〜~] ?|\p{N} - ?)-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?![\p{N}A-Za-z/:_-]|[.,]\p{N}| ?[兆億万千百年月〜~]| - ?\p{N})/gu
/** An identifier's whole run of letters, digits, `-` and `_`: never a part of an address, a mail address, a time or a longer one. */
const CODE_RE = new RegExp(`(?<![\\p{Script=Latin}\\p{N}_./@%,+▲△-]|\\p{N}:)[A-Za-z0-9][A-Za-z0-9_-]{0,${L.code - 1}}(?![\\p{Script=Latin}\\p{N}_/:@%-]|[.,][\\p{Script=Latin}\\p{N}])`, 'gu')

/** Digits a number would lose something of: a leading zero (0012), or more of them than a number holds. */
const digitsAsWritten = (digits: string) => /^0\d/.test(digits) || digits.replace('.', '').length > L.digits

/** The number written there; null when it cannot be held as written, or stands as (1,200) (a negative in accounts). */
function numberOf(line: string, m: RegExpMatchArray): number | null {
  if (digitsAsWritten(m[0].replace(/[,-]/g, ''))) return null
  const at = m.index as number
  if (line[at - 1] === '(' && line[at + m[0].length] === ')') return null
  const value = Number(m[0].replace(/,/g, ''))
  return String(value).includes('e') ? null : value
}

/**
 * What may stand beside a choice's words in their row: when it was (a whole date, a month and day, a day with its time,
 * a time, a weekday), in brackets or not. Never 1/2 alone: it may be "one of two".
 */
const WHEN = String.raw`(?:\d{4} ?[-/.年] ?\d{1,2} ?[-/.月] ?\d{1,2} ?日?|\d{1,2}月 ?\d{1,2}日|\d{1,2}/\d{1,2}(?= \d{1,2}:\d{2})|\d{1,2}:\d{2}(?::\d{2})?|\([日月火水木金土]\))`
const WHEN_ONLY = new RegExp(`^ ?(?:${WHEN}(?: ${WHEN}|\\([日月火水木金土]\\))*|\\(${WHEN}(?: ${WHEN})*\\))? ?$`)

/** Marks a page draws around a state (●, 【】 as 〔〕, a full stop): they say nothing. No letter, and no mark that means "not chosen". */
const MARKS = /[●•・■◆★〔〕「」『』。]/g

/**
 * The choice a row says: its words are the whole of the row, but for the item's own heading before them, when it was and
 * marks around them. Anything left over in any place of the row (「承認 | 未」, 「承認済み | (取り消し)」, a name, a link)
 * says something else, or of something else.
 */
function choiceOf(item: Extract<PointItem, { kind: 'choice' }>, line: string): string | null {
  const label = said(item.label)
  const bare = (s: string) => s.replace(MARKS, ' ').replace(/\s+/g, ' ').trim()
  const onlyWhen = (s: string) => s.split('|').every(place => WHEN_ONLY.test(bare(place)))
  const [first, ...rest] = line.split(CELLS)
  // A place that is the heading and nothing more is never the state itself (「承認 | 」).
  const heading = bare(first).replace(/ ?:$/, '') === bare(label)
  const bodies = heading ? [rest.join(CELLS)] : [line, ...(line.startsWith(label) ? [line.slice(label.length).replace(/^ ?: ?/, '')] : [])]
  const found = new Set(bodies.flatMap(body => item.choices.filter(c => c.words.map(said).some(w =>
    spansOf(body, w).some(s => onlyWhen(body.slice(0, s.from)) && onlyWhen(body.slice(s.to))))).map(c => c.value)))
  return found.size === 1 ? [...found][0] : null
}

const spanOf = (m: RegExpMatchArray): Span => ({ from: m.index as number, to: (m.index as number) + m[0].length })

function codesOf(line: string): Reading[] {
  const dates = [...line.matchAll(DATE_RE)].map(spanOf)
  // Digits alone are an identifier only where a number could stand (「05月」 and 「1万2000」 give none) and would lose something.
  const alone = new Set([...line.matchAll(NUMBER_RE)].filter(m => digitsAsWritten(m[0])).map(m => m.index))
  return [...line.matchAll(CODE_RE)].flatMap(m => {
    const s = spanOf(m)
    if (!/\d/.test(m[0]) || dates.some(d => d.from < s.to && s.from < d.to)) return []
    return /^\d+$/.test(m[0]) && !alone.has(m.index) ? [] : [{ ...s, value: { kind: 'code' as const, value: m[0] } }]
  })
}

/** Everything on the line that could answer the item. */
function readings(item: PointItem, line: string): Reading[] {
  switch (item.kind) {
    case 'number':
      return [...line.matchAll(NUMBER_RE)].flatMap(m => {
        const value = numberOf(line, m)
        return value === null ? [] : [{ ...spanOf(m), value: { kind: 'number' as const, value } }]
      })
    case 'date':
      return [...line.matchAll(DATE_RE)].flatMap(m => {
        const value = dateFieldValue('date', m[0])
        return value ? [{ ...spanOf(m), value: { kind: 'date' as const, value } }] : []
      })
    case 'choice': {
      const value = choiceOf(item, line)
      return value === null ? [] : [{ from: 0, to: line.length, value: { kind: 'choice', value } }]
    }
    case 'any':
      return [...readings({ label: item.label, kind: 'number' }, line), ...readings({ label: item.label, kind: 'date' }, line), ...codesOf(line)]
  }
}

/** The item's value where the AI pointed: exactly one reading touching the words it named, else unsure. */
export function readPointedValue(item: PointItem, line: string, words: string): PointValue {
  return oneValue(touching(item, line, words))
}
function touching(item: PointItem, line: string, words: string): PointValue[] {
  const named = spansOf(line, said(words))
  // Overlapping, not only within: words cut short (承認 of 未承認, 100 of 1,100) lead to what the line really says there.
  return readings(item, line).filter(r => named.some(n => n.from < r.to && r.from < n.to)).map(r => r.value)
}
const oneValue = (found: PointValue[]): PointValue => (new Set(found.map(v => JSON.stringify(v))).size === 1 ? found[0] : { kind: 'unsure' })

/** The one table row with a cell that is exactly `key` (never one that only names it among other words), or null: none or several. */
function rowNamed(page: PointPage, key: string): PointLine | null {
  const k = said(key)
  const rows = k === '' ? [] : page.lines.filter(l => l.cells?.some(c => c.replace(LINK_MARKS, '') === k))
  return rows.length === 1 ? rows[0] : null
}

/**
 * A value of a table row, each cell read by itself, the cell that is exactly the pointed words before one that only has them
 * in it (7 beside 2027/2/3); a choice only when no other cell of the row says another one.
 */
function readRowValue(item: PointItem, cells: readonly string[], words: string): PointValue {
  const whole = cells.filter(c => c.replace(LINK_MARKS, '') === said(words).replace(LINK_MARKS, ''))
  const value = oneValue((whole.length > 0 ? whole : cells).flatMap(c => touching(item, c, words)))
  if (item.kind !== 'choice' || value.kind === 'unsure') return value
  return oneValue(cells.flatMap(c => readings(item, c).map(r => r.value)))
}

// ── The AI's part ───────────────────────────────────────────────────────────────────────────────────────────────────

export const BROWSER_POINT_PROMPT = [
  'あなたは会社が登録したサイトの画面を読む係。JSON を1つ受け取り、次の1つの JSON だけを返す。',
  '{"answers":[{"item":<items の番号>,"line":<行の番号>,"words":"<その行にある、答えの文字をそのまま>"}]}',
  'target について、items の答えが書いてある所を page から探す。どの項目も1つずつ返し、書いていない・決めきれない項目は "line":null にする。',
  OPERATOR_OUTSIDE_LINE,
].join('\n')

/** All the AI is given: what it is about, the items and the numbered lines. */
export function pointMaterial(target: string, items: readonly PointItem[], page: PointPage): { target: OutsideValue; items: unknown[]; page: OutsideValue } {
  return {
    target: outsideValue(target),
    items: items.map((item, i) => ({ item: i + 1, label: item.label, ...(item.kind === 'choice' ? { oneOf: item.choices.flatMap(c => c.words) } : item.kind === 'any' ? {} : { kind: item.kind }) })),
    page: { outside: page.lines.map((line, i) => `${i + 1}: ${line.text}`).join('\n') },
  }
}

/** One item's value and the line it was read from (outside text, for the person's screen alone; null when unsure). */
export interface Pointed { value: PointValue; line: string | null }

/** The line as evidence: whole, or the part around the pointed words. */
function evidence(line: string, words: string): string {
  const from = Math.max(0, Math.min(line.indexOf(said(words)) - L.evidence / 2, line.length - L.evidence))
  return line.slice(from, from + L.evidence).replace(LINK_MARKS, '')
}

/**
 * The AI's answer, each place checked against the app's own lines; null when it is not in its form at all. `key`: the
 * answers are those of one thing in a list, so only the table row that names it exactly can give one. A page cut short
 * gives nothing of a table: the row that would make it doubtful may be in what is missing.
 */
export function readPointed(text: string, items: readonly PointItem[], page: PointPage, key?: string): Pointed[] | null {
  let v: unknown
  try { v = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) } catch { return null }
  const given = (v as { answers?: unknown } | null)?.answers
  if (!Array.isArray(given)) return null
  const row = key === undefined ? null : rowNamed(page, key)
  return items.map((item, i) => {
    const own = given.filter(a => (a as { item?: unknown } | null)?.item === i + 1) as Array<{ line?: unknown; words?: unknown }>
    const [a] = own
    const line = own.length === 1 && Number.isSafeInteger(a.line) ? page.lines[(a.line as number) - 1] : undefined
    if (!line || typeof a.words !== 'string' || (line.cells && page.truncated) || (key !== undefined && line !== row)) return { value: { kind: 'unsure' }, line: null }
    // A choice off a row nobody named is read as one line: the row's other cells may be another thing's.
    const byCell = line.cells && (key !== undefined || item.kind !== 'choice')
    const value = byCell ? readRowValue(item, line.cells!, a.words) : readPointedValue(item, line.text, a.words)
    return { value, line: value.kind === 'unsure' ? null : evidence(line.text, a.words) }
  })
}
