/**
 * 「この資料を PDF に」: an HTML document of a company folder as the bytes of a PDF, made on this computer
 * by Chromium's own printing. The document runs as it does in the viewer — the same grant, session and
 * CSP (`protocol.ts`, `doc-view.ts`): no network, no file outside its folder, nothing of the app — in a
 * window that is never shown. Nothing is written and nothing leaves: the caller gets the bytes.
 *
 * A PDF is handed over only when it is whole. A page still changing, a part refused (an internet
 * picture, a frame) or a file not found gives the reason instead, never a PDF quietly missing something.
 * No Electron here: the shell prints (`DocPrintPort`).
 */
import { blockedWebHost } from '../../../shared/doc-frame'
import { safeLog, type SafeLog } from '../../app-log'
import type { DocFrames } from './protocol'

/** One document at most this long, from opening it to its PDF. */
export const DOC_PRINT_LIMIT_MS = 30_000
/** The page is ready once nothing in it changed for this long … */
const QUIET_MS = 500
/** … and one that has not come to rest after this long is not printed. */
const QUIET_LIMIT_MS = 10_000

export type DocPrintOutcome =
  /** `blocked`: the addresses its page wanted and was refused (main only); `missed`: how many of its own files were not served. */
  | { ok: true; bytes: Uint8Array; blocked: string[]; missed: number }
  | { ok: false; why: 'unavailable' | 'unsettled' | 'timeout' | 'failed' }

export interface DocPrintPort {
  /** Print the document `grantFor` gives an address for (its argument: the printing page's id, the grant's owner). */
  print(grantFor: (ownerId: number) => string, limitMs: number): Promise<DocPrintOutcome>
}

/**
 * Run in the loaded page's isolated world: true once its pictures (the ones waiting to be scrolled to
 * included) and fonts are in and nothing changed for `QUIET_MS`; false when it never comes to rest.
 * Entrance animations are taken to their end, so nothing is printed half faded in.
 */
export const SETTLE_CODE = `(async () => {
  for (const image of document.images) if (image.loading === 'lazy') image.loading = 'eager'
  await Promise.all([...document.images].map(image => image.complete ? null : new Promise(resolve => {
    image.addEventListener('load', resolve)
    image.addEventListener('error', resolve)
  })))
  await document.fonts.ready
  const quiet = await new Promise(resolve => {
    let timer
    const end = value => { observer.disconnect(); clearTimeout(timer); clearTimeout(limit); resolve(value) }
    const changed = () => { clearTimeout(timer); timer = setTimeout(() => end(true), ${QUIET_MS}) }
    const observer = new MutationObserver(changed)
    const limit = setTimeout(() => end(false), ${QUIET_LIMIT_MS})
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
    changed()
  })
  for (const animation of document.getAnimations()) try { animation.finish() } catch { /* endless: as it is */ }
  return quiet
})()`

const HOSTS_NAMED_MAX = 3

const WHY_WORDS: Readonly<Record<Extract<DocPrintOutcome, { ok: false }>['why'], string>> = {
  unavailable: 'いまは PDF にできません。もう一度お試しください。',
  unsettled: 'ページの中身が動き続けているため、PDF にできませんでした。動きを止めたページにしてください。',
  timeout: 'ページの用意に時間がかかりすぎたため、PDF にできませんでした。',
  failed: 'PDF にできませんでした。もう一度お試しください。',
}

/** What the page lacks, in words the AI can act on and a member can read; null when nothing is. */
function lacking(blocked: readonly string[], missed: number): string | null {
  if (blocked.length > 0) {
    const hosts = [...new Set(blocked.map(blockedWebHost).filter(host => host !== null))]
    const named = hosts.length === 0 ? '' : `（${hosts.slice(0, HOSTS_NAMED_MAX).join('、')}${hosts.length > HOSTS_NAMED_MAX ? ' など' : ''}）`
    return `ページが読み込めない部品${named}を使っているため、PDF にしていません。画像や字の形のファイルは、ページと同じフォルダに置いて使ってください。`
  }
  if (missed > 0) return 'ページが使っている画像などのファイルが見つからないため、PDF にしていません。ページと同じフォルダ（またはその中のフォルダ）に置いてください。'
  return null
}

export type DocPdf = { ok: true; name: string; bytes: Uint8Array } | { ok: false; message: string }

export function createDocPdf(deps: { frames: Pick<DocFrames, 'check' | 'grant' | 'revoke'>; shell: DocPrintPort; log?: Pick<SafeLog, 'warn'> }) {
  const log = deps.log ?? safeLog
  /** The PDF of the document at `filePath` (absolute, in a company folder), named after it, or why there is none. */
  return async function docPdf(filePath: string): Promise<DocPdf> {
    const checked = await deps.frames.check(filePath)
    if (!checked.ok) return { ok: false, message: checked.message }
    let ownerId: number | null = null
    let printed: DocPrintOutcome
    try {
      printed = await deps.shell.print(id => {
        ownerId = id
        return deps.frames.grant(checked.doc, id)
      }, DOC_PRINT_LIMIT_MS)
    } catch {
      printed = { ok: false, why: 'failed' }
    } finally {
      if (ownerId !== null) deps.frames.revoke(ownerId)
    }
    if (!printed.ok) {
      log.warn('[doc-pdf] a document was not printed')
      return { ok: false, message: WHY_WORDS[printed.why] }
    }
    const lacks = lacking(printed.blocked, printed.missed)
    if (lacks) return { ok: false, message: lacks }
    return { ok: true, name: checked.doc.name.replace(/\.html?$/i, '.pdf'), bytes: printed.bytes }
  }
}
