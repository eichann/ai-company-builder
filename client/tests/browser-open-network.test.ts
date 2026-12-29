/**
 * What a site's window reaches (owner decision 2026-12-29). The person browses any public https address, as a login moves
 * where it moves. While the AI operates, the window stays on the site, reads the page's parts from any public host and
 * sends only to the site. This computer and private networks are refused in both, by name (shared/browser-operation.ts)
 * and by the very address connected to (electron/browser-public-proxy.ts). Each line here fails when its refusal goes.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import type { BrowserSiteSetting } from '../../shared/core/browser-operation'
import {
  browserProxyScript, decideWindowRequest, publicHostOf, windowNavigationAllowed,
  type BrowserWindowMode, type BrowserWindowState,
} from '../shared/browser-operation'
import { isPublicAddress, startPublicProxy } from '../electron/browser-public-proxy'

const site: BrowserSiteSetting = { host: 'shop.example.com', level: 'write', assetHosts: [] }
const state = (mode: BrowserWindowMode, over: Partial<BrowserWindowState> = {}): BrowserWindowState =>
  ({ site, mode, aiGateReady: mode === 'ai', helpers: [], ...over })
const person = state('human')
const ai = state('ai')
/** A window opened to show work without sending it: the person's, but it stays with its site. */
const held = state('human', { sockets: false })
const allowed = (s: BrowserWindowState, url: string, method = 'GET', resourceType = 'xhr', fromWindow = true) =>
  decideWindowRequest(s, { url, method, resourceType, fromWindow, pageFrame: true }).allow

const OTHER = 'https://cdn.vendor.net/a'
const INSIDE = [
  'https://localhost/', 'https://app.localhost/', 'https://printer.local/', 'https://git.corp.internal/', 'https://nas.lan/', 'https://router.home.arpa/', 'https://wiki.intranet/',
  'https://127.0.0.1/', 'https://2130706433/', 'https://10.0.0.5/', 'https://[::1]/', 'https://intranet/', 'https://8.8.8.8/',
]

test('page parts: a GET or HEAD of any public host passes for the person and for the AI\'s page', () => {
  for (const s of [person, ai, held]) {
    for (const type of ['image', 'stylesheet', 'font', 'script', 'xhr', 'media', 'other']) {
      for (const method of ['GET', 'HEAD']) assert.equal(allowed(s, OTHER, method, type), true, `${s.mode} ${method} ${type}`)
    }
  }
  assert.equal(allowed(person, OTHER, 'GET', 'subFrame'), true)
})

test('a send to a host that is not the site\'s: the person\'s goes, the AI\'s page and a window showing work are refused', () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'post']) {
    for (const type of ['xhr', 'ping', 'mainFrame', 'subFrame', 'other']) {
      assert.equal(allowed(person, OTHER, method, type), true, `person ${method} ${type}`)
      assert.equal(allowed(ai, OTHER, method, type), false, `ai ${method} ${type}`)
      assert.equal(allowed(held, OTHER, method, type), false, `showing ${method} ${type}`)
    }
  }
})

test('an OPTIONS of the AI\'s page to another host is let ask only when nothing is sent with it and it moves nothing', () => {
  const ask = (type: string, hasBody = false, s = ai) => decideWindowRequest(s, { url: OTHER, method: 'OPTIONS', resourceType: type, fromWindow: true, pageFrame: true, hasBody }).allow
  assert.equal(ask('xhr'), true, 'its headers then decide (isReadPreflight)')
  assert.equal(ask('xhr', true), false)
  assert.equal(ask('mainFrame'), false)
  assert.equal(ask('subFrame'), false)
  assert.equal(ask('xhr', false, held), false, 'a window showing work asks nothing')
})

test('while the AI operates: no move or frame to another host, no WebSocket anywhere, nothing from outside the page', () => {
  assert.equal(allowed(ai, OTHER, 'GET', 'mainFrame'), false)
  assert.equal(allowed(ai, OTHER, 'GET', 'subFrame'), false)
  assert.equal(allowed(ai, 'wss://live.vendor.net/', 'GET', 'webSocket'), false)
  assert.equal(allowed(ai, 'wss://shop.example.com/', 'GET', 'webSocket'), false)
  assert.equal(allowed(ai, OTHER, 'GET', 'xhr', false), false, 'a service worker')
  assert.equal(allowed(person, 'wss://live.vendor.net/', 'GET', 'webSocket'), true)
  assert.equal(allowed(held, 'wss://live.vendor.net/', 'GET', 'webSocket'), false)
  assert.equal(allowed(person, OTHER, 'POST', 'xhr', false), true, 'the person\'s own service worker')
})

test('this computer and private networks are refused by name for everyone, whatever the request', () => {
  for (const url of INSIDE) {
    assert.equal(publicHostOf(url), null, url)
    for (const s of [person, ai]) {
      for (const type of ['image', 'xhr', 'mainFrame']) assert.equal(allowed(s, url, 'GET', type), false, `${s.mode} ${type} ${url}`)
    }
    assert.equal(windowNavigationAllowed(person, url, true), false, url)
  }
  for (const url of ['http://vendor.net/', 'https://vendor.net:8443/', 'https://u:p@vendor.net/', 'file:///etc/passwd', 'ftp://vendor.net/']) {
    assert.equal(allowed(person, url), false, url)
    assert.equal(windowNavigationAllowed(person, url, true), false, url)
  }
})

test('the window moves: the person to any public https address, the AI and a window showing work within the site; the site\'s own limit holds for all', () => {
  for (const mainFrame of [true, false]) {
    assert.equal(windowNavigationAllowed(person, 'https://login.vendor.net/authorize', mainFrame), true)
    assert.equal(windowNavigationAllowed(ai, 'https://login.vendor.net/authorize', mainFrame), false)
    assert.equal(windowNavigationAllowed(held, 'https://login.vendor.net/authorize', mainFrame), false)
  }
  const limited = state('human', { site: { ...site, within: ['/forms/'] } })
  assert.equal(windowNavigationAllowed(limited, 'https://shop.example.com/admin', true), false)
  assert.equal(allowed(limited, 'https://shop.example.com/admin', 'GET', 'mainFrame'), false)
})

test('the window\'s proxy sends unlisted hosts to the public-only proxy and, while sockets are shut, a WebSocket to the refusing one', () => {
  const find = (sockets: boolean) => new Function(`${browserProxyScript(site, 4321, [], sockets, 5555)}; return FindProxyForURL`)() as (url: string, host: string) => string
  assert.equal(find(true)('https://cdn.vendor.net/', 'cdn.vendor.net'), 'PROXY 127.0.0.1:5555')
  assert.equal(find(true)('wss://cdn.vendor.net/', 'cdn.vendor.net'), 'PROXY 127.0.0.1:5555')
  assert.equal(find(false)('wss://cdn.vendor.net/', 'cdn.vendor.net'), 'PROXY 127.0.0.1:4321')
  assert.equal(find(false)('https://shop.example.com/', 'shop.example.com'), 'DIRECT')
})

test('an address is public only when it is one anyone can reach and is not this computer\'s', () => {
  for (const address of ['93.184.216.34', '2606:4700::6810:84e5']) assert.equal(isPublicAddress(address, []), true, address)
  for (const address of ['127.0.0.1', '0.0.0.0', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '224.0.0.1', '::1', '::', 'fe80::1', 'fc00::1', 'fd12::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1', '2002:7f00:1::', 'not an address']) {
    assert.equal(isPublicAddress(address, []), false, address)
  }
  assert.equal(isPublicAddress('2606:4700::1', ['2606:4700::1']), false, 'this computer\'s own')
})

/** A tunnel asked of the proxy: its first answer line, and the socket. */
function ask(port: number, request: string): Promise<{ status: string; socket: net.Socket }> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => { socket.write(`${request}\r\n\r\n`) })
    socket.once('data', data => resolve({ status: data.toString().split('\r\n')[0]!, socket }))
    socket.once('error', reject)
    socket.once('close', () => resolve({ status: 'closed', socket }))
  })
}

/** A proxy whose names lead where `dns` says, and whose connections all reach a local echo, recorded by address. */
async function proxy(dns: Record<string, string[]>) {
  const echo = net.createServer(s => { s.on('error', () => {}); s.pipe(s) })
  await new Promise<void>(resolve => echo.listen(0, '127.0.0.1', resolve))
  const dialled: string[] = []
  const refused: string[] = []
  const looked: string[] = []
  const made = await startPublicProxy({
    lookup: async host => { looked.push(host); return (dns[host] ?? []).map(address => ({ address })) },
    dial: address => { dialled.push(address); return net.connect((echo.address() as net.AddressInfo).port, '127.0.0.1') },
    own: () => ['93.184.216.99'],
    refused: host => { refused.push(host) },
  })
  return { ...made, dialled, refused, looked, end: () => { made.cut(); echo.close() } }
}

test('the proxy tunnels to the very address it checked, and to no name that leads inside or at this computer', async () => {
  const p = await proxy({ 'ok.vendor.net': ['93.184.216.34'], 'rebound.vendor.net': ['127.0.0.1'], 'mixed.vendor.net': ['93.184.216.34', '10.0.0.1'], 'self.vendor.net': ['93.184.216.99'] })
  try {
    const good = await ask(p.port, 'CONNECT ok.vendor.net:443 HTTP/1.1')
    assert.match(good.status, /200/)
    assert.deepEqual(p.dialled, ['93.184.216.34'])
    assert.deepEqual(p.looked, ['ok.vendor.net'], 'looked up once: the checked answer is the one connected to')
    const echoed = new Promise<string>(resolve => good.socket.once('data', d => resolve(d.toString())))
    good.socket.write('hello')
    assert.equal(await echoed, 'hello')
    for (const request of ['CONNECT rebound.vendor.net:443 HTTP/1.1', 'CONNECT mixed.vendor.net:443 HTTP/1.1', 'CONNECT self.vendor.net:443 HTTP/1.1', 'CONNECT nowhere.vendor.net:443 HTTP/1.1', 'CONNECT 127.0.0.1:443 HTTP/1.1', 'CONNECT localhost:443 HTTP/1.1']) {
      const answer = await ask(p.port, request)
      assert.match(answer.status, /403/, request)
      answer.socket.destroy()
    }
    for (const request of ['CONNECT ok.vendor.net:22 HTTP/1.1', 'GET http://ok.vendor.net/ HTTP/1.1']) assert.match((await ask(p.port, request)).status, /403/, request)
    assert.equal(p.dialled.length, 1, 'nothing else was connected to')
    assert.ok(p.refused.includes('rebound.vendor.net'))
  } finally { p.end() }
})

test('cut ends every tunnel already open', async () => {
  const p = await proxy({ 'ok.vendor.net': ['93.184.216.34'] })
  try {
    const open = await ask(p.port, 'CONNECT ok.vendor.net:443 HTTP/1.1')
    const closed = new Promise<boolean>(resolve => { open.socket.once('close', () => resolve(true)) })
    p.cut()
    assert.equal(await closed, true)
  } finally { p.end() }
})
