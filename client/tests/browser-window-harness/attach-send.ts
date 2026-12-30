// The Electron side of tests/browser-attach-send-electron.test.ts: a run no company Skill stands behind sends a file
// through the app's own parts — `createRunAttachments` (unreviewed), the window's `attach` and write gate, the frame
// writer and its one press. The server's permit and the person's press are stubs that note what they are handed.
// The received side is what is judged: the server notes how many times it got the file's real bytes.
// Writes `<BROWSER_TEST_DIR>/result.json`.
import { app } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { createBrowserWindowShell, type BrowserShellWindow } from '../../electron/browser-window'
import { createRunAttachments } from '../../electron/features/browser/attach-files'
import { browserPartition } from '../../electron/features/browser/controller'
import { createFrameWriter } from '../../electron/features/browser/frame-writes'
import { browserPromiseState } from '../../../shared/core/browser-run-promise'
import { PAGE_HOST, page, SHAPES, shapes } from './attach-send-pages'

const dir = process.env.BROWSER_TEST_DIR!
const port = Number(process.env.BROWSER_TEST_PORT)
// Never the app in front on the Mac it runs on.
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
app.commandLine.appendSwitch('host-rules', `MAP ${PAGE_HOST} 127.0.0.1:${port}`)
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.setPath('userData', path.join(dir, 'userData'))
// Only this harness trusts its own certificate, for the test host only.
const certificate = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem')))
const fingerprint = `sha256/${crypto.createHash('sha256').update(certificate.raw).digest('base64')}`
app.on('session-created', s => s.setCertificateVerifyProc((r, cb) => cb(r.hostname === PAGE_HOST && r.certificate.fingerprint === fingerprint ? 0 : -3)))
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
let scene = 'the start'
const result: Record<string, unknown> = {}
const writeResult = (value: unknown) => {
  const file = path.join(dir, 'result.json')
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value))
  fs.renameSync(`${file}.tmp`, file)
}
setTimeout(() => { writeResult({ ...result, error: `the harness timed out at ${scene}` }); app.exit(1) }, 300_000)

// The person's file: fictional, and every byte of it recognisable.
const MARK = 'REAL-CONTENT-OF-THE-FILE\n'
const COMPANY_FILE = 'docs/見本.txt'
const EARLIER_FILE = 'docs/前の案.txt'

/** What reached the server: how often the file's real bytes are in it, never the bytes themselves. */
const hits: Array<{ path: string; real: boolean }> = []

function startServer() {
  const tls = { key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }
  https.createServer(tls, (req, res) => {
    const url = req.url ?? '/'
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      if (req.method !== 'GET') hits.push({ path: url, real: Buffer.concat(chunks).includes(MARK) })
      if (req.method === 'GET' && url.startsWith('/s/')) {
        res.setHeader('content-type', 'text/html; charset=utf-8')
        res.end(page(url.slice(3)))
        return
      }
      res.setHeader('content-type', 'application/json')
      res.end('{"ok":true,"id":"f-1"}')
    })
  }).listen(port, '127.0.0.1')
}

const shell = createBrowserWindowShell({ show: false, log: { warn: () => {} }, standInRoot: () => path.join(dir, 'stand-ins') })

/** One page, one file, one press (or `deny`). */
async function run(name: string, deny: boolean, i: number, skill = false) {
  const shape = shapes(name)
  const files = createRunAttachments({ companyRoot: path.join(dir, 'company'), tempRoot: path.join(dir, 'stand-ins'), readers: async () => [], unreviewed: !skill })
  const made = await files.prepareSend(COMPANY_FILE)
  if (!made.ok) throw new Error(`the file was not prepared: ${made.why}`)
  const from = hits.length
  const win = shell.open({ partition: browserPartition(`user-${i}`, 'company-1', PAGE_HOST), site: { host: PAGE_HOST, level: 'write', assetHosts: [] }, openedBy: 'ai', onClosed: () => {} }) as BrowserShellWindow
  const browse = win.browse!
  const cards: Array<Array<{ label: string; value: string }>> = []
  const permits: unknown[] = []
  const writer = createFrameWriter({
    companyId: 'company-1', runId: `bf_${'0'.repeat(32)}`, host: PAGE_HOST, going: () => true, stopped: () => false, stepsSoFar: () => 0,
    frames: [{ frame: 1, method: 'POST', path: `/u/${name}`, query: null, fields: {}, max: 1, left: 1, confirm: 'person', showAll: true, anyFile: true }],
    api: {
      async framePermit(_c, _r, body) { permits.push(body.files); return { kind: 'ok', value: { write: 1, frame: body.frame, permittedAt: new Date().toISOString(), validMs: 5000 } } },
      async frameReport() { return { kind: 'ok', value: {} } },
    },
    promise: () => ({ state: () => browserPromiseState({ values: [], binds: [], decisions: [] }, []), digest: v => `hmac:${crypto.createHash('sha256').update(v).digest('hex')}`, ask: async () => 'denied' }),
    press: () => ({
      sha256Hex: d => crypto.createHash('sha256').update(d).digest('hex'),
      async ask(q) {
        // The person reads the card while the page waits.
        await wait(1500)
        cards.push(q.items)
        return deny ? { kind: 'denied' } : { kind: 'pressed', seq: 1 }
      },
    }),
    attachments: () => files.approved(),
  })
  const out: Record<string, unknown> = {}
  try {
    await win.whenLoaded?.(new AbortController().signal)
    await win.webContents.loadURL(`https://${PAGE_HOST}/s/${name}`)
    await browse.enter(() => false, { holdWrite: held => writer.hold(held), neverRead: () => false, detached: () => {} })
    const stop = new AbortController()
    const signal = stop.signal
    const seen = await browse.snapshot()
    let target: number | { x: number; y: number }
    if (shape.to === 'drop') {
      target = await win.webContents.executeJavaScript(`(() => { const r = document.getElementById('drop').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } })()`) as { x: number; y: number }
    } else {
      const element = seen?.elements.find(e => e.role === (shape.to === 'button' ? 'button' : 'file'))
      if (!element) throw new Error('nothing listed to put the file to')
      target = element.ref
    }
    if (name === 'drop-again') {
      const earlier = await files.prepareSend(EARLIER_FILE)
      if (!earlier.ok) throw new Error(`the file was not prepared: ${earlier.why}`)
      await browse.attach!(target, earlier.prepared.standIn, signal, f => files.keep(earlier.prepared, f))
    }
    // The run is stopped while the chooser is still to come.
    if (name === 'chooser-stopped') setTimeout(() => stop.abort(), 300)
    out.attach = await browse.attach!(target, made.prepared.standIn, signal, f => files.keep(made.prepared, f))
    if (shape.send === 'go') void win.webContents.executeJavaScript('go()', true).catch(() => {})
    for (const until = Date.now() + 15_000; Date.now() < until && writer.records().length === 0;) await wait(200)
    await wait(1500)
    out.approved = [...files.approved().keys()]
    out.records = writer.records().map(r => [r.outcome, r.why])
    await browse.leave()
  } catch (error) {
    out.error = error instanceof Error ? error.message : String(error)
  } finally {
    try { win.close() } catch { /* gone */ }
    await files.dispose()
  }
  await wait(300)
  return { ...out, cards, permits, server: hits.slice(from) }
}

app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  fs.mkdirSync(path.join(dir, 'company', 'docs'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'company', COMPANY_FILE), MARK.repeat(2800))
  fs.writeFileSync(path.join(dir, 'company', EARLIER_FILE), 'an earlier draft\n')
  fs.mkdirSync(path.join(dir, 'stand-ins'), { recursive: true })
  startServer()
  const rows: Record<string, unknown> = {}
  let i = 0
  for (const name of SHAPES) {
    scene = name
    rows[name] = await run(name, false, i++)
    result.rows = rows
  }
  // A company Skill's run: a place with no field name could never send, so nothing goes in.
  for (const name of ['drop', 'chooser-made']) {
    scene = `${name} in a Skill's run`
    rows[`${name}-skill`] = await run(name, false, i++, true)
  }
  scene = 'not pressed'
  rows['not-pressed'] = await run('on-select', true, i++)
  writeResult(result)
  app.exit(0)
}).catch(error => { writeResult({ ...result, error: `${scene}: ${error instanceof Error ? error.stack : String(error)}` }); app.exit(1) })
