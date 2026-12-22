// A `.personal` file's version before the AI changes it (write-guard.ts `keepBeforeWrite`). Such a file is never synced
// (git-sync.ts `**/.personal/*`), so without this an overwrite or an edit gone wrong could not be undone: the only
// copy is this PC's. Kept as the editor's overwrite is (keep-current.ts → .backups/<ts>_before_ai_edit/, or the private
// backups), shown in the backup history, cleared with the rest after 30 days.
// How much it keeps:
// - a file the AI writes many times in a row is kept once per KEEP_AGAIN_MS (the first copy is the member's version;
//   the rest are the AI's own drafts of a moment ago);
// - a file larger than MAX_KEEP_BYTES is not copied: the write is refused instead (nothing is lost, and .backups does
//   not fill with large copies).

import fs from 'fs'
import { keepCurrentVersion } from './keep-current'
import type { PathGuard } from '../ports'
import { logCode, safeLog, type SafeLog } from '../../app-log'

export const MAX_KEEP_BYTES = 20 * 1024 * 1024
export const KEEP_AGAIN_MS = 60_000
/** Files remembered for KEEP_AGAIN_MS (the oldest go first). */
const MAX_REMEMBERED = 500

export interface AiWriteKeeperDeps {
  paths: PathGuard
  now?: () => number
  log?: Pick<SafeLog, 'warn'>
  keep?: typeof keepCurrentVersion
}

export function createAiWriteKeeper(deps: AiWriteKeeperDeps) {
  const now = deps.now ?? Date.now
  const log = deps.log ?? safeLog
  const keep = deps.keep ?? keepCurrentVersion
  const keptAt = new Map<string, number>()

  /** True when kept, or nothing to keep (no such file yet); false when it could not be kept. */
  return async function keepBeforeWrite(root: string, file: string): Promise<boolean> {
    let size: number
    try {
      const st = await fs.promises.stat(file)
      if (!st.isFile()) return true
      size = st.size
    } catch {
      // A new file: nothing to keep.
      return true
    }
    const last = keptAt.get(file)
    if (last !== undefined && now() - last < KEEP_AGAIN_MS) return true
    if (size > MAX_KEEP_BYTES) {
      log.warn('[backups] a personal file too large to keep before an AI write', { reason: logCode('too_large') })
      return false
    }
    const kept = await keep(deps.paths, root, file, 'before_ai_edit')
    if (!kept.success) return false
    keptAt.delete(file)
    keptAt.set(file, now())
    if (keptAt.size > MAX_REMEMBERED) keptAt.delete(keptAt.keys().next().value as string)
    return true
  }
}
