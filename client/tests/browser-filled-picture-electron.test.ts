/**
 * The picture of the filled page on the card of a write about to be sent, taken in the app's real window while the write is
 * held (tests/browser-window-harness/filled-picture.ts): a form's own send, where the page counts as loading, and a page
 * that sends by itself; the values can be read on it, a secret cannot; what is past the screen is on it too.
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

interface Seen { width: number; height: number; missing: number; bytes: number; share: { black: number; green: number; cover: number; line: number; secret: number } }
interface Case { entered: boolean; ms: number; before: string; after: string; picture: Seen | 'failed' }
type Result = { error?: string } & Record<'form' | 'fetch' | 'closed' | 'closed-form' | 'long' | 'long-secret', Case>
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
  const dir = makeTempDir('acb-filled-picture-')
  fs.writeFileSync(path.join(dir, 'cert.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = op.test', '[ext]', 'subjectAltName = DNS:op.test'].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', path.join(dir, 'cert.cnf')], { stdio: 'ignore' })
  const port = await freePort()
  const electron = electronPath()
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(electron, [path.join(clientDir, 'tests/browser-window-harness/filled-picture.ts')], {
      cwd: clientDir,
      env: electronEnv({ BROWSER_TEST_DIR: dir, BROWSER_TEST_PORT: String(port) }),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    stopWithTempDirs(child)
    let out = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { out += chunk })
    // On a timeout the child is killed and its end awaited before failing, so the folder it writes in can be
    // removed after it (`shared/testing/temp-dirs.ts`).
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 120_000)
    child.on('close', () => { clearTimeout(timer); if (timedOut) reject(new Error(`the Electron harness did not finish:\n${out.slice(-4000)}`)); else resolve(out.slice(-4000)) })
  })
  const file = path.join(dir, 'result.json')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  fs.rmSync(dir, { recursive: true, force: true })
  assert.ok(text !== null, `no result from the Electron harness:\n${output}`)
  result = JSON.parse(text) as Result
  assert.equal(result.error, undefined, result.error)
})

test('a form held as it sends, and a page that sends by itself: the filled fields and their values are on the picture, the secret is covered', { skip }, t => {
  t.diagnostic(JSON.stringify(result))
  for (const at of ['form', 'fetch', 'closed'] as const) {
    const { entered, picture, ms } = result[at]
    assert.equal(entered, true)
    assert.ok(typeof picture === 'object' && picture !== null, `${at}: ${JSON.stringify(picture)}`)
    assert.equal(picture.missing, 0)
    assert.ok(picture.share.green > 0.005 && picture.share.black > 0.05 && picture.share.line > 0.005, JSON.stringify(picture))
    assert.ok(picture.share.cover > 0.01 && picture.share.secret === 0, JSON.stringify(picture))
    assert.ok(ms < 3_000)
    // The label left of the field is on it.
    assert.ok(picture.width > 500, JSON.stringify(picture))
    // Cut to the fields: far less than the window.
    assert.ok(picture.height / picture.width < 0.6, JSON.stringify(picture))
  }
})

test('a form held with a field in a closed part: where that stands cannot be asked, and no picture is taken', { skip }, () => {
  assert.equal(result['closed-form'].picture, 'failed')
  assert.ok(result['closed-form'].ms < 3_000, 'said at once')
})

test('a field past the screen is on it too; with a secret on the way there only the screen is, and the rest is counted', { skip }, () => {
  const long = result.long.picture, covered = result['long-secret'].picture
  assert.ok(typeof long === 'object' && typeof covered === 'object', JSON.stringify([long, covered]))
  assert.deepEqual([long.missing, covered.missing], [0, 1])
  assert.ok(long.height / long.width > 2, JSON.stringify(long))
  assert.equal(covered.share.secret, 0)
  assert.ok(long.share.green > 0)
})

test('the page stays where it stood', { skip }, () => {
  for (const at of ['fetch'] as const) assert.equal(result[at].after, result[at].before)
})
