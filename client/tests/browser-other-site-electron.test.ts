/**
 * A receipt one site opens on another site's host, in the app's real window (tests/browser-window-harness/other-site.ts):
 * the asking window makes no window and asks the other host nothing; that site's own window then opens the page under the
 * AI's gate, the press there brings the file, nothing the page sends arrives, and the window is gone with the run. The rules
 * one by one: browser-other-site.test.ts.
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
interface Result {
  error?: string
  afterPay: { pressed: string; asked: string[]; billAsked: string[]; windows: number }
  downloaded: string; said: string | null; read: string; posts: string[]; receipt: boolean; top: boolean; windows: number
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
  if (skip) return
  const dir = makeTempDir('acb-other-site-window-')
  fs.writeFileSync(path.join(dir, 'cert.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = pay.test', '[ext]', 'subjectAltName = DNS:pay.test, DNS:bill.test'].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', path.join(dir, 'cert.cnf')], { stdio: 'ignore' })
  const port = await freePort()
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(electronPath(), [path.join(clientDir, 'tests/browser-window-harness/other-site.ts')], {
      cwd: clientDir,
      env: electronEnv({ BROWSER_TEST_DIR: dir, BROWSER_TEST_PORT: String(port) }),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    stopWithTempDirs(child)
    let out = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { out += chunk })
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`the Electron harness did not finish:\n${out.slice(-4000)}`)) }, 150_000)
    child.on('close', () => { clearTimeout(timer); resolve(out.slice(-4000)) })
  })
  const file = path.join(dir, 'result.json')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  fs.rmSync(dir, { recursive: true, force: true })
  assert.ok(text !== null, `no result from the Electron harness:\n${output}`)
  result = JSON.parse(text) as Result
  assert.equal(result.error, undefined, result.error)
})

test('the press in the payment site\'s window makes no window and asks the other host nothing; the address is told to the app', { skip }, () => {
  assert.deepEqual(result.afterPay, { pressed: 'ok', asked: ['https://bill.test/receipt?no=7'], billAsked: [], windows: 1 })
})

test('the other site\'s window opens it, a press there brings the file, nothing its page sends arrives, and the window goes', { skip }, () => {
  assert.deepEqual([result.receipt, result.downloaded, result.said], [true, 'ok', 'file-received'])
  assert.equal(result.top, false, 'the start page, which moves off the listed hosts, is never asked for')
  assert.equal(result.read, '%PDF-1.4 fictional receipt')
  assert.deepEqual(result.posts, [])
  assert.equal(result.windows, 1, 'only the payment site\'s window is left')
})
