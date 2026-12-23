/**
 * Fields whose truth is a connected service (design 「確かめて1回押す」 §0, 12/23): a record a business plugin brought in
 * or made (it is linked to an outside object) holds, for every field its mapping reads from outside, the value the
 * service has. Such a field is never changed in ACB alone, so ACB and the service never differ in a way an import
 * would later write over in silence:
 *
 * - `writable` (the mapping writes it back, and the plugin's update operation may): changed only by writing it to the
 *   service first (the plugin's operation, under the person's own authority), after which ACB takes the same value;
 * - `read-only` (`write: false`, or no update may write it): changed only in the service.
 *
 * The record's title (mapped as `title`) and the links the mapping fills from the service's associations follow the
 * same rule. Every record write road asks `outsideChanges` with the changes it is about to make (the ledger's shape)
 * and refuses when any is the service's; only the external writer (the import and the confirmed outside write) writes
 * them. Pure: the server builds `OutsideOwned` from the plugin as it runs now.
 */
import { RECORD_TITLE_CHANGE } from './record-ledger'

export type OutsideFieldRule = 'writable' | 'read-only'

/** A record's parts whose truth is a connected service. */
export interface OutsideOwned {
  /** The business plugin that brought the record in. */
  pluginId: string
  /** The service's display name (「HubSpot」): what members read, never an id. */
  service: string
  /** The plugin's operation that writes this object's fields back; null when it has none. */
  update: string | null
  /** ACB field name (`title` for the record's title) → its rule. */
  fields: Record<string, OutsideFieldRule>
  /** Link names the service's associations fill. */
  links: string[]
  /**
   * The mapping in force cannot be read (the server's plugins `outsideOwned`): the parts are those the last import's
   * mapping, or its known writes, name — all read-only, refused in words that send the person to an administrator.
   */
  unreadable?: true
}

/** One mapped field as the mapping reads it (shared/core/plugin-mapping.ts `MappingField`). */
interface MappedField { write: boolean }

/**
 * The parts of a record of `object` that are the service's. A field is `writable` only when the mapping writes it,
 * an update operation exists and the company's policy does not turn it off (`policyOf`, plugin-policies.ts
 * `effectiveFieldPolicy` for `update`); otherwise `read-only`.
 */
export function outsideOwnedOf(
  object: { fields: Readonly<Record<string, MappedField>>; links: Readonly<Record<string, unknown>> },
  at: { pluginId: string; service: string; update: string | null; policyOf: (field: string) => string },
): OutsideOwned {
  const fields: Record<string, OutsideFieldRule> = {}
  for (const [name, rule] of Object.entries(object.fields)) {
    fields[name] = rule.write && at.update !== null && at.policyOf(name) !== 'off' ? 'writable' : 'read-only'
  }
  return { pluginId: at.pluginId, service: at.service, update: at.update, fields, links: Object.keys(object.links) }
}

/** The owned name a ledger change is about (`record.title` → `title`, `links.<name>` → the link), or null. */
function ownedName(owned: OutsideOwned, field: string): { name: string; rule: OutsideFieldRule } | null {
  if (field === RECORD_TITLE_CHANGE) return owned.fields.title ? { name: 'title', rule: owned.fields.title } : null
  if (field.startsWith('links.')) {
    const link = field.slice('links.'.length)
    return owned.links.includes(link) ? { name: field, rule: 'read-only' } : null
  }
  if (field === 'title') return null
  const rule = owned.fields[field]
  return rule ? { name: field, rule } : null
}

/**
 * Which of `changes` (the ledger's shape: a field, `record.title`, `links.<name>`) only the service may make, split by
 * how the person can make them; null when none. A change that writes the value already there is no change (a
 * storage rewrite, a sharing path writing the same values again) and passes.
 */
export function outsideChanges(
  owned: OutsideOwned | null, changes: ReadonlyArray<{ field: string; before: unknown; after: unknown }>,
): { writable: string[]; readOnly: string[] } | null {
  if (!owned) return null
  const writable: string[] = []
  const readOnly: string[] = []
  for (const c of changes) {
    if (JSON.stringify(c.before ?? null) === JSON.stringify(c.after ?? null)) continue
    const hit = ownedName(owned, c.field)
    if (!hit) continue
    ;(hit.rule === 'writable' ? writable : readOnly).push(hit.name)
  }
  return writable.length + readOnly.length > 0 ? { writable, readOnly } : null
}
