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
  const hosts = [...csp.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map(m => m[1].toLowerCase()).filter(h => h !== '127.0.0.1' && h !== 'localhost')
  assert.deepEqual([...new Set(hosts)].sort(), [...APP_SESSION_WEB_HOSTS].sort())
})

test('everything but those hosts goes to the refusing proxy, with no DIRECT fallback', () => {
  const find = findProxy(4321)
  assert.equal(find('https://image.docbase.io/a.png', 'image.docbase.io'), 'DIRECT')
  assert.equal(find('https://IMAGE.docbase.io/a.png', 'IMAGE.docbase.io'), 'DIRECT')
  for (const host of ['turn.example.com', 'image.docbase.io.evil.test', 'evil-image.docbase.io', '203.0.113.7', 'docbase.io']) {
    assert.equal(find(`https://${host}:3478/`, host), 'PROXY 127.0.0.1:4321', host)
  }
})

test('a port that is not a port makes no script', () => {
  for (const port of [0, -1, 65536, 1.5, Number.NaN]) assert.throws(() => appSessionProxyScript(port))
})
