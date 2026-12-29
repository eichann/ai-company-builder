// A file of the company folder read to be handed somewhere else (the browser's attachment, a plugin's program): one
// place for where such a file may come from — inside the company folder, downloaded on this PC, a regular file with one
// name, no link on the way, not inside `.git` nor the backup history, at most the caller's size. Read bound to the
// checked location (verified-files.ts): a link swapped in meanwhile, or a hard link, is refused.
import path from 'node:path'
import { lookalikeKey, normalizeRepoPath } from '../../shared/core/paths'
import { linkOnTheWay } from './file-guards'
import { notDownloadedFolderFor } from './sync/not-downloaded'
import { withVerifiedFile } from './verified-files'

export type CompanyFileRefusal = 'place' | 'not-downloaded' | 'not-file' | 'too-large' | 'moved'

export interface CompanyFile { name: string; folder: string; bytes: Uint8Array; modified: string; changed: string }

export async function readCompanyFile(companyRoot: string | null, companyPath: string, maxBytes: number): Promise<CompanyFile | CompanyFileRefusal> {
  const rel = normalizeRepoPath(companyPath)
  // Not inside `.git`, nor in the backup history (`.backups/` may hold copies of private folders' files).
  if (rel === null || rel === '' || rel.split('/').some(seg => lookalikeKey(seg) === '.git' || lookalikeKey(seg) === '.backups')) return 'place'
  if (companyRoot === null) return 'place'
  const root = companyRoot
  const target = path.join(root, ...rel.split('/'))
  if (notDownloadedFolderFor(target) !== null) return 'not-downloaded'
  try {
    return await withVerifiedFile(target, async (handle, stat) => {
      // Looked at while the file is open: the real location cannot change meanwhile (withVerifiedFile reads it again
      // after), so a link put on the way before the open and taken away after is still seen.
      if (await linkOnTheWay(root, rel)) return 'place' as const
      if (stat.size > maxBytes) return 'too-large' as const
      const bytes = new Uint8Array(await handle.readFile())
      if (bytes.length > maxBytes || bytes.length !== stat.size) return 'moved' as const
      const name = rel.split('/').pop() as string
      const folder = rel.split('/').slice(0, -1).join('/')
      return { name, folder, bytes, modified: stat.mtime.toISOString(), changed: stat.ctime.toISOString() }
    })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' || (error instanceof Error && error.message.startsWith('Not a file')) ? 'not-file' : 'moved'
  }
}
