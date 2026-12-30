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

test('every practice page was measured in both windows', { skip }, () => {
  for (const rows of [result.product, result.bare]) for (const [name, row] of Object.entries(rows)) assert.equal(row.error, undefined, name)
})
