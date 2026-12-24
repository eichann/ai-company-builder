/**
 * The pages of a mail's PDF as pictures, for the card that sends it (owner decision 2026-12-24: read it where the send is
 * pressed). Someone else's program may have written the PDF, so the app's page never gets it: Chromium's own PDF viewer
 * draws it in a window that is never shown, on a session that reaches nothing (`createPdfPagesShell`, doc-view.ts), and
 * only the picture of each page comes out — no text, no link, no program of the PDF.
 *
 * All pages or none: a PDF too long, broken, locked or not drawn in time gives `null` (the card keeps ［開いて確かめる］),
 * never a part that looks like the whole.
 * No Electron here: the shell draws (`PagesOfPdf`). What it asks the viewer in its own words is here, checked as it comes
 * back: a viewer that changed gives none.
 */

import { inflateSync } from 'node:zlib'

/** One page as a JPEG `data:` address, and its size in pixels. `unsure`: one colour, or the same as the page before: really so, or not drawn in time. */
export interface PdfPagePicture { src: string; width: number; height: number; unsure?: true }
/** `until` (epoch ms): when the asker stops waiting (else `PDF_PAGES_LIMITS.ms` from now). */
export type PagesOfPdf = (bytes: Uint8Array, until?: number) => Promise<PdfPagePicture[] | null>

/** One packed part of a PDF is unpacked at most to this. */
const PACKED_MAX = 32 * 1024 * 1024

/**
 * Whether the PDF names an action of the viewer's own (`/Named`), or this cannot be told: one that says 「print as it opens」
 * puts the print window on the person's screen, even from a window never shown (measured, Electron 45). Read in the file
 * and in its packed objects (`/ObjStm`); packed another way, damaged or locked is not known.
 */
export function mayActByItself(bytes: Uint8Array): boolean {
  const plain = (text: string) => text.replace(/#([0-9a-f]{2})/gi, (_all, hex: string) => String.fromCharCode(parseInt(hex, 16)))
  const names = (text: string) => plain(text).includes('/Named')
  const text = Buffer.from(bytes).toString('latin1')
  if (names(text)) return true
  const parts = [...text.matchAll(/\/ObjStm/g)]
  if (parts.length !== plain(text).split('/ObjStm').length - 1) return true
  try {
    for (const packed of parts) {
      const head = /stream\r?\n/g
      head.lastIndex = packed.index
      const from = head.exec(text) ? head.lastIndex : -1
      const to = text.indexOf('endstream', from)
      // Packed once, the usual way: what is unpacked here is then what the viewer reads.
      const said = plain(text.slice(text.lastIndexOf('obj', packed.index), from))
      if ((said.match(/\/(?:\w+Decode|Fl|LZW|A85|AHx|RL|Crypt)\b/g) ?? []).join() !== '/FlateDecode' || /\/(?:DecodeParms|DP|F)\b/.test(said)) return true
      if (from < 0 || to < 0 || names(inflateSync(bytes.subarray(from, to), { maxOutputLength: PACKED_MAX }).toString('latin1'))) return true
    }
    return false
  } catch { return true }
}
export const PDF_PAGES_LIMITS = {
  pages: 20,
  /** From being asked to the last page: fetching the file and the wait for another PDF included. */
  ms: 25_000,
  /** A picture is at most this wide (the card is about half of it: sharp on a Retina screen). */
  width: 1400,
  /** Every picture of one PDF together. */
  bytes: 12 * 1024 * 1024,
} as const

/** Chromium's PDF viewer: its own page, inside the page that shows the PDF. */
export const PDF_VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/'

/** Whether a request or a move belongs to showing the PDF at `address`: that PDF, and the viewer's own files. */
export function pdfPagesAllowed(url: string, address: string | null): boolean {
  return (address !== null && url.split('#')[0] === address) || url.startsWith(PDF_VIEWER) || url.startsWith('chrome://resources/')
}

/** Run in the viewer: null while it reads; the number of pages, or 0 when it cannot show them (broken, locked, or the PDF's programs not off). */
export const PAGE_COUNT_CODE = `(() => {
  const viewer = document.querySelector('pdf-viewer')
  // Not begun, or reading: no state, or another one than these two.
  if (viewer?.loadState_ === 'failed') return 0
  const pages = viewer?.loadState_ === 'success' && viewer.viewport_.documentDimensions_?.pageDimensions
  if (!pages) return null
  return viewer.plugin_.getAttribute('javascript') === 'block' ? pages.length : 0
})()`

/** Run in the viewer: puts page `index` whole in the window; its place there, and the first page's (`first`): the window moved if that did. */
export const showPageCode = (index: number) => `(() => {
  const view = document.querySelector('pdf-viewer').viewport_
  const page = view.documentDimensions_.pageDimensions[${index}]
  view.setZoom(Math.min(innerWidth / page.width, innerHeight / page.height))
  view.goToPage(${index})
  const { x, y, width, height } = view.getPageScreenRect(${index})
  const first = view.getPageScreenRect(0)
  return { x, y, width, height, right: innerWidth, bottom: innerHeight, first: [first.x, first.y, first.width].join() }
})()`

/** The page's place as whole pixels inside the window; null when it is not wholly there. */
export function pagePlace(v: unknown): { x: number; y: number; width: number; height: number } | null {
  const o = (v ?? {}) as Record<string, unknown>
  const [x, y, w, h, right, bottom] = ['x', 'y', 'width', 'height', 'right', 'bottom'].map(k => (typeof o[k] === 'number' && Number.isFinite(o[k]) ? o[k] as number : NaN))
  if (!(x >= -1 && y >= -1 && w >= 8 && h >= 8 && x + w <= right + 1 && y + h <= bottom + 1)) return null
  const left = Math.max(0, Math.ceil(x)), top = Math.max(0, Math.ceil(y))
  return { x: left, y: top, width: Math.floor(Math.min(x + w, right)) - left, height: Math.floor(Math.min(y + h, bottom)) - top }
}

/** One colour all over: a page not drawn yet looks like this (and so does an empty one). */
export function oneColour(pixels: Uint8Array): boolean {
  const all = new Uint32Array(pixels.buffer.slice(pixels.byteOffset, pixels.byteOffset + (pixels.byteLength & ~3)))
  return all.every(p => p === all[0])
}
