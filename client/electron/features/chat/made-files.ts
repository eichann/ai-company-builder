// Which consultation made a company file (in this app run): the chat server tells each file an AI turn created
// (`ChatServerConfig.fileCreated`, from the agents' `onFileCreated`: a write where nothing was, finished ok —
// consultation-task.ts `newFilesOfCall`). Today's reader is とまり's ③ (「AI に直してもらう」 after a review goes to the
// consultation that made the document); nothing here knows it. Memory only: after a restart a maker is unknown (the
// reader then starts a new consultation). Paths compared as `pathKey`; the latest maker wins; bounded.
import { normalizeRepoPath, pathKey } from '../../../../shared/core/paths'

export const MADE_FILES_MAX = 500

export function createMadeFiles(max = MADE_FILES_MAX) {
  const made = new Map<string, string>()
  const keyOf = (companyId: string, companyPath: string): string | null => {
    const p = normalizeRepoPath(companyPath)
    return p ? `${companyId}\u0000${pathKey(p)}` : null
  }
  return {
    /** A turn of `conversationId` created this company file. */
    note(companyId: string, conversationId: string, companyPath: string): void {
      const key = keyOf(companyId, companyPath)
      if (!key || !conversationId) return
      made.delete(key)
      made.set(key, conversationId)
      while (made.size > max) made.delete(made.keys().next().value as string)
    },
    /** The consultation that made it in this run, or null. */
    makerOf(companyId: string, companyPath: string): string | null {
      const key = keyOf(companyId, companyPath)
      return key ? made.get(key) ?? null : null
    },
  }
}

export type MadeFiles = ReturnType<typeof createMadeFiles>
