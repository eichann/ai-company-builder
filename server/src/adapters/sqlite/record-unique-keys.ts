/**
 * A type's `unique` keys (shared/core/type-create.ts) in `record_unique_keys`: the one place they are written, always
 * with the record's values and in the same transaction (`writeState`, records.ts), so every way a value is written —
 * a person, an AI, an undo, what came in from outside, a migration — keeps them, and the primary key holds even what
 * slipped past a check.
 *
 * - A key held by a removed record is free (taken over by the next one to hold it).
 * - A record that already shared its values with another (made while an older server, which does not know this table,
 *   ran) keeps working: only a write that newly takes a key another live record holds is refused. `rebuild` gives
 *   such a combination's key to its oldest record and says the others (ids and counts only, never values).
 */
import type Database from 'better-sqlite3'
import { storedTypeDefinition } from '../../../shared/core/record-types'
import { uniqueKeysOf, UNIQUE_DEFAULT_SAY, type HeldKey, type UniqueKey } from '../../../shared/core/type-create'

/** A write that would take a key another live record holds. */
export interface UniqueClash { key: string; fields: string[]; say: string; holder: string }
/** A combination several live records share (after an older server ran): ids and counts only. */
export interface UniqueOverlap { type: string; key: string; recordIds: string[] }

/** Thrown inside a write's transaction when a check was skipped: the whole write is undone. */
export class UniqueKeyTaken extends Error {
  constructor(readonly clash: UniqueClash) { super('unique key taken') }
}

export function sqliteUniqueKeys(conn: Database.Database, companyId: string) {
  /** The type's keys as it is in force now (its newest stored version). */
  function uniqueOf(type: string | null): Record<string, UniqueKey> | undefined {
    if (!type) return undefined
    const row = conn.prepare('SELECT definition FROM record_types WHERE company_id = ? AND name = ? ORDER BY version DESC LIMIT 1').get(companyId, type) as { definition: string } | undefined
    if (!row) return undefined
    try { return storedTypeDefinition(row.definition).unique } catch { return undefined }
  }
  const liveHolder = (type: string, k: HeldKey): string | null => {
    const r = conn.prepare(`SELECT k.record_id FROM record_unique_keys k JOIN records r ON r.company_id = k.company_id AND r.id = k.record_id AND r.removed_at IS NULL
      WHERE k.company_id = ? AND k.type = ? AND k.key_name = ? AND k.key_value = ?`).get(companyId, type, k.name, k.value) as { record_id: string } | undefined
    return r?.record_id ?? null
  }

  /**
   * The first key these values would newly take from another live record (`before`: the record's values now, asked
   * only when the type has keys; null for a new one — a key it already shared before is not newly taken).
   */
  function clash(type: string | null, recordId: string | null, values: Readonly<Record<string, unknown>>, before: () => Readonly<Record<string, unknown>> | null): UniqueClash | null {
    const unique = uniqueOf(type)
    if (!unique || !type) return null
    const had = new Set(uniqueKeysOf(unique, before() ?? {}).map(k => `${k.name}\u0000${k.value}`))
    for (const k of uniqueKeysOf(unique, values)) {
      if (had.has(`${k.name}\u0000${k.value}`)) continue
      const holder = liveHolder(type, k)
      if (holder !== null && holder !== recordId) return { key: k.name, fields: unique[k.name].fields, say: unique[k.name].say ?? UNIQUE_DEFAULT_SAY, holder }
    }
    return null
  }

  /** After the values were written: the record holds exactly its keys (a key another live record holds stays theirs). */
  function hold(type: string | null, recordId: string, values: Readonly<Record<string, unknown>>): void {
    conn.prepare('DELETE FROM record_unique_keys WHERE company_id = ? AND record_id = ?').run(companyId, recordId)
    const unique = uniqueOf(type)
    if (!unique || !type) return
    const put = conn.prepare(`INSERT INTO record_unique_keys (company_id, type, key_name, key_value, record_id) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(company_id, type, key_name, key_value) DO UPDATE SET record_id = excluded.record_id
      WHERE NOT EXISTS (SELECT 1 FROM records r WHERE r.company_id = record_unique_keys.company_id AND r.id = record_unique_keys.record_id AND r.removed_at IS NULL)`)
    for (const k of uniqueKeysOf(unique, values)) put.run(companyId, type, k.name, k.value, recordId)
  }

  /**
   * Every key of `types` made again from the live records' values (`valuesOf` reads them resolved), the oldest record
   * of a shared combination holding it. In the caller's transaction; returns the combinations shared.
   */
  function rebuild(types: readonly string[], valuesOf: (ids: string[]) => Array<{ recordId: string; fields: Record<string, unknown> }>): UniqueOverlap[] {
    const overlaps: UniqueOverlap[] = []
    for (const type of types) {
      conn.prepare('DELETE FROM record_unique_keys WHERE company_id = ? AND type = ?').run(companyId, type)
      const unique = uniqueOf(type)
      if (!unique) continue
      const ids = (conn.prepare('SELECT id FROM records WHERE company_id = ? AND type = ? AND removed_at IS NULL ORDER BY created_at, id').all(companyId, type) as Array<{ id: string }>).map(r => r.id)
      const byKey = new Map<string, { key: string; recordIds: string[] }>()
      const values = new Map(valuesOf(ids).map(v => [v.recordId, v.fields]))
      const put = conn.prepare('INSERT OR IGNORE INTO record_unique_keys (company_id, type, key_name, key_value, record_id) VALUES (?, ?, ?, ?, ?)')
      for (const id of ids) {
        for (const k of uniqueKeysOf(unique, values.get(id) ?? {})) {
          put.run(companyId, type, k.name, k.value, id)
          const at = `${k.name}\u0000${k.value}`
          const seen = byKey.get(at) ?? { key: k.name, recordIds: [] }
          seen.recordIds.push(id)
          byKey.set(at, seen)
        }
      }
      for (const s of byKey.values()) if (s.recordIds.length > 1) overlaps.push({ type, key: s.key, recordIds: s.recordIds })
    }
    return overlaps
  }

  /** The types whose newest version has `unique`, and those holding keys. */
  function typesWithKeys(): string[] {
    const rows = conn.prepare(`SELECT t.name, t.definition FROM record_types t WHERE t.company_id = ?
      AND t.version = (SELECT MAX(version) FROM record_types u WHERE u.company_id = t.company_id AND u.name = t.name)`).all(companyId) as Array<{ name: string; definition: string }>
    const withKeys = rows.flatMap(r => { try { return storedTypeDefinition(r.definition).unique ? [r.name] : [] } catch { return [] } })
    // And those still holding keys of a `unique` they no longer have: emptied.
    const held = (conn.prepare('SELECT DISTINCT type FROM record_unique_keys WHERE company_id = ?').all(companyId) as Array<{ type: string }>).map(r => r.type)
    return [...new Set([...withKeys, ...held])]
  }

  return { clash, hold, rebuild, typesWithKeys }
}
