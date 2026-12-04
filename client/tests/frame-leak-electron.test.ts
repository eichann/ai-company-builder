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
import { screenHtmlAllowed } from './frame-leak-harness/dns-guard'

const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const canRun = process.platform === 'darwin' || (process.platform === 'linux' && !!process.env.DISPLAY)

interface Hit { count: number; carried: boolean; from: string[] }
interface Place { page: Record<string, unknown> | null; left: unknown; frameUrl: string; hits: Record<string, Hit>; names: string[] }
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
  /** The DNS routes (stage 5-0) by place: `dplug` today's plugin frame, `dctl` no guards, `droom` the room as built, `dguard` with the DNS guard, `px*` session proxies. */
  dns: Record<string, DnsPlace>
}
interface DnsPlace { routes: Record<string, unknown> | null; names: string[]; staticStatus?: number; staticNames?: string[] }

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

before(async () => {
  if (!canRun) return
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
    places: (process.env.FRAME_LEAK_PLACES ?? 'plugin,room,room2,control,dns').split(','),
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
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 260_000)
    child.on('exit', () => { clearTimeout(timer); if (timedOut) reject(new Error(`the Electron harness did not finish:\n${out}\n${err.slice(-4000)}`)); else resolve(`${out}\n${err.slice(-4000)}`) })
  })
  const resultFile = path.join(dir, 'result.json')
  const text = fs.existsSync(resultFile) ? fs.readFileSync(resultFile, 'utf8') : null
  if (process.env.FRAME_LEAK_KEEP) fs.writeFileSync(process.env.FRAME_LEAK_KEEP, text ?? output)
  fs.rmSync(dir, { recursive: true, force: true })
  assert.ok(text !== null, `no result from the Electron harness:\n${output}`)
  result = JSON.parse(text) as Result
  assert.equal(result.error, undefined, result.error)
})

const skip = canRun ? false : 'needs a window (macOS, or Linux with a display)'

/** What reached a catcher, by catcher (`tcp:<name>`, `udp:<name>`, `mdns`). */
const reached = (place: Place) => Object.keys(place.hits).sort()
/** TURN over TCP to 127.0.0.1 / ::1: Chromium never proxies loopback (doc-frame.md "Not protected: Loopback"). */
const LOOPBACK_ONLY = ['tcp:lo4', 'tcp:lo6']

test('the catchers catch: the same page on a session without guards reaches UDP and TCP catchers, ICE checks carrying its bytes', { skip }, () => {
  const hits = result.control.hits
  assert.ok(result.control.page?.done, 'the probe page ran')
  for (const key of ['udp:stun', 'udp:ice', 'tcp:turn', 'tcp:lo4']) assert.ok(hits[key]?.count > 0, `the control reached ${key}`)
  assert.equal(hits['udp:ice'].carried, true)
  if (result.lan) for (const key of ['udp:stunlan', 'tcp:lan']) assert.ok(hits[key]?.count > 0, `the control reached ${key}`)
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
// leaves the computer in real use (the system's resolver asks the name's own server), so it carries data. Not closed
// (plugin-frame.md "Not protected"): `<link rel=dns-prefetch>` (no CSP directive, no Electron switch) and the TURN / STUN
// server names of an RTCPeerConnection (looked up before the WebRTC policy and the proxy apply). Pinned to exactly
// these, so a new path — or one that closed — shows here.
const dnsSkip = (): boolean => !result.dohListening
test('DNS: the names each place makes the resolver look up are only the known ones', { skip }, t => {
  if (dnsSkip()) { t.skip('no DNS-over-HTTPS catcher (openssl missing)'); return }
  assert.deepEqual(result.dnsControl, { default: true, room: true }, 'the catcher sees a lookup of each session')
  // Without guards, the same page's WebRTC server names and its dns-prefetch name are seen too.
  for (const name of ['dnspf-secret-control.leak.test', 'stunname-secret-control.leak.test', 'turnname-secret-control.leak.test']) assert.ok(result.control.names.includes(name), `the control looked up ${name}`)
  const known = (tag: string, webRtc: boolean) => new Set([`dnspf-secret-${tag}.leak.test`, ...(webRtc ? ['turn.test', 'turns.test', `turnname-secret-${tag}.leak.test`] : [])])
  for (const [tag, place, webRtc] of [['plugin', result.plugin, true], ['room', result.room, true], ['room2', result.room2, false]] as const) {
    // Only the probes' own names (`.test`): Chromium's own lookups (www.gstatic.com) are not the page's.
    for (const name of place.names.filter(n => n.endsWith('.test'))) assert.ok(known(tag, webRtc).has(name), `${tag} looked up ${name}`)
  }
})

// DNS routes (design 「自分専用の画面」 stage 5-0): every way we know for a page's script to make the resolver look up a
// name of its choosing, each with its own name `d-<route>-<place>.leak.test`. Measured 2026-12-04 (Electron 45.2.1).
/** The routes that leak with no guard, pinned: a route that opens or closes with an Electron update shows here. */
const LEAKING_ROUTES = ['adjacent', 'attrnode', 'create', 'createns', 'customel', 'domparser', 'domparserxml', 'implroot', 'innerhtml', 'newdocinner', 'otherdoc', 'otherdochtml', 'outerhtml', 'parsehtmlunsafe', 'range', 'rellist', 'setattr', 'sethtmlunsafe', 'shadow', 'shadowhtml', 'srcdoc', 'tamper', 'upper', 'xmlinner', 'xslt']
/** What each part of the guard alone holds: measured with that part left out (`dgnocsp`, `dgnopre`, `dgnohtml`). */
const HELD_BY_TRUSTED_TYPES = ['adjacent', 'domparser', 'innerhtml', 'newdocinner', 'otherdochtml', 'outerhtml', 'parsehtmlunsafe', 'range', 'sethtmlunsafe', 'shadowhtml', 'tamper', 'upper', 'xmlinner']
const HELD_BY_PRELOAD = ['attrnode', 'create', 'createns', 'customel', 'implroot', 'otherdoc', 'rellist', 'setattr', 'shadow', 'xslt']
const leaked = (place: DnsPlace, tag: string) => [...new Set(place.names.filter(n => n.startsWith('d-') && n.endsWith(`-${tag}.leak.test`)).map(n => n.slice(2, -`-${tag}.leak.test`.length)))].sort()
const dnsPlace = (tag: string) => {
  const place = result.dns?.[tag]
  assert.ok(place?.routes?.done, `the DNS routes ran in ${tag}`)
  return place
}

test('DNS routes: without guards, each of these routes makes the resolver look up the page\'s name (positive control)', { skip }, t => {
  if (dnsSkip()) { t.skip('no DNS-over-HTTPS catcher (openssl missing)'); return }
  const ctl = dnsPlace('dctl')
  assert.deepEqual(leaked(ctl, 'dctl'), LEAKING_ROUTES)
  assert.ok(ctl.staticNames?.includes('d-static-dctl.leak.test'), 'a link in the delivered HTML is looked up')
})

test('DNS routes: today\'s plugin frame and the room as built (the HTML viewer\'s guards) leak every one of them — the open exit', { skip }, t => {
  if (dnsSkip()) { t.skip('no DNS-over-HTTPS catcher (openssl missing)'); return }
  // plugin-frame.md / doc-frame.md "Not protected": the guard below needs a preload and Trusted Types in the frame.
  assert.deepEqual(leaked(dnsPlace('dplug'), 'dplug'), LEAKING_ROUTES)
  const room = dnsPlace('droom')
  assert.deepEqual(leaked(room, 'droom'), LEAKING_ROUTES)
  assert.ok(room.staticNames?.includes('d-static-droom.leak.test'))
})

test('DNS routes: no session proxy (fixed http, socks5, loopback not bypassed, direct) keeps a dns-prefetch name from the resolver', { skip }, t => {
  if (dnsSkip()) { t.skip('no DNS-over-HTTPS catcher (openssl missing)'); return }
  for (const tag of ['pxhttp', 'pxsocks', 'pxbypass', 'pxdirect']) {
    const place = dnsPlace(tag)
    assert.deepEqual(leaked(place, tag), ['create'], tag)
    assert.ok(place.staticNames?.includes(`d-static-${tag}.leak.test`), tag)
  }
})

test('the DNS guard (no link in the delivered HTML, Trusted Types with only its default policy, the preload) leaves no route', { skip }, t => {
  if (dnsSkip()) { t.skip('no DNS-over-HTTPS catcher (openssl missing)'); return }
  const guarded = dnsPlace('dguard')
  assert.deepEqual(leaked(guarded, 'dguard'), [])
  assert.equal(guarded.staticStatus, 404, 'HTML naming a link is not served')
  assert.deepEqual(guarded.staticNames?.filter(n => n.endsWith('.test')), [])
  for (const route of LEAKING_ROUTES) assert.match(String(guarded.routes![route]), /^(threw |absent$)/, route)
  // Frames are refused (another realm would have the untouched DOM), even those that leak nothing without the guard.
  for (const route of ['iframeparent', 'object']) assert.match(String(guarded.routes![route]), /^threw TypeError/, route)
})

test('the DNS guard: each part is needed — without it, the routes it alone holds leak again', { skip }, t => {
  if (dnsSkip()) { t.skip('no DNS-over-HTTPS catcher (openssl missing)'); return }
  const noHtml = dnsPlace('dgnohtml')
  assert.deepEqual(leaked(noHtml, 'dgnohtml'), [])
  assert.ok(noHtml.staticNames?.includes('d-static-dgnohtml.leak.test'), 'without the HTML check, a link in the HTML is looked up')
  // Without Trusted Types, the preload alone does not see a string turned into HTML.
  assert.deepEqual(leaked(dnsPlace('dgnocsp'), 'dgnocsp'), HELD_BY_TRUSTED_TYPES)
  // Without the preload: no default policy, so Trusted Types refuses every string, but the DOM's own routes are open.
  assert.deepEqual(leaked(dnsPlace('dgnopre'), 'dgnopre'), HELD_BY_PRELOAD)
})

test('screenHtmlAllowed: a link or frame tag anywhere (any ASCII case), or text that is not UTF-8, is refused', () => {
  const ok = (s: string) => screenHtmlAllowed(new TextEncoder().encode(s))
  assert.equal(ok('<!doctype html><title>x</title><style>@import url(_acb/tokens.css)</style><script src="a.js"></script>'), true)
  for (const bad of ['<LiNk rel=stylesheet href=a.css>', '<!-- <link> -->', '<iframe srcdoc=x>', '<FRAMESET>', '<object data=x>', '<embed src=x>', '<script>"<link"</script>']) assert.equal(ok(bad), false, bad)
  // UTF-16 with its byte-order mark: the mark would win over the served charset, and `<link` would not be seen.
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<link rel=dns-prefetch href=//x.example>', 'utf16le')])
  assert.equal(screenHtmlAllowed(utf16), false)
})
