/**
 * A look at one page (「決めた1ページを読むだけ」): the page of one thing (a request's, an order's) is opened by its address and
 * a few asked items are read off it. The AI only **points**: for each item, the line of the page and the words on it. The app
 * reads the value from its own copy of that line, so nothing the AI (or a page talking to it) writes can become an answer;
 * what cannot be read for certain is 「分からない」 (`unsure`), never a guess.
 *
 * Any site and any caller (a press, a time of day): no site word, no business word and no schedule here. Pure.
 *
 * For the page of **one** thing: on a list the AI could point at another row, and nothing here would notice.
 */
import { outsideValue, type OutsideValue } from '../../shared/core/outside-text'
import { OPERATOR_OUTSIDE_LINE, browserPageAsksSignIn, dateFieldValue, sameDomainPath, type BrowserLookSurface, type BrowserPageSnapshot } from './browser-browse'

/** `awayMs`: a window left in front with nothing done in it for this long is not in use. */
export const BROWSER_LOOK_LIMITS = Object.freeze({ target: 100, items: 10, label: 40, choices: 30, words: 60, evidence: 200, awayMs: 3 * 60_000 })
const L = BROWSER_LOOK_LIMITS

/**
 * What a look may bring back, all of it: a number, a date, or one of the choices the caller gave. **The one place that
 * decides it** (`LookItem` asks, `readLookValue` reads, `LookValue` leaves): the page's free words are not among them, so
 * records and the consultation AI never receive any.
 */
export type LookItem = {
  /** The item as the page writes its heading. */
  label: string
} & (
  | { kind: 'number' }
  | { kind: 'date' }
  /** `words`: how the page writes this choice; `value`: the caller's own id for it, the only thing that is answered. */
  | { kind: 'choice'; choices: ReadonlyArray<{ value: string; words: readonly string[] }> }
)
export type LookValue =
  | { kind: 'number'; value: number }
  /** YYYY-MM-DD */
  | { kind: 'date'; value: string }
  | { kind: 'choice'; value: string }
  | { kind: 'unsure' }

export interface LookQuestion {
  /** The page's address on the site (`/…`). */
  path: string
  /** What identifies the thing on that page (its number): a page without it is not the page asked for. */
  target: string
  items: readonly LookItem[]
}

/** Why nothing was read. `need-login` is told apart so the person can be asked to sign in. */
export const BROWSER_LOOK_WHYS = [
  'need-login',
  /** The page came whole, and what was asked for is not on it. */
  'not-found',
  /** The site showed another page than the one asked for (a sign-in with no password field yet, a home page…). */
  'moved',
  /** This way cannot see it: the page does not draw by reading alone, did not load, or is too long to find it on. */
  'cannot-see',
  'busy', 'not-allowed', 'interrupted', 'failed',
] as const
export type BrowserLookWhy = typeof BROWSER_LOOK_WHYS[number]

export type BrowserLookOutcome =
  /**
   * `answers`: one per item, in order. `memberOnly.lines`: the page's own line each answer was read from, for the member's
   * screen only — outside text, never for a record or the consultation AI.
   */
  | { kind: 'read'; answers: LookValue[]; memberOnly: { lines: Array<string | null> } }
  | { kind: 'not-read'; why: BrowserLookWhy }

// ── The page's words ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The page's fixed words, run in the window's isolated world: one row per line — a table's row, and whatever is drawn side
 * by side — with a tab between its places (a block's own words, a cell). A link's words stand in ‹ ›: they may name the
 * thing, never its state (a link drawn as a button). What could be chosen is not what is: a select, radio, tick box or
 * option gives only the chosen one's words, as a place of its own; a button, tab, menu and text field give nothing.
 * `frames`: a frame of the same site is shown, whose words are not here.
 */
export const BROWSER_LOOK_SCRIPT = `(() => {
  const MAX = 30000
  const SKIP = 'script,style,noscript,template,head,button,textarea,datalist,iframe,frame,object,embed,svg,canvas,nav,[role=navigation],[role=button],[role=tab],[role=menu],[role=menubar]'
  const PICK = '[role=radio],[role=option],[role=checkbox],[role=switch],[role=menuitemradio],[role=menuitemcheckbox]'
  const places = []
  let run = '', mixed = false, size = 0, top = Infinity, bottom = -Infinity
  const drawn = box => { const r = box.getBoundingClientRect(); if (r.height > 0) { top = Math.min(top, r.top); bottom = Math.max(bottom, r.bottom) } }
  const flush = row => {
    const text = run.replace(/\\s+/g, ' ').trim()
    if (text && !mixed && size <= MAX) { places.push({ text, row, top, bottom, line: places.length }); size += text.length + 1 }
    run = ''
    mixed = false
    top = Infinity
    bottom = -Infinity
  }
  const alone = (text, row, el) => { flush(row); run = String(text || ''); drawn(el); flush(row) }
  const kidsOf = el => (el.shadowRoot || (el.tagName === 'SLOT' && el.assignedNodes().length > 0 ? { childNodes: el.assignedNodes() } : el)).childNodes
  const walk = (el, row, link) => {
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
      if (tag === 'BR') { flush(row); continue }
      if (tag === 'SELECT') {
        const chosen = Array.from(node.selectedOptions)
        alone(chosen.length === 1 ? chosen[0].text : '', row, node)
        continue
      }
      if (tag === 'INPUT') {
        // A tick box or radio with no label of its own: the words around it are its choices, so none of them is taken.
        if ((node.type === 'radio' || node.type === 'checkbox') && node.labels.length === 0) mixed = true
        continue
      }
      if (node.matches(SKIP)) { flush(row); continue }
      const input = tag === 'LABEL' && node.control && (node.control.type === 'radio' || node.control.type === 'checkbox') ? node.control : null
      if (input || node.matches(PICK)) {
        const on = input ? input.checked : (node.getAttribute('aria-checked') || node.getAttribute('aria-selected')) === 'true'
        if (!input && !node.textContent.trim()) mixed = true
        else alone(on ? node.innerText : '', row, node)
        continue
      }
      const linked = link || node.matches('a[href],[role=link]')
      // Pieces drawn in one flow are one place, so 「承認」 beside 「未」 is never read alone.
      if (display === 'contents' || display.startsWith('inline')) { walk(node, row, linked); continue }
      flush(row)
      const own = display === 'table-cell' ? node.parentElement : row
      walk(node, own, linked)
      flush(own)
    }
  }
  if (document.body) { walk(document.body, null, false); flush(null) }
  // One line for all that stands side by side, whatever drew it so (a table, a flex row, a float): the first one's line.
  const lineOf = p => { while (places[p.line] !== p) p = places[p.line]; return p }
  const join = (a, b) => { a = lineOf(a); b = lineOf(b); if (a.line < b.line) b.line = a.line; else a.line = b.line }
  places.forEach((p, i) => { if (i > 0 && p.row && p.row === places[i - 1].row) join(places[i - 1], p) })
  const byTop = places.filter(p => p.bottom > p.top).sort((a, b) => a.top - b.top)
  byTop.forEach((a, i) => {
    for (let j = i + 1; j < byTop.length && byTop[j].top < a.bottom; j++) {
      const b = byTop[j]
      if (Math.min(a.bottom, b.bottom) - b.top > Math.min(a.bottom - a.top, b.bottom - b.top) / 2) join(a, b)
    }
  })
  const lines = new Map()
  for (const p of places) { const first = lineOf(p); lines.set(first, (lines.has(first) ? lines.get(first) + '\\t' : '') + p.text) }
  const frames = Array.from(document.querySelectorAll('iframe, frame')).some(f => {
    const r = f.getBoundingClientRect()
    if (r.width <= 1 || r.height <= 1) return false
    try { return new URL(f.src || 'about:blank', location.href).protocol === 'about:' || new URL(f.src, location.href).host === location.host } catch (e) { return true }
  })
  const text = Array.from(lines.values()).join('\\n')
  return JSON.stringify({ text, truncated: size > MAX, frames })
})()`

export type BrowserLookPage = NonNullable<Awaited<ReturnType<BrowserLookSurface['page']>>>
export function readBrowserLookPage(answer: unknown): BrowserLookPage | null {
  try {
    const v = JSON.parse(String(answer)) as Partial<BrowserLookPage> | null
    return typeof v?.text === 'string' ? { text: v.text.slice(0, 60_000), truncated: v.truncated === true, frames: v.frames !== false } : null
  } catch { return null }
}

/**
 * Would loading another page lose something the person put in? Run when a page comes and again to ask. It remembers the fields
 * the person themselves changed (a real input event: typed, pasted, picked; never what the page's own script or HTML put
 * there) and answers true while one is still on the page and holds something, in sight or not. Also true when it cannot
 * know: it was not there before, or the person is in another site's frame. Nothing of the page leaves but that answer.
 */
export const BROWSER_UNSAVED_SCRIPT = `(() => {
  const w = globalThis
  const before = w.__acbLookChanged
  const changed = before || (w.__acbLookChanged = new Map())
  w.__acbLookInput ||= e => {
    const el = e.composedPath()[0]
    if (e.isTrusted && el && el.nodeType === 1 && !changed.has(el)) changed.set(el, el.type === 'checkbox' ? !el.checked : null)
  }
  w.__acbLookWatch ||= () => {
    const windows = [w]
    while (windows.length > 0) {
      const one = windows.pop()
      one.addEventListener('input', w.__acbLookInput, true)
      for (let i = 0; i < one.frames.length; i++) { try { if (one.frames[i].document) windows.push(one.frames[i]) } catch (e) { /* another site's frame */ } }
    }
  }
  w.__acbLookWatch()
  // A frame made since: the person goes into it before they type there.
  w.addEventListener('blur', w.__acbLookWatch)
  if (!before) return true
  const active = document.activeElement
  if (active && active.matches('iframe, frame') && !active.contentDocument) return true
  return Array.from(changed).some(([el, was]) => {
    if (!el.isConnected || !el.ownerDocument.defaultView) return false
    if (el.type === 'checkbox') return el.checked !== was
    if (el.type === 'radio') return el.checked
    return (typeof el.value === 'string' ? el.value : (el.innerText || '').trim()) !== ''
  })
})()`

/** Compared in one form: full-width letters and digits as the narrow ones, every kind of dash as one, brackets as outside text shows them. */
const said = (s: string): string => outsideValue(s.normalize('NFKC').replace(/[\u2010-\u2015\u2212]/g, '-')).outside.replace(/\s+/g, ' ').trim()

const CELLS = ' | '
const LINK_MARKS = /[‹›]/g
/** The page's lines (a row's cells with `|` between) as the AI is shown them and as its answers are checked. */
export const lookLines = (text: string): string[] => text.split('\n').map(l => l.split('\t').map(said).filter(c => c !== '').join(CELLS)).filter(l => l !== '')

interface Span { from: number; to: number }
function spansOf(line: string, words: string): Span[] {
  const found: Span[] = []
  for (let at = line.indexOf(words); words !== '' && at >= 0; at = line.indexOf(words, at + 1)) found.push({ from: at, to: at + words.length })
  return found
}

/** Whether the thing's number is on the page as itself (R-1042, never within R-10421 or XR-1042). */
export function lookTargetOn(lines: readonly string[], target: string): boolean {
  const t = said(target)
  const joins = /[\p{N}A-Za-z_-]/u
  return lines.map(line => line.replace(LINK_MARKS, '')).some(line => spansOf(line, t).some(s => !joins.test(line[s.from - 1] ?? '') && !joins.test(line[s.to] ?? '')))
}

/** One answer the line gives, and where it stands on it. */
type Reading = Span & { value: LookValue }

const DATE_RE = /(?<!\p{N})\d{4} ?(?:[-/.]|年) ?\d{1,2} ?(?:[-/.]|月) ?\d{1,2}(?!\p{N})/gu
/** A number standing alone: not a part of a date, a time, a code (R-1042), a part of 1万2000 or a negative in brackets' style (▲). */
const NUMBER_RE = /(?<![\p{N}A-Za-z.,/:_▲△年月-]|[兆億万千百] ?)-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?![\p{N}A-Za-z/:_-]|[.,]\p{N}| ?[兆億万千百年月])/gu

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
function choiceOf(item: Extract<LookItem, { kind: 'choice' }>, line: string): string | null {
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

/** Everything on the line that could answer the item. */
function readings(item: LookItem, line: string): Reading[] {
  switch (item.kind) {
    case 'number':
      return [...line.matchAll(NUMBER_RE)].map(m => ({ from: m.index, to: m.index + m[0].length, value: { kind: 'number', value: Number(m[0].replace(/,/g, '')) } }))
    case 'date':
      return [...line.matchAll(DATE_RE)].flatMap(m => {
        const value = dateFieldValue('date', m[0])
        return value ? [{ from: m.index, to: m.index + m[0].length, value: { kind: 'date' as const, value } }] : []
      })
    case 'choice': {
      const value = choiceOf(item, line)
      return value === null ? [] : [{ from: 0, to: line.length, value: { kind: 'choice', value } }]
    }
  }
}

/** The item's value where the AI pointed: exactly one reading touching the words it named, else unsure. */
export function readLookValue(item: LookItem, line: string, words: string): LookValue {
  const named = spansOf(line, said(words))
  // Overlapping, not only within: words cut short (承認 of 未承認, 100 of 1,100) lead to what the line really says there.
  const found = readings(item, line).filter(r => named.some(n => n.from < r.to && r.from < n.to))
  const values = new Set(found.map(r => JSON.stringify(r.value)))
  return values.size === 1 ? found[0].value : { kind: 'unsure' }
}

// ── The AI's part ───────────────────────────────────────────────────────────────────────────────────────────────────

export const BROWSER_LOOK_PROMPT = [
  'あなたは会社が登録したサイトの画面を読む係。JSON を1つ受け取り、次の1つの JSON だけを返す。',
  '{"answers":[{"item":<items の番号>,"line":<行の番号>,"words":"<その行にある、答えの文字をそのまま>"}]}',
  'target について、items の答えが書いてある所を page から探す。どの項目も1つずつ返し、書いていない・決めきれない項目は "line":null にする。',
  OPERATOR_OUTSIDE_LINE,
].join('\n')

/** All the AI is given: the thing, the items and the page's numbered lines. */
export function lookMaterial(q: LookQuestion, lines: readonly string[]): { target: OutsideValue; items: unknown[]; page: OutsideValue } {
  return {
    target: outsideValue(q.target),
    items: q.items.map((item, i) => ({ item: i + 1, label: item.label, ...(item.kind === 'choice' ? { oneOf: item.choices.flatMap(c => c.words) } : { kind: item.kind }) })),
    page: { outside: lines.map((line, i) => `${i + 1}: ${line}`).join('\n') },
  }
}

/** The AI's answer, each place checked against the page; null when it is not in its form at all. */
export function readLookAnswer(text: string, items: readonly LookItem[], lines: readonly string[]): Pick<Extract<BrowserLookOutcome, { kind: 'read' }>, 'answers' | 'memberOnly'> | null {
  let v: unknown
  try { v = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) } catch { return null }
  const given = (v as { answers?: unknown } | null)?.answers
  if (!Array.isArray(given)) return null
  const read = items.map((item, i): { value: LookValue; line: string | null } => {
    const own = given.filter(a => (a as { item?: unknown } | null)?.item === i + 1) as Array<{ line?: unknown; words?: unknown }>
    const [a] = own
    const line = own.length === 1 && Number.isSafeInteger(a.line) ? lines[(a.line as number) - 1] : undefined
    const value: LookValue = line !== undefined && typeof a.words === 'string' ? readLookValue(item, line, a.words) : { kind: 'unsure' }
    return { value, line: value.kind === 'unsure' ? null : line!.replace(LINK_MARKS, '').slice(0, L.evidence) }
  })
  return { answers: read.map(r => r.value), memberOnly: { lines: read.map(r => r.line) } }
}

// ── The question and the page ───────────────────────────────────────────────────────────────────────────────────────

/** A question that can be asked: bounded, and no words that mean two choices. */
export function lookQuestionOk(q: LookQuestion): boolean {
  const text = (s: string, max: number) => said(s) !== '' && s.length <= max
  return text(q.target, L.target) && q.items.length >= 1 && q.items.length <= L.items && q.items.every(item => {
    if (!text(item.label, L.label)) return false
    if (item.kind !== 'choice') return true
    const words = item.choices.flatMap(c => c.words.map(w => ({ value: c.value, w: said(w) })))
    return item.choices.length >= 1 && item.choices.length <= L.choices && item.choices.every(c => c.words.length >= 1 && c.words.every(w => text(w, L.words)))
      && words.every(a => words.every(b => a.w !== b.w || a.value === b.value))
  })
}

/** The page that came: ready to be read, or why not. `writesRefused`: the page asked the site for something by a write. */
export function lookPageProblem(q: LookQuestion, page: BrowserPageSnapshot, words: BrowserLookPage, host: string, writesRefused: boolean): BrowserLookWhy | null {
  if (browserPageAsksSignIn(page)) return 'need-login'
  const asked = sameDomainPath(`https://${host}${q.path}`, host)
  if (asked === null || page.address.split('?')[0] !== asked.split('?')[0]) return 'moved'
  if (lookTargetOn(lookLines(words.text), q.target)) return null
  // "Not there" only when all of the page could be read and it is nowhere: not in a frame, a field, a breadcrumb or a button.
  const elsewhere = lookTargetOn([...page.text.split('\n'), ...page.elements.map(e => e.value ?? '')].map(said), q.target)
  return writesRefused || words.truncated || words.frames || elsewhere ? 'cannot-see' : 'not-found'
}
