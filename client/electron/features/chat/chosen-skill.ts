// The Skill a member chose to run, checked on disk (plugins.md "The chosen Skill"). The screen names it by its place;
// main trusts none of it: the consultation works at the company root itself, and `<root>/<path>/SKILL.md` is a real file
// reached through no link at all (every folder on the way is exactly where it is named), in no folder this PC left out.
// Anything else is no choice, without a word: the turn goes on as before (`/<name>` alone).
import * as path from 'path'
import { promises as nodeFs } from 'fs'
import { chosenSkillPathOf, type ChosenSkill } from '../../../shared/chosen-skill'
import { isSameOrAncestorPath, pathKey } from '../../../../shared/core/paths'

export interface ChosenSkillFs {
  realpath(p: string): Promise<string>
  stat(p: string): Promise<{ isFile(): boolean }>
}

export async function chosenSkill(
  input: { companyRoot: string; workingDirectory: string; requested: unknown; notDownloaded?: readonly string[] },
  fs: ChosenSkillFs = nodeFs,
): Promise<ChosenSkill | null> {
  const chosen = chosenSkillPathOf(input.requested)
  if (!chosen) return null
  const key = pathKey(chosen.path)
  if ((input.notDownloaded ?? []).some(f => isSameOrAncestorPath(pathKey(f), key))) return null
  const real = async (p: string) => fs.realpath(p).then(r => r.normalize('NFC'), () => null)
  const root = await real(input.companyRoot)
  if (!root || (await real(input.workingDirectory)) !== root) return null
  const file = path.join(root, ...chosen.path.split('/'), 'SKILL.md')
  if ((await real(file)) !== file.normalize('NFC')) return null
  if (!(await fs.stat(file).then(s => s.isFile(), () => false))) return null
  return { ...chosen, placeFolder: chosen.place === '' ? null : path.join(root, ...chosen.place.split('/')) }
}
