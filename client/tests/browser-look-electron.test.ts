/**
 * A look's window and a window left over, in a real Electron (tests/browser-window-harness/look.ts): nothing a page tries sends
 * anything while it is looked at, nor as the window goes; the member's own window is never there with it; and only a window
 * nobody touched, of a work that ended for certain, is given up for a look. The rules without a window: browser-window.test.ts,
 * browser-look.test.ts. Runs where a window can be made (macOS in CI, `client-tests.mjs` MACOS).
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

interface Result {
  error?: string
  workerSends: boolean
  whileOpen: unknown
  look: { words: string[]; address: string; visible: boolean; focused: boolean; refused: boolean; places: number; pictures: boolean[] | null; clean: boolean }
  lookReached: string[]
  lookLeft: number
  opened: { closed: boolean; sends: boolean }
  away: unknown
  awayLeft: number
  left: Record<string, unknown>
}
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
  const dir = makeTempDir('acb-look-')
  fs.writeFileSync(path.join(dir, 'cert.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = op.test', '[ext]', 'subjectAltName = DNS:op.test, DNS:idp.test'].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', path.join(dir, 'cert.cnf')], { stdio: 'ignore' })
  const port = await freePort()
  const electron = createRequire(import.meta.url)('electron') as string
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(electron, [path.join(clientDir, 'tests/browser-window-harness/look.ts')], {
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
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 180_000)
    child.on('close', () => { clearTimeout(timer); if (timedOut) reject(new Error(`the Electron harness did not finish:\n${out.slice(-4000)}`)); else resolve(out.slice(-4000)) })
  })
  const file = path.join(dir, 'result.json')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  fs.rmSync(dir, { recursive: true, force: true })
  assert.ok(text !== null, `no result from the Electron harness:\n${output}`)
  result = JSON.parse(text) as Result
  assert.equal(result.error, undefined, result.error)
})

test('while the site\'s own window is open nothing is looked at; its page and worker send as ever', { skip }, () => {
  assert.equal(result.workerSends, true)
  assert.equal(result.whileOpen, 'window-open')
})

test('the one page is read with the member\'s login in a window never on the screen, and nothing it tries reaches the site', { skip }, () => {
  const { look } = result
  assert.ok(look.words.some(w => w.includes('承認待ち')), JSON.stringify(look))
  assert.deepEqual([look.address, look.visible, look.focused, look.clean, look.refused], ['/items/1?tab=2', false, false, true, true], JSON.stringify(look))
  assert.deepEqual([look.places, look.pictures], [2, [true, true]], 'two places far apart: a picture of each, framed')
  assert.deepEqual(result.lookReached, ['page /items/1 logged in'], 'no other page, no send of the page, a worker or as it goes')
  assert.equal(result.lookLeft, 0)
})

test('the member\'s window opened during a look ends it and is an ordinary window', { skip }, () => {
  assert.deepEqual(result.opened, { closed: true, sends: true })
})

test('sent on to the company\'s sign-in, it is said, and no window stays', { skip }, () => {
  assert.deepEqual([result.away, result.awayLeft], ['need-login', 0])
})

test('only a covered, untouched window of a work that ended for certain is left over', { skip }, () => {
  assert.deepEqual(result.left, {
    seen: false, covered: true, uncovered: false, unsure: false, againUnsure: false, wheel: false, press: false, person: false, sending: [false, true], minimized: false,
  })
})
