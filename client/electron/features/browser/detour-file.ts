// A file the site hands out from another host (owner decision 2026-12-30): the window never leaves the allowed site; where
// the AI's own press was about to take it elsewhere, the app asks for that address itself, with nothing of the person's,
// and takes the answer only when it is a file. Which press, and every limit a file has, is receive-file.ts's; the request
// itself is the shell's (browser-window-guards.ts). Here: which address may be asked, which answer is a file, and that
// answer as the thing the receiver takes in.
// Removing the feature: this file, `elsewhere` in the door and `fetchElsewhere` in the guards.
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { loginHelperOf, onSignInHost, publicHostOf, type BrowserWindowState } from '../../../shared/browser-operation'
import { RECEIVE_LIMITS, type ArrivingFile, type ElsewhereAnswer } from '../../../shared/browser-receive'

/** The sites send it on this often at most. */
export const DETOUR_REDIRECTS = 5

/**
 * May the app ask this address, the first one and each it is sent on to: https on a public name, its default port, no user
 * in it, and neither a site the company lists (the operated one is the window's, another one is read in its own window:
 * one press never does both) nor a host the company registered for a login.
 */
export function detourAllowed(state: Pick<BrowserWindowState, 'site' | 'signIns' | 'helpers'>, url: string): boolean {
  if (!state.site || !/^https:/i.test(url)) return false
  const host = publicHostOf(url)
  return host !== null && host !== state.site.host && !state.site.otherSites?.includes(host) && !onSignInHost(state.signIns, url) && !loginHelperOf(state.helpers, url)
    && !state.helpers.some(h => h.host === host)
}

/** The answer as a file: 200, and either handed out as one (`Content-Disposition: attachment`) or a PDF. Null: it is not. */
export function answeredFile(status: number, headers: Readonly<Record<string, string | string[]>>): { name: string; total: number } | null {
  const of = (wanted: string) => [Object.entries(headers).find(([name]) => name.toLowerCase() === wanted)?.[1] ?? ''].flat()[0]
  const disposition = of('content-disposition')
  const attached = /^\s*attachment\s*(;|$)/i.test(disposition)
  if (status !== 200 || !(attached || /^\s*application\/pdf\s*(;|$)/i.test(of('content-type')))) return null
  let name = /filename="([^"]*)"/i.exec(disposition)?.[1] ?? /filename=([^;]+)/i.exec(disposition)?.[1]?.trim() ?? ''
  const encoded = /filename\*=\s*utf-8''([^;]+)/i.exec(disposition)?.[1]
  if (encoded) { try { name = decodeURIComponent(encoded.trim()) } catch { /* the plain one */ } }
  const total = Number(of('content-length'))
  return { name, total: Number.isSafeInteger(total) && total > 0 ? total : 0 }
}

/** That answer as a download the receiver takes: written where it says, and `done` told once however it ends. `stop`: ends the request. */
export function detourItem(answer: ElsewhereAnswer, stop: () => void): ArrivingFile {
  const told = new EventEmitter()
  let at: number | null = null
  let got = 0
  let over = false
  const done = (state: 'completed' | 'cancelled' | 'interrupted') => {
    if (over) return
    over = true
    // Closed before anybody hears of it: Windows removes no open file.
    if (at !== null) { try { fs.closeSync(at) } catch { state = 'interrupted' } at = null }
    told.emit('done', {}, state)
  }
  return {
    getURLChain: () => [],
    getInitiatorOrigin: () => '',
    getFilename: () => answer.name,
    getReceivedBytes: () => got,
    getTotalBytes: () => answer.total,
    setSavePath(file) {
      // The receiver listens for the end right after this returns.
      queueMicrotask(() => {
        if (over) return
        try { at = fs.openSync(file, 'wx', 0o600) } catch { stop(); done('interrupted'); return }
        answer.pipe(piece => {
          if (at === null) return
          try { fs.writeFileSync(at, piece) } catch { stop(); done('interrupted'); return }
          got += piece.length
          // What lies there says it is too large (the receiver's look); nothing more is asked for.
          if (got > RECEIVE_LIMITS.bytes) stop()
        }, whole => done(whole ? 'completed' : 'interrupted'))
      })
    },
    cancel() { stop(); done('cancelled') },
    on: (event, fn) => told.on(event, fn),
    once: (event, fn) => told.once(event, fn),
  }
}
