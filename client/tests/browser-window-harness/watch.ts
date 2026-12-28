// The Electron side of tests/browser-watch-electron.test.ts: a fictional site in the window the app really shows, taken by
// the AI while the person types in ACB, then watched. The person's own click and key are the system's (posted to the screen,
// not into a page). Writes `<BROWSER_TEST_DIR>/result.json`.
import { app, BrowserWindow, nativeImage } from 'electron'
import { execFileSync } from 'node:child_process'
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
const certificate = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem')))
const fingerprint = `sha256/${crypto.createHash('sha256').update(certificate.raw).digest('base64')}`
app.on('session-created', s => s.setCertificateVerifyProc((r, cb) => cb(r.hostname === 'op.test' && r.certificate.fingerprint === fingerprint ? 0 : -3)))
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const writeResult = (value: unknown) => {
  const file = path.join(dir, 'result.json')
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value))
  fs.renameSync(`${file}.tmp`, file)
}
setTimeout(() => { writeResult({ error: 'the harness timed out' }); app.exit(1) }, 200_000)

const PAGE = `<!doctype html><meta charset="utf-8"><title>架空の受付</title><style>body{margin:0;background:#fff;font-size:20px}button{position:absolute;left:120px;top:160px;width:200px;height:60px}#list{left:700px;top:400px}dialog{width:600px;height:300px;border:0}dialog::backdrop{background:rgb(0 0 0/.5)}input{position:absolute;left:60px;top:120px;width:300px;height:40px;outline:none}</style>
<button id="list">一覧</button><button id="open">確かめる</button><dialog><input aria-label="件名"></dialog><script>document.getElementById('open').onclick=()=>document.querySelector('dialog').showModal();window.seen={down:0,key:0,clicks:[]};addEventListener('mousedown',e=>{seen.down++;seen.clicks.push([e.clientX,e.clientY,e.isTrusted,e.target.tagName])},true);addEventListener('keydown',()=>seen.key++,true)</script>`
https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }, (_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(PAGE)
}).listen(port, '127.0.0.1')
app.on('window-all-closed', () => {})

/**
 * The person's own press and key, as the system delivers them. Pressed twice, a while apart: a Mac gives a window that has
 * not the keyboard no first press, only the keyboard — one press alone would reach no page, covered or not.
 */
function personPresses(x: number, y: number) {
  execFileSync('osascript', ['-l', 'JavaScript', '-e', `ObjC.import('CoreGraphics')
const at = { x: ${x}, y: ${y} }
const mouse = type => { $.CGEventPost(0, $.CGEventCreateMouseEvent($(), type, at, 0)); delay(0.1) }
for (let i = 0; i < 2; i++) { mouse(5); mouse(1); mouse(2); delay(0.8) }
for (const down of [true, false]) { $.CGEventPost(0, $.CGEventCreateKeyboardEvent($(), 0, down)); delay(0.1) }`])
}

async function main() {
  await app.whenReady()
  const acb = new BrowserWindow({ x: 0, y: 40, width: 300, height: 500, show: true })
  await acb.loadURL('data:text/html,<input autofocus>')
  app.focus({ steal: true })
  acb.focus()
  await wait(1000)
  const answer: Record<string, unknown> = { typing: BrowserWindow.getFocusedWindow() === acb }
  const shell = createBrowserWindowShell({ log: { warn: () => {} }, appWindow: () => acb })
  const handle = shell.open({ partition: browserPartition('watch', 'company-1', 'op.test'), site: { host: 'op.test', level: 'write', assetHosts: [] }, openedBy: 'ai', onClosed: () => {} })
  const contents = handle.webContents
  await new Promise<void>(resolve => { contents.once('did-stop-loading', () => resolve()) })
  await wait(800)
  const win = BrowserWindow.fromWebContents(contents)!
  const seen = () => contents.executeJavaScript('({ ...seen, width: innerWidth, height: innerHeight, shown: document.visibilityState })') as Promise<Record<string, unknown>>
  answer.before = await seen()
  acb.focus()
  await wait(500)
  /** The window as the person sees it, off the screen itself: how much of the light is along its edges, and around a point of the page. */
  const pictures: Record<string, string> = {}
  const lit = (bitmap: Buffer, size: { width: number; height: number }, scale: number, x: number, y: number, half: number) => {
    let n = 0
    for (let py = Math.max(0, Math.round((y - half) * scale)); py < Math.min(size.height, (y + half) * scale); py++) {
      for (let px = Math.max(0, Math.round((x - half) * scale)); px < Math.min(size.width, (x + half) * scale); px++) {
        const i = (py * size.width + px) * 4
        if (bitmap[i]! - bitmap[i + 2]! > 100) n++
      }
    }
    return Math.round(n / (scale * scale))
  }
  const look = async (name: string, at: { x: number; y: number }) => {
    const b = win.getContentBounds()
    const file = path.join(dir, `${name}.png`)
    execFileSync('screencapture', ['-x', `-R${b.x},${b.y},${b.width},${b.height}`, file])
    const image = nativeImage.createFromPath(file)
    const size = image.getSize()
    const bitmap = image.toBitmap()
    const scale = size.width / b.width
    pictures[name] = image.resize({ width: 1000 }).toJPEG(80).toString('base64')
    const edges = [[4, b.height / 2], [b.width - 4, b.height / 2], [b.width / 2, 4]] as const
    return { edges: edges.map(([x, y]) => lit(bitmap, size, scale, x, y, 4)), pointer: lit(bitmap, size, scale, at.x + 10, at.y + 14, 24), away: lit(bitmap, size, scale, 300, 500, 40) }
  }
  const middleOf = (selector: string) => contents.executeJavaScript(`(r => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 }))(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect())`) as Promise<{ x: number; y: number }>
  let left = 0
  const watching = setInterval(() => { if (BrowserWindow.getFocusedWindow() !== acb) left++ }, 20)

  answer.entered = await handle.browse.enter(() => false)
  answer.covered = { layers: win.contentView.children.length, focusable: win.isFocusable() }
  const signal = new AbortController().signal
  const press = async (name: string) => {
    const button = (await handle.browse.snapshot())!.elements.find(e => e.name === name)!
    return handle.browse.act({ do: 'click', ref: button.ref }, signal)
  }
  await wait(800)
  const shown: Record<string, unknown> = {}
  const size = win.getContentSize()
  shown.start = await look('start', { x: size[0]! / 2, y: size[1]! / 2 })
  // Nobody asked to watch yet.
  await press('一覧')
  await wait(1200)
  shown.unwatched = await look('unwatched', await middleOf('#list'))

  handle.focus()
  await wait(1500)
  answer.asked = { visible: win.isVisible(), focused: win.isFocused(), left }
  // Between two actions it is where the last one was.
  shown.stays = await look('stays', await middleOf('#list'))

  const before = await seen()
  const pressed = await press('確かめる')
  await wait(1200)
  const now = await seen()
  answer.pressed = { outcome: pressed.outcome, ...now, down: Number(now.down) - Number(before.down), clicks: (now.clicks as unknown[]).slice(-1), left }
  shown.pressed = await look('pressed', await middleOf('#open'))

  // Into a field of the page's own modal dialog, which is over everything else the page holds.
  const field = (await handle.browse.snapshot())!.elements.find(e => e.name === '件名')!
  answer.typed = (await handle.browse.act({ do: 'type', ref: field.ref, text: '備品の購入' }, signal)).outcome
  await wait(1200)
  shown.dialog = await look('dialog', await middleOf('input'))
  answer.shown = shown
  answer.pictures = pictures

  // What the AI is shown of it: nothing of the light, anywhere in the picture.
  const shot = (await handle.browse.screenshot((await handle.browse.snapshot())!))!
  const picture = nativeImage.createFromBuffer(Buffer.from(shot.data))
  answer.aiSees = lit(picture.toBitmap(), picture.getSize(), 1, shot.width / 2, shot.height / 2, shot.width)

  const bounds = win.getContentBounds()
  const at = { x: bounds.x + 500, y: bounds.y + 300 }
  const beforePerson = await seen()
  personPresses(at.x, at.y)
  await wait(800)
  const during = await seen()
  answer.personWhileAi = { down: Number(during.down) - Number(beforePerson.down), key: Number(during.key) - Number(beforePerson.key), focused: win.isFocused(), appKeeps: BrowserWindow.getFocusedWindow() === acb }
  clearInterval(watching)

  await handle.browse.leave()
  await wait(1000)
  answer.after = { layers: win.contentView.children.length, focusable: win.isFocusable() }
  // The same press reaches the page once it is the person's again: it was the layer that kept it out, not the test.
  personPresses(at.x, at.y)
  await wait(800)
  const after = await seen()
  answer.personAfter = { down: Number(after.down), key: Number(after.key) }
  handle.close()
  return answer
}

main().then(r => { writeResult(r); app.exit(0) }, (error: unknown) => { writeResult({ error: error instanceof Error ? error.stack : String(error) }); app.exit(1) })
