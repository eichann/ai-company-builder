/**
 * 「この資料を PDF に」: an HTML document of a company folder as the bytes of a PDF, made on this computer
 * by Chromium's own printing. The document runs as it does in the viewer — the same grant, session and
 * CSP (`protocol.ts`, `doc-view.ts`): no network, no file outside its folder, nothing of the app — in a
 * window that is never shown. Nothing is written and nothing leaves: the caller gets the bytes.
 *
 * A PDF is handed over only when it is whole. A page still changing (a chart being drawn), a part refused
 * (an internet picture, a frame), a file not found or a picture that cannot be read gives the reason
 * instead, never a PDF quietly missing something.
 * No Electron here: the shell prints (`DocPrintPort`).
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { marksLeft } from '../../../../shared/core/unfilled-marks'
import { blockedWebHost } from '../../../shared/doc-frame'
import { safeLog, type SafeLog } from '../../app-log'
import type { DocFrames, OpenableDocument } from './protocol'

/** One document at most this long, from opening it to its PDF. */
export const DOC_PRINT_LIMIT_MS = 30_000
/** The page is ready once nothing in it changed for this long … */
const QUIET_MS = 500
/** … and is not waited for longer than this; one whose print still changes after as long again is refused. */
const QUIET_LIMIT_MS = 10_000
/** A page is scrolled through at most this many screens (an endless one grows as it is scrolled). */
const SCROLL_STEPS_MAX = 100

export type DocPrintOutcome =
  /** `blocked`: the addresses its page wanted and was refused (main only); `missed`: how many of its own files were not served; `broken`: its pictures that cannot be drawn; `hiddenSlides`: slides the print leaves out; `text`: the page's words as printed (main only, not kept). */
  | { ok: true; bytes: Uint8Array; blocked: string[]; missed: number; broken: number; hiddenSlides: number; text: string }
  | { ok: false; why: 'unavailable' | 'unsettled' | 'timeout' | 'failed' }

export interface DocPrintPort {
  /** Print the document `grantFor` gives an address for (its argument: the printing page's id, the grant's owner); `signal` ends it early. */
  print(grantFor: (ownerId: number) => string, limitMs: number, signal?: AbortSignal): Promise<DocPrintOutcome>
}

/**
 * Run in the loaded page's isolated world: `{ broken, hiddenSlides }` once its pictures (the ones waiting to be scrolled to
 * included) and fonts are in and nothing changed for `QUIET_MS` (at most `QUIET_LIMIT_MS`: what then still moves is `printAtRest`'s to see).
 * The page, and what scrolls inside it, is first scrolled through once, for what appears only when it
 * comes into view; entrance animations are taken to their end, so nothing is printed half faded in.
 * `broken` counts the pictures there at the end that cannot be drawn (a damaged file is served all the same).
 * `hiddenSlides`: the elements of class `slide` not drawn while another is — a deck that shows one slide at a time prints
 * that one only (the common sign; a deck built another way is not told).
 * Links into the document's own folder are taken off (outside the app their address leads nowhere), and a
 * page without a title is named after its file: Chromium would write the page's address into the PDF.
 */
export const SETTLE_CODE = `(async () => {
  for (const image of document.images) if (image.loading === 'lazy') image.loading = 'eager'
  // Never passed over: what comes into view appears only once that place is drawn (a busy computer took 100 to 430 ms for
  // it, and a part was missing). Never drawn: the printing's own limit ends it, with no PDF.
  const frame = () => new Promise(resolve => { requestAnimationFrame(() => setTimeout(resolve)) })
  const page = document.scrollingElement
  const scrolled = [...document.querySelectorAll('*')].filter(e => e === page || (e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY)))
  for (const e of scrolled) {
    for (let y = 0, step = 0; y < e.scrollHeight && step < ${SCROLL_STEPS_MAX}; y += Math.max(e.clientHeight, 100), step++) {
      e.scrollTo({ top: y, behavior: 'instant' })
      await frame()
    }
    e.scrollTo({ top: 0, behavior: 'instant' })
  }
  const pictures = () => Promise.all([...document.images].map(image => image.complete ? null : new Promise(resolve => {
    image.addEventListener('load', resolve)
    image.addEventListener('error', resolve)
  })))
  await pictures()
  await document.fonts.ready
  await new Promise(resolve => {
    let timer
    const end = () => { observer.disconnect(); clearTimeout(timer); clearTimeout(limit); resolve() }
    const changed = () => { clearTimeout(timer); timer = setTimeout(end, ${QUIET_MS}) }
    const observer = new MutationObserver(changed)
    const limit = setTimeout(end, ${QUIET_LIMIT_MS})
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
    changed()
  })
  for (const animation of document.getAnimations()) try { animation.finish() } catch { animation.pause() /* endless */ }
  // Those a script added since, too; the page's own refused ones fail here as well.
  await pictures()
  const drawn = await Promise.all([...document.images].filter(image => image.currentSrc || image.getAttribute('src')).map(image => image.decode().then(() => true, () => false)))
  if (!document.title) document.title = decodeURIComponent(location.pathname.split('/').pop()).replace(/\\.html?$/i, '')
  for (const link of document.querySelectorAll('a[href]')) {
    if (!link.getAttribute('href').startsWith('#') && link.protocol === location.protocol) link.removeAttribute('href')
  }
  const slides = [...document.querySelectorAll('.slide')]
  const hidden = slides.filter(e => !e.checkVisibility({ opacityProperty: true, visibilityProperty: true })).length
  return { broken: drawn.filter(ok => !ok).length, hiddenSlides: hidden < slides.length ? hidden : 0 }
})()`

/** The page's words as they are drawn for the print, read once it is printed (a page may write more as it is), for the marks left in them. */
export const WORDS_CODE = `document.body ? document.body.innerText : ''`

/**
 * Printed again this much later, the page must give the same PDF: what no script of ours can see moving
 * (a chart drawn on a canvas, a script answering the print itself) would be printed half done.
 */
const SAME_AFTER_MS = 400

/** What a PDF shows, without when it was made (the one thing two printings of a still page differ in). */
const shownBy = (pdf: Uint8Array) => Buffer.from(pdf).toString('latin1').replace(/\/(?:CreationDate|ModDate) \(D:[^)]*\)/g, '')

/** Print until two in a row are the same (then that one), or null when the page has not come to rest after `QUIET_LIMIT_MS`. */
export async function printAtRest(print: () => Promise<Uint8Array>): Promise<Uint8Array | null> {
  const until = Date.now() + QUIET_LIMIT_MS
  let last = shownBy(await print())
  while (Date.now() < until) {
    await new Promise(resolve => setTimeout(resolve, SAME_AFTER_MS))
    const pdf = await print()
    const shown = shownBy(pdf)
    if (shown === last) return pdf
    last = shown
  }
  return null
}

const HOSTS_NAMED_MAX = 3

const WHY_WORDS: Readonly<Record<Extract<DocPrintOutcome, { ok: false }>['why'], string>> = {
  unavailable: 'いまは PDF にできません。もう一度お試しください。',
  unsettled: 'ページの中身が動き続けているため、PDF にできませんでした。動きを止めたページにしてください。',
  timeout: 'ページの用意に時間がかかりすぎたため、PDF にできませんでした。少し待ってから、もう一度お試しください。',
  failed: 'PDF にできませんでした。もう一度お試しください。',
}

/** What the page lacks, in words the AI can act on and a member can read; null when nothing is. */
function lacking({ blocked, missed, broken, hiddenSlides }: Extract<DocPrintOutcome, { ok: true }>): string | null {
  if (blocked.length > 0) {
    const hosts = [...new Set(blocked.map(blockedWebHost).filter(host => host !== null))]
    const named = hosts.length === 0 ? '' : `（${hosts.slice(0, HOSTS_NAMED_MAX).join('、')}${hosts.length > HOSTS_NAMED_MAX ? ' など' : ''}）`
    return `ページが読み込めない部品${named}を使っているため、PDF にしていません。画像や字の形のファイルは、ページと同じフォルダに置いて使ってください。`
  }
  if (missed > 0) return 'ページが使っている画像などのファイルが見つからないため、PDF にしていません。ページと同じフォルダ（またはその中のフォルダ）に置いてください。'
  if (broken > 0) return 'ページの画像に、壊れていて表示できないものがあるため、PDF にしていません。画像を入れ直してください。'
  if (hiddenSlides > 0) return `印刷に出ないスライドが ${hiddenSlides} 枚あるため、PDF にしていません。印刷のとき（@media print）は、すべてのスライドを順に並べて出すページにしてください。`
  return null
}

/** The files a PDF was made from: each one's place below the document's folder → the sha256 of what was printed. */
export type DocParts = Readonly<Record<string, string>>

/** `unfilled`: how many places marked 「要確認」 the PDF still shows (the rule a mail's own text has). */
export type DocPdf = { ok: true; name: string; bytes: Uint8Array; parts: DocParts; unfilled: number } | { ok: false; message: string }

const sha256Of = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/** Whether a document is still what its PDF was made from: every file its page used is there with the same bytes. */
export function createDocUnchanged(frames: Pick<DocFrames, 'check' | 'readPart'>) {
  return async (filePath: string, parts: DocParts): Promise<boolean> => {
    const checked = await frames.check(filePath)
    if (!checked.ok) return false
    for (const [file, sha256] of Object.entries(parts)) {
      const bytes = await frames.readPart(checked.doc, file)
      if (!bytes || sha256Of(bytes) !== sha256) return false
    }
    return true
  }
}

export interface DocPrintDeps { frames: Pick<DocFrames, 'grant' | 'revoke'>; shell: DocPrintPort; log?: Pick<SafeLog, 'warn'> }

export function createDocPdf(deps: DocPrintDeps & { frames: Pick<DocFrames, 'check'> }) {
  const print = printerOf(deps)
  /** The PDF of the document at `filePath` (absolute, in a company folder), named after it, or why there is none. */
  return async function docPdf(filePath: string, signal?: AbortSignal): Promise<DocPdf> {
    const checked = await deps.frames.check(filePath)
    return checked.ok ? print(checked.doc, signal) : { ok: false, message: checked.message }
  }
}

/**
 * The PDF of a page that is no file of a company folder (a document filled from a record): written alone into a folder of
 * its own under `tempDir` while it is printed, and taken away after. Printed as any document, with no script.
 */
export function createPagePdf(deps: DocPrintDeps & { tempDir: () => string }) {
  const print = printerOf(deps)
  return async function pagePdf(html: string, signal?: AbortSignal): Promise<DocPdf> {
    let folder: string | null = null
    try {
      folder = await fs.realpath(await fs.mkdtemp(path.join(deps.tempDir(), 'acb-page-')))
      await fs.writeFile(path.join(folder, 'page.html'), html, { mode: 0o600 })
      return await print({ root: folder, folder, realFolder: folder, name: 'page.html', noScripts: true }, signal)
    } catch {
      return { ok: false, message: WHY_WORDS.failed }
    } finally {
      if (folder) await fs.rm(folder, { recursive: true, force: true }).catch(() => {})
    }
  }
}
export type PagePdf = ReturnType<typeof createPagePdf>

function printerOf(deps: DocPrintDeps) {
  const log = deps.log ?? safeLog
  return async (doc: OpenableDocument, signal?: AbortSignal): Promise<DocPdf> => {
    let ownerId: number | null = null
    let printed: DocPrintOutcome
    const parts = new Map<string, string>()
    // A file served twice with other bytes: which of them the page shows is not known, so it matches nothing later.
    const onServed = (file: string, bytes: Uint8Array) => {
      const sha256 = sha256Of(bytes)
      parts.set(file, (parts.get(file) ?? sha256) === sha256 ? sha256 : '')
    }
    try {
      printed = await deps.shell.print(id => {
        ownerId = id
        return deps.frames.grant({ ...doc, onServed }, id)
      }, DOC_PRINT_LIMIT_MS, signal)
    } catch {
      printed = { ok: false, why: 'failed' }
    } finally {
      if (ownerId !== null) deps.frames.revoke(ownerId)
    }
    if (!printed.ok) {
      log.warn('[doc-pdf] a document was not printed')
      return { ok: false, message: WHY_WORDS[printed.why] }
    }
    const lacks = lacking(printed)
    if (lacks) return { ok: false, message: lacks }
    return { ok: true, name: doc.name.replace(/\.html?$/i, '.pdf'), bytes: printed.bytes, parts: Object.fromEntries(parts), unfilled: marksLeft(printed.text).length }
  }
}
