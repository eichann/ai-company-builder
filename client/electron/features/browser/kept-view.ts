// What the send's card shows of a file the app keeps, which the person cannot open any other way: every page of a PDF
// (drawn where no program of it runs, doc-frames/pdf-pages.ts), a picture, or a text file's whole text. For the person's
// card alone, in memory: never an AI, a log or the server. Null: the person could not see all of it, and it is not sent.
import type { AttachedFile } from '../../../shared/browser-attach'
import type { PressShot } from '../../../shared/browser-line-writes'
import { KEPT_VIEW_LIMITS, keptCaution, readKeptView, type KeptView } from '../../../shared/browser-kept'
import type { PagesOfPdf } from '../doc-frames/pdf-pages'

const DRAW_MS = 20_000
const JPEG = 'data:image/jpeg;base64,'
const STARTS: Record<string, number[]> = { 'image/jpeg': [0xff, 0xd8, 0xff], 'image/png': [0x89, 0x50, 0x4e, 0x47] }

/** The text as it reads: UTF-8, else Shift_JIS (many sites' CSV); null: neither, so it cannot be shown truly. */
function textOf(bytes: Uint8Array): string | null {
  for (const encoding of ['utf-8', 'shift_jis']) {
    try {
      const text = new TextDecoder(encoding, { fatal: true }).decode(bytes)
      return text.includes('\0') ? null : text
    } catch { /* the next one */ }
  }
  return null
}

export async function keptView(type: string, bytes: Uint8Array, viewers: KeptViewers, now: () => number = Date.now): Promise<KeptView | null> {
  if (type in STARTS) {
    // The kind its name says, and one that shows: a broken one would be a blank box beside ［送る］.
    if (!STARTS[type].every((b, i) => bytes[i] === b) || !viewers.imageDecodes?.(bytes)) return null
    return readKeptView({ pages: [{ mediaType: type, base64: Buffer.from(bytes).toString('base64') }] })
  }
  if (type === 'text/plain' || type === 'text/csv') {
    const text = textOf(bytes)
    return text === null || text.length > KEPT_VIEW_LIMITS.text ? null : { text }
  }
  if (type !== 'application/pdf') return null
  // All pages or none (`PagesOfPdf`). One the drawing is not sure of may not be what the file holds: not shown.
  const drawn = await viewers.pagesOfPdf?.(bytes, now() + DRAW_MS).catch(() => null)
  if (!drawn || drawn.some(p => p.unsure || !p.src.startsWith(JPEG))) return null
  return readKeptView({ pages: drawn.map(p => ({ mediaType: 'image/jpeg', base64: p.src.slice(JPEG.length) })) })
}

/** What main draws and checks with (the shell's: no Electron here). Absent: that kind of file is not sent. */
export interface KeptViewers { pagesOfPdf?: PagesOfPdf; /** Whether the bytes are a picture Chromium can show. */ imageDecodes?: (bytes: Uint8Array) => boolean }

/** The send card's entries for the files only the app holds. */
export const pressShots = (files: readonly AttachedFile[]): PressShot[] => files.flatMap(f => {
  if (!f.kept) return []
  const caution = keptCaution(f.name, f.kept.origin)
  return [{ name: f.name, view: f.kept.view, ...(caution ? { caution } : {}) }]
})
