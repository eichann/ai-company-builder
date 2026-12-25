/**
 * A window the site opens beside its page (a picker, a detail) is worked by the AI with the actions it already has, and
 * nothing gets past the guards through it: only the operated host's, from a real press, one at a time; every write of it
 * held like the page's, from its first moment on; gone with the AI's use of the window. In the app's real window
 * (tests/browser-window-harness/second-window.ts).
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

type Result = Record<string, unknown> & { error?: string; got: string[] }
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
  if (!canRun) return
  const dir = makeTempDir('acb-second-window-')
  fs.writeFileSync(path.join(dir, 'cert.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = op.test', '[ext]', 'subjectAltName = DNS:op.test'].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', path.join(dir, 'cert.cnf')], { stdio: 'ignore' })
  const port = await freePort()
  const electron = createRequire(import.meta.url)('electron') as string
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(electron, [path.join(clientDir, 'tests/browser-window-harness/second-window.ts')], {
      cwd: clientDir,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '', NODE_OPTIONS: '--import tsx', BROWSER_TEST_DIR: dir, BROWSER_TEST_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    stopWithTempDirs(child)
    let out = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { out += chunk })
    // On a timeout the child is killed and its end awaited before failing, so the folder it writes in can be
    // removed after it (`shared/testing/temp-dirs.ts`).
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 270_000)
    child.on('close', () => { clearTimeout(timer); if (timedOut) reject(new Error(`the Electron harness did not finish:\n${out.slice(-4000)}`)); else resolve(out.slice(-4000)) })
  })
  const file = path.join(dir, 'result.json')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  fs.rmSync(dir, { recursive: true, force: true })
  assert.ok(text !== null, `no result from the Electron harness:\n${output}`)
  result = JSON.parse(text) as Result
  assert.equal(result.error, undefined, result.error)
})

const POSTS = () => result.got.filter(g => !g.startsWith('GET') && !g.startsWith('HEAD'))

test('the operator picks in the site\'s own window with its ordinary actions, and the page has the value', { skip }, () => {
  assert.equal(result.entered, true)
  assert.deepEqual(result.opened, { window: 'site-opened-new-window-now-shown', windows: 2, focused: false, onTop: false })
  assert.equal(result.screen, true)
  assert.equal(result.secondSeen, false, `the site's own window was on the screen (the first one: ${result.firstSeen})`)
  assert.equal(result.key, 'ok')
  assert.deepEqual(result.picked, { outcome: 'ok', window: 'new-window-closed-first-window-shown', windows: 1 })
  assert.equal(result.value, '青空文具')
  assert.deepEqual([result.whileEmpty, result.addressed], [{ sees: true, windows: 2 }, true])
  assert.deepEqual(result.frontAsked, { windows: 2, focused: false })
  assert.deepEqual(result.detail, { windows: 2, text: true })
  assert.deepEqual(result.back, { outcome: 'ok', window: 'new-window-closed-first-window-shown', windows: 1 })
})

test('a write of the second window is held for the run and answered by it; none reaches the site, not even one sent as it opens or as it closes', { skip }, () => {
  assert.deepEqual(result.heldInSecond, ['POST /in-second'])
  assert.equal(result.fulfilled, true)
  assert.deepEqual(POSTS(), [])
  assert.equal((result.closing as { windows: number }).windows, 1)
  // The run's later writes are not given up because of it.
  assert.deepEqual(result.detached, [])
})

test('no other window opens: from the second one, another site\'s, a second at once, one that sends, one no press asked for, one whose reading changes something', { skip }, () => {
  assert.deepEqual([result.deeper, result.otherSite, result.two, result.afterGo, result.posting, result.changing, result.again, result.late], [2, 1, 2, 1, 1, 1, 1, 1])
  assert.ok(!result.got.some(g => g.includes('/changes') || g.includes('deeper') || g.includes('again')))
})

test('a number of a window that is gone presses nothing on the page shown now', { skip }, () => {
  const r = result.staleRef as { outcome: string; why?: string }
  assert.deepEqual([r.outcome, r.why], ['refused', 'moved'])
})

test('the second window goes with the AI\'s use of the window, and with the window; the person\'s own page opens none', { skip }, () => {
  assert.deepEqual([result.beforeLeave, result.afterLeave, result.human, result.afterClose], [2, 1, 1, 0])
})

test('while the AI works, the site\'s own window lies behind every app\'s windows and never takes the keyboard, whoever opened the first and even when its page asks for the front; the person\'s own press brings it', { skip }, () => {
  // Behind: a level under the ordinary windows, which only a Mac has (browser-window-show.ts).
  const behind = process.platform === 'darwin'
  const each = {
    opened: { visible: true, behind, left: 0 }, asking: { visible: true, behind, left: 0 }, asked: { behind: false, keyboard: true },
  }
  assert.deepEqual(result.front, { typing: true, ai: each, person: each })
})
