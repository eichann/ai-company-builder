/**
 * What a page offers in a field one chooses from, as pairs: the words a person reads and the value the page sends for them
 * (「安全の基本」 → 2). The value only ever comes from here, the page's own field, never from the AI or the tool: a person is
 * shown the words, and what is sent is compared by both. Pure; the pairs stay on this PC.
 *
 * Read of a `<select>` with one choice and of radio buttons with a label. A choice the page draws itself is not read:
 * such a field is compared by what is sent, as any other.
 */
export type FieldChoices = ReadonlyArray<readonly [words: string, value: string]>
export type PageChoices = ReadonlyMap<string, FieldChoices>

/** More of them are not read: the field is then one the page draws itself, as far as the app knows. */
const MOST = { page: 20_000, field: 2_000 }

/** Fields of one name (a search at the top of the page beside the form's own) are one list: a word that means two things in it means none. */
export const BROWSER_CHOICES_SCRIPT = `(() => {
  const clean = s => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim()
  const label = el => {
    const named = clean(el.getAttribute('aria-label'))
    if (named || !el.labels || !el.labels[0]) return named
    const c = el.labels[0].cloneNode(true)
    c.querySelectorAll('input, select, textarea, script, style').forEach(n => n.remove())
    return clean(c.textContent)
  }
  const all = new Map()
  // A button that carries no words of its own: what stands beside it is not known.
  const wordless = new Set()
  let left = ${MOST.page}
  for (const el of document.querySelectorAll('select, input[type=radio i]')) {
    const name = el.getAttribute('name') || el.id
    if (!name || el.multiple) continue
    const said = el.tagName === 'SELECT' ? Array.from(el.options, o => [clean(o.label), String(o.value)]) : [[label(el), String(el.value)]]
    if (el.tagName !== 'SELECT' && !said[0][0]) wordless.add(name)
    left -= said.length
    if (left < 0) break
    all.set(name, (all.get(name) || []).concat(said))
  }
  // Names the page only carries on, as hidden values: it has no field of its own for them.
  const names = els => Array.from(els, el => el.getAttribute('name')).filter(Boolean)
  const own = new Set(names(document.querySelectorAll('input:not([type=hidden i]), select, textarea')))
  const repeats = Array.from(new Set(names(document.querySelectorAll('input[type=hidden i]')))).filter(name => !own.has(name)).slice(0, ${MOST.field})
  return JSON.stringify({ offers: Array.from(all).filter(([name, said]) => !wordless.has(name) && said.length <= ${MOST.field}), repeats })
})()`

const isPair = (v: unknown): v is [string, string] => Array.isArray(v) && v.length === 2 && v.every(x => typeof x === 'string')
/** One look at a page. */
export interface ChoicesSeen { offers: PageChoices; /** Fields it carries on as hidden values only. */ repeats: readonly string[] }
/** The page's answer read strictly, or null. */
export function readPageChoices(text: unknown): ChoicesSeen | null {
  let v: unknown
  try { v = typeof text === 'string' ? JSON.parse(text) : null } catch { return null }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  const { offers, repeats } = v as Record<string, unknown>
  if (!Array.isArray(offers) || !offers.every(f => Array.isArray(f) && f.length === 2 && typeof f[0] === 'string' && Array.isArray(f[1]) && f[1].every(isPair))) return null
  return Array.isArray(repeats) && repeats.every(n => typeof n === 'string') ? { offers: new Map(offers as Array<[string, FieldChoices]>), repeats } : null
}

/**
 * What is known of a page's fields after a look at it: what it offers itself, and, of the look before, only the fields it
 * carries on (a page that asks once more). A field of the same name of its own is another field.
 */
export const choicesAfter = (before: PageChoices, now: ChoicesSeen): PageChoices =>
  new Map([...now.repeats.flatMap((field) => { const of = before.get(field); return of ? [[field, of] as const] : [] }), ...now.offers])

/** Words as the window finds an option by them (`browseSelectScript`): its spaces as one. Nothing else is taken for the same. */
const wordsKey = (s: string): string => s.replace(/\s+/g, ' ').trim().normalize('NFC')
export const sameWords = (a: string, b: string): boolean => wordsKey(a) === wordsKey(b)

/** The words that stand for a value, or null: none, or more than one choice sends it. */
export function choiceWords(of: FieldChoices, value: string): string | null {
  const words = new Set(of.filter(c => c[1] === value).map(c => wordsKey(c[0])))
  return words.size === 1 ? [...words][0] : null
}
/** Whether a cell that says the value itself (a table that keeps the site's own numbers, or an empty one where nothing need be chosen) means it: no choice reads so. */
export const choiceByValue = (of: FieldChoices, value: string): boolean => of.some(c => c[1] === value) && !of.some(c => sameWords(c[0], value))
/** The value the words stand for; `twice`: they do not say which. Read back it must be the same words. A cell may also say the value itself (`choiceByValue`). */
export function choiceValue(of: FieldChoices, words: string): { value: string } | { why: 'none' | 'twice' } {
  const values = new Set(of.filter(c => sameWords(c[0], words)).map(c => c[1]))
  const [value] = values
  if (value === undefined) return !choiceByValue(of, words) ? { why: 'none' } : choiceWords(of, words) !== null ? { value: words } : { why: 'twice' }
  return values.size === 1 && choiceWords(of, value) !== null ? { value } : { why: 'twice' }
}

/** What a value stands for: its words, and whether they stand for it alone. */
const standsFor = (of: FieldChoices, value: string): string => {
  const words = choiceWords(of, value)
  return JSON.stringify(words === null ? null : [words, 'value' in choiceValue(of, words)])
}
/** Whether what a write sends stands for the same words, and those words for it, in both looks at its page. */
export const choicesAgree = (fields: ReadonlyMap<string, readonly string[]>, before: PageChoices, now: PageChoices): boolean =>
  [...fields].every(([field, values]) => {
    const [was, is] = [before.get(field), now.get(field)]
    return was === undefined && is === undefined ? true : was !== undefined && is !== undefined && values.every(v => standsFor(was, v) === standsFor(is, v))
  })
