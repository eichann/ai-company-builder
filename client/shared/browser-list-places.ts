/**
 * What one row's write holds, place by place, and what the next row's must hold (owner decision 2026-12-24, 案2). A place is
 * a body field, or an open part of the address. The first rows, each looked at by the member on its own card, say where
 * every place's value comes from: the heading the Skill binds it to, a column of the table, or the same value each time.
 * The rows sent by one press must then hold exactly that, whatever way the AI went about the page.
 *
 * Pure, and knows no subject. A place nothing explains is said so (`open`): such a list is never sent by one press.
 */
import { browserOpenSegments, browserPathSegments, browserPromiseImplicitField, browserValueText } from '../../shared/core/browser-run-promise'
import type { BrowserRequestPart } from '../../shared/core/browser-request'
import { isSecretFieldName } from '../../shared/core/browser-recording'
import type { BrowserFieldHeading } from './browser-browse'
import { BROWSER_WORK_CARD_WORDS, withoutSecrets, type HeldWriteShape, type WorkFrame } from './browser-frame-writes'

/** One place of a write: `label` the Skill's heading for it (null: it binds none), `name` what the card calls it. */
export interface ListPlace { label: string | null; name: string; values: readonly string[]; /** The page says a password is typed there: never shown. */ secret?: true }
export type ListSent = Readonly<Record<string, ListPlace>>
/** A first row as it went: what it held, and the row's values by heading at that moment. */
export interface ListSeen { sent: ListSent; row: Readonly<Record<string, string>> }

const text = (v: string) => browserValueText(v).normalize('NFC')
/** The same values, letter by letter (line breaks as one, NFC): what the promise's digest compares too. */
export const listSame = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => text(v) === text(b[i]))
const own = <T>(o: Readonly<Record<string, T>> | undefined, k: string): T | undefined => (o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)

/** Every place of a held write but the page's own anti-forgery tokens; `headings`: the page's own names of its fields, for a write whose fields nobody declared. */
export function listSent(frame: Pick<WorkFrame, 'path' | 'query' | 'bind' | 'show'>, shape: Pick<HeldWriteShape, 'path' | 'query' | 'fields'>, headings?: ReadonlyMap<string, BrowserFieldHeading> | null): ListSent {
  const sent: Record<string, ListPlace> = Object.create(null) as Record<string, ListPlace>
  const segments = browserPathSegments(shape.path)
  for (const i of browserOpenSegments(frame.path)) {
    let value = segments[i] ?? ''
    try { value = decodeURIComponent(value) } catch { /* as sent */ }
    sent[`path:${i}`] = { label: null, name: BROWSER_WORK_CARD_WORDS.pressTarget, values: [value] }
  }
  // A query the frame leaves open (`return={x}`): what was sent there is looked at and compared like any other place.
  if (frame.query?.includes('{')) sent.query = { label: null, name: BROWSER_WORK_CARD_WORDS.pressTarget, values: [shape.query ?? ''] }
  for (const [field, values] of shape.fields) {
    if (browserPromiseImplicitField(field)) continue
    const label = own(frame.bind, field) ?? null
    const page = headings?.get(field)
    sent[`field:${field}`] = { label, name: label ?? own(frame.show, field) ?? (page?.heading || field), values: [...values], ...(page?.secret ? { secret: true as const } : {}) }
  }
  return sent
}

/** A place's value for a card: a password's, a token's or a session's is not shown, as on the card of a single write. */
export const listShown = (key: string, place: ListPlace): string =>
  (place.secret || [key.replace(/^field:/, ''), place.name].some(isSecretFieldName) ? BROWSER_WORK_CARD_WORDS.pressSecret : place.values.map(withoutSecrets).join('、'))

/** The part of the application's digest (shared/core/browser-request.ts `browserRequestPartText`). */
export const listPart = (sent: ListSent): BrowserRequestPart => Object.fromEntries(Object.entries(sent).map(([k, p]) => [k, p.values.map(text)]))

/** The first place that differs, by the card's name for it, or null. */
export function listDiffers(expected: ListSent, held: ListSent): string | null {
  for (const key of new Set([...Object.keys(expected), ...Object.keys(held)])) {
    const e = own(expected, key)
    const h = own(held, key)
    if (!e || !h || !listSame(e.values, h.values)) return (e ?? h)?.name ?? key
  }
  return null
}

/**
 * What this row's write must hold, from the first rows. `open`: the place whose value they do not explain — it differed
 * and is no column's, two explanations that disagree for this row, or a place not every first row had.
 */
export function listExpected(seen: readonly ListSeen[], row: Readonly<Record<string, string>>): { sent: ListSent } | { open: string } {
  if (seen.length === 0) return { open: '' }
  const sent: Record<string, ListPlace> = Object.create(null) as Record<string, ListPlace>
  for (const key of new Set(seen.flatMap(s => Object.keys(s.sent)))) {
    const places = seen.map(s => own(s.sent, key))
    const first = places.find(p => p !== undefined) as ListPlace
    if (places.some(p => p === undefined)) return { open: first.name }
    let could: string[][]
    if (first.label !== null) {
      const value = own(row, first.label)
      could = value === undefined ? [] : [[value]]
    } else {
      const held = places as ListPlace[]
      could = Object.keys(row).filter(label => seen.every((s, i) => { const v = own(s.row, label); return v !== undefined && v !== '' && listSame(held[i].values, [v]) })).map(label => [row[label]])
      if (held.every(p => listSame(p.values, first.values))) could.push([...first.values])
    }
    if (could.length === 0 || could.some(v => !listSame(v, could[0]))) return { open: first.name }
    sent[key] = { ...first, values: could[0] }
  }
  return { sent }
}

/** What every row carries beside the cells the table shows under the Skill's headings: so that the one press hides nothing. */
export interface ListBeside { name: string; from: { label: string } | { value: string } }

/** From one row of the rest and what its write must hold (`listExpected`): a place no heading names, with the column it repeats or its one value. */
export function listBeside(seen: readonly ListSeen[], expected: ListSent): ListBeside[] {
  return Object.entries(expected).filter(([, p]) => p.label === null).map(([key, p]) => {
    const always = seen.every(s => listSame(own(s.sent, key)?.values ?? [], p.values))
    const label = always ? undefined : Object.keys(seen[0].row).find(l => seen.every(s => listSame(own(s.sent, key)?.values ?? [], [s.row[l]])))
    return { name: p.name, from: label === undefined ? { value: listShown(key, p) } : { label } }
  })
}

/** The first of the row's values that reached no place of the first rows' writes: the table would say it goes in. */
export const listUnplaced = (seen: readonly ListSeen[], labels: readonly string[]): string | null =>
  labels.find(label => !seen.every(s => Object.values(s.sent).some(p => p.label === label || listSame(p.values, [own(s.row, label) ?? '']))) ) ?? null
