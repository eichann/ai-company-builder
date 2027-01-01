/**
 * What the AI put into the pages of a write run, and which of it goes out without anybody having seen it: the app's own
 * record of the fields its actions changed, compared right before a write leaves with the values the person gave or saw on
 * the plan's card. Facts only: no rule about a site or a field's name; a value written another way is the same one
 * (`sameButForm`, `dateFieldValue`).
 *
 * What counts as the AI's (`BROWSER_ENTERED_SCRIPT`, in the isolated world, before and after each action):
 * - the field it typed into or chose in (`typed`, `chosen`), by what it typed or chose: a page that writes "1,200,000" for a typed
 *   1200000 changes nothing;
 * - a tick box or radio a press put on (`ticked`), a tick box it took off that was on before the AI (`unticked`);
 * - a text field a press filled with words of the very thing pressed, or with a choice ticked before (`picked`: a
 *   candidate of a list; a choice taken by a button of its own).
 * - a field a delete key was pressed in, and any a drag changed (`typed`, or `chosen`): the AI took words away or moved them,
 *   so what is left is its own, nothing at all included.
 * - any other field that changed after an action (`changed`: a day pressed in a calendar, a stepper, an arrow key; an address filled in
 *   for a postal code, a total): which of the two it is no page says, so it counts only where the person was shown a value
 *   under that very heading, and holds another one.
 * What the page only says in its text, an editable area, or a control it draws itself is not told.
 *
 * Values stay in main's memory while the operator has the window: never the operator's, a log's or the server's.
 */
import { browserPromiseLabelKey, browserPromiseValueKey } from '../../shared/core/browser-run-promise'
import { isSecretFieldName } from '../../shared/core/browser-recording'
import { BROWSER_DATE_KINDS, dateFieldValue, keyDeletes, sameButForm, type BrowserBrowseAction } from './browser-browse'
import { BROWSER_WORK_CARD_WORDS, type HeldWriteShape } from './browser-frame-writes'

const HOWS = ['typed', 'chosen', 'ticked', 'unticked', 'picked', 'changed'] as const
export type EnteredHow = typeof HOWS[number]
/** One field as the AI's last action on it left it. */
export interface EnteredField {
  /** The same field again, on this page or a later one of the run: its last value counts. */
  key: string
  /** The name it is sent under, '' when the page says none. */
  name: string
  heading: string
  how: EnteredHow
  /** What it holds as the page would send it. */
  value: string
  /** What was typed, or the words of what was chosen, ticked or picked. */
  words: string
  /** A tick with no words of its own: the words of the row it stands in. */
  row?: string
  /** Beside `row`: that row cell by cell (null: a cell with a field in it), its columns' headings, and the list's other rows. */
  list?: { cells: Array<string | null>; heads: string[]; others: string[][] }
  /** On the very page that was asked, and still there. */
  here: boolean
}

/** What is about to be done, for the changes after it. No `ref`: the element that has the focus, or the one at `x`, `y`. */
export type EnteringAction =
  | { do: 'enter'; ref?: number; text: string }
  | { do: 'press'; ref?: number; x?: number; y?: number }
  /** Words taken away or moved: what changes is the AI's, an emptied field too. `focused`: of the field with the focus only. */
  | { do: 'edit'; focused?: true }

/** The actions that change no field of the page they are done on. Every other one may, whatever it is: only these are left out. */
const CHANGES_NO_FIELD: ReadonlySet<BrowserBrowseAction['do']> = new Set(['go', 'back', 'wait', 'scroll'])
/** An operator's action as one that may change a field; null: it changes none. One that carries words enters them, any other presses. */
export function enteringOf(a: BrowserBrowseAction): EnteringAction | null {
  if (CHANGES_NO_FIELD.has(a.do)) return null
  if (a.do === 'drag') return { do: 'edit' }
  if (a.do === 'key' && keyDeletes(a.key)) return { do: 'edit', focused: true }
  const { ref, x, y, text = a.do === 'select' ? a.option : undefined } = a as { ref?: number; x?: number; y?: number; text?: string }
  const at = ref !== undefined ? { ref } : x !== undefined ? { x, y } : {}
  return text === undefined ? { do: 'press', ...at } : { do: 'enter', text, ...(ref !== undefined ? { ref } : {}) }
}

/** Reads the page's fields against how they were last seen; asked twice it answers the same (`took`). */
export const BROWSER_ENTERED_SCRIPT = `(() => {
  if (window.__acbEntered) return
  const clean = s => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim()
  const tick = el => el.type === 'checkbox' || el.type === 'radio'
  const unread = ['hidden', 'password', 'file', 'submit', 'button', 'reset', 'image']
  const fields = () => Array.from(document.querySelectorAll('input, select, textarea')).filter(el =>
    !unread.includes(el.type) && (tick(el) || el.tagName === 'SELECT' || getComputedStyle(el).display !== 'none')).slice(0, 5000)
  const now = el => (tick(el) ? String(el.checked) : String(el.value))
  const nameOf = el => el.name || el.id || ''
  const said = el => { const c = el.cloneNode(true); c.querySelectorAll('input, select, textarea, script, style').forEach(n => n.remove()); return clean(c.textContent) }
  const own = el => clean(el.getAttribute('aria-label')) || (el.labels && el.labels[0] ? (el.labels[0].contains(el) ? said(el.labels[0]) : clean(el.labels[0].textContent)) : '')
  // In a table: the row's first words and the column's heading.
  const inTable = el => {
    const cell = el.closest('td, th'), row = cell && cell.parentElement, table = row && row.closest('table')
    const top = table && table.rows[0]
    if (!top || top === row) return ''
    const first = row.cells[0] !== cell ? said(row.cells[0]) : '', column = top.cells[cell.cellIndex] ? said(top.cells[cell.cellIndex]) : ''
    return column && clean(first + ' ' + column)
  }
  const label = el => own(el) || (tick(el) ? '' : inTable(el) || clean(el.getAttribute('placeholder')) || clean(el.getAttribute('title')))
  const rowOf = el => { const r = el.closest('tr, li, [role=row]'); return r ? Array.from(r.cells || [r]).map(said).filter(Boolean).join(' ').slice(0, 200) : '' }
  const rows = 'tr, li, [role=row]'
  const cellsOf = r => { const c = r.cells ? Array.from(r.cells) : Array.from(r.querySelectorAll('[role=cell], [role=gridcell], [role=rowheader]')); return c.length ? c : [r] }
  const headsOf = r => Array.from(r.cells || r.querySelectorAll('[role=columnheader]')).map(said)
  const lists = new Map()
  const listOf = el => {
    const r = el.closest(rows), whole = r && (r.closest('table, [role=grid], [role=table]') || r.parentElement)
    if (!whole) return null
    if (!lists.has(whole)) {
      const all = Array.from(whole.querySelectorAll(rows)), top = all[0]
      // A row of headings or of sums is none of the list's.
      const told = all.filter(o => !o.closest('thead, tfoot') && !(o.cells ? o.cells.length && !o.querySelector('td') : o.querySelector('[role=columnheader]')))
      lists.set(whole, { top, heads: top ? headsOf(top) : [], told: told.map(o => [o, cellsOf(o).map(said)]) })
    }
    const { top, heads, told } = lists.get(whole)
    return { cells: cellsOf(r).map(c => (c !== r && c.querySelector('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select, textarea') ? null : said(c))), heads: top === r ? [] : heads,
      others: told.filter(([o]) => o !== r && !o.contains(r) && !r.contains(o)).map(([, c]) => c) }
  }
  const chosen = el => (el.tagName === 'SELECT' && el.selectedOptions[0] ? clean(el.selectedOptions[0].textContent) : String(el.value))
  const group = el => { const g = el.closest('fieldset, [role=radiogroup], [role=group]'); return g ? clean(g.getAttribute('aria-label')) || clean((g.querySelector('legend') || {}).textContent) : '' }
  const got = new Map(), first = new Map()
  let was = new Map(), doing = null
  const keep = all => { was = new Map(all.map(el => [el, now(el)])); for (const [el, v] of was) if (!first.has(el)) first.set(el, v) }
  const took = words => {
    const all = fields()
    const row = words || (doing && doing.words) || ''
    const ticks = new Set(Array.from(got.values()).filter(g => g.how === 'ticked').flatMap(g => [clean(g.words), clean(g.value)]))
    for (const el of all) {
      const before = was.get(el), after = now(el)
      if (before === undefined || before === after) continue
      const enter = doing && doing.do === 'enter' && doing.el === el
      const press = words || (doing && doing.do !== 'enter')
      const own = !words && doing && doing.do === 'edit' && (!doing.focused || doing.el === el)
      if (enter) got.set(el, { how: el.tagName === 'SELECT' ? 'chosen' : 'typed', words: el.tagName === 'SELECT' ? chosen(el) : doing.text, value: after })
      else if (tick(el)) {
        if (press && el.checked) got.set(el, { how: 'ticked', words: label(el), value: String(el.value) })
        // A radio goes off as another one goes on: that one tells it.
        else if (press && el.type === 'checkbox' && first.get(el) === 'true') got.set(el, { how: 'unticked', words: label(el), value: String(el.value) })
        else got.delete(el)
      }
      else if (own && first.get(el) !== after) got.set(el, { how: el.tagName === 'SELECT' ? 'chosen' : 'typed', words: el.tagName === 'SELECT' ? chosen(el) : after, value: after })
      else if (own || after === '') got.delete(el)
      else if (press && (row.includes(clean(after)) || ticks.has(clean(after)))) got.set(el, { how: 'picked', words: after, value: after })
      else if (got.has(el) && got.get(el).how !== 'changed') Object.assign(got.get(el), { value: after }, el.tagName === 'SELECT' ? { words: chosen(el) } : {})
      else if (first.get(el) === after) got.delete(el)
      else if (doing || words) got.set(el, { how: 'changed', words: chosen(el), value: after })
    }
    keep(all)
    if (got.size === 0) return []
    lists.clear()
    // Which one of those alike it is, counted once over the page.
    const seen = new Map(), at = new Map()
    for (const el of all) { const k = nameOf(el) + '\\n' + label(el), n = seen.get(k) || 0; seen.set(k, n + 1); at.set(el, k + '\\n' + n) }
    return Array.from(got, ([el, g]) => ({
      ...g, name: nameOf(el), heading: (tick(el) && group(el)) || label(el), here: el.isConnected, ...(tick(el) && !label(el) ? { row: rowOf(el), ...(el.isConnected && listOf(el) ? { list: listOf(el) } : {}) } : {}),
      key: at.get(el) || [nameOf(el), label(el), -1].join('\\n'),
    }))
  }
  keep(fields())
  window.__acbEntered = {
    took,
    // Each field the AI itself put something in, and whether it still holds that: only looked at, nothing is noted by it.
    standing: () => Array.from(got).filter(([, g]) => g.how !== 'changed').map(([el, g]) => ({ el, holds: el.isConnected && (tick(el) ? el.checked === (g.how === 'ticked') : now(el) === g.value) })),
    before: a => {
      const fields = took('')
      const el = a.ref !== undefined ? (window.__acbBrowse || [])[a.ref] : a.x !== undefined ? document.elementFromPoint(a.x, a.y) : document.activeElement
      const row = a.do === 'press' && el ? el.closest('tr, li, label, [role=option], [role=row], [role=menuitem], [role=treeitem]') || el : null
      doing = { ...a, el, words: row ? clean(row.textContent) : '' }
      return { fields, words: doing.words }
    },
  }
})()`
/** What the AI changed in this document so far (a list as JSON). Prepared for a page whose write is held, so without a value in it. */
export const BROWSER_ENTERED_TOOK_SCRIPT = `(() => (window.__acbEntered ? JSON.stringify(window.__acbEntered.took('')) : null))()`
/** The same of a page left behind a window the site opened: `words` are of the press there (a picker that leaves its choice here and closes). */
export const browserEnteredFromScript = (words: string): string => `(() => (window.__acbEntered ? JSON.stringify(window.__acbEntered.took(${JSON.stringify(words)})) : null))()`
/** Right before an action: `{ fields, words }` as JSON, what was changed until now and the words of what is about to be pressed. */
export const browserEnteringScript = (action: EnteringAction): string =>
  `(() => { ${BROWSER_ENTERED_SCRIPT}; return JSON.stringify(window.__acbEntered.before(${JSON.stringify(action)})) })()`

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const parsed = (v: unknown): unknown => { try { return typeof v === 'string' ? JSON.parse(v) : null } catch { return null } }
const texts = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string')
const isList = (v: unknown) => isMap(v) && Array.isArray(v.cells) && v.cells.every(c => c === null || typeof c === 'string') && texts(v.heads) && Array.isArray(v.others) && v.others.every(texts)
const fieldsOf = (v: unknown): EnteredField[] | null => (Array.isArray(v) && v.every(f => isMap(f)
  && ['key', 'name', 'heading', 'value', 'words'].every(k => typeof f[k] === 'string') && typeof f.here === 'boolean' && (f.row === undefined || typeof f.row === 'string') && (f.list === undefined || isList(f.list)) && (HOWS as readonly unknown[]).includes(f.how)) ? v as EnteredField[] : null)
export const readBrowserEntered = (v: unknown): EnteredField[] | null => fieldsOf(parsed(v))
export function readBrowserEntering(v: unknown): { fields: EnteredField[]; words: string } | null {
  const p = parsed(v)
  const fields = isMap(p) ? fieldsOf(p.fields) : null
  return fields && isMap(p) && typeof p.words === 'string' ? { fields, words: p.words } : null
}

/** The card's words about such fields: one line, then each value as seen → as it goes. */
export const UNSEEN_WORDS = Object.freeze({
  /** All in one line: 「違います」 only of a value they were shown another of. */
  title: (fields: ReadonlyArray<{ label: string; shown: string | null }>) => {
    const differs = fields.filter(f => f.shown !== null)
    if (differs.length === 0) return 'まだお見せしていない値があります'
    const rest = fields.length - differs.length
    if (rest > 0) return `見せた値と違う所が${differs.length}つ、まだお見せしていない値が${rest}つあります`
    return differs.length === 1 ? `${differs[0].label}が、見せた値と違います` : `見せた値と違う所が${differs.length}つあります`
  },
  change: (shown: string | null, value: string) => (shown === null ? value : `${shown} → ${value}`),
  ticked: '印を付けました',
  unticked: '印を外しました',
  /** In place of a name the page gives nobody to read. */
  unnamed: '見出しのない欄',
  empty: '（空）',
  waits: '答えるまで送りません。',
})

/** One field a write carries that nobody saw: `shown` is the value they saw under its heading, when there is one. */
export interface UnseenField {
  id: string
  label: string
  shown: string | null
  value: string
  /** A password's or the like's field: its values are left out, and the write is not one to ask about. */
  secret?: true
}

/** How a tick is said among values (「知らせる：付ける」); the first ones are what the operator is told to write. */
export const TICK_WORDS = Object.freeze({
  on: ['付ける', 'つける', '付けた', '印を付ける', 'チェックを付ける', 'チェックを入れる', 'チェックする', 'チェック', 'オン', 'on', 'はい', 'する', 'あり', 'true', '✓', '☑'],
  off: ['外す', 'はずす', '外した', '印を外す', 'チェックを外す', 'チェックしない', 'オフ', 'off', 'いいえ', 'しない', 'なし', 'false'],
} as const)

/** A body's values under every name it holds, however deep (a list, an object, JSON kept as a text). */
export function sentUnder(shape: Pick<HeldWriteShape, 'fields' | 'nested'>): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const put = (name: string, v: string) => { out.set(name, [...(out.get(name) ?? []), v]) }
  const todo: Array<{ name: string; v: unknown }> = []
  for (const [name, values] of shape.fields) {
    const inside = shape.nested?.get(name)
    todo.push(...(inside === undefined ? values : [parsed(inside)]).map(v => ({ name, v })))
  }
  for (let at = todo.pop(); at; at = todo.pop()) {
    const { name, v } = at
    const held = typeof v === 'string' && /^\s*[[{]/.test(v) ? parsed(v) : v
    if (held !== null && typeof held === 'object') {
      put(name, '')
      for (const [k, x] of Object.entries(held)) todo.push({ name: Array.isArray(held) ? name : k, v: x })
    } else put(name, v === null || v === undefined ? '' : String(v))
  }
  return out
}

/** The same value, perhaps written another way: as `sameButForm` says, or the same whole day, month or time. */
function sameValue(a: string, b: string): boolean {
  if (browserPromiseValueKey(a) === browserPromiseValueKey(b) || sameButForm(a, b)) return true
  // 1234.05 and 1234.5 are two numbers, never a month.
  if ([a, b].every(s => /^\s*[\d,]*\.?\d+\s*$/.test(s))) return false
  const [x, y] = [a, b].map(s => s.replace(/\s*[（(][日月火水木金土](?:曜日?)?[）)]\s*/g, ' ').trim())
  return BROWSER_DATE_KINDS.some(kind => { const d = dateFieldValue(kind, x); return d !== null && d === dateFieldValue(kind, y) })
}

/** A value of theirs stands among a row's words, and not as a part of a longer number or word. */
const inRow = (row: string, value: string): boolean => {
  const [r, v] = [row, value].map(browserPromiseLabelKey)
  if (v === '') return false
  const edge = (c: string | undefined) => c !== undefined && /[\p{N}a-z]/u.test(c)
  for (let i = r.indexOf(v); i >= 0; i = r.indexOf(v, i + 1)) {
    if (!(edge(v[0]) && edge(r[i - 1])) && !(edge(v.at(-1)) && edge(r[i + v.length]))) return true
  }
  return false
}

/**
 * A ticked row is one the person was shown: a value of theirs stands in it, and none of theirs tells of another row — under
 * a column of a value's own name, this row's cell is that value (or one of those under that name); without such a column,
 * a value the list's other rows hold is in this one too. A value the list does not hold (a reason) says nothing of rows,
 * nor do a cell to be filled in and a value the write itself sets (`sets`: 「状態：回答済み」 chosen for the ticked rows —
 * the right one holds another yet).
 */
function theirRow(e: EnteredField, known: ReadonlyArray<{ label: string; value: string }>, sets: (k: { label: string; value: string }) => boolean): boolean {
  if (e.row === undefined || !known.some(k => inRow(e.row!, k.value))) return false
  if (!e.list) return true
  const { cells, heads, others } = e.list
  const holds = (row: ReadonlyArray<string | null>, v: string) => row.some(c => c !== null && c !== '' && (sameValue(c, v) || inRow(c, v))) || inRow(row.filter(c => c !== null).join(' '), v)
  const under = new Map<string, string[]>()
  for (const k of known.filter(k => !sets(k))) { const l = browserPromiseLabelKey(k.label); under.set(l, [...(under.get(l) ?? []), k.value]) }
  return [...under].every(([label, values]) => {
    const at = label === '' ? -1 : heads.findIndex(h => browserPromiseLabelKey(h) === label)
    if (at >= 0 && at < cells.length) return !cells[at] || values.some(v => holds([cells[at]], v))
    return values.some(v => holds(cells, v)) || !values.some(v => others.some(o => holds(o, v)))
  })
}

/** The mail addresses in a text: the one kind of destination a machine can tell by its look. */
const mailsIn = (texts: readonly string[]): string[] =>
  texts.flatMap(t => t.normalize('NFKC').toLowerCase().match(/[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/g) ?? [])

/** The values this write carries in a field the AI typed them into (`unseenFields` is what compares them). */
export function typedAndSent(entered: readonly EnteredField[], shape: Pick<HeldWriteShape, 'fields' | 'nested'>): string[] {
  const under = sentUnder(shape)
  return entered.flatMap(e => (e.how === 'typed' ? (under.get(e.name) ?? []).filter(v => sameValue(v, e.value)) : []))
}

/** The addresses a value consists of (「名前 <a@b>」, a list of them); none where they only stand in a text, which says nothing of whom it goes to. */
function addressesAlone(text: string): string[] {
  const t = text.normalize('NFKC')
  const rest = t.replace(/[^<>,;、\n]*<[^<>]*@[^<>]*>/g, ' ').replace(/\([^()]*\)/g, ' ').replace(/[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi, ' ')
  return /^[\s,;、]*$/.test(rest) ? mailsIn([t]) : []
}

/**
 * The addresses this write sends in place of one it was to go to, whatever the screen shows. Asked only where the address
 * looked for is gone, so a sender's or a copy's own address beside it asks nothing:
 * - a field the AI typed an address into: none of it is sent under that field's name;
 * - of a page left behind (a check page between): an address the person gave, sent nowhere in the write any more;
 * - the page could not say what was typed (`entered` null): none of the person's is sent at all.
 */
function unsentAddresses(entered: readonly EnteredField[] | null, shape: Pick<HeldWriteShape, 'fields' | 'nested'>, known: ReadonlyArray<{ label: string; value: string }>, settled: ReadonlySet<string>): UnseenField[] {
  const under = new Map([...sentUnder(shape)].map(([name, values]) => [name, values.flatMap(addressesAlone)] as const))
  const theirs = new Set(known.flatMap(k => addressesAlone(k.value)))
  const anywhere = new Set([...under.values()].flat())
  const found: Array<{ name: string; label: string; wanted: string[] }> = []
  if (entered === null) {
    if (theirs.size > 0 && ![...theirs].some(m => anywhere.has(m))) for (const name of under.keys()) found.push({ name, label: name, wanted: [...theirs] })
  } else {
    for (const e of entered) {
      if (e.how !== 'typed') continue
      const missing = addressesAlone(e.value).filter(m => (e.here ? !under.get(e.name)?.includes(m) : theirs.has(m) && !anywhere.has(m)))
      if (missing.length === 0) continue
      const was = found.find(f => f.name === e.name)
      if (was) was.wanted.push(...missing)
      else found.push({ name: e.name, label: e.heading || e.name, wanted: missing })
    }
  }
  return found.flatMap(({ name, label, wanted }) => {
    if ([name, label].some(isSecretFieldName)) return []
    const value = [...new Set(under.get(name))].filter(m => !theirs.has(m)).join('、')
    const id = `${name}\naddress\n${value}`
    if (value === '' || settled.has(id)) return []
    return [{ id, label, shown: theirs.size === 1 ? [...theirs][0] : [...new Set(wanted)].join('、'), value }]
  })
}

/**
 * The fields the AI entered that this write carries and whose value is none the person gave or saw (`known`). Under a
 * heading that is exactly one value's name, only that value is theirs, and what the field holds now is what counts: two
 * dates the other way round are found, and a value the page cut or moved on.
 * - Carried: the write has its name (of a page left behind: with its value there too), or its value anywhere. A tick box
 *   only by its name; a word looked for that is also another field's value is that field's.
 * - A picked candidate still standing on the page is looked at though its text is not sent: the write says only its number.
 *   So is a tick taken off: a form sends nothing of it.
 * - Typed and not carried (a word looked for) is nothing of this write.
 * - `changed` with no such heading is the page's own.
 * `settled`: the ids the person already answered 「書いてよい」 for.
 */
export function unseenFields(input: {
  /** Null: the page could not be asked. */
  entered: readonly EnteredField[] | null
  shape: Pick<HeldWriteShape, 'fields' | 'nested'>
  known: ReadonlyArray<{ label: string; value: string }>
  /** The plan's own fixed fields, told on its card. */
  fixed: Readonly<Record<string, string>>
  settled: ReadonlySet<string>
}): UnseenField[] {
  const { known } = input
  const addresses = unsentAddresses(input.entered, input.shape, known, input.settled)
  const entered = input.entered ?? []
  const under = sentUnder(input.shape)
  const sent = [...under.values()].flat()
  const isTick = (e: EnteredField) => e.how === 'ticked' || e.how === 'unticked'
  const headed = (label: string, all: boolean) => entered.filter(e => (all || e.how !== 'changed') && browserPromiseLabelKey(e.heading) === label).length
  const holds = (e: EnteredField, v: string) => sameValue(v, e.value) || sameValue(v, e.words)
  const named = (e: EnteredField) => e.name !== '' && under.has(e.name) && (e.here || under.get(e.name)!.some(v => holds(e, v)))
  const itself = (e: EnteredField) => named(e) || ((e.how === 'picked' || e.how === 'unticked') && e.here)
  /** What the person was shown of a tick by its own words: on, off, or nothing. */
  const tickSaid = (e: EnteredField) => {
    const said = known.filter(k => browserPromiseLabelKey(k.label) === browserPromiseLabelKey(e.words)).map(k => browserPromiseLabelKey(k.value))
    const is = (words: readonly string[]) => said.some(v => words.includes(v))
    return e.words === '' ? null : is(TICK_WORDS.on) ? 'ticked' : is(TICK_WORDS.off) ? 'unticked' : null
  }
  const sets = (k: { label: string; value: string }) => entered.some(o => !isTick(o) && itself(o) && browserPromiseLabelKey(o.heading) === browserPromiseLabelKey(k.label) && holds(o, k.value))
  return [...addresses, ...entered.flatMap((e) => {
    if (Object.prototype.hasOwnProperty.call(input.fixed, e.name)) return []
    const byValue = !isTick(e) && sent.some(v => v !== '' && holds(e, v)) && !entered.some(o => o !== e && itself(o) && sameValue(o.value, e.value))
    if (!itself(e) && !byValue) return []
    const label = browserPromiseLabelKey(e.heading)
    // The person's value and the plan's own row of it are one.
    const titled = label === '' ? [] : known.filter((k, i) => browserPromiseLabelKey(k.label) === label
      && !known.slice(0, i).some(o => browserPromiseLabelKey(o.label) === label && sameValue(o.value, k.value)))
    const strict = titled.length === 1 && headed(label, e.how === 'changed') === 1
    if (e.how === 'changed' && !strict) return []
    const told = isTick(e) ? tickSaid(e) : null
    if (told === e.how) return []
    const byWords = e.how !== 'unticked' && (strict ? titled : known).some(k =>
      // What is behind a choice (1, 101) is a value of theirs only under its own heading: it may be any other value's number.
      (((e.how !== 'chosen' && e.how !== 'ticked') || strict) && sameValue(k.value, e.value))
      // Under its own heading what was typed is not enough: the field may hold something else by now.
      || (!(strict && e.how === 'typed') && sameValue(k.value, e.words))) || (e.how === 'ticked' && theirRow(e, known, sets))
    if (byWords) return []
    if (e.how === 'unticked' && told === null && theirRow(e, known, sets)) return []
    const id = `${e.key}\n${e.how}\n${e.words}\n${e.value}`
    if (input.settled.has(id)) return []
    const shown = isTick(e) ? (told === null ? (titled.length === 1 && e.how === 'ticked' ? titled[0].value : null) : TICK_WORDS[told === 'ticked' ? 'on' : 'off'][0]) : titled.length === 1 ? titled[0].value : null
    const name = e.heading || e.row || UNSEEN_WORDS.unnamed
    const value = e.how === 'typed' ? e.value : isTick(e) && (e.how === 'unticked' || told !== null || e.words === e.heading) ? UNSEEN_WORDS[e.how as 'ticked' | 'unticked'] : e.words
    const secret = [e.heading, e.name].some(isSecretFieldName)
    if (secret) return [{ id, label: name, shown: null, value: BROWSER_WORK_CARD_WORDS.pressSecret, secret: true as const }]
    return [{ id, label: isTick(e) && e.words !== '' && e.how === 'unticked' ? e.words : name, shown, value: value || UNSEEN_WORDS.empty }]
  })]
}
