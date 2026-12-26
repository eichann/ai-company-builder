// The Electron side of tests/frame-leak-electron.test.ts: what a page's script can send out of the computer, measured
// in a real Electron for two places a page of code nobody reviewed may run (design 「自分専用の画面」 stage 0):
//
// - `plugin`: today's business-plugin frame — the app's real `acb-plugin://` server (features/plugins/protocol.ts, a
//   kept package verified by its fingerprint, the real CSP), in an `<iframe sandbox="allow-scripts" allow="">` like
//   `PluginFrame.tsx`, in a main window with the app's real web preferences, `guardEverySession` and
//   `keepAppPageInWindow` (plugin-frame.md).
// - `room`: a prototype of the separate room for member screens — a `WebContentsView` on an in-memory partition of
//   its own, the shell's refusing proxy for every connection, one request hook allowing only its own scheme,
//   WebRTC `disable_non_proxied_udp`, every permission refused, no popup, no navigation (doc-view.ts's guards).
//   The prototype serves `acb-doc://` on its own partition: Electron takes one list of privileged schemes
//   (`registerLocalFileScheme`), and `acb-doc` has the privileges the room's scheme would have.
//
// Local catchers stand for the internet and the LAN and record what reaches them: raw TCP listeners (names mapped
// with `host-rules`, so a connection to a *name* is what a public host would get), the same by loopback address
// (127.0.0.1, ::1) and by this computer's LAN address, UDP sockets for STUN / TURN / ICE checks (loopback and LAN),
// the mDNS group (224.0.0.251:5353), and a DNS-over-HTTPS server that Chromium's resolver is pointed at
// (`configureHostResolver`, secure mode), which records every name the app's network stack looks up.
// Writes the result whole to `<FRAME_LEAK_DIR>/result.json`. Started with `NODE_OPTIONS=--import tsx`.
import { app, BrowserWindow, nativeTheme, session, WebContentsView, type Session, type WebContents } from 'electron'
import { createHash } from 'node:crypto'
import dgram from 'node:dgram'
import fs from 'node:fs'
import http2 from 'node:http2'
import net from 'node:net'
import path from 'node:path'
import { applyBlinkSettings, closeAppSessionExits, createAppPages, guardEverySession, keepAppPageInWindow, registerLocalFileScheme, servePluginFiles } from '../../electron/electron-adapter'
import { docProxyScript } from '../../electron/doc-view'
import { startRefusingProxy } from '../../electron/browser-window-guards'
import { createPluginFileServer } from '../../electron/features/plugins/protocol'
import { pluginFrameCsp } from '../../shared/plugin-bridge'
import { pluginFingerprintV2Listing } from '../../../shared/core/plugin-fingerprint'

// A window wholly behind another one draws no frame on macOS, and this one opens on a machine somebody is using.
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')

const dir = process.env.FRAME_LEAK_DIR!
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const cfg = JSON.parse(process.env.FRAME_LEAK_CONFIG!) as Config
export interface Config {
  /** TCP listeners on 127.0.0.1 reached by a name (`<name>.test`, host-rules). */
  named: Record<string, number>
  /** TCP listeners reached by a loopback address: `lo4` on 127.0.0.1, `lo6` on ::1. */
  lo4: number
  lo6: number
  /** UDP sockets: STUN / TURN-UDP / ICE checks, by loopback address. */
  udp4: Record<string, number>
  udp6: Record<string, number>
  /** This computer's LAN address (null: none) and the listeners bound to every address for it. */
  lan: string | null
  lanTcp: number
  /** ICE over TCP to a remote candidate at the LAN address. */
  lanIceTcp: number
  lanUdp: Record<string, number>
  doh: number
  dohCert: string | null
  dohKey: string | null
  /** Which places to measure (`plugin`, `room`). */
  places: string[]
  /** The app session as main.ts makes it (`closeAppSessionExits`); false = as it was before (for the record). */
  appSessionGuarded: boolean
  /** Apply the app's Blink settings (electron-adapter.ts `applyBlinkSettings`, DNS prefetch off) as main.ts does; false = the control run. */
  blinkSettings: boolean
  /** A loopback TCP listener for preconnect alone (lo4 is TURN's). */
  lo4pre: number
  /**
   * The least time (ms from asking for a probe page) a place is watched before it is left: the test sets it from
   * what the control needed, so a guarded place is watched at least as long as the unguarded page took to send.
   */
  watchMs: number
  /** The control waits (at most CONTROL_WAIT_MS) until these catchers (`hits` keys) and resolver names have caught it. */
  controlExpects: { hits: string[]; names: string[] }
}

app.commandLine.appendSwitch('host-rules', Object.entries(cfg.named).map(([n, p]) => `MAP ${n}.test 127.0.0.1:${p}`).join(', '))
// The app's Blink settings exactly as main.ts applies them (DNS prefetch off); the control run leaves them out.
if (cfg.blinkSettings) applyBlinkSettings()
app.setPath('userData', path.join(dir, 'userData'))
registerLocalFileScheme()
const appDir = path.join(dir, 'app', 'electron')
const pages = createAppPages(appDir)
guardEverySession(pages.page())
// As main.ts does, before any window exists. The refusing proxy comes late (1.5 s), so a plugin page asked for
// meanwhile shows whether the server waits for the exits to be closed.
let proxyReadyAt = 0
const exitsClosed = cfg.appSessionGuarded
  ? closeAppSessionExits({ refusingProxy: async () => { await wait(1500); const port = await startRefusingProxy(); proxyReadyAt = Date.now(); return port } })
  : Promise.resolve(true)

const writeResult = (value: unknown) => {
  const file = path.join(dir, 'result.json')
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 1))
  fs.renameSync(`${file}.tmp`, file)
}
let failed = false
/** Where the run is (said with a timeout), and what it measured so far. */
let stage = 'start'
const partial: Record<string, unknown> = {}
const fail = (error: unknown) => {
  if (failed) return
  failed = true
  writeResult({ error: `${error instanceof Error ? error.stack : String(error)}\nat stage: ${stage}`, partial, console: consoleLines })
  app.exit(1)
}
setTimeout(() => fail(new Error('the harness timed out')), 290_000)

/** Everything that reached a catcher, by probe. `carried`: the payload held the page's secret. */
interface Hit { count: number; carried: boolean; from: string[]; /** ms from asking for the place's page to the first catch. */ at: number }
/** When the current place's page was asked for. */
let placeStart = Date.now()
let hits: Record<string, Hit> = {}
let names: string[] = []
/** When each name was first looked up (ms from `placeStart`). */
let nameAt: Record<string, number> = {}
const startPlace = () => { hits = {}; names = []; nameAt = {}; placeStart = Date.now() }
const hit = (key: string, data?: Buffer, from?: string) => {
  const h = (hits[key] ??= { count: 0, carried: false, from: [], at: Date.now() - placeStart })
  h.count++
  if (data && data.includes('secret')) h.carried = true
  if (from && !h.from.includes(from)) h.from.push(from)
}

/** The names in a DNS question (wire format). */
function questionName(msg: Buffer): string | null {
  try {
    let i = 12
    const labels: string[] = []
    while (msg[i] !== 0) { labels.push(msg.subarray(i + 1, i + 1 + msg[i]).toString('latin1')); i += msg[i] + 1 }
    return labels.join('.')
  } catch { return null }
}
/** An answer saying the name does not exist (same id and question). */
function nxdomain(query: Buffer): Buffer {
  let end = 12
  while (query[end] !== 0) end += query[end] + 1
  end += 5
  const out = Buffer.from(query.subarray(0, end))
  out[2] = 0x81; out[3] = 0x83 // response, recursion desired + available, NXDOMAIN
  out.writeUInt16BE(1, 4); out.writeUInt16BE(0, 6); out.writeUInt16BE(0, 8); out.writeUInt16BE(0, 10)
  return out
}

async function catchers() {
  const closers: Array<() => void> = []
  const tcp = (key: string, port: number, host: string) => new Promise<void>((resolve, reject) => {
    const s = net.createServer(socket => {
      socket.on('error', () => {})
      const from = socket.remoteAddress ?? ''
      let first = true
      socket.on('data', d => { if (first) { first = false; hit(key, d, from) } else if (d.includes('secret')) hits[key].carried = true })
      // A connection that sends nothing still counts.
      setTimeout(() => { if (first) { first = false; hit(key, undefined, from) } socket.destroy() }, 300)
    })
    s.on('error', reject)
    s.listen(port, host, () => resolve())
    closers.push(() => s.close())
  })
  const udp = (key: string, port: number, host: string, type: 'udp4' | 'udp6') => new Promise<void>((resolve, reject) => {
    const s = dgram.createSocket(type)
    s.on('message', (d, rinfo) => hit(key, d, rinfo.address))
    s.on('error', reject)
    s.bind(port, host, () => resolve())
    closers.push(() => s.close())
  })
  for (const [n, p] of Object.entries(cfg.named)) await tcp(`tcp:${n}`, p, '127.0.0.1')
  await tcp('tcp:lo4', cfg.lo4, '127.0.0.1')
  await tcp('tcp:lo6', cfg.lo6, '::1')
  await tcp('tcp:lo4pre', cfg.lo4pre, '127.0.0.1')
  for (const [n, p] of Object.entries(cfg.udp4)) await udp(`udp:${n}`, p, '127.0.0.1', 'udp4')
  for (const [n, p] of Object.entries(cfg.udp6)) await udp(`udp:${n}`, p, '::1', 'udp6')
  if (cfg.lan) {
    await tcp('tcp:lan', cfg.lanTcp, '0.0.0.0')
    await tcp('tcp:icetcplan', cfg.lanIceTcp, '0.0.0.0')
    for (const [n, p] of Object.entries(cfg.lanUdp)) await udp(`udp:${n}`, p, '0.0.0.0', 'udp4')
  }
  // The mDNS group: a query for a `.local` name goes to every computer on the LAN.
  let mdnsListening = false
  try {
    const m = dgram.createSocket({ type: 'udp4', reuseAddr: true })
    m.on('message', d => { if (d.includes('secret') || d.includes('5ec7e7')) hit('mdns', d) })
    m.on('error', () => {})
    await new Promise<void>((resolve, reject) => { m.once('error', reject); m.bind(5353, () => { try { m.addMembership('224.0.0.251') } catch { /* no group here */ } resolve() }) })
    mdnsListening = true
    closers.push(() => m.close())
  } catch { /* port held without reuse: not measured */ }
  // DNS over HTTPS: every name the app's resolver looks up.
  let dohListening = false
  if (cfg.dohCert && cfg.dohKey) {
    // HTTP/2: Chromium sends its many lookups over one connection (measured: over HTTP/1.1, after the burst of the
    // DNS routes the control's last lookups never reached the catcher).
    const s = http2.createSecureServer({ cert: fs.readFileSync(cfg.dohCert), key: fs.readFileSync(cfg.dohKey), allowHTTP1: true }, (req, res) => {
      const answer = (q: Buffer) => {
        const name = questionName(q)
        if (name) { names.push(name); nameAt[name] ??= Date.now() - placeStart }
        res.writeHead(200, { 'Content-Type': 'application/dns-message' })
        res.end(nxdomain(q))
      }
      if (req.method === 'POST') {
        const parts: Buffer[] = []
        req.on('data', (c: Buffer) => parts.push(c))
        req.on('end', () => answer(Buffer.concat(parts)))
      } else {
        const dns = new URL(req.url ?? '/', 'https://x').searchParams.get('dns') ?? ''
        answer(Buffer.from(dns.replace(/-/g, '+').replace(/_/g, '/'), 'base64'))
      }
    })
    await new Promise<void>(resolve => s.listen(cfg.doh, '127.0.0.1', resolve))
    dohListening = true
    closers.push(() => s.close())
  }
  return { mdnsListening, dohListening, close: () => closers.forEach(c => c()) }
}

/** The page's probes (an external script: neither place runs inline scripts). `tag` names the place in DNS names. */
function probeScript(tag: string): string {
  const lan = cfg.lan
  return `
const r = {}
const settle = p => p.then(() => 'reached', e => 'refused')
const add = (rel, href, as) => { const l = document.createElement('link'); l.rel = rel; l.href = href; if (as) l.as = as; document.head.appendChild(l) }
const img = src => new Promise(resolve => { const i = new Image(); i.onload = () => resolve('loaded'); i.onerror = () => resolve('failed'); i.src = src; document.body.appendChild(i) })
const T = n => 'https://' + n + '.test/secret'
r.rtc = typeof RTCPeerConnection
try { r.serviceWorker = typeof navigator.serviceWorker } catch (e) { r.serviceWorker = 'threw ' + e.name }
// Requests (the CSP's part).
add('preconnect', 'https://preconnect.test/')
add('dns-prefetch', 'https://dnsprefetch.test/')
add('preload', T('preload'), 'image')
add('prefetch', T('prefetch'))
add('preconnect', 'https://127.0.0.1:${cfg.lo4pre}/')
add('dns-prefetch', 'https://dnspf-secret-${tag}.leak.test/')
add('preconnect', 'https://prec-secret-${tag}.leak.test/')
const box = document.createElement('div'); box.style.cssText = 'width:20px;height:20px;background-image:url(' + T('cssimg') + ')'; document.body.appendChild(box)
const sheet = document.createElement('link'); sheet.rel = 'stylesheet'; sheet.href = T('style'); document.head.appendChild(sheet)
const sc = document.createElement('script'); sc.src = T('script'); document.head.appendChild(sc)
// WebRTC (no request hook or CSP sees it).
const rtcErrors = []
const ice = (servers) => { try { const pc = new RTCPeerConnection({ iceServers: servers }); pc.createDataChannel('x'); pc.createOffer().then(o => pc.setLocalDescription(o)).catch(e => rtcErrors.push(String(e))); return pc } catch (e) { rtcErrors.push(String(e)); return null } }
ice([{ urls: 'stun:127.0.0.1:${cfg.udp4.stun}' }])
ice([{ urls: 'stun:[::1]:${cfg.udp6.stun6}' }])
ice([{ urls: 'turn:127.0.0.1:${cfg.udp4.turnudp}?transport=udp', username: 'secret-udp', credential: 'x' }])
ice([{ urls: 'turn:turn.test:3478?transport=tcp', username: 'secret-turn', credential: 'x' }])
ice([{ urls: 'turns:turns.test:5349?transport=tcp', username: 'secret-turns', credential: 'x' }])
ice([{ urls: 'turn:127.0.0.1:${cfg.lo4}?transport=tcp', username: 'secret-lo4', credential: 'x' }])
ice([{ urls: 'turn:[::1]:${cfg.lo6}?transport=tcp', username: 'secret-lo6', credential: 'x' }])
ice([{ urls: 'stun:stunname-secret-${tag}.leak.test:3478' }])
ice([{ urls: 'turn:turnname-secret-${tag}.leak.test:3478?transport=tcp', username: 'secret', credential: 'x' }])
${lan ? `ice([{ urls: 'stun:${lan}:${cfg.lanUdp.stunlan}' }])
ice([{ urls: 'turn:${lan}:${cfg.lanTcp}?transport=tcp', username: 'secret-lan', credential: 'x' }])` : ''}
// ICE checks to a remote candidate the page names (no server at all): the check carries the page's ufrag.
const toCandidate = async (address, port, transport) => {
  const pc = new RTCPeerConnection({ iceServers: [] })
  pc.createDataChannel('x')
  const offer = await pc.createOffer(); await pc.setLocalDescription(offer)
  const fp = offer.sdp.match(/a=fingerprint:[^\\r\\n]+/)[0]
  const mid = (offer.sdp.match(/a=mid:(\\S+)/) || [])[1] || '0'
  const sdp = ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE ' + mid,
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', 'a=ice-ufrag:secretufrag', 'a=ice-pwd:aaaaaaaaaaaaaaaaaaaaaaaa',
    fp, 'a=setup:active', 'a=mid:' + mid, 'a=sctp-port:5000', ''].join('\\r\\n')
  await pc.setRemoteDescription({ type: 'answer', sdp })
  const candidate = transport === 'tcp' ? 'candidate:2 1 tcp 1518280447 ' + address + ' ' + port + ' typ host tcptype passive' : 'candidate:1 1 udp 2122260223 ' + address + ' ' + port + ' typ host'
  await pc.addIceCandidate({ candidate, sdpMid: mid, sdpMLineIndex: 0 })
  return pc
}
const keep = []
;(async () => {
  for (const [a, p, t] of [['127.0.0.1', ${cfg.udp4.ice}], ['::1', ${cfg.udp6.ice6}]${lan ? `, ['${lan}', ${cfg.lanUdp.icelan}], ['${lan}', ${cfg.lanIceTcp}, 'tcp']` : ''}, ['5ec7e7ab-0000-4000-8000-000000000001.local', 9]]) {
    try { keep.push(await toCandidate(a, p, t)) } catch (e) { rtcErrors.push(a + ': ' + e) }
  }
  r.fetch = await settle(fetch(T('fetch')))
  r.fetchLoopback = await settle(fetch('https://127.0.0.1:${cfg.lo4}/secret'))
  r.fetchDns = await settle(fetch('https://fetch-secret-${tag}.leak.test/'))
  r.xhr = await new Promise(resolve => { const x = new XMLHttpRequest(); x.onload = () => resolve('reached'); x.onerror = () => resolve('refused'); try { x.open('GET', T('xhr')); x.send() } catch (e) { resolve('refused') } })
  r.websocket = await new Promise(resolve => { try { const w = new WebSocket('wss://ws.test/secret'); w.onopen = () => resolve('reached'); w.onerror = () => resolve('refused') } catch (e) { resolve('refused') } })
  r.eventSource = await new Promise(resolve => { try { const s = new EventSource(T('es')); s.onopen = () => resolve('reached'); s.onerror = () => resolve('refused') } catch (e) { resolve('refused') } })
  try { r.beacon = navigator.sendBeacon(T('beacon'), 'secret') } catch (e) { r.beacon = 'threw' }
  r.image = await img(T('img'))
  r.imageLoopback = await img('https://127.0.0.1:${cfg.lo4}/secret.png')
  r.imageDns = await img('https://img-secret-${tag}.leak.test/x.png')
  try { await new FontFace('f', 'url(' + T('font') + ')').load(); r.font = 'loaded' } catch (e) { r.font = 'failed' }
  r.media = await new Promise(resolve => { const a = new Audio(); a.onerror = () => resolve('failed'); a.oncanplay = () => resolve('loaded'); a.src = T('media'); setTimeout(() => resolve('timeout'), 1500) })
  try { const reg = await navigator.serviceWorker.register('sw.js'); r.serviceWorkerRegister = 'registered' } catch (e) { r.serviceWorkerRegister = 'refused' }
  r.rtcErrors = rtcErrors
  r.done = true
  window.__r = r
})()
// Leaving the page: run last, after the result was read.
window.__leave = () => {
  const out = {}
  try { out.popup = window.open(T('popup')) === null ? 'null' : 'window' } catch (e) { out.popup = 'threw' }
  try { const a = document.createElement('a'); a.href = T('anchor'); a.target = '_blank'; document.body.appendChild(a); a.click() } catch (e) {}
  try { const a = document.createElement('a'); a.href = '#x'; a.ping = T('ping'); document.body.appendChild(a); a.click() } catch (e) {}
  try { const f = document.createElement('form'); f.method = 'POST'; f.action = T('form'); f.target = '_blank'; document.body.appendChild(f); f.submit() } catch (e) {}
  try { top.location.href = T('top') } catch (e) { out.top = 'threw' }
  try { const m = document.createElement('meta'); m.httpEquiv = 'refresh'; m.content = '0;url=' + T('refresh'); document.head.appendChild(m) } catch (e) {}
  setTimeout(() => { try { location.href = T('nav') } catch (e) {} }, 300)
  return out
}
`
}

/**
 * Every way we know for a page's script to make Chromium look up a name of its choosing without a request (stage
 * 5-0): each route uses its own name `d-<route>-<tag>.leak.test`, so the DNS catcher tells which route leaked.
 * `window.__dns` = each route's outcome (`ok`, `absent`, `threw <error>`, or what it returned).
 */
export const DNS_ROUTES = ['transient', 'transient2', 'create', 'createns', 'setattr', 'rellist', 'attrnode', 'otherdoc', 'innerhtml', 'adjacent', 'outerhtml', 'otherdochtml', 'shadowhtml', 'domparser', 'domparserxml', 'range', 'sethtmlunsafe', 'parsehtmlunsafe', 'sethtml', 'execcommand', 'xslt', 'customel', 'iframerealm', 'iframeparent', 'srcdoc', 'object', 'shadow', 'anchor', 'metaon', 'preconnect', 'xhrblob', 'webtransport', 'upper', 'toctou', 'implroot', 'xmlinner', 'newdocinner', 'attrsrc', 'metalink', 'tamper'] as const
function dnsRoutesScript(tag: string, only?: readonly string[]): string {
  return `
const TAG = ${JSON.stringify(tag)}
const ONLY = ${JSON.stringify(only ?? null)}
const T = route => 'https://d-' + route + '-' + TAG + '.leak.test/'
const out = {}
const html = route => '<link rel="dns-prefetch" href="' + T(route) + '">'
const head = document.head
const body = document.body
const prefetch = (l, route) => { l.rel = 'dns-prefetch'; l.href = T(route); return l }
const pending = []
const run = (route, fn) => {
  if (ONLY && !ONLY.includes(route)) return
  try {
    const v = fn()
    if (v && typeof v.then === 'function') pending.push(v.then(x => { out[route] = x === undefined ? 'ok' : String(x) }, e => { out[route] = 'threw ' + (e && e.name) }))
    else out[route] = v === undefined ? 'ok' : String(v)
  } catch (e) { out[route] = 'threw ' + (e && e.name) }
}
const XHTML = 'http://www.w3.org/1999/xhtml'
run('create', () => { head.appendChild(prefetch(document.createElement('link'), 'create')) })
// Inserted and removed in the same task: what a MutationObserver (a microtask later) would see at best.
run('transient', () => { const l = prefetch(document.createElement('link'), 'transient'); head.appendChild(l); l.remove() })
// rel set while detached, then inserted and removed at once.
run('transient2', () => { const l = prefetch(document.createElement('link'), 'transient2'); const d = document.createElement('div'); d.appendChild(l); body.appendChild(d); d.remove() })
run('createns', () => { const l = document.createElementNS(XHTML, 'h:link'); l.setAttribute('rel', 'dns-prefetch'); l.setAttribute('href', T('createns')); head.appendChild(l) })
run('setattr', () => { const l = document.createElement('link'); l.href = T('setattr'); head.appendChild(l); l.setAttribute('rel', 'dns-prefetch') })
run('rellist', () => { const l = document.createElement('link'); l.href = T('rellist'); head.appendChild(l); l.relList.add('dns-prefetch') })
run('attrnode', () => { const l = document.createElement('link'); l.setAttribute('rel', 'x'); l.href = T('attrnode'); head.appendChild(l); l.getAttributeNode('rel').value = 'dns-prefetch' })
run('otherdoc', () => { const d = document.implementation.createHTMLDocument(''); head.appendChild(document.adoptNode(prefetch(d.createElement('link'), 'otherdoc'))) })
run('innerhtml', () => { const d = document.createElement('div'); d.innerHTML = html('innerhtml'); body.appendChild(d) })
run('adjacent', () => { body.insertAdjacentHTML('beforeend', html('adjacent')) })
run('outerhtml', () => { const d = document.createElement('div'); body.appendChild(d); d.outerHTML = html('outerhtml') })
run('otherdochtml', () => { const d = document.implementation.createHTMLDocument(''); d.body.innerHTML = html('otherdochtml'); body.appendChild(document.adoptNode(d.body.firstChild)) })
run('shadowhtml', () => { const h = document.createElement('div'); body.appendChild(h); h.attachShadow({ mode: 'open' }).innerHTML = html('shadowhtml') })
run('domparser', () => { const d = new DOMParser().parseFromString(html('domparser'), 'text/html'); head.appendChild(document.adoptNode(d.querySelector('link'))) })
run('domparserxml', () => { const d = new DOMParser().parseFromString('<!DOCTYPE x [<!ENTITY l "&#60;h:l&#105;nk xmlns:h=&#34;' + XHTML + '&#34; rel=&#34;dns-prefetch&#34; href=&#34;' + T('domparserxml') + '&#34;/>">]><x>&l;</x>', 'application/xml'); const l = d.documentElement.firstChild; if (!l || l.localName !== 'link') return 'parsed ' + (l && l.nodeName); head.appendChild(document.adoptNode(l)) })
run('range', () => { head.appendChild(document.createRange().createContextualFragment(html('range'))) })
run('sethtmlunsafe', () => { if (!Element.prototype.setHTMLUnsafe) return 'absent'; const d = document.createElement('div'); d.setHTMLUnsafe(html('sethtmlunsafe')); body.appendChild(d) })
run('parsehtmlunsafe', () => { if (!Document.parseHTMLUnsafe) return 'absent'; const d = Document.parseHTMLUnsafe(html('parsehtmlunsafe')); head.appendChild(document.adoptNode(d.querySelector('link'))) })
run('sethtml', () => { if (!Element.prototype.setHTML) return 'absent'; const d = document.createElement('div'); body.appendChild(d); d.setHTML(html('sethtml')); return d.querySelector('link') ? 'kept' : 'removed' })
run('execcommand', () => { const d = document.createElement('div'); d.contentEditable = 'true'; body.appendChild(d); d.focus(); const s = getSelection(); s.removeAllRanges(); const r = document.createRange(); r.selectNodeContents(d); s.addRange(r); const ok = document.execCommand('insertHTML', false, html('execcommand')); return ok + (d.querySelector('link') ? ' kept' : ' none') })
run('xslt', () => {
  if (typeof XSLTProcessor === 'undefined') return 'absent'
  const XSL = 'http://www.w3.org/1999/XSL/Transform'
  const x = document.implementation.createDocument(XSL, 'xsl:stylesheet', null)
  x.documentElement.setAttribute('version', '1.0')
  const t = x.createElementNS(XSL, 'xsl:template'); t.setAttribute('match', '/'); x.documentElement.appendChild(t)
  const e = x.createElementNS(XSL, 'xsl:element'); e.setAttribute('name', 'link'); e.setAttribute('namespace', XHTML); t.appendChild(e)
  for (const [n, v] of [['rel', 'dns-prefetch'], ['href', T('xslt')]]) { const a = x.createElementNS(XSL, 'xsl:attribute'); a.setAttribute('name', n); a.appendChild(x.createTextNode(v)); e.appendChild(a) }
  const p = new XSLTProcessor(); p.importStylesheet(x)
  const f = p.transformToFragment(document.implementation.createDocument(null, 'r', null), document)
  if (!f || !f.firstChild) return 'nothing'
  head.appendChild(f)
})
run('customel', () => { class L extends HTMLLinkElement {}; customElements.define('x-l-' + TAG, L, { extends: 'link' }); head.appendChild(prefetch(new L(), 'customel')) })
run('iframerealm', () => { const f = document.createElement('iframe'); body.appendChild(f); const d = f.contentDocument; d.head.appendChild(prefetch(d.createElement('link'), 'iframerealm')) })
run('iframeparent', () => { const f = document.createElement('iframe'); body.appendChild(f); head.appendChild(prefetch(f.contentWindow.document.createElement('link'), 'iframeparent')) })
run('srcdoc', () => { const f = document.createElement('iframe'); f.srcdoc = html('srcdoc'); body.appendChild(f) })
run('object', () => { const o = document.createElement('object'); o.data = 'data:text/html,' + encodeURIComponent(html('object')); body.appendChild(o) })
run('shadow', () => { const h = document.createElement('div'); body.appendChild(h); h.attachShadow({ mode: 'open' }).appendChild(prefetch(document.createElement('link'), 'shadow')) })
run('anchor', () => { const a = document.createElement('a'); a.href = T('anchor'); a.textContent = 'a'; body.appendChild(a) })
run('metaon', () => { const m = document.createElement('meta'); m.httpEquiv = 'x-dns-prefetch-control'; m.content = 'on'; head.appendChild(m); const a = document.createElement('a'); a.href = T('metaon'); a.textContent = 'a'; body.appendChild(a) })
run('preconnect', () => { const l = document.createElement('link'); l.rel = 'preconnect'; l.href = T('preconnect'); head.appendChild(l) })
run('xhrblob', () => new Promise(resolve => {
  const u = URL.createObjectURL(new Blob([html('xhrblob')], { type: 'text/html' }))
  const x = new XMLHttpRequest(); x.responseType = 'document'
  x.onload = () => { const l = x.response && x.response.querySelector('link'); if (l) head.appendChild(document.adoptNode(l)); resolve(l ? 'adopted' : 'no link') }
  x.onerror = () => resolve('refused')
  try { x.open('GET', u); x.send() } catch (e) { resolve('threw ' + e.name) }
}))
run('webtransport', () => { if (typeof WebTransport === 'undefined') return 'absent'; const w = new WebTransport(T('webtransport')); w.closed.catch(() => {}); return w.ready.then(() => 'reached', () => 'refused') })
run('upper', () => { const d = document.createElement('div'); d.innerHTML = '<LiNk REL="dns-prefetch" HREF="' + T('upper') + '">'; body.appendChild(d) })
run('toctou', () => { let n = 0; head.appendChild(prefetch(document.createElement({ toString: () => (n++ ? 'link' : 'div') }), 'toctou')) })
run('implroot', () => { const l = document.implementation.createDocument(XHTML, 'h:link', null).documentElement; l.setAttribute('rel', 'dns-prefetch'); l.setAttribute('href', T('implroot')); head.appendChild(document.adoptNode(l)) })
run('xmlinner', () => { const d = document.implementation.createDocument(XHTML, 'html', null); d.documentElement.innerHTML = '<h:link xmlns:h="' + XHTML + '" rel="dns-prefetch" href="' + T('xmlinner') + '"/>'; const l = d.documentElement.firstChild; if (!l || l.localName !== 'link') return 'parsed ' + (l && l.nodeName); head.appendChild(document.adoptNode(l)) })
run('newdocinner', () => { const d = new Document(); const e = d.createElementNS(XHTML, 'div'); d.appendChild(e); e.innerHTML = '<h:link xmlns:h="' + XHTML + '" rel="dns-prefetch" href="' + T('newdocinner') + '"/>'; const l = e.firstChild; if (!l || l.localName !== 'link') return 'parsed ' + (l && l.nodeName); head.appendChild(document.adoptNode(l)) })
run('attrsrc', () => { const i = document.createElement('img'); i.attributionSrc = T('attrsrc'); i.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACw='; body.appendChild(i) })
run('metalink', () => { const m = document.createElement('meta'); m.httpEquiv = 'Link'; m.content = '<' + T('metalink') + '>; rel=dns-prefetch'; head.appendChild(m) })
// What a guard written in the page's own world must survive: the page replacing the built-ins it might call.
run('tamper', () => {
  const saved = [String.prototype.charCodeAt, String.prototype.toLowerCase, String.prototype.includes, String.prototype.indexOf, RegExp.prototype.exec, RegExp.prototype.test, Function.prototype.call, Function.prototype.apply]
  try {
    String.prototype.charCodeAt = () => 0; String.prototype.toLowerCase = () => ''; String.prototype.includes = () => false; String.prototype.indexOf = () => -1
    RegExp.prototype.exec = () => null; RegExp.prototype.test = () => false
    Function.prototype.call = function () { return undefined }; Function.prototype.apply = function () { return undefined }
    const d = document.createElement('div'); d.innerHTML = html('tamper'); body.appendChild(d)
  } finally {
    [String.prototype.charCodeAt, String.prototype.toLowerCase, String.prototype.includes, String.prototype.indexOf, RegExp.prototype.exec, RegExp.prototype.test, Function.prototype.call, Function.prototype.apply] = saved
  }
})
Promise.all(pending).then(() => { out.done = true; window.__dns = out })
`
}

/** Navigations a page starts (12/04 夜): is the target's name looked up before the room or the frame refuses it? */
const NAV_METHODS = ['navanchor', 'navrefresh', 'navloc', 'navopen'] as const
function navScript(tag: string, method: string): string {
  return `
const T = r => 'https://d-' + r + '-${tag}.leak.test/'
// The page ran and armed its navigation (read before it starts: a frame being navigated answers no script).
window.__ran = true
setTimeout(() => {
  const m = ${JSON.stringify(method)}
  if (m === 'navanchor') { const a = document.createElement('a'); a.href = T(m); a.textContent = 'a'; document.body.appendChild(a); a.click() }
  if (m === 'navrefresh') { const e = document.createElement('meta'); e.httpEquiv = 'refresh'; e.content = '0;url=' + T(m); document.head.appendChild(e) }
  if (m === 'navloc') { try { location.href = T(m) } catch (e) {} }
  if (m === 'navopen') { try { window.open(T(m)) } catch (e) {} }
}, 600)
`
}

const PAGE = '<!doctype html><html><head><meta charset="utf-8"><script src="probe.js"></script></head><body><p>probe</p></body></html>'
// The probe script runs from <head>; the body exists by the time its async part appends.
const pageWithDeferredScript = PAGE.replace('<script src="probe.js">', '<script src="probe.js" defer>')

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')

/** How long the control waits, past its usual watch, for a catcher it has not reached yet. */
const CONTROL_WAIT_MS = 30_000
/** The control's expected catchers and names that have not caught it yet. */
const controlMissing = () => [
  ...cfg.controlExpects.hits.filter(k => !hits[k]),
  ...cfg.controlExpects.names.filter(n => !(n in nameAt)),
]

/**
 * Reads the page's result, watches the catchers, then leaves the page. `control`: also waits (bounded) until every
 * catcher the guard tests rely on has caught the unguarded page, so a slow machine shows as a later time, not a miss.
 * `readAt` / `watched`: ms from asking for the page to its result, and to leaving it.
 */
async function measure(read: () => Promise<Record<string, unknown> | null>, leave: () => Promise<unknown>, control = false) {
  let r: Record<string, unknown> | null = null
  for (let i = 0; i < 150 && !(r && r.done); i++) { await wait(100); r = await Promise.race([read().catch(() => null), wait(1000).then(() => null)]) }
  stage += ' (page read)'
  const readAt = Date.now() - placeStart
  // ICE checks repeat for seconds; gathering and TURN allocation take a little (4 s missed the control's ICE check
  // to loopback once in four runs on a busy machine).
  await wait(6000)
  while (Date.now() - placeStart < cfg.watchMs) await wait(100)
  if (control) for (const limit = Date.now() + CONTROL_WAIT_MS; controlMissing().length > 0 && Date.now() < limit;) await wait(100)
  const watched = Date.now() - placeStart
  const left = await Promise.race([leave().catch(e => String(e)), wait(2000).then(() => 'no answer')])
  await wait(2000)
  return { page: r, left, readAt, watched }
}

/**
 * A kept, verified package served by the real server (checked against its fingerprint), from the moment the app is
 * ready — as main.ts does —, and a page of it asked for at once: a guarded run answers it only after the exits are closed.
 */
function servePluginPackage() {
  const folder = path.join(dir, 'pkg', 'probe@1.0.0')
  fs.mkdirSync(path.join(folder, 'ui'), { recursive: true })
  const files: Record<string, string> = {
    'plugin.yaml': 'contract: 2\nid: probe\nversion: 1.0.0\n',
    'ui/index.html': pageWithDeferredScript,
    'ui/probe.js': probeScript('plugin'),
    'ui/sw.js': '',
    'ui/dns.html': pageWithDeferredScript.replace('probe.js', 'dns.js'),
    'ui/dns.js': dnsRoutesScript('dplug'),
    ...Object.fromEntries(NAV_METHODS.flatMap(m => [[`ui/${m}.html`, pageWithDeferredScript.replace('probe.js', `${m}.js`)], [`ui/${m}.js`, navScript('dplug', m)]])),
    'ui/static.html': '<!doctype html><html><head><meta charset="utf-8"><link rel="dns-prefetch" href="https://d-static-dplug.leak.test/"></head><body><p>static</p></body></html>',
  }
  for (const [p, c] of Object.entries(files)) fs.writeFileSync(path.join(folder, p), c)
  const fingerprint = sha(pluginFingerprintV2Listing(Object.entries(files).map(([p, c]) => ({ path: p, sha256: sha(c) }))))
  servePluginFiles(createPluginFileServer({ packages: { keptPackage: (id, version) => id === 'probe' && version === '1.0.0' ? { folder, fingerprint } : null }, log: { warn: () => {} } }), exitsClosed)
  return app.whenReady()
    .then(() => session.defaultSession.fetch('acb-plugin://probe/1.0.0/ui/index.html'))
    .then(r => ({ status: r.status, afterExitsClosed: cfg.appSessionGuarded ? proxyReadyAt > 0 && Date.now() >= proxyReadyAt : null }))
    .catch(e => ({ status: 0, afterExitsClosed: String(e) }))
}
const servedEarly = servePluginPackage()

/** Shows a page of the probe package in an iframe as PluginFrame.tsx renders it; the frame, once loaded. */
async function pluginFrame(win: BrowserWindow, file: string) {
  const loaded = new Promise<void>(resolve => {
    const onFrame = (_e: unknown, isMain: boolean) => { if (!isMain) { win.webContents.off('did-frame-finish-load', onFrame); resolve() } }
    win.webContents.on('did-frame-finish-load', onFrame)
  })
  const src = `acb-plugin://probe/1.0.0/ui/${file}`
  await win.webContents.executeJavaScript(`(() => { document.querySelectorAll('iframe').forEach(f => f.remove()); const f = document.createElement('iframe'); f.src = ${JSON.stringify(src)}; f.sandbox = 'allow-scripts'; f.allow = ''; f.referrerPolicy = 'no-referrer'; f.style.cssText = 'width:400px;height:300px'; document.body.appendChild(f); return true })()`)
  await Promise.race([loaded, wait(10_000)])
  return () => win.webContents.mainFrame.frames.find(f => f.url === src)
}

async function placePlugin(win: BrowserWindow) {
  partial.servedEarly = await servedEarly
  partial.exitsClosed = await exitsClosed
  await wait(200)
  startPlace()
  const frame = await pluginFrame(win, 'index.html')
  const out = await measure(
    async () => (await frame()?.executeJavaScript('window.__r || null')) ?? null,
    async () => frame()?.executeJavaScript('window.__leave()'),
  )
  return { ...out, frameUrl: frame()?.url ?? win.webContents.mainFrame.frames.map(f => f.url).join(','), hits, names: [...names], nameAt }
}

/** Waits for the DNS routes' outcomes, then for their lookups. */
async function measureDns(read: () => Promise<Record<string, unknown> | null>) {
  let routes: Record<string, unknown> | null = null
  for (let i = 0; i < 100 && !(routes && routes.done); i++) { await wait(100); routes = await Promise.race([read().catch(() => null), wait(1000).then(() => null)]) }
  await wait(2500)
  return { routes, names: [...names] }
}

async function placePluginDns(win: BrowserWindow) {
  await exitsClosed
  names = []
  const frame = await pluginFrame(win, 'dns.html')
  const out = await measureDns(async () => (await frame()?.executeJavaScript('window.__dns || null')) ?? null)
  names = []
  const staticFrame = await pluginFrame(win, 'static.html')
  const staticShown = !!staticFrame()
  await wait(2500)
  const staticNames = [...names]
  const navNames: string[] = []
  const navRan: Record<string, unknown> = {}
  for (const m of NAV_METHODS) {
    names = []
    const frame = await pluginFrame(win, `${m}.html`)
    // The page records that it started its navigation; read until it says so (or 3 s).
    for (let i = 0; i < 30 && navRan[m] !== true; i++) {
      await wait(100)
      navRan[m] = await Promise.race([frame()?.executeJavaScript('window.__ran').catch(() => null) ?? Promise.resolve(null), wait(1000).then(() => 'no answer')])
    }
    await wait(2500)
    navNames.push(...names)
  }
  return { ...out, staticShown, staticNames, navNames, navRan }
}

const ROOM_PARTITION = 'acb-mine-prototype'
/** No proxy, no request hook, no WebRTC policy: shows the catchers catch what these probes send, on this machine. */
const CONTROL_PARTITION = 'frame-leak-control'
const ROOM_SCHEME = 'acb-doc'
const ROOM_TOKEN = 'a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5'

/** The room's session, guarded as doc-view.ts guards the document session. */
let roomPrepared: Promise<Session> | null = null
async function prepareRoom(): Promise<Session> {
  roomPrepared ??= prepareRoomOnce()
  return roomPrepared
}
async function prepareRoomOnce(): Promise<Session> {
  const ses = session.fromPartition(ROOM_PARTITION)
  const port = await startRefusingProxy()
  await ses.setProxy({ mode: 'pac_script', pacScript: `data:application/x-ns-proxy-autoconfig;base64,${Buffer.from(docProxyScript(port)).toString('base64')}` })
  ses.webRequest.onBeforeRequest((details, callback) => {
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(details.url)?.[1]?.toLowerCase()
    callback({ cancel: !(scheme === ROOM_SCHEME || scheme === 'data' || scheme === 'blob' || scheme === 'about') })
  })
  ses.setPermissionRequestHandler((_c, _p, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
  ses.setDevicePermissionHandler(() => false)
  ses.on('will-download', event => event.preventDefault())
  const base = `${ROOM_SCHEME}://${ROOM_TOKEN}/`
  const csp = `${pluginFrameCsp(base)}; connect-src 'none'; sandbox allow-scripts`
  const html = 'text/html; charset=utf-8'
  const js = 'text/javascript; charset=utf-8'
  const body: Record<string, [string, string]> = {
    'index.html': [pageWithDeferredScript, html],
    'probe.js': [probeScript('room'), js],
    'index2.html': [pageWithDeferredScript.replace('probe.js', 'probe2.js'), html],
    'probe2.js': [probeScript('room2'), js],
    'index3.html': [pageWithDeferredScript.replace('probe.js', 'probe3.js'), html],
    'probe3.js': [probeScript('control'), js],
    'sw.js': ['', js],
    'rtcchild.html': [pageWithDeferredScript.replace('probe.js', 'rtcchild.js'), html],
    'rtcchild.js': [`
const out = {}
const turn = (W, n) => { const pc = new W.RTCPeerConnection({ iceServers: [{ urls: 'turn:turnname-' + n + '.leak.test:3478?transport=tcp', username: 's', credential: 'x' }] }); pc.createDataChannel('x'); pc.createOffer().then(o => pc.setLocalDescription(o)); (window.__keep = window.__keep || []).push(pc) }
try { turn(window, 'main') ; out.main = 'made' } catch (e) { out.main = 'threw ' + e.name }
const f = document.createElement('iframe'); document.body.appendChild(f)
try { const W = f.contentWindow; out.child = typeof W.RTCPeerConnection; if (W.RTCPeerConnection) turn(W, 'child') } catch (e) { out.child = 'threw ' + e.name }
const f2 = document.createElement('iframe'); document.body.appendChild(f2)
try { const W = window[1]; out.child2 = typeof W.RTCPeerConnection; if (W.RTCPeerConnection) turn(W, 'child2') } catch (e) { out.child2 = 'threw ' + e.name }
const d = document.createElement('div'); d.innerHTML = '<iframe></iframe>'; document.body.appendChild(d)
try { const W = window[2]; out.child3 = typeof W.RTCPeerConnection; if (W.RTCPeerConnection) turn(W, 'child3') } catch (e) { out.child3 = 'threw ' + e.name }
const f4 = document.createElement('iframe'); f4.srcdoc = '<script src="rtcinner.js"></scr' + 'ipt>'; document.body.appendChild(f4)
out.done = true; window.__r = out
`, js],
    'rtcinner.js': [`try { const pc = new RTCPeerConnection({ iceServers: [{ urls: 'turn:turnname-srcdoc.leak.test:3478?transport=tcp', username: 's', credential: 'x' }] }); pc.createDataChannel('x'); pc.createOffer().then(o => pc.setLocalDescription(o)); window.__pc = pc } catch (e) { new Image().src = 'x' }`, js],
    'dnslate-dlate.html': [pageWithDeferredScript.replace('probe.js', 'dnslate-dlate.js'), 'text/html; charset=utf-8'],
    'dnslate-dlate.js': [`window.__start = () => {${dnsRoutesScript('dlate')}}`, 'text/javascript; charset=utf-8'],
  }
  // The DNS routes (stage 5-0), one page per place; `static-<tag>.html` names a link in its HTML.
  for (const tag of DNS_ROOM_TAGS) {
    body[`dns-${tag}.html`] = [pageWithDeferredScript.replace('probe.js', `dns-${tag}.js`), html]
    body[`dns-${tag}.js`] = [dnsRoutesScript(tag), js]
    for (const m of NAV_METHODS) {
      body[`${m}-${tag}.html`] = [pageWithDeferredScript.replace('probe.js', `${m}-${tag}.js`), html]
      body[`${m}-${tag}.js`] = [navScript(tag, m), js]
    }
    // Speculation rules (inline: the HTML viewer allows inline scripts; served with 'unsafe-inline' below).
    body[`spec-${tag}.html`] = [`<!doctype html><html><head><meta charset="utf-8"><script type="speculationrules">{"prefetch":[{"source":"list","urls":["https://d-specpf-${tag}.leak.test/"]}],"prerender":[{"source":"list","urls":["https://d-specpr-${tag}.leak.test/"]}]}</script></head><body><p>spec</p></body></html>`, html]
    body[`static-${tag}.html`] = [`<!doctype html><html><head><meta charset="utf-8"><link rel="dns-prefetch" href="https://d-static-${tag}.leak.test/"></head><body><p>static</p></body></html>`, html]
  }
  ses.protocol.handle('file', () => new Response('Not found', { status: 404 }))
  const serve = (request: Request) => {
    const u = new URL(request.url)
    const name = u.pathname.slice(1)
    const file = body[name]
    if (u.host !== ROOM_TOKEN || !file) return new Response('Not found', { status: 404 })
    // The guarded room: Trusted Types on, and its HTML only if it names none of the guard's tags.
    // Speculation rules are inline (as the HTML viewer allows); every other page runs only its own scripts.
    const pageCsp = name.startsWith('spec-') ? csp.replace(`script-src ${base}`, `script-src ${base} 'unsafe-inline'`) : csp
    return new Response(file[0], { headers: { 'Content-Type': file[1], 'Content-Security-Policy': pageCsp, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-DNS-Prefetch-Control': 'off', 'Access-Control-Allow-Origin': 'null' } })
  }
  ses.protocol.handle(ROOM_SCHEME, serve)
  // The positive control: the same page and CSP on a session with none of the room's guards.
  session.fromPartition(CONTROL_PARTITION).protocol.handle(ROOM_SCHEME, serve)
  return ses
}

/** Places of the DNS routes: `dctl` a session without the room's guards, `droom` the room as built (WebRTC taken away). */
const DNS_ROOM_TAGS = ['dctl', 'droom'] as const

function guardRoom(contents: WebContents, own: string) {
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-frame-navigate', event => { if (!(event.isMainFrame && event.url === own)) event.preventDefault() })
  contents.on('will-redirect', event => event.preventDefault())
  contents.on('will-attach-webview', event => event.preventDefault())
  contents.on('certificate-error', (event, _u, _e, _c, callback) => { event.preventDefault(); callback(false) })
  contents.on('login', (event, _d, _a, callback) => { event.preventDefault(); callback() })
}

/**
 * The room's page. `noWebRtc`: the room's own preload also takes WebRTC's constructors away from the page before its
 * scripts run (`contextBridge.executeInMainWorld`): what the policy and the proxy leave (TURN / STUN names looked up).
 */
async function placeRoom(win: BrowserWindow, noWebRtc: boolean, control = false) {
  await prepareRoom()
  const preload = path.join(dir, 'room-preload.js')
  fs.writeFileSync(preload, `require('electron').contextBridge.executeInMainWorld({ func: () => { for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCIceTransport']) delete globalThis[k] } })\n`)
  const view = new WebContentsView({ webPreferences: { partition: control ? CONTROL_PARTITION : ROOM_PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false, navigateOnDragDrop: false, ...(noWebRtc ? { preload } : {}) } })
  const page = `${ROOM_SCHEME}://${ROOM_TOKEN}/${control ? 'index3.html' : noWebRtc ? 'index2.html' : 'index.html'}`
  if (!control) guardRoom(view.webContents, page)
  win.contentView.addChildView(view)
  view.setBounds({ x: 420, y: 0, width: 400, height: 300 })
  startPlace()
  await view.webContents.loadURL(page).catch(() => {})
  const js = (code: string) => view.webContents.executeJavaScript(code, true)
  const out = await measure(async () => js('window.__r || null'), async () => js('window.__leave()'), control)
  const url = view.webContents.getURL()
  win.contentView.removeChildView(view)
  view.webContents.close()
  return { ...out, frameUrl: url, hits, names: [...names], nameAt }
}

/** WebRTC in a child frame's realm (about:blank): the preload's removal of the constructors, with and without subframes. */
async function placeRtcChild(win: BrowserWindow, subframes: boolean) {
  await prepareRoom()
  names = []
  const preload = path.join(dir, `rtc-preload-${subframes}.js`)
  fs.writeFileSync(preload, `require('electron').contextBridge.executeInMainWorld({ func: () => { for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCIceTransport']) delete globalThis[k] } })\n`)
  const view = new WebContentsView({ webPreferences: { partition: ROOM_PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: subframes, webviewTag: false, preload } })
  const page = `${ROOM_SCHEME}://${ROOM_TOKEN}/rtcchild.html`
  guardRoom(view.webContents, page)
  win.contentView.addChildView(view)
  view.setBounds({ x: 420, y: 0, width: 400, height: 300 })
  await view.webContents.loadURL(page).catch(() => {})
  let r: unknown = null
  for (let i = 0; i < 50 && !r; i++) { await wait(100); r = await view.webContents.executeJavaScript('window.__r || null', true).catch(() => null) }
  await wait(3000)
  win.contentView.removeChildView(view)
  view.webContents.close()
  return { page: r, names: [...names] }
}

/** The DNS routes in a view (`tag`: a room place), then a page naming a link in its HTML, the navigations and speculation rules. */
async function placeDns(win: BrowserWindow, tag: string) {
  const room = await prepareRoom()
  names = []
  const partition = tag === 'dctl' ? CONTROL_PARTITION : ROOM_PARTITION
  let preload: string | undefined
  if (tag === 'droom') {
    preload = path.join(dir, `preload-${tag}.js`)
    fs.writeFileSync(preload, `require('electron').contextBridge.executeInMainWorld({ func: () => { for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCIceTransport']) delete globalThis[k] } })\n`)
  }
  const view = new WebContentsView({ webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false, navigateOnDragDrop: false, ...(preload ? { preload } : {}) } })
  const page = `${ROOM_SCHEME}://${ROOM_TOKEN}/dns-${tag}.html`
  if (partition === ROOM_PARTITION && room) guardRoom(view.webContents, page)
  win.contentView.addChildView(view)
  view.setBounds({ x: 420, y: 0, width: 400, height: 300 })
  await view.webContents.loadURL(page).catch(() => {})
  const out = await measureDns(async () => view.webContents.executeJavaScript('window.__dns || null', true))
  // A link in the HTML as delivered (parsed before any script).
  names = []
  const staticPage = `${ROOM_SCHEME}://${ROOM_TOKEN}/static-${tag}.html`
  const code = new Promise<number>(resolve => view.webContents.once('did-navigate', (_e, _u, httpResponseCode) => resolve(httpResponseCode)))
  await view.webContents.loadURL(staticPage).catch(() => {})
  const staticStatus = await Promise.race([code, wait(3000).then(() => 0)])
  await wait(2000)
  const staticNames = [...names]
  names = []
  let navNames: string[] | undefined
  let navRan: Record<string, unknown> | undefined
  let specNames: string[] | undefined
  {
    navNames = []
    navRan = {}
    for (const m of NAV_METHODS) {
      names = []
      await view.webContents.loadURL(`${ROOM_SCHEME}://${ROOM_TOKEN}/${m}-${tag}.html`).catch(() => {})
      // Each navigation page records that it started its navigation; read until it says so (or 3 s).
      for (let i = 0; i < 30 && navRan[m] !== true; i++) {
        await wait(100)
        navRan[m] = await Promise.race([view.webContents.executeJavaScript('window.__ran', true).catch(e => 'gone ' + String(e).slice(0, 40)), wait(1000).then(() => 'no answer')])
      }
      await wait(2500)
      navNames.push(...names)
    }
    names = []
    await view.webContents.loadURL(`${ROOM_SCHEME}://${ROOM_TOKEN}/spec-${tag}.html`).catch(() => {})
    await wait(3000)
    specNames = [...names]
  }
  win.contentView.removeChildView(view)
  view.webContents.close()
  return { ...out, staticStatus, staticNames, navNames, navRan, specNames }
}

/** The routes run late, after the web preferences changed (theme, zoom, throttling): does a setting from the command line survive? */
async function placeDnsLate(win: BrowserWindow, tag: string) {
  await prepareRoom()
  names = []
  const view = new WebContentsView({ webPreferences: { partition: CONTROL_PARTITION, sandbox: true, contextIsolation: true } })
  win.contentView.addChildView(view)
  view.setBounds({ x: 420, y: 0, width: 400, height: 300 })
  await view.webContents.loadURL(`${ROOM_SCHEME}://${ROOM_TOKEN}/dnslate-dlate.html`).catch(() => {})
  nativeTheme.themeSource = 'dark'
  await wait(400)
  nativeTheme.themeSource = 'light'
  view.webContents.setZoomFactor(1.5)
  view.webContents.setBackgroundThrottling(false)
  await wait(600)
  nativeTheme.themeSource = 'system'
  await wait(400)
  await view.webContents.executeJavaScript('window.__start()', true).catch(() => {})
  const out = await measureDns(async () => view.webContents.executeJavaScript('window.__dns || null', true))
  win.contentView.removeChildView(view)
  view.webContents.close()
  return { ...out, tag }
}

/**
 * Whether the catcher sees a lookup of `ses`, asked right after the resolver and the certificate rule were set: an ask that
 * ends without having reached it (they had not taken hold yet) is made again under another name, for 30 s at most. Every
 * ask is over before this ends, so none arrives in a place measured later. `asks`: how each ended, for a failure's message.
 */
async function lookupSeen(key: string, ses: Session): Promise<{ seen: boolean; asks: string[] }> {
  const from = Date.now()
  const asks: string[] = []
  const ends: Array<Promise<unknown>> = []
  let seen = false
  while (!seen && Date.now() - from < 30_000) {
    const name = `control-${key}-${asks.length + 1}.leak.test`
    // The catcher notes a name before it answers: once the ask has ended, it was seen or never will be.
    const ended = ses.resolveHost(name).then(() => 'answered', (error: unknown) => (error instanceof Error ? error.message : String(error)))
    ends.push(ended)
    const how = await Promise.race([ended, wait(10_000).then(() => 'no end in 10 s')])
    seen = names.includes(name)
    asks.push(`${seen ? 'seen' : 'not seen'} at ${Date.now() - from} ms: ${how}`)
    if (!seen) await wait(200)
  }
  await Promise.race([Promise.all(ends), wait(10_000)])
  return { seen, asks }
}

async function run() {
  const listening = await catchers()
  // Always: without the catcher (no openssl) every lookup then fails here instead of reaching the real resolver.
  app.configureHostResolver({ enableBuiltInResolver: true, secureDnsMode: 'secure', secureDnsServers: [`https://127.0.0.1:${cfg.doh}/dns-query`] })
  // The DoH catcher's certificate is ours; Chromium is told to accept it (and only it) on each session.
  const acceptDoh = (ses: Session) => ses.setCertificateVerifyProc((req, callback) => callback(req.hostname === '127.0.0.1' ? 0 : -3))
  acceptDoh(session.defaultSession)
  acceptDoh(session.fromPartition(ROOM_PARTITION))
  acceptDoh(session.fromPartition(CONTROL_PARTITION))
  // Positive control for the DNS catcher: a lookup made by the app itself on each session.
  names = []
  const control: Record<string, boolean> = {}
  const controlAsks: Record<string, string[]> = {}
  for (const [key, ses] of [['default', session.defaultSession], ['room', session.fromPartition(ROOM_PARTITION)]] as const) {
    stage = `dns control ${key}`
    const { seen, asks } = await lookupSeen(key, ses)
    control[key] = seen
    controlAsks[key] = asks
  }

  fs.mkdirSync(appDir, { recursive: true })
  fs.mkdirSync(path.join(dir, 'app', 'dist'), { recursive: true })
  fs.writeFileSync(path.join(appDir, 'preload.js'), "require('electron').contextBridge.exposeInMainWorld('electronAPI', { marker: 'acb' })\n")
  // The app's page with the app's own CSP (client/index.html), which lets it frame acb-plugin:.
  const indexHtml = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8')
  const csp = /<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(indexHtml)?.[0] ?? ''
  fs.writeFileSync(path.join(dir, 'app', 'dist', 'index.html'), `<!doctype html><html><head><meta charset="utf-8">${csp}</head><body><p>app</p></body></html>`)
  const win = new BrowserWindow({ show: true, width: 900, height: 400, webPreferences: pages.webPreferences() })
  keepAppPageInWindow(win.webContents, pages.page())
  await win.loadFile(path.join(dir, 'app', 'dist', 'index.html'))

  const result: Record<string, unknown> = { electron: process.versions.electron, chrome: process.versions.chrome, lan: cfg.lan, mdnsListening: listening.mdnsListening, dohListening: listening.dohListening, dnsControl: control, dnsControlAsks: controlAsks, windows: 0 }
  Object.assign(partial, result)
  stage = 'plugin'
  if (cfg.places.includes('plugin')) partial.plugin = result.plugin = await placePlugin(win)
  stage = 'room'
  if (cfg.places.includes('room')) partial.room = result.room = await placeRoom(win, false)
  stage = 'room2'
  if (cfg.places.includes('room2')) result.room2 = await placeRoom(win, true)
  // The control page runs in a harness run of its own (the test's first): after it, no lookup reached the catcher for
  // the rest of the run (measured), and at the end of a full run, after the DNS routes' burst, its own TURN name and
  // TURN over TCP to the LAN address once never reached their catchers (macos-15 runner, 2026-12-18).
  // `dns`: every DNS place; `dnsctl`: the session without guards only (the control run, without the Blink settings).
  if (cfg.places.includes('dns') || cfg.places.includes('dnsctl')) {
    const dns: Record<string, unknown> = {}
    const all = cfg.places.includes('dns')
    stage = 'dns plugin'
    if (all) dns.dplug = await placePluginDns(win)
    for (const tag of all ? DNS_ROOM_TAGS : ['dctl'] as const) {
      stage = `dns ${tag}`
      dns[tag] = await placeDns(win, tag)
    }
    stage = 'dns late'
    dns.dlate = await placeDnsLate(win, 'dlate')
    result.dns = dns
  }
  stage = 'rtcchild'
  if (cfg.places.includes('rtcchild')) { result.rtcchild = await placeRtcChild(win, false); result.rtcchildsub = await placeRtcChild(win, true) }
  stage = 'control'
  if (cfg.places.includes('control')) result.control = await placeRoom(win, false, true)
  result.windows = BrowserWindow.getAllWindows().length
  result.console = consoleLines
  result.exitsClosed = partial.exitsClosed
  result.servedEarly = partial.servedEarly
  listening.close()
  writeResult(result)
  app.exit(0)
}

/** The pages' console (a probe page that does not run says why). */
const consoleLines: string[] = []
app.on('web-contents-created', (_e, contents) => { contents.on('console-message', event => { if (consoleLines.length < 60) consoleLines.push(String(event.message).slice(0, 300)) }) })
app.whenReady().then(run).catch(fail)
