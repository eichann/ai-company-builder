/**
 * 「記録に入れた値」: what the app put into the company's record of a value it read on a site (browser-carried.ts), one line
 * each — the value, the site and when. The app's own words, made after the server took the write; nothing to press.
 * Pure: the kind and the reader of a stored / streamed card.
 */
import { appCardKind } from './app-card'

export interface CarriedRecordedItem { label: string; value: string; site: string; at: string }
export interface CarriedRecordedCard { id: string; companyId: string; items: CarriedRecordedItem[] }

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

/** A stored / streamed card, validated (undefined when malformed). */
export function readCarriedRecordedCard(data: unknown): CarriedRecordedCard | undefined {
  const d = data as Record<string, unknown> | null
  if (!d || typeof d !== 'object' || !str(d.id, 200) || !str(d.companyId, 200) || !Array.isArray(d.items) || d.items.length === 0 || d.items.length > 50) return undefined
  const items: CarriedRecordedItem[] = []
  for (const raw of d.items) {
    const i = raw as Record<string, unknown> | null
    if (!i || !str(i.label, 200) || !str(i.value, 200) || !str(i.site, 300) || !str(i.at, 40) || Number.isNaN(Date.parse(i.at))) return undefined
    items.push({ label: i.label, value: i.value, site: i.site, at: i.at })
  }
  return { id: d.id, companyId: d.companyId, items }
}

export const CARRIED_RECORDED_CARD = appCardKind({ partType: 'data-carried-recorded', idPrefix: 'carried-recorded', field: 'carriedRecorded', read: readCarriedRecordedCard })
