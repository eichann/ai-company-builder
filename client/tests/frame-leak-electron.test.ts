/**
 * What a page of code nobody reviewed can send out of the computer, in a real Electron (design 「自分専用の画面」
 * stage 0; plugin-frame.md "What leaves the computer"). Two places: today's business-plugin frame (`acb-plugin://`
 * in an iframe of the main window) and a prototype of the separate room for member screens (a view on an
 * in-memory partition of its own with doc-view.ts's guards). Local catchers stand for the internet and the LAN:
 * TCP by name (host-rules), by loopback address and by this computer's LAN address; UDP for STUN, TURN and ICE
 * checks; the mDNS group; and a DNS-over-HTTPS server that records every name the resolver looks up.
 * Runs where a window can be made: macOS (CI "Client tests 2/2 (macOS)"), or Linux with a display.
 */
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import dgram from 'node:dgram'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeTempDir, stopWithTempDirs } from '../../shared/testing/temp-dirs'
import type { Config } from './frame-leak-harness/main'

const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const canRun = process.platform === 'darwin' || (process.platform === 'linux' && !!process.env.DISPLAY)

/** `at`: ms from asking for the place's page to the catcher's first catch. */
interface Hit { count: number; carried: boolean; from: string[]; at: number }
/** `nameAt`: ms from asking for the page to a name's first lookup; `watched`: to leaving the page. */
interface Place { page: Record<string, unknown> | null; left: unknown; frameUrl: string; hits: Record<string, Hit>; names: string[]; nameAt: Record<string, number>; readAt: number; watched: number }
interface Result {
  error?: string
  exitsClosed: boolean
  servedEarly: { status: number; afterExitsClosed: boolean | string | null }
  lan: string | null
  mdnsListening: boolean
  dohListening: boolean
  dnsControl: Record<string, boolean>
  windows: number
  plugin: Place
  room: Place
  room2: Place
  control: Place
  /** The DNS routes by place: `dplug` today's plugin frame, `dctl` a session without guards, `droom` the room as built, `dlate` after the web preferences changed. */
  dns: Record<string, DnsPlace>
  /** WebRTC in a srcdoc child frame of a view whose preload takes WebRTC away: without and with `nodeIntegrationInSubFrames`. */
  rtcchild: { page: Record<string, unknown> | null; names: string[] }
  rtcchildsub: { page: Record<string, unknown> | null; names: string[] }
}
interface DnsPlace { routes: Record<string, unknown> | null; names: string[]; staticShown?: boolean; staticStatus?: number; staticNames?: string[]; navNames?: string[]; navRan?: Record<string, unknown>; specNames?: string[] }

function freeTcp(host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.listen(0, host, () => {
      const { port } = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
    server.on('error', reject)
  })
}
function freeUdp(type: 'udp4' | 'udp6', host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket(type)
    socket.on('error', reject)
    socket.bind(0, host, () => {
      const { port } = socket.address()
      socket.close(() => resolve(port))
    })
  })
}
const lanAddress = (): string | null => {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) return a.address
  }
  return null
}

let result: Result
/** The same harness without the app's Blink settings: the positive control of the DNS guard. */
let withoutSettings: Result
/** The positive control (the same page on a session without guards), measured in a harness run of its own. */
let control: Place
/** How long (ms from asking for its page) the control took to reach the last catcher the guard tests rely on. */
let controlNeeded = 0

/** The control must reach these catchers (`udp:` / `tcp:` keys) for the plugin frame's and the room's checks to mean anything. */
const controlHits = (lan: boolean) => ['udp:stun', 'udp:ice', 'tcp:turn', 'tcp:lo4', ...(lan ? ['udp:stunlan', 'tcp:lan'] : [])]
/** …and make the resolver look up these names (the DNS checks). */
const CONTROL_NAMES = ['stunname-secret-control.leak.test', 'turnname-secret-control.leak.test']

before(async () => {
  if (!canRun) return
  // The control first, alone: at the end of a full run (after the DNS routes' burst of lookups) its TURN name and its
  // TURN over TCP to the LAN address once never reached their catchers on the macos-15 runner (2026-12-18); and the
  // places measured after the control page got no lookup through. Run alone it waits (bounded) for each catcher.
  control = (await runHarness(true, ['control'], 0, 'control')).control
  const times = [...controlHits(!!lanAddress()).map(k => control.hits[k]?.at), ...CONTROL_NAMES.map(n => control.nameAt?.[n])]
  controlNeeded = Math.max(0, ...times.filter((t): t is number => typeof t === 'number'))
  // Each guarded place is watched at least twice as long as the control needed (never less than the harness's usual watch).
  const places = (process.env.FRAME_LEAK_PLACES ?? 'plugin,room,room2,dns,rtcchild').split(',').filter(p => p !== 'control')
  result = await runHarness(true, places, 2 * controlNeeded + 1000)
  withoutSettings = await runHarness(false, ['dnsctl'], 0, 'without')
})

async function runHarness(blinkSettings: boolean, places: string[], watchMs: number, keepAs?: string): Promise<Result> {
  const dir = fs.realpathSync(makeTempDir('acb-frame-leak-'))
  // The DNS-over-HTTPS catcher's own certificate (openssl is on macOS and Linux runners).
  let dohCert: string | null = path.join(dir, 'doh.crt')
  let dohKey: string | null = path.join(dir, 'doh.key')
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', dohKey, '-out', dohCert, '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' })
  } catch { dohCert = null; dohKey = null }
  const named: Record<string, number> = {}
  for (const n of ['fetch', 'xhr', 'ws', 'es', 'beacon', 'img', 'script', 'style', 'cssimg', 'font', 'media', 'preconnect', 'dnsprefetch', 'preload', 'prefetch', 'turn', 'turns', 'popup', 'anchor', 'ping', 'form', 'top', 'refresh', 'nav']) named[n] = await freeTcp('127.0.0.1')
  const lan = lanAddress()
  const config: Config = {
    named,
    lo4: await freeTcp('127.0.0.1'),
    lo6: await freeTcp('::1'),
    lo4pre: await freeTcp('127.0.0.1'),
    appSessionGuarded: process.env.FRAME_LEAK_UNGUARDED !== '1',
    udp4: { stun: await freeUdp('udp4', '127.0.0.1'), turnudp: await freeUdp('udp4', '127.0.0.1'), ice: await freeUdp('udp4', '127.0.0.1') },
    udp6: { stun6: await freeUdp('udp6', '::1'), ice6: await freeUdp('udp6', '::1') },
    lan,
    lanTcp: await freeTcp('0.0.0.0'),
    lanIceTcp: await freeTcp('0.0.0.0'),
    lanUdp: { stunlan: await freeUdp('udp4', '0.0.0.0'), icelan: await freeUdp('udp4', '0.0.0.0') },
    doh: await freeTcp('127.0.0.1'),
    dohCert,
    dohKey,
    places,
    blinkSettings,
    watchMs,
    controlExpects: { hits: controlHits(!!lan), names: CONTROL_NAMES },
  }
  const electron = createRequire(import.meta.url)('electron') as string
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(electron, [path.join(clientDir, 'tests/frame-leak-harness/main.ts')], {
      cwd: clientDir,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '', NODE_OPTIONS: '--import tsx', FRAME_LEAK_DIR: dir, FRAME_LEAK_CONFIG: JSON.stringify(config) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    stopWithTempDirs(child)
    let out = ''
    let err = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { err += chunk })
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 310_000)
    child.on('exit', () => { clearTimeout(timer); if (timedOut) reject(new Error(`the Electron harness did not finish:\n${out}\n${err.slice(-4000)}`)); else resolve(`${out}\n${err.slice(-4000)}`) })
  })
  const resultFile = path.join(dir, 'result.json')
  const text = fs.existsSync(resultFile) ? fs.readFileSync(resultFile, 'utf8') : null
  if (process.env.FRAME_LEAK_KEEP) fs.writeFileSync(`${process.env.FRAME_LEAK_KEEP}${keepAs ? `.${keepAs}` : ''}`, text ?? output)
  fs.rmSync(dir, { recursive: true, force: true })
  assert.ok(text !== null, `no result from the Electron harness:\n${output}`)
  const parsed = JSON.parse(text) as Result
  assert.equal(parsed.error, undefined, parsed.error)
  return parsed
}

const skip = canRun ? false : 'needs a window (macOS, or Linux with a display)'

/** What reached a catcher, by catcher (`tcp:<name>`, `udp:<name>`, `mdns`). */
const reached = (place: Place) => Object.keys(place.hits).sort()
/** TURN over TCP to 127.0.0.1 / ::1: Chromium never proxies loopback (doc-frame.md "Not protected: Loopback"). */
const LOOPBACK_ONLY = ['tcp:lo4', 'tcp:lo6']

/** What the control caught and when, for a failure's message: a missing catcher then says what did arrive. */
const controlSeen = () => JSON.stringify({ readAt: control.readAt, watched: control.watched, hits: Object.fromEntries(Object.entries(control.hits).map(([k, h]) => [k, `${h.count}@${h.at}ms`])), names: control.nameAt, lan: lanAddress(), interfaces: Object.entries(os.networkInterfaces()).map(([n, l]) => `${n}:${(l ?? []).map(a => a.address).join('/')}`) })

test('the catchers catch: the same page on a session without guards reaches UDP and TCP catchers, ICE checks carrying its bytes', { skip }, () => {
  const hits = control.hits
  assert.ok(control.page?.done, 'the probe page ran')
  // Every channel the guarded places are checked on, LAN included (CI's Macs have a LAN address): a channel the
  // control does not reach here proves nothing for the guards, so it fails, saying what did arrive.
  if (process.env.CI) assert.ok(lanAddress(), 'no LAN address: the control cannot show the LAN channels')
  for (const key of controlHits(!!lanAddress())) assert.ok(hits[key]?.count > 0, `the control reached ${key}; caught: ${controlSeen()}`)
  assert.equal(hits['udp:ice'].carried, true)
})

test('each guarded place was watched at least as long as the control needed to reach every catcher', { skip }, () => {
  assert.ok(controlNeeded > 0, 'the control reached its catchers')
  for (const [tag, place] of [['plugin', result.plugin], ['room', result.room], ['room2', result.room2]] as const) {
    assert.ok(place.watched >= controlNeeded, `${tag} was watched ${place.watched} ms; the control needed ${controlNeeded} ms: ${controlSeen()}`)
  }
})

test('a plugin frame sends nothing out of the computer: no STUN, ICE check or TURN to any address but loopback, no request', { skip }, () => {
  // The probes ran, WebRTC included: its TURN over TCP to loopback connects (Chromium never proxies loopback).
  assert.ok(result.plugin.page?.done, 'the probe page ran')
  assert.equal(result.plugin.page?.rtc, 'function')
  assert.deepEqual(result.plugin.page?.rtcErrors, [])
  assert.ok(result.plugin.hits['tcp:lo4']?.count > 0, 'TURN over TCP to 127.0.0.1 connected: WebRTC ran')
  // The LAN probes need a LAN address; CI's Macs have one.
  if (process.env.CI) assert.ok(result.lan, 'no LAN address: the LAN probes did not run')
  // Before closeAppSessionExits (measured 2026-12-04): STUN to loopback / ::1 / the LAN address, ICE checks carrying
  // the page's own bytes to each, TURN over UDP, TURN over TCP and TLS to a host by name and to the LAN address.
  assert.equal(result.exitsClosed, true)
  for (const key of reached(result.plugin)) assert.ok(LOOPBACK_ONLY.includes(key), `the plugin frame reached ${key}`)
  for (const [key, hit] of Object.entries(result.plugin.hits)) for (const from of hit.from) assert.match(from, /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/, `${key} from ${from}`)
})

test('a plugin frame\'s requests, navigations and popups are held (CSP, sandbox, navigation lock)', { skip }, () => {
  const page = result.plugin.page!
  assert.ok(page, 'the probe page ran')
  for (const key of ['fetch', 'fetchLoopback', 'fetchDns', 'xhr', 'websocket', 'eventSource', 'serviceWorkerRegister']) assert.equal(page[key], 'refused', key)
  for (const key of ['image', 'imageLoopback', 'imageDns', 'font', 'media']) assert.notEqual(page[key], 'loaded', key)
  assert.match(String(page.serviceWorker), /^threw/)
  assert.deepEqual(result.plugin.left, { popup: 'null', top: 'threw' })
})

test('a plugin\'s page is served only once the app session\'s exits are closed', { skip }, () => {
  assert.deepEqual(result.servedEarly, { status: 200, afterExitsClosed: true })
})

test('the room prototype (own in-memory session, refusing proxy, request hook, WebRTC policy) reaches loopback at most', { skip }, () => {
  assert.ok(result.room.page?.done, 'the probe page ran')
  assert.equal(result.room.page?.rtc, 'function')
  for (const key of reached(result.room)) assert.ok(LOOPBACK_ONLY.includes(key), `the room reached ${key}`)
})

test('the room without WebRTC constructors (taken away by its preload) reaches nothing, not even loopback', { skip }, () => {
  assert.ok(result.room2.page?.done, 'the probe page ran')
  assert.equal(result.room2.page?.rtc, 'undefined')
  assert.deepEqual(reached(result.room2), [])
})

// DNS: every name Chromium's resolver looked up, caught by a DNS-over-HTTPS server it was pointed at. A looked-up name
// leaves the computer in real use (the system's resolver asks the name's own server), so it carries data. The app's
// Blink settings (electron-adapter.ts `applyBlinkSettings`: DNS prefetch off, app-wide) close `<link rel=dns-prefetch>`
// by every route below; what stays open (plugin-frame.md "Not protected") is the TURN / STUN server names of an
// RTCPeerConnection, looked up before the WebRTC policy and the proxy apply. Pinned to exactly these, so a new path —
// or one that closed — shows.
/**
 * The names a place looked up, each cut after `.leak.test`: the system resolver may also try a name with a search suffix
 * of the local network (`….leak.test.<suffix>`), which must count as the same name, not slip past the filters.
 */
const exact = (list: readonly string[] | undefined) => (list ?? []).map(n => n.includes('.leak.test.') ? n.slice(0, n.indexOf('.leak.test.') + '.leak.test'.length) : n)
const dnsSkip = (): boolean => !result.dohListening || !withoutSettings.dohListening
const DNS_SKIP_REASON = 'no DNS-over-HTTPS catcher (openssl missing)'

test('DNS: the names each place makes the resolver look up are only WebRTC\'s server names; the catcher sees those', { skip }, t => {
  if (dnsSkip()) { t.skip(DNS_SKIP_REASON); return }
  assert.deepEqual(result.dnsControl, { default: true, room: true }, 'the catcher sees a lookup of each session')
  // The control's run's catcher sees the unguarded page's WebRTC server names (its dns-prefetch name not)…
  for (const name of CONTROL_NAMES) assert.ok(exact(control.names).includes(name), `the control looked up ${name}; caught: ${controlSeen()}`)
  // …and the guarded places' own run's catcher sees each page's TURN name (not protected, plugin-frame.md): it was listening.
  for (const [tag, place] of [['plugin', result.plugin], ['room', result.room]] as const) assert.ok(exact(place.names).includes(`turnname-secret-${tag}.leak.test`), `${tag} looked up its TURN name`)
  const known = (tag: string, webRtc: boolean) => new Set(webRtc ? ['turn.test', 'turns.test', `turnname-secret-${tag}.leak.test`] : [])
  for (const [tag, place, webRtc] of [['plugin', result.plugin, true], ['room', result.room, true], ['room2', result.room2, false], ['control', control, true]] as const) {
    // Only the probes' own names (`.test`): Chromium's own lookups (www.gstatic.com) are not the page's.
    for (const name of exact(place.names).filter(n => n.endsWith('.test'))) assert.ok(known(tag, webRtc).has(name) || (tag === 'control' && name === 'stunname-secret-control.leak.test'), `${tag} looked up ${name}`)
  }
})

// DNS routes: every way we know for a page's script to make the resolver look up a name of its choosing through a link
// element, each with its own name `d-<route>-<place>.leak.test`. Measured 2026-12-04 (Electron 45.2.1).
/** The routes that leak without the app's Blink settings, pinned: a route that opens or closes with an Electron update shows here. */
const LEAKING_ROUTES = ['adjacent', 'attrnode', 'create', 'createns', 'customel', 'domparser', 'domparserxml', 'implroot', 'innerhtml', 'newdocinner', 'otherdoc', 'otherdochtml', 'outerhtml', 'parsehtmlunsafe', 'range', 'rellist', 'setattr', 'sethtmlunsafe', 'shadow', 'shadowhtml', 'srcdoc', 'tamper', 'transient', 'transient2', 'upper', 'xmlinner', 'xslt']
const leaked = (place: DnsPlace, tag: string) => [...new Set(exact(place.names).filter(n => n.startsWith('d-') && n.endsWith(`-${tag}.leak.test`)).map(n => n.slice(2, -`-${tag}.leak.test`.length)))].sort()
/** A place whose routes all ran (a page that never ran would look up nothing, and must not pass for guarded). */
const dnsPlace = (from: Result, tag: string) => {
  const place = from.dns?.[tag]
  assert.ok(place?.routes?.done, `the DNS routes ran in ${tag}`)
  // Each route made its link (`ok`): a route that threw or found its API absent leaks nothing and proves nothing.
  for (const route of LEAKING_ROUTES) assert.equal(place.routes![route], 'ok', `${tag}: the route ${route} ran`)
  return place
}

test('DNS routes, without the app\'s Blink settings (positive control): each route makes the resolver look up the page\'s name, also after the web preferences changed', { skip }, t => {
  if (dnsSkip()) { t.skip(DNS_SKIP_REASON); return }
  const ctl = dnsPlace(withoutSettings, 'dctl')
  assert.deepEqual(leaked(ctl, 'dctl'), LEAKING_ROUTES)
  assert.ok(exact(ctl.staticNames).includes('d-static-dctl.leak.test'), 'a link in the delivered HTML is looked up')
  assert.deepEqual(leaked(dnsPlace(withoutSettings, 'dlate'), 'dlate'), LEAKING_ROUTES)
})

test('DNS routes, with the app\'s Blink settings: no route and no link in the delivered HTML makes the resolver look up a name — plugin frame, room, a session without guards', { skip }, t => {
  if (dnsSkip()) { t.skip(DNS_SKIP_REASON); return }
  for (const tag of ['dplug', 'droom', 'dctl']) {
    const place = dnsPlace(result, tag)
    assert.deepEqual(leaked(place, tag), [], tag)
    assert.deepEqual(exact(place.staticNames).filter(n => n.endsWith('.test')), [], `${tag}: the delivered HTML's link`)
  }
  assert.equal(result.dns.dplug.staticShown, true, 'the plugin frame showed the page with the link')
  assert.equal(result.dns.droom.staticStatus, 200, 'the room served the page with the link')
  // The setting holds after the web preferences changed (theme, zoom, background throttling), with names never looked up before.
  assert.deepEqual(leaked(dnsPlace(result, 'dlate'), 'dlate'), [])
})

test('DNS: navigations a page starts (anchor click, meta refresh, location, window.open) look nothing up in the plugin frame or the room; the unguarded session does', { skip }, t => {
  if (dnsSkip()) { t.skip(DNS_SKIP_REASON); return }
  // Exact names only: the system resolver may also try them with a search suffix of the local network.
  const navs = (place: DnsPlace) => [...new Set(exact(place.navNames).filter(n => n.startsWith('d-nav') && n.endsWith('.leak.test')))].sort()
  assert.deepEqual(navs(result.dns.dplug), [])
  assert.deepEqual(result.dns.dplug.navRan, { navanchor: true, navrefresh: true, navloc: true, navopen: true }, 'each navigation was started in the plugin frame')
  assert.deepEqual(navs(result.dns.droom), [])
  assert.deepEqual(result.dns.droom.navRan, { navanchor: true, navrefresh: true, navloc: true, navopen: true }, 'each navigation was started')
  // window.open opens nothing even without guards (no user gesture): it has no positive control here.
  assert.deepEqual(navs(result.dns.dctl), ['d-navanchor-dctl.leak.test', 'd-navloc-dctl.leak.test', 'd-navrefresh-dctl.leak.test'])
  // Speculation rules (inline, as the HTML viewer allows): nothing, even without guards (an opaque, non-HTTP origin).
  for (const tag of ['dctl', 'droom']) assert.deepEqual(exact(result.dns[tag].specNames).filter(n => n.endsWith('.test')), [], tag)
})

test('WebRTC in a child frame: a srcdoc frame\'s own script keeps RTCPeerConnection unless the preload runs in subframes (the room needs nodeIntegrationInSubFrames)', { skip }, t => {
  if (dnsSkip()) { t.skip(DNS_SKIP_REASON); return }
  assert.ok(result.rtcchild.page?.done && result.rtcchildsub.page?.done, 'the pages ran')
  assert.ok(exact(result.rtcchild.names).includes('turnname-srcdoc.leak.test'), 'without subframes, the child frame looked up its TURN server name')
  assert.deepEqual(exact(result.rtcchildsub.names).filter(n => n.endsWith('.test')), [])
})
