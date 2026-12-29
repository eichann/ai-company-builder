// Where a file the site handed out is kept for a later step of the member's: their own folder of the company folder
// (`.personal/`, never synced), under a name the app makes. A later task attaches it by that path like any file there.
// Only PDFs and the app's own pictures of a page's row come here, and each goes after a week.
//
// The one place that writes, names and removes them.
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ATTACH_LIMITS } from '../../../../shared/core/attach-limits'
import { linkOnTheWay } from '../../file-guards'

export const KEPT_FOLDER = '.personal/ブラウザで受け取った物'
export const KEPT_DAYS = 7
/** A name of the app's own: nothing else in the folder is ever touched. */
const OWN = /^\d{8}-\d{6}-[a-z0-9.-]{1,80}-[0-9a-f]{8}\.(pdf|jpg)$/

export interface Kept {
  /** Company path, `/`-separated. */
  path: string
  /** Too large to be attached to a send. */
  tooLargeToAttach: boolean
}

/** The folder's real place, made if asked; null: no company folder, or a link on the way (it could lead where others read). */
async function folderOf(root: string | null, make: boolean): Promise<string | null> {
  if (root === null || await linkOnTheWay(root, KEPT_FOLDER)) return null
  const folder = path.join(root, ...KEPT_FOLDER.split('/'))
  try {
    if (make) await fs.promises.mkdir(folder, { recursive: true })
    // Asked again once it is there: the walk above stops at the first part that was not.
    return (await fs.promises.lstat(folder)).isDirectory() && !(await linkOnTheWay(root, KEPT_FOLDER)) ? folder : null
  } catch {
    return null
  }
}

/** What has had its week goes: only files under the app's own names, never a link or a folder. */
export async function sweepKept(root: string | null, now: number = Date.now()): Promise<void> {
  const folder = await folderOf(root, false)
  if (!folder) return
  for (const name of await fs.promises.readdir(folder).catch(() => [])) {
    if (!OWN.test(name)) continue
    const file = path.join(folder, name)
    const stat = await fs.promises.lstat(file).catch(() => null)
    if (stat?.isFile() && now - stat.mtimeMs >= KEPT_DAYS * 86_400_000) await fs.promises.unlink(file).catch(() => {})
  }
}

/** Writes it under a new name of the app's; null: it could not be kept whole, and nothing of it is left. */
export async function keepFile(root: string | null, file: { host: string; ending: 'pdf' | 'jpg'; read(): AsyncIterable<Buffer> | Iterable<Buffer> }, now: number = Date.now()): Promise<Kept | null> {
  await sweepKept(root, now)
  const folder = await folderOf(root, true)
  if (!folder) return null
  const stamp = new Date(now).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
  const name = `${stamp}-${file.host.toLowerCase().replace(/[^a-z0-9.-]/g, '-').slice(0, 80) || 'site'}-${randomBytes(4).toString('hex')}.${file.ending}`
  const at = path.join(folder, name)
  let handle: fs.promises.FileHandle | null = null
  let bytes = 0
  try {
    handle = await fs.promises.open(at, 'wx', 0o600)
    for await (const piece of file.read()) { bytes += piece.length; await handle.writeFile(piece) }
    await handle.close()
    return { path: `${KEPT_FOLDER}/${name}`, tooLargeToAttach: bytes > ATTACH_LIMITS.fileBytes }
  } catch {
    await handle?.close().catch(() => {})
    if (handle) await fs.promises.unlink(at).catch(() => {})
    return null
  }
}
