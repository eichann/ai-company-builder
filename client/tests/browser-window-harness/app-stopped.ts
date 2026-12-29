// The Electron side of tests/browser-app-stopped-electron.test.ts: a fictional page whose buttons each do something the
// app stops, pressed by the window's own actions; the results as the operator gets them. Writes `<BROWSER_TEST_DIR>/result.json`.
import { app, BrowserWindow } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { createBrowserWindowShell } from '../../electron/browser-window'
import { browserPartition } from '../../electron/features/browser/controller'

const dir = process.env.BROWSER_TEST_DIR!
const port = Number(process.env.BROWSER_TEST_PORT)
app.commandLine.appendSwitch('host-rules', `MAP op.test 127.0.0.1:${port}`)
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.setPath('userData', path.join(dir, 'userData'))
// Only this harness trusts its own certificate, for the test host only (production code never sets a certificate check).
const certificate = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem')))
const fingerprint = `sha256/${crypto.createHash('sha256').update(certificate.raw).digest('base64')}`
app.on('session-created', s => s.setCertificateVerifyProc((r, cb) => cb(r.hostname === 'op.test' && r.certificate.fingerprint === fingerprint ? 0 : -3)))
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const writeResult = (value: unknown) => {
  const file = path.join(dir, 'result.json')
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value))
  fs.renameSync(`${file}.tmp`, file)
}
setTimeout(() => { writeResult({ error: 'the harness timed out' }); app.exit(1) }, 150_000)

const PAGE = `<!doctype html><meta charset="utf-8"><title>架空の台帳</title>
<p><button onclick="window.open('https://other.test/secret-words')">別の窓で見る</button></p>
<p><a href="/ledger.csv" download>台帳を保存</a></p>
<p><a href="https://other.test/secret-words">よその案内</a></p>
<p><button onclick="fetch('https://other.test/a',{method:'POST'}).catch(()=>{});fetch('https://other.test/b',{method:'POST'}).catch(()=>{})">為替を読む</button></p>
<p><button onclick="document.getElementById('f').click()">資料を選ぶ</button><input id="f" type="file" style="display:none"></p>
<p><button onclick="fetch('/search',{method:'POST',body:'q=1'}).catch(()=>{});fetch('/search',{method:'POST',body:'q=2'}).catch(()=>{})">しらべる</button></p>
<p><button onclick="document.title='x'">なにもしない</button></p>
<iframe src="https://other.test/frame"></iframe>`
const posts: string[] = []
https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }, (req, res) => {
  if (req.method === 'POST') posts.push(String(req.url))
  const csv = req.url === '/ledger.csv'
  res.writeHead(200, { 'content-type': csv ? 'text/csv' : 'text/html; charset=utf-8', ...(csv ? { 'content-disposition': 'attachment' } : {}) })
  res.end(csv ? 'a,b' : PAGE)
}).listen(port, '127.0.0.1')

app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  const shell = createBrowserWindowShell({ show: false, log: { warn: () => {} } })
  const win = shell.open({ partition: browserPartition('user-1', 'company-1', 'op.test'), site: { host: 'op.test', level: 'read', assetHosts: [] }, onClosed: () => {} })
  await new Promise<void>(resolve => { if (!win.webContents.isLoading() && win.webContents.getURL()) resolve(); else win.webContents.once('did-stop-loading', () => resolve()) })
  await win.browse.enter(() => false)
  await wait(1000)
  const clean = win.browse.pageClean()
  const signal = new AbortController().signal
  const told: Record<string, unknown> = {}
  const press = async (name: string) => {
    const el = (await win.browse.snapshot())?.elements.find(e => e.name === name)
    const r = el ? await win.browse.act({ do: 'click', ref: el.ref }, signal) : null
    // What a busy machine tells a moment later comes with the next action.
    const later = r?.appStopped ? undefined : (await win.browse.act({ do: 'wait', seconds: 2 }, signal)).appStopped
    return r?.appStopped ?? later ?? null
  }
  for (const name of ['別の窓で見る', '台帳を保存', 'よその案内', '為替を読む', '資料を選ぶ', 'しらべる', 'なにもしない']) told[name] = await press(name)
  told['為替を読む（2回目）'] = await press('為替を読む')
  await wait(500)
  writeResult({ clean, told, posts, windows: BrowserWindow.getAllWindows().length })
  app.exit(0)
}).catch(error => { writeResult({ error: error instanceof Error ? error.stack : String(error) }); app.exit(1) })
