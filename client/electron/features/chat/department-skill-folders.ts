// The department folders an ordinary consultation hands its agent as folders whose Skills it may list (B1,
// plugins.md "Department Skills in a consultation"). The screen names the departments; main trusts none of it: a
// folder is handed only when the consultation works at the company root itself and `<root>/<department>/.claude/skills`
// is a real folder reached through no link at all (its real path is exactly where it is named), so nothing outside the
// company folder, and nothing a link points to, is ever handed. Anything else is left out without a word.
import * as path from 'path'
import { promises as nodeFs } from 'fs'
import { skillDepartmentsOf } from '../../../shared/department-skills'
import { pathKey } from '../../../../shared/core/paths'

export interface SkillFolderFs {
  realpath(p: string): Promise<string>
  stat(p: string): Promise<{ isDirectory(): boolean }>
}

/**
 * `notDownloaded`: the departments this PC left out (sparse checkout): never handed, even when files git does not remove (a
 * member's own ignored Skill) are still on disk there — a folder not downloaded is as if it were not here.
 */
export async function departmentSkillFolders(
  input: { companyRoot: string; workingDirectory: string; departments: unknown; notDownloaded?: readonly string[] },
  fs: SkillFolderFs = nodeFs,
): Promise<string[]> {
  const left = new Set((input.notDownloaded ?? []).map(pathKey))
  const departments = skillDepartmentsOf(input.departments).filter(d => !left.has(pathKey(d)))
  if (departments.length === 0) return []
  // Compared as NFC: a Japanese department name may sit on disk in another normalization than the request spells it.
  const real = async (p: string) => fs.realpath(p).then(r => r.normalize('NFC'), () => null)
  const root = await real(input.companyRoot)
  // A consultation working elsewhere (a department's own window, a step's folder) gets none: its Skills are its own.
  if (!root || (await real(input.workingDirectory)) !== root) return []
  const out: string[] = []
  for (const department of departments) {
    const skills = path.join(root, department, '.claude', 'skills')
    if ((await real(skills)) !== skills.normalize('NFC')) continue
    const isFolder = await fs.stat(skills).then(s => s.isDirectory(), () => false)
    if (isFolder) out.push(path.join(root, department))
  }
  return out
}
