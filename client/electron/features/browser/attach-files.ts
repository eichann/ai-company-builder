// The files of one write run that may go to the site (design 「ブラウザの添付」 12-23): main reads each file the operator
// asks for once from the company folder, keeps that copy, and hands the window only a stand-in — a file of the same name
// and size holding zeros — to put into the page's file field. The page never holds the real content; what is sent is
// built from the copy (browser-attach.ts) and goes only with the person's press on the card that shows it.
//
// Where a file may come from: inside the company folder, downloaded on this PC, a regular file with one name, no link on
// the way, not inside `.git`, at most 10 MB, at most 8 per run. The copy is read bound to the checked location
// (verified-files.ts): a link swapped in meanwhile, or a hard link, is refused.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { normalizeRepoPath, lookalikeKey, pathKey } from '../../../../shared/core/paths'
import { isAttachFileName } from '../../../../shared/core/attach-limits'
import { attachContentType, BROWSER_ATTACH_LIMITS, type AttachedFile } from '../../../shared/browser-attach'
import { linkOnTheWay } from '../../file-guards'
import { notDownloadedFolderFor } from '../../sync/not-downloaded'
import { withVerifiedFile } from '../../verified-files'

/** Why a file cannot go: each read as the operator's fixed words, never with the path. */
export type AttachRefusal = 'place' | 'not-downloaded' | 'not-file' | 'too-large' | 'too-many' | 'moved' | 'offline' | 'not-listed'
  | PickedRefusal

/**
 * Why a file the person picked in a connected service cannot go, as the service's own wiring tells it (the browser
 * feature never knows the service): not one they picked (or a put of theirs), another copy is being made, a kind that
 * cannot be sent, gone or no longer theirs to read, the AI is stopped, the service cannot be used now (not allowed, off, or
 * not set up), the server does not make such copies yet, or the copy could not be made.
 */
export type PickedRefusal = 'not-picked' | 'busy' | 'not-attachable' | 'gone' | 'stopped' | 'unavailable' | 'not-supported' | 'failed' | 'copy-offline' | 'cancelled'

/** A copy of a picked file, as the service's wiring got it from the server with the person's own permission. */
export interface PickedCopyAnswer {
  name: string
  mimeType: string
  bytes: Uint8Array
  sha256: string
  /** ISO, or null when the service did not say. */
  modifiedTime: string | null
  /** The service's display name (the card's 「…から」). */
  from: string
  /** Other names the person's lists gave it (before a rename, a document's title): hidden from the operator too. */
  knownNames?: readonly string[]
  /** The person's own put made it from a private folder (`private`), or an earlier put that did not keep it (`unknown`). */
  origin?: 'private' | 'unknown'
}

/** The service's wiring: one picked file's copy by its id in that service. */
export type PickedCopy = (id: string, signal?: AbortSignal) => Promise<{ ok: true; copy: PickedCopyAnswer } | { ok: false; why: PickedRefusal | 'too-large' | 'moved' }>

/**
 * A service's display name the card may show: one short line of letters — no invisible or text-turning character, no run of
 * spaces (it could push other words out of sight).
 */
// eslint-disable-next-line no-control-regex -- the point is to find control characters
const SOURCE_NAME_BAD_RE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0]|\s{2,}/u

/**
 * The private folders this member reads, with how many people can read each (owners and admins included; the server's
 * `/me/private-folders`). Null: it could not be asked (offline) — a file is then not sent, since the card could not say
 * truly who may read it.
 */
export type PrivateReaders = () => Promise<ReadonlyArray<{ path: string; viewerCount: unknown }> | null>

/** The stand-in's own name (Codex review of the Drive design, point 1): never the file's name, only its extension. */
export function standInName(name: string): string {
  const ext = /\.([A-Za-z0-9]{1,10})$/.exec(name)?.[1]
  return ext ? `添付.${ext.toLowerCase()}` : '添付'
}

/**
 * Whether `file` is a stand-in this app made (the window puts nothing else into a page): a regular file, not a link,
 * inside `root` (main's own folder for them), named as stand-ins are, at most one file's limit, holding only zeros.
 * Answers its real place (what the window puts into the page), or null.
 */
export async function isStandIn(file: string, root: string): Promise<string | null> {
  try {
    if ((await fs.promises.lstat(file)).isSymbolicLink()) return null
    const realRoot = await fs.promises.realpath(root)
    const real = await fs.promises.realpath(file)
    const rel = path.relative(realRoot, real)
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return null
    if (!/^添付(\.[a-z0-9]{1,10})?$/.test(path.basename(real))) return null
    const st = await fs.promises.lstat(real)
    if (!st.isFile() || st.size > BROWSER_ATTACH_LIMITS.fileBytes) return null
    const bytes = await fs.promises.readFile(real)
    return bytes.length === st.size && bytes.every(b => b === 0) ? real : null
  } catch {
    return null
  }
}

/** Whether `dir` is a private folder's own copy (its `.git` config names a private folder repository as a remote). */
export function isPrivateCopy(dir: string): boolean {
  try {
    const config = fs.readFileSync(path.join(dir, '.git', 'config'), 'utf8')
    return config.split('\n').some(line => /^\s*url\s*=\s*\S*\/scopes\/[^/\s]+\.git\s*$/.test(line))
  } catch {
    return false
  }
}

/** A file read for the run, with the stand-in the window puts into the page. */
/**
 * `privateFolders`: the private folders holding it (company paths), whose names the operator is not told either;
 * `alsoWords`: a picked file's id; `alsoTitles`: its other names (`withFileLabels`). Not told either.
 */
export interface PreparedAttach { file: AttachedFile; standIn: string; privateFolders: readonly string[]; alsoWords?: readonly string[]; alsoTitles?: readonly string[] }

export interface RunAttachments {
  /** Reads `companyPath` (a company path, `/`-separated) once and makes its stand-in; counts toward the run's limit. */
  prepare(companyPath: string): Promise<{ ok: true; prepared: PreparedAttach } | { ok: false; why: AttachRefusal }>
  /**
   * A file the person picked in a connected service (its id there): a copy made by the server with their own permission,
   * checked here (a plain name, the size, its sha256 counted again), and its stand-in; counts toward the same limit.
   */
  preparePicked(id: string, signal?: AbortSignal): Promise<{ ok: true; prepared: PreparedAttach } | { ok: false; why: AttachRefusal }>
  /**
   * The window puts `prepared`'s stand-in into the field `field`: that field now carries this file (an earlier one is let
   * go). Answers how to undo it (the field carries what it did before) when the file did not stay in.
   */
  keep(prepared: PreparedAttach, field: string): () => void
  /** The file each field carries now. */
  approved(): ReadonlyMap<string, AttachedFile>
  /** Removes every stand-in (the run ended). The copies go with this object. */
  dispose(): Promise<void>
}

/** `tempRoot`: a folder of main's own (not the company folder); each run makes and removes one folder inside it. */
export function createRunAttachments(deps: { companyRoot: string | null; tempRoot: string; readers: PrivateReaders; picked?: PickedCopy }): RunAttachments {
  const fields = new Map<string, AttachedFile>()
  let prepared = 0
  let dir: string | null = null

  async function read(companyPath: string): Promise<AttachedFile | AttachRefusal> {
    const rel = normalizeRepoPath(companyPath)
    // Not inside `.git`, nor in the backup history (`.backups/` may hold copies of private folders' files).
    if (rel === null || rel === '' || rel.split('/').some(seg => lookalikeKey(seg) === '.git' || lookalikeKey(seg) === '.backups')) return 'place'
    if (deps.companyRoot === null) return 'place'
    const root = deps.companyRoot
    const target = path.join(root, ...rel.split('/'))
    if (notDownloadedFolderFor(target) !== null) return 'not-downloaded'
    try {
      return await withVerifiedFile(target, async (handle, stat) => {
        // Looked at while the file is open: the real location cannot change meanwhile (withVerifiedFile reads it again
        // after), so a link put on the way before the open and taken away after is still seen.
        if (await linkOnTheWay(root, rel)) return 'place' as const
        if (stat.size > BROWSER_ATTACH_LIMITS.fileBytes) return 'too-large' as const
        const bytes = new Uint8Array(await handle.readFile())
        if (bytes.length > BROWSER_ATTACH_LIMITS.fileBytes || bytes.length !== stat.size) return 'moved' as const
        const name = rel.split('/').pop() as string
        const folder = rel.split('/').slice(0, -1).join('/')
        return { name, type: attachContentType(name), bytes, sha256: createHash('sha256').update(bytes).digest('hex'), folder, modified: stat.mtime.toISOString() }
      })
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      return code === 'ENOENT' || code === 'ENOTDIR' || (error instanceof Error && error.message.startsWith('Not a file')) ? 'not-file' : 'moved'
    }
  }

  /** The private folders, asked once per run (the first file that needs them). */
  let privates: ReadonlyArray<{ path: string; viewerCount: unknown }> | null | undefined
  /**
   * How many may read a file of `folder` (the deepest private folder holding it; 'some' when the server did not say a
   * count), undefined: the whole company; null: the server could not be asked; 'not-listed': the file sits in a private
   * folder's own copy on this PC that the server does not list for this member (taken away; removed at the next sync).
   */
  async function readersOf(folder: string): Promise<number | 'some' | undefined | null | 'not-listed'> {
    privates ??= await deps.readers().catch(() => null)
    if (privates === null) return null
    const key = pathKey(folder)
    let best: { path: string; viewerCount: unknown } | undefined
    for (const p of privates) {
      const k = pathKey(p.path)
      if ((key === k || key.startsWith(`${k}/`)) && (!best || k.length > pathKey(best.path).length)) best = p
    }
    const copy = deepestPrivateCopy(folder)
    if (copy !== null && !privates.some(p => pathKey(p.path) === pathKey(copy))) return 'not-listed'
    if (!best) return undefined
    return typeof best.viewerCount === 'number' && Number.isSafeInteger(best.viewerCount) && best.viewerCount > 0 ? best.viewerCount : 'some'
  }

  /**
   * The deepest folder on the way to `folder` (itself included) that is a private folder's own copy: its own `.git` whose
   * origin is one of the server's private folder repositories (`…/scopes/<id>.git`, server services/private-folders.ts).
   * A folder with a `.git` of something else (a member's own project) is not one.
   */
  function deepestPrivateCopy(folder: string): string | null {
    if (folder === '' || deps.companyRoot === null) return null
    const root = deps.companyRoot
    const segs = folder.split('/')
    for (let i = segs.length; i > 0; i--) {
      if (isPrivateCopy(path.join(root, ...segs.slice(0, i)))) return segs.slice(0, i).join('/')
    }
    return null
  }

  /** The private folders holding `folder` (company paths, as the server listed them). */
  function privateFoldersOf(folder: string): string[] {
    const key = pathKey(folder)
    return (privates ?? []).filter(p => key === pathKey(p.path) || key.startsWith(`${pathKey(p.path)}/`)).map(p => p.path)
  }

  async function prepareNow(companyPath: string): Promise<{ ok: true; prepared: PreparedAttach } | { ok: false; why: AttachRefusal }> {
    if (prepared >= BROWSER_ATTACH_LIMITS.perRun) return { ok: false, why: 'too-many' }
    const read1 = await read(companyPath)
    if (typeof read1 === 'string') return { ok: false, why: read1 }
    const readers = await readersOf(read1.folder)
    if (readers === null) return { ok: false, why: 'offline' }
    if (readers === 'not-listed') return { ok: false, why: 'not-listed' }
    const file: AttachedFile = readers === undefined ? read1 : { ...read1, readers }
    return { ok: true, prepared: { file, standIn: await standInFor(file), privateFolders: privateFoldersOf(read1.folder) } }
  }

  /** The stand-in of `file` (zeros of its size, 「添付.<ext>」), counted toward the run's limit. */
  async function standInFor(file: AttachedFile): Promise<string> {
    prepared++
    dir ??= await fs.promises.mkdtemp(path.join(deps.tempRoot, 'attach-'))
    // One folder per stand-in, so two files of one name from different folders keep their own names.
    const own = await fs.promises.mkdtemp(path.join(dir, 'f-'))
    const standIn = path.join(own, standInName(file.name))
    const handle = await fs.promises.open(standIn, 'wx', 0o600)
    try { await handle.truncate(file.bytes.length) } finally { await handle.close() }
    return standIn
  }

  async function preparePickedNow(id: string, signal?: AbortSignal): Promise<{ ok: true; prepared: PreparedAttach } | { ok: false; why: AttachRefusal }> {
    if (prepared >= BROWSER_ATTACH_LIMITS.perRun) return { ok: false, why: 'too-many' }
    if (!deps.picked) return { ok: false, why: 'not-picked' }
    const got = await deps.picked(id, signal).catch(() => ({ ok: false as const, why: signal?.aborted ? 'cancelled' as const : 'copy-offline' as const }))
    if (!got.ok) return got
    const c = got.copy
    // What the server sent is checked again here: one plain name, within the size, the bytes its sha256 names.
    if (!isAttachFileName(c.name) || c.from.trim() === '' || c.from.length > 100 || SOURCE_NAME_BAD_RE.test(c.from)) return { ok: false, why: 'failed' }
    if (c.bytes.length > BROWSER_ATTACH_LIMITS.fileBytes) return { ok: false, why: 'too-large' }
    if (createHash('sha256').update(c.bytes).digest('hex') !== c.sha256) return { ok: false, why: 'moved' }
    // The type the name's extension says, as for a company file: what the card shows is what the site is told.
    const file: AttachedFile = {
      name: c.name, type: attachContentType(c.name), bytes: c.bytes, sha256: c.sha256, folder: '', modified: c.modifiedTime ?? '', from: c.from,
      ...(c.origin === 'private' ? { readers: 'some' as const } : c.origin === 'unknown' ? { originUnknown: true as const } : {}),
    }
    // Its id always; its other names (a pick's, a put's, the title before the added extension) as a title (`alsoTitles`).
    const title = c.name.replace(/\.[A-Za-z0-9]{1,10}$/, '')
    const titles = [...new Set([...(title !== c.name ? [title] : []), ...(c.knownNames ?? [])])].filter(t => t !== c.name)
    return { ok: true, prepared: { file, standIn: await standInFor(file), privateFolders: [], alsoWords: [id], ...(titles.length > 0 ? { alsoTitles: titles } : {}) } }
  }

  /** One preparation at a time (the run's count and its one folder are this object's only state; Codex review). */
  let line: Promise<unknown> = Promise.resolve()
  return {
    prepare(companyPath) {
      const turn = line.then(() => prepareNow(companyPath))
      line = turn.catch(() => undefined)
      return turn
    },
    preparePicked(id, signal) {
      const turn = line.then(() => preparePickedNow(id, signal))
      line = turn.catch(() => undefined)
      return turn
    },
    keep(p, field) {
      const before = fields.get(field)
      fields.set(field, p.file)
      return () => {
        if (fields.get(field) !== p.file) return
        if (before) fields.set(field, before)
        else fields.delete(field)
      }
    },
    approved: () => fields,
    async dispose() {
      await line
      fields.clear()
      if (dir) await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined)
      dir = null
    },
  }
}
