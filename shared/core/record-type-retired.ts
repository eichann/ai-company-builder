/**
 * Retired internal names are never used again (records.md "Kinds of type change", stage B of the
 * type migration, owner decision 2026-12-12). The ledger, stored values and every kept version of
 * a definition name fields, links, states and actions by these names: a name a type once had and
 * no longer has would, if it came back, make an old entry read as something it never meant. A
 * type retired by a migration (its records moved to new types and kept as 見るだけ) keeps its name
 * the same way: no other definition takes it.
 *
 * Only names a version stored from `RETIRED_NAMES_SINCE` on removed count: a name that disappeared
 * before the check existed (the core `task`'s `customer` link, renamed in the core reshape) stays
 * usable, so nothing a company could do before is newly refused.
 *
 * Pure: the callers (the server's type index, a business plugin's type store) pass the stored
 * versions and say which types are retired. The push checker does not ask this — it sees only the
 * file before and after a push, not the versions kept on the server.
 */
import type { TypeDefinition } from './record-types'

const PARTS = [
  { word: '欄', names: (d: TypeDefinition) => Object.keys(d.fields) },
  { word: 'つながり', names: (d: TypeDefinition) => Object.keys(d.links) },
  { word: '状態', names: (d: TypeDefinition) => d.states },
  { word: '操作', names: (d: TypeDefinition) => Object.keys(d.actions) },
] as const

/** When the check began (owner decision 2026-12-12): only removals stored from then on retire a name. */
export const RETIRED_NAMES_SINCE = '2026-12-13T00:00:00.000Z'

/** One stored version of a type and when it was stored (`record_types.created_at`). */
export interface StoredTypeVersion {
  definition: TypeDefinition
  createdAt: string
}

/**
 * What `next` brings back that the type retired: a field, link, state or action name some stored
 * version had and the version in force (the highest of `history`) does not, removed by a version
 * stored from `RETIRED_NAMES_SINCE` on (the first version without it after its last one with it).
 * Sentences for the type's author; empty when there is nothing (or no history).
 */
export function reusedRetiredNames(history: readonly StoredTypeVersion[], next: TypeDefinition): string[] {
  const versions = [...history].sort((a, b) => a.definition.version - b.definition.version)
  if (versions.length === 0) return []
  const out: string[] = []
  for (const part of PARTS) {
    const retired = new Set<string>()
    const now = new Set(part.names(versions[versions.length - 1].definition))
    for (let i = 0; i + 1 < versions.length; i++) {
      if (versions[i + 1].createdAt < RETIRED_NAMES_SINCE) continue
      const after = new Set(part.names(versions[i + 1].definition))
      for (const n of part.names(versions[i].definition)) if (!after.has(n) && !now.has(n)) retired.add(n)
    }
    for (const n of part.names(next)) if (retired.has(n)) out.push(`${part.word}「${n}」は前の版でやめた名前です。別の名前を付けてください`)
  }
  return out
}

/** Why a definition under a retired type's name is not taken (index problem, plugin conflict). */
export const retiredTypeWords = (name: string): string =>
  `型「${name}」は新しい形に移して引退した型です（これまでの記録として見るだけ）。この名前の定義は変えられません。新しい型には別の名前を付けてください`
