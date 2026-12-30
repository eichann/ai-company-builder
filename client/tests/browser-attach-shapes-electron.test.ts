/**
 * What each way a site takes a file in and sends it does with the empty stand-in, and what the app can hold of it: asked
 * of a real Electron against fictional practice pages (tests/browser-window-harness/attach-shapes.ts and
 * attach-shape-pages.ts). No guard of the app is changed. Printed as a table; runs where a window can be made (macOS in
 * CI, `client-tests.mjs` MACOS).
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

type Row = Record<string, unknown>
interface Result { error?: string; versions: { electron: string; chrome: string }; size: number; bare: Record<string, Row>; product: Record<string, Row>; parked: Record<string, Row>; newPicker: Row; abort: Record<string, Row> }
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
  const dir = makeTempDir('acb-attach-shapes-')
  fs.writeFileSync(path.join(dir, 'cert.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = op.test', '[ext]', 'subjectAltName = DNS:op.test, DNS:files.test'].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', path.join(dir, 'cert.cnf')], { stdio: 'ignore' })
  const port = await freePort()
  const electron = electronPath()
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(electron, [path.join(clientDir, 'tests/browser-window-harness/attach-shapes.ts')], {
      cwd: clientDir,
      env: electronEnv({ BROWSER_TEST_DIR: dir, BROWSER_TEST_PORT: String(port) }),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    stopWithTempDirs(child)
    let out = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { out += chunk })
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 530_000)
    child.on('close', () => { clearTimeout(timer); if (timedOut) reject(new Error(`the Electron harness did not finish:\n${out.slice(-4000)}`)); else resolve(out.slice(-4000)) })
  })
  const file = path.join(dir, 'result.json')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  fs.rmSync(dir, { recursive: true, force: true })
  assert.ok(text !== null, `no result from the Electron harness:\n${output}`)
  result = JSON.parse(text) as Result
  // Printed before anything is asserted: a failure hides none of what was measured.
  console.log(`electron ${result.versions?.electron} / chrome ${result.versions?.chrome}, file of ${result.size} bytes`)
  for (const [part, rows] of Object.entries({ product: result.product, bare: result.bare, parked: result.parked, abort: result.abort })) {
    for (const [name, row] of Object.entries(rows ?? {})) console.log(`MEASURED ${part} ${name}: ${JSON.stringify(row)}`)
  }
  console.log(`MEASURED new-picker: ${JSON.stringify(result.newPicker)}`)
  assert.equal(result.error, undefined, result.error)
})

interface Held { kind: string; holds?: string; parts?: string[]; builtByPutField?: string; builtByPageNames?: string; sent?: string }
interface Sent { method: string; host: string; path: string; holds: 'real' | 'zeros' | 'neither' }
const holdsOf = (name: string) => result.product[name]!.holds as Held[]
const serverOf = (name: string) => result.product[name]!.server as Sent[]
const logOf = (row: Row) => (row.pageLog as Array<[string, number]>).map(l => l[0])
const fileParts = (h: Held) => (h.parts ?? []).filter(p => p === 'no-bytes').length
const hookParts = (name: string) => (result.bare[name]!.seen as Array<{ at: string; parts?: string[] }>).filter(s => s.at === 'before').flatMap(s => s.parts ?? [])

test('every practice page was measured in both windows', { skip }, () => {
  for (const rows of [result.product, result.bare]) for (const [name, row] of Object.entries(rows)) assert.equal(row.error, undefined, name)
})

test('a file from the disk in a form is held as one part without bytes, and the app\'s assembly puts the real file there', { skip }, () => {
  for (const name of ['form', 'on-select', 'on-select-progress', 'hidden-field', 'clears-field', 'renamed', 'chooser-detached', 'chooser-hidden', 'drop-zone']) {
    const [held] = holdsOf(name)
    assert.deepEqual([held?.kind, held && fileParts(held), held?.builtByPageNames?.startsWith('built:'), held?.sent], ['parts', 1, true, 'sent:200'], name)
    assert.deepEqual(serverOf(name).map(s => s.holds), ['real'], name)
  }
})

test('today\'s rule, the field the app put the file into, builds nothing where the page renames it or no field was put into', { skip }, () => {
  for (const name of ['renamed', 'chooser-detached', 'chooser-hidden', 'drop-zone', 'two-empty']) assert.equal(holdsOf(name)[0]?.builtByPutField, 'file', name)
  assert.equal(holdsOf('form')[0]?.builtByPutField, 'built')
})

test('a file sent as the whole body is not held as a file: a fetch shows its zeros as ordinary text, an XHR nothing readable', { skip }, () => {
  for (const name of ['raw-put', 'raw-buffer', 'raw-slice']) assert.deepEqual([holdsOf(name)[0]?.kind, holdsOf(name)[0]?.holds], ['text', 'zeros'], name)
  assert.equal(holdsOf('raw-xhr')[0]?.kind, 'unreadable')
})

test('a slice or a copy of the file, and a page\'s own blob, never come as a part without bytes', { skip }, () => {
  for (const name of ['chunked', 'wrapped-file', 'only-page-blob']) assert.deepEqual(holdsOf(name).map(h => h.kind), holdsOf(name).map(() => 'text'), name)
  assert.equal(fileParts(holdsOf('with-page-blob')[0]!), 1)
})

test('the session\'s first hook names the file a part or a body comes from, except for a fetch\'s own body, which it shows as a blob', { skip }, () => {
  for (const name of ['form', 'raw-xhr', 'drop-zone', 'other-host-post']) assert.ok(hookParts(name).some(p => p.startsWith('file:stand-in{filePath')), name)
  for (const name of ['raw-put', 'raw-slice', 'raw-page-blob', 'other-host-put']) assert.deepEqual(hookParts(name).filter(p => p), ['blob{dataPipe}'], name)
})

test('a send to another host stops at the session\'s first hook: the app\'s gate is never shown it, and nothing arrives', { skip }, () => {
  for (const name of Object.keys(result.product).filter(n => n.startsWith('other-host'))) {
    assert.deepEqual([result.product[name]!.paused, holdsOf(name), serverOf(name)], [[], [], []], name)
  }
})

test('a page told of an answer the app gave is never told its upload finished', { skip }, () => {
  assert.ok(logOf(result.bare['on-select-progress']!).includes('upload load'))
  const held = logOf(result.product['on-select-progress']!)
  assert.ok(!held.includes('upload load') && held.some(l => l.startsWith('answered 200')), held.join(' / '))
})

test('a field the page empties is told as not attached, while its send is held with the file', { skip }, () => {
  assert.deepEqual((result.product['clears-field']!.put as { attach: unknown }).attach, { ok: false, why: 'moved' })
})

test('a field with no name, and a field inside a frame, are not listed to attach to', { skip }, () => {
  for (const name of ['nameless-field', 'frame-same', 'frame-other']) assert.deepEqual(result.product[name]!.put, { listed: false }, name)
})

test('a page that works on the content itself gets nothing to work on, or sends what the zeros make', { skip }, () => {
  assert.deepEqual([holdsOf('resize'), serverOf('resize')], [[], []])
  assert.deepEqual(holdsOf('base64').map(h => h.kind), ['text'])
  assert.deepEqual(holdsOf('digest').map(h => h.kind), ['text', 'parts'])
  assert.deepEqual([holdsOf('websocket'), result.product.websocket!.sockets], [[], 0])
})

test('a send parked as the app parks it never arrives, though its preflight, stopped at the same pause, does when let go', { skip }, () => {
  const methods = (name: string) => (result.parked[name]!.server as Sent[]).map(s => s.method)
  for (const name of Object.keys(result.parked)) {
    assert.equal(result.parked[name]!.preflightsAtPause, name.startsWith('putPreflight') ? 1 : 0, name)
    assert.deepEqual(methods(name), name.startsWith('putPreflightSent') ? ['OPTIONS'] : [], name)
  }
})

test('another host\'s page is told the answer of a parked send only when the answer allows it', { skip }, () => {
  const told = (name: string) => logOf(result.parked[name]!)[0]?.split(' ')[0]
  assert.equal(told('sameHost'), 'answered')
  for (const name of ['putPreflightSentNoHeaders', 'postNoHeaders']) assert.equal(told(name), 'failed', name)
  for (const name of ['putPreflightSentOrigin', 'putPreflightHereOrigin', 'putPreflightHereStar', 'postOrigin', 'postStar']) assert.equal(told(name), 'answered', name)
})

test('a send of main\'s given up half way stops there, and one given up after its body has arrived whole', { skip }, () => {
  assert.deepEqual([result.abort.half!.ended, result.abort.half!.aborted, (result.abort.half!.got as number) < (result.abort.half!.of as number)], [false, true, true])
  assert.deepEqual([result.abort.afterBody!.ended, result.abort.afterBody!.answered], [true, false])
})

test('the system\'s newer file picker is told to the same interception', { skip }, () => {
  assert.deepEqual(result.newPicker, { offered: 'function', outcome: 'AbortError', told: true })
})
