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
  // One page as loaded; its script adds two more after the load, one at a time.
  'late.html': page('<p>1</p>', `<script>addEventListener('load', () => { for (const i of [1, 2]) setTimeout(() => { const p = document.createElement('p'); p.style.breakBefore = 'page'; p.textContent = 'x'; document.body.append(p) }, i * 300) })</script>`),
  'web-image.html': page('<img src="https://img.test/secret-path/a.png">'),
  'missing-image.html': page('<img src="nothing.png">'),
  // Far below the window: asked for only because it is about to be printed.
  'missing-lazy.html': page('<div style="height: 30000px"></div><img loading="lazy" src="nothing.png">'),
  'moving.html': page('<p id="t"></p><script>setInterval(() => { document.getElementById("t").textContent = String(Math.random()) }, 100)</script>'),
  'spinning.html': page('<p>x</p><script>addEventListener("load", () => setTimeout(() => { for (;;) {} }, 50))</script>'),
  // Tries to become another page of its folder (three pages long) before it is printed.
  'goes-away.html': page('<p>1</p><script>addEventListener("load", () => { location.href = "three.html" })</script>'),
  'three.html': page('<p>1</p><p style="break-before: page">2</p><p style="break-before: page">3</p>'),
}

async function run() {
  const root = path.join(dir, 'company')
  const folder = path.join(root, '営業')
  fs.mkdirSync(folder, { recursive: true })
  for (const [name, html] of Object.entries(PAGES)) fs.writeFileSync(path.join(folder, name), html)
  fs.writeFileSync(path.join(folder, 'logo.png'), PNG)
  const frames = createDocFrames({ paths: { validate: p => p, rootOf: () => root }, notDownloaded: () => [], log: { warn: () => {} } })
  const shell = createDocViewShell({ serve: request => frames.serve(request), log: { warn: () => {} } })
  const print = async (name: string, limitMs = 30_000) => {
    const checked = await frames.check(path.join(folder, name))
    if (!checked.ok) throw new Error(`${name}: ${checked.reason}`)
    let owner = -1
    const outcome: DocPrintOutcome = await shell.print(id => { owner = id; return frames.grant(checked.doc, id) }, limitMs)
    frames.revoke(owner)
    return outcome.ok ? { ok: true, pdf: Buffer.from(outcome.bytes).toString('latin1'), blocked: outcome.blocked, missed: outcome.missed } : outcome
  }
  const result: Record<string, unknown> = {}
  for (const name of Object.keys(PAGES)) result[name] = await print(name, name === 'spinning.html' ? 4_000 : undefined)
  // Two at a time: each has its own window, grant and report.
  const [first, second] = await Promise.all([print('missing-image.html'), print('a4.html')])
  result.together = [first, second]
  result.windowsLeft = BrowserWindow.getAllWindows().length
  write(result)
  app.exit(0)
}

app.on('window-all-closed', () => {})
app.whenReady().then(run).catch(fail)
