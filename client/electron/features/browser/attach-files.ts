// The files of one write run that may go to the site (design 「ブラウザの添付」 12-23): main reads each file the operator
// asks for once from the company folder, keeps that copy, and hands the window only a stand-in — a file of the same name
// and size holding zeros — to put into the page's file field. The page never holds the real content; what is sent is
// built from the copy (browser-attach.ts) and goes only with the person's press on the card that shows it.
//
// Where a file may come from: company-file.ts (`readCompanyFile`), at most 10 MB, at most 8 per run.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathKey } from '../../../../shared/core/paths'
import { isAttachFileName } from '../../../../shared/core/attach-limits'
import { attachContentType, BROWSER_ATTACH_LIMITS, isUnnamedPlace, unreviewedRunRefusal, type AttachedFile } from '../../../shared/browser-attach'
import { readCompanyFile } from '../../company-file'
import { isKeptRef, keptSendName, keptViewSize, KEPT_VIEW_LIMITS, type KeptReader } from '../../../shared/browser-kept'
import { keptView, type KeptViewers } from './kept-view'
import { deepestPrivateCopy, deepestPrivateFolder } from '../../private-origin'

/** Why a file cannot go: each read as the operator's fixed words, never with the path. */
export type AttachRefusal = 'place' | 'not-downloaded' | 'not-file' | 'too-large' | 'too-many' | 'moved' | 'offline' | 'not-listed'
  | 'limited' | 'unreviewed-service'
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
   * The same for a file to be put into a site's file field, the one door that also takes a file the app keeps, by its
   * reference. `prepare` never does: what reads a file's content (a table, a list) is handed company files only.
   */
  prepareSend(file: string): Promise<{ ok: true; prepared: PreparedAttach } | { ok: false; why: AttachRefusal }>
  /**
   * A file the person picked in a connected service (its id there): a copy made by the server with their own permission,
   * checked here (a plain name, the size, its sha256 counted again), and its stand-in; counts toward the same limit.
   */
  preparePicked(id: string, signal?: AbortSignal): Promise<{ ok: true; prepared: PreparedAttach } | { ok: false; why: AttachRefusal }>
  /**
   * The window puts `prepared`'s stand-in into the field `field`: that field now carries this file (an earlier one is let
   * go). Answers how to undo it (the field carries what it did before) when the file did not stay in.
   */
  keep(prepared: PreparedAttach, field: string): (() => void) | null
  /** The file each field carries now. */
  approved(): ReadonlyMap<string, AttachedFile>
  /** Removes every stand-in (the run ended). The copies go with this object. */
  dispose(): Promise<void>
}

/**
 * `tempRoot`: a folder of main's own (not the company folder); each run makes and removes one folder inside it.
 * `unreviewed`: no company Skill stands behind the run: only what `unreviewedRunRefusal` lets go is taken, and the card
 * is given each file's picture.
 */
export function createRunAttachments(deps: { companyRoot: string | null; tempRoot: string; readers: PrivateReaders; picked?: PickedCopy; /** A file the app kept, named by its reference (keep-received.ts). */ kept?: KeptReader; /** What shows a kept file on the card. */ viewers?: KeptViewers; unreviewed?: boolean }): RunAttachments {
  const fields = new Map<string, AttachedFile>()
  let prepared = 0
  let dir: string | null = null

  async function read(companyPath: string): Promise<AttachedFile | AttachRefusal> {
    const got = await readCompanyFile(deps.companyRoot, companyPath, BROWSER_ATTACH_LIMITS.fileBytes)
    if (typeof got === 'string') return got
    const { name, folder, bytes, modified, changed } = got
    return { name, type: attachContentType(name), bytes, sha256: createHash('sha256').update(bytes).digest('hex'), folder, modified, changed }
  }

  /** The names kept files of this run go by, and the size of what the card will show of them. */
  const keptNames = new Set<string>()
  let shown = 0

  /** A file the app keeps (keep-received.ts). */
  async function readKept(ref: string): Promise<AttachedFile | AttachRefusal> {
    const own = await deps.kept?.(ref, BROWSER_ATTACH_LIMITS.fileBytes) ?? 'not-file'
    if (typeof own === 'string') return own
    const sha256 = createHash('sha256').update(own.bytes).digest('hex')
    // Two of one name are told apart on the card.
    const given = keptSendName(own)
    let name = given
    for (let n = 2; keptNames.has(name); n++) name = given.replace(/(\.[A-Za-z0-9]+)?$/, `${n}$1`)
    const type = attachContentType(name)
    // What the card will show of it, more than one card may carry counting as not shown.
    const drawn = await keptView(type, own.bytes, deps.viewers ?? {})
    const view = shown + keptViewSize(drawn) > KEPT_VIEW_LIMITS.run ? { unseen: true as const } : drawn
    shown += keptViewSize(view)
    keptNames.add(name)
    // It is in no folder of the company's: where it came from is said instead.
    return { name, type, bytes: own.bytes, sha256, folder: '', modified: own.modified, kept: { origin: own.origin, view } }
  }

  /** A company file with what the card shows of it; nothing of it when it cannot be shown (the card's row says which file). */
  async function pictured(file: AttachedFile): Promise<AttachedFile> {
    const view = await keptView(file.type, file.bytes, deps.viewers ?? {})
    if ('unseen' in view || shown + keptViewSize(view) > KEPT_VIEW_LIMITS.run) return file
    shown += keptViewSize(view)
    return { ...file, view }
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
    const best = deepestPrivateFolder(folder, privates)
    const copy = deps.companyRoot === null ? null : deepestPrivateCopy(deps.companyRoot, folder)
    if (copy !== null && !privates.some(p => pathKey(p.path) === pathKey(copy))) return 'not-listed'
    if (!best) return undefined
    return typeof best.viewerCount === 'number' && Number.isSafeInteger(best.viewerCount) && best.viewerCount > 0 ? best.viewerCount : 'some'
  }

  /** The private folders holding `folder` (company paths, as the server listed them). */
  function privateFoldersOf(folder: string): string[] {
    const key = pathKey(folder)
    return (privates ?? []).filter(p => key === pathKey(p.path) || key.startsWith(`${pathKey(p.path)}/`)).map(p => p.path)
  }

  async function prepareNow(companyPath: string, from: (p: string) => Promise<AttachedFile | AttachRefusal> = read): Promise<{ ok: true; prepared: PreparedAttach } | { ok: false; why: AttachRefusal }> {
    if (prepared >= BROWSER_ATTACH_LIMITS.perRun) return { ok: false, why: 'too-many' }
    const read1 = await from(companyPath)
    if (typeof read1 === 'string') return { ok: false, why: read1 }
    const readers = await readersOf(read1.folder)
    if (readers === null) return { ok: false, why: 'offline' }
    if (readers === 'not-listed') return { ok: false, why: 'not-listed' }
    let file: AttachedFile = readers === undefined ? read1 : { ...read1, readers }
    if (deps.unreviewed) {
      const no = unreviewedRunRefusal(file)
      if (no !== null) return { ok: false, why: no }
      if (!file.kept) file = await pictured(file)
    }
    // A kept file's reference says its source and time: the operator is not told it (it could type it into the page).
    return { ok: true, prepared: { file, standIn: await standInFor(file), privateFolders: privateFoldersOf(read1.folder), ...(file.kept ? { alsoWords: [companyPath, companyPath.slice(companyPath.indexOf(':') + 1)] } : {}) } }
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
    // Refused before a copy is made of it (`unreviewedRunRefusal`: every picked file).
    if (deps.unreviewed) return { ok: false, why: 'unreviewed-service' }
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
    prepareSend(file) {
      const turn = line.then(() => prepareNow(file, isKeptRef(file) ? readKept : read))
      line = turn.catch(() => undefined)
      return turn
    },
    preparePicked(id, signal) {
      const turn = line.then(() => preparePickedNow(id, signal))
      line = turn.catch(() => undefined)
      return turn
    },
    keep(p, field) {
      // A company Skill's run sends a file only from a field its declaration names: a place with no name could never send.
      if (!deps.unreviewed && isUnnamedPlace(field)) return null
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
