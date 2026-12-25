// The Electron side of browser-held-window-electron.test.ts: the app's own window, controller and recordings over the two
// made-up sites, one scenario a run (`HELD_SCENARIO`), its answer in `<HELD_DIR>/result.json`. The windows are never shown.
import { app, BrowserWindow, session } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createBrowserWindowShell } from '../../electron/browser-window'
import { browserPartition, createBrowserController } from '../../electron/features/browser/controller'
import { createBrowserRecordings } from '../../electron/features/browser/recording'
import { SITES } from './sites'

const dir = process.env.HELD_DIR!
const scenario = JSON.parse(process.env.HELD_SCENARIO!) as { host: string; kind: 'show' | 'login' | 'broken' | 'ways' | 'attach' | 'relay' | 'other-kind' }
app.commandLine.appendSwitch('host-rules', `MAP *.test 127.0.0.1:${process.env.HELD_PORT}`)
app.setPath('userData', path.join(dir, 'userData'))
const certificate = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem')))
const fingerprint = `sha256/${crypto.createHash('sha256').update(certificate.raw).digest('base64')}`
app.on('session-created', s => s.setCertificateVerifyProc((r, cb) => cb(SITES.some(x => x.host === r.hostname) && r.certificate.fingerprint === fingerprint ? 0 : -3)))
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const until = async (ok: () => boolean, ms = 8000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await wait(20); return ok() }
const finish = (value: unknown, code = 0) => { fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(value)); app.exit(code) }

async function main() {
  const site = SITES.find(s => s.host === scenario.host)!
  const answers = scenario.kind !== 'show' ? [] : site.presses.map(p => p.answer === 'pass')
  let asked = 0
  const questions: unknown[] = []
  const shell = createBrowserWindowShell({
    show: false, log: { warn() {} },
    askSend: async (_win, about, signal) => {
      asked++
      questions.push(about)
      if (scenario.kind === 'ways' && questions.length > 1) return new Promise(resolve => signal.addEventListener('abort', () => resolve(true)))
      await wait(400)
      return answers.shift() ?? false
    },
  })
  let handle: ReturnType<typeof shell.open> | null = null
  const controller = createBrowserController({ shell: { ...shell, open: spec => (handle = shell.open(spec)) }, userId: () => 'user-1', log: { warn() {} } })
  controller.policyAnswered('company-1', { browser: { mode: 'on', sites: [{ host: site.host, level: 'write', assetHosts: [] }] }, sandbox: { mode: 'off' } } as never)
  const sent: unknown[] = []
  const recordings = createBrowserRecordings({
    windows: controller, userId: () => 'user-1', mayRecord: () => true, changed: () => {},
    api: { send: async (_c, body) => { sent.push(body); return { kind: 'ok', draft: null } } },
  })
  const ordinary = session.fromPartition(browserPartition('user-1', 'company-1', site.host))
  if (scenario.kind !== 'login') await ordinary.cookies.set({ url: `https://${site.host}/`, name: 'sid', value: '1', secure: true, httpOnly: true, path: '/' })
  // Not the site's: never carried along. One the site is sent only under a path is.
  if (scenario.kind === 'show') {
    await ordinary.cookies.set({ url: 'https://other.test/', name: 'other', value: '1', secure: true })
    await ordinary.cookies.set({ url: `https://${site.host}/deep/`, name: 'deep', value: '1', secure: true, path: '/deep' })
  }
  // A hook that lets everything by: the window must find that out by itself.
  if (scenario.kind === 'broken') app.on('browser-window-created', (_e, w) => { w.webContents.once('did-finish-load', () => w.webContents.session.webRequest.onBeforeRequest((_d, cb) => cb({}))) })
  const state = () => { const v = recordings.view('company-1'); return v.state === 'recording' ? `recording${v.held ? ' held' : ''}` : v.state }
  const started = await recordings.startHeld('company-1', site.host, null)
  const first = state()
  if (scenario.kind === 'broken') { await wait(500); finish({ first, ok: started.ok, message: started.ok ? null : started.message, windows: BrowserWindow.getAllWindows().length }); return }
  if (!started.ok) { finish({ first, message: started.message }); return }
  const page = () => BrowserWindow.getAllWindows()[0].webContents
  const js = (code: string) => page().executeJavaScript(code, true) as Promise<unknown>
  const press = async (id: string) => {
    const [x, y] = await js(`(() => { const b = document.getElementById('${id}').getBoundingClientRect(); return [Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2)] })()`) as [number, number]
    page().sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
    page().sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
    await wait(300)
  }
  // Electron's insertText now and then says the frame is gone though the page did not move: the same typing from inside the page.
  const type = (text: string) => page().insertText(text).catch(() => js(`document.execCommand('insertText', false, ${JSON.stringify(text)})`))
  const title = () => BrowserWindow.getAllWindows()[0].getTitle()
  if (scenario.kind === 'other-kind') {
    await page().loadURL(`https://${site.host}/ways`)
    await wait(500)
    js(`go('transport', '')`).catch(() => {})
    await until(() => state() === 'none')
    await wait(300)
    const v = recordings.view('company-1')
    finish({ first, state: v.state, message: v.state === 'none' ? v.message : null, windows: BrowserWindow.getAllWindows().length })
    return
  }
  if (scenario.kind === 'login') {
    const titles = [title()]
    // Connections the page would keep from before it is held.
    await js(`new SharedWorker('/shared.js'); new WebSocket('wss://' + location.host + '/ways/socket'); 0`)
    await wait(1500)
    await press('pw')
    await type('x')
    await press('in')
    await wait(1500)
    const before = state()
    await recordings.begin('company-1')
    titles.push(title())
    finish({ first, before, after: state(), titles, text: String(await js('document.body.innerText')) })
    return
  }
  if (scenario.kind === 'ways') {
    await page().loadURL(`https://${site.host}/ways`)
    await wait(700)
    // The site's setting read again on the way: the route made anew keeps what the window lets out.
    handle!.updateSite({ host: site.host, level: 'write', assetHosts: ['other.test'] })
    await wait(300)
    for (const way of ['fetch', 'xhr', 'keepalive', 'beacon', 'frame', 'worker', 'socket', 'sharedSocket', 'workerSocket', 'form']) { js(`go('${way}', '${way}')`).catch(() => {}); await wait(500) }
    let tried: string[] = []
    for (const end = Date.now() + 8000; tried.length < 3 && Date.now() < end; await wait(100)) tried = (await js('window.tried') as string[]).sort()
    const noted = recordings.view('company-1').notes
    // A part the recording knows nothing of, right after a named button: asked about without that button's words.
    await press('tab')
    await press('plain')
    await until(() => asked > 0)
    const elsewhere = questions[0]
    asked = 0
    // One more, asked about and still waiting as the window goes.
    await page().loadURL(`https://${site.host}/`)
    for (const f of site.fields) { await press(f.id); await type(f.value) }
    await press(site.presses[0].id)
    const waiting = await until(() => asked > 0)
    BrowserWindow.getAllWindows()[0].destroy()
    await wait(1500)
    finish({ first, waiting, tried, noted, elsewhere, state: state() })
    return
  }
  if (scenario.kind === 'attach') {
    await page().loadURL(`https://${site.host}/attach`)
    await wait(500)
    await press('title')
    await type('見積')
    // A file on disk, as a person picks one.
    fs.writeFileSync(path.join(dir, 'quote.pdf'), '%PDF-1.4 made up')
    const { root } = await page().debugger.sendCommand('DOM.getDocument') as { root: { nodeId: number } }
    const { nodeId } = await page().debugger.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '#file' }) as { nodeId: number }
    await page().debugger.sendCommand('DOM.setFileInputFiles', { nodeId, files: [path.join(dir, 'quote.pdf')] })
    const picked = await js('document.getElementById("file").files.length')
    for (const id of ['page', 'go']) { await press(id); await wait(1500) }
    await recordings.stop('company-1')
    await recordings.send('company-1')
    finish({ first, asked, picked, sent: sent[0] })
    return
  }
  if (scenario.kind === 'relay') {
    await page().loadURL(`https://${site.host}/relayed`)
    await wait(1500)
    await press('title')
    await type('見積')
    // Again and again: a press and its send race to the app, and each send must find its press.
    for (let i = 1; i <= 8; i++) { await press('go'); await until(() => asked >= i); await wait(900) }
    await recordings.stop('company-1')
    await recordings.send('company-1')
    finish({ first, asked, questions, sent: sent[0] })
    return
  }
  const held = page().session
  const carried = (await held.cookies.get({})).map(c => c.name).sort()
  const said = title()
  await page().loadURL(`https://${site.host}${site.start}`)
  await wait(500)
  for (const f of site.fields) { await press(f.id); await type(f.value); await wait(200) }
  if (site.automatic.length > 0) await wait(6000)
  for (const p of site.presses) { const before = asked; await press(p.id); await until(() => asked > before); await wait(1500) }
  await recordings.stop('company-1')
  const view = recordings.view('company-1')
  await recordings.send('company-1')
  await wait(500)
  finish({
    first, asked, questions, carried, title: said, lines: view.state === 'review' ? view.lines.map(l => `${l.kind} ${l.text}`) : view, sent: sent[0], windows: BrowserWindow.getAllWindows().length,
    heldCookies: (await held.cookies.get({})).length, ordinaryCookies: (await ordinary.cookies.get({})).length,
  })
}
app.on('window-all-closed', () => {})
app.whenReady().then(main).catch(error => { finish({ error: error instanceof Error ? error.stack : String(error) }, 1) })
