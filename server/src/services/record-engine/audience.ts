/**
 * A record's audience (範囲, records.md "Audiences", owner decision 2026-12-11) and what is made from it:
 * **the one place that decides whether a new or newly linked record takes its sources' audience**. Every
 * writer asks it (the service writer, the generic create, linking later, sharing, undo), so no caller has to
 * remember that a source is restricted; whoever sets an audience on a record is not known here (a business
 * plugin's settings do: nothing in this folder imports a plugin's services, layering.test.ts).
 */
import type { TypeDefinition } from '../../../shared/core/record-types'
import { pathKey } from '../../../shared/core/paths'
import { sameReadersByRole } from '../../../shared/core/who-subjects'
import type { RecordAccessRow, RecordAudience, RecordLinkRow, RecordMemberSet, RecordRepository } from '../../ports/records'
import { currentTypes } from '../record-index'
import { followLinkName } from './bundle-place'
import { asksRule } from '../record-access'

/**
 * Types made **for** the records they link — an approval of a 案件, a 決めたこと about it, a mail of it. What they
 * say is their sources', so they are never read by someone outside any source's audience.
 */
const MADE_FOR_SOURCES: readonly string[] = ['approval', 'decision', 'outbound_message']

/** Where a record is read besides its audience. */
export type AudiencePlace = Pick<RecordAccessRow, 'folder' | 'personalOwner' | 'members' | 'memberSets' | 'audience'> & Partial<Pick<RecordAccessRow, 'path'>>

/** The rules of several places put together: a folder, a list and an audience, all of which its reader must pass. */
export type CombinedRules = Pick<RecordAccessRow, 'folder' | 'members' | 'audience'> & { memberSets: readonly RecordMemberSet[] }

const setKeys = (sets: readonly RecordMemberSet[] | undefined) => (sets ?? []).map(s => `${s.type}:${s.id}`).sort()

/**
 * Every rule of `rows`, as one record can carry them — at most one folder, one list and one audience, which its
 * reader must **all** pass (`recordReader`), so it is never read wider whatever changes later. A company-wide source
 * carries none. `refused` when one record cannot: two audiences, two folders, a file, or two different lists of
 * which one names a group (two lists of people are the people on both).
 */
export function combinedRules(rows: readonly AudiencePlace[]): CombinedRules | 'refused' {
  if (rows.some(r => r.path)) return 'refused'
  const audiences = new Map(rows.flatMap(r => (r.audience ? [[r.audience.id, r.audience] as const] : [])))
  const folders = new Map(rows.flatMap(r => (r.folder ? [[pathKey(r.folder), r.folder] as const] : [])))
  if (audiences.size > 1 || folders.size > 1) return 'refused'
  const lists = new Map(rows.flatMap(r => (r.members != null ? [[JSON.stringify([[...r.members].sort(), setKeys(r.memberSets)]), r] as const] : [])))
  const written = [...lists.values()]
  if (written.length > 1 && written.some(r => (r.memberSets ?? []).length > 0)) return 'refused'
  return {
    folder: [...folders.values()][0] ?? null, audience: [...audiences.values()][0] ?? null,
    members: written.length === 0 ? null : (written[0].members ?? []).filter(id => written.every(r => r.members?.includes(id))),
    memberSets: written.length === 1 ? written[0].memberSets ?? [] : [],
  }
}

/** Does `place` carry each of these rules as written (it may carry more)? */
const carries = (place: AudiencePlace, rules: CombinedRules): boolean =>
  (rules.folder === null || (!!place.folder && pathKey(place.folder) === pathKey(rules.folder)))
  && (rules.members === null || (place.members != null && place.members.every(id => rules.members?.includes(id))
    && setKeys(place.memberSets).every(k => setKeys(rules.memberSets).includes(k))))

/**
 * The one audience among `rows`, when a record may be made from all of them at `place`: null = none has one
 * (the place rules alone decide, as before audiences). `refused`: two audiences, rules one record cannot carry
 * (`combinedRules`), or a place that leaves one of them out — whoever joins the rest later would read it. An
 * owner-only record has one reader, who read them all.
 */
export function audienceOfSources(rows: readonly AudiencePlace[], place: AudiencePlace): RecordAudience | null | 'refused' {
  const found = [place, ...rows].map(r => r.audience).filter((a): a is RecordAudience => a != null)
  if (found.length === 0) return null
  const one = found[0]
  if (found.some(a => a.id !== one.id)) return 'refused'
  if (place.personalOwner !== null) return one
  if (rows.some(r => r.personalOwner !== null)) return 'refused'
  const rules = combinedRules(rows)
  return rules !== 'refused' && carries(place, rules) ? one : 'refused'
}

/** Is a record of `def` made from what it links by `link` (so it takes its audience)? The one list, both ways. */
function takesAudienceThrough(def: TypeDefinition, link: string): boolean {
  return MADE_FOR_SOURCES.includes(def.name) || link === followLinkName(def) || link === 'meeting' || link === 'interaction'
    || (def.name === 'interaction' && link === 'bundle')
}

/**
 * Every live record made from these, and from those in turn — what would have taken their audience, had they had
 * one when it was made (`inheritedAudience` read backwards). For whoever gives records an audience afterwards.
 */
export function recordsMadeFrom(records: RecordRepository, ids: readonly string[]): string[] {
  const types = currentTypes(records)
  const seen = new Set(ids)
  const made: string[] = []
  for (let from = [...seen]; from.length > 0;) {
    const links = records.linksTo(from)
    const rows = new Map(records.byIds([...new Set(links.map(l => l.sourceId))]).map(r => [r.id, r]))
    const next = new Set<string>()
    for (const l of links) {
      const row = rows.get(l.sourceId)
      const def = row ? types.get(row.type)?.definition : undefined
      if (!row || !def || seen.has(row.id) || !takesAudienceThrough(def, l.name)) continue
      // An owner-only one stays its owner's alone, outside any audience until it is shared.
      if (row.personalOwner !== null && !MADE_FOR_SOURCES.includes(def.name)) continue
      next.add(row.id)
    }
    from = [...next]
    for (const id of from) { seen.add(id); made.push(id) }
  }
  return made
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
  const from = links.filter(l => l.targetId !== null && takesAudienceThrough(def, l.name))
  if (from.length === 0) return place.audience
  const rows = records.byIds([...new Set(from.map(l => l.targetId as string))])
  if (fromTypeAudience(records, def, rows)) return 'refused'
  if (strict) return audienceOfSources(rows, place)
  // A meeting read by a list and a folder at once (no writer makes one today): what is made from it takes the list
  // alone, so it is refused unless the folder is said too.
  if (rows.some(r => r.type === 'meeting' && r.audience && r.members != null && r.folder && !(place.folder && pathKey(place.folder) === pathKey(r.folder)))) return 'refused'
  const found = [place, ...rows].map(r => r.audience).filter((a): a is RecordAudience => a !== null)
  if (found.length === 0) return null
  return found.every(a => a.id === found[0].id) ? found[0] : 'refused'
}

/**
 * A source read only by the people its type names (its 担当, its roles: `typeAudience`): what is made from it would be
 * read by its own place's readers, so it is not made, nor linked to it later — unless its type is read by the people it
 * concerns anyway, or by the very same roles (`sameReadersByRole`). Asked by `inheritedAudience` (made) and
 * `linksNeedAudience` (linked later): one rule.
 */
function fromTypeAudience(records: RecordRepository, def: TypeDefinition, sources: readonly Pick<RecordAccessRow, 'type' | 'typeAudience'>[]): boolean {
  const narrowed = sources.filter(r => r.typeAudience != null)
  if (narrowed.length === 0 || asksRule(def.name)) return false
  const types = currentTypes(records)
  return narrowed.some(r => !sameTypeReaders(types, def.name, r.type))
}

/** `sameReadersByRole` of two types as stored now: the newest version of each, as the read gate's query takes them. */
function sameTypeReaders(types: ReturnType<typeof currentTypes>, child: string, parent: string): boolean {
  const readersOf = (name: string) => ({ audience: types.get(name)?.definition.audience, plugin: types.get(name)?.pluginId })
  return sameReadersByRole(readersOf(child), readersOf(parent))
}

/**
 * A record not written yet (`place`, whose type's own audience is not read with a row), as it will be read beside the
 * parent it follows: with the parent's role holders when both types are read by the same roles, otherwise as given.
 */
export function placeBesideParent<P extends Pick<RecordAccessRow, 'type' | 'typeAudience'>>(records: RecordRepository, place: P, parent: Pick<RecordAccessRow, 'type' | 'typeAudience'>): P {
  return parent.typeAudience != null && sameTypeReaders(currentTypes(records), place.type, parent.type) ? { ...place, typeAudience: parent.typeAudience } : place
}

/**
 * Would `row` with these links need an audience it does not have? (Linking later never adds one: it is refused.) Any
 * type linked to follow a record of a type's own audience too (`fromTypeAudience`): narrowing gives it the folder, never
 * the type's people. An owner-only one of another type stays its owner's alone, as when it is made.
 */
export function linksNeedAudience(
  records: RecordRepository, def: TypeDefinition, links: readonly Pick<RecordLinkRow, 'name' | 'targetId'>[], row: AudiencePlace,
): boolean {
  if (!MADE_FOR_SOURCES.includes(def.name)) return row.personalOwner === null && fromTypeAudienceLinks(records, def, links)
  const needed = inheritedAudience(records, def, links, row)
  return needed === 'refused' || (needed !== null && needed.id !== row.audience?.id)
}

const fromTypeAudienceLinks = (records: RecordRepository, def: TypeDefinition, links: readonly Pick<RecordLinkRow, 'name' | 'targetId'>[]): boolean => {
  const ids = [...new Set(links.filter(l => l.targetId !== null && takesAudienceThrough(def, l.name)).map(l => l.targetId as string))]
  return ids.length > 0 && fromTypeAudience(records, def, records.byIds(ids))
}

/** A record with an audience is not shown to others from the record itself (招待・部署に出す・非公開). 409. */
export const AUDIENCE_DECIDED = {
  error: 'この記録は、見られる人の範囲が決まっているため、ここからは変えられません。管理者に相談してください',
  code: 'AUDIENCE_DECIDED',
} as const
