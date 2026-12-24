// A file a site hands out while the AI reads it, taken into the app's memory instead of refused: one per press of the AI,
// from the operated site only, of a kind its content shows and the run can use, at most `maxBytes`. The window asks `take`
// at the one place a download starts (browser-window.ts `will-download`); whatever `take` does not answer true to stays
// refused, and without a receiver every download is. Nothing is opened or run, and no name of the site's is used on disk:
// the file lies in a folder of the app's own for as long as it arrives, and goes whether it was read, refused or failed.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { RECEIVE_LIMITS, type ArrivingFile, type BrowserDownloadWord, type BrowserFileReceiver, type ReadableFileKind } from '../../../shared/browser-receive'
import { logCode, safeLog, type SafeLog } from '../../app-log'

/** How often the size of one on its way is looked at: the browser stops a file late, so it is asked to early. */
const WATCH_MS = 100

export type FileKind = ReadableFileKind | 'excel' | 'other'
export interface ReceivedFile { kind: ReadableFileKind; /** As the site calls it: outside text, for the person's card only. */ name: string; bytes: Buffer }

const text = (bytes: Uint8Array): string | null => {
  for (const encoding of ['utf-8', 'shift_jis']) {
    try { return new TextDecoder(encoding, { fatal: true }).decode(bytes) } catch { /* the next one */ }
  }
  return null
}

/** What a file is by its content alone: the site's name and type for it say nothing sure (a page's own CSV calls itself plain text). */
export function fileKind(bytes: Buffer): FileKind {
  if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf'
  const head = bytes.subarray(0, 4).toString('hex')
  if (head === '504b0304') return bytes.includes('xl/workbook') ? 'excel' : 'other'
  if (head === 'd0cf11e0') return bytes.includes(Buffer.from('Workbook', 'utf16le')) ? 'excel' : 'other'
  const words = text(bytes)?.trimStart()
  if (!words) return 'other'
  if (/^[<{[]/.test(words)) return /urn:schemas-microsoft-com:office:(?:excel|spreadsheet)/.test(words.slice(0, 4_000)) ? 'excel' : 'other'
  // eslint-disable-next-line no-control-regex -- the point is to find control characters
  return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(words) && /^[^\r\n]*[,\t]/.test(words) ? 'csv' : 'other'
}

/** Deletes what a stopped app left; called once at the start, before any window. */
export function emptyReceiveRoot(root: string): void {
  try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* emptied at the next start */ }
}

type Ended = { bytes: Buffer } | { why: BrowserDownloadWord }
interface Arrival { name: string; /** Another came for the same press, also when this one was already here. */ several: boolean; end: (why: BrowserDownloadWord) => void; ended: Promise<Ended> }

/** One run's: `accepts` = the kinds it can read, `onFile` = where a received one goes. */
export function createFileReceiver(deps: {
  root: string
  accepts: readonly ReadableFileKind[]
  onFile: (file: ReceivedFile) => void
  now?: () => number
  log?: Pick<SafeLog, 'info'>
}): BrowserFileReceiver {
  const now = deps.now ?? Date.now
  /** One file may come until then; 0: none may. */
  let openUntil = 0
  /** The press's file came after that: it was refused, and no other is the press's. */
  let late = false
  let arrival: Arrival | null = null
  let received = 0

  function arrive(item: ArrivingFile): Arrival {
    const folder = path.join(deps.root, crypto.randomUUID())
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
    const file = path.join(folder, 'file')
    item.setSavePath(file)
    const remove = () => fs.promises.rm(folder, { recursive: true, force: true }).catch(() => { /* emptied at the next start */ })
    let resolve: (e: Ended) => void
    const ended = new Promise<Ended>(r => { resolve = r })
    let over = false
    const timers: Array<ReturnType<typeof setInterval>> = []
    const finish = (e: Ended) => { over = true; timers.forEach(clearInterval); resolve(e) }
    const end = (why: BrowserDownloadWord) => {
      if (over) return
      finish({ why })
      // Not inside the browser's own event for a download; the file is still there after a cancel.
      setImmediate(() => { try { item.cancel() } catch { /* gone already */ } void remove() })
    }
    const large = () => item.getReceivedBytes() > RECEIVE_LIMITS.bytes || item.getTotalBytes() > RECEIVE_LIMITS.bytes
    timers.push(setInterval(() => { if (large()) end('too-large') }, WATCH_MS), setTimeout(() => end('broken-off'), RECEIVE_LIMITS.waitMs))
    item.once('done', (_event, state) => {
      if (over) { void remove(); return }
      if (state !== 'completed') { finish({ why: 'broken-off' }); void remove(); return }
      if (large()) { finish({ why: 'too-large' }); void remove(); return }
      timers.forEach(clearInterval)
      void fs.promises.readFile(file)
        .then(bytes => finish(bytes.length === item.getReceivedBytes() ? { bytes } : { why: 'broken-off' }), () => finish({ why: 'broken-off' }))
        .finally(remove)
    })
    return { name: item.getFilename().slice(0, 200), several: false, end, ended }
  }

  return {
    open() { openUntil = received < RECEIVE_LIMITS.perRun ? now() + RECEIVE_LIMITS.openMs : 0 },
    close() {
      const missed = late || arrival !== null
      openUntil = 0
      late = false
      arrival?.end('broken-off')
      arrival = null
      return missed ? 'came-but-not-received-in-time' : null
    },
    // Every address it came by, the page included, is on the operated site; a page's own `blob:` counts as the page that made it.
    take(item, page, allowed) {
      const chain = item.getURLChain()
      if (chain.length === 0 || ![page, ...chain].every(u => allowed(u.replace(/^blob:/, '')))) return false
      // A second one for the same press: nobody can say which was meant, so neither is taken.
      if (arrival) { arrival.several = true; arrival.end('several-files'); return false }
      if (openUntil === 0 || late) return false
      if (now() >= openUntil) { late = true; return false }
      openUntil = 0
      try { arrival = arrive(item) } catch { return false }
      return true
    },
    async settled(signal, still) {
      if (!arrival) return late ? this.close() : null
      const one = arrival
      const { name, end, ended } = one
      const stop = () => end('broken-off')
      if (signal.aborted) stop()
      signal.addEventListener('abort', stop, { once: true })
      const came = await ended
      const e: Ended = one.several ? { why: 'several-files' } : signal.aborted || !still() ? { why: 'broken-off' } : came
      signal.removeEventListener('abort', stop)
      if (arrival === one) { arrival = null; openUntil = 0 }
      const kind = 'bytes' in e ? fileKind(e.bytes) : null
      const readable = deps.accepts.find(k => k === kind)
      const word: BrowserDownloadWord = 'why' in e ? e.why : readable ? 'file-received' : kind === 'excel' ? 'excel-not-readable' : kind === 'pdf' ? 'pdf-not-readable' : 'kind-not-readable'
      ;(deps.log ?? safeLog).info('[browser] a file of the site arrived', { outcome: logCode(word), kind: logCode(kind) })
      if (readable && 'bytes' in e) { received++; deps.onFile({ kind: readable, name, bytes: e.bytes }) }
      return word
    },
  }
}
