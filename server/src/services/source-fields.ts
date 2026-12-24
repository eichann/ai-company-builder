/**
 * Values a record copied from somewhere else into its own fields (records.md "Values from a source", second
 * authorization review #2): the minutes quote a task rests on (`basis`), the earlier candidate a task looks like
 * (`similar_to`), a decision's identity in its meeting's slot (`source_key`). The record's readers are not always the
 * source's — the source can be narrowed or taken away later, or a candidate is narrower than the task that points at it
 * — so each such field is shown by the source's **current** read rule (`recordReader`, the one rule), never by the
 * record's alone. One list, one decision: summaries, 経緯, a replayed version and query predicates all ask it.
 * Dedup keys stay internal: `source_key` is never answered (the slot reads it from storage).
 */
import { isDraftReason } from '../../shared/core/approvals'
import type { LedgerDecision } from '../../shared/core/record-ledger'
import type { RecordRepository } from '../ports/records'
import { linkAllowed, type RecordReader } from './record-access'
import { currentTypes } from './record-index'

type SourceRule =
  /**
   * Shown while the reader reads (and may follow) the record `link` pointed at **when the record was made** — the
   * meeting the quote came from — not whatever it points at now (second authorization review follow-up: a type whose
   * `meeting` link may be changed would otherwise show one meeting's quote to the readers of another). That record is
   * the earliest ledger change of `links.<link>`'s `before`, or, with none, the link now (a create of these types writes no link change;
   * every later change of a record link is an entry). Anything but exactly one id: not shown.
   */
  | { from: 'link'; link: string }
  /** The value is a record id: shown while the reader reads that record (and may follow it). */
  | { from: 'record' }
  /** Never answered: a key kept for the server's own look-ups. */
  | { from: 'internal' }
  /**
   * An approval request's draft reason: shown while the reader reads the record the request is about — the one its
   * fixed content names, never its links (they hold it only when it is a まとまり, and can change). About none: shown.
   */
  | { from: 'request' }

/**
 * By field name. The server writes these values (a meeting's quote into `basis`, the earlier candidate into
 * `similar_to`: record-engine/create.ts; a decision's key into `source_key`: decisions.ts) into **any** type that
 * declares the field `source: server` — a company's or a plugin's type too (Codex round 1) — so the rule follows the
 * field, not a type's name.
 */
export const SOURCE_RULES: Readonly<Record<string, SourceRule>> = {
  basis: { from: 'link', link: 'meeting' },
  similar_to: { from: 'record' },
  source_key: { from: 'internal' },
}

/** The core types' source fields (always, whatever their stored definition says). */
const CORE_SOURCE_FIELDS: Readonly<Record<string, readonly string[]>> = { task: ['basis', 'similar_to'], decision: ['source_key'] }

/**
 * By type, for a name too ordinary to follow the field: only that type's field is a source's; another type's of the
 * same name is an ordinary one.
 */
const TYPE_RULES: Readonly<Record<string, Readonly<Record<string, SourceRule>>>> = { approval: { reason: { from: 'request' } } }

/** The types whose field `name` holds a source's value by `TYPE_RULES`: never compared by a query (`records.ts`). */
export const sourceFieldTypes = (name: string): string[] => Object.keys(TYPE_RULES).filter(t => Object.hasOwn(TYPE_RULES[t], name))

/** Every field name that may hold a source's value (a query naming one on a type that has it is refused). */
export const SOURCE_FIELD_NAMES: ReadonlySet<string> = new Set(Object.keys(SOURCE_RULES))

/**
 * The type's fields that hold a source's value: a core type's listed ones, and any field named in `SOURCE_RULES` the
 * type's current definition fills on the server (`source: server`).
 */
export function sourceFieldsOf(records: RecordRepository, type: string): readonly string[] {
  const def = currentTypes(records).get(type)?.definition
  const declared = Object.keys(SOURCE_RULES).filter(name => def?.fields[name]?.source === 'server')
  return [...new Set([...(CORE_SOURCE_FIELDS[type] ?? []), ...Object.keys(TYPE_RULES[type] ?? {}), ...declared])]
}

type Row = { id: string; type: string; scopeId: string | null }

export interface SourceFieldsView {
  /** Whether `field` of `row`, holding `value`, may be shown to this reader now. A field that is no source's: true. */
  shows(row: Row, field: string, value: unknown): boolean
  /** `fields` without the source values this reader may not see now. */
  project<T>(row: Row, fields: Record<string, T>): Record<string, T>
  /**
   * A ledger entry without the changes of a source field this reader may not see (both values shown, or the line out),
   * and without a decider's reason that is only the request's draft left as it was (`isDraftReason`).
   */
  entry<E extends { changes: Array<{ field: string; before: unknown; after: unknown }>; note?: string; decision?: LedgerDecision | null }>(row: Row, entry: E): E
}

/**
 * The view for one reader. Without a reader (a caller that has none at hand) every source value is left out:
 * failing closed, never shown by default.
 */
export function sourceFieldsView(records: RecordRepository, reader: RecordReader | null): SourceFieldsView {
  const fieldsOfType = new Map<string, readonly string[]>()
  const rulesOf = (type: string): readonly string[] => {
    if (!fieldsOfType.has(type)) fieldsOfType.set(type, sourceFieldsOf(records, type))
    return fieldsOfType.get(type)!
  }
  const readable = new Map<string, Row | null>()
  const target = (id: string): Row | null => {
    if (!readable.has(id)) {
      const row = records.byIds([id]).find(r => r.removedAt === null && reader !== null && reader.record(r))
      readable.set(id, row ?? null)
    }
    return readable.get(id) ?? null
  }
  const madeWith = new Map<string, string | null>()
  const linkedAtCreate = (row: Row, link: string): string | null => {
    const key = `${row.id}\u0000${link}`
    if (!madeWith.has(key)) {
      // A file record's links are its text, replaced by the indexer with no entry: no evidence of the first meeting.
      if (records.byIds([row.id]).some(r => r.path !== null)) {
        madeWith.set(key, null)
        return null
      }
      const first = records.ledger(row.id).flatMap(e => e.changes).find(c => c.field === `links.${link}`)
      const ids = first
        ? (typeof first.before === 'string' ? first.before.split(',').filter(Boolean) : [])
        : records.linksFrom([row.id]).filter(l => l.sourceId === row.id && l.name === link && l.targetId !== null).map(l => l.targetId as string)
      madeWith.set(key, ids.length === 1 ? ids[0] : null)
    }
    return madeWith.get(key) ?? null
  }
  const reaches = (row: Row, id: string): boolean => {
    const t = target(id)
    return t !== null && linkAllowed(row, t)
  }
  const about = new Map<string, string | null | undefined>()
  const showsRequest = (id: string): boolean => {
    if (!about.has(id)) about.set(id, records.requestTargets([id]).get(id))
    const of = about.get(id)
    return of === null || (of !== undefined && target(of) !== null)
  }
  /** The request's draft when this reader may not see it; else null. */
  const hiddenDraft = (row: Row): unknown => {
    if (!TYPE_RULES[row.type]?.reason) return null
    let draft: unknown = null
    try { draft = (JSON.parse(records.states([row.id])[0]?.fields ?? '{}') as Record<string, unknown>).reason } catch { return null }
    return shows(row, 'reason', draft) ? null : draft
  }
  const shows = (row: Row, field: string, value: unknown): boolean => {
    const rule = rulesOf(row.type).includes(field) ? TYPE_RULES[row.type]?.[field] ?? SOURCE_RULES[field] : undefined
    if (!rule) return true
    if (value === null || value === undefined || value === '') return true
    if (reader === null || rule.from === 'internal') return false
    if (rule.from === 'request') return showsRequest(row.id)
    if (rule.from === 'record') return typeof value === 'string' && reaches(row, value)
    const source = linkedAtCreate(row, rule.link)
    return source !== null && reaches(row, source)
  }
  return {
    shows,
    entry(row, e) {
      const changes = e.changes.filter(c => shows(row, c.field, c.before) && shows(row, c.field, c.after))
      const seen = changes.length === e.changes.length ? e : { ...e, changes }
      const draft = hiddenDraft(row)
      if (draft === null) return seen
      const note = isDraftReason(e.note, draft)
      const reason = isDraftReason(e.decision?.reason, draft)
      return note || reason
        ? { ...seen, ...(note ? { note: '' } : {}), ...(reason && e.decision ? { decision: { ...e.decision, reason: '' } } : {}) }
        : seen
    },
    project(row, fields) {
      const names = rulesOf(row.type)
      if (names.length === 0) return fields
      let out: Record<string, (typeof fields)[string]> | null = null
      for (const name of names) {
        if (!(name in fields) || shows(row, name, fields[name])) continue
        out ??= { ...fields }
        delete out[name]
      }
      return out ?? fields
    },
  }
}
