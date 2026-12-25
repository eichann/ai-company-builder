// The Electron side of the printing tests of tests/doc-frame-electron.test.ts: the app's real scheme registration, document session
// (doc-view.ts), grants and server, printing documents to PDF. Writes each answer as JSON to
// `<DOC_TEST_DIR>/result.json` (whole, then renamed). Started with `NODE_OPTIONS=--import tsx`.
import { app, BrowserWindow } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { registerLocalFileScheme } from '../../electron/electron-adapter'
import { createDocViewShell } from '../../electron/doc-view'
import { createDocFrames } from '../../electron/features/doc-frames/protocol'
import type { DocPrintOutcome } from '../../electron/features/doc-frames/pdf'

const dir = process.env.DOC_TEST_DIR!
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.setPath('userData', path.join(dir, 'userData'))
registerLocalFileScheme()

const write = (value: unknown) => {
  const file = path.join(dir, 'result.json')
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value))
  fs.renameSync(`${file}.tmp`, file)
}
let failed = false
const fail = (error: unknown) => {
  if (failed) return
  failed = true
  write({ error: error instanceof Error ? error.stack : String(error) })
  app.exit(1)
}
setTimeout(() => fail(new Error('the harness timed out')), 100_000)

const page = (body: string, head = '') => `<!doctype html><html><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg==', 'base64')

const PAGES: Record<string, string> = {
  'a4.html': page('<h1>御見積書</h1><p style="break-before: page">2ページ目</p><img src="logo.png">'),
  'slide.html': page('<section>提案</section><section style="break-before: page">2枚目</section>', '<style>@page { size: 1280px 720px; margin: 0 }</style>'),
  // Its words as printed: one the script writes, one only the print shows, one it hides, one no reader sees.
  'words.html': page('<p id="w"></p><p class="p">印刷だけ</p><p class="s">画面だけ</p><!-- 注釈 --><script>document.getElementById("w").textContent = "（要確認：回数）"; addEventListener("beforeprint", () => { document.querySelector(".p").textContent = "印刷だけ（要確認：日程）" })</script>', '<style>.p { display: none } @media print { .p { display: block } .s { display: none } }</style>'),
  // One page as loaded; its script adds two more after the load, one at a time.
  'late.html': page('<p>1</p>', `<script>addEventListener('load', () => { for (const i of [1, 2]) setTimeout(() => { const p = document.createElement('p'); p.style.breakBefore = 'page'; p.textContent = 'x'; document.body.append(p) }, i * 300) })</script>`),
  'web-image.html': page('<img src="https://img.test/secret-path/a.png">'),
  'missing-image.html': page('<img src="nothing.png">'),
  // Far beside the window, where no scrolling down brings it: asked for only because it is about to be printed.
  'missing-lazy.html': page('<div style="position: relative; width: 100px; overflow: hidden"><img loading="lazy" src="nothing.png" style="position: absolute; left: 30000px"></div>'),
  // Each part asks for a picture (there is none) once it has been in view: three when all of it was.
  'reveal.html': page(`<p>1</p>${'<section>x</section>'.repeat(3)}<script>const io = new IntersectionObserver(all => { for (const e of all) if (e.isIntersecting && !e.target.firstElementChild) { const i = new Image(); i.src = 'nothing' + [...document.querySelectorAll('section')].indexOf(e.target) + '.png'; e.target.append(i) } }); for (const e of document.querySelectorAll('section')) io.observe(e)</script>`, '<style>section { margin-top: 3000px }</style>'),
  // A chart growing for a second on a canvas far below the window; its end is drawn as the still one is.
  'chart.html': page(`<div style="height: 3000px"></div><canvas id="c" width="300" height="200"></canvas><script>${'const g = document.getElementById("c").getContext("2d"); const draw = v => { g.clearRect(0, 0, 300, 200); g.fillRect(20, 200 - v, 60, v) }'}
    addEventListener('load', () => { const from = performance.now(); const step = () => { const t = Math.min(1, (performance.now() - from) / 1000); draw(Math.round(180 * t)); if (t < 1) requestAnimationFrame(step) }; step() })</script>`),
  'chart-still.html': page('<div style="height: 3000px"></div><canvas id="c" width="300" height="200"></canvas><script>const g = document.getElementById("c").getContext("2d"); g.fillRect(20, 20, 60, 180)</script>'),
  // Each drawing in a colour not used before (all 16,777,216 come before one returns): two alike by chance would be a page at rest.
  'chart-endless.html': page('<canvas id="c" width="300" height="200"></canvas><script>const g = document.getElementById("c").getContext("2d"); let n = 0; setInterval(() => { n = (n + 4801) % 0x1000000; g.fillStyle = "#" + n.toString(16).padStart(6, "0"); g.fillRect(0, 0, 300, 200) }, 50)</script>'),
  'broken-image.html': page('<img src="broken.png">'),
  'broken-data.html': page('<img src="data:image/png;base64,AAAA">'),
  'broken-later.html': page('<script>addEventListener("load", () => setTimeout(() => { const i = new Image(); i.src = "broken.png"; document.body.append(i) }, 300))</script>'),
  // Its script lays it out once, for the paper or for the screen: two pages for the paper.
  'print-media.html': page('<p>1</p><script>addEventListener("load", () => { if (matchMedia("print").matches) document.body.insertAdjacentHTML("beforeend", "<p style=\\"break-before: page\\">2</p>") })</script>'),
  // Asked for by the print's own style only.
  'print-image.html': page('<p class="x">x</p>', '<style>@media print { .x { background: url(nothing.png) } }</style>'),
  'font.html': page('<p style="font-family: Own">Own</p>', '<style>@font-face { font-family: Own; src: url(own.ttf) }</style>'),
  'links.html': page('<a href="three.html">a</a> <a href="https://www.example.com/x">b</a>'),
  'moving.html': page('<p id="t"></p><script>setInterval(() => { document.getElementById("t").textContent = String(Math.random()) }, 100)</script>'),
  'spinning.html': page('<p>x</p><script>addEventListener("load", () => setTimeout(() => { for (;;) {} }, 50))</script>'),
  // Tries to become another page of its folder (three pages long) before it is printed.
  'goes-away.html': page('<p>1</p><script>addEventListener("load", () => { location.href = "three.html" })</script>'),
  // One slide at a time on screen: the first prints that one only, the second all of them.
  'deck-one.html': page('<div class="slide">1</div><div class="slide off">2</div><div class="slide off">3</div>', '<style>.off { display: none }</style>'),
  'deck-print.html': page('<div class="slide">1</div><div class="slide off">2</div>', '<style>.off { display: none } @media print { .off { display: block } }</style>'),
  'three.html': page('<p>1</p><p style="break-before: page">2</p><p style="break-before: page">3</p>'),
}

let slowMedia = false
app.on('web-contents-created', (_event, contents) => {
  const send = contents.debugger.sendCommand.bind(contents.debugger)
  contents.debugger.sendCommand = async (method, ...rest) => {
    if (slowMedia && method === 'Emulation.setEmulatedMedia') await new Promise(resolve => setTimeout(resolve, 1000))
    return send(method, ...rest)
  }
})

async function run() {
  const root = path.join(dir, 'company')
  const folder = path.join(root, '営業')
  fs.mkdirSync(folder, { recursive: true })
  for (const [name, html] of Object.entries(PAGES)) fs.writeFileSync(path.join(folder, name), html)
  fs.writeFileSync(path.join(folder, 'logo.png'), PNG)
  fs.writeFileSync(path.join(folder, 'broken.png'), PNG.subarray(0, 40))
  if (process.platform === 'darwin') fs.copyFileSync('/System/Library/Fonts/Supplemental/Andale Mono.ttf', path.join(folder, 'own.ttf'))
  const frames = createDocFrames({ paths: { validate: p => p, rootOf: () => root }, notDownloaded: () => [], log: { warn: () => {} } })
  const shell = createDocViewShell({ serve: request => frames.serve(request), log: { warn: () => {} } })
  const print = async (name: string, limitMs = 30_000) => {
    const checked = await frames.check(path.join(folder, name))
    if (!checked.ok) throw new Error(`${name}: ${checked.reason}`)
    let owner = -1
    const outcome: DocPrintOutcome = await shell.print(id => { owner = id; return frames.grant(checked.doc, id) }, limitMs)
    frames.revoke(owner)
    return outcome.ok ? { ok: true, pdf: Buffer.from(outcome.bytes).toString('latin1'), blocked: outcome.blocked, missed: outcome.missed, broken: outcome.broken, hiddenSlides: outcome.hiddenSlides, text: outcome.text } : outcome
  }
  const result: Record<string, unknown> = {}
  for (const name of Object.keys(PAGES)) {
    const from = Date.now()
    result[name] = await print(name, name === 'spinning.html' ? 4_000 : undefined)
    // Shown by the test when the harness does not finish.
    console.log(name, (result[name] as { ok: boolean; why?: string }).why ?? 'ok', Date.now() - from)
  }
  // The order to lay out for the paper reaching the page late, as on a busy computer.
  slowMedia = true
  result.slowMedia = await print('print-media.html')
  slowMedia = false
  // Two at a time: each has its own window, grant and report.
  const [first, second] = await Promise.all([print('missing-image.html'), print('a4.html')])
  result.together = [first, second]
  // Stopped while it prints: answered at once, its window gone.
  const stop = new AbortController()
  const moving = await frames.check(path.join(folder, 'moving.html'))
  if (!moving.ok) throw new Error('moving.html')
  const from = Date.now()
  let seen = false
  setTimeout(() => { seen = BrowserWindow.getAllWindows().some(win => win.isFocusable()); stop.abort() }, 300)
  result.stopped = { ...await shell.print(id => frames.grant(moving.doc, id), 30_000, stop.signal), quick: Date.now() - from < 3000, countsAsOpen: seen }
  result.windowsLeft = BrowserWindow.getAllWindows().length
  write(result)
  app.exit(0)
}

app.on('window-all-closed', () => {})
app.whenReady().then(run).catch(fail)
