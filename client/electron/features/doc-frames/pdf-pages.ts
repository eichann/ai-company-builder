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

/** One page as a JPEG `data:` address, and its size in pixels. */
export interface PdfPagePicture { src: string; width: number; height: number }
export type PagesOfPdf = (bytes: Uint8Array) => Promise<PdfPagePicture[] | null>

export const PDF_PAGES_LIMITS = {
  pages: 20,
  /** From being asked to the last page, the wait for another PDF included. */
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

/** Run in the viewer: puts page `index` whole in the window; its place there. */
export const showPageCode = (index: number) => `(() => {
  const view = document.querySelector('pdf-viewer').viewport_
  const page = view.documentDimensions_.pageDimensions[${index}]
  view.setZoom(Math.min(innerWidth / page.width, innerHeight / page.height))
  view.goToPage(${index})
  const { x, y, width, height } = view.getPageScreenRect(${index})
  return { x, y, width, height, right: innerWidth, bottom: innerHeight }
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
