// 「段落の書き換え案」 (client/shared/paragraph-proposals.ts), main's part: what each card stands for, and the member's press.
//
// The consultation's AI proposes; it never writes. `propose` checks that the file is one a plugin's step made for the record
// (the server's list, read with the member's session now), reads it the way a plugin screen's `documents.read` does, and binds
// the card's id to the file, its version, the paragraphs and their new words. Only the member's press on the card
// (`apply`, the card's id alone) changes the file, and only when, at that moment:
//   1. the file is still on the record's list and reads as before (the same version: nothing changed since the proposal);
//   2. its current bytes are kept in the backup history (`paragraph_rewrite`) — not kept, not written;
//   3. nothing but those paragraphs' text changes, all of them or none (the paragraphs are split again and compared), the file read once more right
//      before it is replaced (a write that came in between: not replaced), then replaced whole (a new file, renamed over it).
// ［元に戻す］ (`undo`) puts the bytes back the same way, only while the file is exactly what the rewrite left.
// One press per file at a time; a card is used once, by the member it was made for. The cards live in memory: after a
// restart a press answers 'gone'. The replace never loses a save that comes in meanwhile (`replace`), and what it could not
// take away beside the file (Windows, while another app holds it) goes at the next look at that file (`tidy`).
// Nothing of a file's content is logged.

import { createHash, randomUUID } from 'node:crypto'
import { constants as fsc, promises as fsp } from 'node:fs'
import path from 'node:path'
import { documentVersion, isDocumentPath, paragraphSpans, readPersonalDocument, type PersonalDocument } from './documents'
import { keepGivenVersion } from '../backups/keep-current'
import type { PathGuard } from '../ports'
import type { IpcRegistrar } from '../../ipc/registrar'
import { logErrorKind, logWarn } from '../../app-log'
import { tempSaveFileName } from '../../../shared/temp-save-file'
import { oneParagraph, PARAGRAPH_BEFORE_MAX, PARAGRAPH_CARD_MAX, PARAGRAPH_CHANGES_MAX, type ParagraphProposalCardRef, type ParagraphRewriteOutcome } from '../../../shared/paragraph-proposals'

export interface ParagraphRewritesDeps {
  /** The files a plugin's step made for the record, for the signed-in member now (their session); null: not read. */
  madeFiles: (companyId: string, recordId: string) => Promise<string[] | null>
  /** This company's folder on this PC, or null. */
  rootOf: (companyId: string) => Promise<string | null>
  paths: PathGuard
  /** The signed-in member (a card is pressed only by the member it was made for); null: none. */
  memberId: () => string | null
  /** Tests only: the moment the file has been moved aside and checked, before the new one is put in its place. */
  onMovedAside?: () => void
  newId?: () => string
  now?: () => Date
}

export interface ParagraphProposalInput {
  conversationId: string | null
  recordId: string
  path: string
  version: string
  /** Every paragraph of the file to change, each once. */
  changes: Array<{ paragraphId: string; text: string }>
}

export type ProposeResult =
  | { ok: true; card: ParagraphProposalCardRef }
  | { ok: false; code: 'NOT_MADE' | 'NOT_READ' | 'CHANGED' | 'CANNOT' | 'TOO_MANY' }
  /** One of the changes is refused (`paragraphId`: which): nothing is proposed. */
  | { ok: false; code: 'NO_PARAGRAPH' | 'NOT_ONE_PARAGRAPH' | 'SAME' | 'TOO_LONG' | 'TWICE'; paragraphId: string }

interface Held {
  companyId: string
  memberId: string
  recordId: string
  path: string
  version: string
  changes: Array<{ paragraphId: string; before: string; after: string }>
  state: 'proposed' | 'busy' | 'applied' | 'undone'
  /** After the press: what the rewrite left (its version) and the bytes it replaced. */
  done?: { version: string; previous: Buffer }
}

/** Cards held at most (the oldest forgotten first: its press then answers 'gone'). */
const KEEP_CARDS = 200
/** Presses whose bytes before are held for ［元に戻す］ (each up to 1 MB). */
const KEEP_UNDO = 20

/**
 * The two files a replace puts beside the document for a moment: the new text, and the document itself moved aside. Named as
 * the app's temporary save files (client/shared/temp-save-file.ts), so sync never shares one that was left.
 */
const besideName = (document: string, kind: 'new' | 'old', id: string): string => tempSaveFileName(document, `${kind}-${id}`)
/** Which of the two `name` is, for this document; null: neither. */
function besideKind(document: string, name: string): 'new' | 'old' | null {
  const of = (kind: 'new' | 'old') => {
    const start = besideName(document, kind, '').normalize('NFC')
    const at = name.normalize('NFC')
    return at.startsWith(start) && /^[\w-]+$/.test(at.slice(start.length))
  }
  return of('new') ? 'new' : of('old') ? 'old' : null
}

/** The text can be rewritten in place: line feeds only (another line end would be changed by the split's reading). */
const rewritable = (doc: PersonalDocument): boolean => !doc.text.includes('\r') && Buffer.from(doc.text, 'utf8').equals(doc.bytes)

const contentOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
/** The waits between tries to take a file away that the PC is busy with (a virus check just after it was written). */
const TAKE_WAITS_MS = [50, 100, 200, 400]

const isTaken = (error: unknown): boolean => (error as NodeJS.ErrnoException | null)?.code === 'EEXIST'
const isPlainFile = (file: string): Promise<boolean> => fsp.lstat(file).then(s => s.isFile(), () => false)

export function createParagraphRewrites(deps: ParagraphRewritesDeps) {
  const newId = deps.newId ?? randomUUID
  const now = deps.now ?? (() => new Date())
  const held = new Map<string, Held>()
  /** One press per file at a time (its real place). */
  const busyFiles = new Set<string>()
  /** What a replace under way has beside its document (`tidy` leaves these alone). */
  const inUse = new Set<string>()
  /** Of a file moved aside and still there: the contents (hashes) that are in the backup history, so none is kept there twice. */
  const inHistory = new Map<string, Set<string>>()
  const remember = (aside: string, bytes: Buffer): void => { inHistory.set(aside, (inHistory.get(aside) ?? new Set()).add(contentOf(bytes))) }
  /** The looks under way, one per document: two reads at once never keep the same leftover twice. */
  const tidying = new Map<string, Promise<void>>()

  async function listed(companyId: string, recordId: string, rel: string): Promise<boolean> {
    const files = await deps.madeFiles(companyId, recordId).catch(() => null)
    return !!files && files.includes(rel)
  }

  /** The folder the file is in is still that very folder (no link put on the way since the read). */
  async function sameFolder(root: string, real: string): Promise<boolean> {
    const realRoot = await fsp.realpath(root).catch(() => null)
    const dir = await fsp.realpath(path.dirname(real)).catch(() => null)
    return !!realRoot && dir === path.dirname(real) && real.startsWith(realRoot + path.sep)
  }

  /**
   * Replace the file's bytes with `bytes`, only while it holds `expected`, never losing a save that comes in meanwhile:
   * the file is first moved aside (one step), checked there, and the new one put in its place only where no file is
   * (a hard link, which refuses an existing name). A save in between stays: the moved file is put back, or a newer save at
   * the name stays and ours is dropped (whatever was moved aside is kept in the backup history first). False: not replaced.
   * `expected` is in the backup history already (both presses keep it first).
   */
  async function replace(root: string, real: string, expected: Buffer, bytes: Buffer, mode: number): Promise<boolean> {
    const dir = path.dirname(real)
    const tmp = path.join(dir, besideName(path.basename(real), 'new', newId()))
    const aside = path.join(dir, besideName(path.basename(real), 'old', newId()))
    if (!(await sameFolder(root, real))) return false
    inUse.add(tmp).add(aside)
    try {
      return await swap(root, real, tmp, aside, expected, bytes, mode)
    } finally {
      inUse.delete(tmp)
      inUse.delete(aside)
    }
  }

  async function swap(root: string, real: string, tmp: string, aside: string, expected: Buffer, bytes: Buffer, mode: number): Promise<boolean> {
    const handle = await fsp.open(tmp, fsc.O_WRONLY | fsc.O_CREAT | fsc.O_EXCL | fsc.O_NOFOLLOW, mode & 0o777)
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
    try {
      if (!(await sameFolder(root, real))) return false
      await fsp.rename(real, aside)
      const moved = await fsp.readFile(aside).catch(() => null)
      if (!moved || !moved.equals(expected)) {
        // Saved since the check: put back as it is; a newer save already at the name stays, the moved one kept first.
        const back = await putBack(aside, real)
        await dropAside(root, real, aside, back ? moved : null)
        return false
      }
      remember(aside, moved)
      deps.onMovedAside?.()
      try {
        await fsp.link(tmp, real)
      } catch (error) {
        // A file at the name again (a save right now): it stays. Any other reason: the document goes back to its name.
        if (!isTaken(error)) {
          await putBack(aside, real)
          await dropAside(root, real, aside)
          throw error
        }
        await dropAside(root, real, aside)
        return false
      }
      await dropAside(root, real, aside)
      return true
    } finally {
      await takeNew(tmp)
    }
  }

  /** The document back at its name, never over a file there; false: it is not back (another is there, or it cannot be made). The one aside stays (`dropAside`). */
  async function putBack(aside: string, real: string): Promise<boolean> {
    try { await fsp.link(aside, real); return true } catch (error) { if (isTaken(error)) return false }
    // A disk without hard links.
    try { await fsp.copyFile(aside, real, fsc.COPYFILE_EXCL); return true } catch { return false }
  }

  /** Away with a file beside the document, if the PC lets it go now (Windows does not while another app holds it): else `tidy` does. */
  async function take(beside: string, waits: readonly number[] = []): Promise<void> {
    for (let i = 0; ; i++) {
      try {
        await fsp.rm(beside, { force: true })
        inHistory.delete(beside)
        return
      } catch (error) {
        if (i >= waits.length) return logWarn('documents', 'a file beside a document is left for the next look', { error: logErrorKind(error) })
      }
      await new Promise(done => setTimeout(done, waits[i]))
    }
  }
  /** The new text's own name, tried a few times: while it is there the document has two names and is not read at all. */
  function takeNew(tmp: string): Promise<void> { return take(tmp, TAKE_WAITS_MS) }

  /**
   * The file moved aside goes only while the document is at its name and once nothing of it is lost: an editor that had it
   * open may have written to it after the look (it is the same file); what is neither the document's own words
   * (`atItsName`) nor in the backup history already is kept there first. When that fails, or it cannot be read, it stays.
   */
  async function dropAside(root: string, real: string, aside: string, atItsName: Buffer | null = null): Promise<void> {
    if (!(await isPlainFile(real)) || !(await isPlainFile(aside))) return
    // Read again after each keep: the editor may have written once more meanwhile.
    for (let look = 0; look < 5; look++) {
      const last = await fsp.readFile(aside).catch(() => null)
      if (!last) return
      if (atItsName?.equals(last) || inHistory.get(aside)?.has(contentOf(last))) return take(aside)
      if (!(await keep(root, real, last))) return
      remember(aside, last)
    }
  }

  /**
   * What earlier presses left beside this document, taken away before it is read again. A document that is not at its name (the
   * app ended halfway) is never here: the file beside it is then the only one that holds it, and stays.
   */
  function tidy(root: string, rel: string): Promise<void> {
    const key = `${root}\0${rel}`
    const running = tidying.get(key) ?? tidyBeside(root, rel)
      .catch(error => logWarn('documents', 'the files beside a document were not looked at', { error: logErrorKind(error) }))
      .finally(() => tidying.delete(key))
    tidying.set(key, running)
    return running
  }

  async function tidyBeside(root: string, rel: string): Promise<void> {
    if (!isDocumentPath(rel)) return
    const realRoot = await fsp.realpath(root).catch(() => null)
    if (!realRoot) return
    const asked = path.join(realRoot, ...rel.split('/'))
    const real = await fsp.realpath(asked).catch(() => null)
    // Only beside the document itself, reached through no link (as it is read).
    if (!real || real.normalize('NFC') !== asked.normalize('NFC') || !(await isPlainFile(real))) return
    const dir = path.dirname(real)
    for (const name of await fsp.readdir(dir).catch(() => [])) {
      const kind = besideKind(path.basename(real), name)
      const beside = path.join(dir, name)
      if (kind === null || inUse.has(beside)) continue
      if (kind === 'old') await dropAside(root, real, beside, await fsp.readFile(real))
      else if (await isPlainFile(beside)) await takeNew(beside)
    }
  }

  async function keep(root: string, real: string, bytes: Buffer): Promise<boolean> {
    // Both spelled as the member opened the folder: the path check knows that name, not the real place of a folder
    // reached through a link (or by Windows' short name of it).
    const realRoot = await fsp.realpath(root).catch(() => null)
    if (!realRoot) return false
    const file = path.join(root, path.relative(realRoot, real))
    const kept = await keepGivenVersion(deps.paths, root, file, bytes, 'paragraph_rewrite', now())
    return kept.success && typeof kept.backupPath === 'string'
  }

  /** One press on a card: the card's own state and its file held for its length. */
  async function press(companyId: string, id: string, from: Held['state'], run: (h: Held, root: string) => Promise<ParagraphRewriteOutcome>): Promise<ParagraphRewriteOutcome> {
    // Read first: nothing waits between the look at the card's state and holding it.
    const root = await deps.rootOf(companyId)
    const h = held.get(id)
    if (!h || h.companyId !== companyId || h.memberId !== deps.memberId()) return { kind: 'gone' }
    if (h.state !== from) return h.state === 'busy' ? { kind: 'already' } : { kind: from === 'proposed' ? 'already' : 'gone' }
    if (!root) return { kind: 'gone' }
    const key = `${root}\0${h.path}`
    if (busyFiles.has(key)) return { kind: 'already' }
    busyFiles.add(key)
    h.state = 'busy'
    try {
      await tidy(root, h.path)
      const out = await run(h, root)
      if (out.kind === 'done') h.state = 'applied'
      else if (out.kind === 'undone') h.state = 'undone'
      else h.state = from
      return out
    } catch (error) {
      h.state = from
      logWarn('documents', 'rewriting a paragraph failed', { error: logErrorKind(error) })
      return { kind: 'failed' }
    } finally {
      busyFiles.delete(key)
    }
  }

  return {
    tidy,

    /**
     * What the AI reads first: the files a step made for the record, or one of them as the screen's `documents.read` answers
     * (its version and its paragraphs with their ids). Null: none to read.
     */
    async read(companyId: string, recordId: string, rel?: string): Promise<{ files: string[] } | { path: string; version: string; paragraphs: Array<{ id: string; text: string }> } | null> {
      const files = await deps.madeFiles(companyId, recordId).catch(() => null)
      if (!files) return null
      if (rel === undefined) return { files }
      if (!files.includes(rel)) return null
      const root = await deps.rootOf(companyId)
      if (root) await tidy(root, rel)
      const doc = root ? await readPersonalDocument(root, rel) : null
      if (!doc) return null
      return { path: rel, version: documentVersion(doc.text), paragraphs: paragraphSpans(doc.text.replace(/\r\n?/g, '\n')).map(({ id, text }) => ({ id, text })) }
    },

    /** The AI's proposal, checked and bound to a new card (nothing is written). */
    async propose(companyId: string, input: ParagraphProposalInput): Promise<ProposeResult> {
      if (input.changes.length === 0 || input.changes.length > PARAGRAPH_CHANGES_MAX) return { ok: false, code: 'TOO_MANY' }
      const asked = new Map<string, string>()
      for (const { paragraphId, text } of input.changes) {
        const after = oneParagraph(text)
        if (after === null) return { ok: false, code: 'NOT_ONE_PARAGRAPH', paragraphId }
        if (asked.has(paragraphId)) return { ok: false, code: 'TWICE', paragraphId }
        asked.set(paragraphId, after)
      }
      const memberId = deps.memberId()
      if (!memberId) return { ok: false, code: 'NOT_MADE' }
      if (!(await listed(companyId, input.recordId, input.path))) return { ok: false, code: 'NOT_MADE' }
      const root = await deps.rootOf(companyId)
      const doc = root ? await readPersonalDocument(root, input.path) : null
      if (!doc) return { ok: false, code: 'NOT_READ' }
      if (documentVersion(doc.text) !== input.version) return { ok: false, code: 'CHANGED' }
      if (!rewritable(doc)) return { ok: false, code: 'CANNOT' }
      // In the file's order, as the member reads them.
      const changes: Held['changes'] = []
      for (const p of paragraphSpans(doc.text)) {
        const after = asked.get(p.id)
        if (after === undefined) continue
        if (p.text.length > PARAGRAPH_BEFORE_MAX) return { ok: false, code: 'TOO_LONG', paragraphId: p.id }
        if (p.text === after) return { ok: false, code: 'SAME', paragraphId: p.id }
        changes.push({ paragraphId: p.id, before: p.text, after })
        asked.delete(p.id)
      }
      for (const paragraphId of asked.keys()) return { ok: false, code: 'NO_PARAGRAPH', paragraphId }
      if (changes.reduce((n, c) => n + c.before.length + c.after.length, 0) > PARAGRAPH_CARD_MAX) return { ok: false, code: 'TOO_MANY' }
      const card: ParagraphProposalCardRef = {
        id: newId(), companyId, conversationId: input.conversationId, fileName: path.posix.basename(input.path),
        changes: changes.map(({ before, after }) => ({ before, after })), at: now().toISOString(),
      }
      held.set(card.id, { companyId, memberId, recordId: input.recordId, path: input.path, version: input.version, changes, state: 'proposed' })
      while (held.size > KEEP_CARDS) held.delete(held.keys().next().value as string)
      return { ok: true, card }
    },

    /** The card's press (every paragraph of the card, or none): the card's id only. */
    apply(companyId: string, id: string): Promise<ParagraphRewriteOutcome> {
      return press(companyId, id, 'proposed', async (h, root) => {
        if (!(await listed(companyId, h.recordId, h.path))) return { kind: 'gone' }
        const doc = await readPersonalDocument(root, h.path)
        if (!doc) return { kind: 'gone' }
        if (documentVersion(doc.text) !== h.version) return { kind: 'changed' }
        if (!rewritable(doc)) return { kind: 'cannot' }
        const spans = paragraphSpans(doc.text)
        const changes = new Map(h.changes.map(c => [c.paragraphId, c]))
        const at = spans.filter(p => changes.has(p.id))
        if (at.length !== changes.size || at.some(p => p.text !== changes.get(p.id)!.before)) return { kind: 'changed' }
        let text = ''
        let from = 0
        for (const p of at) {
          text += doc.text.slice(from, p.start) + changes.get(p.id)!.after
          from = p.end
        }
        text += doc.text.slice(from)
        // Exactly those paragraphs changed: the others the same, in the same order, and each is one paragraph of its new words.
        const after = paragraphSpans(text)
        if (after.length !== spans.length || after.some((p, i) => p.text !== (changes.get(spans[i].id)?.after ?? spans[i].text))) return { kind: 'cannot' }
        if (!(await keep(root, doc.real, doc.bytes))) return { kind: 'not-kept' }
        const bytes = Buffer.from(text, 'utf8')
        if (!(await replace(root, doc.real, doc.bytes, bytes, doc.mode))) return { kind: 'changed' }
        h.done = { version: documentVersion(text), previous: doc.bytes }
        // The bytes held for ［元に戻す］: the newest few presses only (each up to 1 MB); an older one is then undone from the history.
        const applied = [...held.entries()].filter(([, x]) => x.done)
        for (const [, x] of applied.slice(0, Math.max(0, applied.length - KEEP_UNDO))) delete x.done
        return { kind: 'done' }
      })
    },

    /** ［元に戻す］: only while the file is what the rewrite left. */
    undo(companyId: string, id: string): Promise<ParagraphRewriteOutcome> {
      return press(companyId, id, 'applied', async (h, root) => {
        const done = h.done
        // Still the member's to change (on the record's list now, read with their session).
        if (!(await listed(companyId, h.recordId, h.path))) return { kind: 'gone' }
        const doc = await readPersonalDocument(root, h.path)
        if (!doc || !done) return { kind: 'gone' }
        if (documentVersion(doc.text) !== done.version || !rewritable(doc)) return { kind: 'changed' }
        if (!(await keep(root, doc.real, doc.bytes))) return { kind: 'not-kept' }
        if (!(await replace(root, doc.real, doc.bytes, done.previous, doc.mode))) return { kind: 'changed' }
        return { kind: 'undone' }
      })
    },
  }
}

export type ParagraphRewrites = ReturnType<typeof createParagraphRewrites>

const CARD_ID = /^[A-Za-z0-9_-]{1,200}$/

/** The card's two presses (the renderer sends the card's id; nothing else of the card is trusted). */
export function registerParagraphRewritesIpc(ipc: IpcRegistrar, rewrites: Pick<ParagraphRewrites, 'apply' | 'undo'>): void {
  ipc.handle('documents:rewriteParagraph', async (_event, companyId, cardId): Promise<ParagraphRewriteOutcome> =>
    (typeof companyId === 'string' && typeof cardId === 'string' && CARD_ID.test(cardId) ? rewrites.apply(companyId, cardId) : { kind: 'gone' }))
  ipc.handle('documents:undoParagraph', async (_event, companyId, cardId): Promise<ParagraphRewriteOutcome> =>
    (typeof companyId === 'string' && typeof cardId === 'string' && CARD_ID.test(cardId) ? rewrites.undo(companyId, cardId) : { kind: 'gone' }))
}
