// acb-plugin://<ref> (stage 4b A5, .claude/rules/plugin-frame.md; P4 plugin-trust.md): a plugin's screen files are
// served only from the trusted copy the gate made (gate.ts) — a `ui/` file, of a package a company of the account lists
// now, whose folder matched the fingerprint it was kept with when it was read — and every answer carries the CSP that
// allows no network. Signatures are plugin-gate.test.ts's; here the gate runs without them (a development build).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pluginFingerprintV2 } from '../../shared/core/plugin-fingerprint'
import { sha256Hex } from '../electron/features/plugins/fetch'
import { createPluginGate } from '../electron/features/plugins/gate'
import { createPluginFileServer } from '../electron/features/plugins/protocol'
import { createPluginPackageStore } from '../electron/features/plugins/store'
import { parsePluginFrameUrl, pluginFrameUrl } from '../shared/plugin-bridge'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const quiet = { warn: () => {}, info: () => {} }
const enc = (s: string) => new TextEncoder().encode(s)
const FILES = [
  { path: 'plugin.yaml', bytes: enc('id: planning\nversion: 0.1.0\n') },
  { path: 'steps/make.md', bytes: enc('# 企画\n') },
  { path: 'ui/index.html', bytes: enc('<!doctype html><script src="./app.js"></script>') },
  { path: 'ui/app.js', bytes: enc('console.log(1)\n') },
  { path: 'ui/assets/logo.svg', bytes: enc('<svg/>') },
]
const FP = pluginFingerprintV2(FILES, sha256Hex)

function world() {
  const root = makeTempDir('acb-plugin-frame-')
  const write = (name: string, files: typeof FILES) => {
    for (const f of files) {
      const target = path.join(root, name, ...f.path.split('/'))
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, f.bytes)
    }
  }
  write('planning@0.1.0', FILES)
  // Another plugin and another version the account does not list now.
  write('other@1.0.0', [{ path: 'ui/index.html', bytes: enc('other') }])
  const kept: Record<string, { folder: string; fingerprint: string }> = {
    'planning@0.1.0': { folder: path.join(root, 'planning@0.1.0'), fingerprint: FP },
  }
  const gate = createPluginGate({ packages: { keptPackage: (id, v) => kept[`${id}@${v}`] ?? null }, trust: null, who: () => 'u1', log: quiet, timers: false })
  const server = createPluginFileServer({ gate })
  const get = async (url: string) => { const r = await server.serve({ url, method: 'GET' }); return { status: r.status, text: await r.text(), headers: r.headers } }
  /** The address of a file of the package's trusted copy for company c1 (a ref of zeros when the gate refuses it). */
  const url = async (file: string, ref = { id: 'planning', version: '0.1.0' }) => `acb-plugin://${(await gate.open('c1', ref))?.ref ?? '0'.repeat(32)}/${file}`
  return { root, kept, server, get, gate, url }
}

test('a ui/ file of the verified package is served, with the CSP that allows no network', async () => {
  const w = world()
  const page = await w.get(await w.url('ui/index.html'))
  const base = (await w.url('ui/')).replace(/ui\/$/, 'ui/')
  assert.equal(page.status, 200)
  assert.match(page.text, /app\.js/)
  assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8')
  const csp = page.headers.get('content-security-policy') ?? ''
  const directives = new Map(csp.split(';').map(d => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]))
  assert.deepEqual(directives.get('default-src'), ["'none'"])
  // No connect-src at all: fetch / XHR / WebSocket fall back to default-src 'none'.
  assert.equal(directives.has('connect-src'), false)
  // Scripts only from this version's ui/ (not 'self', which would cover every version of the plugin).
  assert.deepEqual(directives.get('script-src'), [base])
  for (const d of ['frame-src', 'worker-src', 'object-src', 'form-action', 'base-uri']) assert.deepEqual(directives.get(d), ["'none'"], d)
  assert.doesNotMatch(csp, /\*|https?:|unsafe-eval|'self'/)
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff')
  assert.equal((await w.get(await w.url('ui/assets/logo.svg'))).status, 200)
  assert.equal((await w.server.serve({ url: await w.url('ui/app.js'), method: 'POST' })).status, 405)
})

test('only ui/ files: traversal, escapes, the declaration, steps and other packages are refused', async () => {
  const w = world()
  const ref = (await w.gate.open('c1', { id: 'planning', version: '0.1.0' }))!.ref
  assert.equal((await w.get(`acb-plugin://${ref}/ui/index.html`)).status, 200)
  for (const url of [
    `acb-plugin://${ref}/plugin.yaml`,
    `acb-plugin://${ref}/steps/make.md`,
    `acb-plugin://${ref}/ui/../plugin.yaml`,
    `acb-plugin://${ref}/ui/%2e%2e/plugin.yaml`,
    `acb-plugin://${ref}/ui/..%2fplugin.yaml`,
    `acb-plugin://${ref}/ui/..\\plugin.yaml`,
    `acb-plugin://${ref}/../${ref}/ui/index.html`,
    `acb-plugin://${ref}/ui/missing.js`,
    `acb-plugin://${ref}/ui/index.txt`,
    `acb-plugin://${ref.toUpperCase()}/ui/index.html`,
    `acb-plugin://x@${ref}/ui/index.html`,
    `acb-plugin://${ref}:1/ui/index.html`,
    'acb-plugin://planning/0.1.0/ui/index.html',
    `acb-plugin://${'0'.repeat(32)}/ui/index.html`,
    'local-file:///etc/passwd',
  ]) assert.equal((await w.get(url)).status, 404, url)
  // Another package the account does not list: no copy at all.
  assert.equal(await w.gate.open('c1', { id: 'other', version: '1.0.0' }), null)
  assert.equal(parsePluginFrameUrl(`acb-plugin://${ref}/ui/index.html?v=1#x`)?.path, 'ui/index.html')
  assert.equal(pluginFrameUrl({ frame: ref }, 'plugin.yaml'), null)
  assert.equal(pluginFrameUrl({ frame: ref }, 'ui/../plugin.yaml'), null)
  assert.equal(pluginFrameUrl({ frame: 'planning' }, 'ui/index.html'), null)
})

test('a folder that does not match its fingerprint is never opened; a copy is the bytes read once, not the disk', async () => {
  // Kept with another fingerprint (or changed before this run): nothing of it is served.
  const a = world()
  a.kept['planning@0.1.0'].fingerprint = 'f'.repeat(64)
  assert.equal((await a.get(await a.url('ui/index.html'))).status, 404)

  // A file added to the folder: the folder no longer matches.
  const b = world()
  fs.writeFileSync(path.join(b.root, 'planning@0.1.0', 'ui', 'extra.js'), 'x')
  assert.equal((await b.get(await b.url('ui/index.html'))).status, 404)

  // Opened, then one byte changed on disk: the open copy still serves what was verified; a new open refuses the folder.
  const c = world()
  const ref = (await c.gate.open('c1', { id: 'planning', version: '0.1.0' }))!.ref
  fs.writeFileSync(path.join(c.root, 'planning@0.1.0', 'ui', 'app.js'), 'console.log(2)\n')
  const served = await c.get(`acb-plugin://${ref}/ui/app.js`)
  assert.equal(served.status, 200)
  assert.equal(served.text, 'console.log(1)\n')

  // A link in the package (even to a file with the right bytes) is not a package file.
  const d = world()
  const app = path.join(d.root, 'planning@0.1.0', 'ui', 'app.js')
  const outside = path.join(d.root, 'outside.js')
  fs.copyFileSync(app, outside)
  fs.rmSync(app)
  fs.symlinkSync(outside, app)
  assert.equal((await d.get(await d.url('ui/app.js'))).status, 404)
  assert.equal((await d.get(await d.url('ui/index.html'))).status, 404)

  // Not a package the account lists now (turned off, signed out): nothing, also under a ref opened before.
  const e = world()
  const before = await e.url('ui/index.html')
  delete e.kept['planning@0.1.0']
  assert.equal((await e.get(before)).status, 404)
  assert.equal((await e.get(await e.url('ui/index.html'))).status, 404)
})

test('the store answers a kept package only while a company of the signed-in account lists it', async () => {
  const dir = makeTempDir('acb-plugin-kept-')
  let user: string | null = 'u1'
  const files = FILES.map(f => ({ path: f.path, bytes: f.bytes }))
  const store = createPluginPackageStore({ dir: () => dir, userId: () => user, fetchPackage: async () => ({ ok: true, files }), log: quiet })
  const entry = { id: 'planning', version: '0.1.0', fingerprint: FP, use: 'current' as const }
  await store.sync('c1', [entry])
  assert.deepEqual(store.keptPackage('planning', '0.1.0'), { folder: path.join(dir, 'planning@0.1.0'), fingerprint: FP })
  assert.ok(store.keptPackage('planning', '0.1.0', 'c1'))
  assert.equal(store.keptPackage('planning', '0.1.0', 'c2'), null)
  assert.equal(store.keptPackage('planning', '0.2.0'), null)
  assert.equal(store.keptPackage('../x', '0.1.0'), null)
  user = 'u2'
  assert.equal(store.keptPackage('planning', '0.1.0'), null)
  user = 'u1'
  await store.sync('c1', [])
  assert.equal(store.keptPackage('planning', '0.1.0'), null)
})
