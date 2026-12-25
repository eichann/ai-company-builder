// The Electron side of tests/browser-look-electron.test.ts: a look's window and a window left over, through the app's real
// controller and window, on a fictional local HTTPS site that notes whatever reaches it. Writes `<BROWSER_TEST_DIR>/result.json`.
import { app, BrowserWindow, nativeImage, webContents } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { createBrowserWindowShell } from '../../electron/browser-window'
import { createBrowserController } from '../../electron/features/browser/controller'
import type { AgentPolicy } from '../../../shared/types/agent-sandbox'

const dir = process.env.BROWSER_TEST_DIR!
const port = Number(process.env.BROWSER_TEST_PORT)
const HOSTS = ['op.test', 'idp.test']
if (process.platform === 'darwin') app.setActivationPolicy('accessory')
app.commandLine.appendSwitch('host-rules', HOSTS.map(h => `MAP ${h} 127.0.0.1:${port}`).join(', '))
app.setPath('userData', path.join(dir, 'userData'))
// Only this harness trusts its own certificate, for the test hosts only (production code never sets a certificate check).
const certificate = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem')))
const fingerprint = `sha256/${crypto.createHash('sha256').update(certificate.raw).digest('base64')}`
app.on('session-created', s => s.setCertificateVerifyProc((r, cb) => cb(HOSTS.includes(r.hostname) && r.certificate.fingerprint === fingerprint ? 0 : -3)))
const writeResult = (value: unknown) => {
  const file = path.join(dir, 'result.json')
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value))
  fs.renameSync(`${file}.tmp`, file)
}
const result: Record<string, unknown> = {}
setTimeout(() => { writeResult({ ...result, error: 'the harness timed out' }); app.exit(1) }, 150_000)
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const within = async (ms: number, is: () => boolean) => { for (const until = Date.now() + ms; Date.now() < until && !is();) await wait(50); return is() }

const reached: string[] = []
const WORKER = `self.addEventListener('install', () => self.skipWaiting()); self.addEventListener('activate', e => e.waitUntil(clients.claim()))
const go = path => fetch(path, { method: 'POST', body: 'x' }).catch(() => {})
self.addEventListener('message', e => { setInterval(() => go(e.data), 100) })`
const SHARED = `onconnect = e => { fetch('/ways/shared', { method: 'POST', body: 'x' }).catch(() => {}) }`
/** A page that tries every way of sending there is, as it is drawn and as it goes. */
const WAYS = `<script>
  const go = path => fetch(path, { method: 'POST', body: 'x' }).catch(() => {})
  document.title = 'tried'
  go('/ways/fetch'); navigator.sendBeacon('/ways/beacon', 'x')
  try { new WebSocket('wss://op.test/ways/socket') } catch {}
  try { new SharedWorker('/shared.js') } catch {}
  navigator.serviceWorker?.register('/worker.js').catch(() => {})
  setInterval(() => go('/ways/timer'), 100)
  addEventListener('pagehide', () => { navigator.sendBeacon('/ways/leaving', 'x'); fetch('/ways/leaving-fetch', { method: 'POST', body: 'x', keepalive: true }).catch(() => {}) })
</script>`
const PAGES: Record<string, string> = {
  '/': `<h1>ホーム</h1><script>navigator.serviceWorker.register('/worker.js').then(() => navigator.serviceWorker.ready).then(r => { document.title = 'worker'; r.active.postMessage('/ways/worker') })</script>`,
  '/items/1': `${WAYS}<table><tr><th>番号</th><td>R-2041</td></tr><tr><th>状態</th><td>承認待ち</td></tr></table><div style="height:3000px"></div><p>今の承認者 森口</p>`,
  '/work': `<h1>申請</h1><button onclick="fetch('/slow', { method: 'POST', body: 'x' })">保存</button><div style="height:3000px"></div>`,
}
const answer = new Map<string, () => void>()
const server = https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }, (req, res) => {
  const at = (req.url ?? '').split('?')[0]
  if (req.method !== 'GET' || at.startsWith('/ways')) reached.push(`${req.method} ${at}`)
  else if (PAGES[at] !== undefined) reached.push(`page ${at} ${/sid=1/.test(req.headers.cookie ?? '') ? 'logged in' : 'no login'}`)
  req.resume()
  if (at === '/slow') { answer.set('slow', () => res.end('ok')); return }
  if (at === '/away') { res.writeHead(302, { location: 'https://idp.test/login' }); res.end(); return }
  const js = at === '/worker.js' ? WORKER : at === '/shared.js' ? SHARED : null
  res.setHeader('content-type', js ? 'text/javascript' : 'text/html; charset=utf-8')
  if (at === '/') res.setHeader('set-cookie', 'sid=1; Secure; HttpOnly; Path=/')
  res.end(js ?? `<!doctype html><meta charset="utf-8"><title>s</title>${PAGES[at] ?? ''}`)
})
server.on('upgrade', (req, socket) => { reached.push(`socket ${req.url}`); socket.destroy() })
server.listen(port, '127.0.0.1')

const policy = {
  version: 'v', sandbox: { mode: 'off', allowedDomains: [], deniedReadPaths: [], onUnavailable: 'record-only' },
  browser: { mode: 'on', sites: [{ host: 'op.test', level: 'write', assetHosts: [] }], source: 'company' },
  browserSignIns: [{ host: 'op.test', providers: [{ host: 'idp.test', pathPrefixes: ['/'] }] }],
} as unknown as AgentPolicy
const shell = createBrowserWindowShell({ log: { warn: () => {} } })
const browser = createBrowserController({ shell, userId: () => 'u-1', log: { warn: () => {} } })
const signal = new AbortController().signal
const siteWindows = () => BrowserWindow.getAllWindows().filter(w => /op\.test/.test(w.getTitle()))
const look = (at: string) => browser.lookWindow('c1', 'op.test', at, signal)
/** Whether the picture has the frame's colour in it. */
const framed = (picture: string) => {
  const bitmap = nativeImage.createFromDataURL(picture).toBitmap()
  let red = 0
  for (let i = 0; i < bitmap.length; i += 4) if (Math.abs(bitmap[i + 2] - 0xe1) < 24 && Math.abs(bitmap[i + 1] - 0x1d) < 24 && Math.abs(bitmap[i] - 0x48) < 24) red++
  return red > 100
}

async function looks() {
  browser.policyAnswered('c1', policy)
  // The member logs in, and leaves behind a worker that sends all the time.
  browser.open('c1', 'op.test')
  result.workerSends = await within(15_000, () => reached.includes('POST /ways/worker'))
  result.whileOpen = await look('/items/1')
  for (const w of siteWindows()) w.destroy()
  await wait(500)
  reached.length = 0
  const page = await look('/items/1?tab=2')
  if (!page || typeof page === 'string') { result.look = page; return }
  const [win] = siteWindows()
  const words = await page.words()
  await within(5_000, () => win.webContents.getURL() !== '' && page.writesRefused() > 2)
  const places = words!.lines.map((l, i) => (/承認待ち|森口/.test(l.places.join())) ? i : -1).filter(i => i >= 0)
  const pictures = await page.pictures(places, words!)
  result.look = {
    words: words!.lines.map(l => l.places.join(' ')), address: (await page.snapshot())?.address, visible: win.isVisible(), focused: win.isFocused(), refused: page.writesRefused() > 2,
    places: places.length, pictures: pictures?.map(framed) ?? null, clean: page.pageClean(),
  }
  await page.close()
  await wait(1_500)
  result.lookReached = [...reached]
  result.lookLeft = siteWindows().length
  // The member opens the site during a look: the look is gone, and theirs works as ever.
  const second = await look('/items/1')
  browser.open('c1', 'op.test')
  reached.length = 0
  result.opened = { closed: second !== null && typeof second === 'object' && second.closed(), sends: await within(15_000, () => reached.includes('POST /ways/worker')) }
  for (const w of siteWindows()) w.destroy()
  await wait(300)
  result.away = await look('/away')
  result.awayLeft = siteWindows().length
}

/** A window the AI opened for a work, and what keeps it from being taken for left over. */
async function leftOvers() {
  const sites = async (then: (w: { win: BrowserWindow; handle: ReturnType<typeof shell.open>; over: () => boolean; work: (sure: boolean) => Promise<void>; cover: () => Promise<BrowserWindow> }) => Promise<unknown>, openedBy: 'ai' | 'person' = 'ai') => {
    const handle = shell.open({ partition: `left-${Math.random()}`, site: { host: 'op.test', level: 'write', assetHosts: [] }, openedBy, onClosed: () => {} })
    const win = BrowserWindow.fromWebContents(webContents.fromId(handle.webContents.id)!)!
    await handle.whenLoaded?.(signal)
    await handle.webContents.loadURL('https://op.test/work')
    await within(5_000, () => win.isVisible())
    const work = async (sure: boolean) => {
      await handle.browse!.enter(() => false)
      await handle.browse!.act({ do: 'scroll', to: 'down' }, signal)
      await handle.browse!.leave()
      if (sure) handle.browse!.finished!()
      await within(5_000, () => !handle.webContents.isLoading())
    }
    const covers: BrowserWindow[] = []
    const cover = async () => {
      const over = new BrowserWindow({ ...win.getBounds(), show: false, backgroundColor: '#ffffff', hasShadow: false })
      covers.push(over)
      const b = win.getBounds()
      over.setBounds({ x: b.x - 20, y: b.y - 20, width: b.width + 40, height: b.height + 40 })
      over.showInactive()
      await wait(1_500)
      return over
    }
    const over = () => handle.leftOver?.() === true
    try { return await then({ win, handle, over, work, cover }) } finally { for (const c of covers) c.destroy(); handle.close() }
  }
  const input = (win: BrowserWindow, type: 'mouseWheel' | 'mouseDown') => { win.webContents.sendInputEvent(type === 'mouseWheel' ? { type, x: 50, y: 50, deltaX: 0, deltaY: -50 } : { type, x: 50, y: 50, button: 'left', clickCount: 1 }); return wait(300) }
  result.left = {
    seen: await sites(async w => { await w.work(true); return w.over() }),
    covered: await sites(async w => { await w.work(true); await w.cover(); return w.over() }),
    uncovered: await sites(async w => { await w.work(true); (await w.cover()).destroy(); await wait(1_500); return w.over() }),
    unsure: await sites(async w => { await w.work(false); await w.cover(); return w.over() }),
    againUnsure: await sites(async w => { await w.work(true); await w.work(false); await w.cover(); return w.over() }),
    wheel: await sites(async w => { await w.work(true); await w.cover(); await input(w.win, 'mouseWheel'); return w.over() }),
    press: await sites(async w => { await w.work(true); await w.cover(); await input(w.win, 'mouseDown'); return w.over() }),
    person: await sites(async w => { await w.work(true); await w.cover(); return w.over() }, 'person'),
    sending: await sites(async w => {
      await w.work(true)
      await w.cover()
      await w.handle.webContents.executeJavaScript(`void fetch('/slow', { method: 'POST', body: 'x' }); 1`)
      await within(3_000, () => answer.has('slow'))
      const during = w.over()
      answer.get('slow')?.()
      await wait(500)
      return [during, w.over()]
    }),
    minimized: await sites(async w => { await w.work(true); w.win.minimize(); await wait(1_500); return w.over() }),
  }
}

app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  await looks()
  await leftOvers()
  writeResult(result)
  app.exit(0)
}).catch(error => { writeResult({ ...result, error: error instanceof Error ? error.stack : String(error) }); app.exit(1) })
