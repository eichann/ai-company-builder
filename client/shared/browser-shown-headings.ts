/**
 * What stood under which heading on the screens the operator was shown, for the person's pre-send card alone: a page that
 * names none of its fields sends them under names of its own, and the card says beside each value where the same value was
 * on screen (page words, matched by the value, never a claim that the field was filled from there). Memory of one run's
 * window only: never the operator's, a log's, the server's or a record's.
 */
import { browserPromiseValueKey } from '../../shared/core/browser-run-promise'
import type { BrowserBrowseElement } from './browser-browse'

export interface ShownUnder { heading: string; value: string }
/** By where it stands: a later look at the same control, or a later choice of the same group, takes its place. */
export type ShownMemory = Map<string, ShownUnder>

/** A look: each box's text under its name, and what a single box one chooses from says under its group's heading. */
export function noteShown(memory: ShownMemory, elements: readonly BrowserBrowseElement[]): void {
  const inGroup = new Map<string, number>()
  for (const e of elements) if (e.role === 'item' && e.row) inGroup.set(e.row, (inGroup.get(e.row) ?? 0) + 1)
  for (const e of elements) {
    if (e.role === 'textbox') {
      if (e.name && e.value) memory.set(`ref ${e.ref}`, { heading: e.name, value: e.value })
      else memory.delete(`ref ${e.ref}`)
    } else if (e.role === 'item' && e.row && inGroup.get(e.row) === 1) memory.set(`ref ${e.ref}`, { heading: e.row, value: e.name })
  }
}

/** A press on a choice that says its group: of several side by side, the one pressed is the one that may go. */
export function notePressed(memory: ShownMemory, e: BrowserBrowseElement | undefined): void {
  if (e?.row && (e.role === 'item' || e.role === 'radio' || e.role === 'checkbox')) memory.set(`group ${e.row}`, { heading: e.row, value: e.name })
}

const bare = (v: string) => browserPromiseValueKey(v).replace(/\s+/g, ' ').trim()

/** The one heading this value stood under; null when it stood under none, or under more than one. */
export function headingShownBy(shown: readonly ShownUnder[], value: string): string | null {
  // One letter or digit says too little to be the same thing.
  if ([...bare(value)].length < 2) return null
  const under = new Set(shown.filter(s => bare(s.value) === bare(value)).map(s => s.heading))
  return under.size === 1 ? [...under][0] : null
}
