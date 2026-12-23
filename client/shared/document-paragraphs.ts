// A document's paragraphs and version, as a plugin screen's `documents.read` answers them (係 C3): one rule for the app
// (client/electron/features/plugins/documents.ts, which reads the file on this PC) and the plugin kit's practice company.
// Pure: the hash (SHA-256 in hex, as main and the kit both make it) is handed in.

import type { BridgeConsultOpenArgs, BridgeUiOpenInApp, PluginBridgeAnswer } from './plugin-bridge-ops'

/** The most a made document may weigh to be read (bytes). */
export const DOCUMENT_MAX_BYTES = 1024 * 1024
/** The kinds of file read as text (html as text, never shown). */
export const DOCUMENT_TEXT_KINDS = ['.md', '.markdown', '.txt', '.html', '.htm']
/** Every refusal of `documents.read`, one answer: the screen learns neither a name nor whether a file is there. */
export const DOCUMENT_NOT_READ_TEXT = 'この文書は、いまは読めません。'

/** SHA-256 of a text (UTF-8) in lower-case hex. */
export type Sha256Hex = (text: string) => string

export interface DocumentParagraph { id: string; text: string }
export interface DocumentAnswer { path: string; version: string; paragraphs: DocumentParagraph[] }

/** A document's version: a hash of its whole content (a screen and a rewrite compare it). */
export const documentVersionWith = (hash: Sha256Hex, text: string): string => hash(text).slice(0, 32)

/** A paragraph and where its text lies in the (line-feed) text it came from: `text === source.slice(start, end)`. */
export interface ParagraphSpan extends DocumentParagraph { start: number; end: number }

/** A blank line (and any more after it): what separates paragraphs. */
const BETWEEN = /\n[ \t]*\n+/g

/**
 * The paragraphs of a text whose line ends are line feeds, with where each lies (the one split `paragraphsWith` answers with).
 * Paragraphs: the text between blank lines, trimmed of the line ends around it; empty ones dropped. An id comes from the
 * paragraph's content (so a changed one gets another); the same paragraph again gets its count after it, so ids are unique.
 */
export function paragraphSpansWith(hash: Sha256Hex, text: string): ParagraphSpan[] {
  const seen = new Map<string, number>()
  const out: ParagraphSpan[] = []
  let from = 0
  const pieces: Array<[number, number]> = []
  for (const m of text.matchAll(BETWEEN)) { pieces.push([from, m.index]); from = m.index + m[0].length }
  pieces.push([from, text.length])
  for (const [a, b] of pieces) {
    const piece = text.slice(a, b)
    const lead = /^\n*/.exec(piece)![0].length
    const p = piece.replace(/^\n+|\s+$/g, '')
    if (p.trim() === '') continue
    const base = hash(p).slice(0, 16)
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    out.push({ id: n === 1 ? base : `${base}-${n}`, text: p, start: a + lead, end: a + lead + p.length })
  }
  return out
}

/** The paragraphs of any text (its line ends made line feeds first). */
export function paragraphsWith(hash: Sha256Hex, text: string): DocumentParagraph[] {
  return paragraphSpansWith(hash, text.replace(/\r\n?/g, '\n')).map(({ id, text: t }) => ({ id, text: t }))
}

/** The most of a paragraph `consult.open` quotes (longer: cut, with …). */
export const CONSULT_QUOTE_MAX = 2000
const DOCUMENT_CHANGED: PluginBridgeAnswer = { ok: false, error: { code: 'DOCUMENT_CHANGED', message: '文書が変わりました。読み直してから、もう一度お試しください。' } }

/**
 * `consult.open`: the document read again (`documents.read`: every check of that read again, and its one refusal as it
 * is), the paragraph taken as it is now — only when the version is the one the screen showed — and the consultation about
 * the record opened with it quoted. The screen's words never reach the composer. The app's bridge host and the plugin
 * kit's practice company both answer with this.
 */
export async function consultOpenWith(args: BridgeConsultOpenArgs, deps: {
  call: (op: string, args: unknown) => Promise<PluginBridgeAnswer>
  open: (target: BridgeUiOpenInApp) => PluginBridgeAnswer | Promise<PluginBridgeAnswer>
}): Promise<PluginBridgeAnswer> {
  const read = await deps.call('documents.read', { recordId: args.recordId, path: args.path })
  if (!read.ok) return read
  const doc = read.data as { version?: unknown; paragraphs?: unknown } | null
  if (doc?.version !== args.version || !Array.isArray(doc.paragraphs)) return DOCUMENT_CHANGED
  const paragraph = (doc.paragraphs as Array<{ id?: unknown; text?: unknown }>).find(p => p?.id === args.paragraphId)
  if (!paragraph || typeof paragraph.text !== 'string') return DOCUMENT_CHANGED
  const text = paragraph.text.length > CONSULT_QUOTE_MAX ? `${paragraph.text.slice(0, CONSULT_QUOTE_MAX)}…` : paragraph.text
  const source = args.path.split('/').pop() ?? args.path
  return deps.open({ target: 'consultation', recordId: args.recordId, quote: { source, text } })
}
