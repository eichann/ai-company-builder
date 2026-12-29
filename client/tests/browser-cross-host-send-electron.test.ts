/**
 * What the two places a window's request can be judged at are shown of a send to another host — the session's hooks
 * (`webRequest`) and the page's DevTools connection (`Fetch`) — asked of a real Electron against a fictional local site
 * (tests/browser-window-harness/cross-host-send.ts, no app code). Printed as a table; runs where a window can be made
 * (macOS in CI, `client-tests.mjs` MACOS).
 */
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeTempDir, stopWithTempDirs } from '../../shared/testing/temp-dirs'
import { electronEnv } from './electron-env'
import { electronPath, skip } from './real-electron'

const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

interface Seen { at: 'before' | 'headers' | 'fetch'; method: string; host: string; path: string; body?: string; parts?: string[]; topFrame?: boolean; fetchSite?: string; requestedMethod?: string; contentType?: string; override?: boolean }
interface Case { outcome: unknown; seen: Seen[]; hits: Array<{ method: string; host: string; path: string; body: string }> }
interface Result { error?: string; versions: { electron: string; chrome: string }; cases: Record<string, Case>; dropped: Record<string, { times: number; paused: number; reached: number }> }
let result: Result

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
    server.on('error', reject)
  })
}

before(async () => {
  if (skip) return
  const dir = makeTempDir('acb-cross-host-send-')
  fs.writeFileSync(path.join(dir, 'cert.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = www.example.test', '[ext]', 'subjectAltName = DNS:www.example.test, DNS:data.example.test, DNS:data.other.test, DNS:www.alpha.co.jp, DNS:data.alpha.co.jp, DNS:data.beta.co.jp'].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', path.join(dir, 'cert.cnf')], { stdio: 'ignore' })
  const port = await freePort()
  const electron = electronPath()
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(electron, [path.join(clientDir, 'tests/browser-window-harness/cross-host-send.ts')], {
      cwd: clientDir,
      env: electronEnv({ BROWSER_TEST_DIR: dir, BROWSER_TEST_PORT: String(port) }),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    stopWithTempDirs(child)
    let out = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { out += chunk })
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`the Electron harness did not finish:\n${out.slice(-4000)}`)) }, 270_000)
    child.on('close', () => { clearTimeout(timer); resolve(out.slice(-4000)) })
  })
  const file = path.join(dir, 'result.json')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  fs.rmSync(dir, { recursive: true, force: true })
  assert.ok(text !== null, `no result from the Electron harness:\n${output}`)
  result = JSON.parse(text) as Result
  assert.equal(result.error, undefined, result.error)
})

const shown = (name: string, at: Seen['at'], method: string) => result.cases[name]!.seen.filter(s => s.at === at && s.method === method && s.path !== '/frame')
const reached = (name: string, method: string) => result.cases[name]!.hits.filter(h => h.method === method && h.path !== '/frame')

test('the session\'s first hook is shown the whole body of a send to another host, except a blob\'s', { skip }, () => {
  for (const name of ['json', 'form', 'text', 'xhr', 'keepalive', 'multipart', 'large', 'extra-header']) {
    const [sent] = shown(name, 'before', 'POST')
    assert.ok(sent?.body !== undefined, name)
    // The server keeps the first 200 characters only.
    if (name !== 'large') assert.equal(sent.body.length, reached(name, 'POST')[0]!.body.length, name)
    else assert.equal(sent.body.length, 200_002)
  }
  assert.deepEqual([shown('blob', 'before', 'POST')[0]?.body, shown('blob', 'before', 'POST')[0]?.parts], [undefined, ['blob']])
})

test('the first hook can tell the top frame\'s send from a frame\'s of the same origin', { skip }, () => {
  assert.equal(shown('form', 'before', 'POST')[0]?.topFrame, true)
  assert.equal(shown('child', 'before', 'POST')[0]?.topFrame, false)
})

test('a send refused at the first hook leaves nothing behind it, its preflight neither', { skip }, () => {
  for (const name of ['cancel-all-json', 'cancel-all-form', 'cancel-post-json']) assert.deepEqual(result.cases[name]!.hits, [], name)
})

test('a preflight is shown after its send was judged, and only the headers hook is told what it asks for', { skip }, () => {
  const order = result.cases.json!.seen.map(s => `${s.at} ${s.method}`)
  assert.equal(order[0], 'before POST')
  assert.ok(order.includes('before OPTIONS'))
  assert.equal(shown('json', 'before', 'OPTIONS')[0]?.requestedMethod, undefined)
  assert.equal(shown('json', 'headers', 'OPTIONS')[0]?.requestedMethod, 'POST')
  assert.deepEqual(result.cases['cancel-options-json']!.hits, [], 'no preflight, no send')
})

test('a refusal at the headers hook holds, the DevTools connection gone or not', { skip }, () => {
  assert.deepEqual(reached('headers-refuse-override', 'POST'), [])
  assert.deepEqual(reached('headers-refuse-post', 'POST'), [])
  const refused = result.dropped['override-refused-at-headers']!
  assert.deepEqual([refused.paused, refused.reached], [refused.times, 0])
  // The control: a send only paused is let go by a dropped connection, so the count above can see one leave.
  const open = result.dropped.unanswered!
  assert.deepEqual([open.paused, open.reached], [open.times, open.times])
})

test('a 307 shows its second send, body and all, to both hooks again', { skip }, () => {
  for (const name of ['redirect-same', 'redirect-back']) {
    assert.deepEqual(shown(name, 'before', 'POST').map(s => s.body?.length), [13, 13], name)
    assert.equal(shown(name, 'headers', 'POST').length, 2, name)
  }
})

test('the headers hook is told whose address a send goes to, public suffixes counted', { skip }, () => {
  const site = (name: string) => shown(name, 'headers', 'POST')[0]?.fetchSite
  assert.deepEqual(['form', 'other-owner', 'suffix-own', 'suffix-other'].map(site), ['same-site', 'cross-site', 'same-site', 'cross-site'])
  assert.equal(shown('form', 'before', 'POST')[0]?.fetchSite, undefined)
})

test('the table of what was measured', { skip }, () => {
  console.log(`electron ${result.versions.electron} / chrome ${result.versions.chrome}`)
  for (const [name, c] of Object.entries(result.cases)) {
    const line = (s: Seen) => [s.at, s.method, `${s.host.split('.')[0]}${s.path}`,
      s.body !== undefined ? `body=${s.body.length}` : s.at !== 'headers' ? 'body=-' : '',
      s.parts?.length ? `[${s.parts.join('+')}]` : '', s.at === 'before' ? `top=${s.topFrame}` : '',
      s.fetchSite ? `site=${s.fetchSite}` : '', s.requestedMethod ? `asks=${s.requestedMethod}` : '',
      s.contentType ? `type=${s.contentType.split(';')[0]}` : '', s.override ? 'override' : ''].filter(Boolean).join(' ')
    console.log(`## ${name}: outcome=${c.outcome} server=[${c.hits.map(h => `${h.method} ${h.host.split('.')[0]}${h.path} ${h.body.length}`).join(', ')}]`)
    for (const s of c.seen) if (s.path !== '/frame') console.log(`   ${line(s)}`)
  }
  console.log(JSON.stringify(result.dropped))
  // The control: without it a count of nothing would say nothing.
  assert.equal(reached('form', 'POST').length, 1)
})
