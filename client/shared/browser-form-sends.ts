/**
 * What the forms of the previewed pages said of where they send, kept to answer one question before the member is shown a
 * plan: is a write of it one the site's own form cannot make? A form whose address, query or `_method` no plan can name
 * (`cannotPlan`) is refused at the send, so a card for it would only waste the member's press. Pure.
 */
import { browserFrameMismatch } from '../../shared/core/browser-frame-match'
import type { BrowserBrowseElement, BrowserPageSnapshot } from './browser-browse'
import type { AdhocPlanWrite } from './browser-frame-writes'

type FormSend = NonNullable<BrowserBrowseElement['sends']>

export function createFormSends() {
  const seen = new Map<string, FormSend>()
  return {
    saw(page: Pick<BrowserPageSnapshot, 'elements'>): void {
      for (const { sends } of page.elements) if (sends) seen.set(JSON.stringify(sends), sends)
    },
    /** A form at a planned write's path cannot be planned, and no other form seen makes that write. */
    cannotSend(writes: readonly AdhocPlanWrite[]): boolean {
      const forms = [...seen.values()]
      const meets = (w: AdhocPlanWrite, s: FormSend, whole: boolean) => browserFrameMismatch(
        { method: w.method, path: w.path, query: whole ? w.query ?? null : null, max: w.max, fields: whole && w.fields._method !== undefined ? { _method: w.fields._method } : {} },
        { method: 'POST', path: `${s.path}${whole && s.query !== undefined ? `?${s.query}` : ''}`, fields: whole && s.as !== undefined ? { _method: s.as } : {} }) === null
      return writes.some(w => forms.some(s => s.cannotPlan && meets(w, s, false)) && !forms.some(s => !s.cannotPlan && meets(w, s, true)))
    },
  }
}
