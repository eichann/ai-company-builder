// The Electron side of tests/browser-other-site-electron.test.ts: a fictional payment site whose link opens a receipt on
// another site's host, pressed by the window's own actions, and the receipt then received in that site's own window by the
// app's real receiver. Writes `<BROWSER_TEST_DIR>/result.json`.
import { app, BrowserWindow } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { createBrowserWindowShell } from '../../electron/browser-window'
import { startDownloadsIn } from '../../electron/electron-adapter'
import { browserPartition } from '../../electron/features/browser/controller'
import { createFileReceiver, createReceiveStore } from '../../electron/features/browser/receive-file'

const dir = process.env.BROWSER_TEST_DIR!
const port = Number(process.env.BROWSER_TEST_PORT)
const HOSTS = ['pay.test', 'bill.test']
app.commandLine.appendSwitch('host-rules', HOSTS.map(h => `MAP ${h} 127.0.0.1:${port}`).join(', '))
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.setPath('userData', path.join(dir, 'userData'))
const certificate = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem')))
const fingerprint = `sha256/${crypto.createHash('sha256').update(certificate.raw).digest('base64')}`
app.on('session-created', s => s.setCertificateVerifyProc((r, cb) => cb(HOSTS.includes(r.hostname) && r.certificate.fingerprint === fingerprint ? 0 : -3)))
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const writeResult = (value: unknown) => {
  const file = path.join(dir, 'result.json')
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value))
  fs.renameSync(`${file}.tmp`, file)
}
setTimeout(() => { writeResult({ error: 'the harness timed out' }); app.exit(1) }, 120_000)
process.on('uncaughtException', e => { writeResult({ error: String(e.stack) }); app.exit(1) })
app.on('window-all-closed', () => {})

const store = createReceiveStore({ root: path.join(dir, 'received'), mine: true, enclosed: { mayHold: () => true, beforeUnenclosed: () => {} } })
startDownloadsIn(store.first!)

const html = (body: string) => `<!doctype html><meta charset="utf-8">${body}`
const got: string[] = []
https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }, (req, res) => {
  const at = String(req.url)
  got.push(`${req.method} ${req.headers.host}${at}`)
  req.resume()
  if (at === '/receipt.pdf') { res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="receipt.pdf"' }); res.end('%PDF-1.4 fictional receipt'); return }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  if (req.headers.host === 'pay.test') { res.end(html('<title>支払い</title><a href="https://bill.test/receipt?no=7" target="_blank">領収書を開く</a>')); return }
  // That site's start page moves to a host that is not listed, as a site's own top may: the window of one read never asks for it.
  if (at === '/') { res.writeHead(302, { location: 'https://elsewhere.test/login' }); res.end(); return }
  // The receipt's page sends on its own as it opens: nothing of that may arrive.
  res.end(html(`<title>領収書</title><a href="/receipt.pdf">ダウンロード</a><script>if(location.pathname==='/receipt'){fetch('/sent-on-load',{method:'POST',body:'1'}).catch(()=>{});setTimeout(()=>fetch('/sent-later',{method:'POST',body:'1'}).catch(()=>{}),1500)}</script>`))
}).listen(port, '127.0.0.1')

const site = (host: string) => ({ host, level: 'write' as const, assetHosts: [] })

app.whenReady().then(async () => {
  const shell = createBrowserWindowShell({ show: false, log: { warn: () => {} } })
  const signal = new AbortController().signal
  const press = async (win: ReturnType<typeof shell.open>, name: string) => {
    const el = (await win.browse.snapshot())?.elements.find(e => e.name === name)
    return el ? (await win.browse.act({ do: 'click', ref: el.ref }, signal)).outcome : 'not found'
  }
  const asked: string[] = []
  const pay = shell.open({ partition: browserPartition('user', 'company', 'pay.test'), site: site('pay.test'), openedBy: 'ai', onClosed: () => {}, onElsewhere: url => asked.push(url) })
  await pay.whenLoaded?.(signal)
  if (!(await pay.browse.enter(() => false))) throw new Error('pay: not entered')
  const pressed = await press(pay, '領収書を開く')
  await wait(1000)
  await pay.browse.leave()
  const afterPay = { pressed, asked: [...asked], billAsked: got.filter(g => g.includes('bill.test')), windows: BrowserWindow.getAllWindows().length }

  let address: string | null = asked[0] ?? null
  const bill = shell.open({ partition: browserPartition('user', 'company', 'bill.test'), site: site('bill.test'), openedBy: 'ai', onClosed: () => {}, startAt: () => { const a = address; address = null; return a } })
  await bill.whenLoaded?.(signal)
  const read: string[] = []
  const { door, outcome } = createFileReceiver({
    store, companyId: 'company', accepts: ['pdf'], signal, current: () => true, timeLeft: () => 300_000, log: { info: () => {} },
    use: async file => { for await (const piece of file.read()) read.push(piece.toString('latin1')); return true },
  })
  if (!(await bill.browse.enter(() => false, undefined, door))) throw new Error('bill: not entered')
  const downloaded = await press(bill, 'ダウンロード')
  const said = await outcome()
  await wait(2000)
  await bill.browse.leave()
  await wait(1000)
  writeResult({ afterPay, downloaded, said, read: read.join(''), posts: got.filter(g => g.startsWith('POST')), receipt: got.includes('GET bill.test/receipt?no=7'), top: got.includes('GET bill.test/'), windows: BrowserWindow.getAllWindows().length })
  app.exit(0)
}).catch(e => { writeResult({ error: String(e.stack) }); app.exit(1) })
