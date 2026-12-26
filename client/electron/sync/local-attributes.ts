// What this app tells git about files in one clone's own `.git/info/attributes`: never shared, and stronger than a
// committed `.gitattributes`. Each rule is written once; a member's own lines stay.

import fs from 'fs'
import path from 'path'
import { SKILL_FOLDERS } from '../../../shared/core/skill-files'

/**
 * Adds the lines not there yet at the end, under one comment. True when the file was changed. What is there is never
 * written again: a member's own line may be in an encoding this app would spoil (Shift_JIS).
 */
export function declareLocalAttributes(gitDir: string, why: string, lines: readonly string[]): boolean {
  const file = path.join(gitDir, 'info', 'attributes')
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'latin1') : ''
  const there = new Set(current.split(/\r?\n/).map(line => line.trim()))
  const missing = lines.filter(line => !there.has(line))
  if (missing.length === 0) return false
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const separator = current === '' || current.endsWith('\n') ? '' : '\n'
  fs.appendFileSync(file, `${separator}# Added by AI Company Builder sync: ${why}\n${missing.join('\n')}\n`)
  return true
}

/**
 * A Skill's shell and Python scripts are shared with LF: with Windows line endings they do not run on a Mac.
 * `text=auto`, never `text`: git then leaves a script the company already has with CRLF as it is. With `text` it would
 * look changed in every member's folder, and one who may not edit Skills would be refused for a file they never touched.
 * They win over a committed `.gitattributes` that says otherwise for these two types.
 */
const SKILL_SCRIPTS_LF = SKILL_FOLDERS.flatMap(folder => ['sh', 'py'].map(type => `**/${folder}/**/*.${type} text=auto eol=lf`))

export function ensureSkillScriptsLf(gitDir: string): boolean {
  return declareLocalAttributes(gitDir, 'skill scripts are shared with LF', SKILL_SCRIPTS_LF)
}
