// The Electron side of tests/browser-held-reads-electron.test.ts: a fictional site's form (or fetch) is held by the operator's
// real press in the app's real window, and the page is asked what is asked of it then. Writes `<BROWSER_TEST_DIR>/result.json`.
import { app } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { createBrowserWindowShell } from '../../electron/browser-window'
import { browserPartition } from '../../electron/features/browser/controller'
import { readHeldWrite, type HeldPageWrite } from '../../shared/browser-frame-writes'
import { unseenFields } from '../../shared/browser-entered'
import { pointPage } from '../../shared/browser-point'
import { readSeenRoute } from '../../shared/browser-seen-route'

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
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const writeResult = (value: unknown) => {
  const file = path.join(dir, 'result.json')
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value))
  fs.renameSync(`${file}.tmp`, file)
}
const out: unknown[] = []
// What was measured until then is told all the same.
setTimeout(() => { writeResult({ error: 'the harness timed out', reads: out }); app.exit(1) }, 200_000)

/** What a page does with a call for a reading. */
const DOES: Record<string, string> = {
  stops: `document.dispatchEvent = () => true`,
  delays: `{ const real = document.dispatchEvent; document.dispatchEvent = e => { setTimeout(() => real.call(document, e), 3600); return true } }`,
  // It looks for what listens, and calls all it found before the app does.
  guesses: `{ const real = EventTarget.prototype.addEventListener; window.found = []; EventTarget.prototype.addEventListener = function (n, ...a) { window.found.push(n); return real.call(this, n, ...a) }; window.addEventListener('beforeunload', () => { for (const n of window.found) document.dispatchEvent(new Event(n)) }) }`,
}
/**
 * A form with its fields' names, the login in a `<meta>` and the table of whom it goes through. The page counts every use of
 * what it has changed for itself (`touched`), what is changed in it and what is new among its globals.
 */
const page = (who: string | null, does: string, lines: number) => `<!doctype html><meta charset="utf-8">${who === null ? '' : `<meta name="login" content="${who}">`}<title>ask</title>
<form method="post" action="/save"><label for="n">件名</label><input id="n" name="name" value="見本"><button>フォームで送る</button></form>
<button onclick="fetch('/save',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:'name=a'}).catch(()=>{})">裏で送る</button>
<button onclick="setTimeout(()=>document.forms[0].submit(),6000)">あとで送る</button>
<table><tr><th>段</th><th>承認する人</th></tr><tr><td>1次承認</td><td>見本 花子</td></tr><tr><td>2次承認</td><td>見本 太郎</td></tr></table>
${Array.from({ length: lines }, (_, i) => `<p>行 ${i} 架空の値 ${i}</p>`).join('')}<script>
window.touched = []; window.changed = 0
for (const [of, name] of [[Document.prototype, 'querySelectorAll'], [Document.prototype, 'querySelector'], [Document.prototype, 'getElementById'], [Element.prototype, 'getAttribute'], [Element.prototype, 'querySelectorAll'], [Node.prototype, 'cloneNode'], [JSON, 'stringify']]) {
  const was = of[name]
  of[name] = function (...a) { window.touched.push(name); return was.apply(this, a) }
}
new MutationObserver(m => { window.changed += m.length }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
${DOES[does] ?? ''}
window.had = Object.getOwnPropertyNames(window).length + 1
</script>`
/** An order its form sends, or its script as an object under names of its own; a day is taken from buttons, a number has a step. */
const order = `<!doctype html><meta charset="utf-8"><title>order</title><form method="post" action="/save">
<p><label for="a">会社名</label><input id="a" name="company"></p><p><label for="b">金額</label><input id="b" name="amount" onchange="this.value = Number(this.value.replace(/,/g, '')).toLocaleString('en-US')"></p>
<p><label for="c">納期</label><input id="c" name="due" readonly><button type="button" onclick="c.value='2027-01-20'">20日</button><button type="button" onclick="c.value='2027-01-21'">21日</button></p>
<p><label for="d">個数</label><input id="d" name="qty" type="number" value="1"><button type="button" onclick="d.stepUp()">増やす</button></p>
<p><label for="e">部署</label><select id="e" name="dept"><option value="1">営業部</option><option value="2">総務部</option></select></p>
<p><label><input type="checkbox" name="tell" checked>知らせる</label></p><button>フォームで送る</button></form>
<button onclick="fetch('/save',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({order:{to:a.value,lines:[{cost:Number(b.value.replace(/,/g,'')),day:c.value,n:Number(d.value)}],section:e.value},tell:document.forms[0].tell.checked})}).catch(()=>{})">裏で送る</button>`
let saved = 0
https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }, (req, res) => {
  if (req.method !== 'GET') saved++
  const of = new URL(String(req.url), 'https://op.test').searchParams
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  if (String(req.url).startsWith('/order')) { res.end(order); return }
  res.end(page(of.get('who'), of.get('does') ?? '', Number(of.get('lines') ?? 0)))
}).listen(port, '127.0.0.1')

const shell = createBrowserWindowShell({ show: false, log: { warn: line => { console.log(String(line)) } } })
interface Asked { press: 'フォームで送る' | '裏で送る' | 'あとで送る'; who: string | null; does?: string; lines?: number; looked?: true }
async function heldReads(i: number, { press, who, does = '', lines = 0, looked }: Asked) {
  const win = shell.open({ partition: browserPartition(`user-${i}`, 'company-1', 'op.test'), site: { host: 'op.test', level: 'write', assetHosts: [] }, openedBy: 'ai', onClosed: () => {} })
  const c = win.webContents
  await win.whenLoaded!(new AbortController().signal)
  await c.loadURL(`https://op.test/ask?does=${does}&lines=${lines}${who === null ? '' : `&who=${who}`}`)
  let holds: (h: HeldPageWrite) => void = () => {}
  const isHeld = new Promise<HeldPageWrite>(resolve => { holds = resolve })
  let answer = () => {}
  // The login is read in the preview alone, as a plan the person approves has it: the work that comes after asks only as it writes.
  let first: string | null = null
  if (looked) {
    await win.browse.enter(() => false, { holdWrite: async () => ({ kind: 'fail' }), neverRead: () => false, accountMarker: 'login' })
    first = await win.browse.accountMarker!('login')
    await win.browse.leave()
  }
  const entered = await win.browse.enter(() => false, {
    holdWrite: h => { holds(h); return new Promise(resolve => { answer = () => resolve({ kind: 'fail' }) }) }, neverRead: () => false, accountMarker: 'login',
  })
  if (!looked) first = await win.browse.accountMarker!('login')
  const button = (await win.browse.snapshot())?.elements.find(e => e.name === press)
  let downAt = 0
  c.on('input-event', (_e, input) => { if (input.type === 'mouseDown') downAt = Date.now() })
  const pressedAt = Date.now()
  const act = button ? win.browse.act({ do: 'click', ref: button.ref }, new AbortController().signal) : null
  // The page itself says what it saw, by its own scripts: taken here at once, loading or not.
  const seen = () => Promise.race([c.mainFrame.executeJavaScript(`({ touched: window.touched.join(), changed: window.changed, more: Object.getOwnPropertyNames(window).length - window.had, found: (window.found || []).filter(n => n !== 'beforeunload') })`), wait(2_000).then(() => null)]).catch(() => null)
  const held = await Promise.race([isHeld, wait(20_000).then(() => null)])
  if (press === 'あとで送る') await act
  const loading = c.isLoadingMainFrame()
  const ms: number[] = []
  const timed = async <T>(read: Promise<T> | undefined): Promise<T | null> => { const from = Date.now(); const said = await read; ms.push(Date.now() - from); return said ?? null }
  const again = await timed(win.browse.accountMarker!('login'))
  const headings = await timed(held?.page?.headings())
  const words = await timed(held?.page?.words())
  const twice = await timed(win.browse.accountMarker!('login'))
  const route = words ? readSeenRoute({ step: ['段'], who: ['承認する人'] }, pointPage(words)) : null
  const sees = await seen()
  // The same page asked by Electron's own way, for comparison: kept waiting while the page counts as loading.
  const byElectron = await win.browse.words!() !== null
  answer()
  await act
  await wait(300)
  win.close()
  return {
    press, who, does, lines, looked, entered, held: held !== null, loading, ms, downMs: downAt - pressedAt, saved, field: headings?.get('name')?.heading ?? null,
    route: route?.is === 'read' ? route.steps.map(s => [s.step, ...s.people]) : route?.is ?? null, first: first !== null, login: again === null ? null : again === first, twice: twice === null ? null : twice === first, page: sees, byElectron,
  }
}

/** The AI's real presses and typing on that order, then its send held: what of it nobody was shown (browser-entered.ts). */
async function entersThenSends(i: number, press: 'フォームで送る' | '裏で送る', known: Array<{ label: string; value: string }>) {
  const win = shell.open({ partition: browserPartition(`user-e${i}`, 'company-1', 'op.test'), site: { host: 'op.test', level: 'write', assetHosts: [] }, openedBy: 'ai', onClosed: () => {} })
  await win.whenLoaded!(new AbortController().signal)
  await win.webContents.loadURL('https://op.test/order')
  let holds: (h: HeldPageWrite) => void = () => {}
  const isHeld = new Promise<HeldPageWrite>(resolve => { holds = resolve })
  let answer = () => {}
  const entered = await win.browse.enter(() => false, { holdWrite: h => { holds(h); return new Promise(resolve => { answer = () => resolve({ kind: 'fail' }) }) }, neverRead: () => false })
  const did: string[] = []
  const on = async (name: string, how: { text?: string; option?: string } = {}) => {
    const ref = (await win.browse.snapshot())?.elements.find(e => e.name === name)?.ref ?? -1
    const act = win.browse.act(how.text !== undefined ? { do: 'type', ref, text: how.text } : how.option !== undefined ? { do: 'select', ref, option: how.option } : { do: 'click', ref }, new AbortController().signal)
    if (name === press) return void act
    did.push((await act).outcome)
  }
  await on('会社名', { text: '見本商事' })
  await on('金額', { text: '120000' })
  await on('21日')
  await on('増やす')
  await on('部署', { option: '総務部' })
  await on('知らせる')
  await on(press)
  const held = await Promise.race([isHeld, wait(20_000).then(() => null)])
  const from = Date.now()
  const fields = await held?.page?.entered?.() ?? null
  const ms = Date.now() - from
  const read = held && readHeldWrite({ method: held.method, url: held.url, host: 'op.test', contentType: held.contentType, body: held.body })
  const unseen = fields && read?.ok ? unseenFields({ entered: fields, shape: read.shape, known, fixed: {}, settled: new Set() }).map(u => [u.label, u.shown, u.value]) : null
  answer()
  await wait(300)
  win.close()
  return { press, entered, did, ms, unseen, saved }
}
const GIVEN = [{ label: '会社名', value: '見本商事' }, { label: '金額', value: '12,000円' }, { label: '納期', value: '2027年1月20日' }, { label: '個数', value: '1' }, { label: '部署', value: '営業部' }, { label: '知らせる', value: '付ける' }]
const AS_SENT = [{ label: '会社名', value: '見本商事' }, { label: '金額', value: '120000円' }, { label: '納期', value: '2027年1月21日' }, { label: '個数', value: '2' }, { label: '部署', value: '総務部' }, { label: '知らせる', value: '外す' }]

app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  const cases: Asked[] = [
    { press: 'フォームで送る', who: 'u1' }, { press: 'フォームで送る', who: null }, { press: '裏で送る', who: 'u1' }, { press: '裏で送る', who: null },
    { press: 'フォームで送る', who: 'u1', lines: 2000 }, { press: 'フォームで送る', who: 'u1', looked: true },
    ...Object.keys(DOES).map((does): Asked => ({ press: 'フォームで送る', who: 'u1', does })),
    { press: 'あとで送る', who: 'u1' },
  ]
  for (const [i, asked] of cases.entries()) {
    out.push(await Promise.race([heldReads(i, asked), wait(45_000).then(() => ({ ...asked, error: 'timed out' }))]).catch((error: unknown) => ({ ...asked, error: String(error) })))
  }
  const enters: unknown[] = []
  for (const [i, [press, known]] of ([['フォームで送る', GIVEN], ['裏で送る', GIVEN], ['フォームで送る', AS_SENT], ['裏で送る', AS_SENT]] as const).entries()) {
    enters.push(await Promise.race([entersThenSends(i, press, [...known]), wait(30_000).then(() => ({ press, error: 'timed out' }))]).catch((error: unknown) => ({ press, error: String(error) })))
  }
  writeResult({ reads: out, enters })
  app.exit(0)
}).catch(error => { writeResult({ error: error instanceof Error ? error.stack : String(error), reads: out }); app.exit(1) })
