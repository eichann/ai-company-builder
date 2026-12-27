// A Word or Excel file of the company folder, shown to be read.
//   preview:open — the file's path; answers its parts as markup, or that it cannot be shown.
// Nothing here writes to the company folder. The program that draws never gets the member's file: it gets a copy, in a
// folder made for that one press and removed after it. What is removed is only what was made here.
import fs from 'fs'
import path from 'path'
import { previewedKind, type DocumentPreviewResult, type PreviewedKind, type PreviewPart } from '../../../shared/document-preview'
import type { IpcRegistrar } from '../../ipc/registrar'
import type { PathGuard } from '../ports'
import { sameFile } from '../../verified-files'
import { logErrorKind, safeLog, type SafeLog } from '../../app-log'

/** Draws `copy` (a file of `kind`, inside `workDir`, where it may write); null when it cannot. Stops when `signal` says so. */
export type DrawDocument = (copy: string, kind: PreviewedKind, workDir: string, signal: AbortSignal) => Promise<PreviewPart[] | null>

export interface DocumentPreviewDeps {
  paths: PathGuard
  /** Absent where this computer has nothing that draws. */
  draw?: DrawDocument
  /** A folder of the app's own for the copies; it is emptied before its first use. */
  workRoot: string
  /** The sign-in's generation: what one sign-in asked is never answered to another. */
  generation: () => number
  timeoutMs?: number
  log?: Pick<SafeLog, 'warn'>
}

const NONE: DocumentPreviewResult = { ok: false, reason: 'none' }
const FILE_MAX_BYTES = 100 * 1024 * 1024
const SHOWN_MAX_CHARS = 40 * 1024 * 1024

export function registerDocumentPreviewIpc(ipc: IpcRegistrar, deps: DocumentPreviewDeps): void {
  const log = deps.log ?? safeLog
  let emptied = false
  /** One at a time: each may take a while of the computer. */
  let before: Promise<unknown> = Promise.resolve()

  async function drawn(file: string, kind: PreviewedKind, draw: DrawDocument): Promise<PreviewPart[] | null> {
    if (!emptied) { await fs.promises.rm(deps.workRoot, { recursive: true, force: true }); emptied = true }
    await fs.promises.mkdir(deps.workRoot, { recursive: true, mode: 0o700 })
    const workDir = await fs.promises.mkdtemp(path.join(deps.workRoot, 'one-'))
    try {
      const was = await fs.promises.lstat(file, { bigint: true })
      if (!was.isFile() || was.size > FILE_MAX_BYTES) return null
      const copy = path.join(workDir, `document.${kind}`)
      await fs.promises.copyFile(file, copy, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE)
      const is = await fs.promises.lstat(file, { bigint: true })
      // Saved, or put aside for another, while it was copied: not one state of the file.
      if (!sameFile(is, was) || is.size !== was.size || is.mtimeNs !== was.mtimeNs) return null
      const parts = await draw(copy, kind, workDir, AbortSignal.timeout(deps.timeoutMs ?? 20_000))
      return parts && parts.length > 0 && parts.reduce((sum, part) => sum + part.html.length, 0) <= SHOWN_MAX_CHARS ? parts : null
    } finally {
      await fs.promises.rm(workDir, { recursive: true, force: true })
    }
  }

  ipc.handle('preview:open', async (_, filePath: string): Promise<DocumentPreviewResult> => {
    const asked = deps.generation()
    const { draw } = deps
    try {
      const file = deps.paths.validate(filePath)
      const kind = previewedKind(path.basename(file))
      if (!draw || !kind) return NONE
      const mine = before.catch(() => {}).then(() => (deps.generation() === asked ? drawn(file, kind, draw) : null))
      before = mine
      const parts = await mine
      return parts && deps.generation() === asked ? { ok: true, kind, parts } : NONE
    } catch (error) {
      log.warn('[document-preview] could not be drawn', { error: logErrorKind(error) })
      return NONE
    }
  })
}
