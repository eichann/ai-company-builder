// The Electron side of tests/browser-receive-electron.test.ts: the app's real browser window and its real receiver against
// a fictional local HTTPS site that hands out files each way a site does. Writes `<BROWSER_TEST_DIR>/result.json`.
import './unseen'
import { app, type WebContents } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { createBrowserWindowShell, type BrowserShellWindow } from '../../electron/browser-window'
import { browserPartition } from '../../electron/features/browser/controller'
import { createFileReceiver, type ReceivedFile } from '../../electron/features/browser/receive-file'
import type { BrowserFileReceiver } from '../../shared/browser-receive'
import type { BrowserSiteSetting } from '../../../shared/core/browser-operation'
import type { BrowserActResult, BrowserBrowseSurface } from '../../shared/browser-browse'
import type { BrowserWorkHooks } from '../../shared/browser-frame-writes'

const dir = process.env.BROWSER_TEST_DIR!
const port = Number(process.env.BROWSER_TEST_PORT)
app.on('window-all-closed', () => {})
app.commandLine.appendSwitch('host-rules', `MAP op.test 127.0.0.1:${port}, MAP parts.test 127.0.0.1:${port}`)
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.setPath('userData', path.join(dir, 'userData'))
app.setPath('downloads', path.join(dir, 'downloads'))
fs.mkdirSync(path.join(dir, 'downloads'), { recursive: true })
const certificate = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem')))
const fingerprint = `sha256/${crypto.createHash('sha256').update(certificate.raw).digest('base64')}`
app.on('session-created', s => s.setCertificateVerifyProc((r, cb) => cb(['op.test', 'parts.test'].includes(r.hostname) && r.certificate.fingerprint === fingerprint ? 0 : -3)))
const never = () => new AbortController().signal
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const writeResult = (value: unknown) => {
  const file = path.join(dir, 'result.json')
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value))
  fs.renameSync(`${file}.tmp`, file)
}
let running = ''
setTimeout(() => { writeResult({ error: `the harness timed out at ${running}` }); app.exit(1) }, 200_000)
process.on('uncaughtException', e => { writeResult({ error: String(e.stack) }); app.exit(1) })

const CSV = '\ufeff品番,残り\r\n0012,48\r\n'
const XLSX = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from('....xl/workbook.xml')])
const PAGE = `<!doctype html><meta charset="utf-8"><title>p</title><button id="b" type="button">go</button><script>
window.link = (href, name) => { const a = document.createElement('a'); a.href = href; if (name) a.download = name; document.body.append(a); a.click() }
window.made = () => link(URL.createObjectURL(new Blob([${JSON.stringify(CSV)}])), 'made.csv')
</script>`

function startSite() {
  https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }, (req, res) => {
    const file = (body: string | Buffer | null, type: string) => {
      res.writeHead(200, { 'content-type': type, 'content-disposition': 'attachment; filename="stock.csv"' })
      if (body !== null) { res.end(body); return }
      const more = setInterval(() => res.write(Buffer.alloc(512 * 1024, 'a,')), 20)
      res.on('close', () => clearInterval(more))
      res.on('error', () => {})
    }
    switch (req.url) {
      case '/export': res.writeHead(302, { location: '/files/1' }); res.end(); return
      case '/files/1': file(CSV, 'text/csv'); return
      case '/slow': setTimeout(() => file(CSV, 'text/csv'), 1_500); return
      case '/drip':
        res.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="drip.csv"' })
        res.write(CSV)
        setTimeout(() => res.end('0013,7\r\n'), 2_500)
        return
      case '/book': file(XLSX, 'application/octet-stream'); return
      case '/endless': file(null, 'text/csv'); return
      case '/away': res.writeHead(302, { location: 'https://parts.test/files/1' }); res.end(); return
      default: res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(PAGE)
    }
  }).listen(port, '127.0.0.1')
}

const root = path.join(dir, 'receive')
const site: BrowserSiteSetting = { host: 'op.test', level: 'write', assetHosts: [] }
const preview: BrowserWorkHooks = { holdWrite: async () => ({ kind: 'fail' }), neverRead: () => false }
const filesUnder = (at: string): string[] => (fs.existsSync(at) ? fs.readdirSync(at, { recursive: true }).map(String) : [])

app.whenReady().then(async () => {
  startSite()
  const shell = createBrowserWindowShell({ show: false, log: { warn: () => {} } })
  let opened = 0
  let again: BrowserShellWindow | null = null
  /** One window; `run`: whom the window is given to; `code`: what its button does; `press` false: the page does it by itself. */
  async function one(run: 'read' | 'read without a receiver' | 'write' | 'person', code: string, { press = true, thinks = 0, waits = 0, then, during }: { press?: boolean; /** How long the AI thinks after its press, in ms. */ thinks?: number; waits?: number; /** While a press is being done, a second after it. */ during?: (win: BrowserShellWindow, partition: string) => unknown; then?: (page: WebContents, js: (c: string) => Promise<unknown>, act: BrowserBrowseSurface['act']) => Promise<BrowserActResult | void> } = {}) {
    const files: ReceivedFile[] = []
    const real = createFileReceiver({ root, accepts: ['csv'], onFile: f => files.push(f), log: { info: () => {} } })
    /** Whether the window was ever told yes, and how often: a file taken but not asked for would otherwise go unseen. */
    let taken = 0
    const receiver: BrowserFileReceiver = { ...real, take: (...a) => { const yes = real.take(...a); taken += Number(yes); return yes } }
    const partition = browserPartition(`w${opened++}`, 'company-1', 'op.test')
    const win = shell.open({ partition, site, onClosed: () => {} })
    const page = win.webContents
    await new Promise<void>(resolve => { if (!page.isLoading() && page.getURL()) resolve(); else page.once('did-stop-loading', () => resolve()) })
    await page.loadURL('https://op.test/p')
    // A frame that goes away meanwhile may never answer.
    const js = (c: string): Promise<unknown> => (page.isDestroyed() ? Promise.resolve(null) : Promise.race([page.mainFrame.executeJavaScript(`${c}; 0`, true).catch(() => null), wait(3_000)]))
    if (run === 'person') receiver.open()
    else if (!(await win.browse.enter(() => false, run === 'write' ? preview : undefined, run === 'read without a receiver' ? undefined : receiver))) return 'not entered'
    const signal = new AbortController().signal
    const told: Array<string | null> = []
    if (press && run !== 'person') {
      await js(`document.getElementById('b').onclick = () => { ${code} }`)
      const ref = (await win.browse.snapshot())?.elements.find(e => e.name === 'go')?.ref
      if (ref === undefined) return 'no button'
      const acting = win.browse.act({ do: 'click', ref }, signal)
      if (during) { await wait(1_000); await during(win, partition) }
      told.push((await acting).download ?? null)
      await wait(thinks)
      for (let i = 0; i < waits; i++) told.push((await win.browse.act({ do: 'wait', seconds: 3 }, signal)).download ?? null)
    } else {
      await js(code)
      await wait(1_000)
    }
    if (then) { const last = await then(page, js, win.browse.act); if (last) told.push(last.download ?? null); await wait(1_000) }
    if (run !== 'person' && !win.webContents.isDestroyed()) await win.browse.leave()
    win.close()
    await wait(300)
    return { told, taken, got: files.map(f => [f.name, f.bytes.toString('utf8')]), left: filesUnder(root).filter(f => path.basename(f) === 'file'), downloads: filesUnder(path.join(dir, 'downloads')) }
  }
  const cases: Record<string, () => Promise<unknown>> = {
    link: () => one('read', `link('/export')`),
    madeByPage: () => one('read', 'made()'),
    slow: () => one('read', `setTimeout(() => link('/slow'), 1200)`, { waits: 1 }),
    excel: () => one('read', `link('/book')`),
    endless: () => one('read', `link('/endless')`),
    several: () => one('read', `made(); setTimeout(made, 50)`),
    away: () => one('read', `link('/away')`),
    byItself: () => one('read', 'made()', { press: false }),
    noReceiver: () => one('read without a receiver', 'made()'),
    write: () => one('write', 'made()'),
    person: () => one('person', 'made()'),
    // The AI thinks between its press and its wait: the file comes meanwhile, after the time, with another, or while it waits at last.
    thinking: () => one('read', 'setTimeout(made, 4000)', { thinks: 6_000, waits: 1 }),
    tooLate: () => one('read', 'setTimeout(made, 17000)', { thinks: 19_000, waits: 1 }),
    twoMeanwhile: () => one('read', 'setTimeout(made, 4000); setTimeout(made, 5000)', { thinks: 7_000, waits: 1 }),
    waitsAtLast: () => one('read', 'setTimeout(made, 19500)', { thinks: 16_500, waits: 2 }),
    // It came meanwhile, and the AI does something else.
    notWaitedFor: () => one('read', 'setTimeout(made, 4000)', { thinks: 6_000, then: (_page, _js, act) => act({ do: 'go', path: '/p' }, never()) }),
    waitAfterFile: () => one('read', 'made()', { then: async (_page, js, act) => { const w = act({ do: 'wait', seconds: 2 }, never()); await wait(500); await js('made()'); return w } }),
    // While the file is on its way: the window closed, the gate gone, the same person's window opened anew.
    closedMeanwhile: () => one('read', `link('/drip')`, { during: win => win.close() }),
    gateMeanwhile: () => one('read', `link('/drip')`, { during: win => win.webContents.debugger.detach() }),
    openedMeanwhile: () => one('read', `link('/drip')`, { during: (_win, partition) => { again = shell.open({ partition, site, onClosed: () => {} }) } }).finally(() => again?.close()),
// The press that brought nothing is over: with the AI's next action (a wait after that is not for it), or when the gate goes.
    nextAction: () => one('read', '0', { then: async (_page, js, act) => { await act({ do: 'go', path: '/p' }, never()); await js('made()'); const w = act({ do: 'wait', seconds: 2 }, never()); await wait(500); await js('made()'); return w } }),
    gateGone: () => one('read', '0', { then: async (page, js) => { page.debugger.detach(); await js('made()') } }),
  }
  const out: Record<string, unknown> = {}
  for (const [name, run] of Object.entries(cases)) { running = `${name} after ${JSON.stringify(out)}`; out[name] = await run() }
  writeResult(out)
  app.exit(0)
}).catch(error => { writeResult({ error: error instanceof Error ? error.stack : String(error) }); app.exit(1) })
