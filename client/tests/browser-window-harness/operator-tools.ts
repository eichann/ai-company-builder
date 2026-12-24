// The Electron side of tests/browser-operator-tools-electron.test.ts: the app's real browser window and its operator tools
// (scrolling, looking for words, waiting for words, what cannot be used now) against a fictional local HTTPS site that
// counts what reaches it. Writes `<BROWSER_TEST_DIR>/result.json`.
import { app } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { createBrowserWindowShell } from '../../electron/browser-window'
import { browserPartition } from '../../electron/features/browser/controller'
import type { BrowserBrowseAction } from '../../shared/browser-browse'
import type { BrowserWorkHooks } from '../../shared/browser-frame-writes'

const dir = process.env.BROWSER_TEST_DIR!
const port = Number(process.env.BROWSER_TEST_PORT)
app.commandLine.appendSwitch('host-rules', `MAP op.test 127.0.0.1:${port}`)
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.setPath('userData', path.join(dir, 'userData'))
// Only this harness trusts its own certificate, for the test host only.
const certificate = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem')))
const fingerprint = `sha256/${crypto.createHash('sha256').update(certificate.raw).digest('base64')}`
app.on('session-created', s => s.setCertificateVerifyProc((r, cb) => cb(r.hostname === 'op.test' && r.certificate.fingerprint === fingerprint ? 0 : -3)))
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
let running = ''
const writeResult = (value: unknown) => {
  fs.writeFileSync(path.join(dir, 'result.tmp'), JSON.stringify(value))
  fs.renameSync(path.join(dir, 'result.tmp'), path.join(dir, 'result.json'))
}
setTimeout(() => { writeResult({ error: `the harness timed out at ${running}` }); app.exit(1) }, 280_000)

const page = (body: string, script = '') => `<!doctype html><meta charset="utf-8"><title>p</title><body>${body}<script>${script}</script>`
const FILLER = 'この条の運用で分からないことがあるときは、担当の係に確かめてから進める。'.repeat(8)
const PAGES: Record<string, string> = {
  // About 60,000 characters beside a menu that stays on the screen (first in the page, always in view).
  '/long': page(`<nav style="position:fixed;left:0;top:0;width:120px">いつも見える目次</nav><main style="margin-left:140px;width:500px">${
    Array.from({ length: 200 }, (_, i) => `<h3>第${i + 1}条</h3><p>${i + 1 === 170 ? '測定器は<b>６日前</b>までに届け出る。' : ''}${FILLER}</p>`).join('')}<p>測定器の一覧は別に定める。</p></main>`),
  // The same length in one piece of text, inside a pane of its own.
  // Before it, choices and a text whose words are part of the page's text but not of what is read on the screen.
  '/one': page(`<select>${Array.from({ length: 900 }, (_, i) => `<option>見本の取引先の名前がここに長く入ります 見本の取引先の名前 ${i + 1}</option>`).join('')}</select><pre id="one" style="height:300px;overflow:auto">${Array.from({ length: 2000 }, (_, i) => `${i + 1}行目 見本の記録がここに続きます。${i + 1 === 1500 ? '探している値は 4821 です。' : ''}`).join('\n')}</pre>`),
  // A pane whose rows load as it is scrolled, beside one of its own; the page itself does not scroll.
  '/panes': page('<div style="display:flex;gap:20px"><div id="feed" style="height:300px;width:300px;overflow:auto"></div><div id="side" style="height:300px;width:200px;overflow:auto"><button>横の枠のボタン</button><div style="height:900px"></div></div></div>', `
    const feed = document.getElementById('feed'); let n = 0
    const more = () => { for (let i = 0; i < 20 && n < 60; i++) { const p = document.createElement('p'); p.textContent = '行 ' + (++n); feed.append(p) } }
    feed.addEventListener('scroll', () => { if (feed.scrollTop + feed.clientHeight > feed.scrollHeight - 40) setTimeout(more, 30) }); more()`),
  '/off': page('<button id="off" disabled>送る</button><button>使える</button><select disabled aria-label="種類"><option>甲</option><option>乙</option></select><fieldset disabled><input aria-label="件名" name="t"></fieldset><button>送る</button>', `
    window.done = []; for (const t of ['click', 'input', 'change']) document.addEventListener(t, e => done.push(t + ' ' + e.target.tagName), true)`),
  '/later': page('<p id="s">集計しています</p>', `setTimeout(() => { document.getElementById('s').innerHTML = '集計が<b>終わり</b>ました' }, 2500)`),
  // A scroll that writes; a confirm whose OK leads to a plain address a while later.
  '/writes': page('<div style="height:3000px"><button id="del">削除する</button></div>', `
    let once = false; addEventListener('scroll', () => { if (!once) { once = true; fetch('/seen', { method: 'POST', body: '{}' }) } })
    document.getElementById('del').onclick = () => { if (confirm('削除しますか？')) setTimeout(() => fetch('/delete?id=1'), 2500) }`),
}
const reached: string[] = []

async function main() {
  const server = https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }, (req, res) => {
    const at = req.url ?? '/'
    const html = PAGES[at]
    if (!html && at !== '/' && at !== '/favicon.ico') reached.push(`${req.method} ${at}`)
    res.setHeader('content-type', 'text/html; charset=utf-8')
    res.end(html ?? page('home'))
  })
  await new Promise<void>(r => server.listen(port, '127.0.0.1', r))
  const shell = createBrowserWindowShell({ show: false, log: { warn: () => {} } })
  let opened = 0
  const open = async (at: string, work?: BrowserWorkHooks) => {
    running = at
    const win = shell.open({ partition: browserPartition(`w${opened++}`, 'company-1', 'op.test'), site: { host: 'op.test', level: 'write', assetHosts: [] }, onClosed: () => {} })
    await win.whenLoaded?.(new AbortController().signal)
    await win.webContents.loadURL(`https://op.test${at}`)
    if (!await win.browse.enter(() => false, work)) throw new Error(`not entered at ${at}`)
    const js = (code: string) => win.webContents.mainFrame.executeJavaScript(code) as Promise<unknown>
    const look = async () => { const s = await win.browse.snapshot(); if (!s) throw new Error(`no snapshot at ${at}`); return s }
    const act = (a: BrowserBrowseAction, signal = new AbortController().signal) => win.browse.act(a, signal)
    const close = async () => { await win.browse.leave(); win.close() }
    return { js, look, act, close }
  }
  const out: Record<string, unknown> = {}

  {
    const o = await open('/long')
    const about = async () => { const s = await o.look(); return { length: s.text.length, truncated: s.truncated, before: s.textBefore ?? 0, after: s.textAfter ?? 0, first: s.text.includes('第1条'), answer: s.text.includes('６日前'), last: s.text.includes('別に定める') } }
    out.top = await about()
    out.unknown = await o.act({ do: 'scroll', text: 'どこにもない言葉' })
    // Half width against the page's full width, across the page's bold and plain words.
    out.found = await o.act({ do: 'scroll', text: '測定器は 6日前まで' })
    out.foundOnScreen = await o.js(`(() => { const r = document.querySelector('b').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight })()`)
    out.atAnswer = await about()
    out.places = [await o.act({ do: 'scroll', text: '測定器' }), await o.act({ do: 'scroll', text: '測定器' }), await o.act({ do: 'scroll', text: '測定器' })]
    out.upAgain = await o.act({ do: 'scroll', to: 'up' })
    await o.js('scrollTo(0, 0)')
    const y = async () => Number(await o.js('Math.round(scrollY / innerHeight * 100)'))
    out.upAtTop = await o.act({ do: 'scroll', to: 'up' })
    out.down = [await o.act({ do: 'scroll', to: 'down' }), await y()]
    await o.close()
  }
  {
    const o = await open('/one')
    const top = await o.look()
    const went = await o.act({ do: 'scroll', text: '探している値' })
    const s = await o.look()
    out.one = { before: top.text.includes('4821'), went, after: s.text.includes('4821'), left: (s.textBefore ?? 0) > 0, onScreen: await o.js(`(() => { const e = document.getElementById('one'), t = e.firstChild, r = document.createRange(), i = t.nodeValue.indexOf('4821'); r.setStart(t, i); r.setEnd(t, i + 4); const b = r.getBoundingClientRect(), p = e.getBoundingClientRect(); return b.top >= p.top && b.bottom <= p.bottom })()`) }
    await o.close()
  }
  {
    const o = await open('/panes')
    const tops = () => o.js(`[document.getElementById('feed').scrollTop > 0, document.getElementById('side').scrollTop > 0]`)
    const side = (await o.look()).elements.find(e => e.name === '横の枠のボタン')!
    out.sideByRef = [await o.act({ do: 'scroll', to: 'down', ref: side.ref }), await tops()]
    await o.js(`document.getElementById('side').scrollTop = 0`)
    await o.look()
    const went = []
    for (let i = 0; i < 20; i++) {
      const r = await o.act({ do: 'scroll', to: 'down', x: 60, y: 100 })
      await wait(60)
      went.push(r.scrolled?.result)
      if (r.scrolled?.result === 'already-at-end') break
    }
    out.feed = { went, last: (await o.look()).text.includes('行 60'), tops: await tops() }
    await o.js(`document.getElementById('feed').scrollTop = 0; [...document.querySelectorAll('#feed p')].slice(20).forEach(p => p.remove()); n = 20; 0`)
    await o.look()
    out.sought = [await o.act({ do: 'scroll', text: '行 55' }), await o.act({ do: 'scroll', text: '行 999' })]
    await o.close()
  }
  {
    const o = await open('/off')
    const s = await o.look()
    out.off = s.elements.map(e => `${e.role} ${e.name}${e.disabled ? ' off' : ''}`)
    const ref = (name: string) => s.elements.find(e => e.name === name && e.disabled)!.ref
    out.offActs = [await o.act({ do: 'click', ref: ref('送る') }), await o.act({ do: 'select', ref: ref('種類'), option: '乙' }), await o.act({ do: 'type', ref: ref('件名'), text: 'あ' })].map(r => r.why ?? r.outcome)
    out.offTouched = await o.js('done')
    // The one of the same name that can be used is still told apart from the one that cannot.
    out.onAct = (await o.act({ do: 'click', ref: s.elements.find(e => e.name === '送る' && !e.disabled)!.ref })).outcome
    await o.close()
  }
  {
    const o = await open('/later')
    await o.look()
    const cut = new AbortController()
    setTimeout(() => cut.abort(), 300)
    const at = Date.now()
    out.waitCut = [(await o.act({ do: 'wait', text: '出てこない言葉' }, cut.signal)).outcome, Date.now() - at < 5000]
    out.waited = (await o.act({ do: 'wait', text: '集計が終わりました' })).outcome
    out.waitedText = (await o.look()).text.includes('終わりました')
    await o.close()
  }
  {
    const held: string[] = []
    const o = await open('/writes', { holdWrite: async w => { held.push(`${w.method} ${new URL(w.url).pathname}`); return { kind: 'fail' } }, neverRead: () => false, confirmed: () => {} })
    const del = (await o.look()).elements.find(e => e.name === '削除する')!
    out.pressed = (await o.act({ do: 'click', ref: del.ref })).dialogs?.map(d => d.answered)
    await o.look()
    out.scrolledAfterOk = (await o.act({ do: 'scroll', to: 'down' })).outcome
    await wait(3500)
    out.held = held
    await o.close()
  }
  out.reached = reached
  writeResult(out)
  server.close()
  server.closeAllConnections()
}
app.on('window-all-closed', () => {})
void app.whenReady().then(main).then(() => app.exit(0), e => { writeResult({ error: e instanceof Error ? e.stack : String(e) }); app.exit(1) })
