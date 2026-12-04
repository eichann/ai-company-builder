/**
 * The app session's proxy (app-session-exits.ts, plugin-frame.md "What leaves the computer"): only the web hosts the
 * app's own page loads from go direct; every other connection — a plugin frame's TURN over TCP to any host — goes to
 * the refusing proxy, with no fallback.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { APP_SESSION_WEB_HOSTS, appSessionProxyScript } from '../electron/app-session-exits'

const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

const findProxy = (port: number) => {
  const script = appSessionProxyScript(port)
  return new Function(`${script}; return FindProxyForURL`)() as (url: string, host: string) => string
}

test('the direct hosts are exactly the web hosts of the app page\'s CSP', () => {
  const html = fs.readFileSync(path.join(clientDir, 'index.html'), 'utf8')
  const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] ?? ''
  // Every source that names a host (with or without a scheme, a wildcard or a port), loopback aside.
  const hosts = csp.split(';').flatMap(d => d.trim().split(/\s+/).slice(1))
    .filter(token => !token.startsWith("'") && !/^[a-z][a-z0-9+.-]*:$/i.test(token))
    .map(token => token.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/[:/].*$/, '').toLowerCase())
    .filter(host => host !== '127.0.0.1' && host !== 'localhost')
  assert.deepEqual([...new Set(hosts)].sort(), [...APP_SESSION_WEB_HOSTS].sort())
})

test('everything but those hosts goes to the refusing proxy, with no DIRECT fallback', () => {
  const find = findProxy(4321)
  assert.equal(find('https://image.docbase.io/', 'image.docbase.io'), 'DIRECT')
  assert.equal(find('https://IMAGE.docbase.io/a.png', 'IMAGE.docbase.io'), 'DIRECT')
  // The app's host on another port or scheme (a TURN server a page names there) is not direct.
  for (const url of ['https://image.docbase.io:3478/', 'http://image.docbase.io/', 'https://image.docbase.io.evil.test/', 'https://image.docbase.io@evil.test/']) {
    assert.equal(find(url, new URL(url).hostname), 'PROXY 127.0.0.1:4321', url)
  }
  for (const host of ['turn.example.com', 'image.docbase.io.evil.test', 'evil-image.docbase.io', '203.0.113.7', 'docbase.io']) {
    assert.equal(find(`https://${host}:3478/`, host), 'PROXY 127.0.0.1:4321', host)
  }
})

test('a port that is not a port makes no script', () => {
  for (const port of [0, -1, 65536, 1.5, Number.NaN]) assert.throws(() => appSessionProxyScript(port))
})
