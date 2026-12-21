/**
 * What a records query may ask, and what is wrong with one that may not be (`POST …/records/query`, the plugin
 * screen's `records.query`): one copy for the server's query (services/records.ts) and the plugin kit's practice
 * company (plugin-kit/src/world.ts), so a screen is refused there as it is here.
 */
import { interfaceNameProblem, isInterfaceName, normalizeTag, ONTOLOGY_NAME_RE, RETIRED_INTERFACE_NAMES, type FieldKind, type TypeDefinition } from './record-types'
import { fileLinkPath, RECORD_ID_RE } from './records'

type Scalar = string | number | boolean | null
const isScalar = (v: unknown): v is Scalar => v === null || ['string', 'number', 'boolean'].includes(typeof v)

export interface ParsedRecordQuery {
  type?: string
  implements?: string
  state?: string[]
  fields: Array<{ name: string; values: Scalar[] }>
  /** `{ contains: tag }` on a tags field. */
  contains: Array<{ name: string; tag: string }>
  /** `{ gte?, lt? }` on a date / datetime / number field. */
  ranges: Array<{ name: string; gte?: string | number; lt?: string | number }>
  /** Order by a date / datetime / number field (empty values last); default: most recently changed first. */
  sort?: { field: string; order: 'asc' | 'desc' }
  /** Records in a final state they entered at or after this time (ISO). */
  finishedSince?: string
  /** Records whose outgoing link `name` holds `id` (e.g. a task's `bundle`). */
  link?: { name: string; id: string }
  linkedTo?: { id: string; hops: 1 | 2 }
  /** Records linked to this 相手 or to any record of its 名寄せ the caller reads, across 案件 (design 2026-12-13 §4-2). */
  actor?: string
  /** Records linking to this company path (a file or folder). */
  linkedToFile?: string
  /** Only these records (1–200 ids; the app's 「議事録を確認する」 rows read their meetings' times in one query). */
  ids?: string[]
  text?: string
  limit: number
  offset: number
  countOnly: boolean
  includeOldConnection: boolean
}

/** The query as read, or what is wrong with it. */
export function parseRecordQuery(body: unknown): ParsedRecordQuery | string {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return 'The query must be an object'
  const b = body as Record<string, unknown>
  const known = ['type', 'implements', 'state', 'fields', 'linkedTo', 'actor', 'linkedToFile', 'link', 'ids', 'sort', 'finishedSince', 'text', 'limit', 'offset', 'countOnly', 'includeOldConnection']
  for (const k of Object.keys(b)) if (!known.includes(k)) return `Unknown query key: ${k}`
  const q: ParsedRecordQuery = { fields: [], contains: [], ranges: [], limit: 50, offset: 0, countOnly: b.countOnly === true, includeOldConnection: false }
  if (b.type !== undefined) {
    if (typeof b.type !== 'string' || !ONTOLOGY_NAME_RE.test(b.type)) return 'type must be a type name'
    q.type = b.type
  }
  if (b.implements !== undefined) {
    if (typeof b.implements !== 'string' || !ONTOLOGY_NAME_RE.test(b.implements)) return 'implements must be an interface name'
    // A retired name (owner decision 2026-12-18) is refused naming the new one, never read as it.
    if (!isInterfaceName(b.implements) && Object.prototype.hasOwnProperty.call(RETIRED_INTERFACE_NAMES, b.implements)) return interfaceNameProblem(b.implements) ?? 'implements must be an interface name'
    q.implements = b.implements
  }
  if (b.state !== undefined) {
    if (!Array.isArray(b.state) || b.state.length === 0 || b.state.length > 20 || !b.state.every(s => typeof s === 'string' && ONTOLOGY_NAME_RE.test(s))) return 'state must be a list of state names'
    q.state = b.state as string[]
  }
  if (b.fields !== undefined) {
    if (typeof b.fields !== 'object' || b.fields === null || Array.isArray(b.fields)) return 'fields must be an object'
    const entries = Object.entries(b.fields as Record<string, unknown>)
    if (entries.length > 10) return 'At most 10 field filters'
    for (const [name, v] of entries) {
      if (!ONTOLOGY_NAME_RE.test(name)) return 'Field names are lower-case English'
      let values: unknown[]
      if (typeof v === 'object' && v !== null && !Array.isArray(v) && Object.prototype.hasOwnProperty.call(v, 'contains')) {
        if (Object.keys(v).length !== 1) return `Field ${name}: { contains: tag } alone`
        const tag = normalizeTag((v as { contains: unknown }).contains)
        if (tag === null) return `Field ${name}: contains takes one tag (1–40 characters)`
        q.contains.push({ name, tag })
        continue
      }
      if (typeof v === 'object' && v !== null && !Array.isArray(v) && ('gte' in v || 'lt' in v)) {
        const r = v as Record<string, unknown>
        if (Object.keys(r).some(k => k !== 'gte' && k !== 'lt')) return `Field ${name}: { gte?, lt? } alone`
        const bound = (x: unknown) => x === undefined || (typeof x === 'number' && Number.isFinite(x)) || (typeof x === 'string' && x.length >= 1 && x.length <= 40)
        if (!bound(r.gte) || !bound(r.lt)) return `Field ${name}: gte / lt take a date, date and time, or number`
        q.ranges.push({ name, ...(r.gte !== undefined ? { gte: r.gte as string | number } : {}), ...(r.lt !== undefined ? { lt: r.lt as string | number } : {}) })
        continue
      }
      if (isScalar(v)) values = [v]
      else if (typeof v === 'object' && v !== null && Array.isArray((v as { in?: unknown }).in)) values = (v as { in: unknown[] }).in
      else return `Field ${name}: a value or { in: [...] }`
      if (values.length === 0 || values.length > 50 || !values.every(isScalar)) return `Field ${name}: 1–50 plain values`
      if (values.some(x => typeof x === 'string' && x.length > 200)) return `Field ${name}: value too long`
      q.fields.push({ name, values: values as Scalar[] })
    }
  }
  if (b.linkedTo !== undefined) {
    const l = b.linkedTo as { id?: unknown; hops?: unknown }
    if (typeof l !== 'object' || l === null || typeof l.id !== 'string' || !RECORD_ID_RE.test(l.id)) return 'linkedTo.id must be a record id'
    if (l.hops !== undefined && l.hops !== 1 && l.hops !== 2) return 'linkedTo.hops is 1 or 2'
    q.linkedTo = { id: l.id, hops: (l.hops as 1 | 2 | undefined) ?? 1 }
  }
  if (b.actor !== undefined) {
    if (typeof b.actor !== 'string' || !RECORD_ID_RE.test(b.actor)) return 'actor must be a record id'
    if (q.linkedTo) return 'actor and linkedTo cannot be used together'
    q.actor = b.actor
  }
  if (b.linkedToFile !== undefined) {
    if (q.linkedTo || q.actor) return 'linkedTo / actor and linkedToFile cannot be used together'
    const p = typeof b.linkedToFile === 'string' && b.linkedToFile.length <= 1000 ? fileLinkPath(b.linkedToFile) : null
    if (!p) return 'linkedToFile must be a path inside the company folder'
    q.linkedToFile = p
  }
  if (b.ids !== undefined) {
    if (q.linkedTo || q.linkedToFile || q.actor) return 'ids cannot be used with linkedTo, actor or linkedToFile'
    if (!Array.isArray(b.ids) || b.ids.length === 0 || b.ids.length > 200 || !b.ids.every(id => typeof id === 'string' && RECORD_ID_RE.test(id))) return 'ids must be a list of 1–200 record ids'
    q.ids = [...new Set(b.ids as string[])]
  }
  if (b.link !== undefined) {
    const l = b.link as { name?: unknown; id?: unknown }
    if (typeof l !== 'object' || l === null || typeof l.name !== 'string' || !ONTOLOGY_NAME_RE.test(l.name) || typeof l.id !== 'string' || !RECORD_ID_RE.test(l.id)) {
      return 'link: { name: link name, id: record id }'
    }
    q.link = { name: l.name, id: l.id }
  }
  if (b.sort !== undefined) {
    const so = b.sort as { field?: unknown; order?: unknown }
    if (typeof so !== 'object' || so === null || typeof so.field !== 'string' || !ONTOLOGY_NAME_RE.test(so.field)) return 'sort: { field, order?: asc | desc }'
    if (so.order !== undefined && so.order !== 'asc' && so.order !== 'desc') return 'sort.order is asc or desc'
    q.sort = { field: so.field, order: (so.order as 'asc' | 'desc' | undefined) ?? 'asc' }
  }
  if (b.finishedSince !== undefined) {
    if (typeof b.finishedSince !== 'string' || b.finishedSince.length > 40 || Number.isNaN(Date.parse(b.finishedSince))) return 'finishedSince must be a date and time'
    q.finishedSince = new Date(b.finishedSince).toISOString()
  }
  if (b.text !== undefined) {
    if (typeof b.text !== 'string') return 'text must be a string'
    const t = b.text.normalize('NFC').trim()
    if (t.length > 100) return 'text: at most 100 characters'
    if (t !== '') q.text = t
  }
  if (b.includeOldConnection !== undefined) {
    if (typeof b.includeOldConnection !== 'boolean') return 'includeOldConnection must be true or false'
    q.includeOldConnection = b.includeOldConnection
  }
  if (b.limit !== undefined) {
    if (typeof b.limit !== 'number' || !Number.isInteger(b.limit) || b.limit < 1 || b.limit > 200) return 'limit is 1–200'
    q.limit = b.limit
  }
  if (b.offset !== undefined) {
    if (typeof b.offset !== 'number' || !Number.isInteger(b.offset) || b.offset < 0 || b.offset > 10000) return 'offset is 0–10000'
    q.offset = b.offset
  }
  return q
}

/** Kinds a record can be ordered by, or asked for by a range. */
const ORDERED_KINDS: readonly FieldKind[] = ['date', 'datetime', 'number']
export const isOrderedField = (def: TypeDefinition, name: string): boolean => def.fields[name]?.source === 'server' && ORDERED_KINDS.includes(def.fields[name].kind)

/** What of the query the asked type does not have, or cannot be asked that way; null: nothing. */
export function queryProblem(q: ParsedRecordQuery, def: TypeDefinition): string | null {
  for (const f of q.fields) {
    if (def.fields[f.name]?.source !== 'server') return `Field ${f.name} is not a server field of ${q.type}`
    if (def.fields[f.name].kind === 'tags') return `Field ${f.name} holds tags: use { contains: tag }`
  }
  if (q.state && !q.state.every(s => def.states.includes(s))) return `Unknown state of ${q.type}`
  if (!q.contains.every(c => def.fields[c.name]?.kind === 'tags')) return `contains: ${q.contains.map(c => c.name).join(', ')} must be tags fields of ${q.type}`
  const ordered = [...q.ranges.map(r => r.name), ...(q.sort ? [q.sort.field] : [])]
  if (!ordered.every(n => isOrderedField(def, n))) return `${ordered.join(', ')} must be date, date-and-time or number fields of ${q.type}`
  return null
}
