// Try-out only, never for main: does the AI's press reach a window that is in plain sight and then put in the Dock?
import { app, BrowserWindow } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import type * as Shell from '../electron/browser-window'
import { browserPartition } from '../electron/features/browser/controller'
import type { BrowserPageSnapshot } from '../shared/browser-browse'

const dir = process.env.BROWSER_TEST_DIR!
const port = Number(process.env.BROWSER_TEST_PORT)
app.commandLine.appendSwitch('host-rules', `MAP op.test 127.0.0.1:${port}`)
app.setPath('userData', path.join(dir, 'userData'))
// Only this harness trusts its own certificate, for the test host only (production code never sets a certificate check).
const certificate = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem')))
const fingerprint = `sha256/${crypto.createHash('sha256').update(certificate.raw).digest('base64')}`
app.on('session-created', s => s.setCertificateVerifyProc((r, cb) => cb(r.hostname === 'op.test' && r.certificate.fingerprint === fingerprint ? 0 : -3)))
app.on('window-all-closed', () => {})
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const writeResult = (value: unknown) => {
  const file = path.join(dir, 'result.json')
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value))
  fs.renameSync(`${file}.tmp`, file)
}
let running = 'the start'
let since = performance.now()
setTimeout(() => { writeResult({ error: `the harness timed out at ${running}, ${Math.round((performance.now() - since) / 1000)} s into it` }); app.exit(1) }, 240_000)

/** Ends the run with every window gone. */
const giveUp = (why: string) => {
  for (const w of BrowserWindow.getAllWindows()) w.destroy()
  writeResult({ error: `${running}: ${why}` })
  app.exit(1)
}
const PAGE = `<!doctype html><meta charset="utf-8"><title>p</title><button onclick="window.pressed = (window.pressed || 0) + 1">go</button>
<label>name <input id="name"></label><script>window.frames_ = 0; (function paint() { window.frames_++; requestAnimationFrame(paint) })()</script>`

type How = string
const mark = (what: string) => console.log(`${Date.now()} ${what}`)
async function run(shell: ReturnType<typeof Shell.createBrowserWindowShell>, how: How) {
  const win = shell.open({ partition: browserPartition(how, 'company-1', 'op.test'), site: { host: 'op.test', level: 'write', assetHosts: [] }, openedBy: how.includes('person') ? 'person' : 'ai', onClosed: () => {} })
  const page = win.webContents
  const own = BrowserWindow.fromWebContents(page)!
  await win.whenLoaded!(new AbortController().signal)
  await wait(1000)
  const browse = win.browse!
  const enter = () => browse.enter(() => false)
  const seen: string[] = []
  for (const e of ['show', 'hide', 'focus', 'minimize', 'restore'] as const) own.on(e as never, () => seen.push(e))
  let entered = how.startsWith('dock-during') && await enter()
  if (how.includes('used')) { await enter(); await browse.leave() }
  let cover: BrowserWindow | null = null
  mark(`${how} put away`)
  if (how.startsWith('covered')) {
    const at = own.getBounds()
    cover = new BrowserWindow({ x: at.x - 60, y: at.y - 40, width: at.width + 120, height: at.height + 100, frame: false, backgroundColor: '#ffffff' })
    await cover.loadURL('data:text/html,cover')
  } else if (!how.startsWith('open')) {
    own.minimize()
    for (let i = 0; i < 50 && !own.isMinimized(); i++) await wait(100)
  }
  await wait(2000)
  mark(`${how} AI starts`)
  const minimized = own.isMinimized()
  if (!how.startsWith('dock-during')) entered = await enter()
  await wait(1000)

  const stop = new AbortController().signal
  const read = async () => (await browse.snapshot())!
  const ref = (p: BrowserPageSnapshot, name: string) => p.elements.find(e => e.name.includes(name))!.ref
  const js = (code: string): Promise<unknown> => Promise.race([page.executeJavaScript(code), wait(4000).then(() => 'no answer')])
  const first = await read()
  const picture = (await browse.screenshot!(first))?.data.length ?? 0
  const press = (await browse.act({ do: 'click', ref: ref(first, 'go') }, stop)).outcome
  const type = (await browse.act({ do: 'type', ref: ref(await read(), 'name'), text: 'こんにちは' }, stop)).outcome
  const waited = (await browse.act({ do: 'wait', seconds: 1 }, stop)).outcome
  const before = await js('window.frames_')
  await wait(1000)
  const result = {
    entered, minimized, picture, press, type, waited, pressed: await js('window.pressed'), typed: await js('document.getElementById("name").value'),
    painted: Number(await js('window.frames_')) > Number(before), minimizedAfter: own.isMinimized(), opacity: own.getOpacity(), seen,
  }
  await browse.leave()
  mark(`${how} end`)
  own.destroy()
  cover?.destroy()
  return result
}

void app.whenReady().then(async () => {
  const tls = { key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }
  https.createServer(tls, (_req, res) => { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(PAGE) }).listen(port, '127.0.0.1')
  const code = process.env.CODE!
  const { createBrowserWindowShell } = await import(code === 'before' ? '../electron/browser-window' : code === 'B' ? '../electron/browser-window.b' : code === 'C' ? '../electron/browser-window.c' : '../electron/browser-window.a') as typeof Shell
  const shell = createBrowserWindowShell({ log: { warn: () => {} } })
  const out: Record<string, unknown> = {}
  for (const how of ['open', 'dock-before-1', 'dock-before-2', 'dock-before-person', 'dock-before-used', 'dock-during', 'covered']) {
    running = how
    since = performance.now()
    out[how] = await Promise.race([run(shell, how).catch((e: unknown) => ({ failed: String(e) })), wait(30_000).then(() => ({ failed: 'over 30 s' }))])
    for (const w of BrowserWindow.getAllWindows()) w.destroy()
    console.log(`RESULT ${code} ${how} ${JSON.stringify(out[how])}`)
  }
  writeResult(out)
  app.exit(0)
}).catch((e: unknown) => { writeResult({ error: `${running}: ${String((e as Error)?.stack ?? e)}` }); app.exit(1) })
