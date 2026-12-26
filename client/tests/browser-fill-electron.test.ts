/**
 * Many fields in one answer (`fill`, shared/browser-operator-fill.ts) in the app's real window: forty fields of a form that
 * counts as it is typed into go in on one answer; a page that saves by itself, asks something, or turns a field into a
 * password field meanwhile ends it there with a true count, and nothing after it is entered (tests/browser-window-harness/fill.ts).
 */
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeTempDir, stopWithTempDirs } from '../../shared/testing/temp-dirs'
import { electronPath, skip } from './real-electron'

const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

interface Told { do: string; outcome: string; why?: string; filled: number; of: number; pageWrite?: string; dialogs?: unknown[]; changed?: unknown[] }
interface Form { entered: boolean; end: string; history: Told[]; values: string[]; totals: string | null; held: number; saved: number; ms: number; logged: number }
interface Result { error?: string; rows: Form; autosave: Form; turns: Form; asks: Form }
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
  const dir = makeTempDir('acb-fill-')
  fs.writeFileSync(path.join(dir, 'cert.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = op.test', '[ext]', 'subjectAltName = DNS:op.test'].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', path.join(dir, 'cert.cnf')], { stdio: 'ignore' })
  const port = await freePort()
  const electron = electronPath()
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(electron, [path.join(clientDir, 'tests/browser-window-harness/fill.ts')], {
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
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 240_000)
    child.on('close', () => { clearTimeout(timer); if (timedOut) reject(new Error(`the Electron harness did not finish:\n${out.slice(-4000)}`)); else resolve(out.slice(-4000)) })
  })
  const file = path.join(dir, 'result.json')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  fs.rmSync(dir, { recursive: true, force: true })
  assert.ok(text !== null, `no result from the Electron harness:\n${output}`)
  result = JSON.parse(text) as Result
  assert.equal(result.error, undefined, result.error)
})

test('forty fields, a date and a choice among them, go in on one answer while the form counts; each is read back, one kept in the page\'s own form', { skip }, t => {
  const r = result.rows
  t.diagnostic(`forty fields in ${r.ms} ms`)
  assert.deepEqual([r.entered, r.end, r.logged], [true, 'answer', 40])
  assert.deepEqual([r.history[0].do, r.history[0].outcome, r.history[0].filled, r.history[0].of], ['fill', 'ok', 40, 40], JSON.stringify(r.history))
  assert.deepEqual(r.values, [...Array.from({ length: 19 }, () => ['2', '1,500']).flat(), '2027-01-20', '継続'])
  assert.equal(r.totals, `合計 ${19 * 3000}`)
})

test('a page that saves by itself, turns a field into a password field, or asks something: it stops there, the count true, the fields after it empty, nothing sent', { skip }, () => {
  const { autosave, turns, asks } = result
  const at = (r: Form) => [r.history[0].outcome, r.history[0].filled, r.history[0].of]
  assert.deepEqual(at(autosave), ['stopped', 3, 6], JSON.stringify(autosave))
  assert.equal(autosave.history[0].pageWrite, 'page-wrote')
  assert.deepEqual([autosave.held, autosave.saved, autosave.values.slice(3)], [1, 0, ['', '', '']])
  assert.deepEqual([...at(turns), turns.history[0].why], ['refused', 2, 6, 'password'], JSON.stringify(turns))
  assert.deepEqual(turns.values, ['見本', '見本', '', '', '', ''])
  assert.deepEqual(at(asks), ['stopped', 3, 6], JSON.stringify(asks))
  assert.equal(asks.history[0].dialogs?.length, 1)
  assert.deepEqual(asks.values.slice(3), ['', '', ''])
})
