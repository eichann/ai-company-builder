/**
 * 「記録に入れた値」: what the app put into the company's record of a value it read on a site (browser-carried.ts), one line
 * each — the value, the site and when; and of a 業務の関数's answer the server put in, the value and the function. The app's own words, made after the server took the write; nothing to press.
 * Pure: the kind and the reader of a stored / streamed card.
 */
import { appCardKind } from './app-card'
import type { ByAi } from './browser-point'

/** `asked`: the record's field, and what stood in it, by which the thing was looked up on the site (an older app leaves it out). `aiRead`: the value is the AI's reading; `aiLine`: the page's line, for the person to look at (absent: something on it is not to be shown). */
export interface CarriedRecordedItem { label: string; value: string; site: string; at: string; asked?: { label: string; value: string }; aiRead?: ByAi; aiLine?: string }
export interface ComputedRecordedItem { label: string; value: string; calc: string }
/** `computed`: absent on an older card; an older app shows the `items` alone. */
export interface CarriedRecordedCard { id: string; companyId: string; items: CarriedRecordedItem[]; computed?: ComputedRecordedItem[] }

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

/** A stored / streamed card, validated (undefined when malformed). */
export function readCarriedRecordedCard(data: unknown): CarriedRecordedCard | undefined {
  const d = data as Record<string, unknown> | null
  if (!d || typeof d !== 'object' || !str(d.id, 200) || !str(d.companyId, 200) || !Array.isArray(d.items) || d.items.length > 50) return undefined
  const answers = d.computed === undefined ? [] : d.computed
  if (!Array.isArray(answers) || answers.length > 50 || d.items.length + answers.length === 0) return undefined
  const items: CarriedRecordedItem[] = []
  for (const raw of d.items) {
    const i = raw as Record<string, unknown> | null
    if (!i || !str(i.label, 200) || !str(i.value, 200) || !str(i.site, 300) || !str(i.at, 40) || Number.isNaN(Date.parse(i.at))) return undefined
    const asked = i.asked as Record<string, unknown> | null | undefined
    items.push({ label: i.label, value: i.value, site: i.site, at: i.at, ...(asked && str(asked.label, 200) && str(asked.value, 200) ? { asked: { label: asked.label, value: asked.value } } : {}), ...(i.aiRead === 'whole' || i.aiRead === 'part' ? { aiRead: i.aiRead, ...(str(i.aiLine, 400) ? { aiLine: i.aiLine } : {}) } : {}) })
  }
  const computed: ComputedRecordedItem[] = []
  for (const raw of answers) {
    const i = raw as Record<string, unknown> | null
    if (!i || !str(i.label, 200) || !str(i.value, 200) || !str(i.calc, 200)) return undefined
    computed.push({ label: i.label, value: i.value, calc: i.calc })
  }
  return { id: d.id, companyId: d.companyId, items, ...(computed.length > 0 ? { computed } : {}) }
}

export const CARRIED_RECORDED_CARD = appCardKind({ partType: 'data-carried-recorded', idPrefix: 'carried-recorded', field: 'carriedRecorded', read: readCarriedRecordedCard })
