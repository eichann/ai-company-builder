// A company or private folder downloaded for the first time is told, in its own settings, to leave line endings alone.
// Git for Windows (the bundled one too) otherwise turns LF into CRLF on disk, which breaks a skill's shell script.
// A folder that already has something in it is never told: its files may be CRLF on disk, and every one of them would
// then look changed and be shared.
import type { SimpleGit } from 'simple-git'

/** With `eol`, a company `.gitattributes` that only says `text` means LF too; one that says `eol=crlf` still wins. */
const SETTINGS = [['core.autocrlf', 'false'], ['core.eol', 'lf']] as const

/** `git clone` options: set before the first file is written. */
export const KEEP_LINE_ENDINGS_CLONE = SETTINGS.flatMap(([key, value]) => ['-c', `${key}=${value}`])

/** For a repository made by `git init`, before its first download. One that has any history is left as it is. */
export async function keepLineEndingsIfNew(git: SimpleGit): Promise<void> {
  if ((await git.raw(['for-each-ref', '--count=1'])).trim() !== '') return
  for (const [key, value] of SETTINGS) await git.addConfig(key, value, false, 'local')
}
