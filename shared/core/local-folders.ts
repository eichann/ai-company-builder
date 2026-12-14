/**
 * Folders that never leave a member's PC — the one rule the push checker
 * ([LOCAL_ONLY_PATH], [PERSONAL_PATH]) and the app's sync (what it leaves out
 * of a commit, what it takes out after a refusal) both ask.
 *
 *   .backups    sync's conflict copies and every other copy it keeps
 *   .workspace  the AI's scratch files and cloned repositories
 *   .personal   a member's own notes (a department's has the server's
 *               .gitignore directly inside it, the one file that is shared)
 *
 * A path counts when any of its segments is such a name — the entry ITSELF
 * too, so a symbolic link or file put in a folder's place counts (audit #8,
 * 2026-12-05: a link committed as `.workspace` landed on every teammate's
 * disk, and their AI's scratch was written through it into a shared folder
 * and shared by their next sync). Names are compared as `lookalikeKey`s: A–Z,
 * Unicode case folding and compatibility forms (`.perſonal`, `.bacKups`
 * with U+212A are the same folder on a Mac). Over-folding refuses only a
 * name nobody gives an ordinary folder.
 *
 * Pure: no Node, Electron, React, Hono, database or git.
 */
import { lookalikeKey } from './paths'

/** Sync keeps these at the company folder's root; a folder of the name anywhere is local only. */
export const LOCAL_ONLY_FOLDERS = ['.backups', '.workspace'] as const
const LOCAL_ONLY_NAMES: ReadonlySet<string> = new Set(LOCAL_ONLY_FOLDERS)
const PERSONAL_NAME = '.personal'

/**
 * Each segment's look-alike key. Split first, and a name whose compatibility
 * form holds a `/` (a full-width ／) is no such folder: folding it would make
 * a separator inside one file name.
 */
function keys(path: string): string[] {
  return path.split('/').filter(seg => seg.length > 0).map(seg => (seg.normalize('NFKC').includes('/') ? seg : lookalikeKey(seg)))
}

/** At or inside a `.backups` / `.workspace` folder, at any depth: never shared, by anyone. */
export function isLocalOnlyPath(path: string): boolean {
  return keys(path).some(k => LOCAL_ONLY_NAMES.has(k))
}

/**
 * At or inside a `.personal` folder, at any depth: never shared, by anyone —
 * except the `.gitignore` directly inside one (the server writes it into every
 * department's).
 */
export function isPersonalFolderPath(path: string): boolean {
  const k = keys(path)
  const at = k.indexOf(PERSONAL_NAME)
  if (at === -1) return false
  const serverIgnoreFile = at === k.length - 2 && k[at + 1] === '.gitignore'
  return !serverIgnoreFile
}
