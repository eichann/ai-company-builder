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
import { normalizeRepoPath, lookalikeKey } from '../../../../shared/core/paths'
import { attachContentType, BROWSER_ATTACH_LIMITS, type AttachedFile } from '../../../shared/browser-attach'
import { linkOnTheWay } from '../../file-guards'
import { notDownloadedFolderFor } from '../../sync/not-downloaded'
import { withVerifiedFile } from '../../verified-files'

/** Why a file cannot go: each read as the operator's fixed words, never with the path. */
export type AttachRefusal = 'place' | 'not-downloaded' | 'not-file' | 'too-large' | 'too-many' | 'moved'

/** A file read for the run, with the stand-in the window puts into the page. */
export interface PreparedAttach { file: AttachedFile; standIn: string }

export interface RunAttachments {
  /** Reads `companyPath` (a company path, `/`-separated) once and makes its stand-in; counts toward the run's limit. */
  prepare(companyPath: string): Promise<{ ok: true; prepared: PreparedAttach } | { ok: false; why: AttachRefusal }>
  /** The window put `prepared`'s stand-in into the field `field`: that field now carries this file (an earlier one is let go). */
  keep(prepared: PreparedAttach, field: string): void
  /** The file each field carries now. */
  approved(): ReadonlyMap<string, AttachedFile>
  /** Removes every stand-in (the run ended). The copies go with this object. */
  dispose(): Promise<void>
}

/** `tempRoot`: a folder of main's own (not the company folder); each run makes and removes one folder inside it. */
export function createRunAttachments(deps: { companyRoot: string; tempRoot: string }): RunAttachments {
  const fields = new Map<string, AttachedFile>()
  let prepared = 0
  let dir: string | null = null

  async function read(companyPath: string): Promise<AttachedFile | AttachRefusal> {
    const rel = normalizeRepoPath(companyPath)
    if (rel === null || rel === '' || rel.split('/').some(seg => lookalikeKey(seg) === '.git')) return 'place'
    const target = path.join(deps.companyRoot, ...rel.split('/'))
    if (notDownloadedFolderFor(target) !== null) return 'not-downloaded'
    try {
      return await withVerifiedFile(target, async (handle, stat) => {
        // Looked at while the file is open: the real location cannot change meanwhile (withVerifiedFile reads it again
        // after), so a link put on the way before the open and taken away after is still seen.
        if (await linkOnTheWay(deps.companyRoot, rel)) return 'place' as const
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

  async function prepareNow(companyPath: string): Promise<{ ok: true; prepared: PreparedAttach } | { ok: false; why: AttachRefusal }> {
    if (prepared >= BROWSER_ATTACH_LIMITS.perRun) return { ok: false, why: 'too-many' }
    const file = await read(companyPath)
    if (typeof file === 'string') return { ok: false, why: file }
    prepared++
    dir ??= await fs.promises.mkdtemp(path.join(deps.tempRoot, 'attach-'))
    // One folder per stand-in, so two files of one name from different folders keep their own names.
    const own = await fs.promises.mkdtemp(path.join(dir, 'f-'))
    const standIn = path.join(own, file.name)
    const handle = await fs.promises.open(standIn, 'wx', 0o600)
    try { await handle.truncate(file.bytes.length) } finally { await handle.close() }
    return { ok: true, prepared: { file, standIn } }
  }

  /** One preparation at a time (the run's count and its one folder are this object's only state; Codex review). */
  let line: Promise<unknown> = Promise.resolve()
  return {
    prepare(companyPath) {
      const turn = line.then(() => prepareNow(companyPath))
      line = turn.catch(() => undefined)
      return turn
    },
    keep(p, field) { fields.set(field, p.file) },
    approved: () => fields,
    async dispose() {
      await line
      fields.clear()
      if (dir) await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined)
      dir = null
    },
  }
}
