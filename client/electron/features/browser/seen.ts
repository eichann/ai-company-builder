// What a site shows of a record's thing, kept in the record (`seen_on_site`, shared/core/seen-on-site.ts): the one place that
// writes it. The caller names a record and a field, nothing else: which page, which number and which words are the record's and
// its type's, so nobody can point a look at another page. The look itself (a window, an AI that points) is a port: this file
// knows no window, and a service's API could stand behind the same port.
//
// What always holds:
// - only what the app read for certain is kept; anything else is an answer with a reason, and the record stays as it is;
// - a word nobody declared, read as the thing's own, ends the look: no later page is asked for another answer;
// - the first time in a business, each person sees the place first (`to-confirm`, then `keep`). Which places they confirmed is
//   kept on this PC (seen-confirmed.ts) with all that made the place what it was: the type and its version, the site, the
//   address's form, how the page is made. Any of it changed = asked again, and always where no heading names the number. So is
//   it when a person took back what was kept from there, on this record or another. That the page is this record's own thing
//   is checked every time by its number (`readSeen`), pressed or not;
// - whose turn it is comes with the state and has a place of its own to confirm, by the same press; unread, unconfirmed or
//   not all of them is `unread`, never a part of the people and never the ones of an earlier look;
// - where the type tells the turn by the table of the steps, only the thing's own page tells it: a list may say the state, and
//   then its own page is opened too, but what the list says of the step is never taken in its place;
// - the record is written at the version it had before the look: changed meanwhile = `changed`, never overwritten;
// - with nobody there (`person: false`) an unconfirmed thing is never kept, and nothing waits for a press.
import { randomUUID } from 'node:crypto'
import { carriedNote } from '../../../shared/browser-carried'
import type { PointItem, PointPage } from '../../../shared/browser-point'
import { sameDomainPath } from '../../../shared/browser-browse'
import { inStepsTable, readSeenAndTurn, readTurnOfSteps, type Turn } from '../../../shared/browser-seen-turn'
import { readSeen, seenItem, type Seen } from '../../../shared/browser-seen-state'
import type { HowSeen, SeenOutcome, SeenShown, TurnSeen } from '../../../shared/seen-on-site'
import type { LedgerEntry } from '../../../../shared/core/record-ledger'
import type { FieldDef, TypeDefinition } from '../../../../shared/core/record-types'
import type { RecordDetail, RecordTypeView } from '../../../../shared/types/records'
import type { RecordsApi, RecordTurnAccess } from '../../records/api'
import type { ConfirmedPlaces } from './seen-confirmed'

export const SEEN_LIMITS = Object.freeze({ confirmMs: 10 * 60_000, waiting: 20, together: 10 })

/** One page to look at, read only. `read`: what the AI's answer comes to on the app's own copy of the page. */
export interface PageLook {
  companyId: string
  host: string
  /** The page's address on the site (`/…`). */
  path: string
  /** The thing's number: a page without it is not the page asked for. */
  target: string
  /** What the AI is asked to point at; null: nothing, the app reads the page by its marks alone. */
  item: PointItem | null
  read: (answer: string, page: PointPage) => ReadOff | null
  /** Somebody is there to look: pictures of the places come with it. */
  pictures: boolean
  /** The member asked for this look just now: a window of the site the AI is done with is closed first (`closeDone`). */
  asked?: boolean
  signal?: AbortSignal
}
/** What the page says, and the lines it was read off (`BrowserPageWords.lines`), for the person to see. */
export interface ReadOff { seen: Seen; lines: number[] }
/** `pictures`: the page with each of those lines marked (data addresses), for the person's press alone; never kept. */
export type PageLooked<Why extends string = string> = { kind: 'read'; seen: Seen; pictures: string[] | null }
  /** `here`: only this page gave nothing, and another may (`absent`: it came whole and the thing is not on it; `unread`: it could not be read). Without it no page of the site would. */
  | { kind: 'not-read'; why: Why; here?: 'absent' | 'unread' }

export interface SeenDeps<Why extends string> {
  records: Pick<RecordsApi, 'openTurn'>
  look: (ask: PageLook) => Promise<PageLooked<Why>>
  /** The AI agent that points (its id goes into the ledger). */
  agent: () => string
  /** "Still the same person, company and switch?" from now on (features/browser/context.ts). */
  capture: (scope: { companyId: string }) => () => boolean
  /** The places the signed-in person confirmed on this PC (seen-confirmed.ts). */
  confirmed: ConfirmedPlaces
  now?: () => number
}

interface Held extends SeenShown { same: () => boolean; companyId: string; recordId: string; action: string; args: Record<string, string>; note: string; version: number; places: string[] }

const codeOf = (error: unknown) => (error as { code?: unknown } | null)?.code
const enc = encodeURIComponent

/** The site and the path of the record's own address, or null (`sameDomainPath`: `https` on its usual port, nobody's name in it; no page kept behind the `#`, which would open another one). */
function pageOf(url: unknown): { host: string; path: string } | null {
  if (typeof url !== 'string' || !URL.canParse(url) || /^#!?\//.test(new URL(url).hash)) return null
  const host = new URL(url).hostname
  const path = sameDomainPath(url, host)
  return path === null ? null : { host, path }
}

/**
 * The address with `#` for whatever may be one thing's own: every part but plain words in ASCII letters, and its number.
 * `apart`: a number that is not the thing's stays (the 12 of `/app/12/items/8841` says which form it is), to compare places; never shown.
 */
export function addressForm(path: string, key: string, apart = false): string {
  const u = new URL(path, 'https://site.invalid')
  const plain = (part: string) => { try { return decodeURIComponent(part) } catch { return part } }
  const parts = [...u.pathname.split('/').map(plain), ...[...u.searchParams].flat()]
  // The site's own number of the thing, unless its number is in the address itself.
  const last = parts.includes(key) ? -1 : parts.map(p => /^\d+$/.test(p)).lastIndexOf(true)
  const form = (part: string, i: number) => (part.includes(key) || !/^[A-Za-z_.-]*$/.test(part) && !(apart && /^\d+$/.test(part) && i !== last) ? '#' : part)
  const formed = parts.map(form)
  const asked = formed.slice(u.pathname.split('/').length)
  return formed.slice(0, u.pathname.split('/').length).join('/') + (asked.length > 0 ? `?${asked.flatMap((k, i) => (i % 2 === 0 ? [`${k}=${asked[i + 1]}`] : [])).sort().join('&')}` : '')
}

/** Which state is looked at: the field itself, or the one that says whether the thing under a number (`waitsBy`, the number's field) still waits. */
export type SeenField = { field: string } | { waitsBy: string }
/** The one such field of the type; of two, which may answer differently, neither. */
function waitingFieldOf(def: TypeDefinition | undefined, number: string): string | null {
  const found = Object.entries(def?.fields ?? {}).filter(([, f]) => f.seenOnSite?.key === number && Object.values(f.seenOnSite.means ?? {}).includes('waiting'))
  return found.length === 1 ? found[0][0] : null
}

/** Where the thing is looked for, in order: the lists its type names, then its own page. All on one site, or null. */
function pagesOf(lists: readonly string[], page: unknown): { host: string; pages: Array<{ path: string; listed: boolean }> } | null {
  const own = pageOf(page)
  const listed = lists.map(pageOf)
  const host = own?.host ?? listed[0]?.host
  // An address of the record that cannot be looked at is told, never passed over; so is one of another site.
  if (!host || (page && !own) || listed.some(l => l?.host !== host)) return null
  const pages = listed.map(l => ({ path: l!.path, listed: true }))
  return { host, pages: own && !pages.some(p => p.path === own.path) ? [...pages, { path: own.path, listed: false }] : pages }
}

/** Whether what was last seen of this record was taken back: a person said it was wrong, so a person looks again. */
export function takenBack(entries: readonly LedgerEntry[], action: string): boolean {
  const last = Math.max(...entries.filter(e => e.actorKind === 'ai' && e.action === action).map(e => e.version))
  return entries.some(e => e.reversesVersion === last)
}

export function createSeenOnSite<Why extends string>(deps: SeenDeps<Why>) {
  const now = deps.now ?? Date.now
  const waiting = new Map<string, Held & { until: number }>()

  /** With the AI's own credential, a new one each time (two looks at once do not end each other's): what a look keeps is the AI's in the ledger, never the person's. */
  async function withRecords<T>(companyId: string, scope: 'read' | 'act', run: (access: RecordTurnAccess) => Promise<T>): Promise<T | null> {
    const access = await deps.records.openTurn(companyId, { conversationId: `seen-on-site-${randomUUID()}`, agent: deps.agent(), scope })
    if (!access) return null
    try { return access.scope === scope ? await run(access) : null } finally { await access.close() }
  }

  /** The person confirmed the place, and nothing kept from it was taken back since; what cannot be read counts as taken back. */
  async function stillConfirmed(companyId: string, place: string): Promise<boolean> {
    const kept = deps.confirmed.kept(companyId, place)
    if (!kept) return false
    try {
      return await withRecords(companyId, 'read', async access => {
        const records = [...new Set(kept.map(k => k.recordId))]
        for (let i = 0; i < records.length; i += SEEN_LIMITS.together) {
          const histories = await Promise.all(records.slice(i, i + SEEN_LIMITS.together).map(async id => {
            const { entries } = await access.call('GET', `/item/${enc(id)}/history`) as { entries: LedgerEntry[] }
            return kept.some(k => k.recordId === id && entries.some(e => e.reversesVersion === k.version))
          }))
          if (histories.includes(true)) return false
        }
        return true
      }) === true
    } catch { return false }
  }

  async function write(held: Held, pressed: boolean): Promise<SeenOutcome<Why>> {
    let sent = false
    try {
      const done = await withRecords(held.companyId, 'act', async access => {
        // Right before it is sent: stopped, signed out or taken back while the credential came.
        if (!held.same()) return false
        sent = true
        await access.call('POST', `/item/${enc(held.recordId)}/actions/${enc(held.action)}`, { expectedVersion: held.version, args: held.args, note: held.note })
        return true
      })
      if (!done) return { kind: 'not-kept', why: held.same() ? 'refused' : 'gone' }
    } catch (error) {
      const code = codeOf(error)
      if (code === 'VERSION_CONFLICT') return { kind: 'changed' }
      return sent && (code === undefined || code === 'OFFLINE' || code === 'SERVER_ERROR') ? { kind: 'unknown' } : { kind: 'not-kept', why: 'refused' }
    }
    // Another person may be signed in by now: this one's place is not theirs, nor is what was read.
    if (!held.same()) return { kind: 'unknown' }
    // Kept first: a place counts as confirmed only once what was read there is in the record.
    for (const place of held.places) deps.confirmed.add(held.companyId, place, { recordId: held.recordId, version: held.version + 1 }, pressed)
    const { value, valueLabel, number, site, at, how, means, turn } = held
    return { kind: 'kept', value, valueLabel, number, site, at, how, means, turn }
  }

  /** The record, what its type says of the field, and its history. */
  async function asked(access: RecordTurnAccess, recordId: string, of: SeenField) {
    // The history after the record, never before it: what was taken back in between then stands in it (or the write finds another version).
    const { record } = await access.call('GET', `/item/${enc(recordId)}`) as RecordDetail
    const { entries } = await access.call('GET', `/item/${enc(recordId)}/history`) as { entries: LedgerEntry[] }
    const { types } = await access.call('GET', '/types') as { types: RecordTypeView[] }
    const def: TypeDefinition | undefined = types.find(t => t.definition.name === record.type)?.definition
    const field = 'field' in of ? of.field : waitingFieldOf(def, of.waitsBy)
    const fieldDef: FieldDef | undefined = def && field !== null && Object.prototype.hasOwnProperty.call(def.fields, field) ? def.fields[field] : undefined
    return { record, entries, def, field, fieldDef }
  }

  return {
    /**
     * Look at the page of a record's thing and keep what it shows. The door for a press and for a time of day alike:
     * `person` is the only difference (whether somebody is there to confirm the first time).
     */
    async look({ companyId, recordId, person, signal, ...of }: { companyId: string; recordId: string; person: boolean; signal?: AbortSignal } & SeenField): Promise<SeenOutcome<Why>> {
      const current = deps.capture({ companyId })
      const same = () => current() && !signal?.aborted
      let read
      try {
        read = await withRecords(companyId, 'read', access => asked(access, recordId, of))
      } catch (error) {
        return { kind: 'not-looked', why: codeOf(error) === 'OFFLINE' ? 'offline' : 'no-record' }
      }
      if (!read) return { kind: 'not-looked', why: 'offline' }
      const { record, entries, def, field, fieldDef } = read
      const seen = fieldDef?.seenOnSite
      if (!def || field === null || !fieldDef || !seen) return { kind: 'not-looked', why: 'no-record' }
      const { from } = def.actions[seen.action]
      if (record.fromOldConnection || (from && (record.state === null || !from.includes(record.state)))) return { kind: 'not-looked', why: 'not-now' }
      const key = record.fields[seen.key]
      const where = pagesOf(seen.lists ?? [], record.fields[seen.page])
      if (typeof key !== 'string' || key.trim() === '' || !where) return { kind: 'not-looked', why: 'no-page' }
      const asksAgain = takenBack(entries, seen.action)
      if (asksAgain && !person) return { kind: 'unsure', why: 'not-confirmed', line: null }

      const whose = seen.keyHeading && seen.turn && !('onlyOne' in seen.turn)
        ? { ...seen.turn, keyHeading: seen.keyHeading, while: Object.keys(seen.means ?? {}).filter(option => seen.means?.[option] === 'waiting') } : null
      const theirTurn: { read: Turn | null } = { read: null }
      const lookAt = (path: string) => deps.look({
        companyId, host: where.host, path, target: key, item: seenItem(fieldDef, seen),
        // Both off one copy of the page: they cannot be of two moments.
        read: (answer, words) => {
          const { state, turn } = whose ? readSeenAndTurn(answer, seen, whose, words, key) : { state: readSeen(answer, seen, words, key), turn: null }
          theirTurn.read = turn
          // A turn's lines are of the page as it was pointed at, without the empty ones.
          const others = turn?.kind === 'turn' ? turn.at.map(i => words.lines[i].at) : []
          return state && { seen: state, lines: state.kind === 'seen' ? [...new Set([state.at, ...others])] : [] }
        },
        pictures: person, ...(signal ? { signal } : {}),
      })
      // The first page that says it for certain. On none of them is never an end of it: what is told is why it could not be read.
      let found: { seen: Extract<Seen, { kind: 'seen' }>; pictures: string[] | null; path: string; listed: boolean } | null = null
      let absent: SeenOutcome<Why> | null = null, unread: SeenOutcome<Why> | null = null
      for (const { path, listed } of where.pages) {
        theirTurn.read = null
        const looked = await lookAt(path)
        if (!same()) return { kind: 'not-kept', why: 'gone' }
        if (looked.kind === 'not-read') {
          const told = { kind: 'not-looked' as const, why: looked.why, site: where.host }
          if (!looked.here) return told
          if (looked.here === 'absent') absent ??= told
          else unread ??= told
        } else if (looked.seen.kind === 'unsure') {
          // A word nobody declared is the site's answer, not a page that could not be read: no later page overrules it.
          if (looked.seen.why === 'other-words') return looked.seen
          unread ??= looked.seen
        } else { found = { seen: looked.seen, pictures: looked.pictures, path, listed }; break }
      }
      if (!found) return (unread ?? absent)!
      const { seen: { value, number, line, read: { where: stands, headings, layout } }, path, listed } = found
      const means = seen.means?.[value] ?? null
      const own = where.pages.find(p => !p.listed)
      // The type's own lists, made alike, are one place: a thing that went on to the next list asks for no other press.
      const form = listed ? 'listed' : addressForm(path, key, true)
      let turnForm = form, { pictures } = found
      // Its own page is opened for the table, and what else the list's page shows is not taken for it.
      if (whose && inStepsTable(whose) && listed && own && means === 'waiting') {
        theirTurn.read = null
        const over = Object.entries(seen.words).flatMap(([option, said]) => (seen.means?.[option] === 'waiting' ? [] : said))
        const looked = await deps.look({
          companyId, host: where.host, path: own.path, target: key, item: null, pictures: person, ...(signal ? { signal } : {}),
          read: (_answer, words) => {
            const turn = theirTurn.read = readTurnOfSteps(whose, over, words, key)
            return turn.kind === 'turn' ? { seen: found.seen, lines: turn.at.map(i => words.lines[i].at) } : { seen: { kind: 'unsure', why: 'not-its-own', line: null }, lines: [] }
          },
        })
        if (!same()) return { kind: 'not-kept', why: 'gone' }
        // Signed out, the site's window open: told as for every page. What only this page did not give leaves the state as read.
        if (looked.kind === 'not-read' && !looked.here) return { kind: 'not-looked', why: looked.why, site: where.host }
        turnForm = addressForm(own.path, key, true)
        // One press is for both places, so both are shown.
        if (looked.kind === 'read' && looked.seen.kind === 'seen') pictures = pictures && looked.pictures && [...pictures, ...looked.pictures]
      }
      const theirs = theirTurn.read
      const how: HowSeen = { where: stands, headings, address: addressForm(path, key) }
      const placeOf = (at: string, what: unknown) => JSON.stringify([def.name, def.version, field, where.host, at, what])
      const place = placeOf(form, [stands, headings, layout])
      // The place of whose turn it is, apart: it goes when it is nobody's any more, and the state is still kept with nobody there.
      const turnPlace = theirs?.kind === 'turn' ? placeOf(turnForm, theirs.read) : null
      // Where no heading says which number the page is of, a person looks every time.
      const confirmed = !asksAgain && headings.number !== null && await stillConfirmed(companyId, place)
      const turnConfirmed = turnPlace !== null && !asksAgain && await stillConfirmed(companyId, turnPlace)
      if (!same()) return { kind: 'not-kept', why: 'gone' }
      if (!confirmed && !person) return { kind: 'unsure', why: 'not-confirmed', line }
      // Nothing is kept either: it would be written again at every look until somebody presses, and nobody is told whose turn it is.
      if (!person && means === 'waiting' && turnPlace !== null && !turnConfirmed) return { kind: 'unsure', why: 'not-confirmed', line }
      const toPress = !confirmed || (person && turnPlace !== null && !turnConfirmed)
      const turn: TurnSeen | null = means !== 'waiting' || !whose ? null
        : theirs?.kind === 'turn' ? { is: 'read', now: theirs.now, route: theirs.route } : { is: 'unread' }
      const at = new Date(now()).toISOString()
      const shown: SeenShown = { value, valueLabel: fieldDef.optionLabels?.[value] ?? value, number, site: where.host, at, how, means, turn }
      const held: Held = {
        ...shown, same, places: [place, ...(turn?.is === 'read' ? [turnPlace!] : [])], companyId, recordId, action: seen.action, args: { [field]: value, [seen.at]: at }, version: record.version,
        note: carriedNote([{ label: fieldDef.label, value: { from: { site: where.host, at } } }]),
      }
      if (!toPress) return write(held, false)
      if (!pictures) return { kind: 'unsure', why: 'no-picture', line }
      for (const [id, w] of waiting) if (w.until <= now() || (w.companyId === companyId && w.recordId === recordId && w.action === seen.action)) waiting.delete(id)
      if (waiting.size >= SEEN_LIMITS.waiting) waiting.delete(waiting.keys().next().value!)
      const id = randomUUID()
      waiting.set(id, { ...held, until: now() + SEEN_LIMITS.confirmMs })
      return { kind: 'to-confirm', id, ...shown, line, pictures }
    },

    /** The person saw the place and pressed: kept once, as it was shown to them. */
    async keep(companyId: string, id: string): Promise<SeenOutcome<Why>> {
      const w = waiting.get(id)
      if (!w || w.companyId !== companyId) return { kind: 'not-kept', why: 'gone' }
      waiting.delete(id)
      if (w.until <= now()) return { kind: 'not-kept', why: 'gone' }
      return write(w, true)
    },
  }
}
