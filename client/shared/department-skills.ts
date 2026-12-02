// Which departments' Skills an ordinary consultation lists (B1, design memo 2026-12-02; plugins.md "Department Skills in a
// consultation"). The consultation works at the company root, and Claude Code lists only the Skills at or above its working
// folder, so a department's `.claude/skills` is handed to the agent as a folder whose Skills it may list. Only the
// department the member looks at and the ones they belong to (所属): every readable department would line up look-alike
// Skills of other teams and the AI would pick the wrong one.
import { isValidFolderName } from '../../shared/core/names'
import { pathKey } from '../../shared/core/paths'

/** At most this many departments a turn (the shown one first). */
export const SKILL_DEPARTMENTS_MAX = 8

/**
 * The departments, as the request names them (one folder name each), narrowed to what main may look at: a valid department
 * folder name (one segment, never `.`-led or `..`), each once (compared as `pathKey`), the shown one first, at most
 * `SKILL_DEPARTMENTS_MAX`. Anything else is dropped without a word: a consultation never stops over it.
 */
export function skillDepartmentsOf(requested: unknown): string[] {
  if (!Array.isArray(requested)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const v of requested) {
    if (out.length >= SKILL_DEPARTMENTS_MAX) break
    if (typeof v !== 'string' || !isValidFolderName(v)) continue
    const key = pathKey(v)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(v)
  }
  return out
}

/** The request's list from the screen: the shown department first, then the member's own (所属) folders. */
export function skillDepartmentsFor(shown: string | undefined, belongs: readonly string[]): string[] {
  return skillDepartmentsOf([...(shown ? [shown] : []), ...belongs])
}
