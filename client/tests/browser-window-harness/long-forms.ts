// The Electron side of tests/browser-long-forms-electron.test.ts: the app's real window goes through two long forms that are
// not alike (form-sites.ts) with the same code — the elements pressed and typed into by the window's own actions, every
// write held, judged by the core's promise as the server does, and sent only after the person's press. The press writes down
// what the card shows. Writes `<BROWSER_TEST_DIR>/result.json`.
import { app } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { createBrowserWindowShell } from '../../electron/browser-window'
import { browserPartition } from '../../electron/features/browser/controller'
import { createFrameWriter } from '../../electron/features/browser/frame-writes'
import type { BrowserLinesAnswer } from '../../electron/features/browser/lines-api'
import type { BrowserSiteSetting } from '../../../shared/core/browser-operation'
import { browserSkillDeclarationFrom, browserSkillFrames } from '../../../shared/core/browser-skill'
import { browserPromiseState, browserPromiseVerdict, buildBrowserRunPromise, type BrowserPermitCheck } from '../../../shared/core/browser-run-promise'
import { FAIR_ENTRY, REQUEST, type FormSite } from './form-sites'

const dir = process.env.BROWSER_TEST_DIR!
const port = Number(process.env.BROWSER_TEST_PORT)
app.commandLine.appendSwitch('host-rules', `MAP op.test 127.0.0.1:${port}`)
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.setPath('userData', path.join(dir, 'userData'))
// Only this harness trusts its own certificate, for the test host only (production code never sets a certificate check).
const certificate = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem')))
const fingerprint = `sha256/${crypto.createHash('sha256').update(certificate.raw).digest('base64')}`
app.on('session-created', s => s.setCertificateVerifyProc((r, cb) => cb(r.hostname === 'op.test' && r.certificate.fingerprint === fingerprint ? 0 : -3)))
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const writeResult = (value: unknown) => {
  const file = path.join(dir, 'result.json')
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value))
  fs.renameSync(`${file}.tmp`, file)
}
let running = ''
setTimeout(() => { writeResult({ error: `the harness timed out at ${running}` }); app.exit(1) }, 200_000)

const sites: readonly FormSite[] = [REQUEST, FAIR_ENTRY]
const got: Array<{ path: string; fields: Record<string, string>; fileNames: string[] }> = []

/** A write's fields as a site reads them (its form, multipart or JSON), and the names of the files in it. */
async function read(type: string, body: Buffer) {
  if (type.startsWith('application/json')) return { fields: JSON.parse(body.toString()) as Record<string, string>, fileNames: [] }
  const form = await new Response(new Uint8Array(body), { headers: { 'content-type': type } }).formData()
  const fields: Record<string, string> = {}
  const fileNames: string[] = []
  for (const [k, v] of form) { if (typeof v === 'string') fields[k] = v; else if (v.name) fileNames.push(`${k}: ${v.name}`) }
  return { fields, fileNames }
}
https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }, (req, res) => {
  const parts: Buffer[] = []
  req.on('data', (d: Buffer) => { parts.push(d) })
  req.on('end', () => void (async () => {
    const at = String(req.url)
    const { fields, fileNames } = req.method === 'POST' ? await read(String(req.headers['content-type']), Buffer.concat(parts)) : { fields: {}, fileNames: [] }
    if (req.method === 'POST') got.push({ path: at, fields, fileNames })
    const answer = sites.map(s => s.answer(String(req.method), at, fields)).find(a => a !== null)
    res.writeHead(answer ? 200 : 404, { 'content-type': answer?.type ?? 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end(answer?.body ?? '')
  })().catch(() => res.destroy()))
}).listen(port, '127.0.0.1')

const setting: BrowserSiteSetting = { host: 'op.test', level: 'write', assetHosts: [] }
const shell = createBrowserWindowShell({ show: false, standInRoot: () => dir, log: { warn: () => {} } })
const sha = (d: Uint8Array) => crypto.createHash('sha256').update(d).digest('hex')
const digest = (v: string) => `hmac:${sha(new TextEncoder().encode(v))}`

/** One site from its start page to its last step; `except`: a step left out, pressed at instead (the draft button). */
async function through(site: FormSite, steps = site.steps) {
  const parsed = browserSkillDeclarationFrom(site.declaration)
  if (!parsed.ok) return { declaration: parsed.problem }
  const writes = browserSkillFrames(parsed.declaration).writes
  const frames = writes.map((w, i) => ({ frame: i + 1, left: w.max, ...w }))
  const from = got.length
  const win = shell.open({ partition: browserPartition(`u${from}-${site.start.length}-${steps.length}`, 'company-1', 'op.test'), site: setting, onClosed: () => {} })
  const page = win.webContents
  await new Promise<void>(resolve => { if (!page.isLoading() && page.getURL()) resolve(); else page.once('did-stop-loading', () => resolve()) })
  await page.loadURL(`https://op.test${site.start}`)
  const cards: Array<{ verb: string; items: Array<{ label: string; value: string }> }> = []
  const bytes = new TextEncoder().encode('%PDF-long-form')
  const standIn = path.join(dir, `f${from}`, '添付.pdf')
  fs.mkdirSync(path.dirname(standIn), { recursive: true })
  fs.writeFileSync(standIn, new Uint8Array(bytes.length))
  const copy = { name: '見積.pdf', type: 'application/pdf', bytes, sha256: sha(bytes), folder: '営業', modified: new Date(0).toISOString(), readers: null }
  const attached = new Map<string, typeof copy>()
  const { promise } = buildBrowserRunPromise({ frames: writes, person: site.values, preview: null, decisions: [], digest })
  const state = browserPromiseState(promise, [])
  let permits = 0
  const writer = createFrameWriter({
    companyId: 'company-1', runId: `bf_${'9'.repeat(32)}`, host: 'op.test', going: () => true, stepsSoFar: () => 0, frames,
    api: {
      // The server's own question: the core's verdict over the fields the write names.
      async framePermit(_c, _r, body): Promise<BrowserLinesAnswer> {
        const verdict = browserPromiseVerdict({ frameIdx: body.frame, frame: writes[body.frame - 1]!, path: body.request.path, check: body.check as BrowserPermitCheck, promise: state, made: new Set() })
        if (verdict.kind !== 'kept') return { kind: 'refused', code: 'BROWSER_PROMISE' }
        return { kind: 'ok', value: { write: ++permits, frame: body.frame, permittedAt: new Date().toISOString(), validMs: 5000 } }
      },
      async frameReport() { return { kind: 'ok', value: {} } },
    },
    promise: () => ({ state: () => state, digest, ask: async () => 'denied' }),
    press: () => ({ sha256Hex: sha, ask: async q => { cards.push({ verb: q.verb, items: q.items.map(i => ({ label: i.label, value: i.value })) }); return { kind: 'pressed', seq: cards.length } } }),
    attachments: () => attached,
  })
  const done: string[] = []
  await win.browse.enter(() => false, { holdWrite: held => writer.hold(held), neverRead: () => false })
  const signal = new AbortController().signal
  for (const s of steps) {
    running = `${site.start} ${s.do} ${s.name}`
    let result = 'not found'
    for (let i = 0; i < 40 && result === 'not found'; i++) {
      const snap = await win.browse.snapshot()
      const el = !s.see || snap?.text.includes(s.see) ? snap?.elements.find(e => e.name === s.name && (s.do === 'attach') === (e.role === 'file')) : undefined
      if (!el) { await wait(200); continue }
      if (s.do === 'attach') {
        const put = await win.browse.attach!(el.ref, standIn, signal, field => { attached.set(field, { ...copy, name: s.text ?? '' }); return () => { attached.delete(field) } })
        result = put.ok ? 'ok' : put.why
      }
      else if (s.do === 'click') result = (await win.browse.act({ do: 'click', ref: el.ref }, signal)).outcome
      else result = (await win.browse.act(s.do === 'type' ? { do: 'type', ref: el.ref, text: s.text ?? '' } : { do: 'select', ref: el.ref, option: s.text ?? '' }, signal)).outcome
    }
    done.push(result)
    if (result !== 'ok') break
  }
  await writer.idle()
  await wait(1500)
  const end = (await win.browse.snapshot())?.text ?? ''
  const records = writer.records().map(r => ({ outcome: r.outcome, why: r.why }))
  await win.browse.leave()
  win.close()
  return { done, cards, records, sent: got.slice(from), end }
}

app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  const request = await through(REQUEST)
  const fair = await through(FAIR_ENTRY)
  // The form's other button (its draft): an address the declaration does not name.
  const draft = await through(REQUEST, [{ do: 'type', name: 'f11', text: '研修教材の購入' }, { do: 'click', name: '下書きに保存' }])
  writeResult({ request, fair, draft })
  app.exit(0)
}).catch(error => { writeResult({ error: error instanceof Error ? error.stack : String(error) }); app.exit(1) })
