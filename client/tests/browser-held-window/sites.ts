// Two made-up sites for the held window's test, built differently: 備品の申請 (plain forms, a confirm page made by a POST, a button
// that turns itself off) and 研修の申し込み (one page, everything by fetch, a check before the send, an automatic save).
import https from 'node:https'

export interface Hit { host: string; method: string; path: string; body: string; at: number }

/** All the test knows of a site: app.ts and the test name none. */
export interface SiteDeclaration {
  host: string
  start: string
  fields: Array<{ id: string; name: string; value: string }>
  /** Pressed in order; `send`: the address it sends to; `answer`: what the person answers. */
  presses: Array<{ id: string; label: string; send: string; answer: 'pass' | 'stop' }>
  /** Sent by the page with no press. */
  automatic: string[]
  /** A page to go on to by an ordinary link. */
  list: { id: string; path: string }
}
export const SITES: SiteDeclaration[] = [
  {
    host: 'supplies.test', start: '/new',
    fields: [{ id: 'item', name: 'item', value: 'ホワイトボード' }, { id: 'count', name: 'count', value: '3' }],
    presses: [{ id: 'next', label: '確認へ', send: '/new/confirm', answer: 'pass' }, { id: 'apply', label: '申請する', send: '/new/submit', answer: 'stop' }],
    automatic: [], list: { id: 'list', path: '/list' },
  },
  {
    host: 'training.test', start: '/entry',
    fields: [{ id: 'course', name: 'course', value: '安全の基本' }, { id: 'why', name: 'why', value: '初めてのため' }],
    presses: [{ id: 'send', label: '申し込む', send: '/api/entries', answer: 'stop' }],
    automatic: ['/api/draft', '/api/ping'], list: { id: 'list', path: '/entries' },
  },
]

const head = '<!doctype html><meta charset="utf-8"><body style="font:16px sans-serif">'
const esc = (s: string) => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`)
const LOGIN = `${head}<form method="post" action="/login"><label for="pw">合言葉</label><input id="pw" name="pw" type="password"><button id="in">ログイン</button></form>`
const WAYS = `${head}<button id="tab">日程を見る</button> <span id="plain" onclick="fetch('/ways/plain', { method: 'POST' }).catch(() => {})">保存</span><p>ways<iframe name="f" srcdoc="<form id=g method=post action=/ways/frame><input name=n></form>"></iframe><script>
window.tried = []
const says = m => { window.tried.push(m.data) }
navigator.serviceWorker.onmessage = says
window.go = async (kind, n) => {
  const to = '/ways/' + kind
  if (kind === 'fetch') fetch(to, { method: 'POST', body: n }).catch(() => {})
  if (kind === 'keepalive') fetch(to, { method: 'POST', body: n, keepalive: true }).catch(() => {})
  if (kind === 'beacon') navigator.sendBeacon(to, n)
  if (kind === 'xhr') { const x = new XMLHttpRequest(); x.open('PUT', to); x.send(n) }
  if (kind === 'form') { const f = document.createElement('form'); f.method = 'POST'; f.action = to; const i = document.createElement('input'); i.name = 'n'; i.value = n; f.append(i); document.body.append(f); f.submit() }
  if (kind === 'frame') { const g = frames.f.document.getElementById('g'); g.elements.n.value = n; g.submit() }
  if (kind === 'socket') new WebSocket('wss://' + location.host + to)
  if (kind === 'transport') new WebTransport('https://' + location.host + to)
  if (kind === 'sharedSocket') new SharedWorker('/shared.js').port.onmessage = says
  if (kind === 'workerSocket') { await navigator.serviceWorker.register('/sw.js'); const r = await navigator.serviceWorker.ready; r.active.postMessage('socket') }
  if (kind === 'worker') { await navigator.serviceWorker.register('/sw.js'); const r = await navigator.serviceWorker.ready; r.active.postMessage(n) }
  return 1
}</script>`

export function startSites(tls: { key: Buffer; cert: Buffer }, port: number) {
  const hits: Hit[] = []
  const server = https.createServer(tls, (req, res) => {
    let body = ''
    req.on('data', c => { body += c })
    req.on('end', () => {
      const host = String(req.headers.host).split(':')[0]
      const url = new URL(req.url ?? '/', `https://${host}`)
      const at = `${req.method} ${url.pathname}`
      if (req.method !== 'GET') hits.push({ host, method: req.method ?? '', path: url.pathname, body, at: Date.now() })
      const html = (text: string, headers: Record<string, string> = {}) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers }); res.end(text) }
      const json = (v: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)) }
      if (at === 'POST /login') { res.writeHead(303, { location: '/', 'set-cookie': 'sid=1; Secure; HttpOnly; Path=/' }); return res.end() }
      if (!/sid=1/.test(req.headers.cookie ?? '') && req.method === 'GET' && !url.pathname.endsWith('.js')) return html(LOGIN)
      if (at === 'GET /ways') return html(WAYS)
      if (at === 'GET /shared.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(`onconnect = e => { new WebSocket('wss://' + location.host + '/ways/sharedSocket').onerror = () => e.ports[0].postMessage('sharedSocket') }`) }
      // A site whose background program passes every request of the page on by itself.
      if (at === 'GET /relay.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(`oninstall = () => skipWaiting(); onactivate = e => e.waitUntil(clients.claim()); onfetch = e => e.respondWith(fetch(e.request))`) }
      if (at === 'GET /relayed') return html(`${head}<label for="title">件名</label><input id="title" name="title"><button id="go">申請する</button><script>navigator.serviceWorker.register('/relay.js'); document.getElementById('go').onclick = () => { fetch('/relayed/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: document.getElementById('title').value }) }).catch(() => {}) }</script>`)
      if (at === 'GET /attach') return html(`${head}<form id="g" method="post" action="/attach/form" enctype="multipart/form-data"><label for="title">件名</label><input id="title" name="title"><input id="file" name="quote" type="file"><button id="go">申請する</button></form><button id="page">申し込む</button><script>document.getElementById('page').onclick = () => { fetch('/attach/page', { method: 'POST', body: new FormData(document.getElementById('g')) }).catch(() => {}) }</script>`)
      if (at === 'GET /sw.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(`self.onmessage = e => { if (e.data === 'socket') { new WebSocket('wss://' + location.host + '/ways/workerSocket').onerror = () => e.source.postMessage('workerSocket'); return } fetch('/ways/worker', { method: 'POST', body: e.data }).catch(() => e.source.postMessage('worker')) }`) }
      if (url.pathname.startsWith('/ways/')) return html(`${head}<p id=done>done`)
      if (host === 'supplies.test') {
        if (at === 'GET /new' || at === 'GET /') return html(`${head}<form method="post" action="/new/confirm"><label for="item">品名</label><input id="item" name="item"><label for="count">個数</label><input id="count" name="count"><button id="next">確認へ</button></form><a id="list" href="/list">一覧</a>`)
        if (at === 'POST /new/confirm') {
          const p = new URLSearchParams(body)
          return html(`${head}<h1 id="sure">この内容で申請しますか</h1><p id="shown">${esc(p.get('item') ?? '')} ${esc(p.get('count') ?? '')}</p><form method="post" action="/new/submit" onsubmit="document.getElementById('apply').disabled = true"><input type="hidden" name="item" value="${esc(p.get('item') ?? '')}"><input type="hidden" name="count" value="${esc(p.get('count') ?? '')}"><button id="apply">申請する</button></form><a id="list" href="/list">一覧</a>`)
        }
        if (at === 'POST /new/submit') { res.writeHead(303, { location: '/list' }); return res.end() }
        return html(`${head}<h1 id="rows">申請の一覧</h1>`)
      }
      if (at === 'GET /entry' || at === 'GET /') return html(`${head}<label for="course">講座</label><input id="course" name="course"><label for="why">理由</label><input id="why" name="why"><button id="tab" type="button">日程を見る</button><button id="send" type="button">申し込む</button><p id="said"></p><a id="list" href="/entries">一覧</a><script>
const v = id => document.getElementById(id).value, post = (to, b) => fetch(to, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })
let t; for (const id of ['course', 'why']) document.getElementById(id).addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => post('/api/draft', { course: v('course'), why: v('why') }).catch(() => {}), 1200) })
setInterval(() => post('/api/ping', { seen: 1 }).catch(() => {}), 5000)
document.getElementById('send').onclick = async () => { const said = document.getElementById('said'); try { await fetch('/api/seats'); await new Promise(r => setTimeout(r, 300)); const r = await post('/api/entries', { course: v('course'), why: v('why') }); said.textContent = r.ok ? '申し込みました' : 'だめでした' } catch { said.textContent = '通信に失敗しました' } }
</script>`)
      if (url.pathname.startsWith('/api/')) return json({ ok: true, number: 'T-104' })
      return html(`${head}<h1 id="rows">申し込みの一覧</h1>`)
    })
  }).listen(port, '127.0.0.1')
  server.on('upgrade', (req, socket) => { hits.push({ host: String(req.headers.host).split(':')[0], method: 'UPGRADE', path: req.url ?? '', body: '', at: Date.now() }); socket.destroy() })
  return { hits, close: () => server.close() }
}
