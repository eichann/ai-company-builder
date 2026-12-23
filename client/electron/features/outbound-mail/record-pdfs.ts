// 「記録から作った PDF」: a mail draft's PDF of a record's document (a quote). The server fills the page from the record as
// it is now (`ask` on the draft's attachments); this app only prints it. Opening the card asks again and puts a new PDF in the old
// one's place when the document is another one; the server checks once more at the send, so a PDF not renewed here is
// refused there, never sent.
import type { OutboundMailView } from '../../../../shared/types/outbound-mail'
import type { OutboundMailResult } from '../../../shared/outbound-mail'
import { attachmentOfPage, readRecordDocument, type PdfOfPage } from '../../records/mail-attachments'
import type { DraftFiles } from './made-pdfs'

export interface RecordPdfsDeps {
  /** The document now, asked of the server as the person; null: none, or not reached. */
  documentNow(ask: { recordId: string; plugin: string; document: string }): Promise<unknown>
  pagePdf: PdfOfPage
  files: Pick<DraftFiles, 'attach' | 'read'>
}

/** The draft as opened now, each PDF of a record's document made again when the record gives another one. */
export async function withRecordPdfsNow(given: OutboundMailView, deps: RecordPdfsDeps): Promise<OutboundMailView> {
  let draft = given
  const notRenewed = new Set<string>()
  for (const { sha256, record, bytesDeleted } of given.attachments ?? []) {
    if (!record || bytesDeleted || draft.state !== 'draft' || draft.byMe === false) continue
    const now = readRecordDocument(await deps.documentNow({ recordId: record.id, plugin: record.plugin, document: record.document }))
    if (!now || now.record.digest === record.digest) continue
    const pdf = await attachmentOfPage(now, deps.pagePdf)
    if ('error' in pdf) { notRenewed.add(sha256); continue }
    const answer: OutboundMailResult = await deps.files.attach({ expectedVersion: draft.version, name: pdf.name, contentBase64: Buffer.from(pdf.bytes).toString('base64'), record: now.record, replaces: sha256 })
    // Changed elsewhere meanwhile (another card renewed it too): shown as it is now.
    const after = answer.success ? answer : await deps.files.read()
    if (after.success) draft = after.draft
  }
  if (notRenewed.size === 0) return draft
  return { ...draft, attachments: (draft.attachments ?? []).map(a => (a.record && notRenewed.has(a.sha256) ? { ...a, record: { ...a.record, notRenewed: true as const } } : a)) }
}
