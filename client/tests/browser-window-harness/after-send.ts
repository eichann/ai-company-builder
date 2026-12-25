// The Electron side of tests/browser-after-send-electron.test.ts: a write task through the app's real window and wiring
// (work.ts) on a fictional local HTTPS site whose number stands only on the page right after the send. A scripted operator
// presses the button, goes on to a list and is done; what the task handed on is told. Writes `<BROWSER_TEST_DIR>/result.json`.
import { app } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { createBrowserWindowShell } from '../../electron/browser-window'
import { createCarriedValues } from '../../electron/features/browser/carried-values'
import { createBrowserContext } from '../../electron/features/browser/context'
import { browserPartition } from '../../electron/features/browser/controller'
import type { BrowserLinesAnswer } from '../../electron/features/browser/lines-api'
import type { PreviewOperator } from '../../electron/features/browser/preview'
import { wireBrowserWork } from '../../electron/features/browser/work'
import type { BrowserSiteSetting } from '../../../shared/core/browser-operation'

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
setTimeout(() => { writeResult({ error: 'the harness timed out' }); app.exit(1) }, 270_000)

/** How the site shows its number: the form's own answer, the page the form moves on to, or drawn by the page's script. */
const KINDS = {
  form: { label: '申請番号', number: 'R-2041', shown: '<h1>申請しました</h1><p>申請番号は R-2041 です</p>' },
  redirect: { label: '控え番号', number: '00417-A', shown: '<h1>申請しました</h1><table><tr><th>控え番号</th><td>00417-A</td></tr></table>' },
  fetch: { label: '受付番号', number: 'K-77', shown: '<h1>申請しました</h1><p>受付番号 K-77</p>' },
  // Two windows of the site: the one it opens sends and shows its number; it sends and closes, the first page showing another
  // number then; the first page sends while the opened one, with another number, is in front; the same, the opened one looked
  // at before that send. Only the page that sent, known as it was right before, gives a number.
  opened: { label: '受付番号', number: 'W-310', shown: '<h1>申請しました</h1><p>受付番号 W-310</p>' },
  closing: { label: '受付番号', number: null, shown: '<h1>申請しました</h1><p>前回の受付番号 OLD-5</p>' },
  behind: { label: '受付番号', number: 'F-12', shown: '<h1>申請しました</h1><p>受付番号 F-12</p>' },
  late: { label: '受付番号', number: null, shown: '<h1>申請しました</h1><p>受付番号 L-4</p>' },
} as const
type Kind = keyof typeof KINDS
const html = (body: string) => `<!doctype html><meta charset="utf-8"><title>s</title>${body}`
const send = (kind: string) => `fetch('/send/${kind}', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'title=x' }).then(r => r.text())`
const PAGES: Record<string, string> = {
  '/form': '<h1>新しい申請</h1><form method="post" action="/send/form"><input name="title" aria-label="件名" value="備品"><button>申請する</button></form>',
  '/redirect': '<h1>新しい申請</h1><form method="post" action="/send/redirect"><input name="title" aria-label="件名" value="備品"><button>申請する</button></form>',
  '/fetch': `<main><h1>新しい申請</h1><button onclick="fetch('/send/fetch', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'title=x' }).then(r => r.text()).then(t => { document.querySelector('main').innerHTML = t })">申請する</button></main>`,
  '/opened': `<h1>注文</h1><button onclick="window.open('/opened-window')">窓を開く</button>`,
  '/opened-window': `<main><button onclick="${send('opened')}.then(t => { document.querySelector('main').innerHTML = t })">申請する</button></main>`,
  '/closing': `<main><h1>注文</h1><button onclick="window.open('/closing-window')">窓を開く</button></main>`,
  '/closing-window': `<button onclick="${send('closing')}.then(t => { opener.document.querySelector('main').innerHTML = t; window.close() })">申請する</button>`,
  '/behind': `<main><h1>注文</h1><button onclick="window.open('/other'); ${send('behind')}.then(t => { document.querySelector('main').innerHTML = t })">窓を開く</button></main>`,
  '/late': `<main><h1>注文</h1><button onclick="window.open('/other-later'); setTimeout(() => ${send('late')}.then(t => { document.querySelector('main').innerHTML = t }), 4000)">窓を開く</button></main>`,
  '/other': '<h1>別の件</h1><p>受付番号 B-9</p>',
  '/other-later': '<h1>別の件</h1><p id="no"></p><script>setTimeout(() => { document.getElementById("no").textContent = "受付番号 B-9" }, 4000)</script>',
  '/done': KINDS.redirect.shown,
  '/list': '<h1>申請の一覧</h1><p>まだありません</p>',
}
const sent: string[] = []
https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }, (req, res) => {
  req.resume()
  req.on('end', () => {
    res.setHeader('content-type', 'text/html; charset=utf-8')
    if (req.method === 'GET') { res.end(html(PAGES[req.url ?? ''] ?? '')); return }
    sent.push(req.url ?? '')
    if (req.url === '/send/redirect') { res.writeHead(303, { location: '/done' }); res.end(); return }
    const kind = (req.url ?? '').slice('/send/'.length) as Kind
    res.end(kind === 'form' ? html(KINDS.form.shown) : KINDS[kind]?.shown ?? '')
  })
}).listen(port, '127.0.0.1')

const site: BrowserSiteSetting = { host: 'op.test', level: 'write', assetHosts: [] }
const shell = createBrowserWindowShell({ show: false, log: { warn: () => {} } })
const ok = (value: unknown): BrowserLinesAnswer => ({ kind: 'ok', value })

async function one(kind: Kind, i: number) {
  const { label } = KINDS[kind]
  const win = shell.open({ partition: browserPartition(`user-${i}`, 'company-1', 'op.test'), site, openedBy: 'ai', onClosed: () => {} })
  const page = win.webContents
  await new Promise<void>(resolve => { if (!page.isLoading() && page.getURL()) resolve(); else page.once('did-stop-loading', () => resolve()) })
  await page.loadURL(`https://op.test/${kind}`)
  const id = `${i}`.repeat(32)
  const api = {
    async runStart() { return ok({ runId: `bo_${id}`, leaseMs: 120_000 }) },
    async runContinue() { return ok({}) },
    async runFinish() { return ok({}) },
    async frameStart() {
      return ok({
        runId: `bf_${id}`, state: 'open', endReason: null, host: 'op.test', source: 'skill', skill: 'apply', planHash: `sha256:${'e'.repeat(64)}`, needsApproval: false, approval: 'pre_approved',
        createdAt: '', expiresAt: new Date(Date.now() + 3_600_000).toISOString(), endedAt: null, writes: [], approvalToken: null, afterRead: [], neverRead: [],
        frames: [{ frame: 1, method: 'POST', path: `/send/${kind}`, fields: {}, max: 1, used: 0, left: 1 }],
      })
    },
    async framePermit(_c: string, _r: string, body: { frame: number }) { return ok({ write: 1, frame: body.frame, permittedAt: new Date().toISOString(), validMs: 5000 }) },
    async frameReport() { return ok({}) },
    async frameEnd() { return ok({}) },
    async frameGet() { return { kind: 'no-answer' } as BrowserLinesAnswer },
  }
  const steps: string[] = []
  const operator: PreviewOperator = {
    model: 'm',
    async resolve() { return { ok: true, cli: { path: '/bin/true', pathDirs: [] } } },
    async step(job) {
      if (job.prompt === 'point') {
        // Points at whatever number stands on the page it is given, as the reading AI would.
        const lines = (job.material as { page: { outside: string } }).page.outside.split('\n')
        const at = lines.findIndex(l => l.includes('番号'))
        const words = lines[at]?.replace(/^\d+: /, '').match(/[A-Z]+-\d+|\d+-[A-Z]/)?.[0]
        steps.push(`point ${words ?? 'none'}`)
        return { ok: true, text: JSON.stringify({ answers: [{ item: 1, line: words ? at + 1 : null, words: words ?? '', altered: false }] }) }
      }
      const { page: seen } = job.material as { page: { text: { outside: string }; elements: Array<{ ref: number; name: { outside: string } }> } }
      const button = seen.elements.find(e => ['申請する', '窓を開く'].includes(e.name.outside))
      const beside = seen.text.outside.includes('別の件')
      const answer = seen.text.outside.includes('申請しました') ? { do: 'go', path: '/list' }
        : seen.text.outside.includes('申請の一覧') ? { do: 'done', result: '申請しました', unread: [1] }
          : beside && kind === 'late' && !steps.includes('wait') ? { do: 'wait', seconds: 5 }
            : beside ? { do: 'go', path: '/list' }
              : button ? { do: 'click', ref: button.ref } : { do: 'wait', seconds: 1 }
      steps.push(answer.do)
      return { ok: true, text: JSON.stringify(answer) }
    },
  }
  const carried = createCarriedValues({ first: 1 })
  const works = wireBrowserWork({
    aiSwitch: () => true, userId: () => 'u-1', context: createBrowserContext({ userId: () => 'u-1', aiSwitch: () => true }),
    stopped: () => false, window: () => win.browse, reader: () => ({ async read() { return { status: 404, body: '' } }, closed: () => false }),
    registered: () => true, api: api as never, operator: () => operator, cliPath: () => '/bin/true', parentEnv: () => ({}), writeStartMs: 300, carried,
  })
  const { words } = await works.work({
    companyId: 'company-1', conversationId: 'c-1', companyRoot: null, site: 'op.test', task: '申請する', skill: 'apply', items: [label],
    signal: new AbortController().signal, onCard: () => {},
  })
  const value = carried.find({ userId: 'u-1', companyId: 'company-1', conversationId: 'c-1' }, 1)
  win.close()
  return { kind, steps, words, expected: KINDS[kind].number, value: value?.text ?? null, line: value?.from.line ?? null }
}

app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  const cases: unknown[] = []
  for (const [i, kind] of (Object.keys(KINDS) as Kind[]).entries()) cases.push(await one(kind, i + 1))
  writeResult({ cases, sent })
  app.exit(0)
}).catch(error => { writeResult({ error: error instanceof Error ? error.stack : String(error) }); app.exit(1) })
