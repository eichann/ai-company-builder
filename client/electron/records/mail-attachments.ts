/**
 * A PDF the member's AI attaches to a mail draft (outbound-mail.md "Attachments"): the file a
 * company Skill wrote on this PC, usually under `<department>/.personal/提案書/…` (never synced, so
 * the server cannot read it). Main reads it here, never the AI process: the path must resolve —
 * symbolic links followed — inside the consultation's company folder, name a `.pdf`, hold at most
 * 10 MB and start like a PDF. The bytes then go to the server with the turn's record token; the
 * draft is still not sent (the person opens each file on the card and sends).
 *
 * An HTML document named instead (`mailAttachmentReader`) is attached as its PDF, made at that moment
 * (features/doc-frames/pdf.ts): never an older one, and no file is left in the company folder.
 */
import { createHash } from 'crypto'
import fs from 'fs'
import path from 'path'
import { ATTACHMENT_LIMITS, looksLikePdf, sanitizeAttachmentName } from '../../../shared/core/mail'
import { isHtmlDocumentName } from '../../shared/doc-frame'

export interface MailAttachmentFile {
  /** The file name the mail carries (the path's last segment). */
  name: string
  bytes: Uint8Array
  /** Lower-case hex sha256 of the bytes. */
  sha256: string
}

/** The document a PDF was made from: its place on this PC, and the files its page used (features/doc-frames/pdf.ts). */
export interface MadeFrom { file: string; parts: Readonly<Record<string, string>> }

export type MailAttachmentRead = MailAttachmentFile | { error: string }

const inside = (root: string, target: string) => {
  const rel = path.relative(root, target)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

const sha256Of = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

const TOO_LARGE = 'ファイルが大きすぎます（10 MB まで）。'

/** Where `input` (relative to the company folder) is: by name and by real location inside it, or why it cannot be attached. */
function placeOf(input: unknown, companyRoot: string): { abs: string; real: string } | { error: string } {
  if (typeof input !== 'string' || input.trim() === '' || input.includes('\0') || input.trim().startsWith('~')) return { error: 'ファイルの場所が正しくありません。' }
  const root = path.resolve(companyRoot)
  const abs = path.resolve(root, input.trim())
  if (!inside(root, abs)) return { error: '会社フォルダの中のファイルだけを付けられます。' }
  if (path.relative(root, abs).split(path.sep).some(s => s === '.git')) return { error: 'このファイルは付けられません。' }
  let real: string
  let realRoot: string
  try {
    realRoot = fs.realpathSync(root)
    real = fs.realpathSync(abs)
  } catch {
    return { error: 'ファイルが見つかりません。' }
  }
  // A link pointing out of the company folder is not followed out.
  if (!inside(realRoot, real)) return { error: '会社フォルダの外を指すファイル（リンク）は付けられません。' }
  return { abs, real }
}

/** The file at `input` (relative to the company folder), read once and checked, or why it cannot be attached. */
export function readMailAttachment(input: unknown, companyRoot: string): MailAttachmentRead {
  const place = placeOf(input, companyRoot)
  if ('error' in place) return place
  const { abs, real } = place
  const name = sanitizeAttachmentName(path.basename(abs))
  if (!name) return { error: '付けられるのは PDF のファイルだけです（名前が「.pdf」で終わるもの）。' }
  let stat: fs.Stats
  try { stat = fs.statSync(real) } catch { return { error: 'ファイルが見つかりません。' } }
  if (!stat.isFile()) return { error: 'ファイルではありません。' }
  if (stat.size === 0) return { error: 'ファイルが空です。' }
  if (stat.size > ATTACHMENT_LIMITS.totalBytes) return { error: TOO_LARGE }
  let bytes: Uint8Array
  try { bytes = new Uint8Array(fs.readFileSync(real)) } catch { return { error: 'ファイルを読めませんでした。' } }
  // Read once: what was checked is what is sent (the file may have grown since the stat).
  if (bytes.byteLength > ATTACHMENT_LIMITS.totalBytes) return { error: TOO_LARGE }
  if (!looksLikePdf(bytes)) return { error: '中身が PDF ではありません。付けられるのは PDF のファイルだけです。' }
  return { name, bytes, sha256: sha256Of(bytes) }
}

/** The PDF of the HTML document at an absolute path (features/doc-frames/pdf.ts), or why there is none. */
export type PdfOfDocument = (filePath: string, signal?: AbortSignal) => Promise<{ ok: true; name: string; bytes: Uint8Array; parts: MadeFrom['parts'] } | { ok: false; message: string }>

/** The PDF of the document at `file` (absolute) as a mail can carry it, with what it was made from. */
export async function attachmentOfDocument(file: string, pdfOf: PdfOfDocument, signal?: AbortSignal): Promise<MailAttachmentFile & { madeFrom: MadeFrom } | { error: string }> {
  const pdf = await pdfOf(file, signal)
  if (!pdf.ok) return { error: pdf.message }
  const name = sanitizeAttachmentName(pdf.name)
  if (!name) return { error: 'ファイルの名前が長すぎるか、使えない名前です。名前を変えてください。' }
  if (!looksLikePdf(pdf.bytes)) return { error: 'PDF にできませんでした。もう一度お試しください。' }
  if (pdf.bytes.byteLength > ATTACHMENT_LIMITS.totalBytes) return { error: `PDF にすると${TOO_LARGE}画像を小さくしてください。` }
  return { name, bytes: pdf.bytes, sha256: sha256Of(pdf.bytes), madeFrom: { file, parts: pdf.parts } }
}

/** Reads what the AI names for a draft of a consultation in `companyRoot`: a PDF as it is, an HTML document as its PDF. */
export function mailAttachmentReader(companyRoot: string, pdfOf: PdfOfDocument, signal?: AbortSignal): (input: unknown) => Promise<MailAttachmentFile & { madeFrom?: MadeFrom } | { error: string }> {
  return async input => {
    if (typeof input !== 'string' || !isHtmlDocumentName(input.trim())) return readMailAttachment(input, companyRoot)
    // This consultation's own company folder, before the document is opened at all.
    const place = placeOf(input, companyRoot)
    if ('error' in place) return place
    return attachmentOfDocument(place.abs, pdfOf, signal)
  }
}
