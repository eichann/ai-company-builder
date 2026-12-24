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
setTimeout(() => { writeResult({ error: 'the harness timed out' }); app.exit(1) }, 280_000)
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
window.emptyLink = () => { const a = document.createElement('a'); a.href = '#'; document.body.append(a); a.click() }
</script>`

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
        if (req.url === '/save') { res.writeHead(201, { 'content-type': 'application/json' }); res.end('{}'); return }
      } else {
        pages.push({ path: String(req.url), loggedIn: String(req.headers.cookie).includes('login=yes') })
        if (req.url === '/never') return
        if (noAnswer) return
        if (askLogin && req.headers.host?.startsWith('op.test')) { res.writeHead(302, { location: 'https://idp.test/login/' }); res.end(); return }
        if (cutNext) { cutNext = false; res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': '99999' }); res.write(PAGE); setTimeout(() => res.destroy(), 200); return }
        if (refuseNext > 0) { refuseNext--; res.writeHead(302, { location: 'https://evil.test/' }); res.end(); return }
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'set-cookie': 'login=yes; Path=/; Secure; HttpOnly' })
      res.end(neverEnds ? `${PAGE}<img src="/never">` : PAGE)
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
const shell = createBrowserWindowShell({ show: false, log: { warn: () => {} } })
let opened = 0
async function open(at: string, move = '') {
  const id = `w${opened++}`
  const win = shell.open({ partition: browserPartition(id, 'company-1', 'op.test'), site, onClosed: () => {} })
  const page = win.webContents
  await new Promise<void>(resolve => { if (!page.isLoading() && page.getURL()) resolve(); else page.once('did-stop-loading', () => resolve()) })
  await page.loadURL(`https://op.test${at}`)
  // Asked of the frame: `webContents` would wait for the page's load to end first.
  const js = (code: string): Promise<unknown> => (page.isDestroyed() ? Promise.resolve('closed') : page.mainFrame.executeJavaScript(code, true).catch(() => 'gone'))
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
    companyId: 'company-1', runId: `bf_${'a'.repeat(32)}`, host: 'op.test', going: () => true, stepsSoFar: () => 0,
    frames: [{ frame: 1, method: 'POST', path: '/save', query: null, fields: {}, max: 4, left: 4 }],
    api: {
      async framePermit() { return { kind: 'ok', value: { write: 1, frame: 1, permittedAt: new Date().toISOString(), validMs: 5000 } } },
      async frameReport() { return { kind: 'ok', value: {} } },
    },
  })
  return { holdWrite: kind === 'work' ? held => writer.hold(held) : async () => ({ kind: 'fail' }), neverRead: () => false }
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
 * or the window's write gate goes while the page is opened (`gateGoes`), or its history cannot be tidied (`historyThrows`).
 */
async function notOpening(when: 'enter' | 'leave', how: { refused: number } | { cut: true } | { site: 'askLogin' | 'neverEnds' | 'noAnswer' } | { stub: 'empty' | 'page' } | { gateGoes: true } | { historyThrows: true }) {
  const o = await open('/p/a#sec')
  const doc = await o.doc()
  const told = notices.length
  const fail = () => {
    if ('refused' in how) { refuseNext = how.refused; return }
    if ('cut' in how) { cutNext = true; return }
    if ('site' in how) { if (how.site === 'askLogin') askLogin = true; else if (how.site === 'neverEnds') neverEnds = true; else noAnswer = true; return }
    if ('historyThrows' in how) { o.page.navigationHistory.removeEntryAtIndex = () => { throw new Error('history') }; return }
    const load = o.page.loadURL.bind(o.page)
    if ('gateGoes' in how) {
      o.page.loadURL = (url: string) => { if (url !== 'about:blank') o.page.debugger.detach(); return load(url) }
      return
    }
    o.page.loadURL = (url: string) => ((url === 'about:blank') === (how.stub === 'empty') ? Promise.resolve() : load(url))
  }
  let pressed: string | null = null
  // Set on the page before it is opened afresh: tells a new document from the same one.
  const slow = 'site' in how && how.site !== 'askLogin'
  const due = slow ? 12_000 : 2500
  if (when === 'enter') await o.js(`later('${o.id}-waiting', ${due}); 0`)
  const began = Date.now()
  if (when === 'leave') {
    await o.win.browse.enter(() => false)
    pressed = await o.press(`later('${o.id}-waiting', ${due})`)
  }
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

app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  startSite()
  const enter: unknown[] = []
  for (const [at, move] of ADDRESSES) enter.push(await entering(at, move, 'read'))
  for (const run of ['preview', 'work'] as const) enter.push(await entering('/p/a#sec', undefined, run))
  const leave: unknown[] = []
  const later = (id: string) => `later('${id}-waiting', 2500)`
  for (const [at, move] of ADDRESSES) leave.push(await leaving(at, move, later))
  leave.push(await leaving('/p/a#sec', undefined, id => `${later(id)}; onbeforeunload = e => { e.preventDefault(); e.returnValue = '' }`))
  leave.push(await leaving('/p/a#sec', undefined, id => `untilSaved('${id}-again')`, 'preview'))
  leave.push(await leaving('/p/a#sec', undefined, id => `save('${id}-approved'); ${later(id)}`, 'work'))
  writeResult({
    enter, leave,
    forms: [await formAnswer(''), await formAnswer('#x')],
    openedAtSecondTry: { enter: await notOpening('enter', { refused: 1 }), leave: await notOpening('leave', { refused: 1 }) },
    cut: { enter: await notOpening('enter', { cut: true }), leave: await notOpening('leave', { cut: true }) },
    askLogin: { enter: await notOpening('enter', { site: 'askLogin' }), leave: await notOpening('leave', { site: 'askLogin' }) },
    neverEnds: await notOpening('enter', { site: 'neverEnds' }),
    noAnswer: await notOpening('enter', { site: 'noAnswer' }),
    openedForPerson: await notOpening('enter', { refused: 2 }),
    notOpened: { enter: await notOpening('enter', { refused: 3 }), leave: await notOpening('leave', { refused: 2 }) },
    notSeen: {
      enterEmpty: await notOpening('enter', { stub: 'empty' }), leaveEmpty: await notOpening('leave', { stub: 'empty' }),
      enterPage: await notOpening('enter', { stub: 'page' }), leavePage: await notOpening('leave', { stub: 'page' }),
    },
    gateGoes: { enter: await notOpening('enter', { gateGoes: true }), leave: await notOpening('leave', { gateGoes: true }) },
    historyThrows: { enter: await notOpening('enter', { historyThrows: true }), leave: await notOpening('leave', { historyThrows: true }) },
    between: [await between('enter'), await between('leave')],
  })
  app.exit(0)
}).catch(error => { writeResult({ error: error instanceof Error ? error.stack : String(error) }); app.exit(1) })
