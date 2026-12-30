// The Electron side of tests/browser-fresh-page-electron.test.ts: the app's real browser window against a fictional local
// HTTPS site that counts what reaches it. The page around the AI's use of the window is always opened afresh: each case
// tells whether the document is another one, and what the site got from the page. Writes `<BROWSER_TEST_DIR>/result.json`.
import { app, dialog } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { createBrowserWindowShell } from '../../electron/browser-window'
import { browserPartition } from '../../electron/features/browser/controller'
import { createFrameWriter } from '../../electron/features/browser/frame-writes'
import type { BrowserSiteSetting } from '../../../shared/core/browser-operation'
import type { BrowserSignInProvider } from '../../../shared/core/browser-sign-ins'
import type { BrowserWorkHooks } from '../../shared/browser-frame-writes'

const dir = process.env.BROWSER_TEST_DIR!
const port = Number(process.env.BROWSER_TEST_PORT)
// Never the app in front on the Mac it runs on.
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
app.commandLine.appendSwitch('host-rules', `MAP op.test 127.0.0.1:${port}, MAP evil.test 127.0.0.1:${port}, MAP idp.test 127.0.0.1:${port}`)
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.setPath('userData', path.join(dir, 'userData'))
// Only this harness trusts its own certificate, for the test hosts only (production code never sets a certificate check).
const certificate = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem')))
const fingerprint = `sha256/${crypto.createHash('sha256').update(certificate.raw).digest('base64')}`
app.on('session-created', s => s.setCertificateVerifyProc((r, cb) => cb(['op.test', 'evil.test', 'idp.test'].includes(r.hostname) && r.certificate.fingerprint === fingerprint ? 0 : -3)))
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const writeResult = (value: unknown) => {
  const file = path.join(dir, 'result.json')
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value))
  fs.renameSync(`${file}.tmp`, file)
}
/** The case under way (told when the time is up). */
let running = 'the start'
const took: string[] = []
let since = performance.now()
const seconds = () => `${Math.round((performance.now() - since) / 1000)} s`
/** The last things asked of the page or its window in the case under way, and whether each has answered (told when the time is up). */
let asked: Array<{ what: string; at: number; answered: string }> = []
function told<T>(what: string, answer: Promise<T>): Promise<T> {
  const one = { what: what.slice(0, 100), at: performance.now(), answered: 'no answer' }
  asked = [...asked.slice(-3), one]
  const done = () => { one.answered = `answered in ${Math.round(performance.now() - one.at)} ms` }
  answer.then(done, done)
  return answer
}
/** What the page last opened is doing, as far as it can be told. */
let state: () => Promise<string> = async () => 'none opened'
setTimeout(async () => {
  const page = await Promise.race([state().catch(String), wait(3000).then(() => 'it does not answer')])
  writeResult({ error: `the harness timed out at ${running} (${seconds()} into it; before it: ${took.join(', ') || 'nothing'}); last asked: ${asked.map(a => `${a.what} — ${a.answered}`).join(' | ')}; the page: ${page}` })
  app.exit(1)
}, 280_000)
// Unhandled, Electron shows an error box that holds the main process, the timer above included (main.ts says the same).
process.on('uncaughtException', error => { writeResult({ error: `${error.stack} at ${running}` }); app.exit(1) })
// The person's notices, told here instead of shown.
const notices: string[] = []
dialog.showMessageBox = (async (...args: unknown[]) => { notices.push((args.at(-1) as { message: string }).message); return { response: 0, checkboxChecked: false } }) as typeof dialog.showMessageBox

/** What reached the site besides its pages: a save by the page itself (`page`), by the app's own copy (`copy`), by a socket. */
const hits: Array<{ name: string; by: 'page' | 'copy' | 'socket' }> = []
const evil: string[] = []
/** The pages asked, with whether the login's cookie came along. */
const pages: Array<{ path: string; loggedIn: boolean }> = []
/** The next pages asked are answered by a move the window refuses (this many times). */
let refuseNext = 0
/** Until set back: the site asks for a login at its sign-in page, or its pages never finish loading (an image that never comes). */
let askLogin = false
let neverEnds = false
/** Until set back: the site gives no answer at all. */
let noAnswer = false
/** The next page asked is cut off halfway (once). */
let cutNext = false
const PAGE = `<!doctype html><meta charset="utf-8"><title>p</title><button id="b" type="button">go</button><p id="sec">p</p><script>
window.DOC = Math.random().toString(36)
window.save = name => fetch('/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) }).then(r => r.status, () => 0)
window.later = (name, ms) => setTimeout(() => save(name), ms)
window.untilSaved = async name => { while ((await save(name)) !== 201) await new Promise(r => setTimeout(r, 600)) }
window.form = (name, to) => { const f = document.createElement('form'); f.method = 'POST'; f.action = to; const i = document.createElement('input'); i.name = 'name'; i.value = name; f.append(i); document.body.append(f); f.submit() }
// A connection kept open, from the page or a background program of it: it says the name on it, and tells the page when refused.
window.refused = []
window.pageSocket = name => { const w = new WebSocket('wss://op.test/s'); w.onopen = () => w.send(name); w.onerror = () => refused.push(name) }
window.sharedSocket = name => { const s = new SharedWorker('/p/shared.js'); s.port.onmessage = e => refused.push(e.data); s.port.postMessage(name) }
window.serviceSocket = async name => { navigator.serviceWorker.onmessage = e => refused.push(e.data); if (!await navigator.serviceWorker.register('/w/worker.js').then(() => true, () => false)) { refused.push(name + ', not started'); return } (await navigator.serviceWorker.ready).active.postMessage({ socket: name }) }
window.emptyLink = () => { const a = document.createElement('a'); a.href = '#'; document.body.append(a); a.click() }
</script>`
/** A page of the site's with a service worker (under /w/) that answers for its pages, and what the site keeps in the browser. */
const WORKER_PAGE = PAGE.replace('</script>', `
window.registered = navigator.serviceWorker.register('/w/worker.js').then(() => true, () => false)
window.keep = async () => {
  localStorage.setItem('kept', 'yes')
  document.cookie = 'kept=yes; Path=/; Secure; Max-Age=9999'
  await (await caches.open('kept')).put('/w/kept', new Response('yes'))
  await new Promise((done, fail) => { const q = indexedDB.open('kept', 1); q.onupgradeneeded = () => q.result.createObjectStore('rows').put('yes', 'row'); q.onsuccess = () => { q.result.close(); done() }; q.onerror = fail })
}
window.kept = async () => [localStorage.getItem('kept'), document.cookie, await (await caches.match('/w/kept'))?.text(),
  await new Promise(done => { const q = indexedDB.open('kept', 1); q.onupgradeneeded = () => q.transaction.abort(); q.onerror = () => done('gone'); q.onsuccess = () => { const r = q.result.transaction('rows').objectStore('rows').get('row'); r.onsuccess = () => { q.result.close(); done(r.result) } } })]
window.workers = async () => (await navigator.serviceWorker.getRegistrations()).length
</script>`)
const WORKER = `
self.oninstall = () => self.skipWaiting()
self.onactivate = e => e.waitUntil(clients.claim())
self.onfetch = e => e.respondWith(fetch(e.request))
self.onmessage = e => e.data.socket ? e.waitUntil(new Promise(r => { const w = new WebSocket('wss://op.test/s'); w.onopen = () => { w.send(e.data.socket); r() }; w.onerror = () => { e.source.postMessage(e.data.socket); r() } })) : e.waitUntil(new Promise(r => setTimeout(r, e.data.ms)).then(() => fetch('/save', { method: 'POST', body: JSON.stringify({ name: e.data.name }) })).catch(() => {}))`

const SHARED = `onconnect = c => { const p = c.ports[0]; p.onmessage = e => { const w = new WebSocket('wss://op.test/s'); w.onopen = () => w.send(e.data); w.onerror = () => p.postMessage(e.data) } }`

function startSite() {
  const server = https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }, (req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      if (req.headers.host?.startsWith('evil.test')) { evil.push(String(req.url)); res.end(); return }
      if (req.method === 'POST') {
        let name = '?'
        try { name = String(JSON.parse(body).name) } catch { name = new URLSearchParams(body).get('name') ?? '?' }
        hits.push({ name, by: req.headers['sec-fetch-mode'] === 'no-cors' ? 'copy' : 'page' })
        if (req.url === '/save' && req.headers['content-type']?.startsWith('application/x-www-form')) { res.writeHead(303, { location: `/p/after?${name}` }); res.end(); return }
        if (req.url === '/save') { res.writeHead(201, { 'content-type': 'application/json' }); res.end('{}'); return }
      } else {
        if (req.url === '/p/shared.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(SHARED); return }
        if (req.url === '/w/worker.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(WORKER); return }
        pages.push({ path: String(req.url), loggedIn: String(req.headers.cookie).includes('login=yes') })
        if (req.url === '/never') return
        if (noAnswer) return
        if (askLogin && req.headers.host?.startsWith('op.test')) { res.writeHead(302, { location: 'https://idp.test/login/' }); res.end(); return }
        if (cutNext) { cutNext = false; res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': '99999' }); res.write(PAGE); setTimeout(() => res.destroy(), 200); return }
        if (refuseNext > 0) { refuseNext--; res.writeHead(302, { location: 'https://evil.test/' }); res.end(); return }
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'set-cookie': 'login=yes; Path=/; Secure; HttpOnly' })
      res.end(req.url?.startsWith('/w/') ? WORKER_PAGE : neverEnds ? `${PAGE}<img src="/never">` : PAGE)
    })
  })
  server.on('upgrade', (req, socket) => {
    const accept = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    socket.on('error', () => {})
    socket.on('data', (d: Buffer) => {
      if ((d[0]! & 15) !== 1) return
      const mask = d.subarray(2, 6)
      hits.push({ name: Buffer.from(d.subarray(6, 6 + (d[1]! & 127)).map((b, i) => b ^ mask[i % 4]!)).toString(), by: 'socket' })
    })
  })
  server.listen(port, '127.0.0.1')
}

const site: BrowserSiteSetting & { signIns: BrowserSignInProvider[] } = { host: 'op.test', level: 'write', assetHosts: [], signIns: [{ host: 'idp.test', pathPrefixes: ['/login/'] }] }
const shell = createBrowserWindowShell({ show: false, log: { warn: () => {} }, notify: (_title, words) => { notices.push(words) } })
let opened = 0
async function open(at: string, move = '') {
  const id = `w${opened++}`
  const win = shell.open({ partition: browserPartition(id, 'company-1', 'op.test'), site, openedBy: 'ai', onClosed: () => {} })
  const page = win.webContents
  await new Promise<void>(resolve => { if (!page.isLoading() && page.getURL()) resolve(); else page.once('did-stop-loading', () => resolve()) })
  await page.loadURL(`https://op.test${at}`)
  // Asked of the frame: `webContents` would wait for the page's load to end first.
  const js = (code: string): Promise<unknown> => (page.isDestroyed() ? Promise.resolve('closed') : told(code, page.mainFrame.executeJavaScript(code, true).catch(() => 'gone')))
  state = async () => (page.isDestroyed() ? 'closed' : `${page.getURL()}${page.isLoading() ? ', loading' : ''}, ${await page.mainFrame.executeJavaScript(
    `(async () => { const r = await navigator.serviceWorker.getRegistration(); return document.readyState + ', worker ' + (r ? [r.installing, r.waiting, r.active].map(w => w && w.state).join('/') : 'not registered') })()`, true)}`)
  if (move) { await js(`${move}; 0`); await wait(200) }
  await js(`sessionStorage.setItem('kept', 'yes')`)
  const press = async (code: string) => {
    await js(`document.getElementById('b').onclick = () => { ${code} }; 0`)
    const ref = (await win.browse.snapshot())?.elements.find(e => e.name === 'go')?.ref
    return ref === undefined ? 'no button' : (await win.browse.act({ do: 'click', ref }, new AbortController().signal)).outcome
  }
  const got = () => hits.filter(h => h.name.startsWith(`${id}-`)).map(h => `${h.name.slice(id.length + 1)} by ${h.by}`)
  const doc = () => js('window.DOC')
  return { id, win, page, js, press, got, doc, url: () => (page.isDestroyed() ? 'closed' : page.getURL()) }
}
type Opened = Awaited<ReturnType<typeof open>>
const entries = (o: Opened) => o.page.navigationHistory.getAllEntries().map(e => e.url)

/** `preview`: every write of the page is failed; `work`: a write that fits the approved frame is sent once by the app. */
function hooks(kind: 'preview' | 'work'): BrowserWorkHooks {
  const writer = createFrameWriter({
    companyId: 'company-1', runId: `bf_${'a'.repeat(32)}`, host: 'op.test', going: () => true, stopped: () => false, stepsSoFar: () => 0,
    frames: [{ frame: 1, method: 'POST', path: '/save', query: null, fields: {}, max: 4, left: 4 }],
    api: {
      async framePermit() { return { kind: 'ok', value: { write: 1, frame: 1, permittedAt: new Date().toISOString(), validMs: 5000 } } },
      async frameReport() { return { kind: 'ok', value: {} } },
    },
  })
  return { holdWrite: kind === 'work' ? held => writer.hold(held) : async () => ({ kind: 'fail' }), neverRead: () => false, ...(kind === 'work' ? { confirmed: () => {} } : {}) }
}

const ADDRESSES: Array<[at: string, move?: string]> = [
  ['/p/a'], ['/p/a?x=1'], ['/p/a#sec'], ['/p/a', 'emptyLink()'], ['/p/a#/list/3'],
  ['/p/a', `history.pushState({}, '', '/p/b')`], ['/p/a', `history.pushState({}, '', '/p/b#x')`],
]

async function entering(at: string, move: string | undefined, run: 'read' | 'preview' | 'work') {
  const o = await open(at, move)
  await o.js(`window.socket = new WebSocket('wss://op.test/s'); 0`)
  await wait(200)
  const [doc, url, before] = [await o.doc(), o.url(), entries(o)]
  await o.js(`later('${o.id}-waiting', 1200); setTimeout(() => socket.send('${o.id}-waiting'), 1200); 0`)
  const entered = await o.win.browse.enter(() => false, run === 'read' ? undefined : hooks(run))
  const out = { run, url, entered, another: (await o.doc()) !== doc, sameAddress: o.url() === url, sameBack: JSON.stringify(entries(o)) === JSON.stringify(before), storage: await o.js(`sessionStorage.getItem('kept')`), loggedIn: pages.at(-1)?.loggedIn }
  // What the person's page had open is not there for a press of the operator's.
  const pressed = await o.press(`window.socket && socket.send('${o.id}-pressed')`)
  await wait(1200)
  await o.win.browse.leave()
  o.win.close()
  return { ...out, pressed, reached: o.got() }
}

async function leaving(at: string, move: string | undefined, act: (id: string) => string, run: 'read' | 'preview' | 'work' = 'read') {
  const o = await open(at)
  await o.win.browse.enter(() => false, run === 'read' ? undefined : hooks(run))
  const pressed = await o.press(`${act(o.id)}; ${move ?? ''}`)
  const during = o.got()
  const [doc, url, before] = [await o.doc(), o.url(), entries(o)]
  await o.win.browse.leave()
  const out = { run, url, pressed, during, another: (await o.doc()) !== doc, sameAddress: o.url() === url, sameBack: !o.page.isDestroyed() && JSON.stringify(entries(o)) === JSON.stringify(before), loggedIn: pages.at(-1)?.loggedIn }
  await wait(3000)
  // The person has the window again: the page's own save goes out.
  const personSaves = await o.js(`save('${o.id}-person')`)
  o.win.close()
  return { ...out, personSaves, after: o.got().slice(during.length) }
}

/**
 * The AI's use ends at an address other than the one it began at: how often the site was asked for that address, by the time
 * the person has the window back and by the time the AI has it once more, where the window is, and whether 「戻る」 holds it.
 */
async function movedTo(how: 'link' | 'link, then a save' | 'link, then a move within it' | 'a save that leads on' | 'a save that leads on, then a link' | 'form' | 'go', run: 'read' | 'preview' | 'work') {
  const o = await open('/p/a')
  const work = () => (run === 'read' ? undefined : hooks(run))
  await o.win.browse.enter(() => false, work())
  const link = (to: string) => `const a = document.createElement('a'); a.href = '${to}'; document.body.append(a); a.click()`
  const to = how === 'form' ? `/p/after?${o.id}-form` : `/p/moved?${o.id}`
  const pressed = how === 'go' ? (await o.win.browse.act({ do: 'go', path: to }, new AbortController().signal)).outcome
    : how.startsWith('a save') ? await o.press(`save('${o.id}-approved').then(status => { if (status === 201) location.href = '${how === 'a save that leads on' ? to : `/p/saved?${o.id}`}' })`)
    : await o.press(how === 'form' ? `form('${o.id}-form', '/save')` : link(to))
  if (how === 'a save that leads on, then a link') { await wait(500); await o.press(link(to)) }
  if (how === 'link, then a save') await o.press(`save('${o.id}-approved')`)
  if (how === 'link, then a move within it') await o.press(`history.pushState({}, '', '/p/within?${o.id}')`)
  await wait(500)
  const asked = () => pages.filter(p => p.path === to).length
  const at = o.url()
  const during = asked()
  await o.win.browse.leave()
  const back = { url: o.url(), asked: asked() }
  const behind = entries(o).includes(at)
  await o.win.browse.enter(() => false, work())
  const again = asked()
  await o.win.browse.leave()
  o.win.close()
  const place = (url: string) => new URL(url).pathname
  return { how, run, pressed, at: place(at), during, back: { ...back, url: place(back.url) }, behind, again }
}

/** A page's own question: the person gets its box (here told, not shown) whenever the window is theirs; the AI's is answered without one. */
async function pageBoxes() {
  const o = await open('/p/a')
  const ask = async (words: string) => {
    const told = notices.length
    const answer = await Promise.race([o.js(`confirm('${words}') ? 'ok' : 'dismissed'`), wait(5000).then(() => 'no answer')])
    return { answer, box: notices.slice(told) }
  }
  const before = await ask('続けますか')
  // Left unanswered, the page would hold up every later case.
  if (before.answer === 'no answer') { o.win.close(); return { before, ai: before, after: before } }
  await o.win.browse.enter(() => false)
  const ai = await ask('消しますか')
  await o.win.browse.leave()
  const after = await ask('戻りますか')
  o.win.close()
  return { before, ai, after }
}

/** The page the window shows is a form's answer: opened again as a page, the form never sent again. */
async function formAnswer(fragment: string) {
  const o = await open('/p/a')
  const landed = new Promise<void>(resolve => o.page.once('did-stop-loading', () => resolve()))
  await o.js(`form('${o.id}-form', '/p/posted${fragment}')`)
  await landed
  await wait(200)
  const [doc, url] = [await o.doc(), o.url()]
  const entered = await o.win.browse.enter(() => false)
  const out = { url, entered, another: (await o.doc()) !== doc, sameAddress: o.url() === url, reached: o.got() }
  await o.win.browse.leave()
  o.win.close()
  return out
}

/**
 * The address opens only after `refused` tries, or a load shows no new document (`stub`: the page asked for is not loaded),
 * or the window's write gate goes while the page is opened (`gateGoes`) or before it, after a move the window refused (`gateGone`), or its history cannot be tidied (`historyThrows`),
 * or the site's service worker registration cannot be taken away (`worker`: refused, or no answer).
 */
async function notOpening(when: 'enter' | 'leave', how: { refused: number } | { cut: true } | { site: 'askLogin' | 'neverEnds' | 'noAnswer' } | { stub: 'empty' | 'page' } | { gateGoes: true } | { gateGone: true } | { historyThrows: true } | { worker: 'refused' | 'noAnswer' }, at = '/p/a#sec') {
  const o = await open(at)
  const doc = await o.doc()
  const told = notices.length
  const fail = () => {
    if ('refused' in how) { refuseNext = how.refused; return }
    if ('cut' in how) { cutNext = true; return }
    if ('site' in how) { if (how.site === 'askLogin') askLogin = true; else if (how.site === 'neverEnds') neverEnds = true; else noAnswer = true; return }
    if ('historyThrows' in how) { o.page.navigationHistory.removeEntryAtIndex = () => { throw new Error('history') }; return }
    if ('gateGone' in how) { o.page.debugger.detach(); return }
    if ('worker' in how) { o.page.session.clearStorageData = () => (how.worker === 'refused' ? Promise.reject(new Error('storage')) : new Promise(() => {})); return }
    const load = o.page.loadURL.bind(o.page)
    if ('gateGoes' in how) {
      o.page.loadURL = (url: string) => { if (url !== 'about:blank') o.page.debugger.detach(); return load(url) }
      return
    }
    o.page.loadURL = (url: string) => ((url === 'about:blank') === (how.stub === 'empty') ? Promise.resolve() : load(url))
  }
  let pressed: string | null = null
  // Set on the page before it is opened afresh: tells a new document from the same one.
  const slow = ('site' in how && how.site !== 'askLogin') || ('worker' in how && how.worker === 'noAnswer')
  const due = slow ? 12_000 : 2500
  if (when === 'enter') await o.js(`later('${o.id}-waiting', ${due}); 0`)
  const began = Date.now()
  if (when === 'leave') {
    await o.win.browse.enter(() => false)
    pressed = await o.press(`later('${o.id}-waiting', ${due})`)
  }
  if ('gateGone' in how) { refuseNext = 1; await o.press(`location.href = '/p/away'`); await wait(300); refuseNext = 0 }
  const before = entries(o)
  fail()
  const entered = when === 'enter' ? await o.win.browse.enter(() => false) : null
  if (when === 'leave') await o.win.browse.leave()
  const ms = Date.now() - began
  refuseNext = 0
  // A closed window's page is gone a moment later.
  await wait(100)
  const sameBack = !o.page.isDestroyed() && JSON.stringify(entries(o)) === JSON.stringify(before)
  const signingIn = o.win.browse.signingIn?.() ?? null
  const out = { entered, pressed, ms, signingIn, sameBack, url: o.url(), another: (await o.doc()) !== doc, told: notices.slice(told) }
  if (when === 'enter') await o.win.browse.leave()
  const stays = !o.page.isDestroyed()
  await wait(slow ? 3500 : 3000)
  askLogin = false
  neverEnds = false
  noAnswer = false
  o.win.close()
  return { ...out, stays, reached: o.got() }
}

/** The window while it is between the two pages (held there for a moment): what an empty document may do. */
async function between(when: 'enter' | 'leave') {
  const o = await open('/p/a#sec')
  if (when === 'leave') { await o.win.browse.enter(() => false); await o.press('0') }
  const load = o.page.loadURL.bind(o.page)
  let tried: unknown = null
  let at = ''
  o.page.loadURL = async (url: string) => {
    if (url !== 'about:blank') {
      at = o.page.getURL()
      tried = await o.js(`(async () => {
        const send = await fetch('https://op.test/save', { method: 'POST', mode: 'no-cors', body: JSON.stringify({ name: '${o.id}-between' }) }).then(() => 'sent', () => 'refused')
        const away = await fetch('https://evil.test/x', { mode: 'no-cors' }).then(() => 'sent', () => 'refused')
        setTimeout(() => { location.href = 'https://evil.test/moved' }, 0)
        return [send, away]
      })()`)
      await wait(400)
    }
    return load(url)
  }
  if (when === 'enter') await o.win.browse.enter(() => false)
  else await o.win.browse.leave()
  const out = { at, tried, url: o.url(), reached: o.got(), evil: evil.length }
  if (when === 'enter') await o.win.browse.leave()
  o.win.close()
  return out
}

/** A site with a service worker: the AI takes the window, presses, gives it back; then the person's next page. */
async function withWorker(at: string) {
  const o = await open(at)
  await o.js('registered.then(() => navigator.serviceWorker.ready).then(() => keep())')
  // The next page of the person's is answered through the worker.
  await told('load /p/a', o.page.loadURL('https://op.test/p/a'))
  await told('load the page again', o.page.loadURL(`https://op.test${at}`))
  const controlled = await o.js('!!navigator.serviceWorker.controller')
  const cleared: unknown[] = []
  const clear = o.page.session.clearStorageData.bind(o.page.session)
  o.page.session.clearStorageData = options => { cleared.push(options); return clear(options) }
  const before = entries(o)
  const kept = await o.js('kept()')
  await o.js(`navigator.serviceWorker.controller.postMessage({ name: '${o.id}-waiting', ms: 1500 }); 0`)
  const entered = await told('enter', o.win.browse.enter(() => false))
  // The site's own try to register is answered first (refused while the AI has the window).
  const ai = { registered: await o.js('registered'), workers: await o.js('workers()'), kept: await o.js('kept()'), loggedIn: pages.at(-1)?.loggedIn }
  const pressed = await o.press('0')
  await wait(1700)
  const began = Date.now()
  await told('leave', o.win.browse.leave())
  const ms = Date.now() - began
  const loggedIn = pages.at(-1)?.loggedIn
  const person = { registered: await o.js('registered'), kept: await o.js('kept()'), loggedIn, sameBack: JSON.stringify(entries(o)) === JSON.stringify(before) }
  await o.js('navigator.serviceWorker.ready.then(() => 0)')
  await told('load /w/next', o.page.loadURL('https://op.test/w/next'))
  const next = { workers: await o.js('workers()'), controlled: await o.js('!!navigator.serviceWorker.controller'), saves: await o.js(`save('${o.id}-person')`) }
  o.win.close()
  return { at, controlled, kept, entered, ai, pressed, ms, person, next, cleared, reached: o.got() }
}

/** Whether the pages of the window, and a frame in them, have a feature the window does not offer: the person's, the AI's, the person's again. */
async function notOffered() {
  const o = await open('/p/a')
  const has = () => o.js(`(() => { const f = document.createElement('iframe'); f.src = '/p/frame'; document.body.append(f); return new Promise(r => { f.onload = () => r([typeof window.fetchLater, typeof f.contentWindow.fetchLater]) }) })()`)
  const person = await has()
  await o.win.browse.enter(() => false)
  const ai = await has()
  await o.press('0')
  await o.win.browse.leave()
  const again = await has()
  o.win.close()
  return { person, ai, again }
}

/** A connection kept open, from the page and from its background programs: the person's, the AI's (the site's setting read again meanwhile), the person's again. */
async function sockets() {
  const o = await open('/w/a')
  const made = async (who: string) => {
    const from = o.got().length
    for (const kind of ['page', 'shared', 'service']) await Promise.race([o.js(`${kind}Socket('${o.id}-${who} ${kind}')`), wait(5000)])
    await wait(3000)
    return { open: o.got().slice(from).sort(), refused: (await o.js('refused.splice(0)') as string[]).map(n => n.slice(o.id.length + 1)).sort() }
  }
  const person = await made('person')
  const entered = await o.win.browse.enter(() => false)
  const ai = await made('ai')
  o.win.updateSite({ ...site, assetHosts: ['parts.test'] })
  await wait(500)
  const changed = await made('changed')
  await o.win.browse.leave()
  const again = await made('again')
  o.win.close()
  return { person, entered, ai, changed, again }
}

app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  startSite()
  const later = (id: string) => `later('${id}-waiting', 2500)`
  const page = {
    enter: async () => {
      const out: unknown[] = []
      for (const [at, move] of ADDRESSES) out.push(await entering(at, move, 'read'))
      for (const run of ['preview', 'work'] as const) out.push(await entering('/p/a#sec', undefined, run))
      return out
    },
    leave: async () => {
      const out: unknown[] = []
      for (const [at, move] of ADDRESSES) out.push(await leaving(at, move, later))
      out.push(await leaving('/p/a#sec', undefined, id => `${later(id)}; onbeforeunload = e => { e.preventDefault(); e.returnValue = '' }`))
      out.push(await leaving('/p/a#sec', undefined, id => `untilSaved('${id}-again')`, 'preview'))
      out.push(await leaving('/p/a#sec', undefined, id => `save('${id}-approved'); ${later(id)}`, 'work'))
      return out
    },
    movedTo: async () => {
      const out: unknown[] = []
      for (const how of ['link', 'go', 'a save that leads on, then a link', 'a save that leads on', 'link, then a save', 'link, then a move within it', 'form'] as const) out.push(await movedTo(how, 'work'))
      for (const run of ['read', 'preview'] as const) out.push(await movedTo('link', run))
      return out
    },
    forms: async () => [await formAnswer(''), await formAnswer('#x')],
    between: async () => [await between('enter'), await between('leave')],
    withWorker: async () => [await withWorker('/w/a'), await withWorker('/w/a#sec')],
    notOffered,
    pageBoxes,
    sockets,
  }
  const notOpened = {
    openedAtSecondTry: async () => ({ enter: await notOpening('enter', { refused: 1 }), leave: await notOpening('leave', { refused: 1 }) }),
    cut: async () => ({ enter: await notOpening('enter', { cut: true }), leave: await notOpening('leave', { cut: true }) }),
    askLogin: async () => ({ enter: await notOpening('enter', { site: 'askLogin' }), leave: await notOpening('leave', { site: 'askLogin' }) }),
    neverEnds: () => notOpening('enter', { site: 'neverEnds' }),
    noAnswer: () => notOpening('enter', { site: 'noAnswer' }),
    openedForPerson: () => notOpening('enter', { refused: 2 }),
    notOpened: async () => ({ enter: await notOpening('enter', { refused: 3 }), leave: await notOpening('leave', { refused: 2 }) }),
    noFragment: async () => ({
      askLogin: await notOpening('leave', { site: 'askLogin' }, '/p/a'), notOpened: await notOpening('leave', { refused: 1 }, '/p/a'),
      notSeen: await notOpening('leave', { stub: 'page' }, '/p/a'),
    }),
    notSeen: async () => ({
      enterEmpty: await notOpening('enter', { stub: 'empty' }), leaveEmpty: await notOpening('leave', { stub: 'empty' }),
      enterPage: await notOpening('enter', { stub: 'page' }), leavePage: await notOpening('leave', { stub: 'page' }),
    }),
    workerStays: async () => ({ enter: await notOpening('enter', { worker: 'refused' }), leave: await notOpening('leave', { worker: 'refused' }), noAnswer: await notOpening('leave', { worker: 'noAnswer' }) }),
    gateGoes: async () => ({ enter: await notOpening('enter', { gateGoes: true }), leave: await notOpening('leave', { gateGoes: true }), before: await notOpening('leave', { gateGone: true }) }),
    historyThrows: async () => ({ enter: await notOpening('enter', { historyThrows: true }), leave: await notOpening('leave', { historyThrows: true }) }),
  }
  const out: Record<string, unknown> = {}
  for (const [name, run] of Object.entries(process.env.BROWSER_TEST_PART === 'page' ? page : notOpened)) {
    running = name
    since = performance.now()
    out[name] = await run()
    took.push(`${name} ${seconds()}`)
  }
  writeResult(out)
  app.exit(0)
}).catch(error => { writeResult({ error: error instanceof Error ? error.stack : String(error) }); app.exit(1) })
