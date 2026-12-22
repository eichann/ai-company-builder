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
import { constants as fsc, promises as fsp } from 'node:fs'
import path from 'node:path'
import { isPersonalPath } from '../../../../shared/core/records'
import type { PluginPackageRef } from '../../../shared/plugin-bridge'
import { BRIDGE_ERROR, type BridgeDocumentsReadArgs, type PluginBridgeAnswer } from '../../../shared/plugin-bridge-ops'

export const DOCUMENT_MAX_BYTES = 1024 * 1024
const TEXT_KINDS = ['.md', '.markdown', '.txt', '.html', '.htm']
const NOT_READ_TEXT = 'この文書は、いまは読めません。'

export interface DocumentParagraph { id: string; text: string }
export interface DocumentAnswer { path: string; version: string; paragraphs: DocumentParagraph[] }

export interface PluginDocumentsDeps {
  /** The server's door, asked as the plugin (bridge-ipc.ts `relay`). */
  door: (companyId: string, plugin: PluginPackageRef, op: string, args: Record<string, unknown>) => Promise<PluginBridgeAnswer>
  /** This company's folder on this PC (its checkout), or null when the app has none open for it. */
  rootOf: (companyId: string) => string | null
}

const notRead = (): PluginBridgeAnswer => ({ ok: false, error: { code: BRIDGE_ERROR.notAvailable, message: NOT_READ_TEXT } })
const hash = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

/**
 * Paragraphs: the text between blank lines, trimmed of the line ends around it; empty ones dropped. An id comes from the
 * paragraph's content (so a changed one gets another); the same paragraph again gets its count after it, so ids are unique.
 */
export function paragraphsOf(text: string): DocumentParagraph[] {
  const seen = new Map<string, number>()
  return text.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n+/).map(p => p.replace(/^\n+|\s+$/g, '')).filter(p => p.trim() !== '')
    .map(p => {
      const base = hash(p).slice(0, 16)
      const n = (seen.get(base) ?? 0) + 1
      seen.set(base, n)
      return { id: n === 1 ? base : `${base}-${n}`, text: p }
    })
}

/** The files the door lists for the record (as this plugin, now), or null. */
function listed(answer: PluginBridgeAnswer): string[] | null {
  if (!answer.ok) return null
  const files = (answer.data as { files?: unknown } | null)?.files
  if (!Array.isArray(files)) return null
  return files.flatMap(f => (f && typeof (f as { path?: unknown }).path === 'string' ? [(f as { path: string }).path] : []))
}

export function createPluginDocuments(deps: PluginDocumentsDeps) {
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

  return {
    async read(companyId: string, plugin: PluginPackageRef, args: BridgeDocumentsReadArgs): Promise<PluginBridgeAnswer> {
      if (!isPersonalPath(args.path) || !TEXT_KINDS.includes(path.posix.extname(args.path).toLowerCase())) return notRead()
      const files = listed(await deps.door(companyId, plugin, 'records.made_files', { recordId: args.recordId }))
      if (!files || !files.includes(args.path)) return notRead()
      const root = deps.rootOf(companyId)
      if (!root) return notRead()
      const real = await placeOf(root, args.path)
      if (!real) return notRead()
      let content: string
      try {
        // Not through a link put there since (the last name is opened as it is).
        const handle = await fsp.open(real, fsc.O_RDONLY | fsc.O_NOFOLLOW)
        try {
          const stat = await handle.stat()
          // A hard link is another name of some other file (made there by anything on this PC): not read either.
          if (!stat.isFile() || stat.nlink !== 1 || stat.size > DOCUMENT_MAX_BYTES) return notRead()
          // A folder on the way swapped for a link between the check and the open: the file opened is not the one at the
          // path asked (its real path checked again, and the same file there), or nothing is read.
          if (await placeOf(root, args.path) !== real) return notRead()
          const there = await fsp.stat(real).catch(() => null)
          if (!there || there.dev !== stat.dev || there.ino !== stat.ino) return notRead()
          const bytes = Buffer.alloc(stat.size)
          const { bytesRead } = await handle.read(bytes, 0, stat.size, 0)
          content = bytes.subarray(0, bytesRead).toString('utf8')
        } finally {
          await handle.close()
        }
      } catch {
        return notRead()
      }
      const answer: DocumentAnswer = { path: args.path, version: hash(content).slice(0, 32), paragraphs: paragraphsOf(content) }
      return { ok: true, data: answer }
    },
  }
}
