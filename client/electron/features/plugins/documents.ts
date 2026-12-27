// A plugin screen's `documents.read` (係 C3), main's part: a file the plugin's step made for a record, read on this PC.
//
// The content is the person's, in their company folder's `.personal/` (the server keeps only that it was made). Main reads
// a file only when, at the time of the call:
//   1. the server's door, asked as this plugin, lists it for the record (`records.made_files`: this plugin's step, this
//      member's run, a file of theirs in `.personal/` they may read now) — the path is compared exactly;
//   2. it lies in this company's folder on this PC, under a `.personal/` folder, reached without any link (the real path
//      is the path asked), a plain file, of a text kind (md, txt, html: html as text, never shown), at most 1 MB.
// Every refusal is the one answer: the screen learns neither a name nor whether a file is there.
// The answer is the file's version (a hash of its content) and its paragraphs (split at blank lines), each with an id
// from its content, so a screen sees what changed by comparing ids; nothing else of the PC (no absolute path).

import { createHash } from 'node:crypto'
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { isPersonalPath } from '../../../../shared/core/records'
import type { PluginPackageRef } from '../../../shared/plugin-bridge'
import { BRIDGE_ERROR, type BridgeDocumentsReadArgs, type PluginBridgeAnswer } from '../../../shared/plugin-bridge-ops'
import { DOCUMENT_MAX_BYTES, DOCUMENT_NOT_READ_TEXT, DOCUMENT_TEXT_KINDS, documentVersionWith, paragraphSpansWith, paragraphsWith, type DocumentAnswer, type DocumentParagraph, type ParagraphSpan } from '../../../shared/document-paragraphs'
import { openItself, sameFile } from '../../verified-files'

export { DOCUMENT_MAX_BYTES } from '../../../shared/document-paragraphs'
const TEXT_KINDS = DOCUMENT_TEXT_KINDS
const NOT_READ_TEXT = DOCUMENT_NOT_READ_TEXT

export type { DocumentAnswer, DocumentParagraph, ParagraphSpan } from '../../../shared/document-paragraphs'

export interface PluginDocumentsDeps {
  /** The server's door, asked as the plugin (bridge-ipc.ts `relay`). */
  door: (companyId: string, plugin: PluginPackageRef, op: string, args: Record<string, unknown>) => Promise<PluginBridgeAnswer>
  /** This company's folder on this PC (its checkout), or null when the app has none open for it. */
  rootOf: (companyId: string) => Promise<string | null>
  /** What a rewrite could not take away beside the document goes before it is read (paragraph-rewrites.ts `tidy`): the file is not read while it has a second name. */
  tidy: (root: string, rel: string) => Promise<void>
}

const notRead = (): PluginBridgeAnswer => ({ ok: false, error: { code: BRIDGE_ERROR.notAvailable, message: NOT_READ_TEXT } })
const hash = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

/** A document's version: a hash of its whole content (a screen and a rewrite compare it). */
export const documentVersion = (text: string): string => documentVersionWith(hash, text)

/** The paragraphs of a line-feed text with where each lies (client/shared/document-paragraphs.ts, the one rule). */
export const paragraphSpans = (text: string): ParagraphSpan[] => paragraphSpansWith(hash, text)

/** The paragraphs of a text (client/shared/document-paragraphs.ts). */
export const paragraphsOf = (text: string): DocumentParagraph[] => paragraphsWith(hash, text)

/** A document of these screens by its path alone: under `.personal/`, of a text kind. */
export const isDocumentPath = (rel: string): boolean => isPersonalPath(rel) && TEXT_KINDS.includes(path.posix.extname(rel).toLowerCase())

/** A made file read on this PC: its real place, its bytes and their text (the checks `read` names above, step 2). */
export interface PersonalDocument { real: string; bytes: Buffer; text: string; mode: number }

/** The file's real place when it is the path asked inside the company folder (no link on the way), else null. */
async function placeOf(root: string, rel: string): Promise<string | null> {
  const realRoot = await fsp.realpath(root).catch(() => null)
  if (!realRoot) return null
  const asked = path.join(realRoot, ...rel.split('/'))
  const real = await fsp.realpath(asked).catch(() => null)
  // A link anywhere on the way (or a name the disk spells differently) makes the real path another: refused.
  if (!real || real.normalize('NFC') !== asked.normalize('NFC')) return null
  return real
}

/**
 * A text file under `.personal/` in the company folder `root` (company-relative `rel`), read only when it is the path asked
 * (no link on the way, not a hard link), a plain file of a text kind, at most 1 MB. Null on any refusal.
 */
export async function readPersonalDocument(root: string, rel: string): Promise<PersonalDocument | null> {
  if (!isDocumentPath(rel)) return null
  const real = await placeOf(root, rel)
  if (!real) return null
  try {
    // Not through a link put there since (the last name is opened as it is).
    const handle = await openItself(real)
    try {
      const stat = await handle.stat()
      // A hard link is another name of some other file (made there by anything on this PC): not read either.
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > DOCUMENT_MAX_BYTES) return null
      // A folder on the way swapped for a link between the check and the open: the file opened is not the one at the
      // path asked (its real path checked again, and the same file there), or nothing is read.
      if (await placeOf(root, rel) !== real) return null
      const there = await fsp.stat(real, { bigint: true }).catch(() => null)
      if (!there || !sameFile(there, await handle.stat({ bigint: true }))) return null
      const bytes = Buffer.alloc(stat.size)
      const { bytesRead } = await handle.read(bytes, 0, stat.size, 0)
      const read = bytes.subarray(0, bytesRead)
      return { real, bytes: read, text: read.toString('utf8'), mode: stat.mode }
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

/** The files the door lists for the record (as this plugin, now), or null. */
export function listedFiles(answer: PluginBridgeAnswer): string[] | null {
  if (!answer.ok) return null
  const files = (answer.data as { files?: unknown } | null)?.files
  if (!Array.isArray(files)) return null
  return files.flatMap(f => (f && typeof (f as { path?: unknown }).path === 'string' ? [(f as { path: string }).path] : []))
}

export function createPluginDocuments(deps: PluginDocumentsDeps) {
  return {
    async read(companyId: string, plugin: PluginPackageRef, args: BridgeDocumentsReadArgs): Promise<PluginBridgeAnswer> {
      if (!isDocumentPath(args.path)) return notRead()
      const files = listedFiles(await deps.door(companyId, plugin, 'records.made_files', { recordId: args.recordId }))
      if (!files || !files.includes(args.path)) return notRead()
      const root = await deps.rootOf(companyId)
      if (!root) return notRead()
      await deps.tidy(root, args.path)
      const doc = await readPersonalDocument(root, args.path)
      if (!doc) return notRead()
      const content = doc.text
      const answer: DocumentAnswer = { path: args.path, version: documentVersion(content), paragraphs: paragraphsOf(content) }
      return { ok: true, data: answer }
    },
  }
}
