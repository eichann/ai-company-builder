// The Electron side of tests/browser-write-detach-electron.test.ts (agent-browser.md "Writes within frames, in the app"):
// a write run's page write is held by the app's real window while the window's DevTools connection goes — the connection
// detached, the window closed, the page reloaded — before the permit, while the run's copy is on its way, and after the
// site's answer. A fictional site counts what reaches it: the run's copy (sent from main's write session) or the page's own
// original (Chromium lets go of a paused request when the connection goes). Writes `<BROWSER_TEST_DIR>/result.json`.
import { app, BrowserWindow } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { createBrowserWindowShell } from '../../electron/browser-window'
import { browserPartition } from '../../electron/features/browser/controller'
import { createFrameWriter } from '../../electron/features/browser/frame-writes'
import type { HeldPageWrite } from '../../shared/browser-frame-writes'
import { pointPage } from '../../shared/browser-point'
import { readSeenRoute } from '../../shared/browser-seen-route'
import type { BrowserSiteSetting } from '../../../shared/core/browser-operation'
import type { BrowserLinesAnswer } from '../../electron/features/browser/lines-api'

const dir = process.env.BROWSER_TEST_DIR!
const port = Number(process.env.BROWSER_TEST_PORT)
// Never the app in front on the Mac it runs on.
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
app.commandLine.appendSwitch('host-rules', `MAP op.test 127.0.0.1:${port}`)
app.setPath('userData', path.join(dir, 'userData'))
// Only this harness trusts its own certificate, for the test host only (production code never sets a certificate check).
const certificate = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem')))
const fingerprint = `sha256/${crypto.createHash('sha256').update(certificate.raw).digest('base64')}`
app.on('session-created', s => s.setCertificateVerifyProc((r, cb) => cb(r.hostname === 'op.test' && r.certificate.fingerprint === fingerprint ? 0 : -3)))
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const writeResult = (value: unknown) => {
  const file = path.join(dir, 'result.json')
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value))
  fs.renameSync(`${file}.tmp`, file)
}
setTimeout(() => { writeResult({ error: 'the harness timed out' }); app.exit(1) }, 290_000)

/** A save that reached the site: the run's copy (main's request: `no-cors`) or the page's own original. */
interface Hit { name: string; original: boolean; end: number }
const hits: Hit[] = []
const answerAfter = new Map<string, number>()
const PAGE = `<!doctype html><meta charset="utf-8"><title>w</title><p>w</p><button onclick="window.open('/w?second')">もう1つ</button><script>
window.save = name => fetch('/w/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) })
  .then(async r => ({ status: r.status, body: await r.json() }), () => 'failed')
window.held = (name, keepalive) => { const c = new AbortController(); window.giveUp = () => c.abort(); fetch('/w/save', { method: 'POST', keepalive, signal: c.signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) }).catch(() => {}); return 'sent' }
window.keep = name => { fetch('/w/save', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) }).catch(() => {}); return 'sent' }
window.form = (name, to = '/w/save') => { const f = document.createElement('form'); f.method = 'POST'; f.action = to; const i = document.createElement('input'); i.name = 'name'; i.value = name; f.appendChild(i); document.body.appendChild(f); f.submit(); return 'sent' }
</script>`

/**
 * A form to be sent, with its fields' names, the login in a `<meta>` and the table of whom it goes through. The page counts
 * every use of what it has changed for itself (`touched`), what is changed in it and what is new among its globals.
 */
const ASK_PAGE = (who: string | null) => `<!doctype html><meta charset="utf-8">${who === null ? '' : `<meta name="login" content="${who}">`}<title>ask</title>
<form method="post" action="/w/save"><label for="n">件名</label><input id="n" name="name" value="見本"></form>
<table><tr><th>段</th><th>承認する人</th></tr><tr><td>1次承認</td><td>見本 花子</td></tr><tr><td>2次承認</td><td>見本 太郎</td></tr></table><script>
window.touched = []; window.changed = 0
for (const [of, name] of [[Document.prototype, 'querySelectorAll'], [Document.prototype, 'querySelector'], [Document.prototype, 'getElementById'], [Element.prototype, 'getAttribute'], [Element.prototype, 'querySelectorAll'], [Node.prototype, 'cloneNode'], [JSON, 'stringify']]) {
  const was = of[name]
  of[name] = function (...a) { window.touched.push(name); return was.apply(this, a) }
}
new MutationObserver(m => { window.changed += m.length }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
window.mine = 'its own'
window.had = Object.getOwnPropertyNames(window).length + 1
</script>`

function startSite() {
  const tls = { key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }
  https.createServer(tls, (req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      if (req.method === 'GET' && req.url === '/w/done') { res.setHeader('content-type', 'text/plain'); res.end('done page'); return }
      if (req.method === 'GET' && req.url?.startsWith('/ask')) { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(ASK_PAGE(new URL(req.url, 'https://op.test').searchParams.get('who'))); return }
      if (req.method === 'GET') { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(PAGE); return }
      let name = '?'
      try { name = String(req.headers['content-type']?.startsWith('application/json') ? JSON.parse(body).name : new URLSearchParams(body).get('name')) } catch { /* ? */ }
      // The run's copy is main's own request (Chromium marks it `no-cors`); the page's fetch is `cors`, its form `navigate`.
      const hit: Hit = { name, original: req.headers['sec-fetch-mode'] !== 'no-cors', end: 0 }
      hits.push(hit)
      // A save that answers as many sites do after a form: 303 to a relative address.
      if (req.url === '/w/redirect') { setTimeout(() => { hit.end = Date.now(); res.writeHead(303, { location: '/w/done' }); res.end() }, 200); return }
      setTimeout(() => { hit.end = Date.now(); res.writeHead(201, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 7, name })) }, answerAfter.get(name) ?? 200)
    })
  }).listen(port, '127.0.0.1')
}

type When = 'before-permit' | 'sending' | 'after-answer'
type How = 'detach' | 'close' | 'reload'
type Kind = 'fetch' | 'keepalive' | 'form'

const site: BrowserSiteSetting = { host: 'op.test', level: 'write', assetHosts: [] }
const shell = createBrowserWindowShell({ show: false, log: { warn: () => {} } })

async function one(i: number, when: When, how: How, kind: Kind) {
  const name = `w${i}`
  const win = shell.open({ partition: browserPartition(`user-${i}`, 'company-1', 'op.test'), site, openedBy: 'ai', onClosed: () => {} })
  const page = win.webContents
  await new Promise<void>(resolve => { if (!page.isLoading() && page.getURL()) resolve(); else page.once('did-stop-loading', () => resolve()) })
  await page.loadURL('https://op.test/w')
  let permits = 0
  const reports: string[] = []
  const writer = createFrameWriter({
    companyId: 'company-1', runId: `bf_${'a'.repeat(32)}`, host: 'op.test', going: () => true, stepsSoFar: () => 0,
    frames: [{ frame: 1, method: 'POST', path: '/w/save', query: null, fields: {}, max: 4, left: 4 }],
    api: {
      async framePermit(): Promise<BrowserLinesAnswer> {
        permits++
        if (when === 'before-permit') await wait(1500)
        return { kind: 'ok', value: { write: 1, frame: 1, permittedAt: new Date().toISOString(), validMs: 5000 } }
      },
      async frameReport(_c, _r, body): Promise<BrowserLinesAnswer> {
        reports.push(body.result)
        if (when === 'after-answer') await wait(1500)
        return { kind: 'ok', value: {} }
      },
    },
  })
  // As the work wires it (work.ts): unknown only when an original may have gone out; else nothing more is sent.
  const entered = await win.browse.enter(() => false, {
    holdWrite: held => writer.hold(held), neverRead: () => false,
    detached: mayHaveGone => { if (mayHaveGone) writer.abandon('detached'); else writer.close() },
  })
  answerAfter.set(name, when === 'sending' ? 2500 : 200)
  const pageAnswer = page.executeJavaScript(kind === 'fetch' ? `save('${name}')` : kind === 'keepalive' ? `keep('${name}')` : `form('${name}')`, true).catch(() => 'page gone')
  // The moment the connection goes: the permit on its way; the copy at the site (no answer yet); the answer given (its
  // report on its way, so the page's request is still held).
  if (when === 'before-permit') await wait(400)
  else {
    const until = Date.now() + 5000
    while (Date.now() < until && !hits.some(h => h.name === name && (when === 'sending' || h.end > 0))) await wait(20)
    await wait(100)
  }
  if (how === 'detach') page.debugger.detach()
  else if (how === 'close') win.close()
  else page.reload()
  const answer = await Promise.race([pageAnswer, wait(3000).then(() => 'no answer')])
  // Every held write decided (a copy cut on its way keeps its own result), then a moment for a late original.
  await Promise.race([writer.idle(), wait(8000)])
  await wait(1500)
  const mine = hits.filter(h => h.name === name)
  const out = {
    when, how, kind, entered, permits, reports,
    copies: mine.filter(h => !h.original).length, originals: mine.filter(h => h.original).length,
    records: writer.records().map(r => r.outcome), page: answer,
  }
  try { if (!page.isDestroyed()) await win.browse.leave() } catch { /* gone */ }
  try { win.close() } catch { /* gone */ }
  return out
}

type Lost = 'gives-up' | 'reload' | 'empty' | 'moves' | 'frame-goes' | 'second-closes' | 'detach'
/**
 * The page's write is gone before Chromium is told to park it: the page gave it up, or left it behind; the frame it was
 * made in was taken out; the site's second window it was made in closed itself. `detach`: the
 * connection goes at that same moment instead, which lets the original out (the harness can see one).
 */
async function lost(i: number, how: Lost, kind: Kind) {
  const name = `l${i}`
  const win = shell.open({ partition: browserPartition(`user-${i}`, 'company-1', 'op.test'), site, openedBy: 'ai', onClosed: () => {} })
  const page = win.webContents
  await new Promise<void>(resolve => { if (!page.isLoading() && page.getURL()) resolve(); else page.once('did-stop-loading', () => resolve()) })
  await page.loadURL('https://op.test/w')
  const told: boolean[] = []
  let handed = 0
  const entered = await win.browse.enter(() => false, { holdWrite: async () => { handed++; return { kind: 'fail' } }, neverRead: () => false, detached: may => { told.push(may) } })
  // Where the write is made: the page, a frame in it, or the site's second window (opened by a real press, as a person's).
  let on = page
  if (how === 'frame-goes') await page.executeJavaScript(`new Promise(resolve => { const f = document.createElement('iframe'); f.src = '/w?frame'; f.onload = () => resolve(1); document.body.appendChild(f) })`)
  if (how === 'second-closes') {
    const button = (await win.browse.snapshot())?.elements.find(e => e.name === 'もう1つ')
    if (button) await win.browse.act({ do: 'click', ref: button.ref }, new AbortController().signal)
    const second = BrowserWindow.getAllWindows().find(w => w.webContents !== page && w.webContents.getURL().endsWith('/w?second'))
    if (!second) return { how, kind, entered, reached: false, answers: ['no second window'], attached: false, alive: false, handed, before: 0, after: 0, told }
    on = second.webContents
  }
  const dbg = on.debugger
  const real = dbg.sendCommand.bind(dbg)
  /** What Chromium answered about that request, in order. */
  const answers: string[] = []
  let paused = () => {}
  let go = () => {}
  const isPaused = new Promise<void>(resolve => { paused = resolve })
  const isGone = new Promise<void>(resolve => { go = resolve })
  let id: unknown
  dbg.sendCommand = async (method: string, params?: Record<string, unknown>, ...more: string[]) => {
    const parks = method === 'Fetch.continueRequest' && typeof params?.url === 'string'
    if (parks) { id = params.requestId; paused(); await isGone }
    const about = parks || (id !== undefined && params?.requestId === id)
    try {
      const answer: unknown = await real(method, params, ...more)
      if (about) answers.push(`${method}: ok`)
      return answer
    } catch (error) {
      if (about) answers.push(`${method}: ${error instanceof Error ? error.message : String(error)}`)
      throw error
    }
  }
  void on.executeJavaScript(kind === 'form' ? `form('${name}')` : `${how === 'frame-goes' ? 'frames[0].' : ''}held('${name}', ${kind === 'keepalive'})`, true).catch(() => {})
  const reached = await Promise.race([isPaused.then(() => true), wait(10_000).then(() => false)])
  if (how === 'gives-up') await page.executeJavaScript('giveUp(); 1', true)
  else if (how === 'reload') { const loaded = new Promise<void>(resolve => page.once('did-finish-load', () => resolve())); page.reload(); await Promise.race([loaded, wait(10_000)]) }
  else if (how === 'empty') await page.loadURL('about:blank').catch(() => {})
  else if (how === 'moves') await page.loadURL('https://op.test/w/done').catch(() => {})
  else if (how === 'frame-goes') await page.executeJavaScript(`document.querySelector('iframe').remove(); 1`)
  else if (how === 'second-closes') { const closed = new Promise<void>(resolve => on.once('destroyed', () => resolve())); void on.executeJavaScript('window.close(); 1').catch(() => {}); await Promise.race([closed, wait(10_000)]) }
  else dbg.detach()
  await wait(300)
  go()
  await wait(1500)
  const originals = () => hits.filter(h => h.name === name).length
  const attached = !on.isDestroyed() && dbg.isAttached()
  // Whether the connection still answers, asked of the browser itself (a page that is stuck answers nothing).
  const alive = attached && await Promise.race([real('Page.getNavigationHistory').then(() => true, () => false), wait(3000).then(() => false)])
  const before = originals()
  win.close()
  await wait(1500)
  return { how, kind, entered, reached, answers, attached, alive, handed, before, after: originals(), told }
}

/**
 * What is asked of the page while its write is held: a form's (the page counts as loading until it is answered) or a
 * fetch's, with the login's mark in the page or without one.
 */
async function heldReads(i: number, kind: 'form' | 'fetch', who: string | null) {
  const win = shell.open({ partition: browserPartition(`user-${i}`, 'company-1', 'op.test'), site, openedBy: 'ai', onClosed: () => {} })
  const page = win.webContents
  await new Promise<void>(resolve => { if (!page.isLoading() && page.getURL()) resolve(); else page.once('did-stop-loading', () => resolve()) })
  await page.loadURL(`https://op.test/ask${who === null ? '' : `?who=${who}`}`)
  let holds: (h: HeldPageWrite) => void = () => {}
  const isHeld = new Promise<HeldPageWrite>(resolve => { holds = resolve })
  let answer = () => {}
  const entered = await win.browse.enter(() => false, {
    holdWrite: h => { holds(h); return new Promise(resolve => { answer = () => resolve({ kind: 'fail' }) }) }, neverRead: () => false,
  })
  const first = await win.browse.accountMarker!('login')
  await win.browse.snapshot()
  // Asked of the page itself by its own means: it is what the page can see.
  const seen = async () => await page.debugger.sendCommand('Runtime.evaluate', { expression: `({ touched: window.touched.join(), changed: window.changed, more: Object.getOwnPropertyNames(window).length - window.had, mine: window.mine })`, returnByValue: true }).then(r => (r as { result?: { value?: unknown } }).result?.value ?? null, () => null)
  await page.debugger.sendCommand('Runtime.evaluate', { expression: `window.touched = []; window.changed = 0; window.had = Object.getOwnPropertyNames(window).length` })
  void page.executeJavaScript(kind === 'form' ? `document.forms[0].submit(); 1` : `fetch('/w/save', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'name=a' }).catch(() => {}); 1`, true).catch(() => {})
  const held = await Promise.race([isHeld, wait(10_000).then(() => null)])
  const loading = page.isLoadingMainFrame()
  const from = Date.now()
  const headings = held?.page ? await held.page.headings() : null
  const words = held?.page ? await held.page.words() : null
  const snapshot = held?.page ? await held.page.snapshot() : null
  const again = await win.browse.accountMarker!('login')
  const ms = Date.now() - from
  const route = words ? readSeenRoute({ step: ['段'], who: ['承認する人'] }, pointPage(words)) : null
  const sees = await seen()
  // The same page by Electron's own way, for comparison: kept waiting while the page counts as loading.
  const at = Date.now()
  const byElectron = { read: await win.browse.words!() !== null, ms: Date.now() - at }
  answer()
  await wait(300)
  win.close()
  return { kind, who, entered, held: held !== null, loading, ms, field: headings?.get('name')?.heading ?? null, address: snapshot?.address ?? null, route: route?.is === 'read' ? route.steps.map(s => [s.step, ...s.people]) : null, sameLogin: first !== null && first === again, login: again !== null, page: sees, byElectron }
}

/** The same window and page, nothing cut: the page still gets the site's answer through the held write (its flow goes on). */
async function uncut(i: number) {
  const win = shell.open({ partition: browserPartition(`user-${i}`, 'company-1', 'op.test'), site, openedBy: 'ai', onClosed: () => {} })
  const page = win.webContents
  await new Promise<void>(resolve => { if (!page.isLoading() && page.getURL()) resolve(); else page.once('did-stop-loading', () => resolve()) })
  await page.loadURL('https://op.test/w')
  const writer = createFrameWriter({
    companyId: 'company-1', runId: `bf_${'b'.repeat(32)}`, host: 'op.test', going: () => true, stepsSoFar: () => 0,
    frames: [{ frame: 1, method: 'POST', path: '/w/save', query: null, fields: {}, max: 4, left: 4 }, { frame: 2, method: 'POST', path: '/w/redirect', query: null, fields: {}, max: 2, left: 2 }],
    api: {
      async framePermit(_c, _r, body) { return { kind: 'ok', value: { write: 1, frame: body.frame, permittedAt: new Date().toISOString(), validMs: 5000 } } },
      async frameReport() { return { kind: 'ok', value: {} } },
    },
  })
  await win.browse.enter(() => false, { holdWrite: held => writer.hold(held), neverRead: () => false, detached: () => writer.abandon('detached') })
  const answer = await page.executeJavaScript(`save('w${i}')`, true)
  // A form's navigation, read once the window has moved to a page: the page asked for before may still be telling the end
  // of its load, and an address read then is that page's (2026-12-25, on a slow Mac).
  const landing = async (go: string) => {
    const moved = new Promise<void>(resolve => page.once('did-navigate', () => resolve()))
    await page.executeJavaScript(go, true)
    await Promise.race([moved, wait(20_000)])
    return { url: page.getURL(), text: await page.executeJavaScript('document.body.innerText', true).catch(() => null) as string | null }
  }
  // The page lands on the address it posted to with the site's answer (the parked address never shows).
  const formLanded = await landing(`form('f${i}')`)
  // A form whose save answers 303 to a relative address: followed from the address the page posted to.
  await page.loadURL('https://op.test/w')
  const redirectLanded = await landing(`form('r${i}', '/w/redirect')`)
  // A fetch whose save answers the same: it follows to the same page.
  await page.loadURL('https://op.test/w')
  const fetchRedirect = await page.executeJavaScript(`fetch('/w/redirect', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'name=x${i}' }).then(async r => ({ url: r.url, status: r.status, text: await r.text() }), () => 'failed')`, true)
  const mine = hits.filter(h => [`w${i}`, `f${i}`, `r${i}`, `x${i}`].includes(h.name))
  await win.browse.leave()
  win.close()
  return { answer, formLanded, redirectLanded, fetchRedirect, copies: mine.filter(h => !h.original).length, originals: mine.filter(h => h.original).length, records: writer.records().map(r => r.outcome) }
}

app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  startSite()
  const cases: Array<[When, How, Kind]> = [
    ['before-permit', 'detach', 'fetch'], ['sending', 'detach', 'fetch'], ['after-answer', 'detach', 'fetch'],
    ['before-permit', 'detach', 'form'], ['sending', 'detach', 'keepalive'],
    // A keepalive write outlives its page: closing the window let its original out before the fix.
    ['before-permit', 'close', 'keepalive'], ['sending', 'close', 'keepalive'], ['after-answer', 'close', 'keepalive'],
    ['sending', 'reload', 'fetch'],
  ]
  const out: unknown[] = []
  let i = 0
  for (const [when, how, kind] of cases) out.push(await one(i++, when, how, kind))
  const whole = await uncut(i++)
  const reads: unknown[] = []
  for (const kind of ['form', 'fetch'] as const) for (const who of ['u1', null]) reads.push(await heldReads(i++, kind, who))
  const gone: unknown[] = []
  const losses: Array<[Lost, Kind]> = [
    ['gives-up', 'fetch'], ['gives-up', 'keepalive'], ['reload', 'fetch'], ['reload', 'keepalive'], ['empty', 'fetch'], ['empty', 'keepalive'],
    ['moves', 'fetch'], ['moves', 'keepalive'], ['moves', 'form'],
    ['frame-goes', 'fetch'], ['frame-goes', 'keepalive'], ['second-closes', 'fetch'], ['second-closes', 'keepalive'], ['detach', 'fetch'],
  ]
  for (const [how, kind] of losses) gone.push(await lost(i++, how, kind))
  writeResult({ cases: out, reads, gone, uncut: whole })
  app.exit(0)
}).catch(error => { writeResult({ error: error instanceof Error ? error.stack : String(error) }); app.exit(1) })
