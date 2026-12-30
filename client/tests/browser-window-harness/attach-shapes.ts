// The Electron side of tests/browser-attach-shapes-electron.test.ts. It changes no guard of the app: it measures.
//
//   product — the app's real window (`createBrowserWindowShell`), its `attach` and its write gate, with a hold of the
//             harness's own that notes what it is handed. Nothing is allowed that the window does not allow by itself.
//   bare    — a window with no code of the app's: what Chromium shows of each send at the session's first hook and at the
//             DevTools pause, and what a page sees of a send parked there and answered (a session with the app's guards
//             cannot take a second hook: Electron keeps only the last).
//   abort   — main's own request, given up half way.
//
// The received side is what is judged: the server notes whether it got the file's real bytes or the stand-in's zeros.
// Writes `<BROWSER_TEST_DIR>/result.json`.
import { app, BrowserWindow, net, session, type WebContents } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { createBrowserWindowShell, type BrowserShellWindow } from '../../electron/browser-window'
import { createRunAttachments, type PreparedAttach, type RunAttachments } from '../../electron/features/browser/attach-files'
import { browserPartition } from '../../electron/features/browser/controller'
import { assembleHeldParts } from '../../shared/browser-attach'
import type { HeldPageWrite, HeldPageWriteAnswer } from '../../shared/browser-frame-writes'
import { PAGE_HOST, page, SHAPES, shapes, STORE_HOST } from './attach-shape-pages'

const dir = process.env.BROWSER_TEST_DIR!
const port = Number(process.env.BROWSER_TEST_PORT)
const HOSTS = [PAGE_HOST, STORE_HOST]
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
const within = <T>(promise: Promise<T>, ms: number, otherwise: T) => Promise.race([promise, wait(ms).then(() => otherwise)])
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
let scene = 'the start'
const result: Record<string, unknown> = {}
const writeResult = (value: unknown) => {
  const file = path.join(dir, 'result.json')
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value))
  fs.renameSync(`${file}.tmp`, file)
}
setTimeout(() => { writeResult({ ...result, error: `the harness timed out at ${scene}` }); app.exit(1) }, 500_000)

// The person's file: fictional, and every byte of it recognisable.
const MARK = 'REAL-CONTENT-OF-THE-FILE\n'
const CONTENT = Buffer.from(MARK.repeat(2800))
const COMPANY_FILE = 'docs/見本.pdf'

/** What reached the server: of which bytes, never the bytes themselves. */
interface Hit { method: string; host: string; path: string; length: number; holds: 'real' | 'zeros' | 'neither' }
const hits: Hit[] = []
let sockets = 0
const zeros = Buffer.alloc(1000)
const holds = (body: Buffer): Hit['holds'] => (body.includes(MARK) ? 'real' : body.includes(zeros) ? 'zeros' : 'neither')

/** `/slow/*`: what the abort measurement reads of the server's side. */
const slow = new Map<string, { got: number; ended: boolean; aborted: boolean; go: () => void }>()

function startServer() {
  const tls = { key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }
  const server = https.createServer(tls, (req, res) => {
    const host = String(req.headers.host ?? '').split(':')[0]!
    const url = req.url ?? '/'
    if (url.startsWith('/slow/')) {
      const seen = { got: 0, ended: false, aborted: false, go: () => {} }
      slow.set(url, seen)
      req.on('aborted', () => { seen.aborted = true })
      req.on('data', chunk => { seen.got += chunk.length })
      req.on('end', () => { seen.ended = true })
      // `/slow/upload`: nothing is read until told to, so the sender is half way. `/slow/answer`: all read, no answer yet.
      if (url.startsWith('/slow/upload')) { req.pause(); seen.go = () => req.resume() }
      return
    }
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      res.setHeader('access-control-allow-origin', String(req.headers.origin ?? `https://${PAGE_HOST}`))
      res.setHeader('access-control-allow-methods', 'PUT, POST')
      res.setHeader('access-control-allow-headers', 'content-type')
      if (req.method !== 'GET') hits.push({ method: req.method ?? '', host, path: url, length: body.length, holds: holds(body) })
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
      if (req.method === 'GET' && url.startsWith('/s/')) {
        res.setHeader('content-type', 'text/html; charset=utf-8')
        res.end(page(url.slice(3)))
        return
      }
      res.setHeader('content-type', 'application/json')
      res.end('{"ok":true,"id":"f-1"}')
    })
  })
  server.on('upgrade', (_req, socket) => { sockets++; socket.destroy() })
  server.listen(port, '127.0.0.1')
}

interface Paused { requestId: string; request: { url: string; method: string; postData?: string; hasPostData?: boolean; postDataEntries?: Array<{ bytes?: string }> } }
const where = (url: string) => { const u = new URL(url); return `${u.hostname}${u.pathname}` }
/** A send as the DevTools pause shows it: each element by its length, one left without bytes by the keys it has. */
const pausedShape = (p: Paused) => ({
  method: p.request.method, to: where(p.request.url), hasPostData: p.request.hasPostData === true,
  postData: p.request.postData === undefined ? null : p.request.postData.length,
  entries: p.request.postDataEntries?.map(e => (typeof e.bytes === 'string' ? `bytes:${Buffer.from(e.bytes, 'base64').length}` : `no-bytes{${Object.keys(e).join(',')}}`)) ?? null,
})

/** The page's own 「選ぶ」 pressed: the chooser is intercepted, and the stand-in is put where it was asked for. */
async function putByChooser(contents: WebContents, standIn: string, press: () => Promise<unknown>) {
  let chosen: { backendNodeId?: number; mode?: string } | null = null
  const hear = (_e: unknown, method: string, params: { backendNodeId?: number; mode?: string }) => { if (method === 'Page.fileChooserOpened') chosen = params }
  contents.debugger.on('message', hear)
  const pressed = await press()
  await wait(500)
  contents.debugger.removeListener('message', hear)
  const got = chosen as { backendNodeId?: number; mode?: string } | null
  if (!got) return { pressed, told: false }
  if (got.backendNodeId === undefined) return { pressed, told: true, node: false }
  const put = await contents.debugger.sendCommand('DOM.setFileInputFiles', { files: [standIn], backendNodeId: got.backendNodeId }).then(() => 'put', message)
  return { pressed, told: true, node: true, mode: got.mode, put }
}

async function putByDrop(contents: WebContents, standIn: string) {
  const at = await contents.executeJavaScript(`(() => { const r = document.getElementById('drop').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] })()`) as [number, number]
  const data = { items: [], files: [standIn], dragOperationsMask: 1 }
  const done: string[] = []
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    done.push(await within(contents.debugger.sendCommand('Input.dispatchDragEvent', { type, x: at[0], y: at[1], data }).then(() => 'ok', message), 3000, 'no answer'))
  }
  return { dispatched: done }
}

// ── The app's window ────────────────────────────────────────────────────────────────────────────────────────────────

/** What the hold was handed, and what the app's own assembly makes of it. */
function heldShape(held: HeldPageWrite, approved: ReadonlyMap<string, { name: string }>) {
  const body = held.body
  const out: Record<string, unknown> = { method: held.method, at: where(held.url), contentType: held.contentType.split(';')[0], kind: body.kind }
  if (body.kind === 'text') Object.assign(out, { length: body.text.length, holds: holds(Buffer.from(body.text, 'utf8')) })
  if (body.kind === 'parts') {
    const text = body.parts.map(p => (p.kind === 'bytes' ? Buffer.from(p.bytes).toString('latin1') : '')).join('')
    out.parts = body.parts.map(p => (p.kind === 'file' ? 'no-bytes' : `text:${p.bytes.length}`))
    out.fieldNames = [...text.matchAll(/name="([^"]*)"(?:; filename="[^"]*")?/g)].map(m => m[1])
    out.fileNames = [...text.matchAll(/filename="([^"]*)"/g)].map(m => Buffer.from(m[1]!, 'latin1').toString('utf8'))
  }
  out.approvedFields = [...approved.keys()]
  return out
}

const answered: HeldPageWriteAnswer = { kind: 'fulfill', status: 200, headers: [['content-type', 'application/json']], body: new TextEncoder().encode('{"ok":true,"id":"f-1"}') }

const log: string[] = []
const shell = createBrowserWindowShell({ show: false, log: { warn: line => { log.push(String(line)) } }, standInRoot: () => path.join(dir, 'stand-ins') })

async function newAttachments(): Promise<{ files: RunAttachments; prepared: PreparedAttach }> {
  const files = createRunAttachments({ companyRoot: path.join(dir, 'company'), tempRoot: path.join(dir, 'stand-ins'), readers: async () => [] })
  const made = await files.prepare(COMPANY_FILE)
  if (!made.ok) throw new Error(`the file was not prepared: ${made.why}`)
  return { files, prepared: made.prepared }
}

async function inProduct(name: string, listed: boolean, i: number) {
  const shape = shapes(name)
  const { files, prepared } = await newAttachments()
  const from = { hits: hits.length, log: log.length, sockets }
  const site = { host: PAGE_HOST, level: 'write' as const, assetHosts: listed ? [STORE_HOST] : [] }
  const win = shell.open({ partition: browserPartition(`user-${i}`, 'company-1', PAGE_HOST), site, openedBy: 'ai', onClosed: () => {} }) as BrowserShellWindow
  const contents = win.webContents
  const browse = win.browse!
  const out: Record<string, unknown> = {}
  try {
    await win.whenLoaded?.(new AbortController().signal)
    await contents.loadURL(`https://${PAGE_HOST}/s/${name}`)
    const holdsSeen: Array<Record<string, unknown>> = []
    let putDone = () => {}
    const putOver = new Promise<void>(resolve => { putDone = resolve })
    let putIsOver = false
    const holdWrite = async (held: HeldPageWrite): Promise<HeldPageWriteAnswer> => {
      const seen = heldShape(held, files.approved())
      holdsSeen.push(seen)
      // The first one waits (as a press would) until the file's going in was answered, or 8 s: does it answer meanwhile?
      if (holdsSeen.length === 1 && shape.send === 'by-itself' && shape.put === 'field') {
        seen.putAnsweredWhileHeld = await within(putOver.then(() => true), 8000, false)
        seen.snapshotWhileHeld = await within(browse.snapshot().then(s => !!s, () => false), 8000, false)
      } else await wait(800)
      seen.answeredAt = Date.now()
      if (held.body.kind !== 'parts') return answered
      // The app's own assembly, as the run does it: by the field the file was put into, and — to see what a looser rule
      // would build — by whatever names the page gave.
      const parts = held.body.parts
      const assemble = (names: readonly string[]) => assembleHeldParts({
        contentType: held.contentType, parts, declared: Object.fromEntries(names.map(n => [n, n])), approved: new Map(names.map(n => [n, prepared.file])),
      })
      const asIs = assembleHeldParts({ contentType: held.contentType, parts, declared: Object.fromEntries([...files.approved().keys()].map(k => [k, k])), approved: new Map(files.approved()) })
      const loose = assemble(seen.fieldNames as string[])
      seen.builtByPutField = asIs.ok ? 'built' : asIs.problem
      seen.builtByPageNames = loose.ok ? `built:${loose.files.map(f => f.field).join('+')}` : loose.problem
      const built = asIs.ok && asIs.files.length > 0 ? asIs : loose.ok && loose.files.length > 0 ? loose : null
      if (!built) return answered
      const sent = await held.send({ ready: async () => true, beforeSend: () => true }, built.body)
      seen.sent = sent.sent ? `sent:${sent.answer?.status ?? 'no-answer'}` : `not-sent:${sent.stage}`
      return answered
    }
    out.entered = await browse.enter(() => false, { holdWrite, neverRead: () => false, detached: () => {} })
    const paused: unknown[] = []
    contents.debugger.on('message', (_e: unknown, method: string, params: unknown) => {
      const p = params as Paused & { responseStatusCode?: number; responseErrorReason?: string }
      if (method === 'Fetch.requestPaused' && p.request.method !== 'GET' && p.responseStatusCode === undefined && p.responseErrorReason === undefined) paused.push(pausedShape(p))
    })
    await wait(300)
    const signal = new AbortController().signal
    const started = Date.now()
    if (shape.put === 'field') {
      const snapshot = await browse.snapshot()
      const field = snapshot?.elements.find(e => e.role === 'file')
      if (!field) out.put = { listed: false }
      else {
        const put = await within<unknown>(browse.attach!(field.ref, prepared.standIn, signal, f => files.keep(prepared, f)), 30_000, 'no answer')
        out.put = { listed: true, attach: put, ms: Date.now() - started }
      }
    } else if (shape.put === 'chooser') {
      const button = (await browse.snapshot())?.elements.find(e => e.name === '選ぶ')
      out.put = await putByChooser(contents, fs.realpathSync(prepared.standIn), async () => (button ? (await browse.act({ do: 'click', ref: button.ref }, signal)).outcome : 'no button'))
    } else out.put = await putByDrop(contents, fs.realpathSync(prepared.standIn))
    putDone()
    putIsOver = true
    if (shape.send === 'go') void contents.executeJavaScript('go()', true).catch(() => {})
    // Until something is held, then until no more comes.
    for (const until = Date.now() + 5000; Date.now() < until && holdsSeen.length === 0;) await wait(100)
    for (let n = -1; n !== holdsSeen.length;) { n = holdsSeen.length; await wait(2000) }
    for (const until = Date.now() + 10_000; Date.now() < until && holdsSeen.some(h => h.answeredAt === undefined);) await wait(100)
    await wait(800)
    out.putIsOver = putIsOver
    out.approvedAfter = [...files.approved().keys()]
    out.paused = paused
    out.holds = holdsSeen
    out.pageLog = await within(contents.executeJavaScript('window.log').then((l: unknown) => l, message), 3000, 'no answer')
    await within(browse.leave(), 20_000, undefined)
  } catch (error) {
    out.error = message(error)
  } finally {
    try { win.close() } catch { /* gone */ }
    await files.dispose()
  }
  await wait(500)
  out.server = hits.slice(from.hits)
  out.sockets = sockets - from.sockets
  out.refused = log.slice(from.log)
  return out
}

// ── A window with none of the app's code ────────────────────────────────────────────────────────────────────────────

const PARKED = 'https://acb-parked-write.invalid:1/'

async function bareWindow() {
  const ses = session.fromPartition('attach-shapes-bare')
  const seen: Array<Record<string, unknown>> = []
  let standIn = ''
  ses.webRequest.onBeforeRequest((d, callback) => {
    if (d.method !== 'GET' && !d.url.startsWith(PARKED)) {
      seen.push({
        at: 'before', method: d.method, to: where(d.url),
        parts: (d.uploadData ?? []).map(x => {
          const extra = Object.keys(x).filter(k => !['bytes', 'file', 'blobUUID', 'type'].includes(k))
          const more = extra.length > 0 ? `{${extra.join(',')}}` : ''
          if (x.file) return `file:${x.file === standIn ? 'stand-in' : 'another'}${more}`
          if (x.blobUUID) return `blob${more}`
          return `bytes:${x.bytes?.length ?? 0}${more}`
        }),
      })
    }
    callback({})
  })
  const win = new BrowserWindow({ show: false, webPreferences: { partition: 'attach-shapes-bare', sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const contents = win.webContents
  await win.loadURL(`https://${PAGE_HOST}/s/form`)
  contents.debugger.attach('1.3')
  /**
   * `continue`: let go. `park`: as the app parks a held write; then answered with these headers. Another host's preflight
   * stops at the pause too: it is let go to that host, or answered here and never sent.
   */
  type Headers = Array<{ name: string; value: string }>
  let mode: { kind: 'continue' } | { kind: 'park'; headers: Headers; preflight: 'sent' | 'answered-here' } = { kind: 'continue' }
  contents.debugger.on('message', (_e, method, params) => {
    if (method !== 'Fetch.requestPaused') return
    const p = params as Paused & { responseStatusCode?: number; responseErrorReason?: string }
    const send = (name: string, more: Record<string, unknown>) => { void contents.debugger.sendCommand(name, { requestId: p.requestId, ...more }).catch(() => {}) }
    if (p.responseStatusCode !== undefined || p.responseErrorReason !== undefined) {
      const headers = mode.kind === 'park' ? mode.headers : []
      send('Fetch.fulfillRequest', { responseCode: 200, responseHeaders: headers, body: Buffer.from('{"ok":true}').toString('base64') })
      return
    }
    if (p.request.method === 'GET') { send('Fetch.continueRequest', {}); return }
    seen.push({ at: 'fetch', ...pausedShape(p) })
    if (mode.kind === 'park' && p.request.method === 'OPTIONS') {
      if (mode.preflight === 'sent') send('Fetch.continueRequest', {})
      else send('Fetch.fulfillRequest', { responseCode: 204, responseHeaders: [
        { name: 'access-control-allow-origin', value: `https://${PAGE_HOST}` }, { name: 'access-control-allow-methods', value: 'PUT' }, { name: 'access-control-allow-headers', value: 'content-type' },
      ] })
      return
    }
    if (mode.kind === 'park') send('Fetch.continueRequest', { url: PARKED, interceptResponse: true })
    else send('Fetch.continueRequest', {})
  })
  await contents.debugger.sendCommand('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] })
  await contents.debugger.sendCommand('Page.enable')
  await contents.debugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true })

  async function one(name: string, prepared: PreparedAttach) {
    const shape = shapes(name)
    standIn = fs.realpathSync(prepared.standIn)
    const from = { seen: seen.length, hits: hits.length, sockets }
    await contents.loadURL(`https://${PAGE_HOST}/s/${name}`)
    await wait(300)
    let put: unknown
    if (shape.put === 'field') {
      const doc = await contents.debugger.sendCommand('DOM.getDocument', { depth: 0 }) as { root: { nodeId: number } }
      const found = await contents.debugger.sendCommand('DOM.querySelector', { nodeId: doc.root.nodeId, selector: 'input[type=file]' }) as { nodeId: number }
      put = found.nodeId === 0 ? 'no field in the page itself' : await contents.debugger.sendCommand('DOM.setFileInputFiles', { files: [standIn], nodeId: found.nodeId }).then(() => 'put', message)
    } else if (shape.put === 'chooser') {
      put = await putByChooser(contents, standIn, () => contents.executeJavaScript(`document.getElementById('pick').click(); 'clicked'`, true))
    } else put = await putByDrop(contents, standIn)
    if (shape.send === 'go') void contents.executeJavaScript('go()', true).catch(() => {})
    await wait(1800)
    return {
      put, seen: seen.slice(from.seen), server: hits.slice(from.hits), sockets: sockets - from.sockets,
      pageLog: await within(contents.executeJavaScript('window.log').then((l: unknown) => l, message), 3000, 'no answer'),
    }
  }

  /** Whether the page offers the system's newer file picker, and whether interception tells of it. */
  async function newPicker() {
    await contents.loadURL(`https://${PAGE_HOST}/s/form`)
    let told = false
    const hear = (_e: unknown, method: string) => { if (method === 'Page.fileChooserOpened') told = true }
    contents.debugger.on('message', hear)
    const offered = await contents.executeJavaScript('typeof window.showOpenFilePicker') as string
    const outcome = offered === 'function'
      ? await within(contents.executeJavaScript(`showOpenFilePicker().then(() => 'picked', e => e.name)`, true).then(String, message), 3000, 'still waiting')
      : 'not offered'
    await wait(300)
    contents.debugger.removeListener('message', hear)
    return { offered, outcome, told }
  }

  /** A send parked at the pause as the app parks a held write, then answered there: what the page and the other host see. */
  async function parked(name: string, prepared: PreparedAttach, headers: Headers, preflight: 'sent' | 'answered-here' = 'sent') {
    // Chromium keeps a preflight's answer for a few seconds: each case waits it out, so its own preflight is made.
    await wait(6000)
    mode = { kind: 'park', headers, preflight }
    const out = await one(name, prepared)
    mode = { kind: 'continue' }
    return { preflightsAtPause: out.seen.filter(s => s.at === 'fetch' && s.method === 'OPTIONS').length, server: out.server, pageLog: out.pageLog }
  }
  return { one, newPicker, parked, close: () => win.destroy() }
}

// ── Giving up a send half way ───────────────────────────────────────────────────────────────────────────────────────

async function abortSends() {
  const ses = session.fromPartition('attach-shapes-abort')
  const body = Buffer.alloc(9 * 1024 * 1024, 'x')
  const send = async (at: string, when: () => boolean) => {
    const request = net.request({ method: 'PUT', url: `https://${PAGE_HOST}${at}`, session: ses })
    let answered = false
    request.on('response', () => { answered = true })
    request.on('error', () => {})
    request.end(body)
    for (const until = Date.now() + 10_000; Date.now() < until && !when();) await wait(50)
    request.abort()
    await wait(500)
    slow.get(at)?.go()
    await wait(2000)
    const seen = slow.get(at)
    return { reachedServer: !!seen, got: seen?.got ?? 0, of: body.length, ended: seen?.ended ?? false, aborted: seen?.aborted ?? false, answered }
  }
  return {
    half: await send('/slow/upload', () => slow.has('/slow/upload')),
    afterBody: await send('/slow/answer', () => slow.get('/slow/answer')?.ended === true),
  }
}

app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  startServer()
  fs.mkdirSync(path.join(dir, 'company', 'docs'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'stand-ins'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'company', ...COMPANY_FILE.split('/')), CONTENT)
  result.versions = { electron: process.versions.electron, chrome: process.versions.chrome }
  result.size = CONTENT.length

  const bare = await bareWindow()
  const bareOut: Record<string, unknown> = {}
  const own = await newAttachments()
  for (const name of SHAPES) {
    scene = `bare ${name}`
    bareOut[name] = await within<unknown>(bare.one(name, own.prepared).catch(error => ({ error: message(error) })), 30_000, { error: 'no end' })
    result.bare = bareOut
  }
  scene = 'bare parked'
  const allow = (value: string) => [{ name: 'access-control-allow-origin', value }]
  const page0 = `https://${PAGE_HOST}`
  result.parked = {
    sameHost: await bare.parked('raw-put', own.prepared, []),
    putPreflightSentNoHeaders: await bare.parked('other-host-put', own.prepared, []),
    putPreflightSentOrigin: await bare.parked('other-host-put', own.prepared, allow(page0)),
    putPreflightHereOrigin: await bare.parked('other-host-put', own.prepared, allow(page0), 'answered-here'),
    putPreflightHereStar: await bare.parked('other-host-put', own.prepared, allow('*'), 'answered-here'),
    postNoHeaders: await bare.parked('other-host-post', own.prepared, []),
    postOrigin: await bare.parked('other-host-post', own.prepared, allow(page0)),
    postStar: await bare.parked('other-host-post', own.prepared, allow('*')),
  }
  scene = 'bare new picker'
  result.newPicker = await bare.newPicker()
  bare.close()
  await own.files.dispose()

  const product: Record<string, unknown> = {}
  let i = 0
  for (const name of SHAPES) {
    scene = `product ${name}`
    product[name] = await within<unknown>(inProduct(name, false, i++), 90_000, { error: 'no end' })
    result.product = product
    if (name.startsWith('other-host')) {
      scene = `product ${name} listed`
      product[`${name} (host listed for parts)`] = await within<unknown>(inProduct(name, true, i++), 90_000, { error: 'no end' })
    }
  }
  scene = 'abort'
  result.abort = await abortSends()
  writeResult(result)
  app.exit(0)
}).catch(error => { writeResult({ ...result, error: `${scene}: ${error instanceof Error ? error.stack : String(error)}` }); app.exit(1) })
