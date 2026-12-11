/**
 * A record's audience (範囲, records.md "Audiences", owner decision 2026-12-11) and what is made from it:
 * **the one place that decides whether a new or newly linked record takes its sources' audience**. Every
 * writer asks it (the service writer, the generic create, linking later, sharing, undo), so no caller has to
 * remember that a source is restricted; whoever sets an audience on a record is not known here (a business
 * plugin's settings do: nothing in this folder imports a plugin's services, layering.test.ts).
 */
import type { TypeDefinition } from '../../../shared/core/record-types'
import { pathKey } from '../../../shared/core/paths'
import type { RecordAccessRow, RecordAudience, RecordLinkRow, RecordRepository } from '../../ports/records'
import { followLinkName } from './bundle-place'

/**
 * Types made **for** the records they link — an approval of a 案件, a 決めたこと about it, a mail of it. What they
 * say is their sources', so they are never read by someone outside any source's audience.
 */
const MADE_FOR_SOURCES: readonly string[] = ['approval', 'decision', 'outbound_message']

/** Where a record is read besides its audience. */
export type AudiencePlace = Pick<RecordAccessRow, 'folder' | 'personalOwner' | 'members' | 'memberSets' | 'audience'> & Partial<Pick<RecordAccessRow, 'path'>>

/** Read by the whole company, whatever happens later: mixing with it can never widen anything. */
const companyWide = (r: AudiencePlace) => r.audience == null && r.personalOwner === null && r.members == null && !r.path && !r.folder

/** The same readers by the same written rule (not merely the same people today). A file record is never one. */
const samePlace = (a: AudiencePlace, b: AudiencePlace): boolean => {
  const key = (r: AudiencePlace) => JSON.stringify([
    r.personalOwner, r.members == null ? null : [...r.members].sort(), (r.memberSets ?? []).map(s => `${s.type}:${s.id}`).sort(), r.folder ? pathKey(r.folder) : null,
  ])
  return !a.path && !b.path && key(a) === key(b)
}

/**
 * The one audience among `rows`, when a record may be made from all of them at `place`: null = none has one
 * (the place rules alone decide, as before audiences). `refused`: two audiences, or an audience beside a source
 * with another rule (a folder, a list) — one record cannot carry both rules, and leaving one out would let
 * whoever joins the other later read it. A company-wide source carries no rule, so it never refuses; an
 * owner-only record has one reader, who read them all.
 */
export function audienceOfSources(rows: readonly AudiencePlace[], place: AudiencePlace): RecordAudience | null | 'refused' {
  const found = [place, ...rows].map(r => r.audience).filter((a): a is RecordAudience => a != null)
  if (found.length === 0) return null
  const one = found[0]
  if (found.some(a => a.id !== one.id)) return 'refused'
  if (place.personalOwner !== null) return one
  return rows.every(r => companyWide(r) || (r.audience?.id === one.id && samePlace(r, place))) ? one : 'refused'
}

/**
 * The audience of a record of `def` linking `links` at `place` (its own audience, when already said, in it).
 * - `MADE_FOR_SOURCES`: all it links, strictly (`audienceOfSources`).
 * - any other type: the parent it follows (`place_follows`, which the caller also checks with `placeWithin`),
 *   the meeting or the やりとり it came from, and a sent mail's やりとり its まとまり. **Not** what it is merely about: a 会議 or a
 *   来た連絡 linked to a 案件 stays its own readers' (only the 案件's name is left out for the others). An
 *   owner-only one stays its owner's alone, outside any audience until it is shared (`share` asks here again).
 */
export function inheritedAudience(
  records: RecordRepository, def: TypeDefinition, links: readonly Pick<RecordLinkRow, 'name' | 'targetId'>[], place: AudiencePlace,
): RecordAudience | null | 'refused' {
  const strict = MADE_FOR_SOURCES.includes(def.name)
  if (!strict && place.personalOwner !== null) return place.audience
  const follow = followLinkName(def)
  const from = links.filter(l => l.targetId !== null && (strict || l.name === follow || l.name === 'meeting' || l.name === 'interaction' || (def.name === 'interaction' && l.name === 'bundle')))
  if (from.length === 0) return place.audience
  const rows = records.byIds([...new Set(from.map(l => l.targetId as string))])
  if (strict) return audienceOfSources(rows, place)
  const found = [place, ...rows].map(r => r.audience).filter((a): a is RecordAudience => a !== null)
  if (found.length === 0) return null
  return found.every(a => a.id === found[0].id) ? found[0] : 'refused'
}

/** Would `row` with these links need an audience it does not have? (Linking later never adds one: it is refused.) */
export function linksNeedAudience(
  records: RecordRepository, def: TypeDefinition, links: readonly Pick<RecordLinkRow, 'name' | 'targetId'>[], row: AudiencePlace,
): boolean {
  if (!MADE_FOR_SOURCES.includes(def.name)) return false
  const needed = inheritedAudience(records, def, links, row)
  return needed === 'refused' || (needed !== null && needed.id !== row.audience?.id)
}

/** A record with an audience is not shown to others from the record itself (招待・部署に出す・非公開). 409. */
export const AUDIENCE_DECIDED = {
  error: 'この記録は、見られる人の範囲が決まっているため、ここからは変えられません。管理者に相談してください',
  code: 'AUDIENCE_DECIDED',
} as const
