// The Electron side of tests/browser-receive-electron.test.ts: a fictional site that hands out files each way a site does,
// pressed by the window's own actions, received by the app's real receiver. Writes `<BROWSER_TEST_DIR>/result.json`.
import { app, BrowserWindow, session } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { createBrowserWindowShell } from '../../electron/browser-window'
import { startDownloadsIn } from '../../electron/electron-adapter'
import { browserPartition } from '../../electron/features/browser/controller'
import { createFileReceiver, createReceiveStore } from '../../electron/features/browser/receive-file'

const dir = process.env.BROWSER_TEST_DIR!
const port = Number(process.env.BROWSER_TEST_PORT)
const HOSTS = ['op.test', 'files.op.test', 'store.test']
app.commandLine.appendSwitch('host-rules', HOSTS.map(h => `MAP ${h} 127.0.0.1:${port}`).join(', '))
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.setPath('userData', path.join(dir, 'userData'))
const downloads = path.join(dir, 'downloads')
fs.mkdirSync(downloads)
app.setPath('downloads', downloads)
// Only this harness trusts its own certificate, for the test's hosts only (production code never sets a certificate check).
const certificate = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem')))
const fingerprint = `sha256/${crypto.createHash('sha256').update(certificate.raw).digest('base64')}`
app.on('session-created', s => s.setCertificateVerifyProc((r, cb) => cb(HOSTS.includes(r.hostname) && r.certificate.fingerprint === fingerprint ? 0 : -3)))
// What came in which order, for a failure's sake.
const order: string[] = []
app.on('web-contents-created', (_e, c) => {
  const id = c.id
  c.on('did-fail-load', (_e2, code) => { order.push(`${id} broken off ${code}`) })
  c.once('destroyed', () => { order.push(`${id} gone`) })
})
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const writeResult = (value: unknown) => {
  const file = path.join(dir, 'result.json')
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value))
  fs.renameSync(`${file}.tmp`, file)
}
let running = ''
setTimeout(() => { writeResult({ error: `the harness timed out at ${running}` }); app.exit(1) }, 300_000)
// Electron would show a box for it and stand still.
process.on('uncaughtException', e => { writeResult({ error: `${running}: ${e.stack}` }); app.exit(1) })
app.on('window-all-closed', () => {})

// The app's own start: the folder, and where the engine begins a download.
const root = path.join(dir, 'received')
/** Whether the AI is enclosed on this computer (the browser controller's answer in the app). */
let enclosed = true
const store = createReceiveStore({ root, mine: true, enclosed: { mayHold: () => enclosed, beforeUnenclosed: () => {} } })
startDownloadsIn(store.first!)

const MB = 1024 * 1024
const CSV = 'no,name\r\n1,みほん商店\r\n'
const make = (name: string) => `(()=>{const a=document.createElement('a');a.href=window.URL.createObjectURL(new Blob(['no,name\\r\\n1,${name}']));a.download='${name}.csv';document.body.append(a);a.click()})()`
const PAGE = `<!doctype html><meta charset="utf-8"><title>一覧</title>
<a href="/f/link.csv">リンク</a> <a href="/f/named.csv" download>名前つき</a> <a href="/r/1">転送</a> <a href="/f/tab.csv" target="_blank">別の窓</a>
<a download="data.csv" href="data:text/csv,no%2Cname">データ</a> <a href="/f/slow.csv">遅い</a> <a href="/zip">圧縮</a> <a href="/zip?sized">圧縮と大きさ</a> <a href="/big/20">大きめ</a> <a href="/big/300">大きすぎ</a> <a href="/big/cut">途中で切れる</a> <a href="/drip">少しずつ</a>
<a href="/to?sub">別の場所</a> <a href="/to?store">よその置き場</a> <a href="/book">表計算</a>
<form action="/f/form.csv"><input name="q" aria-label="条件"><button>条件で出力</button></form> <form method="post" action="/post"><button>送信して出力</button></form>
${Object.entries({
    '移動': `location='/f/moved.csv'`, '窓で開く': `window.open('/f/opened.csv')`,
    '枠で開く': `const f=document.createElement('iframe');f.hidden=true;f.src='/f/frame.csv';document.body.append(f)`,
    '聞いてから開く': `fetch('/ready?slow').then(()=>{location='/f/asked.csv'})`,
    'ページで作る': make('made'), '読んでから作る': `fetch('/ready?slow').then(r=>r.text()).then(()=>{${make('fetched')}})`,
    'よその枠が作る': `const f=document.createElement('iframe');f.sandbox='allow-scripts allow-downloads';f.srcdoc='<body><script>'+${JSON.stringify(make('foreign'))}+'<'+'/script>';document.body.append(f)`,
    '二つ': `${make('a')};setTimeout(()=>{${make('b')}},300)`,
    '遅れて作る': `setTimeout(()=>{${make('late')}},4000)`, '遅れて開く': `setTimeout(()=>{location='/f/late.csv'},4000)`, '何もしない': `document.title='x'`,
  }).map(([name, code]) => `<button type="button" onclick="${code.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">${name}</button>`).join('\n')}`

https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }, (req, res) => {
  const at = String(req.url)
  const file = (extra: Record<string, string> = {}) => res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent('売上一覧.csv')}`, ...extra })
  res.on('error', () => {})
  if (at === '/f/slow.csv') { setTimeout(() => { file(); res.end(CSV) }, 4000); return }
  if (at.startsWith('/f/')) { file(); res.end(CSV); return }
  if (at.startsWith('/zip')) {
    // Packed for the way only, as most sites send rows: the size it tells is the packed one, or it tells none.
    const packed = gzipSync(CSV + '2,みほん商店\r\n'.repeat(5000))
    file({ 'content-encoding': 'gzip', ...(at.endsWith('sized') ? { 'content-length': String(packed.length) } : {}) })
    res.end(packed)
    return
  }
  if (at === '/r/1') { res.writeHead(302, { location: '/f/link.csv' }); res.end(); return }
  if (at.startsWith('/to')) { res.writeHead(302, { location: at.endsWith('sub') ? 'https://files.op.test/f/sub.csv' : 'https://store.test/f/store.csv' }); res.end(); return }
  if (at === '/post') { req.resume(); file(); res.end(CSV); return }
  if (at === '/book') { file(); res.end(Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from('....xl/workbook.xml')])); return }
  if (at === '/drip') { file(); const more = setInterval(() => res.write('1,a\r\n'), 200); res.on('close', () => clearInterval(more)); return }
  if (at.startsWith('/big/')) {
    const how = at.slice(5)
    const total = how === 'cut' ? 5 : Number(how)
    file(how === '300' ? {} : { 'content-length': String((how === 'cut' ? 20 : total) * MB) })
    let sent = 0
    const next = () => { while (!res.destroyed && sent < total) { sent++; if (!res.write(Buffer.alloc(MB, 'a,b\n'))) { res.once('drain', next); return } } if (how === 'cut') res.destroy(); else res.end() }
    next()
    return
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  if (at === '/ready?slow') { setTimeout(() => res.end('ok'), 3000); return }
  res.end(PAGE)
}).on('upgrade', (_req, socket) => socket.destroy()).listen(port, '127.0.0.1')

const under = (at: string) => fs.readdirSync(at, { recursive: true }).map(String).filter(f => fs.statSync(path.join(at, f), { throwIfNoEntry: false })?.isFile())

app.whenReady().then(async () => {
  const shell = createBrowserWindowShell({ show: false, log: { warn: () => {} } })
  let opened = 0
  type Win = ReturnType<typeof shell.open>
  interface Hands { win: Win; press(name: string): Promise<{ outcome: string; appStopped?: unknown } | null>; person(name: string): Promise<void>; got: string[] }
  async function one(run: (hands: Hands) => Promise<unknown>, receives = true) {
    const win = shell.open({ partition: browserPartition(`user-${opened++}`, 'company-1', 'op.test'), site: { host: 'op.test', level: 'write', assetHosts: [] }, openedBy: 'ai', onClosed: () => {} })
    const contents = win.webContents
    order.length = 0
    contents.session.prependListener('will-download', (_e, _item, from) => { order.push(`file of ${from ? (from.isDestroyed() ? 'a gone window' : from.id) : 'no window'}`) })
    await new Promise<void>(resolve => { if (!contents.isLoading() && contents.getURL()) resolve(); else contents.once('did-stop-loading', () => resolve()) })
    const got: string[] = []
    const cut = new AbortController()
    const { door, outcome } = createFileReceiver({
      store, companyId: 'company-1', accepts: ['text'], signal: cut.signal, current: () => true, timeLeft: () => 300_000, log: { info: () => {} },
      use: async file => { let size = 0; let head = ''; for await (const piece of file.read()) { size += piece.length; head ||= piece.toString('utf8').slice(0, 40) } got.push(`${file.name} ${size} ${size === file.bytes} ${head.split('\r\n')[1] ?? ''}`); return true },
    })
    if (!(await win.browse.enter(() => false, undefined, receives ? door : undefined))) return { error: 'not entered' }
    const signal = new AbortController().signal
    const press = async (name: string) => {
      const el = (await win.browse.snapshot())?.elements.find(e => e.name === name)
      return el ? win.browse.act({ do: 'click', ref: el.ref }, signal) : null
    }
    const person = async (name: string) => {
      const at = await contents.executeJavaScript(`(()=>{const e=[...document.querySelectorAll('a,button')].find(e=>e.textContent===${JSON.stringify(name)}).getBoundingClientRect();return {x:Math.round(e.x+e.width/2),y:Math.round(e.y+e.height/2)}})()`) as { x: number; y: number }
      for (const type of ['mouseDown', 'mouseUp'] as const) contents.sendInputEvent({ type, ...at, button: 'left', clickCount: 1 })
    }
    const more = await run({ win, press, person, got })
    const said = await outcome()
    const seen = { said, got, more, left: under(root), downloads: under(downloads), windows: BrowserWindow.getAllWindows().length, order: [...order] }
    win.close()
    await wait(200)
    return seen
  }
  const out: Record<string, unknown> = {}
  const done = async (name: string, run: Promise<unknown>) => { running = name; out[name] = await run; console.log(`${name}: ${JSON.stringify(out[name])}`) }
  for (const name of ['リンク', '名前つき', '転送', '別の窓', 'データ', '遅い', '圧縮', '圧縮と大きさ', '大きめ', '条件で出力', '移動', '窓で開く', '枠で開く', 'ページで作る', '大きすぎ', '途中で切れる', '表計算', '別の場所', 'よその置き場', '送信して出力']) {
    await done(name, one(async w => { const did = await w.press(name); return [did?.outcome, did?.appStopped ?? null] }))
  }
  for (const name of ['聞いてから開く', '読んでから作る']) await done(name, one(async w => { await w.press(name); await wait(3500) }))
  await done('Enter', one(async w => {
    const el = (await w.win.browse.snapshot())?.elements.find(e => e.name === '条件')
    await w.win.browse.act({ do: 'type', ref: el!.ref, text: 'a' }, new AbortController().signal)
    await w.win.browse.snapshot()
    await w.win.browse.act({ do: 'key', key: 'Enter' }, new AbortController().signal)
  }))
  for (const name of ['二つ', 'よその枠が作る']) await done(name, one(async w => { await w.press(name); await wait(1000) }))
  // Not of the press that is looked at.
  for (const name of ['遅れて作る', '遅れて開く']) await done(name, one(async w => { await w.press(name); await w.press('何もしない'); await wait(5000) }))
  await done('人が押す', one(async w => { await w.press('何もしない'); await w.person('リンク'); await wait(1000) }))
  await done('受け取り役なし', one(async w => { await w.press('リンク'); await wait(500) }, false))
  await done('返した後', one(async w => { await w.press('何もしない'); await w.win.browse.leave(); await w.person('リンク'); await wait(1000) }))
  // The window or its gate goes while one is on its way.
  await done('途中で閉じる', one(async w => { await w.press('少しずつ'); w.win.close() }))
  await done('途中で守りが外れる', one(async w => { await w.press('少しずつ'); w.win.webContents.debugger.detach() }))
  await done('途中で囲いが外れる', one(async w => { await w.press('少しずつ'); enclosed = false; await wait(1000) }))
  await done('囲いがない', one(async w => { await w.press('リンク'); await wait(500) }))
  enclosed = true
  // The person's own download, from a page of the app: where they say, and nothing of it is taken away by the next one received.
  running = 'the app\'s own'
  const own = new BrowserWindow({ show: false })
  const chosen = path.join(dir, 'chosen.csv')
  const saved = new Promise<string>(resolve => session.defaultSession.once('will-download', (_e, item) => { item.setSavePath(chosen); item.once('done', (_e2, state) => resolve(state)) }))
  await own.loadURL('data:text/html,<p>x')
  own.webContents.downloadURL('https://op.test/f/own.csv')
  const state = await saved
  await one(async w => { await w.press('リンク') })
  out.own = { state, text: fs.readFileSync(chosen, 'utf8'), downloads: under(downloads), left: under(root), at: app.getPath('downloads') === store.first }
  writeResult(out)
  app.exit(0)
}).catch(error => { writeResult({ error: error instanceof Error ? error.stack : String(error) }); app.exit(1) })
