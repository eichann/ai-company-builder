/**
 * Values a record copied from somewhere else into its own fields (records.md "Values from a source", second
 * authorization review #2): the minutes quote a task rests on (`basis`), the earlier candidate a task looks like
 * (`similar_to`), a decision's identity in its meeting's slot (`source_key`). The record's readers are not always the
 * source's — the source can be narrowed or taken away later, or a candidate is narrower than the task that points at it
 * — so each such field is shown by the source's **current** read rule (`recordReader`, the one rule), never by the
 * record's alone. One list, one decision: summaries, 経緯, a replayed version and query predicates all ask it.
 * Dedup keys stay internal: `source_key` is never answered (the slot reads it from storage).
 */
import type { RecordLinkRow, RecordRepository } from '../ports/records'
import { linkAllowed, type RecordReader } from './record-access'

type SourceRule =
  /** Shown while the record's origin link `link` points at a live record the reader reads (and may follow). */
  | { from: 'link'; link: string }
  /** The value is a record id: shown while the reader reads that record (and may follow it). */
  | { from: 'record' }
  /** Never answered: a key kept for the server's own look-ups. */
  | { from: 'internal' }

/** Per core type (a plugin or company type cannot take these names: `task` and `decision` are the core's). */
export const SOURCE_FIELDS: Readonly<Record<string, Readonly<Record<string, SourceRule>>>> = {
  task: { basis: { from: 'link', link: 'meeting' }, similar_to: { from: 'record' } },
  decision: { source_key: { from: 'internal' } },
}

/** Every field name that is a source's value in some core type (a query naming one is refused). */
export const SOURCE_FIELD_NAMES: ReadonlySet<string> = new Set(Object.values(SOURCE_FIELDS).flatMap(f => Object.keys(f)))

export function isSourceField(type: string, field: string): boolean {
  return SOURCE_FIELDS[type]?.[field] !== undefined
}

type Row = { id: string; type: string; scopeId: string | null }

export interface SourceFieldsView {
  /** Whether `field` of `row`, holding `value`, may be shown to this reader now. A field that is no source's: true. */
  shows(row: Row, field: string, value: unknown): boolean
  /** `fields` without the source values this reader may not see now. */
  project<T>(row: Row, fields: Record<string, T>): Record<string, T>
}

/**
 * The view for one reader. Without a reader (a caller that has none at hand) every source value is left out:
 * failing closed, never shown by default.
 */
export function sourceFieldsView(records: RecordRepository, reader: RecordReader | null): SourceFieldsView {
  const linksOf = new Map<string, RecordLinkRow[]>()
  const readable = new Map<string, Row | null>()
  const target = (id: string): Row | null => {
    if (!readable.has(id)) {
      const row = records.byIds([id]).find(r => r.removedAt === null && reader !== null && reader.record(r))
      readable.set(id, row ?? null)
    }
    return readable.get(id) ?? null
  }
  const reaches = (row: Row, id: string): boolean => {
    const t = target(id)
    return t !== null && linkAllowed(row, t)
  }
  const shows = (row: Row, field: string, value: unknown): boolean => {
    const rule = SOURCE_FIELDS[row.type]?.[field]
    if (!rule) return true
    if (value === null || value === undefined || value === '') return true
    if (reader === null || rule.from === 'internal') return false
    if (rule.from === 'record') return typeof value === 'string' && reaches(row, value)
    if (!linksOf.has(row.id)) linksOf.set(row.id, records.linksFrom([row.id]))
    return (linksOf.get(row.id) ?? []).some(l => l.name === rule.link && l.targetId !== null && reaches(row, l.targetId))
  }
  return {
    shows,
    project(row, fields) {
      const rules = SOURCE_FIELDS[row.type]
      if (!rules) return fields
      let out: Record<string, (typeof fields)[string]> | null = null
      for (const name of Object.keys(rules)) {
        if (!(name in fields) || shows(row, name, fields[name])) continue
        out ??= { ...fields }
        delete out[name]
      }
      return out ?? fields
    },
  }
}
