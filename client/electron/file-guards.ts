// Refusals shared by the handlers that create or replace something in the
// company folder (fs:*, backup:restore): a folder not downloaded on this
// computer, and a name that is already taken. The renderer checks the same
// first for a better message; these are the backstop (files-and-editor.md).
// Outside features/ because two features use it (fs and backups): kept in
// either one, the two features would import each other.

import fs from 'fs'
import path from 'path'
import { notDownloadedUserMessage } from '../shared/sparse-paths'
import { isTempSaveFile } from '../shared/temp-save-file'
import { notDownloadedFolderFor } from './sync/not-downloaded'
import { logWarn } from './app-log'
import { sameFile } from './verified-files'

/**
 * Refuse an app file operation that would create or change something inside
 * a folder not downloaded on this computer (sparse exclusions): the member
 * cannot see the teammates' files there, and sync would hold the file back
 * instead of sharing it. Returns the message, or null to allow.
 */
export function notDownloadedRefusal(absPath: string): string | null {
  const folder = notDownloadedFolderFor(absPath)
  if (folder !== null) {
    logWarn('fs', 'refused a write into a folder that is not downloaded')
    return notDownloadedUserMessage(folder.normalize('NFC'))
  }
  return null
}

/**
 * Whether `target` already holds something a rename / move / copy onto it
 * would silently replace (fs.rename replaces a file without asking). Not
 * taken: nothing there, or the very entry being renamed (another spelling of
 * it on a case- or normalization-insensitive disk, e.g. a.md → A.md).
 */
export async function nameTaken(target: string, source?: string): Promise<boolean> {
  let at: fs.BigIntStats
  try {
    at = await fs.promises.lstat(target, { bigint: true })
  } catch {
    return false
  }
  if (source !== undefined) {
    try {
      if (sameFile(await fs.promises.lstat(source, { bigint: true }), at)) return false
    } catch { /* the source is gone: the operation fails on its own */ }
  }
  return true
}

/**
 * The one rename that replaces on purpose: the app's temporary save file
 * (`.<name>.acb-tmp-<random>`, client/shared/temp-save-file.ts) renamed over
 * `<name>` next to it, which is how the document review saves atomically.
 */
export function isAtomicSaveRename(source: string, target: string): boolean {
  return isTempSaveFile(source)
    && path.dirname(source) === path.dirname(target)
    && path.basename(source).startsWith(`.${path.basename(target)}.acb-tmp-`)
}

/**
 * Whether a folder of `relative` (a company path, `/`-separated) that is already there under `root` is a link,
 * going down from the company folder; stops at the first one not there yet (the app makes those as folders). Any
 * other failure to look (a folder it may not read) answers true: refused rather than guessed.
 * For the member's 今日のフォルダ: a link inside `.personal/` to a shared folder passes the root checks, and a page
 * or a file the AI writes there would be synced while the member is told it is theirs alone (Codex review).
 */
export async function linkOnTheWay(root: string, relative: string): Promise<boolean> {
  let at = root
  for (const segment of relative.split('/')) {
    at = path.join(at, segment)
    try {
      if ((await fs.promises.lstat(at)).isSymbolicLink()) return true
    } catch (error) {
      return !(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
    }
  }
  return false
}

export const PERSONAL_LINK_MESSAGE = '自分だけのフォルダ（.personal）の中のリンクの先には作れません。リンクの先は同期され、ほかの人にも見えるためです。'

/**
 * A file or folder the app makes inside a `.personal/` folder, reached through a link below it: refused, as it would
 * land wherever the link points (a shared folder is synced) while the member believes it is theirs alone.
 */
export async function personalLinkRefusal(absPath: string): Promise<string | null> {
  const segments = absPath.split(/[\\/]/)
  const at = segments.findIndex(s => s.replace(/[A-Z]/g, c => c.toLowerCase()) === '.personal')
  if (at <= 0 || at === segments.length - 1) return null
  const base = segments.slice(0, at).join('/') || '/'
  return await linkOnTheWay(base, segments.slice(at).join('/')) ? PERSONAL_LINK_MESSAGE : null
}
