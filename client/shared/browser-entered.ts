/**
 * What the AI put into the pages of a write run, and which of it goes out without anybody having seen it: the app's own
 * record of the fields its actions changed, compared right before a write leaves with the values the person gave or saw on
 * the plan's card. Facts only: no rule about a site, a field's name, or how a number or a date is written.
 *
 * What counts as the AI's (`BROWSER_ENTERED_SCRIPT`, in the isolated world, before and after each action):
 * - the field it typed into or chose in (`typed`, `chosen`), by what it typed or chose: a page that writes "1,200,000" for a typed
 *   1200000 changes nothing;
 * - a tick box or radio a press put on (`ticked`);
 * - a text field a press filled with words of the very thing pressed, or with a choice ticked before (`picked`: a
 *   candidate of a list; a choice taken by a button of its own).
 * Any other change (an address filled in for a postal code, a total) is the page's own and is not told; nor is what the
 * page only says in its text, an editable area, or a control it draws itself.
 *
 * Values stay in main's memory while the operator has the window: never the operator's, a log's or the server's.
 */
import { browserPromiseLabelKey, browserPromiseValueKey } from '../../shared/core/browser-run-promise'
import type { BrowserBrowseAction } from './browser-browse'
import type { HeldWriteShape } from './browser-frame-writes'

/** One field as the AI's last action on it left it. */
export interface EnteredField {
  /** The same field again, on this page or a later one of the run: its last value counts. */
  key: string
  /** The name it is sent under, '' when the page says none. */
  name: string
  heading: string
  how: 'typed' | 'chosen' | 'ticked' | 'picked'
  /** What it holds as the page would send it. */
  value: string
  /** What was typed, or the words of what was chosen, ticked or picked. */
  words: string
  /** On the very page that was asked, and still there. */
  here: boolean
}

/** What is about to be done, for the changes after it. No `ref`: the element that has the focus, or the one at `x`, `y`. */
export type EnteringAction =
  | { do: 'enter'; ref?: number; text: string }
  | { do: 'press'; ref?: number; x?: number; y?: number }

/** An operator's action as one that may change a field; null: it changes none (another page, a scroll, a wait). */
export function enteringOf(a: BrowserBrowseAction): EnteringAction | null {
  if (a.do === 'type') return { do: 'enter', text: a.text, ...('ref' in a ? { ref: a.ref } : {}) }
  if (a.do === 'select') return { do: 'enter', text: a.option, ref: a.ref }
  if (a.do === 'click') return 'ref' in a ? { do: 'press', ref: a.ref } : { do: 'press', x: a.x, y: a.y }
  return a.do === 'key' ? { do: 'press' } : null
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
  const label = el => clean(el.getAttribute('aria-label')) || (el.labels && el.labels[0] ? (el.labels[0].contains(el) ? said(el.labels[0]) : clean(el.labels[0].textContent)) : '')
  const group = el => { const g = el.closest('fieldset, [role=radiogroup], [role=group]'); return g ? clean(g.getAttribute('aria-label')) || clean((g.querySelector('legend') || {}).textContent) : '' }
  const got = new Map()
  let was = new Map(), doing = null
  const keep = all => { was = new Map(all.map(el => [el, now(el)])) }
  const took = words => {
    const all = fields()
    const row = words || (doing && doing.words) || ''
    const chosen = new Set(Array.from(got.values()).filter(g => g.how === 'ticked').flatMap(g => [clean(g.words), clean(g.value)]))
    for (const el of all) {
      const before = was.get(el), after = now(el)
      if (before === undefined || before === after) continue
      const enter = doing && doing.do === 'enter' && doing.el === el
      const press = words || (doing && doing.do === 'press')
      if (enter) got.set(el, { how: el.tagName === 'SELECT' ? 'chosen' : 'typed', words: doing.text, value: after })
      else if (tick(el)) { if (press && el.checked) got.set(el, { how: 'ticked', words: label(el), value: String(el.value) }); else got.delete(el) }
      else if (after === '') got.delete(el)
      else if (press && (row.includes(clean(after)) || chosen.has(clean(after)))) got.set(el, { how: 'picked', words: after, value: after })
      else if (got.has(el)) got.get(el).value = after
    }
    keep(all)
    if (got.size === 0) return []
    // Which one of those alike it is, counted once over the page.
    const seen = new Map(), at = new Map()
    for (const el of all) { const k = nameOf(el) + '\\n' + label(el), n = seen.get(k) || 0; seen.set(k, n + 1); at.set(el, k + '\\n' + n) }
    return Array.from(got, ([el, g]) => ({
      ...g, name: nameOf(el), heading: (tick(el) && group(el)) || label(el), here: el.isConnected,
      key: at.get(el) || [nameOf(el), label(el), -1].join('\\n'),
    }))
  }
  keep(fields())
  window.__acbEntered = {
    took,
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
const fieldsOf = (v: unknown): EnteredField[] | null => (Array.isArray(v) && v.every(f => isMap(f)
  && ['key', 'name', 'heading', 'value', 'words'].every(k => typeof f[k] === 'string') && typeof f.here === 'boolean' && ['typed', 'chosen', 'ticked', 'picked'].includes(f.how as string)) ? v as EnteredField[] : null)
export const readBrowserEntered = (v: unknown): EnteredField[] | null => fieldsOf(parsed(v))
export function readBrowserEntering(v: unknown): { fields: EnteredField[]; words: string } | null {
  const p = parsed(v)
  const fields = isMap(p) ? fieldsOf(p.fields) : null
  return fields && isMap(p) && typeof p.words === 'string' ? { fields, words: p.words } : null
}

/** The card's words about such fields: one line, then each value as seen → as it goes. */
export const UNSEEN_WORDS = Object.freeze({
  one: (field: string, seen: boolean) => (seen ? `${field}が、見せた値と違います` : `${field}に、見せていない値が入っています`),
  many: (n: number) => `見せていない値が${n}つ入っています`,
  change: (shown: string | null, value: string) => (shown === null ? value : `${shown} → ${value}`),
  ticked: '印を付けました',
  empty: '（空）',
  waits: '答えるまで送りません。',
})

/** One field a write carries that nobody saw: `shown` is the value they saw under its heading, when there is one. */
export interface UnseenField { id: string; label: string; shown: string | null; value: string }

/**
 * The fields the AI entered that this write carries and whose value is none the person gave or saw (`known`). Under a
 * heading that is exactly one value's name, only that value is theirs: two dates the other way round are found.
 * - Carried: the write has its name (of a page left behind: with its value there too), or its value anywhere. A tick box
 *   only by its name; a word looked for that is also another field's value is that field's.
 * - A picked candidate still standing on the page is looked at though its text is not sent: the write says only its number.
 * - Typed and not carried (a word looked for) is nothing of this write.
 * `settled`: the ids the person already answered 「書いてよい」 for.
 */
export function unseenFields(input: {
  entered: readonly EnteredField[]
  shape: Pick<HeldWriteShape, 'fields' | 'nested'>
  known: ReadonlyArray<{ label: string; value: string }>
  /** The plan's own fixed fields, told on its card. */
  fixed: Readonly<Record<string, string>>
  settled: ReadonlySet<string>
}): UnseenField[] {
  const { shape, known } = input
  const same = (a: string, b: string) => browserPromiseValueKey(a) === browserPromiseValueKey(b)
  const sent = [...shape.fields.values()].flat()
  const headed = (label: string) => input.entered.filter(e => browserPromiseLabelKey(e.heading) === label).length
  const named = (e: EnteredField) => {
    const under = shape.fields.get(e.name) ?? (shape.nested?.has(e.name) ? [] : null)
    return e.name !== '' && under !== null && (e.here || under.some(v => same(v, e.value) || same(v, e.words)))
  }
  const itself = (e: EnteredField) => named(e) || (e.how === 'picked' && e.here)
  return input.entered.flatMap((e) => {
    if (Object.prototype.hasOwnProperty.call(input.fixed, e.name)) return []
    const byValue = e.how !== 'ticked' && sent.some(v => same(v, e.value) || same(v, e.words))
      && !input.entered.some(o => o !== e && itself(o) && same(o.value, e.value))
    if (!itself(e) && !byValue) return []
    const label = browserPromiseLabelKey(e.heading)
    // The person's value and the plan's own row of it are one.
    const titled = label === '' ? [] : known.filter((k, i) => browserPromiseLabelKey(k.label) === label
      && !known.slice(0, i).some(o => browserPromiseLabelKey(o.label) === label && same(o.value, k.value)))
    const theirs = titled.length === 1 && headed(label) === 1 ? titled : known
    // What is behind a choice (1, 101) is a value of theirs only under its own heading: it may be any other value's number.
    const code = (e.how === 'chosen' || e.how === 'ticked') && theirs === known
    if (theirs.some(k => same(k.value, e.words) || (!code && same(k.value, e.value)))) return []
    const id = `${e.key}\n${e.words}\n${e.value}`
    return input.settled.has(id) ? [] : [{ id, label: e.heading || e.name, shown: titled.length === 1 ? titled[0].value : null, value: (e.how === 'typed' ? e.value : e.how === 'ticked' && e.words === e.heading ? UNSEEN_WORDS.ticked : e.words) || UNSEEN_WORDS.empty }]
  })
}
