/**
 * The pinned procedure, checked before the AI sees it: the files ACB handed must be exactly the version the job was
 * approved with (the shelf's fingerprint: sha256 of `shelfListing`), within the shelf's limits and paths. A Skill that
 * does not match is never run — the run goes to a person.
 */
import type { JobProcedure } from '../../shared/core/jobs'
import { SHELF_LIMITS, shelfFilePathProblem, shelfListing } from '../../shared/core/skill-shelf'
import { sha256Hex } from './bytes'
import type { SkillFile } from './ports'

export type SkillCheck = { ok: true } | { ok: false; code: 'SKILL_CHANGED' | 'SKILL_TOO_LARGE' | 'SKILL_BAD_PATH' | 'SKILL_EMPTY' }

export async function checkPinnedSkill(procedure: JobProcedure, files: readonly SkillFile[]): Promise<SkillCheck> {
  if (files.length === 0 || !files.some(f => f.path === 'SKILL.md')) return { ok: false, code: 'SKILL_EMPTY' }
  if (files.length > SHELF_LIMITS.files) return { ok: false, code: 'SKILL_TOO_LARGE' }
  let total = 0
  for (const f of files) {
    if (shelfFilePathProblem(f.path) !== null) return { ok: false, code: 'SKILL_BAD_PATH' }
    if (f.bytes.length > SHELF_LIMITS.fileBytes) return { ok: false, code: 'SKILL_TOO_LARGE' }
    total += f.bytes.length
  }
  if (total > SHELF_LIMITS.skillBytes) return { ok: false, code: 'SKILL_TOO_LARGE' }
  if (new Set(files.map(f => f.path)).size !== files.length) return { ok: false, code: 'SKILL_BAD_PATH' }
  const listing = shelfListing(await Promise.all(files.map(async f => ({ path: f.path, sha256: await sha256Hex(f.bytes) }))))
  return (await sha256Hex(listing)) === procedure.fingerprint ? { ok: true } : { ok: false, code: 'SKILL_CHANGED' }
}
