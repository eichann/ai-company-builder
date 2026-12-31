// Reading and writing a file exactly where it was checked to be (Codex audit #6 / #12, round 1, 2026-12-13).
// A path checked first and opened afterwards can be swapped in between: the file (or a folder above it) made a
// link to somewhere else, and the open follows it. Here the open is bound to what was checked: the file is opened
// at its real location (every link resolved) without following a link at the end (O_NOFOLLOW), the opened file
// must be the very one looked at (device + inode), and the real location is read again afterwards (an ancestor
// swapped meanwhile changes it). A file with more than one name (a hard link) is refused: its other name may be
// anywhere on the disk, and Git never makes hard links, so a company folder holds none in normal use.
//
// Kept free of Electron (like allowed-roots.ts).

import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { realLocation } from './allowed-roots'

/** The file has another name elsewhere (a hard link): the app does not open it for the AI or a Skill request. */
export const HARD_LINK_MESSAGE = 'このファイルには別の場所にも同じ中身の名前（ハードリンク）があるため、アプリでは開いたり変更したりできません。'
/** The file or a folder above it changed (became a link) while it was being opened. */
export const MOVED_MESSAGE = 'ファイルの場所が開いている途中で変わったため、開きませんでした。もう一度やり直してください。'

/**
 * Windows has no O_NOFOLLOW (0 there): the open may follow a link swapped in at the very end, but the device +
 * inode comparison (file index on Windows) and the real location read again still refuse it; rename replaces an
 * existing file there too.
 */
const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0

/** For tests only: called between the check and the open (a race is simulated by swapping a link there). */
export const verifiedFileHooks: { beforeOpen?: (real: string) => void } = {}

type FileNumbers = Pick<fs.BigIntStats, 'dev' | 'ino'>
/**
 * Whether two looks (`stat` with `{ bigint: true }`) saw the same file. Whole numbers only: a file's number on Windows
 * can be larger than an ordinary number holds exactly.
 */
export const sameFile = (a: FileNumbers, b: FileNumbers): boolean => a.dev === b.dev && a.ino === b.ino

/** Opened for reading; a named pipe opens without waiting for a writer (the caller refuses what is not a file). */
const READ_ITSELF = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0)
const isALink = (file: string): Error => Object.assign(new Error(`ELOOP: a link, not the file itself: ${path.basename(file)}`), { code: 'ELOOP' })

/**
 * Opens `file` for reading, the last name as it is: a link there fails with ELOOP. Where the system has no O_NOFOLLOW
 * (Windows), the name is looked at first and the opened file must be the one looked at. The folders above are the
 * caller's to check. `nofollow` is given by tests only.
 */
export async function openItself(file: string, nofollow: number = NOFOLLOW): Promise<fs.promises.FileHandle> {
  if (nofollow) return fs.promises.open(file, READ_ITSELF | nofollow)
  const seen = await fs.promises.lstat(file, { bigint: true })
  if (seen.isSymbolicLink()) throw isALink(file)
  verifiedFileHooks.beforeOpen?.(file)
  const handle = await fs.promises.open(file, READ_ITSELF)
  try {
    if (!sameFile(await handle.stat({ bigint: true }), seen)) throw isALink(file)
    return handle
  } catch (error) {
    await handle.close()
    throw error
  }
}

/** `openItself` for a caller that cannot wait: the descriptor, the caller's to close. */
export function openItselfSync(file: string, nofollow: number = NOFOLLOW): number {
  if (nofollow) return fs.openSync(file, READ_ITSELF | nofollow)
  const seen = fs.lstatSync(file, { bigint: true })
  if (seen.isSymbolicLink()) throw isALink(file)
  verifiedFileHooks.beforeOpen?.(file)
  const fd = fs.openSync(file, READ_ITSELF)
  try {
    if (!sameFile(fs.fstatSync(fd, { bigint: true }), seen)) throw isALink(file)
    return fd
  } catch (error) {
    fs.closeSync(fd)
    throw error
  }
}

/**
 * The whole file `p` for a caller that cannot wait and is about to hand it to someone else: a regular file with one name
 * whose real location is inside `root`, opened bound to what was looked at. Throws otherwise.
 */
export function readVerifiedFileSync(p: string, root: string): Buffer {
  const real = realLocation(p)
  const rel = path.relative(realLocation(root), real)
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(MOVED_MESSAGE)
  const seen = fs.lstatSync(real, { bigint: true })
  if (!seen.isFile()) throw new Error(`Not a file: ${path.basename(p)}`)
  if (seen.nlink > 1) throw new Error(HARD_LINK_MESSAGE)
  const fd = openItselfSync(real)
  try {
    const opened = fs.fstatSync(fd, { bigint: true })
    if (!sameFile(opened, seen) || !opened.isFile()) throw new Error(MOVED_MESSAGE)
    if (opened.nlink > 1) throw new Error(HARD_LINK_MESSAGE)
    const bytes = fs.readFileSync(fd)
    realAgain(p, real)
    return bytes
  } finally {
    fs.closeSync(fd)
  }
}

function realAgain(p: string, real: string): void {
  let now: string
  try { now = realLocation(p) } catch { throw new Error(MOVED_MESSAGE) }
  if (now !== real) throw new Error(MOVED_MESSAGE)
}

/**
 * Opens the regular file `p` for reading, bound to its real location as it is now: `work` gets the open handle
 * (read through it only). Throws when it is not a regular file, has another name (hard link), or moved meanwhile.
 */
export async function withVerifiedFile<T>(p: string, work: (handle: fs.promises.FileHandle, stat: fs.Stats) => Promise<T>): Promise<T> {
  const real = realLocation(p)
  const seen = fs.lstatSync(real, { bigint: true })
  if (!seen.isFile()) throw new Error(`Not a file: ${path.basename(p)}`)
  if (seen.nlink > 1) throw new Error(HARD_LINK_MESSAGE)
  verifiedFileHooks.beforeOpen?.(real)
  let handle: fs.promises.FileHandle
  try {
    handle = await fs.promises.open(real, fs.constants.O_RDONLY | NOFOLLOW)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOOP') throw new Error(MOVED_MESSAGE)
    throw error
  }
  try {
    const opened = await handle.stat({ bigint: true })
    if (!sameFile(opened, seen)) throw new Error(MOVED_MESSAGE)
    if (!opened.isFile()) throw new Error(`Not a file: ${path.basename(p)}`)
    if (opened.nlink > 1) throw new Error(HARD_LINK_MESSAGE)
    const result = await work(handle, await handle.stat())
    realAgain(p, real)
    return result
  } finally {
    await handle.close()
  }
}

/** The whole file `p`, read as `withVerifiedFile` does. */
export function readVerifiedFile(p: string): Promise<Buffer> {
  return withVerifiedFile(p, handle => handle.readFile())
}

/** The entries of the folder `p`, read at its real location; throws when it moved (became a link) meanwhile. */
export async function readVerifiedDir(p: string): Promise<fs.Dirent[]> {
  const real = realLocation(p)
  const seen = fs.lstatSync(real, { bigint: true })
  if (!seen.isDirectory()) throw new Error(`Not a folder: ${path.basename(p)}`)
  verifiedFileHooks.beforeOpen?.(real)
  const entries = await fs.promises.readdir(real, { withFileTypes: true })
  realAgain(p, real)
  let after: fs.BigIntStats
  try { after = fs.lstatSync(real, { bigint: true }) } catch { throw new Error(MOVED_MESSAGE) }
  if (!sameFile(after, seen)) throw new Error(MOVED_MESSAGE)
  return entries
}

/**
 * Writes `content` to `p` without writing into an existing file in place: a new file is made beside the target's
 * real location (exclusive create: never through a link) and renamed over it, the folder checked to be the same
 * before and after. An existing file with another name (hard link) is refused. The folder must exist.
 * Kept: the file's permission bits. Not kept (Node has no API for them): extended attributes (macOS Finder tags,
 * quarantine), ACLs, owner when another user's, creation time — none of which Git carries.
 */
export async function writeVerifiedFile(p: string, content: string): Promise<void> {
  const real = realLocation(p)
  const dir = path.dirname(real)
  const dirSeen = fs.lstatSync(dir, { bigint: true })
  if (!dirSeen.isDirectory()) throw new Error(MOVED_MESSAGE)
  let mode: number | null = null
  try {
    const existing = fs.lstatSync(real)
    if (!existing.isFile()) throw new Error(`Not a file: ${path.basename(p)}`)
    if (existing.nlink > 1) throw new Error(HARD_LINK_MESSAGE)
    mode = existing.mode & 0o777
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  verifiedFileHooks.beforeOpen?.(real)
  const temp = path.join(dir, `.${path.basename(real)}.${randomBytes(6).toString('hex')}.tmp`)
  const handle = await fs.promises.open(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW, 0o666)
  let renamed = false
  try {
    // The replaced file's permissions, past the umask (Git keeps the executable bit).
    if (mode !== null) await handle.chmod(mode)
    const made = await handle.stat({ bigint: true })
    await handle.writeFile(content, 'utf-8')
    await handle.close()
    // The folder is still the one checked, and the new file is still ours, right before it takes the name.
    let dirNow: fs.BigIntStats
    let madeNow: fs.BigIntStats
    try { dirNow = fs.lstatSync(dir, { bigint: true }); madeNow = fs.lstatSync(temp, { bigint: true }) } catch { throw new Error(MOVED_MESSAGE) }
    if (!sameFile(dirNow, dirSeen) || !sameFile(madeNow, made)) throw new Error(MOVED_MESSAGE)
    realAgain(p, real)
    fs.renameSync(temp, real)
    renamed = true
  } finally {
    await handle.close().catch(() => undefined)
    if (!renamed) fs.rmSync(temp, { force: true })
  }
}
