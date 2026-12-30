// What the send's card shows of a file the app keeps, which the person cannot open any other way: the pages of a PDF
// (drawn where no program of it runs, doc-frames/pdf-pages.ts), a picture, or a text file's whole text. For the person's
// card alone, in memory: never an AI, a log or the server. What could not be shown is marked as such and warned of on the
// card (`keptWarnings`); the person still decides.
import { attachSizeText, type AttachedFile } from '../../../shared/browser-attach'
import type { PressShot } from '../../../shared/browser-line-writes'
import { KEPT_VIEW_LIMITS, keptWarnings, readKeptView, type KeptView } from '../../../shared/browser-kept'
import type { PagesOfPdf } from '../doc-frames/pdf-pages'

const DRAW_MS = 20_000
const JPEG = 'data:image/jpeg;base64,'
const STARTS: Record<string, number[]> = { 'image/jpeg': [0xff, 0xd8, 0xff], 'image/png': [0x89, 0x50, 0x4e, 0x47] }

/** What main draws and checks with (the shell's: no Electron here). Absent: that kind of file is not shown. */
export interface KeptViewers { pagesOfPdf?: PagesOfPdf; /** Whether the bytes are a picture Chromium can show. */ imageDecodes?: (bytes: Uint8Array) => boolean }

/** Characters that show as nothing or turn the text around: written out, so the text reads as what it holds. */
const HIDDEN = /[\p{Cf}\p{Zl}\p{Zp}\u115f\u1160\u3164\uffa0]|(?![\t\n\r])\p{Cc}/gu
const written = (text: string) => text.replace(HIDDEN, c => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`)

/** The text as it reads: UTF-8, else Shift_JIS (many sites' CSV); null: neither, so it cannot be shown truly. */
function textOf(bytes: Uint8Array): string | null {
  for (const encoding of ['utf-8', 'shift_jis']) {
    try {
      const text = new TextDecoder(encoding, { fatal: true }).decode(bytes)
      return text.includes('\0') ? null : written(text)
    } catch { /* the next one */ }
  }
  return null
}

const UNSEEN: KeptView = { unseen: true }

export async function keptView(type: string, bytes: Uint8Array, viewers: KeptViewers, now: () => number = Date.now): Promise<KeptView> {
  if (type in STARTS) {
    // The kind its name says, and one that shows: a broken one would be a blank box.
    if (!STARTS[type].every((b, i) => bytes[i] === b) || !viewers.imageDecodes?.(bytes)) return UNSEEN
    return readKeptView({ pages: [{ mediaType: type, base64: Buffer.from(bytes).toString('base64') }] }) ?? UNSEEN
  }
  if (type === 'text/plain' || type === 'text/csv') {
    const text = textOf(bytes)
    return text === null || text.length > KEPT_VIEW_LIMITS.text ? UNSEEN : { text }
  }
  if (type !== 'application/pdf') return UNSEEN
  const drawn = await viewers.pagesOfPdf?.(bytes, now() + DRAW_MS).catch(() => null)
  // One the drawing is not sure of may not be what the file holds: not shown as if it were.
  return readKeptView({ pages: (drawn ?? []).map(p => (p.unsure || !p.src.startsWith(JPEG) ? null : { mediaType: 'image/jpeg', base64: p.src.slice(JPEG.length) })) }) ?? UNSEEN
}

/** The send card's entries for the files it shows: what only the app holds, and every picture of an unreviewed run's. */
export const pressShots = (files: readonly AttachedFile[]): PressShot[] => files.flatMap(f => {
  const view = f.kept?.view ?? f.view
  if (!view) return []
  const warnings = keptWarnings(f.name, attachSizeText(f.bytes.length), view, f.kept?.origin ?? { hosts: [], elsewhere: [] })
  return [{ name: f.name, view, ...(warnings.length > 0 ? { warnings } : {}) }]
})
