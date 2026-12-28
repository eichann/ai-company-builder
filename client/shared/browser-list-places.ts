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
import { choiceByValue, choiceValue, choiceWords, sameWords, type FieldChoices, type PageChoices } from './browser-choices'
import { BROWSER_WORK_CARD_WORDS, withoutSecrets, type HeldWriteShape, type WorkFrame } from './browser-frame-writes'

/** One place of a write: `label` the Skill's heading for it (null: it binds none), `name` what the card calls it. */
export interface ListPlace { label: string | null; name: string; values: readonly string[]; /** A field one chooses from: the words that stand for its value (null: the page does not say which). */ words?: string | null; /** No choice reads as its value: a cell that says the value means it. */ byValue?: true; /** The page says a password is typed there: never shown. */ secret?: true }
export type ListSent = Readonly<Record<string, ListPlace>>
/** A first row as it went: what it held, and the row's values by heading at that moment. */
export interface ListSeen { sent: ListSent; row: Readonly<Record<string, string>> }

const text = (v: string) => browserValueText(v).normalize('NFC')
/** The same values, letter by letter (line breaks as one, NFC): what the promise's digest compares too. */
export const listSame = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => text(v) === text(b[i]))
const own = <T>(o: Readonly<Record<string, T>> | undefined, k: string): T | undefined => (o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)

/** Every place of a held write but the page's own anti-forgery tokens; `headings`: the page's own names of its fields, for a write whose fields nobody declared. */
export function listSent(frame: Pick<WorkFrame, 'path' | 'query' | 'bind' | 'show'>, shape: Pick<HeldWriteShape, 'path' | 'query' | 'fields'>, headings?: ReadonlyMap<string, BrowserFieldHeading> | null, choices?: PageChoices): ListSent {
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
    // A value none of its choices has is not one that was chosen there: compared as it is.
    const of = values.length === 1 && choices?.get(field)?.some(c => c[1] === values[0]) ? choices.get(field) : undefined
    sent[`field:${field}`] = { label, name: label ?? own(frame.show, field) ?? (page?.heading || field), values: [...values], ...(of ? { words: choiceWords(of, values[0]), ...(choiceByValue(of, values[0]) ? { byValue: true as const } : {}) } : {}), ...(page?.secret ? { secret: true as const } : {}) }
  }
  return sent
}

/** What a person reads of a place: the words of a choice, else what is sent. */
const saidBy = (p: ListPlace): readonly string[] => (typeof p.words === 'string' ? [p.words] : p.values)
/** Whether the place holds the cell: by the words of a choice, else letter by letter. */
export const listHolds = (p: ListPlace, cell: string): boolean => (typeof p.words === 'string' && sameWords(p.words, cell)) || ((typeof p.words !== 'string' || p.byValue === true) && listSame(p.values, [cell]))
/** Two places that hold the same, for the site and for a person. */
const alike = (a: ListPlace, b: ListPlace): boolean =>
  // What a chosen option sends is the site's own name for it: any other code point is another option.
  (typeof a.words === 'string' || typeof b.words === 'string' ? a.values.length === b.values.length && a.values.every((v, i) => browserValueText(v) === browserValueText(b.values[i])) : listSame(a.values, b.values)) && listSame(saidBy(a), saidBy(b))

/** What the first rows' fields offered to choose from, by place. */
export type ListChoices = Readonly<Record<string, FieldChoices>>
/** A cell that is none of the words its field offers, or that does not say which of them (`twice`). */
export interface ListLacks { name: string; cell: string; why: 'none' | 'twice'; offers: readonly string[] }
export function listLacks(name: string, cell: string, of: FieldChoices): ListLacks | null {
  const v = choiceValue(of, cell)
  return 'value' in v ? null : { name, cell, why: v.why, offers: [...new Set(of.filter(([words, value]) => words !== '' && value !== '').map(([words]) => words))] }
}

/** A place's value for a card: a password's, a token's or a session's is not shown, as on the card of a single write. */
export const listShown = (key: string, place: ListPlace): string =>
  (place.secret || [key.replace(/^field:/, ''), place.name].some(isSecretFieldName) ? BROWSER_WORK_CARD_WORDS.pressSecret : saidBy(place).map(withoutSecrets).join('、'))

/** The part of the application's digest (shared/core/browser-request.ts `browserRequestPartText`). */
export const listPart = (sent: ListSent): BrowserRequestPart => Object.fromEntries(Object.entries(sent).map(([k, p]) => [k, p.values.map(text)]))

/** The first place that differs, by the card's name for it, or null. */
export function listDiffers(expected: ListSent, held: ListSent): string | null {
  for (const key of new Set([...Object.keys(expected), ...Object.keys(held)])) {
    const e = own(expected, key)
    const h = own(held, key)
    if (!e || !h || !alike(e, h)) return (e ?? h)?.name ?? key
  }
  return null
}

/**
 * What this row's write must hold, from the first rows. `open`: the place whose value they do not explain — it differed
 * and is no column's, two explanations that disagree for this row, or a place not every first row had.
 */
export function listExpected(seen: readonly ListSeen[], row: Readonly<Record<string, string>>, choices: ListChoices = {}): { sent: ListSent } | { open: string } | { lacks: ListLacks } {
  if (seen.length === 0) return { open: '' }
  const sent: Record<string, ListPlace> = Object.create(null) as Record<string, ListPlace>
  for (const key of new Set(seen.flatMap(s => Object.keys(s.sent)))) {
    const places = seen.map(s => own(s.sent, key))
    const first = places.find(p => p !== undefined) as ListPlace
    if (places.some(p => p === undefined)) return { open: first.name }
    const held = places as ListPlace[]
    const of = own(choices, key)
    let lacks: ListLacks | null = null
    /** This row's cell as the place holds it. */
    const from = (cell: string): ListPlace[] => {
      if (typeof first.words !== 'string') return [{ ...first, values: [cell] }]
      const v = of && choiceValue(of, cell)
      if (v && 'value' in v) return [{ ...first, values: [v.value], words: choiceWords(of as FieldChoices, v.value) }]
      lacks = of ? listLacks(first.name, cell, of) : null
      return []
    }
    let could: ListPlace[]
    if (first.label !== null) {
      const cell = own(row, first.label)
      could = cell === undefined ? [] : from(cell)
    } else {
      could = Object.keys(row).filter(label => seen.every((s, i) => { const v = own(s.row, label); return v !== undefined && v !== '' && listHolds(held[i], v) })).flatMap(label => from(row[label]))
      if (held.every(p => alike(p, first))) could.push(first)
    }
    if (lacks) return { lacks }
    if (could.length === 0 || could.some(p => !alike(p, could[0]))) return { open: first.name }
    sent[key] = could[0]
  }
  return { sent }
}

/** What every row carries beside the cells the table shows under the Skill's headings: so that the one press hides nothing. */
export interface ListBeside { name: string; from: { label: string } | { value: string } }

/** From one row of the rest and what its write must hold (`listExpected`): a place no heading names, with the column it repeats or its one value. */
export function listBeside(seen: readonly ListSeen[], expected: ListSent): ListBeside[] {
  return Object.entries(expected).filter(([, p]) => p.label === null).map(([key, p]) => {
    const at = (s: ListSeen) => own(s.sent, key)
    const always = seen.every(s => { const was = at(s); return was !== undefined && alike(was, p) })
    const label = always ? undefined : Object.keys(seen[0].row).find(l => seen.every(s => { const was = at(s); return was !== undefined && listHolds(was, s.row[l]) }))
    return { name: p.name, from: label === undefined ? { value: listShown(key, p) } : { label } }
  })
}

/** The first of the row's values that reached no place of the first rows' writes: the table would say it goes in. */
export const listUnplaced = (seen: readonly ListSeen[], labels: readonly string[]): string | null =>
  labels.find(label => !seen.every(s => Object.values(s.sent).some(p => p.label === label || listHolds(p, own(s.row, label) ?? ''))) ) ?? null
