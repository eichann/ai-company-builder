// The Electron side of tests/browser-fill-electron.test.ts: the operator's loop (page-operation.ts) in the app's real window
// on fictional forms, with a scripted operator of the `bulk` set. Writes `<BROWSER_TEST_DIR>/result.json`.
import { app } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createBrowserWindowShell } from '../../electron/browser-window'
import { browserPartition } from '../../electron/features/browser/controller'
import { operatePage } from '../../electron/features/browser/page-operation'
import type { BrowserPageSnapshot } from '../../shared/browser-browse'
import { parseWorkAnswer } from '../../shared/browser-frame-writes'
import { createOperatorTrail } from '../../shared/browser-operator-trail'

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
setTimeout(() => { writeResult({ ...out, error: 'the harness timed out' }); app.exit(1) }, 200_000)

const letter = (i: number) => String.fromCodePoint(0x4e00 + i)
const plain = (n: number, third = '') => Array.from({ length: n }, (_, i) => `<p><label>欄${letter(i)}<input class="f" ${i === 2 ? third : ''}></label></p>`).join('')
const library = (name: string) => fs.readFileSync(path.join(path.dirname(createRequire(import.meta.url).resolve(`${name}/package.json`)), 'umd', `${name}.production.min.js`), 'utf8')
const PAGES: Record<string, string> = {
  // A page made with React: it hears a field only when its value is another one than it was.
  '/hears': `<div id="root"></div><p id="sum"></p><script>${library('react')}</script><script>${library('react-dom')}</script><script>
const heard = [], e = React.createElement
const Field = p => { const [v, set] = React.useState(''); return e('input', { className: 'f', 'aria-label': p.name, type: p.type, value: v, onChange: x => { set(x.target.value); heard.push(p.name + '=' + x.target.value); document.getElementById('sum').textContent = heard.join(' ') } }) }
ReactDOM.createRoot(document.getElementById('root')).render([e(Field, { key: 1, name: '品名', type: 'text' }), e(Field, { key: 2, name: '納期', type: 'date' })])</script>`,
  // A page that counts as it is typed into, away from the fields, and puts an amount in its own form when left.
  '/forty': `${plain(38)}<p><input class="f" type="date" aria-label="納期"></p><p><select class="f" aria-label="区分"><option>新規</option><option>継続</option></select></p><p id="sum"></p><script>
document.addEventListener('focusout', e => { if (e.target.type === 'text' && e.target.value) e.target.value = Number(e.target.value).toLocaleString('en') })
document.addEventListener('input', () => { document.getElementById('sum').textContent = '入った数 ' + [...document.querySelectorAll('input.f')].filter(i => i.value).length })</script>`,
  // An estimate's rows: each amount changes the words of its own row.
  '/rows': `<table>${Array.from({ length: 4 }, (_, i) => `<tr><td>品${letter(i)}</td><td><input class="f" aria-label="数${letter(i)}"></td><td><input class="f" aria-label="単価${letter(i)}"></td><td class="t"></td></tr>`).join('')}</table>
<p id="sum"></p><script>
document.addEventListener('input', () => { let sum = 0; for (const r of document.querySelectorAll('tr')) { const [a, b] = [...r.querySelectorAll('input')].map(i => Number(i.value.replace(/,/g, ''))); r.querySelector('.t').textContent = a * b; sum += a * b } document.getElementById('sum').textContent = '合計 ' + sum })</script>`,
  '/autosave': plain(6, `oninput="fetch('/save',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).catch(()=>{})"`),
  '/turns': plain(6, `onfocus="this.type='password'"`),
  '/cuts': plain(6, 'maxlength="1"'),
  '/back': plain(6, `value="900" oninput="this.value='900'"`),
  // The last field empties the first and puts the choice back; the date and the second keep what they took.
  '/clears': `<p><label>品名<input class="f"></label></p><p><label>個数<input class="f"></label></p><p><input class="f" type="date" aria-label="納期"></p><p><select class="f" aria-label="区分"><option>新規</option><option>継続</option></select></p><p><label>備考<input class="f" oninput="const f = document.querySelectorAll('.f'); f[0].value = ''; f[3].value = '新規'"></label></p>`,
  // The choice is put back a moment after it is made.
  '/unpicks': `<p><label>品名<input class="f"></label></p><p><select class="f" aria-label="区分" onchange="setTimeout(() => { this.value = '新規' }, 50)"><option>新規</option><option>継続</option></select></p><p><label>備考<input class="f"></label></p>`,
  '/asks': plain(6, `oninput="confirm('消しますか')"`),
  // Another page inside this one: the site's own, one written into it, one of a site the window refuses, one of a pixel.
  '/inside': `<h1>注文</h1><iframe src="/clears" width="300" height="100"></iframe><iframe srcdoc="<label>金額<input></label>" width="300" height="60"></iframe><iframe src="https://elsewhere.test/box" width="300" height="60"></iframe><iframe src="/turns" width="1" height="1"></iframe>`,
}
// The same in a page that tells its screens apart by what follows the `#`: without it, its first screen.
PAGES['/screens'] = PAGES['/hears'].replace('ReactDOM.createRoot', `if (location.hash !== '#/items/7') document.body.textContent = '入口の画面'\nelse ReactDOM.createRoot`)
let saved = 0
https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }, (req, res) => {
  if (req.method !== 'GET') saved++
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(`<!doctype html><meta charset="utf-8"><title>架空の見積</title>${PAGES[String(req.url)] ?? ''}`)
}).listen(port, '127.0.0.1')

const shell = createBrowserWindowShell({ show: false, log: { warn: line => { console.log(String(line)) } } })
async function scenario(at: string, value: (name: string) => string, once = true, lost = false) {
  const win = shell.open({ partition: browserPartition('user-1', 'company-1', 'op.test'), site: { host: 'op.test', level: 'write', assetHosts: [] }, openedBy: 'ai', onClosed: () => {} })
  await win.whenLoaded!(new AbortController().signal)
  await win.webContents.loadURL(`https://op.test${at}`)
  let held = 0
  const entered = await win.browse.enter(() => false, { holdWrite: async () => { held++; return { kind: 'fail' } }, neverRead: () => false })
  const told: Array<{ history: unknown[] }> = []
  const trail = createOperatorTrail('work')
  const log: unknown[] = []
  let page: BrowserPageSnapshot | null = null
  let ms = 0
  let fills = 0
  let done = 0
  let heard: string | null = null
  const end = await operatePage({
    win: win.browse,
    operator: {
      prompt: 'work',
      async ask(turn) {
        told.push(turn.material as never)
        fills = told.length - 1
        // A fill whose save was lost: each of its fields typed again by itself, the page opened again, and each once more.
        if (lost && fills > 0) {
          const boxes = page!.elements.filter(e => e.role === 'textbox')
          if (fills === boxes.length + 1) { heard = String(await win.webContents.executeJavaScript(`document.getElementById('sum').textContent`)); return { ok: true, text: JSON.stringify({ do: 'go', path: page!.address }) } }
          const field = boxes[fills <= boxes.length ? fills - 1 : fills - boxes.length - 2]
          return { ok: true, text: field ? JSON.stringify({ do: 'type', ref: field.ref, text: value(field.name) }) : '{"do":"done","result":"入れました","unread":[]}' }
        }
        // What went in is not asked for again: only the rest of the fields.
        const last = (turn.material as { history: Array<{ filled: number }>; retry?: string }).history.at(-1)
        if (fills > 0 && !last) throw new Error(`the fill was not read: ${turn.material && (turn.material as { retry?: string }).retry}`)
        done += fills > 0 ? last!.filled : 0
        const fields = page!.elements.filter(e => e.role === 'textbox' || e.role === 'select').slice(done).map(e => (e.role === 'select' ? { ref: e.ref, option: value(e.name) } : { ref: e.ref, text: value(e.name) }))
        if (fills > 0 && (fields.length === 0 || once)) { ms = Date.now() - ms; return { ok: true, text: '{"do":"done","result":"入れました","unread":[]}' } }
        if (fills === 0) ms = Date.now()
        return { ok: true, text: JSON.stringify({ do: 'fill', fields }) }
      },
    },
    task: {
      host: 'op.test', items: 0, values: [],
      material: turn => { page = turn.page; return { history: turn.history, retry: turn.retry } },
      read: (text, snapshot) => parseWorkAnswer(text, { snapshot, items: 0, phase: 'work', adhoc: false, domain: 'op.test', files: 0 }),
    },
    writes: { settle: async () => true, halted: () => null, sending: () => 0, heldCount: () => held, cameLate: async () => false, look: () => async () => {}, acting: () => {}, fillLost: () => (lost && told.length > 1 ? 'kept-back' : null) },
    going: { current: () => true, whyNot: () => 'timeout', nextStep: async () => null, nextField: async () => null, steps: 20, stalled: () => false, timeLeft: () => 100_000, signal: new AbortController().signal },
    record: { trail, log: log as never },
  })
  const values = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.f')].map(e => e.value)`)
  const totals = await win.webContents.executeJavaScript(`document.getElementById('sum')?.textContent ?? null`)
  // The operator's own `go` to the address it is told, as ever: without what follows the `#`.
  const plain = at.includes('#') ? await win.browse.act({ do: 'go', path: at.split('#')[0] }, new AbortController().signal).then(() => win.webContents.executeJavaScript(`location.hash + '|' + document.body.textContent.trim()`)) : null
  await win.browse.leave()
  win.close()
  return { entered, plain, end: end.kind, history: told.length > 1 ? told.at(-1)!.history : null, values, totals, heard, held, saved, ms, fills, logged: log.length, trail: trail.view().steps }
}

/** A page with frames as the operator is handed it: whether it may work on it, what it is told, how a press into one is answered. */
async function inside() {
  const win = shell.open({ partition: browserPartition('user-1', 'company-1', 'op.test'), site: { host: 'op.test', level: 'write', assetHosts: [] }, openedBy: 'ai', onClosed: () => {} })
  await win.whenLoaded!(new AbortController().signal)
  await win.webContents.loadURL('https://op.test/inside')
  const entered = await win.browse.enter(() => false, { holdWrite: async () => ({ kind: 'fail' }), neverRead: () => false })
  const page = await win.browse.snapshot()
  const at = await win.webContents.executeJavaScript(`[...document.querySelectorAll('iframe')].map(f => { const r = f.getBoundingClientRect(); return [r.x + 30, r.y + 20] })`) as Array<[number, number]>
  const presses: unknown[] = []
  for (const [x, y] of at.slice(0, 3)) presses.push(await win.browse.aim!({ do: 'click', x, y }))
  const clean = win.browse.pageClean()
  await win.browse.leave()
  win.close()
  return { entered, clean, framesUnread: page?.framesUnread, elements: page?.elements.length, text: page?.text, presses }
}

app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  out.forty = await scenario('/forty', name => (name === '納期' ? '2027/1/20' : name === '区分' ? '継続' : '1500'))
  out.rows = await scenario('/rows', name => (name.startsWith('数') ? '2' : '1500'), false)
  out.clears = await scenario('/clears', name => (name === '納期' ? '2027/1/20' : name === '区分' ? '継続' : '見本'))
  out.hears = await scenario('/hears', name => (name === '納期' ? '2027/1/20' : '見本'), true, true)
  out.screens = await scenario('/screens#/items/7', name => (name === '納期' ? '2027/1/20' : '見本'), true, true)
  out.unpicks = await scenario('/unpicks', name => (name === '区分' ? '継続' : '見本'))
  for (const at of ['autosave', 'turns', 'asks', 'cuts', 'back']) out[at] = await scenario(`/${at}`, () => '見本')
  out.inside = await inside()
  writeResult(out)
  app.exit(0)
}).catch(error => { writeResult({ ...out, error: error instanceof Error ? error.stack : String(error) }); app.exit(1) })
