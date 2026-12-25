/**
 * The same input for each row of a CSV, in a real Electron window through the real wiring
 * (tests/browser-window-harness/list.ts), on two pages that have nothing in common. The rules without a window:
 * browser-list-work.test.ts. Runs where a window can be made (macOS in CI, `client-tests.mjs` MACOS); never shown.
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

interface Listed { error?: string; phase: string; states: string[]; sitesAtFirstCard: number; log: string[]; runs: number; respelled: Array<{ column: string }>; site: Array<{ body: string }> }
let result: Record<'goods' | 'seats', Listed>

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
  const dir = makeTempDir('acb-browser-list-')
  fs.writeFileSync(path.join(dir, 'cert.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = op.test', '[ext]', 'subjectAltName = DNS:op.test'].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', path.join(dir, 'cert.cnf')], { stdio: 'ignore' })
  const ports = [await freePort(), await freePort(), await freePort()]
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(electronPath(), [path.join(clientDir, 'tests/browser-window-harness/list.ts')], {
      cwd: clientDir,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '', NODE_OPTIONS: '--import tsx', BROWSER_TEST_DIR: dir, BROWSER_TEST_PORTS: ports.join(',') },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    stopWithTempDirs(child)
    let out = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { out += chunk })
    // The harness itself tells a list that stands still; this is for one that cannot even do that.
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 600_000)
    child.on('close', () => { clearTimeout(timer); if (timedOut) reject(new Error(`the Electron harness did not finish:\n${out.slice(-4000)}`)); else resolve(out.slice(-4000)) })
  })
  const file = path.join(dir, 'result.json')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  fs.rmSync(dir, { recursive: true, force: true })
  assert.ok(text !== null, `no result from the Electron harness:\n${output}`)
  result = JSON.parse(text) as typeof result
})

/** Every row went in once, none before the first press; the first was entered again in the site's own way of writing. */
function assertThrough(r: Listed) {
  assert.equal(r.error, undefined, r.error)
  const all = JSON.stringify(r)
  assert.deepEqual([r.phase, r.states], ['finished', ['done', 'done', 'done', 'done']], all)
  assert.equal(r.sitesAtFirstCard, 0, 'nothing reached the site before the first press')
  assert.equal(r.log.filter(l => l === 'press').length, 3, all)
  assert.equal(r.runs, 5, 'four rows, and the first one entered again in the site\'s way')
}

test('a list by a form the browser submits: every row of a CSV goes in once, nothing before the first press, a number in the site\'s own way', { skip }, () => {
  const { goods } = result
  assertThrough(goods)
  const forms = goods.site.map(s => new URLSearchParams(s.body)).map(f => ['nm', 'plc', 'amt', 'kind'].map(k => f.get(k)).join('|'))
  assert.deepEqual(forms.sort(), ['台車|事務室|21000|own', '机 A|会議室|12000|own', '机 B|事務室|13500|own', '棚|会議室|9800|own'].sort())
  assert.deepEqual(goods.respelled.map(x => x.column), ['取得額'])
})

test('a list by a page that saves by itself: every row of a CSV goes in once, nothing before the first press, a day in the site\'s own way', { skip }, () => {
  const { seats } = result
  assertThrough(seats)
  const saved = seats.site.map(s => JSON.parse(s.body) as Record<string, string>).map(b => `${b.day}|${b.who}|${b.status}`)
  assert.deepEqual(saved.sort(), ['2027-02-01|見本 一郎|open', '2027-02-02|見本 花子|open', '2027-02-03|見本 次郎|open', '2027-02-04|見本 三郎|open'].sort())
  assert.deepEqual(seats.respelled.map(x => x.column), ['日にち'])
})
