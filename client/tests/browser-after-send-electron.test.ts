/**
 * A number the site shows only on the page right after a send, in a real Electron window through the real wiring
 * (tests/browser-window-harness/after-send.ts): a form that moves to its answer's page, one whose answer sends the page on,
 * and a page that sends by its own script. While a form's send is held its page still loads, and the window answers no
 * question about it: what stood before the send must be read before the press. The rules without a window:
 * browser-page-values.test.ts. Runs where a window can be made (macOS in CI, `client-tests.mjs` MACOS); never shown.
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

interface Case { kind: string; steps: string[]; words: string; expected: string | null; value: string | null; line: string | null }
interface Result { error?: string; cases: Case[]; sent: string[] }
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
  const dir = makeTempDir('acb-after-send-')
  fs.writeFileSync(path.join(dir, 'cert.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = op.test', '[ext]', 'subjectAltName = DNS:op.test'].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', path.join(dir, 'cert.cnf')], { stdio: 'ignore' })
  const port = await freePort()
  const electron = createRequire(import.meta.url)('electron') as string
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(electron, [path.join(clientDir, 'tests/browser-window-harness/after-send.ts')], {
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
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 300_000)
    child.on('close', () => { clearTimeout(timer); if (timedOut) reject(new Error(`the Electron harness did not finish:\n${out.slice(-4000)}`)); else resolve(out.slice(-4000)) })
  })
  const file = path.join(dir, 'result.json')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  fs.rmSync(dir, { recursive: true, force: true })
  assert.ok(text !== null, `no result from the Electron harness:\n${output}`)
  result = JSON.parse(text) as Result
  assert.equal(result.error, undefined, result.error)
})

for (const [i, kind] of ['form', 'redirect', 'fetch'].entries()) {
  test(`${kind}: the number is read although the operator moved on to a list and said it is not there`, { skip }, () => {
    const c = result.cases[i]
    assert.equal(c.kind, kind)
    assert.equal(c.value, c.expected, JSON.stringify(c))
    assert.ok(c.expected && c.line?.includes(c.expected) && !c.words.includes(c.expected), JSON.stringify(c))
    assert.deepEqual(result.sent.filter(s => s === `/send/${kind}`).length, 1)
  })
}

for (const [kind, says] of [
  ['opened', 'the window the site opened sent: its own page gives the number'],
  ['closing', 'the window the site opened sent and closed: the number on the page left is not taken for the one just given'],
  ['behind', 'the first page sent while the opened window is in front: its own number is read, never the one in front'],
  ['late', 'the first page sent after the operator was shown the opened window: neither page\'s number is taken'],
] as const) {
  test(says, { skip }, () => {
    const c = result.cases.find(x => x.kind === kind)!
    assert.equal(result.sent.filter(s => s === `/send/${kind}`).length, 1, JSON.stringify(c))
    assert.ok(c.steps.includes('done'), JSON.stringify(c))
    assert.equal(c.value, c.expected, JSON.stringify(c))
  })
}
