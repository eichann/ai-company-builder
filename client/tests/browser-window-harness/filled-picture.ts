// The Electron side of tests/browser-filled-picture-electron.test.ts: a write held on a fictional form in the app's real
// window (never shown), and the picture of it for the person's card. Writes `<BROWSER_TEST_DIR>/result.json`.
import { app, nativeImage } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { createBrowserWindowShell } from '../../electron/browser-window'
import { browserPartition } from '../../electron/features/browser/controller'
import type { FilledPicture } from '../../shared/browser-filled-picture'

const dir = process.env.BROWSER_TEST_DIR!
const port = Number(process.env.BROWSER_TEST_PORT)
// Never the app in front on the Mac it runs on.
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
app.commandLine.appendSwitch('host-rules', `MAP op.test 127.0.0.1:${port}`)
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.setPath('userData', path.join(dir, 'userData'))
// Only this harness trusts its own certificate, for the test host only (production code never sets a certificate check).
const certificate = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem')))
const fingerprint = `sha256/${crypto.createHash('sha256').update(certificate.raw).digest('base64')}`
app.on('session-created', s => s.setCertificateVerifyProc((r, cb) => cb(r.hostname === 'op.test' && r.certificate.fingerprint === fingerprint ? 0 : -3)))
const writeResult = (value: unknown) => {
  const file = path.join(dir, 'result.json')
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value))
  fs.renameSync(`${file}.tmp`, file)
}
const out: Record<string, unknown> = {}
setTimeout(() => { writeResult({ ...out, error: 'the harness timed out' }); app.exit(1) }, 100_000)

// The field is black and what stands in it is green: a secret's words are magenta. Which of them the picture has says what it shows.
const css = '<style>body{margin:0;background:#fff}.f{position:absolute;left:300px;width:240px;height:40px;box-sizing:border-box;border:0;background:#000;color:#0f0;font:30px/40px monospace}p{position:absolute;left:100px;margin:0}</style>'
const fields = (second: number) => `<p style="top:100px">氏名</p><input class="f" id="a" name="who" style="top:100px"><p style="top:${second}px">日付</p><input class="f" id="b" name="when" style="top:${second}px">`
const secret = '<p style="top:220px">暗証番号</p><input class="f" aria-label="暗証番号" name="pin" value="MMMMMMMM" style="top:220px;color:#f0f">'
const send = '<button type="submit" style="position:absolute;left:300px;top:300px">送る</button>'
/** A secret in a part no script of the page can look into, whose host has words of its own. */
const CLOSED = `<div id="c" style="position:absolute;left:0;top:0">見本</div>${send}</form><script>document.getElementById('c').attachShadow({mode:'closed'}).innerHTML=${JSON.stringify(css + secret).replace(/<\//g, '<\\/')}</script>`
const PAGES: Record<string, string> = {
  '/form': `${css}<form method="post" action="/save">${fields(160)}${secret}${send}</form>`,
  '/fetch': `${css}<form onsubmit="event.preventDefault();fetch('/save',{method:'POST',body:new URLSearchParams(new FormData(this))}).catch(()=>{})">${fields(160)}${secret}${send}</form>`,
  '/closed': `${css}<form onsubmit="event.preventDefault();fetch('/save',{method:'POST',body:new URLSearchParams(new FormData(this))}).catch(()=>{})">${fields(160)}${CLOSED}`,
  '/closed-form': `${css}<form method="post" action="/save">${fields(160)}${CLOSED}`,
  '/long': `${css}<form method="post" action="/save">${fields(1700)}${send}<div style="height:2400px"></div></form>`,
  '/long-secret': `${css}<form method="post" action="/save">${fields(1700)}${secret}${send}<div style="height:2400px"></div></form>`,
}
https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }, (req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(`<!doctype html><meta charset="utf-8"><title>架空の届け</title>${PAGES[String(req.url)] ?? ''}`)
}).listen(port, '127.0.0.1')

const shell = createBrowserWindowShell({ show: false, log: { warn: line => { console.log(String(line)) } } })
/** How many pixels of each colour a picture has, and how large it is. */
function colours(picture: FilledPicture) {
  if (picture === null || picture === 'failed') return picture
  const image = nativeImage.createFromBuffer(Buffer.from(picture.screen.base64, 'base64'))
  const { width, height } = image.getSize()
  const bits = image.toBitmap()
  const n = { black: 0, green: 0, cover: 0, line: 0, secret: 0 }
  for (let i = 0; i < bits.length; i += 4) {
    const [b, g, r] = [bits[i], bits[i + 1], bits[i + 2]]
    const near = (x: number, y: number, z: number) => Math.abs(r - x) + Math.abs(g - y) + Math.abs(b - z) < 45
    if (near(0, 0, 0)) n.black++
    else if (g > 150 && r < 110 && b < 110) n.green++
    else if (r > 150 && b > 150 && g < 110) n.secret++
    else if (near(0x71, 0x71, 0x7a)) n.cover++
    else if (near(0x6c, 0xb0, 0xea)) n.line++
  }
  const all = width * height
  return { width, height, missing: picture.missing, bytes: picture.screen.base64.length, share: Object.fromEntries(Object.entries(n).map(([k, v]) => [k, v / all])) }
}

async function scenario(at: string) {
  const win = shell.open({ partition: browserPartition('user-1', 'company-1', 'op.test'), site: { host: 'op.test', level: 'write', assetHosts: [] }, openedBy: 'ai', onClosed: () => {} })
  await win.whenLoaded!(new AbortController().signal)
  await win.webContents.loadURL(`https://op.test${at}`)
  let picture: FilledPicture | undefined
  let ms = 0
  let before = ''
  let after = ''
  // What the page is told while it is drawn: its size and where it stands.
  const shows = () => win.webContents.executeJavaScript('JSON.stringify([innerWidth, innerHeight, scrollX, scrollY, window.resized || 0])') as Promise<string>
  const entered = await win.browse.enter(() => false, {
    holdWrite: async held => {
      const from = performance.now()
      picture = await held.page!.picture!(new Set(['who', 'when', 'pin']))
      ms = Math.round(performance.now() - from)
      return { kind: 'fail' }
    },
    neverRead: () => false,
  })
  const go = () => new AbortController().signal
  await win.webContents.executeJavaScript(`addEventListener('resize', () => { window.resized = (window.resized || 0) + 1 }); 0`)
  for (const [name, text] of [['氏名', 'MMMMMMMM'], ['日付', 'WWWWWWWW']]) {
    const page = await win.browse.snapshot()
    const boxes = page!.elements.filter(e => e.role === 'textbox' && !e.name.includes('暗証'))
    const to = boxes[name === '氏名' ? 0 : 1]
    const r = await win.browse.act({ do: 'type', ref: to.ref, text }, go())
    if (r.outcome !== 'ok') throw new Error(`${at} ${name}: ${JSON.stringify(r)}`)
  }
  before = await shows()
  const page = await win.browse.snapshot()
  await win.browse.act({ do: 'click', ref: page!.elements.find(e => e.name === '送る')!.ref }, go())
  for (let i = 0; i < 100 && picture === undefined; i++) await new Promise(r => setTimeout(r, 50))
  after = await Promise.race([shows(), new Promise<string>(r => setTimeout(() => r('no answer'), 3_000))])
  await win.browse.leave()
  win.close()
  return { entered, ms, before, after, picture: picture === undefined ? 'never held' : colours(picture) }
}

app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  for (const at of ['form', 'fetch', 'closed', 'closed-form', 'long', 'long-secret']) out[at] = await scenario(`/${at}`)
  writeResult(out)
  app.exit(0)
}).catch(error => { writeResult({ ...out, error: error instanceof Error ? error.stack : String(error) }); app.exit(1) })
