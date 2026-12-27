/**
 * What the forms of the previewed pages said of what they send, kept in the app for as long as the work goes on:
 * - is a write of the plan one the site's own form cannot make (`cannotSend`)? Its query or `_method` no plan can name is
 *   refused at the send, so a card for it would only waste the member's press;
 * - does a write go to the item the preview had open, where a hidden field says which (`elsewhere`, `unsure`)? The value sent is
 *   compared with those the preview's form for that address held. Which hidden fields say nothing of the item (a token that is
 *   new each time) is the operator's judgment, by name; one it does not name is compared.
 * Values never leave the app's memory but for the person's own card. Pure.
 */
import { browserOverrideMethod } from '../../shared/core/browser-skill'
import { browserFrameMismatch } from '../../shared/core/browser-frame-match'
import type { BrowserBrowseElement, BrowserPageSnapshot } from './browser-browse'
import { browserPromiseImplicitField } from '../../shared/core/browser-run-promise'
import { isSecretFieldName } from '../../shared/core/browser-recording'
import { BROWSER_WORK_CARD_WORDS, pressValueShowable, type AdhocPlanWrite, type HeldWriteShape } from './browser-frame-writes'

type FormSend = NonNullable<BrowserBrowseElement['sends']>
/** A hidden field sent with another value than any the preview saw. `brief`: short enough for the card to say both. */
export interface CarriedElsewhere { name: string; was: string; now: string; brief: boolean }
type PlannedWrite = Pick<AdhocPlanWrite, 'method' | 'path' | 'max' | 'fields'> & { query?: string | null }

const BRIEF_MAX = 40
const LATE_MAX = 10
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text)
const OPEN_PART_RE = /\{[^}]*\}/

export function createFormSends() {
  const seen = new Map<string, FormSend>()
  /** What the addresses seen say may be an item (a segment or a query's value), and those of the pages each form was on. */
  const items = new Set<string>(), own = new Map<string, Set<string>>()
  const partsOf = (address: string) => address.split(/[/?&#=]/).filter(p => p !== '')
  /** One held empty and filled since says another item only as one of those: not the time, a browser's answer, or the page's own item. */
  const anotherItem = (form: FormSend, now: string) => items.has(now) && !own.get(JSON.stringify(form))?.has(now)
  const meets = (w: PlannedWrite, s: FormSend, whole: boolean) => browserFrameMismatch(
    { method: w.method, path: w.path, query: whole ? w.query ?? null : null, max: w.max, fields: whole && w.fields._method !== undefined ? { _method: w.fields._method } : {} },
    { method: 'POST', path: `${s.path}${whole && s.query !== undefined ? `?${s.query}` : ''}`, fields: whole && s.as !== undefined ? { _method: s.as } : {} }) === null
  /** A value as it is compared: a form sends its line breaks as CRLF, whatever the page holds. */
  const said = (values: readonly string[]) => values.map(v => v.replace(/\r\n?/g, '\n')).join('\n')
  const compared = (s: FormSend, varies: readonly string[]) => (s.carries ?? []).filter(([name]) => !varies.includes(name)).map(([name, values]) => [name, said(values)] as const)
  const formsOf = (shape: HeldWriteShape) => {
    const as = shape.fields.get('_method')?.[0]
    const to: PlannedWrite = { method: 'POST', path: shape.path, query: shape.query, max: 1, fields: as !== undefined ? { _method: browserOverrideMethod(as) } : {} }
    return [...seen.values()].filter(s => meets(to, s, true))
  }
  return {
    saw(page: Pick<BrowserPageSnapshot, 'address' | 'elements'>): void {
      for (const { sends } of page.elements) {
        if (!sends) continue
        const key = JSON.stringify(sends)
        seen.set(key, sends)
        own.set(key, new Set([...(own.get(key) ?? []), ...partsOf(page.address)]))
      }
      this.passed(page)
    },
    /** A page shown while it works: what it writes to is compared with the preview's forms alone, but its addresses say items too. */
    passed(page: Pick<BrowserPageSnapshot, 'address' | 'elements'>): void {
      for (const address of [page.address, ...page.elements.map(e => e.path ?? '')]) for (const p of partsOf(address)) items.add(p)
    },
    /** A form at a planned write's path cannot be planned, and no other form seen makes that write. */
    cannotSend(writes: readonly AdhocPlanWrite[]): boolean {
      const forms = [...seen.values()]
      return writes.some(w => forms.some(s => s.cannotPlan && meets(w, s, false)) && !forms.some(s => !s.cannotPlan && meets(w, s, true)))
    },
    /**
     * Nothing to compare what a write is to with: no form of it was seen though its address does not say it either, or the
     * forms seen for one address held different values.
     */
    unsure(writes: readonly PlannedWrite[], varies: readonly string[]): boolean {
      return writes.some(w => {
        const forms = [...seen.values()].filter(s => meets(w, s, true))
        if (forms.length === 0) return !OPEN_PART_RE.test(w.path)
        return [...new Set(forms.map(f => f.path))].some(path => new Set(forms.filter(f => f.path === path).map(f => JSON.stringify(compared(f, varies)))).size > 1)
      })
    },
    /** The hidden fields of a write about to be sent that are not as one of the preview's forms for that address held them, all together (the nearest one's differences). */
    elsewhere(shape: HeldWriteShape, varies: readonly string[]): CarriedElsewhere[] {
      const differs = formsOf(shape).map(form => compared(form, varies).flatMap(([name, was]) => {
        const sent = shape.fields.get(name), now = said(sent ?? [])
        return sent && now !== was && (was !== '' || anotherItem(form, now)) ? [{ name, was, now, brief: was.length <= BRIEF_MAX && now.length <= BRIEF_MAX }] : []
      }))
      return differs.sort((a, b) => a.length - b.length)[0] ?? []
    },
    /**
     * What a write sent that the preview could not see: a field its form there did not have, or had hidden and empty,
     * put in by the page's program (asked about first only where it says another item: `elsewhere`). For the card's closer look alone, and nothing is
     * asked: a token's value is not told.
     */
    late(shape: HeldWriteShape): string[] {
      const forms = formsOf(shape)
      if (forms.length === 0) return []
      return [...shape.fields].flatMap(([name, sent]) => {
        const value = sent.filter(v => v !== '').join('、')
        const known = forms.some(f => f.shows?.includes(name) || f.carries?.some(([n, values]) => n === name && values.some(v => v !== '')))
        if (value === '' || known || browserPromiseImplicitField(name) || isSecretFieldName(name) || !pressValueShowable(name + value)) return []
        return [BROWSER_WORK_CARD_WORDS.sentUnseen(cut(name, 80), cut(value, 80))]
      }).slice(0, LATE_MAX)
    },
  }
}
