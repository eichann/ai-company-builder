// Where a file the site handed out is kept for a later step of the member's: the app's own data folder, which an
// enclosed AI turn cannot open, under a name the app makes. Nobody is told a path: a later task names it by its
// reference (shared/browser-kept.ts) and main reads it. It is the received file's rule (receive-file.ts): kept only on
// a PC that can keep it from the AI, and all of it goes before an AI turn that is not enclosed. Each also goes after a
// week.
//
// The one place that writes, names, reads and removes them.
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ATTACH_LIMITS } from '../../../../shared/core/attach-limits'
import { isKeptRef, KEPT_REF_PREFIX, readKeptOrigin, type KeptOrigin, type KeptReader } from '../../../shared/browser-kept'
import { withVerifiedFile } from '../../verified-files'
import type { EnclosedOnly } from './receive-file'

export const KEPT_DAYS = 7
const DAY_MS = 86_400_000
/** A name of the app's own: nothing else is ever read or removed one by one. */
const OWN = /^\d{8}-\d{6}-[a-z0-9.-]{1,80}-[0-9a-f]{8}\.[a-z0-9]{1,8}$/
/** Beside each file: where it came from (`KeptOrigin`). A file without it is not read. */
const FROM = '.from'
const ORIGIN_MAX = 64 * 1024

export interface Kept {
  ref: string
  /** Too large to be attached to a send. */
  tooLargeToAttach: boolean
}

export function createKeptFiles(deps: { root: string; enclosed: EnclosedOnly; /** False: another copy of the app is running, and the folder is its. */ mine: boolean; userId: () => string | null; now?: () => number }) {
  const now = deps.now ?? Date.now
  const writing = new Set<Promise<unknown>>()

  /** One folder per member and company: another account's or company's reference names nothing. */
  const folderOf = (companyId: string): string | null => {
    const user = deps.userId()
    return user ? path.join(deps.root, createHash('sha256').update(`${user}\0${companyId}`).digest('hex').slice(0, 32)) : null
  }
  const realFolder = async (at: string) => (await fs.promises.lstat(at).catch(() => null))?.isDirectory() === true
  const expired = (stat: fs.Stats) => now() - stat.mtimeMs >= KEPT_DAYS * DAY_MS

  /** What has had its week goes. */
  async function sweep(): Promise<void> {
    if (!deps.mine || !(await realFolder(deps.root))) return
    for (const sub of await fs.promises.readdir(deps.root).catch(() => [])) {
      const folder = path.join(deps.root, sub)
      if (!(await realFolder(folder))) continue
      for (const name of await fs.promises.readdir(folder).catch(() => [])) {
        const file = path.join(folder, name)
        const stat = await fs.promises.lstat(file).catch(() => null)
        // Where it came from goes with its file; one left without its file goes after its own week.
        const own = OWN.test(name.endsWith(FROM) ? name.slice(0, -FROM.length) : name)
        if (!own || !stat?.isFile() || !expired(stat)) continue
        for (const gone of name.endsWith(FROM) ? [file] : [file, file + FROM]) await fs.promises.unlink(gone).catch(() => {})
      }
    }
  }

  /** Everything goes; false: something is left. A write under way stops itself first (it may hold here no longer). */
  async function empty(): Promise<boolean> {
    await Promise.allSettled(writing)
    // A link is removed itself, never what it points to.
    await fs.promises.rm(deps.root, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
    return await fs.promises.lstat(deps.root).then(() => false, (error: NodeJS.ErrnoException) => error.code === 'ENOENT')
  }

  if (deps.mine) deps.enclosed.beforeUnenclosed(deps.root, empty)
  // As the app starts: what had its week while it was closed.
  const started = sweep()

  async function write(companyId: string, file: { origin: KeptOrigin; ending: string; read(): AsyncIterable<Uint8Array> | Iterable<Uint8Array> }): Promise<Kept | null> {
    const folder = folderOf(companyId)
    if (!deps.mine || !folder) return null
    const stamp = new Date(now()).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
    const origin = readKeptOrigin(file.origin)
    const facts = origin ? Buffer.from(JSON.stringify(origin), 'utf8') : null
    if (!facts || facts.length > ORIGIN_MAX) return null
    // The end of a long one is kept: it says whose it is.
    const host = (file.origin.madeBy ? 'made' : file.origin.hosts[0]).toLowerCase().replace(/[^a-z0-9.-]/g, '-').slice(-80) || 'site'
    const ending = /^[a-z0-9]{1,8}$/.test(file.ending) ? file.ending : 'bin'
    const name = `${stamp}-${host}-${randomBytes(4).toString('hex')}.${ending}`
    const at = path.join(folder, name)
    let handle: fs.promises.FileHandle | null = null
    let bytes = 0
    const may = () => { if (!deps.enclosed.mayHold(companyId)) throw new Error('not to be kept here now') }
    try {
      await started
      may()
      await fs.promises.mkdir(folder, { recursive: true, mode: 0o700 })
      if (!(await realFolder(deps.root)) || !(await realFolder(folder))) return null
      handle = await fs.promises.open(at, 'wx', 0o600)
      for await (const piece of file.read()) { may(); bytes += piece.length; await handle.writeFile(piece) }
      may()
      await handle.close()
      await fs.promises.writeFile(at + FROM, facts, { flag: 'wx', mode: 0o600 })
      may()
      return { ref: `${KEPT_REF_PREFIX}${name}`, tooLargeToAttach: bytes > ATTACH_LIMITS.fileBytes }
    } catch {
      await handle?.close().catch(() => {})
      if (handle) for (const made of [at, at + FROM]) await fs.promises.unlink(made).catch(() => {})
      return null
    }
  }

  return {
    sweep,
    clear: empty,
    /** Keeps it under a new name; null: it may not or could not be kept whole, and nothing of it is left. */
    keep(companyId: string, file: Parameters<typeof write>[1]): Promise<Kept | null> {
      // Counted before anything is awaited: an emptying that starts now waits for this one.
      const one = sweep().then(() => write(companyId, file))
      writing.add(one)
      void one.finally(() => writing.delete(one)).catch(() => {})
      return one
    },
    async read(companyId: string, ref: string, maxBytes: number): ReturnType<KeptReader> {
      const folder = folderOf(companyId)
      const name = isKeptRef(ref) ? ref.slice(KEPT_REF_PREFIX.length) : ''
      if (!folder || !OWN.test(name) || !(await realFolder(deps.root)) || !(await realFolder(folder))) return 'not-file'
      const origin = await withVerifiedFile(path.join(folder, name) + FROM, async (handle, stat) => (stat.size > ORIGIN_MAX ? null : readKeptOrigin(JSON.parse(await handle.readFile('utf8'))))).catch(() => null)
      if (!origin) {
        // Not used either way; said truly: a file that is there without its record is not a missing one.
        const none = await fs.promises.lstat(path.join(folder, name) + FROM).then(() => false, (e: NodeJS.ErrnoException) => e.code === 'ENOENT')
        const file = await fs.promises.lstat(path.join(folder, name)).catch(() => null)
        return none && file?.isFile() && !expired(file) ? 'no-origin' : 'not-file'
      }
      return withVerifiedFile(path.join(folder, name), async (handle, stat) => {
        if (expired(stat)) return 'not-file' as const
        if (stat.size > maxBytes) return 'too-large' as const
        return { stored: name, origin, bytes: new Uint8Array(await handle.readFile()), modified: stat.mtime.toISOString() }
      }).catch(() => 'not-file' as const)
    },
  }
}
export type KeptFiles = ReturnType<typeof createKeptFiles>
