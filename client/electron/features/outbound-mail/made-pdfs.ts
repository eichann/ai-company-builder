// 「資料から作った PDF」: a mail draft's PDFs that this app made from a document (records/mail-attachments.ts). The mail
// carries the document as it is when the person looks: opening the card (`outboundMail:get`) makes the PDF of a changed
// document again and puts it in the old one's place, in one new version of the draft; the send only looks, and is refused
// while a document differs from its PDF. A document that is gone or cannot be printed keeps the PDF already attached,
// marked `asOf` for the card, and may then be sent.
//
// A document still showing a place marked 「要確認」 is refused like a mail's own text that does (`refusal`), unless the
// person said it may go so. Only a PDF made here is known: one written elsewhere is not read.
//
// What a PDF was made from stays on this computer, in one file of the app's data (owner-only, atomic), by company and the
// PDF's sha256: never sent, never logged. Without the entry (another computer, the oldest beyond `KEPT_MAX`) a PDF is
// like any other: nothing is said of when it was made and nothing is made again.
import fs from 'fs'
import path from 'path'
import { carefulOrigin, type AttachmentOrigin } from '../../../../shared/core/mail'
import type { MailAttachmentView, MailAttachInput, OutboundMailView } from '../../../../shared/types/outbound-mail'
import { DOCUMENT_CHANGED, DOCUMENT_CHANGED_TEXT, DOCUMENT_STUCK_IN_SET_TEXT, UNFILLED_LEFT, documentUnfilledText, isAttachmentId, type OutboundMailResult } from '../../../shared/outbound-mail'
import { atomicWrite } from '../../chat-history-store'
import { attachmentOfDocument, type MadeFrom, type PdfOfDocument } from '../../records/mail-attachments'
import { safeLog, type SafeLog } from '../../app-log'

const KEPT_MAX = 300

/** `next`: the PDF made to take this one's place. */
interface Kept extends MadeFrom { company: string; sha256: string; at: string; next?: string }

export interface MadePdfsDeps {
  /** The store file (resolved on use). */
  file: () => string
  docPdf: PdfOfDocument
  /** Whether the document is still what its PDF was made from (features/doc-frames/pdf.ts). */
  unchanged: (file: string, parts: MadeFrom['parts']) => Promise<boolean>
  /** Where a document comes from, asked now (private-origin.ts). */
  originOf: (companyId: string, file: string) => Promise<AttachmentOrigin | undefined>
  now?: () => Date
  log?: Pick<SafeLog, 'warn'>
}

/** The server's side of putting a new PDF in the place of the draft's old one, and of reading the draft again. */
export interface DraftFiles {
  attach(input: MailAttachInput): Promise<OutboundMailResult>
  remove(sha256: string, expectedVersion: number): Promise<OutboundMailResult>
  read(): Promise<OutboundMailResult>
}

const isKept = (v: unknown): v is Kept => {
  const k = v as Partial<Kept> | null
  return !!k && typeof k === 'object' && typeof k.company === 'string' && isAttachmentId(k.sha256) && typeof k.file === 'string'
    && typeof k.at === 'string' && (k.unfilled === undefined || Number.isInteger(k.unfilled)) && (k.next === undefined || isAttachmentId(k.next)) && !Number.isNaN(Date.parse(k.at)) && !!k.parts && typeof k.parts === 'object' && Object.values(k.parts).every(p => typeof p === 'string')
}

export function createMadePdfs(deps: MadePdfsDeps) {
  const log = deps.log ?? safeLog
  let kept: Kept[] | null = null
  /** The PDFs whose document changed or went and could not be printed again (`asOf`). */
  const asOf = new Set<string>()
  /** The PDFs made again since the app started, for the card to say so. */
  const remadeNow = new Set<string>()
  const refreshing = new Map<string, Promise<OutboundMailView>>()

  const all = (): Kept[] => {
    if (kept) return kept
    try {
      const read = JSON.parse(fs.readFileSync(deps.file(), 'utf8')) as { made?: unknown }
      kept = Array.isArray(read.made) ? read.made.filter(isKept) : []
    } catch { kept = [] }
    return kept
  }
  const keyOf = (companyId: string, sha256: string) => `${companyId}:${sha256}`
  const find = (companyId: string, sha256: string) => all().find(k => k.company === companyId && k.sha256 === sha256)

  function note(companyId: string, sha256: string, from: MadeFrom): void {
    const entry: Kept = { company: companyId, sha256, file: from.file, parts: from.parts, ...(from.unfilled ? { unfilled: from.unfilled } : {}), at: (deps.now?.() ?? new Date()).toISOString() }
    keep([entry, ...all().filter(k => k.company !== companyId || k.sha256 !== sha256)])
  }

  function keep(entries: Kept[]): void {
    kept = entries.slice(0, KEPT_MAX)
    try { atomicWrite(deps.file(), JSON.stringify({ made: kept })) } catch { log.warn('[made-pdfs] what a PDF was made from could not be kept') }
  }

  /** The draft with what this app knows of its PDFs. */
  function mark(companyId: string, draft: OutboundMailView): OutboundMailView {
    if (!draft.attachments?.length) return draft
    return { ...draft, attachments: draft.attachments.map(a => {
      const from = find(companyId, a.sha256)
      return from ? { ...a, made: { at: from.at, ...(remadeNow.has(keyOf(companyId, a.sha256)) ? { remade: true as const } : {}), ...(asOf.has(keyOf(companyId, a.sha256)) ? { asOf: true as const } : {}), ...(from.unfilled ? { unfilled: from.unfilled } : {}) } } : a
    }) }
  }

  const holds = (draft: OutboundMailView, sha256: string) => draft.attachments?.some(a => a.sha256 === sha256) === true

  /** The next version of the draft with a PDF of the document as it is now in `old`'s place; null when there is none. */
  async function remade(companyId: string, draft: OutboundMailView, old: MailAttachmentView, from: MadeFrom, files: DraftFiles): Promise<OutboundMailResult | null> {
    const pdf = await attachmentOfDocument(from.file, deps.docPdf)
    if ('error' in pdf) return null
    // Never less careful than what the card already said of it.
    const origin = carefulOrigin(old.origin, await deps.originOf(companyId, from.file))
    note(companyId, pdf.sha256, pdf.madeFrom)
    keep(all().map(k => (k.company === companyId && k.sha256 === old.sha256 ? { ...k, next: pdf.sha256 } : k)))
    const answer = await files.attach({ expectedVersion: draft.version, name: pdf.name, contentBase64: Buffer.from(pdf.bytes).toString('base64'), ...(origin ? { origin } : {}), replaces: old.sha256 })
    if (answer.success) remadeNow.add(keyOf(companyId, pdf.sha256))
    return answer
  }

  /**
   * A server that does not know `replaces` only adds the new PDF: the old one is taken off here. While both are there
   * nothing is sent (`refusal`), and the next opening tries again.
   */
  async function withoutOld(draft: OutboundMailView, sha256: string, files: DraftFiles): Promise<OutboundMailView> {
    if (!holds(draft, sha256)) return draft
    const removed = await files.remove(sha256, draft.version)
    if (removed.success) return removed.draft
    const now = await files.read()
    return now.success ? now.draft : draft
  }

  async function refreshNow(companyId: string, given: OutboundMailView, files: DraftFiles): Promise<OutboundMailView> {
    let draft = given
    for (const { sha256 } of given.attachments ?? []) {
      // Twice: a draft changed elsewhere while a PDF was made is read again, and that version gets its own.
      for (let turn = 0; turn < 2; turn++) {
        const old = draft.state === 'draft' ? draft.attachments?.find(a => a.sha256 === sha256 && !a.bytesDeleted) : undefined
        const from = old && find(companyId, sha256)
        if (!old || !from) break
        const key = keyOf(companyId, sha256)
        if (from.next !== undefined && holds(draft, from.next)) { draft = await withoutOld(draft, sha256, files); break }
        if (await deps.unchanged(from.file, from.parts)) { asOf.delete(key); break }
        const answer = await remade(companyId, draft, old, from, files)
        if (answer?.success) { asOf.delete(key); draft = await withoutOld(answer.draft, sha256, files); break }
        asOf.add(key)
        if (!answer) break
        const now = await files.read()
        if (now.success) draft = now.draft
        if (answer.code !== 'VERSION_CONFLICT') break
      }
    }
    return draft
  }

  return {
    note,
    mark,
    /** The draft as opened now: a changed document's PDF made again and swapped in. Two openings at once are one. */
    async refresh(companyId: string, draft: OutboundMailView, files: DraftFiles): Promise<OutboundMailView> {
      if (draft.byMe === false || !draft.attachments?.some(a => find(companyId, a.sha256))) return draft
      const key = `${companyId}:${draft.id}`
      const running = refreshing.get(key) ?? refreshNow(companyId, draft, files).finally(() => refreshing.delete(key))
      refreshing.set(key, running)
      return running
    },
    /**
     * Why these PDFs may not be sent now, or null — asked by every send of them (a mail's own, a set's one press):
     * - its document is no longer what a PDF says, or the PDF made to take its place is there beside it. `asOfShown`: those
     *   the card said are as of their time, which may go; absent, the caller has no way to say so (a set).
     * - it still shows a place marked 「要確認」, unless the person said it may (`leaveUnfilled`).
     */
    async refusal(companyId: string, shown: readonly string[], said: { asOfShown?: readonly string[]; leaveUnfilled?: boolean } = {}): Promise<{ code: string; error: string } | null> {
      for (const sha256 of shown) {
        const from = find(companyId, sha256)
        if (!from) continue
        const beside = from.next !== undefined && shown.includes(from.next)
        if (!beside && (said.asOfShown?.includes(sha256) || await deps.unchanged(from.file, from.parts))) continue
        // Known not to be made again: reading the set once more changes nothing, so the way on is named.
        const stuck = said.asOfShown === undefined && asOf.has(keyOf(companyId, sha256))
        return { code: DOCUMENT_CHANGED, error: stuck ? DOCUMENT_STUCK_IN_SET_TEXT : DOCUMENT_CHANGED_TEXT }
      }
      const left = said.leaveUnfilled ? undefined : shown.map(sha256 => find(companyId, sha256)).find(k => k?.unfilled)
      return left ? { code: UNFILLED_LEFT, error: documentUnfilledText(path.basename(left.file).replace(/\.html?$/i, '.pdf')) } : null
    },
  }
}

export type MadePdfs = ReturnType<typeof createMadePdfs>
