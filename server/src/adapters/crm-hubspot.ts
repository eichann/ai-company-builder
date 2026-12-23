/**
 * HubSpot's CRM API as the object connector speaks it (`ports/connector-wire.ts`;
 * plugins.md "The connector"). The one place in the server that knows its
 * shapes; the services see only the port, and the composition root hands
 * this in.
 *
 * - Search bodies `{ filterGroups: [{ filters: [{ propertyName, operator,
 *   value | values }] }], properties, sorts, limit, after }` (operators `EQ`,
 *   `IN`, `GTE`, `CONTAINS_TOKEN` with `*word*`; at most 5 filter groups);
 *   answers `{ results, paging.next.after, total }`.
 * - Objects `{ id, properties, updatedAt, associations: { <name>: { results:
 *   [{ id }] } } }`; ids are digits. `get` takes `properties`, `associations`
 *   and `idProperty` (a unique-value property instead of the id).
 * - Updates `{ properties }`; creates `{ properties, associations: [{ to: { id },
 *   types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId }] }] }`
 *   (212 meeting → deal, 214 note → deal).
 * - The account: `{ portalId }`. Last change: `hs_lastmodifieddate`; pipeline:
 *   `pipeline`; an id-only read asks `hs_object_id`.
 * - Property lists `{ results: [{ name, type, calculated, modificationMetadata:
 *   { readOnlyValue }, options: [{ value }], externalOptions }] }`. Options only
 *   for enumerations whose values HubSpot keeps itself (owners are
 *   `externalOptions`; the mapping's `people` translates them).
 * - Contacts: the `contacts` association; `email`, `firstname`, `lastname`.
 *
 * Pace (`services/plugins/plugin-connector.ts`): HubSpot allows 100 requests per 10 s
 * per key on Free / Starter and 5 searches per second, and does not say how
 * long to wait after a 429; the connector keeps below both.
 */
import { EXTERNAL_ID_RE, type ExternalProperties, type ExternalPropertyInfo } from '../../shared/core/plugins'
import type { ConnectorWire, OutsideObject, WireFilter, WirePage, WireSearch } from '../ports/connector-wire'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function filterOf(f: WireFilter): Record<string, unknown> {
  switch (f.is) {
    case 'equal': return { propertyName: f.property, operator: 'EQ', value: f.value }
    case 'one-of': return { propertyName: f.property, operator: 'IN', values: f.values }
    case 'at-least': return { propertyName: f.property, operator: 'GTE', value: f.value }
    case 'has-word': return { propertyName: f.property, operator: 'CONTAINS_TOKEN', value: `*${f.word}*` }
  }
}

const LAST_MODIFIED = 'hs_lastmodifieddate'

export const hubspotWire: ConnectorWire = {
  lastModified: LAST_MODIFIED,
  pipeline: 'pipeline',
  idOnly: 'hs_object_id',
  maxSearchGroups: 5,
  contacts: { association: 'contacts', properties: ['email', 'firstname', 'lastname'] },

  accountOf(body) {
    return isObj(body) && (typeof body.portalId === 'number' || typeof body.portalId === 'string') ? String(body.portalId) : null
  },

  objectOf(body): OutsideObject | null {
    if (!isObj(body) || typeof body.id !== 'string' || !isObj(body.properties)) return null
    const associations: Record<string, string[]> = {}
    if (isObj(body.associations)) {
      for (const [name, a] of Object.entries(body.associations)) {
        if (isObj(a) && Array.isArray(a.results)) associations[name] = a.results.filter(isObj).map(r => String(r.id)).filter(id => EXTERNAL_ID_RE.test(id))
      }
    }
    return { id: body.id, properties: body.properties as ExternalProperties, associations }
  },

  idOf(body) {
    return isObj(body) && typeof body.id === 'string' ? body.id : null
  },

  updatedAtOf(body) {
    return isObj(body) && typeof body.updatedAt === 'string' ? body.updatedAt : null
  },

  getQuery(q) {
    return {
      ...(q.idProperty !== undefined ? { idProperty: q.idProperty } : {}),
      properties: q.properties,
      ...(q.associations !== undefined ? { associations: q.associations } : {}),
    }
  },

  searchBody(s: WireSearch) {
    return {
      filterGroups: s.anyOf.map(filters => ({ filters: filters.map(filterOf) })),
      properties: s.properties,
      ...(s.newestFirst ? { sorts: [{ propertyName: LAST_MODIFIED, direction: 'DESCENDING' }] } : {}),
      limit: s.limit,
      ...(s.after ? { after: s.after } : {}),
    }
  },

  searchPage(body): WirePage {
    const b = isObj(body) ? body : {}
    return {
      items: Array.isArray(b.results) ? b.results : null,
      next: isObj(b.paging) && isObj(b.paging.next) && typeof b.paging.next.after === 'string' ? b.paging.next.after : null,
      total: typeof b.total === 'number' ? b.total : null,
    }
  },

  updateBody(properties) {
    return { properties }
  },

  createBody(properties, attach) {
    return {
      properties,
      ...(attach ? { associations: [{ to: { id: attach.id }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: attach.associationType }] }] } : {}),
    }
  },

  propertyList(body): ExternalPropertyInfo[] | null {
    if (!isObj(body) || !Array.isArray(body.results)) return null
    return body.results.filter(isObj).filter(p => typeof p.name === 'string').map(p => ({
      name: p.name as string,
      readOnly: p.calculated === true || (isObj(p.modificationMetadata) && p.modificationMetadata.readOnlyValue === true),
      options: (p.type === 'enumeration' || p.type === 'bool') && p.externalOptions !== true && Array.isArray(p.options)
        ? p.options.filter(isObj).map(o => String(o.value))
        : null,
    }))
  },

  contactOf(properties) {
    const p = properties as Record<string, unknown>
    const text = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)
    const name = [text(p.lastname), text(p.firstname)].filter(Boolean).join(' ')
    return { email: text(p.email), name: name === '' ? null : name }
  },
}
