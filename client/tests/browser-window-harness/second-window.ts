// The Electron side of tests/browser-second-window-electron.test.ts: a fictional site that opens windows of its own, worked
// by the window's own actions with every write held. Writes `<BROWSER_TEST_DIR>/result.json`.
import { app, BrowserWindow, dialog } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { createBrowserWindowShell } from '../../electron/browser-window'
import type { BrowserWorkHooks, HeldPageWrite } from '../../shared/browser-frame-writes'
import { browserPartition } from '../../electron/features/browser/controller'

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
setTimeout(() => { writeResult({ error: 'the harness timed out' }); app.exit(1) }, 240_000)

const html = (body: string) => `<!doctype html><meta charset="utf-8">${body}`
/** A supplier picked in a window of its own (searched there; the row writes into the page that opened it, then closes). */
const FORM = html(`<title>架空の注文</title><h1>注文</h1>
<p><label>取引先 <input id="who" readonly></label> <button onclick="window.open('/pick','p','width=400,height=300,alwaysOnTop=yes,fullscreenable=no')">取引先を探す</button></p>
<p><button onclick="window.open('https://other.test/x')">よその窓</button> <button onclick="window.open('/pick');window.open('/pick?again')">二つ開く</button></p>
<p><form method="post" action="/posted" target="_blank"><button>別の窓へ送る</button></form></p>
<p><button onclick="const w=window.open('','q');const s=w.document.createElement('script');s.textContent='fetch(\\'/changes?early\\').catch(()=>{});fetch(\\'/early\\',{method:\\'POST\\',body:\\'1\\'}).catch(()=>{});navigator.sendBeacon(\\'/early-beacon\\',\\'1\\')';w.document.head.append(s)">空の窓から送る</button></p>
<p><button onclick="setTimeout(()=>window.open('/pick'),6000)">あとで開く</button> <a href="/pick-reads">読むと変わる</a></p>
<p><a href="/changes?x=1" target="_blank" rel="opener">読むと変わる窓</a> <a href="/detail/7" target="_blank">7番の詳細</a></p>
<p><button onclick="const w=window.open('/pick?short');setTimeout(()=>w.close(),1500);setTimeout(()=>window.open('/pick?again'),2500)">閉じてまた開く</button>
<button onclick="const w=window.open('','later');setTimeout(()=>{w.location='/pick'},7000)">あとで行き先を決める</button> <button onclick="const w=window.open('/pick','front');setTimeout(()=>w.focus(),500)">手前に出す窓</button></p>
<p><button onclick="window.open('','into');into('post','/posted-into')">開けた窓へ送る</button> <button onclick="window.open('','read');into('get','/pick')">開けた窓で読む</button>
<button onclick="const w=window.open('','box');w.alert('お知らせ');document.getElementById('said').textContent='答え '+w.confirm('よいですか')">空の窓で聞く</button> <span id="said"></span>
<button onclick="window.open('/pick');setTimeout(()=>fetch('/from-first',{method:'POST',body:'1'}).catch(()=>{}),3000)">開いてから元で送る</button></p>
<p><button onclick="window.addEventListener('afterprint',()=>{document.title='印刷の後'});print()">印刷する</button> <button onclick="document.execCommand('print')">命令で印刷する</button>
<button onclick="const w=window.open('','slip');w.document.write('<h1>控え</h1>');w.print();w.close()">控えを印刷する</button></p>
<script>function into(method,to){const f=document.createElement('form');f.method=method;f.action=to;f.target=method==='post'?'into':'read';f.innerHTML='<input name="a" value="1">';document.body.append(f);f.submit()}</script>`)
const PICK = html(`<title>選ぶ</title><p><label>名前 <input id="q" onkeydown="if(event.key==='Enter')find()"></label> <button onclick="find()">さがす</button></p><ul id="list"></ul>
<p><button onclick="fetch('/in-second',{method:'POST',body:'keep=1'}).then(r=>r.text(),()=>'x').then(t=>{document.getElementById('said').textContent='答え '+t})">よく使う先に入れる</button> <span id="said"></span></p>
<p><button onclick="print()">一覧を印刷する</button> <button onclick="window.open('/pick?deeper')">さらに開く</button> <button onclick="navigator.sendBeacon('/closing-beacon','1');fetch('/closing-keepalive',{method:'POST',body:'1',keepalive:true}).catch(()=>{});window.close()">決めて閉じる</button> <button onclick="fetch('https://other.test/a').catch(()=>{})">よそを読む</button> <a href="/file.csv" download>保存する</a></p>
<script>fetch('/on-load',{method:'POST',body:'1'}).catch(()=>{});
function find(){const q=document.getElementById('q').value;document.getElementById('list').innerHTML=['青葉紙業','青空文具','川辺印刷'].filter(n=>n.includes(q)).map(n=>'<li><button onclick="opener.document.getElementById(\\'who\\').value=\\''+n+'\\';window.close()">'+n+'</button></li>').join('')}</script>`)
const got: string[] = []
https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }, (req, res) => {
  got.push(`${req.method} ${req.url}`)
  const at = String(req.url)
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(at.startsWith('/pick') ? PICK : at.startsWith('/detail') ? html('<h1>7番</h1><p>届け先 みほん倉庫</p>') : at === '/order' ? FORM : html('ok'))
}).listen(port, '127.0.0.1')

app.on('window-all-closed', () => {})

/**
 * On the screen as the app shows it, while the person types in ACB: whether the site's own window ever had the keyboard, and
 * where it lies — as it opens, when its page asks for the front, and after the person asks for the site themselves.
 */
async function front(work: BrowserWorkHooks) {
  const acb = new BrowserWindow({ width: 300, height: 200, show: true })
  await acb.loadURL('data:text/html,<input autofocus>')
  app.focus({ steal: true })
  acb.focus()
  await wait(500)
  const typing = BrowserWindow.getFocusedWindow() === acb
  let left = 0
  const watch = setInterval(() => { if (BrowserWindow.getFocusedWindow() !== acb) left++ }, 20)
  const signal = new AbortController().signal
  const answer: Record<string, unknown> = { typing }
  // Whoever opened the first window: its second one is the AI's.
  for (const openedBy of ['ai', 'person'] as const) {
    const win = createBrowserWindowShell({ log: { warn: () => {} } }).open({ partition: browserPartition(`front-${openedBy}`, 'company-1', 'op.test'), site: { host: 'op.test', level: 'write', assetHosts: [] }, openedBy, onClosed: () => {} })
    await new Promise<void>(resolve => { win.webContents.once('did-stop-loading', () => resolve()) })
    await wait(800)
    acb.focus()
    await wait(500)
    left = 0
    await win.webContents.loadURL('https://op.test/order')
    await win.browse.enter(() => false, work)
    const press = async (name: string) => {
      const el = (await win.browse.snapshot())?.elements.find(e => e.name === name)
      return el ? win.browse.act({ do: 'click', ref: el.ref }, signal) : null
    }
    const second = () => BrowserWindow.getAllWindows().find(w => w !== acb && w.webContents !== win.webContents)
    const now = () => ({ visible: second()?.isVisible(), behind: second()?.isAlwaysOnTop(), left })
    await press('取引先を探す')
    await wait(500)
    const opened = now()
    await win.browse.act({ do: 'back' }, signal)
    await press('手前に出す窓')
    await wait(1000)
    const asking = now()
    win.focus()
    await wait(500)
    const asked = { behind: second()?.isAlwaysOnTop(), keyboard: BrowserWindow.getFocusedWindow() === second() }
    // Printing: from the page, by a command, from a window just opened (its gate not on yet) and from the second window.
    const prints: unknown[] = []
    if (openedBy === 'ai') {
      acb.focus()
      await win.browse.act({ do: 'back' }, signal)
      await wait(500)
      left = 0
      for (const name of ['印刷する', '命令で印刷する', '控えを印刷する', '取引先を探す', '一覧を印刷する']) {
        const did = await press(name)
        await wait(1000)
        prints.push([name, did?.appStopped, did?.dialogs, left])
        if (name === '印刷する') prints.push(win.webContents.getTitle())
      }
    }
    await win.browse.leave()
    win.close()
    if (openedBy === 'ai') answer.prints = prints
    answer[openedBy] = { opened, asking, asked }
  }
  clearInterval(watch)
  acb.destroy()
  return answer
}

app.whenReady().then(async () => {
  const shell = createBrowserWindowShell({ show: false, log: { warn: () => {} } })
  const win = shell.open({ partition: browserPartition('user-1', 'company-1', 'op.test'), site: { host: 'op.test', level: 'write', assetHosts: [] }, openedBy: 'ai', onClosed: () => {} })
  await new Promise<void>(resolve => { if (!win.webContents.isLoading() && win.webContents.getURL()) resolve(); else win.webContents.once('did-stop-loading', () => resolve()) })
  const signal = new AbortController().signal
  const held: string[] = []
  const out: Record<string, unknown> = {}
  let answer: 'fail' | 'fulfill' = 'fail'
  let answersAfter = 0
  const detached: boolean[] = []
  // What each held write's own page answers: its fields' names, and whether the operator is shown another window.
  const from: Record<string, unknown> = {}
  const work = {
    detached: (mayHaveGone: boolean) => { detached.push(mayHaveGone) },
    async holdWrite(h: HeldPageWrite) {
      const at = new URL(h.url).pathname
      held.push(`${h.method} ${at}`)
      await wait(answersAfter)
      const headings = await h.page?.headings()
      from[at in from ? `${at} later` : at] = { fields: headings && [...headings.keys()], behind: h.page?.behind(), shows: (await h.page?.snapshot().catch(() => null))?.elements.some(e => e.name === '取引先を探す') }
      return answer === 'fail' ? { kind: 'fail' } : { kind: 'fulfill', status: 200, headers: [['content-type', 'text/plain']], body: new TextEncoder().encode('kept') }
    },
    neverRead: (at: string) => at.startsWith('/changes'),
  } as unknown as BrowserWorkHooks
  // A shell told not to show keeps the site's own window out of sight. The first window is another matter: `enter` shows it
  // whatever the shell was told (a hidden page takes no presses), so it is told apart here.
  let secondSeen = false
  let firstSeen = false
  const look = () => {
    for (const w of BrowserWindow.getAllWindows()) if (w.isVisible()) { if (w.webContents === win.webContents) firstSeen = true; else secondSeen = true }
  }
  const looking = setInterval(look, 20)
  const windows = () => { look(); return BrowserWindow.getAllWindows().length }
  const enter = async () => { await win.webContents.loadURL('https://op.test/order'); return win.browse.enter(() => false, work) }
  const see = async () => (await win.browse.snapshot()) ?? { elements: [], text: '' }
  const does = async (kind: 'click' | 'type', name: string, text = '') => {
    const el = (await see()).elements.find(e => e.name === name)
    if (!el) return { outcome: 'no such element' }
    return win.browse.act(kind === 'click' ? { do: 'click', ref: el.ref } : { do: 'type', ref: el.ref, text }, signal)
  }
  const until = async (is: () => boolean | Promise<boolean>) => { for (let i = 0; i < 50 && !(await is()); i++) await wait(200) }

  // Picked in the site's own window, with the same actions as on the page.
  out.entered = await enter()
  const opened = await does('click', '取引先を探す')
  out.opened = { window: opened.window, windows: windows(), focused: BrowserWindow.getFocusedWindow() !== null, onTop: BrowserWindow.getAllWindows().some(w => w.isAlwaysOnTop()) }
  await until(async () => (await see()).elements.some(e => e.name === '名前'))
  out.screen = (await win.browse.screenshot?.((await win.browse.snapshot())!)) !== null
  await does('type', '名前', '青空')
  // A key goes to the window shown, never to the page behind it.
  // (Looked at first, as the operator does before each action: a key is for what was seen to have the focus.)
  await see()
  out.key = (await win.browse.act({ do: 'key', key: 'Enter' }, signal)).outcome
  const picked = await does('click', '青空文具')
  out.picked = { outcome: picked.outcome, window: picked.window, windows: windows() }
  out.value = (await see()).elements.find(e => e.name === '取引先')?.value

  // What the second window does is held, stopped and told as in the first.
  await does('click', '取引先を探す')
  await until(async () => (await see()).elements.some(e => e.name === 'さらに開く'))
  held.length = 0
  await does('click', 'よく使う先に入れる')
  await until(() => held.length > 0)
  out.heldInSecond = [...held]
  answer = 'fulfill'
  await does('click', 'よく使う先に入れる')
  await until(async () => (await see()).text.includes('答え kept'))
  out.fulfilled = (await see()).text.includes('答え kept')
  answer = 'fail'
  await does('click', 'さらに開く')
  out.deeper = windows()
  await does('click', '保存する')
  await does('click', 'よそを読む')
  // Its number means nothing on the page shown after it went.
  const stale = (await see()).elements.find(e => e.name === 'さらに開く')!.ref
  const secondWindow = BrowserWindow.getAllWindows().find(w => w.webContents !== win.webContents)!
  secondWindow.destroy()
  out.staleRef = await win.browse.act({ do: 'click', ref: stale }, signal)
  // Back from its first page: the page that opened it.
  await does('click', '7番の詳細')
  await until(async () => (await see()).text.includes('みほん倉庫'))
  out.detail = { windows: windows(), text: (await see()).text.includes('みほん倉庫') }
  const back = await win.browse.act({ do: 'back' }, signal)
  out.back = { outcome: back.outcome, window: back.window, windows: windows() }

  // It sends and closes itself in one press, while what it sent is still held: nothing is let go by the closing.
  await does('click', '取引先を探す')
  await until(async () => (await see()).elements.some(e => e.name === '決めて閉じる'))
  held.length = 0
  answersAfter = 2000
  await does('click', '決めて閉じる')
  await wait(3000)
  // It goes while the run decides on what it sent: the run's sending goes on.
  await does('click', '取引先を探す')
  await until(async () => (await see()).elements.some(e => e.name === 'よく使う先に入れる'))
  const before = held.length
  await does('click', 'よく使う先に入れる')
  await until(() => held.length > before)
  await win.browse.act({ do: 'back' }, signal)
  await wait(500)
  out.detached = [...detached]
  answersAfter = 0
  // An empty window that gets its address later: the first page stays in view until it comes.
  await does('click', 'あとで行き先を決める')
  out.whileEmpty = { sees: (await see()).elements.some(e => e.name === 'あとで行き先を決める'), windows: windows() }
  await until(async () => (await see()).elements.some(e => e.name === 'さらに開く'))
  out.addressed = (await see()).elements.some(e => e.name === 'さらに開く')
  // The page asks for the front itself.
  await win.browse.act({ do: 'back' }, signal)
  await does('click', '手前に出す窓')
  await wait(1000)
  out.frontAsked = { windows: windows(), focused: BrowserWindow.getFocusedWindow() !== null }
  await win.browse.act({ do: 'back' }, signal)
  out.closing = { windows: windows(), held: [...held].sort() }

  // Refused: another site's, a second one, one that sends, one no press asked for, one whose reading changes something.
  await does('click', 'よその窓'); out.otherSite = windows()
  await does('click', '二つ開く'); out.two = windows()
  await win.browse.act({ do: 'go', path: '/order' }, signal); out.afterGo = windows()
  await does('click', '別の窓へ送る'); out.posting = windows()
  await does('click', '読むと変わる窓'); await wait(500); out.changing = windows()
  await does('click', '閉じてまた開く'); await wait(3500); out.again = windows()
  await does('click', 'あとで開く'); await wait(7000); out.late = windows()
  await win.browse.act({ do: 'go', path: '/order' }, signal)
  held.length = 0
  await does('click', '空の窓から送る'); await wait(1500)
  out.early = { windows: windows() }

  // A form into a window opened empty, sent before its gate is on: one that sends is stopped and told, and is never asked again
  // as a read; one that reads opens.
  await win.browse.act({ do: 'go', path: '/order' }, signal)
  const into = await does('click', '開けた窓へ送る')
  await wait(1500)
  out.formInto = { windows: windows(), told: [...(into.appStopped ?? []), ...((await win.browse.act({ do: 'wait', seconds: 1 }, signal)).appStopped ?? [])] }
  await does('click', '開けた窓で読む')
  await until(async () => (await see()).elements.some(e => e.name === 'さらに開く'))
  out.readInto = (await see()).elements.some(e => e.name === 'さらに開く')
  await win.browse.act({ do: 'back' }, signal)
  // A box of a window whose gate is not on yet: never made, cancelled.
  const made = dialog.showMessageBox
  let boxes = 0
  dialog.showMessageBox = (async () => { boxes++; return { response: 0, checkboxChecked: false } }) as typeof made
  await does('click', '空の窓で聞く')
  await until(async () => (await see()).text.includes('答え '))
  out.box = { boxes, cancelled: (await see()).text.includes('答え false') }
  dialog.showMessageBox = made
  // The first page writes while the second is the one shown.
  await win.browse.act({ do: 'go', path: '/order' }, signal)
  await does('click', '開いてから元で送る')
  await until(() => '/from-first' in from)
  out.from = from

  // Let go of while a second window is open: it goes too. The person's own press opens none.
  await win.browse.act({ do: 'go', path: '/order' }, signal)
  await does('click', '取引先を探す')
  // Another press on the first page while it is open (the person's own).
  win.webContents.sendInputEvent({ type: 'mouseDown', x: 2, y: 2, button: 'left', clickCount: 1 })
  await wait(300)
  await win.webContents.executeJavaScript(`window.open('/pick?again', 'another'); 1`, true)
  await wait(300)
  out.beforeLeave = windows()
  await win.browse.leave()
  out.afterLeave = windows()
  await win.webContents.executeJavaScript(`window.open('/pick'); 1`, true)
  await wait(500)
  out.human = windows()
  // The person's own print of a page the AI only looked at: theirs again, the computer's panel and no other box.
  await enter()
  await win.browse.leave()
  let printed = 0
  boxes = 0
  win.webContents.print = () => { printed++ }
  dialog.showMessageBox = (async () => { boxes++; return { response: 0, checkboxChecked: false } }) as typeof made
  await win.webContents.executeJavaScript('print(); 1', true)
  await wait(500)
  out.ownPrint = { printed, boxes }
  dialog.showMessageBox = made
  // The window closed under a second one.
  await enter()
  await does('click', '取引先を探す')
  win.close()
  await wait(300)
  out.afterClose = windows()
  // Beside a window opened to show work without sending it (「送る前に止める」): none.
  const holds = shell.open({ partition: 'held-window', loginFrom: browserPartition('user-1', 'company-1', 'op.test'), site: { host: 'op.test', level: 'write', assetHosts: [] }, openedBy: 'ai', onClosed: () => {} })
  await new Promise<void>(resolve => { holds.webContents.once('did-stop-loading', () => resolve()) })
  await holds.webContents.loadURL('https://op.test/order')
  const entered = await holds.browse.enter(() => false, work)
  const opener = (await holds.browse.snapshot())?.elements.find(e => e.name === '取引先を探す')
  const beside = opener ? await holds.browse.act({ do: 'click', ref: opener.ref }, signal) : null
  await wait(500)
  out.beside = { entered, told: beside?.appStopped, windows: windows() }
  await holds.browse.leave()
  holds.close()
  clearInterval(looking)
  out.front = await front(work)
  writeResult({ ...out, got, secondSeen, firstSeen })
  app.exit(0)
}).catch(error => { writeResult({ error: error instanceof Error ? error.stack : String(error) }); app.exit(1) })
