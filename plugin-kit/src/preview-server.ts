/**
 * The screens' preview: the plugin's pages in the frame the app gives them (sandbox `allow-scripts` only,
 * the app's CSP from `pluginFrameCsp`, one MessagePort handed over with the app's hello), answered by the
 * fake bridge over the sample company. Only on 127.0.0.1. Every call is logged and shown beside the frame,
 * so a refused call is seen while the screen is written (and fails `acb-kit test-ui`).
 */
import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { pluginFrameCsp } from './contract'
import { packageFunctions } from './compute-engine'
import { createFakeBridge } from './fake-bridge'
import { createRunPlayer, type RunScript } from './run-player'
import { createConsultChannel, type ConsultChannel } from './demo-consult'
import type { Loaded } from './load'
import { clockScript } from './sample-clock'
import { slotsOf, type Slot } from './slots'

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  json: 'application/json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  woff: 'font/woff', woff2: 'font/woff2',
}

export { slotsOf, type Slot }

/**
 * The narrowest the screen's frame gets in the preview: about the app's tab area on a laptop. A narrower frame
 * (it was ~500 px) made tables overflow in the preview that fit in the app; a wider window gives the frame the rest.
 */
export const FRAME_MIN_WIDTH = 800

const HOST_PAGE = (title: string) => `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><title>${title} — 下見</title>
<style>
body{margin:0;font:14px/1.6 system-ui,sans-serif;display:grid;grid-template-columns:220px minmax(${FRAME_MIN_WIDTH}px,1fr) 260px;height:100vh;color:#222;overflow-x:auto}
nav,aside{overflow:auto;padding:12px;background:#f6f6f4;border-right:1px solid #ddd}aside{border-left:1px solid #ddd;border-right:0}
button.slot{display:block;width:100%;text-align:left;margin:2px 0;padding:6px 8px;border:1px solid transparent;background:none;border-radius:6px;cursor:pointer}
button.slot[aria-current=true]{background:#fff;border-color:#ccc}
iframe{width:100%;height:100%;border:0;background:#fff}
.log div{font:12px/1.4 ui-monospace,monospace;padding:2px 0;border-bottom:1px solid #eee}.ng{color:#b00020}
h2{font-size:13px;margin:12px 0 4px;color:#555}
</style></head><body>
<nav><h2>画面</h2><div id="slots"></div><h2>見ている人</h2><select id="viewer"></select></nav>
<main><iframe id="frame" sandbox="allow-scripts" allow="" referrerpolicy="no-referrer" title="プラグインの画面"></iframe></main>
<aside><h2>時間を進める</h2><div id="now"></div><button id="morning">次の営業日の朝へ</button><form id="until"><input type="date" id="day" required aria-label="進める先の日"><button>この日の朝へ</button></form><p class="ng" id="clock-said" role="status"></p>
<h2>時間がたって出た知らせ</h2><div class="log" id="told"></div><div id="answer-box" hidden><h2>メールに返信が来たことにする</h2><div id="answers"></div></div><div id="begun-box" hidden><h2>ひとりでに始まる手順</h2><div class="log" id="begun"></div></div><h2>橋への呼び出し</h2><div class="log" id="log"></div></aside>
<script src="/__kit/turns.js"></script><script src="/__kit/host.js"></script>
</body></html>`

/** The app's own turn-taking of a screen's calls (`acbTurns`), the same file: what waits or is refused there does here too. */
const turnsJs = () => buildSync({ entryPoints: [fileURLToPath(new URL('../../client/shared/bridge-turns.ts', import.meta.url))], bundle: true, format: 'iife', globalName: 'acbTurns', write: false }).outputFiles[0].text

/** Stands for a value JSON does not carry (`HOST_JS` → `body`). */
const NOT_CARRIED = 'acb-kit:not-carried'

/** The host page's script: hand the frame its one port with the app's hello, forward each message to the fake bridge. */
const HOST_JS = `(() => {
  const frame = document.getElementById('frame')
  let state = null, current = null, port = null, turns = null
  // What JSON would change on the way to the kit is marked, so the app's own reading refuses it here too.
  const carried = v => v === null || ['string', 'boolean'].includes(typeof v) || Number.isFinite(v) || (Array.isArray(v) && Object.keys(v).length === v.length) || Object.prototype.toString.call(v) === '[object Object]'
  const marked = body => JSON.stringify(body, function (k) { return carried(this[k]) ? this[k] : '${NOT_CARRIED}' })
  const post = async (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: marked(body) }).then(r => r.json())
  async function refreshLog() {
    const log = await fetch('/__kit/log').then(r => r.json())
    const el = document.getElementById('log')
    el.replaceChildren(...log.slice(-200).reverse().map(e => { const d = document.createElement('div'); d.className = e.ok ? '' : 'ng'; d.textContent = e.op + (e.ok ? ' ✓' : ' ✗ ' + e.code); return d }))
  }
  function show(slot) {
    current = slot
    if (port) port.close()
    if (turns) turns.close()
    port = null
    for (const b of document.querySelectorAll('button.slot')) b.setAttribute('aria-current', String(b.dataset.id === slot.id))
    frame.src = state.base + slot.entry.replace(/^ui\\//, '')
  }
  frame.addEventListener('load', () => {
    if (!current || !frame.contentWindow) return
    const ch = new MessageChannel()
    port = ch.port1
    if (turns) turns.close()
    const mine = turns = acbTurns.createBridgeTurns()
    port.onmessage = e => {
      const data = e.data
      // The person's press, asked as the call arrives (the app's pressed.ts): pressed now, in the frame they see.
      const pressed = navigator.userActivation?.isActive === true && document.activeElement === frame && frame.isConnected && frame.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      // No arguments, written out: the app reads it as none.
      if (data && typeof data === 'object' && data.args === undefined) delete data.args
      // A value with a loop, or too much: answered as the app answers, never left waiting.
      mine.take(data?.op, async () => {
        const reply = await post('/__kit/bridge', { data, pressed }).catch(() => ({ id: data?.id, ok: false, error: { code: 'BAD_REQUEST', message: 'args must be JSON' } }))
        if (reply) ch.port1.postMessage(reply)
        refreshLog()
        fetch('/__kit/time').then(r => r.json()).then(t => { time = t; showBegun(t) })
      }, () => { ch.port1.postMessage({ id: data?.id, ...acbTurns.BRIDGE_BUSY }); post('/__kit/busy', { op: String(data?.op) }).then(refreshLog) })
    }
    frame.contentWindow.postMessage(current.hello, '*', [ch.port2])
  })
  // The practice company's time: what is told on the way, then the screen again, at that time.
  let time = null
  function showBegun({ begun: list, answerable }) {
    document.getElementById('answer-box').hidden = answerable.length === 0
    document.getElementById('answers').replaceChildren(...answerable.map(a => { const b = document.createElement('button'); b.type = 'button'; b.textContent = '「' + a.title + '」に返信が来た'; b.onclick = async () => showBegun(await post('/__kit/answer', { step: a.step, recordId: a.recordId })); return b }))
    document.getElementById('begun-box').hidden = list.length === 0
    document.getElementById('begun').replaceChildren(...list.slice().reverse().map(b => { const d = document.createElement('div'); d.textContent = b.name + 'の AI が「' + b.label + '」を始めます：「' + b.title + (b.count === undefined ? '」のメールに返信が届きました' : '」の' + b.count + '件が全部済みました'); return d }))
  }
  function showTime(t) {
    time = t
    document.getElementById('now').textContent = t.now.replace('T', ' ')
    document.getElementById('clock-said').textContent = t.refused || ''
    showBegun(t)
    document.getElementById('told').replaceChildren(...(t.told.length ? t.told.slice().reverse() : [null]).map(n => { const d = document.createElement('div'); d.textContent = n ? n.at.replace('T', ' ') + ' ' + n.name + 'へ：' + n.text : 'まだありません'; return d }))
  }
  async function advance(to) { const t = await post('/__kit/time', { to }); showTime(t); if (!t.refused && current) show(current) }
  document.getElementById('morning').onclick = () => { if (time) void advance(time.nextMorning) }
  document.getElementById('until').onsubmit = e => { e.preventDefault(); void advance(document.getElementById('day').value + 'T09:00') }
  fetch('/__kit/time').then(r => r.json()).then(showTime)
  fetch('/__kit/state').then(r => r.json()).then(s => {
    state = s
    const list = document.getElementById('slots')
    for (const slot of s.slots) { const b = document.createElement('button'); b.className = 'slot'; b.dataset.id = slot.id; b.textContent = slot.label; b.onclick = () => show(slot); list.append(b) }
    const sel = document.getElementById('viewer')
    for (const p of s.people) { const o = document.createElement('option'); o.value = p.id; o.textContent = p.name; o.selected = p.id === s.viewer; sel.append(o) }
    sel.onchange = async () => { await post('/__kit/viewer', { userId: sel.value }); if (current) show(current) }
    const wanted = new URLSearchParams(location.search).get('slot')
    const first = s.slots.find(x => x.id === wanted) || s.slots[0]
    if (first) show(first)
  })
})()`

export interface PreviewServer {
  server: Server; url: string; close(): Promise<void>; bridge: ReturnType<typeof createFakeBridge>; slots: Slot[]
  /** ACB's consultation beside the screen, as the screen meets it (a screen test puts the consult AI's marks here). */
  consult: ConsultChannel
  /** The practice company itself (a screen test makes what a step's AI would have written). */
  world: Loaded['world']
}

/** `stillAt`: the screens' clock stands at that day's morning (pictures). */
export async function startPreviewServer(loaded: Loaded, opts: { port?: number; runs?: RunScript[]; stillAt?: string } = {}): Promise<PreviewServer> {
  const { manifest } = loaded.world
  const world = loaded.world
  // The demo script's AI runs, played to the screen as in the demo (no sheet here: a run that waits to send stays waiting).
  const runs = opts.runs && opts.runs.length > 0 ? createRunPlayer(opts.runs, {
    now: () => Date.now(),
    act: async (recordId, act, by) => {
      const member = world.memberOf(by)
      const got = member && world.get(member, recordId)
      if (!member || !got || !got.ok) return `記録「${recordId}」がありません`
      const r = await world.act(member, { kind: 'ai' }, recordId, act.action, { expectedVersion: got.value.record.version, ...(act.args ? { args: act.args } : {}), ...(act.note ? { note: act.note } : {}) })
      return r.ok ? null : String(r.body.error)
    },
  }) : undefined
  // ACB's consult as the screen meets it (what it shows, the consult AI's tool results): nothing is asked in the preview.
  const consult = createConsultChannel({ now: () => Date.now() })
  const bridge = createFakeBridge(loaded.world, { runFunction: packageFunctions(loaded.check.pkg.functions), pages: loaded.check.pkg.pages, consult, outsideLabel: loaded.outsideLabel, sha256: text => createHash('sha256').update(text, 'utf8').digest('hex'), ...(runs ? { runs } : {}) })
  const slots = slotsOf(loaded)
  const files = new Map(loaded.check.pkg.files.filter(f => f.path.startsWith('ui/')).map(f => [f.path, f.bytes]))
  /** The sample's 「きょう」, before a screen's own scripts: a file under its folder, the only place its policy lets a script be. */
  let today = opts.stillAt ?? loaded.data.today
  const CLOCK = 'ui/__acb-kit-today.js'
  if (today) files.set(CLOCK, Buffer.from(clockScript(today, opts.stillAt !== undefined)))
  const withClock = (html: string) => {
    const tag = `<script src="${prefix}${CLOCK.slice('ui/'.length)}"></script>`
    // First in the page, after its doctype (before it, the browser would lay the screen out by its old rules).
    return html.replace(/<head(?:\s[^>]*)?>|^\s*<!doctype[^>]*>(?![\s\S]*<head[\s>])|^(?![\s\S]*<(?:head|!doctype)[\s>])/i, h => h + tag)
  }
  const prefix = `/__plugin/${manifest.id}/${manifest.version}/ui/`
  let origin = ''

  const body = async (req: IncomingMessage): Promise<unknown> => {
    let text = ''
    for await (const chunk of req) { text += chunk; if (text.length > 200_000) throw new Error('too large') }
    return JSON.parse(text || 'null', (_, v: unknown) => (v === NOT_CARRIED ? NaN : v))
  }
  const json = (res: ServerResponse, value: unknown, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(value))
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', origin || 'http://127.0.0.1')
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        return res.end(HOST_PAGE(manifest.label))
      }
      if (req.method === 'GET' && url.pathname === '/__kit/host.js') {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
        return res.end(HOST_JS)
      }
      if (req.method === 'GET' && url.pathname === '/__kit/turns.js') {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
        return res.end(turnsJs())
      }
      if (req.method === 'POST' && url.pathname === '/__kit/busy') {
        const b = (await body(req)) as { op?: unknown } | null
        bridge.log.push({ at: new Date().toISOString(), op: String(b?.op).slice(0, 64), ok: false, code: 'BUSY' })
        return json(res, null)
      }
      if (req.method === 'GET' && url.pathname === '/__kit/state') {
        return json(res, { base: `${origin}${prefix}`, slots, viewer: bridge.viewer, people: loaded.data.people.map(p => ({ id: p.id, name: p.name })) })
      }
      if (req.method === 'GET' && url.pathname === '/__kit/document') {
        res.writeHead(bridge.madePage === null ? 404 : 200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:" })
        return res.end(bridge.madePage ?? '<p>まだ作っていません。画面で資料を作るボタンを押してから、読み込み直してください。</p>')
      }
      if (url.pathname === '/__kit/time') {
        const to = req.method === 'POST' ? ((await body(req)) as { to?: unknown } | null)?.to : undefined
        const refused = req.method === 'POST' ? world.advanceTo(String(to)) : null
        if (req.method === 'POST' && refused === null) {
          today = world.time().now
          files.set(CLOCK, Buffer.from(clockScript(today, opts.stillAt !== undefined)))
        }
        return json(res, { ...world.time(), told: world.told(), begun: world.begun(), answerable: world.answerable(), refused })
      }
      if (req.method === 'POST' && url.pathname === '/__kit/answer') {
        const b = (await body(req)) as { step?: unknown; recordId?: unknown } | null
        world.answerCame(String(b?.step), String(b?.recordId))
        return json(res, { begun: world.begun(), answerable: world.answerable() })
      }
      if (req.method === 'GET' && url.pathname === '/__kit/log') return json(res, bridge.log)
      if (req.method === 'POST' && url.pathname === '/__kit/bridge') {
        const b = (await body(req)) as { data?: unknown; pressed?: unknown } | null
        return json(res, await bridge.onFrameMessage(b?.data, b?.pressed === true))
      }
      if (req.method === 'POST' && url.pathname === '/__kit/viewer') {
        const b = (await body(req)) as { userId?: unknown } | null
        if (typeof b?.userId === 'string') bridge.viewAs(b.userId)
        return json(res, { viewer: bridge.viewer })
      }
      if (req.method === 'GET' && url.pathname.startsWith(prefix)) {
        const path = `ui/${decodeURIComponent(url.pathname.slice(prefix.length))}`
        const bytes = files.get(path)
        if (!bytes) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('not in the package') }
        const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
        res.writeHead(200, {
          'content-type': TYPES[ext] ?? 'application/octet-stream',
          // The app's frame rules (client/shared/plugin-bridge.ts): only the package's own files, nothing outside.
          'content-security-policy': pluginFrameCsp(`${origin}${prefix}`),
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          'cache-control': 'no-store',
        })
        return res.end(today && ext === 'html' ? withClock(Buffer.from(bytes).toString('utf8')) : Buffer.from(bytes))
      }
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('not found')
    } catch {
      if (!res.headersSent) res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('bad request')
    }
  })
  await new Promise<void>(resolve => server.listen(opts.port ?? 0, '127.0.0.1', resolve))
  const addr = server.address()
  origin = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
  return {
    server, url: origin, bridge, slots, consult, world,
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) }),
  }
}
