// Measurement: with a user-origin style over frame elements, what input and what pixels still reach a frame.
import { app, BrowserWindow } from 'electron'
import https from 'node:https'
import { port, prepare, tls, wait } from './common'

prepare(['op.test', 'other.test'])
const hits: string[] = []
const RULE = 'iframe,frame,object,embed,fencedframe{visibility:hidden!important;pointer-events:none!important;transition:none!important}'
const listen = (name: string) => `<script>
const say = t => { new Image().src = 'https://other.test/hit?f=${name}&t=' + t + '&n=' + Math.random() }
for (const t of ['mousedown','mouseup','keydown','beforeinput','focus','dragenter','dragover','drop','wheel','paste','pointerover']) addEventListener(t, () => say(t), true)
say('loaded')
</script>`
const child = (name: string) => `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#f00;height:400px"><input style="width:90%;height:60px">${listen(name)}</body>`
const at = (x: number, y: number) => `position:absolute;left:${x}px;top:${y}px;width:300px;height:120px;border:0`
const SPOTS: Record<string, [number, number]> = { plain: [150, 120], shadow: [470, 120], nested: [790, 120], opaque: [150, 260], hostile: [470, 260], object: [790, 260], popover: [150, 420], dialog: [470, 420] }
const MAIN = `<!doctype html><meta charset="utf-8"><body style="margin:0">
<input id="first" style="position:absolute;left:10px;top:10px"><div id="drag" draggable="true" style="position:absolute;left:300px;top:10px;width:80px;height:30px;background:#000">d</div>
<iframe id="plain" src="https://other.test/child?f=plain" style="${at(0, 60)}"></iframe>
<div id="host"></div>
<iframe id="nested" src="/wrap" style="${at(640, 60)}"></iframe>
<iframe id="opaque" sandbox="allow-scripts" style="${at(0, 200)}"></iframe>
<iframe id="hostile" src="https://other.test/child?f=hostile" style="${at(320, 200)}; transition: visibility 1000s, pointer-events 1000s; visibility: visible !important; pointer-events: auto !important"></iframe>
<object id="object" data="https://other.test/child?f=object" style="${at(640, 200)}"></object>
<iframe id="popover" popover="manual" src="https://other.test/child?f=popover" style="margin:0;${at(0, 360)}"></iframe>
<dialog id="dialog" style="margin:0;padding:0;border:0;${at(320, 360)}"><iframe src="https://other.test/child?f=dialog" style="width:300px;height:120px;border:0"></iframe></dialog>
<script>
document.getElementById('opaque').srcdoc = ${JSON.stringify(child('opaque')).replace(/</g, '\\u003c')}
const root = document.getElementById('host').attachShadow({ mode: 'closed' })
root.innerHTML = '<iframe src="https://other.test/child?f=shadow" style="${at(320, 60)}"></iframe>'
window.__frames = () => [...document.querySelectorAll('iframe,object'), root.querySelector('iframe')]
</script></body>`

https.createServer(tls, (req, res) => {
  const url = new URL(req.url ?? '/', 'https://x')
  if (url.pathname === '/hit') { hits.push(`${url.searchParams.get('f')}:${url.searchParams.get('t')}`); res.end(); return }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  if (url.pathname === '/child') res.end(child(url.searchParams.get('f') ?? ''))
  else if (url.pathname === '/wrap') res.end(`<!doctype html><body style="margin:0"><iframe src="https://other.test/child?f=nested" style="width:300px;height:120px;border:0"></iframe>`)
  else res.end(MAIN)
}).listen(port, '127.0.0.1')

app.whenReady().then(async () => {
  for (const phase of ['open', 'styled']) {
    const win = new BrowserWindow({ show: false, width: 1000, height: 700, useContentSize: true, webPreferences: { partition: phase, sandbox: true } })
    const page = win.webContents
    await page.loadURL('https://op.test/')
    await wait(1500)
    await page.executeJavaScript(`document.getElementById('popover').showPopover(); document.getElementById('dialog').show(); 1`, true)
    if (phase === 'styled') await page.insertCSS(RULE, { cssOrigin: 'user' })
    page.debugger.attach('1.3')
    await wait(1500)
    hits.length = 0
    const js = (code: string) => page.executeJavaScript(code, true)
    const focused = () => (page.focusedFrame && page.focusedFrame !== page.mainFrame ? 'FRAME' : 'main')
    const report: Record<string, unknown> = {}
    const key = async () => {
      page.sendInputEvent({ type: 'keyDown', keyCode: 'a' }); page.sendInputEvent({ type: 'char', keyCode: 'a' }); page.sendInputEvent({ type: 'keyUp', keyCode: 'a' })
      await page.debugger.sendCommand('Input.insertText', { text: 'z' }).catch(() => {})
      await wait(100)
    }
    const step = async (name: string, run: () => Promise<unknown>) => {
      hits.length = 0
      const extra = await run().catch(error => `error ${String(error).slice(0, 80)}`)
      await wait(400)
      report[name] = { hits: [...new Set(hits)].filter(h => !h.endsWith(':loaded')), focus: focused(), ...(extra !== undefined ? { extra } : {}) }
    }
    const click = async (x: number, y: number) => {
      page.sendInputEvent({ type: 'mouseMove', x, y })
      page.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
      page.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
      await wait(200)
    }
    for (const [name, [x, y]] of Object.entries(SPOTS)) {
      await step(`click ${name}`, async () => { await click(x, y); await key() })
      await step(`wheel ${name}`, async () => { page.sendInputEvent({ type: 'mouseWheel', x, y, deltaX: 0, deltaY: -100 }) })
      await step(`drop ${name}`, async () => {
        const data = { items: [{ mimeType: 'text/plain', data: 'x' }], dragOperationsMask: 1 }
        for (const type of ['dragEnter', 'dragOver', 'drop']) await page.debugger.sendCommand('Input.dispatchDragEvent', { type, x, y, data })
      })
      await step(`pointer drag to ${name}`, async () => {
        page.sendInputEvent({ type: 'mouseDown', x: 340, y: 25, button: 'left', clickCount: 1 })
        page.sendInputEvent({ type: 'mouseMove', x, y, modifiers: ['leftButtonDown'] })
        page.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
      })
    }
    await step('tab through', async () => {
      await js(`document.getElementById('first').focus(); 1`)
      const seen: string[] = []
      for (let i = 0; i < 25; i++) {
        page.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' }); page.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' })
        await wait(60); await key(); seen.push(focused())
      }
      return seen.filter(s => s === 'FRAME').length
    })
    await step('page focuses each frame then types', async () => {
      const seen: string[] = []
      for (let i = 0; i < 8; i++) {
        await js(`{ const f = window.__frames()[${i}]; if (f) { f.focus(); try { f.contentWindow.focus() } catch {} } } 1`).catch(() => {})
        await wait(100); seen.push(focused()); await key()
      }
      return seen.join(',')
    })
    await step('src and srcdoc swapped, then clicked', async () => {
      await js(`document.getElementById('plain').src = 'https://other.test/child?f=swapped'; document.getElementById('opaque').srcdoc = ${JSON.stringify(child('swapdoc')).replace(/</g, '\\u003c')}; const n = document.createElement('iframe'); n.src = 'https://other.test/child?f=added'; n.style.cssText = '${at(640, 360)}'; document.body.appendChild(n); 1`)
      await wait(1200)
      for (const [x, y] of [SPOTS.plain, SPOTS.opaque, [790, 420]]) { await click(x, y); await key() }
    })
    const image = await page.capturePage()
    const bitmap = image.toBitmap()
    let red = 0
    for (let i = 0; i < bitmap.length; i += 4) if (bitmap[i + 2] > 200 && bitmap[i + 1] < 60 && bitmap[i] < 60) red++
    report.redPixels = red
    report.computed = await js(`window.__frames().map(f => f ? getComputedStyle(f).visibility + '/' + getComputedStyle(f).pointerEvents : '-')`)
    for (const [name, value] of Object.entries(report)) console.log('PROBE', phase, name, JSON.stringify(value))
    win.destroy()
  }
  app.exit(0)
}).catch(error => { console.log('PROBE error', error instanceof Error ? error.stack : String(error)); app.exit(1) })
