// The Electron side of tests/browser-second-window-electron.test.ts: a fictional site that opens windows of its own, worked
// by the window's own actions with every write held. Writes `<BROWSER_TEST_DIR>/result.json`.
import { app, BrowserWindow, dialog, nativeImage } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { createBrowserWindowShell } from '../../electron/browser-window'
import type { BrowserWorkHooks, HeldPageWrite } from '../../shared/browser-frame-writes'
import { browserPartition } from '../../electron/features/browser/controller'

const dir = process.env.BROWSER_TEST_DIR!
const port = Number(process.env.BROWSER_TEST_PORT)
app.commandLine.appendSwitch('host-rules', `MAP op.test 127.0.0.1:${port}, MAP other.test 127.0.0.1:${port}`)
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.setPath('userData', path.join(dir, 'userData'))
// Only this harness trusts its own certificate, for the test's two hosts only (production code never sets a certificate check).
const certificate = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem')))
const fingerprint = `sha256/${crypto.createHash('sha256').update(certificate.raw).digest('base64')}`
app.on('session-created', s => s.setCertificateVerifyProc((r, cb) => cb(['op.test', 'other.test'].includes(r.hostname) && r.certificate.fingerprint === fingerprint ? 0 : -3)))
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const writeResult = (value: unknown) => {
  const file = path.join(dir, 'result.json')
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value))
  fs.renameSync(`${file}.tmp`, file)
}
setTimeout(() => { writeResult({ error: 'the harness timed out' }); app.exit(1) }, 300_000)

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
<p><button onclick="window.addEventListener('afterprint',()=>{document.title='印刷の後'});print()">印刷する</button> <button onclick="document.title='つなぎ方 '+[window,window.open('','way')].map(w=>typeof w.WebTransport)">つなぎ方を見る</button> <button onclick="document.execCommand('print')">命令で印刷する</button>
<button onclick="const w=window.open('','slip');w.document.write('<h1>控え</h1>');w.print();w.close()">控えを印刷する</button></p>
<p><button onclick="const x=new XMLHttpRequest();x.open('POST','/while-stuck',false);try{x.send('a=1')}catch{}">止まって送る</button> <button onclick="fetch('/moved-on',{method:'POST',body:'a=1',keepalive:true}).catch(()=>{});location='/detail/8'">送って移る</button> <span id="asked"></span></p>
<script>function into(method,to){const f=document.createElement('form');f.method=method;f.action=to;f.target=method==='post'?'into':'read';f.innerHTML='<input name="a" value="1">';document.body.append(f);f.submit()}</script>`)
const PICK = html(`<title>選ぶ</title><p><label>名前 <input id="q" onkeydown="if(event.key==='Enter')find()"></label> <button onclick="find()">さがす</button></p><ul id="list"></ul>
<p><button onclick="fetch('/in-second',{method:'POST',body:'keep=1'}).then(r=>r.text(),()=>'x').then(t=>{document.getElementById('said').textContent='答え '+t})">よく使う先に入れる</button> <span id="said"></span></p>
<p><label>暗証 <input type="password" name="pin"></label> <input type="file" id="file"> <button onclick="document.getElementById('file').click()">ファイルを選ぶ</button> <button onclick="location='https://other.test/moved'">よそへ移る</button> <button onclick="location='/away'">よそへ送られる</button>
<button onclick="const s=new WebSocket('wss://op.test/live');s.onopen=()=>{told.textContent='つながった'};s.onerror=()=>{told.textContent='つながらない'}">つなぐ</button> <button onclick="Notification.requestPermission().then(a=>{told.textContent='許可 '+a})">許可を求める</button>
<button onclick="told.textContent='窓の答え '+confirm('この窓で')">この窓で聞く</button> <button onclick="opener.setTimeout(()=>{opener.document.getElementById('asked').textContent='元の答え '+opener.confirm('元の窓で')},50)">元の窓で聞く</button> <span id="told"></span>
<button onclick="const w=new SharedWorker('/live.js');w.port.onmessage=e=>{told.textContent='裏で '+e.data};w.port.postMessage('shared')">裏でつなぐ</button></p>
<p><button onclick="print()">一覧を印刷する</button> <button onclick="window.open('/pick?deeper')">さらに開く</button> <button onclick="navigator.sendBeacon('/closing-beacon','1');fetch('/closing-keepalive',{method:'POST',body:'1',keepalive:true}).catch(()=>{});window.close()">決めて閉じる</button> <button onclick="fetch('/closing-soon',{method:'POST',body:'keep=1'}).catch(()=>{});setTimeout(()=>window.close(),700)">送って少しで閉じる</button> <button onclick="fetch('https://other.test/a',{method:'POST'}).catch(()=>{})">よそを読む</button> <a href="/file.csv" download>保存する</a></p>
<script>fetch('/on-load',{method:'POST',body:'1'}).catch(()=>{});
function find(){const q=document.getElementById('q').value;document.getElementById('list').innerHTML=['青葉紙業','青空文具','川辺印刷'].filter(n=>n.includes(q)).map(n=>'<li><button onclick="opener.document.getElementById(\\'who\\').value=\\''+n+'\\';window.close()">'+n+'</button></li>').join('')}</script>`)
const got: string[] = []
https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }, (req, res) => {
  got.push(`${req.method} ${req.headers.host === 'op.test' ? '' : req.headers.host}${req.url}`)
  const at = String(req.url)
  if (at.startsWith('/live.js')) { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(`onconnect=c=>{const p=c.ports[0];p.onmessage=e=>{const s=new WebSocket('wss://op.test/live-'+e.data);s.onerror=()=>p.postMessage('つながらない')}}`); return }
  if (at === '/away') { res.writeHead(302, { location: 'https://other.test/sent-on' }); res.end(); return }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(at.startsWith('/pick') ? PICK : at.startsWith('/detail') ? html('<h1>7番</h1><p>届け先 みほん倉庫</p><label>別の欄 <input id="who"></label>') : at === '/order' ? FORM : html('ok'))
}).on('upgrade', (req, socket) => { got.push(`UPGRADE ${req.url}`); socket.destroy() }).listen(port, '127.0.0.1')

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
      await press('つなぎ方を見る')
      await wait(500)
      answer.kinds = [win.webContents.getTitle(), await second()?.webContents.executeJavaScript('typeof WebTransport')]
      second()?.close()
      await wait(500)
      left = 0
      for (const name of ['印刷する', '命令で印刷する', '控えを印刷する', '取引先を探す', '一覧を印刷する']) {
        const did = await press(name)
        await wait(1000)
        prints.push([name, did?.appStopped, did?.dialogs, left])
        if (name === '印刷する') prints.push(win.webContents.getTitle())
      }
      // The person asks for the site while its second window is still empty: that one stays where it is.
      await win.browse.act({ do: 'back' }, signal)
      await press('あとで行き先を決める')
      win.focus()
      await wait(500)
      answer.empty = { behind: second()?.isAlwaysOnTop(), keyboard: BrowserWindow.getFocusedWindow()?.webContents === win.webContents }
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
  const oks: string[] = []
  const work = {
    confirmed: (text: string) => { oks.push(text) },
    detached: (mayHaveGone: boolean) => { detached.push(mayHaveGone) },
    async holdWrite(h: HeldPageWrite) {
      const at = new URL(h.url).pathname
      held.push(`${h.method} ${at}`)
      await wait(answersAfter)
      const headings = await h.page?.headings()
      from[at in from ? `${at} later` : at] = { fields: headings && [...headings].map(([k, v]) => `${k}:${v.heading}${v.secret ? '*' : ''}`), site: h.page?.siteWindow, gone: h.page?.gone(), behind: h.page?.behind(), shows: (await h.page?.snapshot().catch(() => null))?.elements.some(e => e.name === '取引先を探す') }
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
  out.opened = { window: opened.window, windows: windows(), focused: BrowserWindow.getFocusedWindow() !== null, onTop: BrowserWindow.getAllWindows().some(w => w.isAlwaysOnTop()), titles: BrowserWindow.getAllWindows().map(w => w.getTitle()).sort(), login: win.browse.inSiteWindow?.() }
  await until(async () => (await see()).elements.some(e => e.name === '名前'))
  // The picture is of the window shown: its colour, which the page behind it does not have.
  await BrowserWindow.getAllWindows().find(w => w.webContents !== win.webContents)!.webContents.executeJavaScript(`document.documentElement.style.background='rgb(0,0,255)'`)
  const shot = await win.browse.screenshot?.((await win.browse.snapshot())!)
  const pixels = shot ? nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64')).toBitmap() : Buffer.alloc(0)
  let blue = 0
  for (let i = 0; i + 3 < pixels.length; i += 4) if (pixels[i] > 200 && pixels[i + 1] < 60 && pixels[i + 2] < 60) blue++
  out.screen = { drawn: pixels.length > 0, mostlyBlue: blue / (pixels.length / 4) > 0.3 }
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
  // What the first window stops is stopped in it too, and told: where it is afterwards, and what the page made of it.
  const stops: Record<string, unknown> = {}
  const inSecond = () => BrowserWindow.getAllWindows().find(w => w.webContents !== win.webContents)
  for (const name of ['保存する', 'よそを読む', 'よそへ移る', 'よそへ送られる', 'ファイルを選ぶ', 'つなぐ', '裏でつなぐ', '許可を求める', 'この窓で聞く', '元の窓で聞く']) {
    const did = await does('click', name)
    await wait(700)
    const later = await win.browse.act({ do: 'wait', seconds: 0 }, signal)
    const at = inSecond()
    stops[name] = {
      told: [...('appStopped' in did ? did.appStopped ?? [] : []), ...(later.appStopped ?? [])], at: at?.webContents.getURL(), windows: windows(),
      page: at && await at.webContents.executeJavaScript(`document.getElementById('told')?.textContent ?? 'gone'`),
    }
  }
  out.stops = stops
  out.oks = [...oks]
  out.asked = await win.webContents.executeJavaScript(`document.getElementById('asked').textContent`)
  // Its number means nothing on the page shown after it went.
  const staleView = (await win.browse.snapshot())!
  const stale = staleView.elements.find(e => e.name === 'さらに開く')!.ref
  const secondWindow = BrowserWindow.getAllWindows().find(w => w.webContents !== win.webContents)!
  secondWindow.destroy()
  // Nor is the page behind it drawn under the numbers of the one that went.
  out.staleScreen = await win.browse.screenshot?.(staleView)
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
  // It sends, and closes itself a moment later: the card is made once it is gone.
  await does('click', '取引先を探す')
  await until(async () => (await see()).elements.some(e => e.name === '送って少しで閉じる'))
  await does('click', '送って少しで閉じる')
  await until(() => '/closing-soon' in from)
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

  // Two writes whose page cannot be asked any more: it is stuck on the write itself; it went on to another page.
  await win.browse.act({ do: 'go', path: '/order' }, signal)
  await does('click', '止まって送る')
  await until(() => '/while-stuck' in from)
  await win.browse.act({ do: 'go', path: '/order' }, signal)
  answersAfter = 2000
  await does('click', '送って移る')
  await until(() => '/moved-on' in from)
  answersAfter = 0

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
  // A page that sends nothing as it loads: the person's own window of the picker would send as theirs.
  await win.webContents.executeJavaScript(`window.open('/detail/9'); 1`, true)
  await wait(500)
  out.human = windows()
  // The person's own page has them: tried from the page and from the shared program.
  await win.webContents.executeJavaScript(`new WebSocket('wss://op.test/live-person'); new SharedWorker('/live.js?person').port.postMessage('person-shared'); 1`, true)
  await until(() => got.filter(g => g.includes('-person')).length > 1)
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
