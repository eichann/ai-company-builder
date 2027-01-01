/**
 * Reading a value off outside material (a site's page; later a file's rows) with an AI that only **points**: it is shown
 * numbered lines and answers which line and which words on it hold each asked item. The app reads the value from its own copy
 * of that line, so nothing the AI (or a text talking to it) writes can become a value; what cannot be read for certain is
 * 「分からない」 (`unsure`), never a guess. Which page or file, who asks and what happens with a value are the callers'.
 *
 * A value off a page goes on as it is written there, whatever it looks like: which words are the answer, and whether they
 * mean what they say, is the AI's judgment (12/27: the rules on what may stand beside a value stopped 12/24, 3時間 and names,
 * and caught nothing the AI had not). Only a plain number (1,200円) and a whole date are put in one form. A wrong row cannot be
 * noticed here: the line a value came from is handed back for the person's screen (`line`), never for a record or an AI.
 * A cell of a file is a number or a day only when it is the whole of it (`wholeNumber`, `wholeDay`).
 *
 * No site word and no business word. Pure.
 */
import { outsideValue, type OutsideValue } from '../../shared/core/outside-text'
import { OPERATOR_OUTSIDE_LINE, dateFieldValue, type BrowserPageWords, type MarkedItem, type PageMarks, type MarkedRow, type PlaceWhole } from './browser-browse'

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
  /** Anything else, letter for letter as the page has it (a name, 12/24, 営業-1042). */
  | { kind: 'text'; value: string }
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
 * `whole`, beside a line's places: which of them an element of the page holds as one value (`PlaceWhole`), for what may not be
 * cut out of a longer one. A line break, another block or anything left out beside the words takes it away.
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
  let lost = 0
  // What the lines leave out without a word is told to the cell and the item it is in.
  const lose = cell => { lost++; if (cell) cell.more = true; if (part) part.more = true }
  let run = '', mixed = false, size = 0, top = Infinity, bottom = -Infinity, boxes = []
  const drawn = box => { const r = box.getBoundingClientRect(); if (r.height > 0) { boxes.push(box); top = Math.min(top, r.top); bottom = Math.max(bottom, r.bottom) } }
  const flush = cell => {
    const text = run.replace(/\\s+/g, ' ').trim()
    if (text && !mixed && size <= MAX) {
      const place = { text, cell, top, bottom, line: 0, boxes }
      places.push(place)
      if (cell) cell.places.push(place)
      if (part) { part.places.push(place); if (!part.term) place.of = part }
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
      const first = places.length, lostBefore = lost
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
      if (places.length === first + 1 && lost === lostBefore) places[first].block = true
    }
  }
  if (document.body) { walk(document.body, null, null, false); flush(null) }
  const wholeOf = p => {
    const held = p.cell || p.of
    if (held) return held.places.length === 1 && !held.more ? 'unit' : null
    return p.block ? 'block' : null
  }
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
    if (row) { if (!lines.has(row)) lines.set(row, { row: true, places: row.cells.map(c => c.places.map(x => x.text).join(' ')), whole: row.cells.map(c => (c.more ? null : 'unit')) }); on(row, p); continue }
    const first = lineOf(p)
    on(first, p)
    if (!lines.has(first)) lines.set(first, { row: false, places: [], whole: [] })
    lines.get(first).places.push(p.text)
    lines.get(first).whole.push(wholeOf(p))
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
    return { lines: v.lines!.map(l => ({ row: l.row === true, places: [...l.places], ...(Array.isArray(l.whole) ? { whole: l.places.map((_, i) => readWhole(l.whole![i])) } : {}) })), truncated: v.truncated !== false, frames: v.frames !== false, ...(marks ? { marks } : {}) }
  } catch { return null }
}

const readWhole = (v: unknown): PlaceWhole => (v === 'unit' || v === 'block' ? v : null)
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
/** The marks a link's words are shown between. */
export const LINK_MARKS = /[‹›]/g
/** A line as the AI is shown it and as its answer is checked; `cells`: a table row's, else null; `at`: its place in `BrowserPageWords.lines`. */
export interface PointLine { text: string; cells: string[] | null; at: number; /** What the page's elements hold whole here; `headed`: only as the value after its heading. */ wholes: Array<{ text: string; headed: boolean }>; /** `text` before it was put in one form to be compared. */ raw: string }
/** `truncated`: more was there than is held. `marks`: `BrowserPageWords.marks`, with these lines' own places; never the AI's. */
export interface PointPage { lines: PointLine[]; truncated: boolean; marks?: PageMarks }
export function pointPage(words: Pick<BrowserPageWords, 'lines' | 'truncated' | 'marks'>): PointPage {
  const lines = words.lines.map((l, at) => {
    const places = l.places.map(said)
    // A block's words by themselves say nothing of where they end (the next block may be the rest of a name): only after a
    // heading, and with nothing beside them.
    const alone = places.filter(p => p !== '').length === 1
    const wholes = places.flatMap((text, i) => {
      const is = l.whole?.[i]
      return is === 'unit' || (is === 'block' && alone) ? [{ text, headed: is === 'block' }] : []
    })
    return { wholes, text: (l.row ? places : places.filter(p => p !== '')).join(CELLS).trim(), cells: l.row ? places : null, at, raw: l.places.join(CELLS) }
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

/** Whole: never the middle of something longer (R-2026-12-24, 2026-12-24-001). */
const DATE_RE = /(?<![\p{Script=Latin}\p{N}_./:@%+-])\d{4} ?(?:[-/.]|年) ?\d{1,2} ?(?:[-/.]|月) ?\d{1,2}(?![\p{N}_/@%+-]|(?!T\d{2}:)\p{Script=Latin}|[.,:]\p{N})/gu

/** All that is written in one go with a digit in it: letters, digits and what joins them. A number or an identifier is the whole of one. */
const RUN_RE = /[\p{Script=Latin}\p{N}](?:[\p{Script=Latin}\p{N}_.,/@+-]*[\p{Script=Latin}\p{N}])?/gu
/** 1.200 is none: a thousand and more in some countries' writing, one and a bit in others'. */
const NUMBER = /^(?![1-9]\d{0,2}\.\d{3}(?!\d))(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/
const CODE = new RegExp(`^(?=.*\\d)[A-Za-z0-9][A-Za-z0-9_-]{0,${L.code - 1}}$`)
/** Digits a number would lose something of: a leading zero (0012), or more of them than a number holds. */
const digitsAsWritten = (digits: string) => /^0\d/.test(digits) || digits.replace('.', '').length > L.digits
/** The number a run of digits, commas and a point writes; null when it writes none, or one that cannot be held as written. */
export function numberOf(run: string): number | null {
  const digits = run.replace(/,/g, '')
  return !NUMBER.test(run) || digitsAsWritten(digits) || String(Number(digits)).includes('e') ? null : Number(digits)
}

/** Counted one by one, so the number is as it is. */
const UNIT = /^(?:円|個|件|名|人|点|枚|台|本|冊|部|回|箱)/

/**
 * A scale written anywhere in a cell's words: 千円（税抜）, 千円/月, 【千円】, 単位：千円, 売上高（百万円）, 税率(%). None where a digit
 * is right before it, which makes it a number of its own (10%, 3万円コース), nor in a name (千葉県, 万年筆).
 */
const SCALE = /(?<![\p{N}十百千万億兆] ?)(?:[十百千万億兆]+(?:[円個件名人点枚台本冊部回箱]|[\p{Script=Katakana}\p{Script=Latin}]|(?!\p{L}))|[%‰])/u

/**
 * What may stand beside a choice's words in their row: when it was (a whole date, a month and day, a day with its time,
 * a time, a weekday), in brackets or not. Never 1/2 alone: it may be "one of two".
 */
const WHEN = String.raw`(?:\d{4} ?[-/.年] ?\d{1,2} ?[-/.月] ?\d{1,2} ?日?|\d{1,2}月 ?\d{1,2}日|\d{1,2}/\d{1,2}(?= \d{1,2}:\d{2})|\d{1,2}:\d{2}(?::\d{2})?|\([日月火水木金土]\))`
const WHEN_ONLY = new RegExp(`^ ?(?:${WHEN}(?: ${WHEN}|\\([日月火水木金土]\\))*|\\(${WHEN}(?: ${WHEN})*\\))? ?$`)

/** Marks a page draws around a state (●, 【】 as 〔〕, a full stop): they say nothing. No letter, and no mark that means "not chosen". */
const MARKS = /[●•・■◆★〔〕「」『』。]/g

/** The choice whose words `text` says as the whole of it, but for when it was and marks around them; null: none, or something else is there too (承認 | 未). */
export function choiceSaid(choices: Extract<PointItem, { kind: 'choice' }>['choices'], text: string): string | null {
  const onlyWhen = (s: string) => s.split('|').every(place => WHEN_ONLY.test(place.replace(MARKS, ' ').replace(/\s+/g, ' ').trim()))
  const found = choices.filter(c => c.words.map(said).some(w => spansOf(text, w).some(s => onlyWhen(text.slice(0, s.from)) && onlyWhen(text.slice(s.to)))))
  return new Set(found.map(c => c.value)).size === 1 ? found[0].value : null
}

/** Only when something was (a date, a time): it says nothing of its own. */
export const saysWhen = (text: string): boolean => WHEN_ONLY.test(text)
/** What a list that can be sorted draws beside a heading. */
const SORT_MARKS = /[▲▼△▽▴▾↑↓↕⇅]/g
/** A heading as it is compared: without the marks around it (a link's and a sorted list's too) and the colon after it. */
export const headingSaid = (text: string): string => said(text).replace(MARKS, ' ').replace(LINK_MARKS, ' ').replace(SORT_MARKS, ' ').replace(/\s+/g, ' ').trim().replace(/ ?:$/, '')

/** A scale is written in these words (千円, 単位：百万円, %): the numbers beside them are not what they seem. */
export const saysScale = (text: string): boolean => SCALE.test(said(text))

/** Not the middle of something longer: 1042 of R-1042 and of 営業-1042, 200 of 1,200, 300 of -300, ¥300 of -¥300, 300 of ▲300, nor 300 of a (300) that is all its place says. */
function standsWhole(line: string, at: Span): boolean {
  const within = [...line.matchAll(RUN_RE)].some(m => [at.from, at.to].some(edge => m.index < edge && edge < m.index + m[0].length))
  const alnum = /[\p{Script=Latin}\p{N}]/u
  const signed = /(?:-|[▲△] ?)(?:\p{Sc} ?)?$/u.test(line.slice(0, at.from)) && /^\p{Sc}? ?\d/u.test(line.slice(at.from, at.to))
  const enclosed = /(?:^|[|:]) ?\((?:\p{Sc} ?)?$/u.test(line.slice(0, at.from)) && /^ ?円?\) ?(?:\||$)/.test(line.slice(at.to)) && plainNumber(line.slice(at.from, at.to)) !== null
  return !within && !signed && !enclosed && !(line[at.from - 1] === '-' && alnum.test(line[at.from])) && !(line[at.to] === '-' && alnum.test(line[at.to - 1]))
}

/** The part of `raw` that reads as `words` and stands there whole, letter for letter as it is there; null: not found again. */
function rawWords(raw: string, words: string): string | null {
  // A letter with what is written onto it (ｶﾞ, か and its mark), which is one in the compared form.
  const bits = raw.match(/[\s\S][\p{M}\uFF9E\uFF9F]*/gu) ?? []
  const beside = (from: number, to?: number) => bits.slice(from, to).join('').split(/(\s+)/).map(t => (/^\s/.test(t) ? ' ' : said(t))).join('')
  for (let i = 0; i < bits.length; i++) {
    let part = ''
    for (let k = i; k < bits.length; k++) {
      part += bits[k]
      const is = said(part)
      if (is === words && part.trim() === part) {
        const before = beside(0, i)
        if (standsWhole(before + words + beside(k + 1), { from: before.length, to: before.length + words.length })) return part
        break
      }
      if (!words.startsWith(is)) break
    }
  }
  return null
}

/** A number and nothing else but its currency and a counter; digits alone are one only when it holds them as they are (0012 and 1.10 it does not). */
const PLAIN_NUMBER = new RegExp(`^(?:(-)?¥ ?|¥ ?(-)|(-))?(${NUMBER.source.slice(1, -1)}) ?(${UNIT.source.slice(1)})?$`)
function plainNumber(words: string): number | null {
  const run = PLAIN_NUMBER.exec(words)?.[4]
  // Digits by themselves may be no amount: one that would be written otherwise (1.10) stays as it is.
  return run === words && !run.includes(',') && String(Number(run)) !== run ? null : wholeNumber(words)
}
/** A cell's own words: without the marks the page's reading puts around a link's. Two links in one cell are two things, and stay marked. */
const cellWords = (cell: string): string => said(cell).replace(/^([^‹›]*)‹([^‹›]*)›([^‹›]*)$/, '$1$2$3').trim()
/** The number `cell` is the whole of, with its sign, currency and counter (-¥1,200, 1.10, 48件); null: anything else is there too. */
export function wholeNumber(cell: string): number | null {
  const m = PLAIN_NUMBER.exec(cellWords(cell))
  const value = m && numberOf(m[4])
  return value === null ? null : value * (m![1] ?? m![2] ?? m![3] ? -1 : 1) || 0
}
/** The identifier `cell` is the whole of, every letter and digit kept (0012), a bracket's marks around it aside; null: a word is there too. */
export function wholeCode(cell: string): string | null {
  const text = cellWords(cell).replace(/^[『「〔]/, '').replace(/[』」〕]$/, '')
  return CODE.test(text) ? text : null
}
/** What may stand after a day without making it another one: its weekday (or a holiday), and a time by the clock of here. */
const DAY_REST = /^ ?日?(?: ?\((?:[日月火水木金土](?:[・/]?祝)?|祝日?)\))?(?:[T ]?(?:\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?<offset>[+-]\d{2}:?\d{2})?|\d{1,2}時(?:\d{1,2}分)?))?$/
/** The day `cell` is the whole of, and what stands after it (`rest`: its weekday, a time); null for one without a year, or told by the clock of elsewhere (…Z, or an offset that is not this PC's). */
function dayIn(cell: string): { day: string; rest: string } | null {
  const text = cellWords(cell)
  const [found] = text.matchAll(DATE_RE)
  const rest = found?.index === 0 ? DAY_REST.exec(text.slice(found[0].length)) : null
  const day = rest && dateFieldValue('date', found[0])
  if (!day) return null
  const [, sign, h, m] = /^([+-])(\d{2}):?(\d{2})$/.exec(rest.groups?.offset ?? '') ?? []
  const here = !sign || new Date(`${day}T12:00:00`).getTimezoneOffset() === (sign === '-' ? 1 : -1) * (+h * 60 + +m)
  return here ? { day, rest: rest[0].replace(/^ ?日/, '').trim() } : null
}
/** The day (YYYY-MM-DD) `cell` is the whole of, its weekday and time aside. */
export const wholeDay = (cell: string): string | null => dayIn(cell)?.day ?? null

/** All that is written in one go around the words (No.1042 around 1042); null: they stand in more than one such piece, or in none. */
export function runAround(line: PointLine, words: string): string | null {
  const own = said(words), runs = new Set([...line.text.matchAll(RUN_RE)].map(m => m[0]).filter(r => own !== '' && r.includes(own)))
  return runs.size === 1 ? [...runs][0] : null
}

/** What the AI pointed at, as the line has it; unsure when it does not stand there whole, or reaches over two places. */
export function pointedValue(line: PointLine, pointed: string): PointValue {
  const [text, words] = [line.text, said(pointed)].map(t => t.replace(LINK_MARKS, '').trim())
  if (words === '' || words.length > L.evidence || words.includes(CELLS.trim()) || !spansOf(text, words).some(at => standsWhole(text, at))) return { kind: 'unsure' }
  const number = plainNumber(words)
  if (number !== null) return { kind: 'number', value: number }
  // With a time or a weekday it is kept as it stands: nobody said that the day alone was asked for.
  const date = dayIn(words)
  if (date?.rest === '') return { kind: 'date', value: date.day }
  const code = wholeCode(words)
  if (code !== null) return { kind: 'code', value: code }
  const raw = rawWords(line.raw.replace(LINK_MARKS, ''), words)
  return raw === null ? { kind: 'unsure' } : { kind: 'text', value: raw }
}

// ── The AI's part ───────────────────────────────────────────────────────────────────────────────────────────────────

export const BROWSER_POINT_PROMPT = [
  'あなたは会社が登録したサイトの画面を読む係。JSON を1つ受け取り、次の1つの JSON だけを返す。',
  '{"answers":[{"item":<items の番号>,"line":<行の番号>,"words":"<その行にある、答えの文字をそのまま>","altered":<true か false>}]}',
  'target について、items の答えが書いてある所を page から探す。どの項目も1つずつ返し、書いていない・決めきれない項目は "line":null にする。',
  'words は、書いてあるままで答えになる最も短い部分にする。見出しや、文の残りは入れない。番号・名前・数は途中で切らない。',
  '"altered" は、words をそのまま書き写すと本当の値にならない時に true：桁や符号を変える断り（千円・百万円・減った物など）が、見出しや表の外を含め、その値にかかっている。',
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

export type ByAi = 'whole' | 'part'
/**
 * One item's value and the line it was read from (outside text, for the person's screen alone; null when unsure). `around`:
 * the whole line, and the words above the value that may be its heading (outside text too): only to judge what the value is,
 * never shown or handed on.
 */
export interface Pointed {
  value: PointValue; line: string | null; around?: { line: string; over: string[]; /** Over any place of the line: whether the line may be shown. */ row?: string[] }
  /** Of a company's Skill (browser-part-read.ts): the AI's reading, which the app could not make sure of itself. `part`: something else stands with the words in their place. */
  byAi?: ByAi
  /** With `byAi`: what a procedure's words could put right (`words`), or how the value itself is written (`value`). */
  byAiCause?: 'words' | 'value'
  /** The same, where the value's own line says no number: the nearest ones before and after it, each with its heading alone (outside text, for the person's card). */
  numbers?: string[]
  /** The same: unread, for the page has two rows with the thing's number. */
  twice?: true
}

/**
 * What stands above the pointed words and may head them: the top of their column, in rows of the same width and, for a table
 * whose headings span columns, in rows of another width counted from either side; for a line by itself, the line above.
 */
function headsOver(page: PointPage, line: PointLine, words: string): string[] {
  const placesOf = (l: PointLine) => l.raw.replace(LINK_MARKS, '').split(CELLS).map(said)
  const own = placesOf(line), key = said(words).replace(LINK_MARKS, '').trim()
  const above = page.lines.slice(0, page.lines.indexOf(line)).reverse()
  if (own.length === 1) return above.length > 0 && placesOf(above[0]).length === 1 && !above[0].raw.includes('‹') ? [above[0].text] : []
  const columns = own.flatMap((c, i) => (c.includes(key) ? [i] : []))
  const heads: string[][] = []
  above.every(l => {
    const places = placesOf(l)
    if (places.length === 1 || (l.cells === null) !== (line.cells === null) || (line.cells === null && places.length !== own.length)) return false
    // Of rows as wide as the value's own, all but the top one are other things'.
    if (places.length === own.length && heads[0]?.length === own.length) heads.shift()
    heads.unshift(places)
    return true
  })
  return [...new Set(heads.flatMap(t => columns.flatMap(i => [t[i], t[t.length - own.length + i]])).filter(c => c))]
}

/** `Pointed.around` of a value read at these words. */
export const aroundOf = (page: PointPage, line: PointLine, words: string) => ({ line: line.text.replace(LINK_MARKS, ''), over: headsOver(page, line, words), row: [...new Set(line.raw.split(CELLS).flatMap(p => headsOver(page, line, p)))] })

/** The line as evidence: whole, or the part around the pointed words. */
export function evidence(line: string, words: string): string {
  const [text, own] = [line, said(words)].map(t => t.replace(LINK_MARKS, ''))
  const beside = Math.max(0, Math.floor((L.evidence - own.length) / 2))
  const from = Math.max(0, Math.min(text.indexOf(own) - beside, text.length - L.evidence))
  return text.slice(from, from + L.evidence)
}

/** A line the AI pointed at and the words on it. `means`: what it takes them for, where it was asked to say (one of the choices, a day whose year is not written). */
export interface PointedPlace { line: PointLine; words: string; plain: boolean; means?: string }
/** Where the AI pointed for each item (null: nowhere, twice, or no such line); null when its answer is not in its form at all. `plain`: its word that nothing changes how a number there is read. */
export function pointedPlaces(text: string, items: number, page: PointPage): Array<PointedPlace | null> | null {
  let v: unknown
  try { v = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) } catch { return null }
  const given = (v as { answers?: unknown } | null)?.answers
  if (!Array.isArray(given)) return null
  return Array.from({ length: items }, (_, i) => {
    const own = given.filter(a => (a as { item?: unknown } | null)?.item === i + 1) as Array<{ line?: unknown; words?: unknown; altered?: unknown; means?: unknown }>
    const [a] = own
    const line = own.length === 1 && Number.isSafeInteger(a.line) ? page.lines[(a.line as number) - 1] : undefined
    return line && typeof a.words === 'string' ? { line, words: a.words, plain: a.altered === false, ...(typeof a.means === 'string' ? { means: a.means } : {}) } : null
  })
}

/**
 * The AI's answer, each place checked against the app's own lines; null when it is not in its form at all. A page cut short
 * gives nothing of a table: the row that would make it doubtful may be in what is missing. A value also needs the AI's word
 * that it is what it says as it stands (売上（千円） over its column): it can only say no with it, never give another value.
 */
export function readPointed(text: string, items: number, page: PointPage): Pointed[] | null {
  return pointedPlaces(text, items, page)?.map((a): Pointed => {
    const value: PointValue = a && a.plain && !(a.line.cells && page.truncated) ? pointedValue(a.line, a.words) : { kind: 'unsure' }
    if (value.kind === 'unsure') return { value, line: null }
    const { line, words } = a!
    return { value, line: evidence(line.text, words), around: aroundOf(page, line, words) }
  }) ?? null
}
