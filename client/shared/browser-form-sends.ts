/**
 * What the forms of the previewed pages said of what they send, kept in the app for as long as the work goes on:
 * - is a write of the plan one the site's own form cannot make (`cannotSend`)? Its query or `_method` no plan can name is
 *   refused at the send, so a card for it would only waste the member's press;
 * - does a write go to the item the preview had open, where a hidden field says which (`elsewhere`, `unsure`)? The value sent is
 *   compared with those the preview's form for that address held. Which hidden fields say nothing of the item (a token that is
 *   new each time) is the operator's judgment, by name; one it does not name is compared.
 * Values never leave the app's memory but for the person's own card. Pure.
 */
import { browserFrameMismatch } from '../../shared/core/browser-frame-match'
import type { BrowserBrowseElement, BrowserPageSnapshot } from './browser-browse'
import type { AdhocPlanWrite, HeldWriteShape } from './browser-frame-writes'

type FormSend = NonNullable<BrowserBrowseElement['sends']>
/** A hidden field sent with another value than any the preview saw. `brief`: short enough for the card to say both. */
export interface CarriedElsewhere { name: string; was: string; now: string; brief: boolean }
type PlannedWrite = Pick<AdhocPlanWrite, 'method' | 'path' | 'max' | 'fields'> & { query?: string | null }

const BRIEF_MAX = 40
const OPEN_PART_RE = /\{[^}]*\}/

export function createFormSends() {
  const seen = new Map<string, FormSend>()
  const meets = (w: PlannedWrite, s: FormSend, whole: boolean) => browserFrameMismatch(
    { method: w.method, path: w.path, query: whole ? w.query ?? null : null, max: w.max, fields: whole && w.fields._method !== undefined ? { _method: w.fields._method } : {} },
    { method: 'POST', path: `${s.path}${whole && s.query !== undefined ? `?${s.query}` : ''}`, fields: whole && s.as !== undefined ? { _method: s.as } : {} }) === null
  /** By name, every value the forms held for it (more than one: which of them is meant is not known). */
  const heldBy = (forms: readonly FormSend[], varies: readonly string[]) => {
    const by = new Map<string, Set<string>>()
    for (const f of forms) for (const [name, values] of f.carries ?? []) if (!varies.includes(name)) by.set(name, (by.get(name) ?? new Set()).add(values.join('\n')))
    return by
  }
  return {
    saw(page: Pick<BrowserPageSnapshot, 'elements'>): void {
      for (const { sends } of page.elements) if (sends) seen.set(JSON.stringify(sends), sends)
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
        return [...new Set(forms.map(f => f.path))].some(path => [...heldBy(forms.filter(f => f.path === path), varies).values()].some(v => v.size > 1))
      })
    },
    /** The hidden fields of a write about to be sent whose value none of the preview's forms for that address held. */
    elsewhere(shape: HeldWriteShape, varies: readonly string[]): CarriedElsewhere[] {
      const as = shape.fields.get('_method')?.[0]
      const to: PlannedWrite = { method: 'POST', path: shape.path, query: shape.query, max: 1, fields: as !== undefined ? { _method: as } : {} }
      return [...heldBy([...seen.values()].filter(s => meets(to, s, true)), varies)].flatMap(([name, held]) => {
        const sent = shape.fields.get(name)
        if (!sent || held.has(sent.join('\n'))) return []
        const was = [...held].join('、').replace(/\n/g, '、'), now = sent.join('、')
        return [{ name, was, now, brief: was.length <= BRIEF_MAX && now.length <= BRIEF_MAX }]
      })
    },
  }
}
