/**
 * The window's one yes to a download (browser-window.ts `will-download`), in the app's real window: only a file that a
 * press of a read run's AI brings, from the operated site. Everything else — the person's use of the window, a write run, a
 * run given no receiver, a page that hands out a file by itself, a file by way of another site — is refused as before, and
 * nothing stays on disk either way (tests/browser-window-harness/receive.ts).
 */
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeTempDir, stopWithTempDirs } from '../../shared/testing/temp-dirs'

const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const canRun = process.platform === 'darwin' || (process.platform === 'linux' && !!process.env.DISPLAY)
const skip = canRun ? false : 'needs a window (macOS, or Linux with a display)'

interface Case { told: Array<string | null>; taken: number; got: Array<[name: string, text: string]>; left: string[]; downloads: string[] }
let result: Record<string, Case>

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
  if (!canRun) return
  const dir = makeTempDir('acb-receive-window-')
  fs.writeFileSync(path.join(dir, 'cert.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = op.test', '[ext]', 'subjectAltName = DNS:op.test, DNS:parts.test'].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', path.join(dir, 'cert.cnf')], { stdio: 'ignore' })
  const port = await freePort()
  const electron = createRequire(import.meta.url)('electron') as string
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(electron, [path.join(clientDir, 'tests/browser-window-harness/receive.ts')], {
      cwd: clientDir,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '', NODE_OPTIONS: '--import tsx', BROWSER_TEST_DIR: dir, BROWSER_TEST_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    stopWithTempDirs(child)
    let out = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { out += chunk })
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 220_000)
    child.on('close', () => { clearTimeout(timer); if (timedOut) reject(new Error(`the Electron harness did not finish:\n${out.slice(-4000)}`)); else resolve(out.slice(-4000)) })
  })
  const file = path.join(dir, 'result.json')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  fs.rmSync(dir, { recursive: true, force: true })
  assert.ok(text !== null, `no result from the Electron harness:\n${output}`)
  const out = JSON.parse(text) as Record<string, Case> & { error?: string }
  assert.equal(out.error, undefined, out.error)
  result = out
})

const CSV = '\ufeff品番,残り\r\n0012,48\r\n'
const seen = (name: string) => ({ told: result[name]!.told, got: result[name]!.got })

test('a file a press of the AI brings is received: by a link that moves on, made by the page, or ready only while the AI waits', { skip }, () => {
  assert.deepEqual(seen('link'), { told: ['file-received'], got: [['stock.csv', CSV]] })
  assert.deepEqual(seen('madeByPage'), { told: ['file-received'], got: [['made.csv', CSV]] })
  assert.deepEqual(seen('slow').got, [['stock.csv', CSV]])
})

test('a file of a kind it cannot read, too large, or one of two is told so and not handed over', { skip }, () => {
  assert.deepEqual(seen('excel'), { told: ['excel-not-readable'], got: [] })
  assert.deepEqual(seen('endless'), { told: ['too-large'], got: [] })
  assert.deepEqual(seen('several'), { told: ['several-files'], got: [] })
})

test('every other download is refused as before: by way of another site, by the page itself, without a receiver, in a write run, in the person\'s own use, once the press is over', { skip }, () => {
  for (const name of ['away', 'byItself', 'noReceiver', 'write', 'person', 'nextAction', 'gateGone']) {
    assert.equal(result[name]!.taken, 0, name)
    assert.ok(result[name]!.told.every(t => t === null), name)
  }
})

test('a file that comes while the AI thinks after its press is handed over by its wait', { skip }, () => {
  assert.deepEqual(seen('thinking'), { told: [null, 'file-received'], got: [['made.csv', CSV]] })
  const { told, got } = seen('waitsAtLast')
  assert.deepEqual([told.filter(t => t !== null), got], [['file-received'], [['made.csv', CSV]]])
})

test('one of two that came while the AI thought, one that came too late, and one it did not wait for are told and not handed over', { skip }, () => {
  assert.deepEqual(seen('twoMeanwhile'), { told: [null, 'several-files'], got: [] })
  assert.deepEqual(seen('tooLate'), { told: [null, 'came-but-not-received-in-time'], got: [] })
  assert.equal(result.tooLate!.taken, 0)
  assert.deepEqual(seen('notWaitedFor'), { told: [null, 'came-but-not-received-in-time'], got: [] })
})

test('a press brings one file at most: after it, waiting takes no other', { skip }, () => {
  assert.equal(result.waitAfterFile!.taken, 1)
  assert.deepEqual(result.waitAfterFile!.got, [['made.csv', CSV]])
})

test('a file still on its way when the window closes, the gate goes or the window is opened anew is handed to nobody', { skip }, () => {
  for (const name of ['closedMeanwhile', 'gateMeanwhile', 'openedMeanwhile']) {
    assert.equal(result[name]!.taken, 1, name)
    assert.deepEqual([result[name]!.got, result[name]!.told], [[], [null]], name)
  }
})

test('nothing of any file stays on disk, nor in the downloads folder', { skip }, () => {
  for (const [name, r] of Object.entries(result)) assert.deepEqual([r.left, r.downloads], [[], []], name)
})
