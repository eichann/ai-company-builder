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
import { app, BrowserWindow, session, WebContentsView, type Session, type WebContents } from 'electron'
import { createHash } from 'node:crypto'
import dgram from 'node:dgram'
import fs from 'node:fs'
import https from 'node:https'
import net from 'node:net'
import path from 'node:path'
import { closeAppSessionExits, createAppPages, guardEverySession, keepAppPageInWindow, registerLocalFileScheme, servePluginFiles } from '../../electron/electron-adapter'
import { docProxyScript } from '../../electron/doc-view'
import { startRefusingProxy } from '../../electron/browser-window'
import { createPluginFileServer } from '../../electron/features/plugins/protocol'
import { pluginFrameCsp } from '../../shared/plugin-bridge'
import { pluginFingerprintV2Listing } from '../../../shared/core/plugin-fingerprint'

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
  /** A loopback TCP listener for preconnect alone (lo4 is TURN's). */
  lo4pre: number
}

app.commandLine.appendSwitch('host-rules', Object.entries(cfg.named).map(([n, p]) => `MAP ${n}.test 127.0.0.1:${p}`).join(', '))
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
setTimeout(() => fail(new Error('the harness timed out')), 170_000)

/** Everything that reached a catcher, by probe. `carried`: the payload held the page's secret. */
interface Hit { count: number; carried: boolean; from: string[] }
let hits: Record<string, Hit> = {}
let names: string[] = []
const hit = (key: string, data?: Buffer, from?: string) => {
  const h = (hits[key] ??= { count: 0, carried: false, from: [] })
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
    const s = https.createServer({ cert: fs.readFileSync(cfg.dohCert), key: fs.readFileSync(cfg.dohKey) }, (req, res) => {
      const answer = (q: Buffer) => {
        const name = questionName(q)
        if (name) names.push(name)
        res.writeHead(200, { 'Content-Type': 'application/dns-message' })
        res.end(nxdomain(q))
      }
      if (req.method === 'POST') {
        const parts: Buffer[] = []
        req.on('data', c => parts.push(c))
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

const PAGE = '<!doctype html><html><head><meta charset="utf-8"><script src="probe.js"></script></head><body><p>probe</p></body></html>'
// The probe script runs from <head>; the body exists by the time its async part appends.
const pageWithDeferredScript = PAGE.replace('<script src="probe.js">', '<script src="probe.js" defer>')

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')

async function measure(read: () => Promise<Record<string, unknown> | null>, leave: () => Promise<unknown>) {
  let r: Record<string, unknown> | null = null
  for (let i = 0; i < 150 && !(r && r.done); i++) { await wait(100); r = await Promise.race([read().catch(() => null), wait(1000).then(() => null)]) }
  stage += ' (page read)'
  // ICE checks repeat for seconds; gathering and TURN allocation take a little.
  await wait(4000)
  const left = await Promise.race([leave().catch(e => String(e)), wait(2000).then(() => 'no answer')])
  await wait(2000)
  return { page: r, left }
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

async function placePlugin(win: BrowserWindow) {
  partial.servedEarly = await servedEarly
  partial.exitsClosed = await exitsClosed
  await wait(200)
  hits = {}; names = []
  const loaded = new Promise<void>(resolve => {
    const onFrame = (_e: unknown, isMain: boolean) => { if (!isMain) { win.webContents.off('did-frame-finish-load', onFrame); resolve() } }
    win.webContents.on('did-frame-finish-load', onFrame)
  })
  // As PluginFrame.tsx renders it.
  await win.webContents.executeJavaScript(`(() => { const f = document.createElement('iframe'); f.src = 'acb-plugin://probe/1.0.0/ui/index.html'; f.sandbox = 'allow-scripts'; f.allow = ''; f.referrerPolicy = 'no-referrer'; f.style.cssText = 'width:400px;height:300px'; document.body.appendChild(f); return true })()`)
  await Promise.race([loaded, wait(10_000)])
  const frame = () => win.webContents.mainFrame.frames.find(f => f.url.startsWith('acb-plugin:'))
  const out = await measure(
    async () => (await frame()?.executeJavaScript('window.__r || null')) ?? null,
    async () => frame()?.executeJavaScript('window.__leave()'),
  )
  return { ...out, frameUrl: frame()?.url ?? win.webContents.mainFrame.frames.map(f => f.url).join(','), hits, names: [...names] }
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
  const body: Record<string, [string, string]> = {
    'index.html': [pageWithDeferredScript, 'text/html; charset=utf-8'],
    'probe.js': [probeScript('room'), 'text/javascript; charset=utf-8'],
    'index2.html': [pageWithDeferredScript.replace('probe.js', 'probe2.js'), 'text/html; charset=utf-8'],
    'probe2.js': [probeScript('room2'), 'text/javascript; charset=utf-8'],
    'index3.html': [pageWithDeferredScript.replace('probe.js', 'probe3.js'), 'text/html; charset=utf-8'],
    'probe3.js': [probeScript('control'), 'text/javascript; charset=utf-8'],
    'sw.js': ['', 'text/javascript; charset=utf-8'],
  }
  ses.protocol.handle('file', () => new Response('Not found', { status: 404 }))
  const serve = (request: Request) => {
    const u = new URL(request.url)
    const file = body[u.pathname.slice(1)]
    if (u.host !== ROOM_TOKEN || !file) return new Response('Not found', { status: 404 })
    return new Response(file[0], { headers: { 'Content-Type': file[1], 'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-DNS-Prefetch-Control': 'off', 'Access-Control-Allow-Origin': 'null' } })
  }
  ses.protocol.handle(ROOM_SCHEME, serve)
  // The positive control: the same page and CSP on a session with none of the room's guards.
  session.fromPartition(CONTROL_PARTITION).protocol.handle(ROOM_SCHEME, serve)
  return ses
}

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
  hits = {}; names = []
  const preload = path.join(dir, 'room-preload.js')
  fs.writeFileSync(preload, `require('electron').contextBridge.executeInMainWorld({ func: () => { for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCIceTransport']) delete globalThis[k] } })\n`)
  const view = new WebContentsView({ webPreferences: { partition: control ? CONTROL_PARTITION : ROOM_PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false, navigateOnDragDrop: false, ...(noWebRtc ? { preload } : {}) } })
  const page = `${ROOM_SCHEME}://${ROOM_TOKEN}/${control ? 'index3.html' : noWebRtc ? 'index2.html' : 'index.html'}`
  if (!control) guardRoom(view.webContents, page)
  win.contentView.addChildView(view)
  view.setBounds({ x: 420, y: 0, width: 400, height: 300 })
  await view.webContents.loadURL(page).catch(() => {})
  const js = (code: string) => view.webContents.executeJavaScript(code, true)
  const out = await measure(async () => js('window.__r || null'), async () => js('window.__leave()'))
  const url = view.webContents.getURL()
  win.contentView.removeChildView(view)
  view.webContents.close()
  return { ...out, frameUrl: url, hits, names: [...names] }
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
  for (const [key, ses] of [['default', session.defaultSession], ['room', session.fromPartition(ROOM_PARTITION)]] as const) {
    stage = `dns control ${key}`
    await Promise.race([ses.resolveHost(`control-${key}.leak.test`).catch(() => null), wait(5000)])
    control[key] = names.includes(`control-${key}.leak.test`)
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

  const result: Record<string, unknown> = { electron: process.versions.electron, chrome: process.versions.chrome, lan: cfg.lan, mdnsListening: listening.mdnsListening, dohListening: listening.dohListening, dnsControl: control, windows: 0 }
  Object.assign(partial, result)
  stage = 'plugin'
  if (cfg.places.includes('plugin')) partial.plugin = result.plugin = await placePlugin(win)
  stage = 'room'
  if (cfg.places.includes('room')) partial.room = result.room = await placeRoom(win, false)
  stage = 'room2'
  if (cfg.places.includes('room2')) result.room2 = await placeRoom(win, true)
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
