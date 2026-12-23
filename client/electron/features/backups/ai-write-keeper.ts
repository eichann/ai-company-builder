// A `.personal` file's version before the AI changes it (write-guard.ts `keepBeforeWrite`). Such a file is never synced
// (git-sync.ts `**/.personal/*`), so without this an overwrite or an edit gone wrong could not be undone: the only
// copy is this PC's. Kept as the editor's overwrite is (keep-current.ts → .backups/<ts>_before_ai_edit/, or the private
// backups), shown in the backup history, cleared with the rest after 30 days.
// How much it keeps:
// - a version the AI itself just wrote (`written`: the file's size and change time right after its write) is not kept
//   again; any other version — the member's, or one changed since in any way — is;
// - a file larger than MAX_KEEP_BYTES is not copied: the write is refused instead (nothing is lost, and .backups does
//   not fill with large copies).

import fs from 'fs'
import { keepCurrentVersion } from './keep-current'
import type { PathGuard } from '../ports'
import { logCode, safeLog, type SafeLog } from '../../app-log'

export const MAX_KEEP_BYTES = 20 * 1024 * 1024
/** Files whose AI-written version is remembered (the oldest go first). */
const MAX_REMEMBERED = 500

export interface AiWriteKeeperDeps {
  paths: PathGuard
  log?: Pick<SafeLog, 'warn'>
  keep?: typeof keepCurrentVersion
}

/** What identifies a version on disk without reading it: size, change time, inode. */
const stamp = (st: fs.Stats) => `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.ino}`

export function createAiWriteKeeper(deps: AiWriteKeeperDeps) {
  const log = deps.log ?? safeLog
  const keep = deps.keep ?? keepCurrentVersion
  /** file → the stamp of the version the AI wrote last. */
  const aiWrote = new Map<string, string>()

  return {
    /** True when kept, or nothing to keep (no such file yet, or the AI's own version); false when it could not be kept. */
    async keep(root: string, file: string): Promise<boolean> {
      let st: fs.Stats
      try {
        st = await fs.promises.stat(file)
      } catch (error) {
        // A new file: nothing to keep. Anything else (no permission…): not known, so not written.
        return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
      }
      if (!st.isFile()) return true
      if (aiWrote.get(file) === stamp(st)) return true
      if (st.size > MAX_KEEP_BYTES) {
        log.warn('[backups] a personal file too large to keep before an AI write', { reason: logCode('too_large') })
        return false
      }
      const kept = await keep(deps.paths, root, file, 'before_ai_edit')
      // A file that exists is kept only by a copy made (keep-current answers a read it could not do as "missing").
      return kept.success && kept.backupPath !== undefined
    },
    /** The AI's write to `file` ended: this version is its own. */
    written(file: string): void {
      try {
        const st = fs.statSync(file)
        if (!st.isFile()) return
        aiWrote.delete(file)
        aiWrote.set(file, stamp(st))
        if (aiWrote.size > MAX_REMEMBERED) aiWrote.delete(aiWrote.keys().next().value as string)
      } catch { /* gone: nothing to remember */ }
    },
  }
}
