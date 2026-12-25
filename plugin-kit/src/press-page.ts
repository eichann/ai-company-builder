/**
 * A local page a person answers with one press, for a command an AI may run too and must not be able to answer:
 *
 * - on 127.0.0.1 only, behind a one-time key that is never printed (the browser is opened with it; when it cannot be
 *   opened, the command stops instead of showing the address); the commands refuse in CI;
 * - one answer only (a second is refused), and it stops by itself after 10 minutes.
 * - a page that says it was closed (`CLOSED_SCRIPT`) ends it too, unless it is back in a few seconds (a reload is not a close).
 */
import { spawn } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { platform } from 'node:os'

export const PRESS_PAGE_MINUTES = 10
/** A page closed for this long is not a reload. */
const GONE_MS = 5_000
const BODY_MAX = 64 * 1024

export type Stopped = { stopped: 'timeout' | 'closed' }
export interface PressPage<T> { opened: Promise<{ answer: T } | Stopped>; url: string; close: () => void }

export const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/** For a page whose closing without an answer ends the wait. Back from the browser's memory it asks for itself again. */
export const CLOSED_SCRIPT = `addEventListener('pagehide', () => { fetch(location.pathname + '/closed', { method: 'POST', keepalive: true }).catch(() => {}); });
addEventListener('pageshow', e => { if (e.persisted) location.reload(); });`

/** The browser of this machine opened at `url`, the address never printed. False when it cannot be. */
export function openBrowser(url: string): Promise<boolean> {
  const [cmd, args] = platform() === 'darwin' ? ['open', [url]] : platform() === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : ['xdg-open', [url]]
  return new Promise(resolve => {
    try {
      const p = spawn(cmd, args as string[], { stdio: 'ignore', detached: true })
      p.once('error', () => resolve(false))
      p.once('exit', code => resolve(code === 0))
      p.unref()
    } catch { resolve(false) }
  })
}

/** Serve the page until it is answered once, or for `minutes`. `read`: what was posted → the answer, or why it is not taken (a sentence). */
export async function servePressPage<T extends object>(html: (nonce: string) => string, read: (body: unknown) => T | string, minutes = PRESS_PAGE_MINUTES, goneMs = GONE_MS): Promise<PressPage<T>> {
  const key = randomBytes(24).toString('hex')
  const nonce = randomBytes(16).toString('base64')
  const page = html(nonce)
  let settle!: (v: { answer: T } | Stopped) => void
  const opened = new Promise<{ answer: T } | Stopped>(r => { settle = r })
  let answered = false
  // Pages open now: a reload's new page and the old one's goodbye come in either order.
  let open = 0
  let gone: NodeJS.Timeout | undefined
  const stop = (why: Stopped['stopped']) => { answered = true; settle({ stopped: why }) }
  const keyIs = (path: string) => {
    const got = Buffer.from(path.slice(1, 1 + key.length))
    return got.length === key.length && timingSafeEqual(got, Buffer.from(key))
  }
  const send = (res: ServerResponse, status: number, type: string, body: string) => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' })
    res.end(body)
  }
  const said = (res: ServerResponse, status: number, text: string) => send(res, status, 'application/json; charset=utf-8', JSON.stringify({ said: text }))
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? '/').split('?')[0]
    // Only this machine's browser, by the address it was opened at (a page elsewhere cannot post here).
    const host = req.headers.host ?? ''
    const local = /^127\.0\.0\.1:\d+$/.test(host) && (req.headers.origin === undefined || req.headers.origin === `http://${host}`)
    if (!local || !keyIs(path)) return send(res, 404, 'text/plain; charset=utf-8', 'ありません')
    const rest = path.slice(1 + key.length)
    if (req.method === 'GET' && rest === '') { open++; clearTimeout(gone); return send(res, 200, 'text/html; charset=utf-8', page) }
    if (req.method === 'POST' && rest === '/closed') {
      open--
      clearTimeout(gone)
      if (open <= 0 && !answered) gone = setTimeout(() => { if (!answered) stop('closed') }, goneMs)
      return said(res, 200, '')
    }
    if (req.method !== 'POST' || rest !== '/answer') return send(res, 404, 'text/plain; charset=utf-8', 'ありません')
    if (answered) return said(res, 409, 'もう答えをもらいました。もう一度なら、コマンドからやり直してください')
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) return said(res, 415, '答えの形が違います')
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => { size += c.length; if (size > BODY_MAX) req.destroy(); else chunks.push(c) })
    req.on('end', () => {
      if (answered) return said(res, 409, 'もう答えをもらいました')
      let body: unknown
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return said(res, 400, '答えの形が違います') }
      const answer = read(body)
      if (typeof answer === 'string') return said(res, 400, answer)
      answered = true
      said(res, 200, 'もらいました。このページは閉じてかまいません')
      settle({ answer })
    })
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve()) })
  const port = (server.address() as { port: number }).port
  const timer = setTimeout(() => stop('timeout'), minutes * 60_000)
  const close = () => { clearTimeout(timer); clearTimeout(gone); server.close(); server.closeAllConnections?.() }
  void opened.then(() => setTimeout(close, 300))
  return { opened, url: `http://127.0.0.1:${port}/${key}`, close }
}
