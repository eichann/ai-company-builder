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
import { OPERATOR_OUTSIDE_LINE, dateFieldValue, type BrowserPageWords, type MarkedItem, type PageMarks, type MarkedRow } from './browser-browse'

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
 * button, tab, menu and text field give nothing, but for a button in a table's heading (press to sort): its words head the
 * column, and stand in ‹ › as a link's do.
 * `marks`: which words are one table's rows and columns, and one `dl`'s headings and what is said of them, off the elements
 * themselves and never off where they are drawn. A table is laid out among the rows the page draws, with merged cells in every
 * place they reach over; none of its rows is given when one is not whole: a cell that reaches past its last row, columns that do
 * not come out even, two cells in one place, a cell the page's style draws elsewhere, rows it says it does not draw, a table
 * within it, or more than is held. So a row is never made up.
 * `frames`: a frame of the same site is shown, whose words are not here.
 */
const pointScript = (mark: readonly number[] | null) => `(() => {
  const MAX = 30000
  const MARK = ${JSON.stringify(mark)}
  const SKIP = 'script,style,noscript,template,head,button,textarea,datalist,iframe,frame,object,embed,svg,canvas,nav,[role=navigation],[role=button],[role=tab],[role=menu],[role=menubar]'
  const SILENT = 'script,style,noscript,template,head,svg,canvas,datalist'
  const FRAMES = 'iframe,frame,object,embed'
  const PICK = '[role=radio],[role=option],[role=checkbox],[role=switch],[role=menuitemradio],[role=menuitemcheckbox]'
  const ROW = 'tr,[role=row]'
  const HEAD = 'th,[role=columnheader]'
  const CELL = 'td,th,[role=cell],[role=gridcell],[role=columnheader],[role=rowheader]'
  const BLOCKS = 4
  const PIECES = 20
  const COLUMNS = 60
  const places = []
  const tables = new Map()
  const lists = new Map()
  let part = null
  // What the lines leave out without a word is told to the cell and the item it is in.
  const lose = cell => { if (cell) cell.more = true; if (part) part.more = true }
  let run = '', mixed = false, size = 0, top = Infinity, bottom = -Infinity, boxes = []
  const drawn = box => { const r = box.getBoundingClientRect(); if (r.height > 0) { boxes.push(box); top = Math.min(top, r.top); bottom = Math.max(bottom, r.bottom) } }
  const flush = cell => {
    const text = run.replace(/\\s+/g, ' ').trim()
    if (text && !mixed && size <= MAX) {
      const place = { text, cell, top, bottom, line: 0, boxes }
      places.push(place)
      if (cell) cell.places.push(place)
      if (part) part.places.push(place)
      size += text.length + 1
    } else if (text) lose(cell)
    run = ''
    mixed = false
    top = Infinity
    bottom = -Infinity
    boxes = []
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
        if (chosen.length > 1) lose(cell)
        alone(chosen.length === 1 ? chosen[0].text : '', cell, node)
        continue
      }
      if (tag === 'INPUT') {
        // A tick box or radio with no label of its own: the words around it are its choices, so none of them is taken.
        if ((node.type === 'radio' || node.type === 'checkbox') && node.labels.length === 0) mixed = true
        else if (node.type !== 'hidden') lose(cell)
        continue
      }
      const sorts = cell && node.matches('button,[role=button]') && node.closest(HEAD) !== null
      if (!sorts && node.matches(SKIP)) {
        flush(cell)
        if (!node.matches(SILENT) && (node.matches(FRAMES) || (node.value || node.textContent).trim())) lose(cell)
        continue
      }
      const input = tag === 'LABEL' && node.control && (node.control.type === 'radio' || node.control.type === 'checkbox') ? node.control : null
      if (input || node.matches(PICK)) {
        const on = input ? input.checked : (node.getAttribute('aria-checked') || node.getAttribute('aria-selected')) === 'true'
        if (!input && !node.textContent.trim()) mixed = true
        else alone(on ? node.innerText : '', cell, node)
        continue
      }
      const linked = link || sorts || node.matches('a[href],[role=link]')
      // Pieces drawn in one flow are one place, so 「承認」 beside 「未」 is never read alone.
      const isRow = node.matches(ROW), isCell = row && node.matches(CELL)
      const list = tag === 'DT' || tag === 'DD' ? node.closest('dl') : null
      if (list && !lists.has(list)) lists.set(list, { parts: [], whole: true })
      if (list && display.startsWith('inline')) lists.get(list).whole = false
      if (!isRow && !isCell && (display === 'contents' || display.startsWith('inline'))) { walk(node, row, cell, linked); continue }
      flush(cell)
      const around = part
      if (list) {
        part = { term: tag === 'DT', places: [], more: false }
        lists.get(list).parts.push(part)
      }
      if (isRow) {
        for (let outer = cell; outer; outer = outer.row.cell) { outer.row.data = false; outer.row.lays = true }
        const own = { cell, cells: [], data: true, lays: false, el: node }
        const table = node.closest('table,[role=table],[role=grid],[role=treegrid]')
        if (table) {
          if (!tables.has(table)) tables.set(table, [])
          tables.get(table).push(own)
        }
        walk(node, own, cell, linked)
      } else if (isCell) {
        const own = { row, places: [], el: node, more: false }
        row.cells.push(own)
        if (node.rowSpan > 1) row.data = false
        walk(node, null, own, linked)
        flush(own)
      } else walk(node, row, cell, linked)
      flush(cell)
      part = around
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
  const lines = new Map(), boxesOf = new Map()
  const on = (line, p) => boxesOf.set(line, (boxesOf.get(line) || []).concat(p.boxes))
  for (const p of places) {
    const row = rowOf(p)
    if (row) { if (!lines.has(row)) lines.set(row, { row: true, places: row.cells.map(c => c.places.map(x => x.text).join(' ')) }); on(row, p); continue }
    const first = lineOf(p)
    on(first, p)
    if (lines.has(first)) lines.get(first).places.push(p.text)
    else lines.set(first, { row: false, places: [p.text] })
  }
  // A cell's pictures (an icon for a state): the words the page keeps for each, '' for none. A cell without any words may also
  // have one drawn by the page's style alone, so that it is never taken for an empty one.
  const PICTURE = 'img,svg,canvas,object,input[type=image],[role=img]'
  const picturesOf = cell => {
    const all = Array.from(cell.el.querySelectorAll('*'))
    const seen = e => getComputedStyle(e).visibility === 'visible' && (!e.checkVisibility || e.checkVisibility())
    const wordsOf = e => {
      const svg = e.querySelector('title')
      let text = e.getAttribute('alt') || e.getAttribute('aria-label') || (svg && svg.textContent) || ''
      for (let at = e; !text.trim() && cell.el.contains(at); at = at.parentNode) text = at.getAttribute('title') || ''
      return text.replace(/\\s+/g, ' ').trim().slice(0, 100)
    }
    const found = all.filter(e => e.matches(PICTURE) && !e.parentElement.closest(PICTURE) && seen(e))
    if (found.length > 0 || cell.places.length > 0) return found.slice(0, PIECES).map(wordsOf)
    const inks = (e, which) => { const s = getComputedStyle(e, which); return [s.backgroundImage, s.maskImage, s.webkitMaskImage].some(v => String(v).includes('url(')) || (which && !/^(none|normal|["'\\s]*)$/.test(s.content)) }
    return [cell.el, ...all].filter(e => seen(e) && (inks(e) || inks(e, '::before') || inks(e, '::after'))).slice(0, PIECES).map(wordsOf)
  }
  // What belongs together.
  const lineAt = new Map(Array.from(lines.keys()).map((key, i) => [key, i]))
  const linesOf = ps => Array.from(new Set(ps.map(p => lineAt.get(rowOf(p) || lineOf(p))))).sort((a, b) => a - b)
  let laid = 0
  const layOut = (table, rows) => {
    const said = Number(table.getAttribute('aria-rowcount') || rows.length)
    if (said !== rows.length) return null
    const grid = rows.map(() => [])
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r], native = row.el.tagName === 'TR'
      if (row.lays || (native && getComputedStyle(row.el).display !== 'table-row')) return null
      let end = r + 1
      while (end < rows.length && rows[end].el.parentNode === row.el.parentNode) end++
      let at = 0
      for (const c of row.cells) {
        if (c.places.length > PIECES || (native && getComputedStyle(c.el).display !== 'table-cell')) return null
        const over = (own, aria) => (native ? c.el[own] : Number(c.el.getAttribute(aria) || 1))
        while (grid[r][at]) at++
        const rowSpan = over('rowSpan', 'aria-rowspan'), across = over('colSpan', 'aria-colspan')
        const down = rowSpan === 0 ? end - r : rowSpan
        if (!(down >= 1 && across >= 1) || r + down > end || at + across > COLUMNS) return null
        const pieces = c.places.map(p => p.text), pictures = picturesOf(c)
        laid += (pieces.join(' ').length + pictures.join(' ').length + 1) * down * across
        if (laid > MAX) return null
        for (let y = r; y < r + down; y++) for (let x = at; x < at + across; x++) {
          if (grid[y][x]) return null
          grid[y][x] = { pieces, from: y > r ? 'above' : x > at ? 'left' : 'own', head: c.el.matches(HEAD), more: c.more, pictures }
        }
      }
    }
    if (!grid.every(cells => cells.length === grid[0].length && !Array.from(cells).includes(undefined))) return null
    return grid.map((cells, r) => ({ at: linesOf(rows[r].cells.flatMap(c => c.places)), cells: cells.map(c => c.pieces), from: cells.map(c => c.from), head: cells.map(c => c.head), more: cells.map(c => c.more), pictures: cells.map(c => c.pictures) }))
  }
  const itemsOf = parts => {
    const items = []
    let last = null
    for (const p of parts) {
      const pieces = p.places.map(x => x.text)
      laid += pieces.join(' ').length + 1
      if (laid > MAX || pieces.length > PIECES) return null
      if (p.term) {
        if (!last || last.said) items.push(last = { from: [], names: [], values: [], more: false })
        last.names.push(pieces.join(' '))
      } else if (last) { last.said = true; last.values.push(...pieces) }
      else return null
      last.from.push(...p.places)
      last.more = last.more || p.more
    }
    return items.map(i => ({ at: linesOf(i.from), names: i.names, values: i.values, more: i.more }))
  }
  const marks = {
    tables: Array.from(tables, ([table, rows]) => ({ at: linesOf(rows.flatMap(row => row.cells.flatMap(c => c.places))), rows: layOut(table, rows) })),
    lists: Array.from(lists.values(), l => ({ at: linesOf(l.parts.flatMap(p => p.places)), items: l.whole ? itemsOf(l.parts) : null })),
  }
  const frames = Array.from(document.querySelectorAll('iframe, frame')).some(f => {
    const r = f.getBoundingClientRect()
    if (r.width <= 1 || r.height <= 1) return false
    try { return new URL(f.src || 'about:blank', location.href).protocol === 'about:' || new URL(f.src, location.href).host === location.host } catch (e) { return true }
  })
  let shown = null
  if (MARK !== null) {
    for (const old of globalThis.acbMarks || []) old.remove()
    const keys = Array.from(lines.keys())
    const marked = MARK.map(i => boxesOf.get(keys[i]) || [])
    const first = (marked[0] || [])[0]
    if (first) (first.startContainer ? first.startContainer.parentElement : first).scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    globalThis.acbMarks = []
    shown = marked.map(boxes => {
      const at = boxes.map(b => b.getBoundingClientRect())
      if (at.length === 0) return false
      const edge = (side, pick) => pick(...at.map(r => r[side]))
      const [x, y, right, foot] = [edge('left', Math.min) - 6, edge('top', Math.min) - 6, edge('right', Math.max) + 6, edge('bottom', Math.max) + 6]
      const box = document.createElement('div')
      box.style.cssText = 'all:initial;position:fixed;box-sizing:border-box;border:3px solid #e11d48;border-radius:6px;pointer-events:none;z-index:2147483647;left:' + x + 'px;top:' + y + 'px;width:' + (right - x) + 'px;height:' + (foot - y) + 'px'
      document.documentElement.append(box)
      globalThis.acbMarks.push(box)
      return y >= 0 && foot <= innerHeight
    })
  }
  return JSON.stringify({ lines: Array.from(lines.values()), truncated: size > MAX, frames, marks, ...(shown ? { shown } : {}) })
})()`
export const BROWSER_POINT_SCRIPT = pointScript(null)
/**
 * The same, with a frame drawn around each of `lines` (their places in `BrowserPageWords.lines`) and the first brought into
 * view: for a picture of a page nobody else uses and that is closed after it. The words come back too, to tell that the lines
 * are still the ones that were read, and which of the lines the picture holds (`readMarkedShown`).
 */
export const browserPointMarkScript = (lines: readonly number[]): string => pointScript(lines.filter(Number.isSafeInteger))
export function readMarkedShown(answer: unknown): boolean[] {
  try {
    const { shown } = JSON.parse(String(answer)) as { shown?: unknown }
    return Array.isArray(shown) ? shown.map(s => s === true) : []
  } catch { return [] }
}

export function readBrowserPageWords(answer: unknown): BrowserPageWords | null {
  try {
    const v = JSON.parse(String(answer)) as Partial<BrowserPageWords> | null
    const ok = Array.isArray(v?.lines) && v.lines.every(l => Array.isArray(l?.places) && l.places.every(p => typeof p === 'string'))
    if (!ok || v.lines!.reduce((n, l) => n + l.places.join('').length, 0) > 60_000) return null
    const marks = v.marks === undefined ? undefined : readMarks(v.marks, v.lines!.length)
    if (marks === null) return null
    return { lines: v.lines!.map(l => ({ row: l.row === true, places: [...l.places] })), truncated: v.truncated !== false, frames: v.frames !== false, ...(marks ? { marks } : {}) }
  } catch { return null }
}

const FROM: ReadonlySet<unknown> = new Set(['own', 'left', 'above'])
/** The marks as the script gives them, or null when anything of them is in another shape. */
function readMarks(v: unknown, lines: number): PageMarks | null {
  const list = <T>(x: unknown, is: (t: T) => boolean): x is T[] => Array.isArray(x) && x.every(is)
  const text = (x: unknown) => typeof x === 'string'
  const at = (x: unknown) => list(x, (i: number) => Number.isSafeInteger(i) && i >= 0 && i < lines)
  const row = (r: MarkedRow | null, width: number) => at(r?.at) && list(r!.cells, c => list(c, text)) && r!.cells.length === width
    && list(r!.from, f => FROM.has(f)) && r!.from.length === width && list(r!.head, h => typeof h === 'boolean') && r!.head.length === width
    && list(r!.more, h => typeof h === 'boolean') && r!.more.length === width && list(r!.pictures, p => list(p, text)) && r!.pictures.length === width
  const m = v as PageMarks | null
  const ok = list(m?.tables, (t: PageMarks['tables'][number] | null) => at(t?.at) && (t!.rows === null || list(t!.rows, (r: MarkedRow | null) => row(r, t!.rows![0]?.cells?.length))))
    && list(m!.lists, (l: PageMarks['lists'][number] | null) => at(l?.at) && (l!.items === null || list(l!.items, (i: MarkedItem | null) => at(i?.at) && list(i!.names, text) && list(i!.values, text) && typeof i!.more === 'boolean')))
  return ok && JSON.stringify(m).length <= 400_000 ? m : null
}

// ── Reading a value where the AI pointed ────────────────────────────────────────────────────────────────────────────

/**
 * Compared in one form: full-width letters and digits as the narrow ones, every kind of dash as one, brackets as outside
 * text shows them. A sign that only holds a digit (①, ², ½, ㏠) stays as it is: 1200① is never 12001.
 */
export const said = (s: string): string => outsideValue(s.replace(/[^\p{No}\p{Nl}\p{So}]+/gu, run => run.normalize('NFKC')).replace(/[\u2010-\u2015\u2212]/g, '-')).outside.replace(/\s+/g, ' ').trim()

export const CELLS = ' | '
const LINK_MARKS = /[‹›]/g
/** A line as the AI is shown it and as its answer is checked; `cells`: a table row's, else null; `at`: its place in `BrowserPageWords.lines`. */
export interface PointLine { text: string; cells: string[] | null; at: number }
/** `truncated`: more was there than is held. `marks`: `BrowserPageWords.marks`, with these lines' own places; never the AI's. */
export interface PointPage { lines: PointLine[]; truncated: boolean; marks?: PageMarks }
export function pointPage(words: Pick<BrowserPageWords, 'lines' | 'truncated' | 'marks'>): PointPage {
  const lines = words.lines.map((l, at) => {
    const places = l.places.map(said)
    return { text: (l.row ? places : places.filter(p => p !== '')).join(CELLS).trim(), cells: l.row ? places : null, at }
  })
  const kept = lines.flatMap((l, i) => (l.text.replace(/[ |]/g, '') !== '' ? [i] : []))
  const place = new Map(kept.map((line, i) => [line, i]))
  const at = (was: readonly number[]) => was.flatMap(i => place.get(i) ?? [])
  const marks = words.marks && {
    tables: words.marks.tables.map(t => ({ at: at(t.at), rows: t.rows && t.rows.map(r => ({ ...r, at: at(r.at), cells: r.cells.map(c => c.map(said)) })) })),
    lists: words.marks.lists.map(l => ({ at: at(l.at), items: l.items && l.items.map(i => ({ ...i, at: at(i.at), names: i.names.map(said), values: i.values.map(said) })) })),
  }
  return { lines: kept.map(i => lines[i]), truncated: words.truncated, ...(marks ? { marks } : {}) }
}

export interface Span { from: number; to: number }
export function spansOf(line: string, words: string): Span[] {
  const found: Span[] = []
  for (let at = line.indexOf(words); words !== '' && at >= 0; at = line.indexOf(words, at + 1)) found.push({ from: at, to: at + words.length })
  return found
}

/** One answer the line gives, and where it stands on it. */
type Reading = Span & { value: PointValue }

/** Whole: never the middle of something longer (R-2026-12-24, 2026-12-24-001). */
const DATE_RE = /(?<![\p{Script=Latin}\p{N}_./:@%+-])\d{4} ?(?:[-/.]|年) ?\d{1,2} ?(?:[-/.]|月) ?\d{1,2}(?![\p{N}_/@%+-]|(?!T\d{2}:)\p{Script=Latin}|[.,:]\p{N})/gu
const TIME_RE = /(?<![\p{N}:])\d{1,2}:\d{2}(?::\d{2})?(?![\p{N}:])/gu

/** All that is written in one go with a digit in it: letters, digits and what joins them. A number or an identifier is the whole of one. */
const RUN_RE = /[\p{Script=Latin}\p{N}](?:[\p{Script=Latin}\p{N}_.,/@+-]*[\p{Script=Latin}\p{N}])?/gu
/** 1.200 is none: a thousand and more in some countries' writing, one and a bit in others'. */
const NUMBER = /^(?![1-9]\d{0,2}\.\d{3}$)(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/
const CODE = new RegExp(`^(?=.*\\d)[A-Za-z0-9][A-Za-z0-9_-]{0,${L.code - 1}}$`)
/** Digits a number would lose something of: a leading zero (0012), or more of them than a number holds. */
const digitsAsWritten = (digits: string) => /^0\d/.test(digits) || digits.replace('.', '').length > L.digits

// What may stand right beside a value without changing it. Anything else there (a unit of scale, %, ▲, a range, another
// word) is not explained, and the value is not taken: these lists only let through, so what nobody thought of stops.
/** Brackets, bullets and a heading's end before it. ( is not here: (1,200) is a negative in accounts. */
const OPENS = /(?:[‹「『〔・●•■◆★#№:=]|(?<!\p{L})No\.)$/iu
const CLOSES = /^[)›」』〕。、;,](?!\d)|^[.:](?= |$)|^\((?!\d)/
/** Counted one by one, so the number is as it is. */
const UNIT = /^(?:円|個|件|名|人|点|枚|台|本|冊|部|回|箱)/
const PARTICLE = /^(?:です|でした|でございます|を|は|が|の|に|と|で)/

/** How far beside a value is looked at (a heading is far shorter), so a very long line costs no more. */
const BESIDE = 300

/** Words stuck to a number that say which one it is, not how to read it. */
const SAYS_WHICH = /(?:税込み?|税抜き?|税別)$/
/** A place (a cell, or a block beside it) that is only marks says nothing when they are these (a tick, a circle, a bullet). */
const PLAIN_MARKS = /^[○◯◎●•・■□◆◇★☆✓✔☑✕ ]+$/u
const ONLY_MARKS = /^[^\p{L}\p{N}]+$/u
const CURRENCY = /^[¥$€£]$/

/**
 * A scale written anywhere in a place's words: 千円（税抜）, 千円/月, 【千円】, 単位：千円, 売上高（百万円）, 税率(%). None where a digit
 * is right before it, which makes it a number of its own (10%, 3万円コース), nor in a name (千葉県, 万年筆).
 */
const SCALE = /(?<![\p{N}十百千万億兆] ?)(?:[十百千万億兆]+(?:[円個件名人点枚台本冊部回箱]|[\p{Script=Katakana}\p{Script=Latin}]|(?!\p{L}))|[%‰])/u
/** The same as the whole of the place after a number, with a counter nobody listed (千株, 3 | 割). */
const SCALE_ALONE = /^\(?[十百千万億兆割]+\p{L}{0,2}\)?$/u

const written = (places: readonly string[]) => places.map(p => p.trim()).filter(p => p !== '')

/**
 * What stands before `at` on its own place; `signs`: the nearest place before that with anything in it is a sign of its own
 * (▲ | 1,200, マイナス | 1,200, - | ¥ | 1,200); `scaled`: a scale is written before it (売上高（千円） | 1,200).
 */
function placeBefore(line: string, at: number): { text: string; signs: boolean; scaled: boolean } {
  const places = line.slice(Math.max(0, at - BESIDE), at).split(/ \| ?/)
  const text = places.pop() as string
  const scaled = [...places, text].some(p => SCALE.test(p))
  if (text.trim() !== '' && !/^ *[¥$€£] *$/.test(text)) return { text, signs: false, scaled }
  const next = written(places).filter(p => !CURRENCY.test(p)).at(-1) ?? ''
  return { text, signs: /マイナス$/.test(next) || (ONLY_MARKS.test(next) && !PLAIN_MARKS.test(next) && !/^[:=]$/.test(next)), scaled }
}

/** Whether the places after a number leave it as it is: in the nearest with anything in it no scale and no sign, a dash only when no number follows it (a range; else 「none」). */
function placesAfterPlain(places: readonly string[]): boolean {
  const [t = '', then = ''] = written(places)
  if (SCALE.test(t) || SCALE_ALONE.test(t)) return false
  return !ONLY_MARKS.test(t) || PLAIN_MARKS.test(t) || CURRENCY.test(t) || (t === '-' && !/^\W{0,2}\d/.test(then))
}

/** Nothing unexplained before a value: `text` is what is left of its place (for a number, without its sign and currency). */
function explainedBefore(text: string, label: string, code: boolean): boolean {
  const spaced = text === '' || text.endsWith(' ')
  const t = text.trimEnd()
  if (t === '') return true
  if (OPENS.test(t) || (code && t.endsWith('('))) return !/\d ?.$/.test(t)
  // The end of a sentence or of a bracket; one with digits in it may be the value's own beginning: (03) 1234.
  if (/[)›」』〕。、;,]$/.test(t)) return !/\d[^(]{0,20}.$/.test(t)
  if (/\p{L}$/u.test(t)) {
    if (spaced) return !/マイナス$/.test(t)
    if (!code && SAYS_WHICH.test(t)) return true
    const heading = [t, t.replace(/[はが]$/, '')].find(h => label !== '' && h.endsWith(label))
    return heading !== undefined && !/[\p{L}\p{N}]$/u.test(heading.slice(0, -label.length))
  }
  // A sign apart from an identifier says nothing of it; digits there may be its own beginning (03 1234, 03 - 1234).
  return code && spaced && !/\p{N}[^\p{L}\p{N}]*$/u.test(t)
}

/** Nothing unexplained after a value; `rest`: the line from its end on. */
function explainedAfter(rest: string, code: boolean): boolean {
  const [text, ...places] = rest.slice(0, BESIDE).split(/ ?\| /)
  const unit = code ? null : UNIT.exec(text.trimStart())
  const after = unit ? text.trimStart().slice(unit[0].length) : text
  if (after.trim() === '') return code || placesAfterPlain(places)
  if (CLOSES.test(after) || PARTICLE.test(after)) return true
  if (!after.startsWith(' ')) return false
  const apart = after.trimStart()
  if (code) return !/^[^\p{L}\p{N}]*\p{N}/u.test(apart)
  return CLOSES.test(apart) || /^[‹「『〔]/.test(apart) || PARTICLE.test(apart) || (unit !== null && /^\p{L}/u.test(apart))
}

/** The number written there with its sign; null when anything beside it is not explained or it cannot be held as written. */
function numberAt(line: string, at: Span, label: string): number | null {
  const run = line.slice(at.from, at.to)
  if (!NUMBER.test(run) || digitsAsWritten(run.replace(/,/g, ''))) return null
  // 第1042号: the pair says a number of its own.
  const pair = line[at.from - 1] === '第' && line[at.to] === '号'
  const { text, signs, scaled } = placeBefore(line, at.from - (pair ? 1 : 0))
  // -1,200 -¥1,200 ¥-1,200; a dash apart from its number is a minus only where nothing is before it.
  const m = /(?:(-)( ?))?(?:([¥$€£]) ?(-)?)?$/.exec(text) as RegExpExecArray
  const own = text.slice(0, m.index)
  // A currency begins a number whatever word is before it (残高¥1,200), but for a letter that makes it another one (A$).
  const before = m[3] && !m[1] && /\p{L}$/u.test(own) && !/\p{Script=Latin}$/u.test(own) ? `${own} ` : own
  const minus = m[1] ?? m[4]
  if (signs || scaled || (m[1] && m[4]) || !explainedBefore(before, label, false)) return null
  if (m[1] && /[\p{L}\p{N}]$/u.test(before)) return null
  if (m[2] === ' ' && !/^$|[:=] ?$/.test(before)) return null
  if (!explainedAfter(line.slice(at.to + (pair ? 1 : 0)), false)) return null
  const value = Number(run.replace(/,/g, '')) * (minus ? -1 : 1) || 0
  return String(value).includes('e') ? null : value
}

function codeAt(line: string, at: Span, label: string): string | null {
  const run = line.slice(at.from, at.to)
  // Digits alone are an identifier only where a number would lose something of them.
  if (!CODE.test(run) || (/^\d+$/.test(run) && !digitsAsWritten(run))) return null
  const { text, signs } = placeBefore(line, at.from)
  // A sign of its own cell takes nothing from an identifier but one of digits alone.
  return !(signs && /^\d+$/.test(run)) && explainedBefore(text, label, true) && explainedAfter(line.slice(at.to), true) ? run : null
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

/** The choice whose words `text` says as the whole of it, but for when it was and marks around them; null: none, or something else is there too. */
export const choiceSaid = (choices: Extract<PointItem, { kind: 'choice' }>['choices'], text: string): string | null => choiceOf({ label: '', kind: 'choice', choices }, text)

/** Only when something was (a date, a time): it says nothing of its own. */
export const saysWhen = (text: string): boolean => WHEN_ONLY.test(text)
/** What a list that can be sorted draws beside a heading. */
const SORT_MARKS = /[▲▼△▽▴▾↑↓↕⇅]/g
/** A heading as it is compared: without the marks around it (a link's and a sorted list's too) and the colon after it. */
export const headingSaid = (text: string): string => said(text).replace(MARKS, ' ').replace(LINK_MARKS, ' ').replace(SORT_MARKS, ' ').replace(/\s+/g, ' ').trim().replace(/ ?:$/, '')

const spanOf = (m: RegExpMatchArray): Span => ({ from: m.index as number, to: (m.index as number) + m[0].length })

const datesOf = (line: string, label: string): Reading[] => [...line.matchAll(DATE_RE)].flatMap(m => {
  const value = dateFieldValue('date', m[0])
  const { text } = placeBefore(line, m.index)
  // 営業2026-12-24 may be an identifier; 2026年 is a date whatever is before it.
  const whole = m[0].includes('年') || !/\p{L}$/u.test(text) || explainedBefore(text, label, true)
  return value && whole ? [{ ...spanOf(m), value: { kind: 'date' as const, value } }] : []
})

/** Every run with a digit in it that is no date or time, each read or `unsure`: one not explained beside the value makes the whole unsure. */
function runsOf(item: PointItem, line: string): Reading[] {
  const label = said(item.label)
  const whens = [DATE_RE, TIME_RE].flatMap(re => [...line.matchAll(re)].map(spanOf))
  return [...line.matchAll(RUN_RE)].filter(m => /\p{N}/u.test(m[0])).map(m => {
    const s = spanOf(m)
    return /^No\.\d/i.test(m[0]) ? { from: s.from + 3, to: s.to } : s
  }).filter(s => !whens.some(w => w.from < s.to && s.from < w.to)).map(s => {
    const number = numberAt(line, s, label)
    const code = item.kind === 'any' ? codeAt(line, s, label) : null
    return { ...s, value: number !== null ? { kind: 'number', value: number } : code !== null ? { kind: 'code', value: code } : { kind: 'unsure' } }
  })
}

/** Everything on the line that could answer the item, and what stands there unread. */
function readings(item: PointItem, line: string): Reading[] {
  switch (item.kind) {
    case 'number': return runsOf(item, line)
    case 'date': return datesOf(line, said(item.label))
    case 'choice': {
      const value = choiceOf(item, line)
      return value === null ? [] : [{ from: 0, to: line.length, value: { kind: 'choice', value } }]
    }
    case 'any': return [...runsOf(item, line), ...datesOf(line, said(item.label))]
  }
}

/** The item's value where the AI pointed: exactly one reading touching the words it named, else unsure. */
function readPointedValue(item: PointItem, line: string, words: string): PointValue {
  return oneValue(touching(item, line, words))
}
function touching(item: PointItem, line: string, words: string): PointValue[] {
  const named = spansOf(line, said(words))
  // Overlapping, not only within: words cut short (承認 of 未承認, 100 of 1,100) lead to what the line really says there.
  return readAt(readings(item, line), named)
}
const readAt = (all: readonly Reading[], named: readonly Span[]) => all.filter(r => named.some(n => n.from < r.to && r.from < n.to)).map(r => r.value)
const oneValue = (found: PointValue[]): PointValue => (new Set(found.map(v => JSON.stringify(v))).size === 1 ? found[0] : { kind: 'unsure' })

/** The one table row with a cell that is exactly `key` (never one that only names it among other words), or null: none or several. */
function rowNamed(page: PointPage, key: string): PointLine | null {
  const k = said(key)
  const rows = k === '' ? [] : page.lines.filter(l => l.cells?.some(c => c.replace(LINK_MARKS, '') === k))
  return rows.length === 1 ? rows[0] : null
}

/**
 * A value of a table row, off the cell that is exactly the pointed words before one that only has them in it (7 beside
 * 2027/2/3), read on the row as it stands: what its neighbour cells say of it (千円, ▲, a range) counts. A choice is a cell's
 * own, and only when no other cell of the row says another one.
 */
function readRowValue(item: PointItem, cells: readonly string[], words: string): PointValue {
  const w = said(words)
  if (item.kind === 'choice') {
    const value = oneValue(cells.flatMap(c => touching(item, c, words)))
    return value.kind === 'unsure' ? value : oneValue(cells.flatMap(c => readings(item, c).map(r => r.value)))
  }
  const whole = cells.some(c => c.replace(LINK_MARKS, '') === w.replace(LINK_MARKS, ''))
  let from = 0
  const named = cells.flatMap(c => {
    const at = from
    from += c.length + CELLS.length
    if (whole) return c.replace(LINK_MARKS, '') === w.replace(LINK_MARKS, '') ? [{ from: at, to: at + c.length }] : []
    return spansOf(c, w).map(s => ({ from: s.from + at, to: s.to + at }))
  })
  return oneValue(readAt(readings(item, cells.join(CELLS)), named))
}

/** The value a cell of a file holds, the cell alone. */
export const readCell = (item: PointItem, cell: string): PointValue => oneValue(readings(item, said(cell)).map(r => r.value))
/** A scale is written in these words (千円, 単位：百万円, %): the numbers beside them are not what they seem. */
export const saysScale = (text: string): boolean => SCALE.test(said(text))

// ── The AI's part ───────────────────────────────────────────────────────────────────────────────────────────────────

export const BROWSER_POINT_PROMPT = [
  'あなたは会社が登録したサイトの画面を読む係。JSON を1つ受け取り、次の1つの JSON だけを返す。',
  '{"answers":[{"item":<items の番号>,"line":<行の番号>,"words":"<その行にある、答えの文字をそのまま>","altered":<true か false>}]}',
  'target について、items の答えが書いてある所を page から探す。どの項目も1つずつ返し、書いていない・決めきれない項目は "line":null にする。',
  '"altered" は、書いてある数字そのままでは本当の値にならない時に true：桁や符号を変える断り（千円・百万円・減った物など）が、見出しや表の外を含め、その数字にかかっている。',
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
export function evidence(line: string, words: string): string {
  const from = Math.max(0, Math.min(line.indexOf(said(words)) - L.evidence / 2, line.length - L.evidence))
  return line.slice(from, from + L.evidence).replace(LINK_MARKS, '')
}

/** A line the AI pointed at and the words on it. */
export interface PointedPlace { line: PointLine; words: string; plain: boolean }
/** Where the AI pointed for each item (null: nowhere, twice, or no such line); null when its answer is not in its form at all. `plain`: its word that nothing changes how a number there is read. */
export function pointedPlaces(text: string, items: number, page: PointPage): Array<PointedPlace | null> | null {
  let v: unknown
  try { v = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) } catch { return null }
  const given = (v as { answers?: unknown } | null)?.answers
  if (!Array.isArray(given)) return null
  return Array.from({ length: items }, (_, i) => {
    const own = given.filter(a => (a as { item?: unknown } | null)?.item === i + 1) as Array<{ line?: unknown; words?: unknown; altered?: unknown }>
    const [a] = own
    const line = own.length === 1 && Number.isSafeInteger(a.line) ? page.lines[(a.line as number) - 1] : undefined
    return line && typeof a.words === 'string' ? { line, words: a.words, plain: a.altered === false } : null
  })
}

/**
 * The AI's answer, each place checked against the app's own lines; null when it is not in its form at all. `key`: the
 * answers are those of one thing in a list, so only the table row that names it exactly can give one. A page cut short
 * gives nothing of a table: the row that would make it doubtful may be in what is missing.
 * A number also needs the AI's word that nothing on the page changes how it is read (売上（千円） over its column): it can only
 * say no with it, never give another value.
 */
export function readPointed(text: string, items: readonly PointItem[], page: PointPage, key?: string): Pointed[] | null {
  const places = pointedPlaces(text, items.length, page)
  const row = key === undefined ? null : rowNamed(page, key)
  return places && items.map((item, i) => {
    const a = places[i]
    if (!a || (a.line.cells && page.truncated) || (key !== undefined && a.line !== row)) return { value: { kind: 'unsure' }, line: null }
    const { line } = a
    // A choice off a row nobody named is read as one line: the row's other cells may be another thing's.
    const byCell = line.cells && (key !== undefined || item.kind !== 'choice')
    const value = byCell ? readRowValue(item, line.cells!, a.words) : readPointedValue(item, line.text, a.words)
    if (value.kind === 'number' && !a.plain) return { value: { kind: 'unsure' }, line: null }
    return { value, line: value.kind === 'unsure' ? null : evidence(line.text, a.words) }
  })
}
