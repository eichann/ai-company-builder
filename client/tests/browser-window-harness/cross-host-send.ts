// The Electron side of tests/browser-cross-host-send-electron.test.ts. No app code: a sandboxed window of a fictional site
// sends to a second host of the same registrable domain, and this notes what each place a request can be judged at is
// shown — the session's hooks (`webRequest`) and the page's DevTools connection (`Fetch`) — and what reached the server.
// Writes `<BROWSER_TEST_DIR>/result.json`.
import { app, BrowserWindow, session } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'

const dir = process.env.BROWSER_TEST_DIR!
const port = Number(process.env.BROWSER_TEST_PORT)
const PAGE_HOST = 'www.example.test'
const DATA_HOST = 'data.example.test'
// Two companies under one public suffix: the last two labels are the same, the owners are not.
const SUFFIX_PAGE_HOST = 'www.alpha.co.jp'
const HOSTS = [PAGE_HOST, DATA_HOST, 'data.other.test', SUFFIX_PAGE_HOST, 'data.alpha.co.jp', 'data.beta.co.jp']
// Never the app in front on the Mac it runs on.
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
app.commandLine.appendSwitch('host-rules', HOSTS.map(h => `MAP ${h} 127.0.0.1:${port}`).join(', '))
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.setPath('userData', path.join(dir, 'userData'))
// Only this harness trusts its own certificate, for the test hosts only.
const certificate = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem')))
const fingerprint = `sha256/${crypto.createHash('sha256').update(certificate.raw).digest('base64')}`
app.on('session-created', s => s.setCertificateVerifyProc((r, cb) => cb(HOSTS.includes(r.hostname) && r.certificate.fingerprint === fingerprint ? 0 : -3)))
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const writeResult = (value: unknown) => {
  const file = path.join(dir, 'result.json')
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value))
  fs.renameSync(`${file}.tmp`, file)
}
let scene = 'the start'
setTimeout(() => { writeResult({ error: `the harness timed out at ${scene}` }); app.exit(1) }, 240_000)

/** What reached the server. */
interface Hit { method: string; host: string; path: string; body: string }
const hits: Hit[] = []
/** What one place was shown. `before` / `headers`: the session's hooks; `fetch`: the DevTools pause. */
interface Seen {
  at: 'before' | 'headers' | 'fetch'
  method: string
  host: string
  path: string
  body?: string
  /** `before`: what the body came as. */
  parts?: string[]
  /** `before`: whether the frame that sent it is the window's top frame. */
  topFrame?: boolean
  fetchSite?: string
  requestedMethod?: string
  contentType?: string
  override?: boolean
}
const seen: Seen[] = []

const PAGE = '<!doctype html><meta charset="utf-8"><title>page</title><p>page</p>'
function startServer() {
  const tls = { key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }
  https.createServer(tls, (req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      const host = String(req.headers.host ?? '').split(':')[0]!
      const url = req.url ?? '/'
      hits.push({ method: req.method ?? '', host, path: url, body: body.slice(0, 200) })
      res.setHeader('access-control-allow-origin', String(req.headers.origin ?? `https://${PAGE_HOST}`))
      res.setHeader('access-control-allow-credentials', 'true')
      res.setHeader('access-control-allow-headers', 'content-type, x-extra, x-http-method-override')
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
      // `/redirect-…`: 307, the method and body kept by the browser.
      if (url.startsWith('/redirect-same/')) { res.writeHead(307, { location: `/moved/${url.slice('/redirect-same/'.length)}` }); res.end(); return }
      if (url.startsWith('/redirect-back/')) { res.writeHead(307, { location: `https://${PAGE_HOST}/moved/${url.slice('/redirect-back/'.length)}` }); res.end(); return }
      res.setHeader('content-type', host === PAGE_HOST && req.method === 'GET' ? 'text/html; charset=utf-8' : 'application/json')
      res.end(host === PAGE_HOST && req.method === 'GET' ? PAGE : '{"ok":true}')
    })
  }).listen(port, '127.0.0.1')
}

/** What a case does with a request at each place. */
interface Rule {
  cancel?: (method: string) => boolean
  /** Refused at the headers hook. */
  cancelHeaders?: (method: string, override: boolean) => boolean
  /** What to do with a DevTools pause (default: continue it). */
  pause?: (requestId: string, method: string) => void
}
let rule: Rule = {}

async function main() {
  await app.whenReady()
  startServer()
  const ses = session.fromPartition('cross-host-send')
  let top: Electron.WebFrameMain | null = null
  const parse = (url: string) => { const u = new URL(url); return { host: u.hostname, path: u.pathname } }
  ses.webRequest.onBeforeRequest((d, callback) => {
    const data = d.uploadData ?? []
    const bytes = data.length > 0 && data.every(x => !x.file && !x.blobUUID && x.bytes)
    seen.push({
      at: 'before', method: d.method, ...parse(d.url),
      parts: data.map(x => (x.blobUUID ? 'blob' : x.file ? 'file' : x.bytes ? 'bytes' : 'none')),
      ...(bytes ? { body: Buffer.concat(data.map(x => x.bytes)).toString('utf8') } : {}),
      topFrame: !!d.frame && !!top && d.frame === top,
    })
    callback({ cancel: rule.cancel?.(d.method) === true })
  })
  ses.webRequest.onBeforeSendHeaders((d, callback) => {
    const header = (name: string) => Object.entries(d.requestHeaders).find(([k]) => k.toLowerCase() === name)?.[1]
    seen.push({ at: 'headers', method: d.method, ...parse(d.url), fetchSite: header('sec-fetch-site'), requestedMethod: header('access-control-request-method'), contentType: header('content-type'), override: header('x-http-method-override') !== undefined })
    callback({ cancel: rule.cancelHeaders?.(d.method, header('x-http-method-override') !== undefined) === true })
  })

  const win = new BrowserWindow({ show: false, webPreferences: { partition: 'cross-host-send', sandbox: true, contextIsolation: true, nodeIntegration: false } })
  const contents = win.webContents
  await win.loadURL(`https://${PAGE_HOST}/`)
  top = contents.mainFrame
  const dbg = contents.debugger
  const onMessage = (_event: unknown, method: string, params: { requestId: string; request: { url: string; method: string; postData?: string } }) => {
    if (method !== 'Fetch.requestPaused') return
    const request = params.request
    seen.push({ at: 'fetch', method: request.method, ...parse(request.url), ...(request.postData !== undefined ? { body: request.postData } : {}) })
    if (rule.pause) rule.pause(params.requestId, request.method)
    else void dbg.sendCommand('Fetch.continueRequest', { requestId: params.requestId }).catch(() => {})
  }
  const attach = async () => {
    dbg.attach('1.3')
    dbg.on('message', onMessage)
    await dbg.sendCommand('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] })
  }
  const detach = () => { dbg.removeListener('message', onMessage); dbg.detach() }

  // Each send has its own path, so what was seen of it is told apart. A send that never settles is given 3 s.
  const run = (script: string) => contents.executeJavaScript(`Promise.race([(${script}), new Promise(r => setTimeout(() => r('no answer'), 3000))])`) as Promise<unknown>
  const post = (p: string, init: string) => `fetch('https://${DATA_HOST}${p}', { method: 'POST', credentials: 'include', ${init} }).then(r => r.status, () => 'failed')`
  const json = `headers: { 'content-type': 'application/json' }, body: JSON.stringify({ q: 'list', page: 1 })`
  const form = `body: new URLSearchParams({ q: 'list', page: '1' })`
  const cases: Record<string, { outcome: unknown; seen: Seen[]; hits: Hit[] }> = {}
  const one = async (name: string, script: (p: string) => string, r: Rule = {}) => {
    scene = name
    rule = r
    const from = { seen: seen.length, hits: hits.length }
    const outcome = await run(script(`/c/${name}`))
    await wait(500)
    cases[name] = { outcome, seen: seen.slice(from.seen), hits: hits.slice(from.hits) }
    rule = {}
  }

  const shapes: Record<string, (p: string) => string> = {
    json: p => post(p, json),
    form: p => post(p, form),
    text: p => post(p, `body: 'q=list&page=1'`),
    'extra-header': p => post(p, `headers: { 'x-extra': 'v' }, ${form}`),
    blob: p => post(p, `body: new Blob(['q=list'], { type: 'text/plain' })`),
    multipart: p => post(p, `body: (() => { const f = new FormData(); f.append('q', 'list'); return f })()`),
    large: p => post(p, `body: 'q=' + 'a'.repeat(200000)`),
    xhr: p => `new Promise(r => { const x = new XMLHttpRequest(); x.open('POST', 'https://${DATA_HOST}${p}'); x.withCredentials = true; x.onloadend = () => r(x.status); x.send(new URLSearchParams({ q: 'list' })) })`,
    keepalive: p => post(p, `keepalive: true, ${form}`),
    override: p => post(p, `headers: { 'x-http-method-override': 'DELETE' }, ${form}`),
    child: p => `new Promise(done => { const f = document.createElement('iframe'); f.src = '/frame'; f.onload = () => done(f.contentWindow.eval(${JSON.stringify(post(p, form))})); document.body.append(f) })`,
  }

  // Without the DevTools gate: what the session's hooks alone are shown.
  for (const name of ['json', 'form']) await one(`bare-${name}`, shapes[name]!)
  await attach()
  for (const [name, script] of Object.entries(shapes)) await one(name, script)
  // The session refuses: every method, or the preflight alone.
  await one('cancel-all-json', shapes.json!, { cancel: () => true })
  await one('cancel-all-form', shapes.form!, { cancel: () => true })
  await one('cancel-post-json', shapes.json!, { cancel: m => m === 'POST' })
  await one('cancel-options-json', shapes.json!, { cancel: m => m === 'OPTIONS' })
  // Refused at the headers hook: a send carrying a method-override header, and any send.
  await one('headers-refuse-override', shapes.override!, { cancelHeaders: (_m, override) => override })
  await one('headers-refuse-post', shapes.json!, { cancelHeaders: m => m === 'POST' })
  // A 307 to another path of the same host, and to the page's host: what is judged again.
  await one('redirect-same', () => post('/redirect-same/x', form))
  await one('redirect-back', () => post('/redirect-back/x', form))

  // Whose address the browser takes each to be (`sec-fetch-site`): another owner's, and under a public suffix.
  const to = (host: string) => (p: string) => shapes.form!(p).replace(DATA_HOST, host)
  await one('other-owner', to('data.other.test'))
  await contents.loadURL(`https://${SUFFIX_PAGE_HOST}/`)
  await one('suffix-own', to('data.alpha.co.jp'))
  await one('suffix-other', to('data.beta.co.jp'))
  await contents.loadURL(`https://${PAGE_HOST}/`)
  top = contents.mainFrame

  // The DevTools connection goes while a send is paused there. Racy, so each is run many times.
  const TIMES = 20
  const dropped: Record<string, { times: number; paused: number; reached: number }> = {}
  const drop = async (name: string, script: (p: string) => string, before: (requestId: string) => void, also: Rule = {}) => {
    const result = { times: TIMES, paused: 0, reached: 0 }
    for (let i = 0; i < TIMES; i++) {
      scene = `${name} ${i}`
      let gone = false
      rule = {
        ...also,
        pause: (requestId, method) => {
          if (method !== 'POST') { void dbg.sendCommand('Fetch.continueRequest', { requestId }).catch(() => {}); return }
          result.paused++
          before(requestId)
          detach()
          gone = true
        },
      }
      const p = `/drop/${name}/${i}`
      await run(script(p))
      await wait(300)
      if (hits.some(h => h.method === 'POST' && h.path === p)) result.reached++
      rule = {}
      if (gone) await attach()
    }
    dropped[name] = result
  }
  const quiet = (answer: Promise<unknown>) => { answer.catch(() => {}) }
  await drop('unanswered', shapes.form!, () => {})
  await drop('fail-sent', shapes.form!, requestId => quiet(dbg.sendCommand('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })))
  await drop('unanswered-json', shapes.json!, () => {})

  // The same, the headers hook refusing: does its no still hold once the connection is gone?
  await drop('override-refused-at-headers', shapes.override!, () => {}, { cancelHeaders: (_m, override) => override })
  writeResult({ versions: { electron: process.versions.electron, chrome: process.versions.chrome }, cases, dropped })
  app.exit(0)
}
main().catch(error => { writeResult({ error: `${scene}: ${error instanceof Error ? error.stack : String(error)}` }); app.exit(1) })
