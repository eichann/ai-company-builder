/**
 * While a page's write is held the app asks that page whose login it is, what its fields are called and whom it goes through.
 * A page whose form is held counts as loading, and takes no script of Electron's until it is answered: it is read all the
 * same, at once, out of the page's sight, or not at all. In the app's real window (tests/browser-window-harness/held-reads.ts).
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
interface Read {
  press: string; who: string | null; does?: string; lines?: number; looked?: true; error?: string; entered: boolean; held: boolean; loading: boolean; ms: number[]; downMs: number; saved: number
  field: string | null; route: string[][] | string | null; first: boolean; login: boolean | null; twice: boolean | null; page: unknown; byElectron: boolean
}
let reads: Read[]
let enters: Array<{ press: string; error?: string; entered: boolean; did: string[]; ms: number; unseen: string[][] | null; saved: number }>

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
  const dir = makeTempDir('acb-held-reads-')
  fs.writeFileSync(path.join(dir, 'cert.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = op.test', '[ext]', 'subjectAltName = DNS:op.test'].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', path.join(dir, 'cert.cnf')], { stdio: 'ignore' })
  const port = await freePort()
  const electron = electronPath()
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(electron, [path.join(clientDir, 'tests/browser-window-harness/held-reads.ts')], {
      cwd: clientDir,
      env: electronEnv({ BROWSER_TEST_DIR: dir, BROWSER_TEST_PORT: String(port) }),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    stopWithTempDirs(child)
    let out = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { out += chunk })
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 230_000)
    child.on('close', () => { clearTimeout(timer); if (timedOut) reject(new Error(`the Electron harness did not finish:\n${out.slice(-4000)}`)); else resolve(out.slice(-4000)) })
  })
  const file = path.join(dir, 'result.json')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  fs.rmSync(dir, { recursive: true, force: true })
  assert.notEqual(text, null, `no result from the Electron harness:\n${output}`)
  const result = JSON.parse(text!) as { error?: string; reads: Read[]; enters: typeof enters }
  reads = result.reads
  enters = result.enters
  assert.equal(result.error, undefined, `${result.error}\n${JSON.stringify(reads)}\n${output}`)
})
const FORM = 'フォームで送る'
const ROUTE = [['1次承認', '見本 花子'], ['2次承認', '見本 太郎']]

test('the login, the fields\' names and whom it goes through are read at once while a form is held, as while a fetch is; nothing reaches the site', { skip }, t => {
  // All of them first: a failure below hides none of what was measured.
  for (const r of reads) t.diagnostic(JSON.stringify(r))
  assert.equal(reads.length, 10)
  for (const r of reads) assert.deepEqual([r.error, r.entered, r.held, r.first, r.saved], [undefined, true, true, r.who !== null, 0], JSON.stringify(r))
  for (const r of reads.filter(x => !x.does && x.press !== 'あとで送る')) {
    const of = JSON.stringify(r)
    assert.equal(r.loading, r.press === FORM, `${of}: a page whose form is held counts as loading`)
    assert.deepEqual([r.login, r.twice], r.who === null ? [null, null] : [true, true], of)
    // A page longer than is taken is not read whole: whom it goes through is not known, though its table is at the top.
    assert.deepEqual([r.field, r.route], ['件名', r.lines ? 'unread' : ROUTE], of)
    assert.ok(r.ms.every(ms => ms < 2_500), `${of}: waited`)
    assert.ok(r.downMs >= 0 && r.downMs < 1_500, `${of}: the press waited for it`)
    // Why it is needed: by Electron's own way a page whose form is held is not read.
    assert.equal(r.byElectron, r.press !== FORM, of)
  }
})

test('the page sees none of it and is changed by none of it', { skip }, () => {
  for (const r of reads.filter(x => x.press !== 'あとで送る')) assert.deepEqual(r.page, { touched: '', changed: 0, more: 0, found: [] }, JSON.stringify(r))
})

test('a page that keeps the call back or passes it on too late is not read; one that looks for what listens finds nothing; a form sent after the action is over is not read, and nobody waits', { skip }, () => {
  const by = (does: string) => reads.find(r => r.does === does)!
  for (const does of ['stops', 'delays']) assert.deepEqual([by(does).login, by(does).twice, by(does).route], [null, null, null], JSON.stringify(by(does)))
  assert.deepEqual([by('guesses').login, by('guesses').twice, by('guesses').route], [true, true, ROUTE], JSON.stringify(by('guesses')))
  const late = reads.find(r => r.press === 'あとで送る')!
  assert.deepEqual([late.loading, late.login, late.route], [true, null, null], JSON.stringify(late))
  assert.ok(late.ms.every(ms => ms < 1_000), JSON.stringify(late))
})

test('what the AI put in by real presses is compared as the write is held, sent by a form or as an object of the page\'s own: what differs from the values shown is told, the values as shown are not', { skip }, t => {
  for (const e of enters) t.diagnostic(JSON.stringify(e))
  const differs = [['金額', '12,000円', '120,000'], ['納期', '2027年1月20日', '2027-01-21'], ['個数', '1', '2'], ['部署', '営業部', '総務部'], ['知らせる', '付ける', '印を外しました']]
  assert.deepEqual(enters.map(e => [e.error, e.entered, new Set(e.did).size, e.did[0], e.saved]), Array(4).fill([undefined, true, 1, 'ok', 0]))
  const told = (e: typeof enters[number]) => [...e.unseen ?? []].sort((a, b) => differs.findIndex(d => d[0] === a[0]) - differs.findIndex(d => d[0] === b[0]))
  assert.deepEqual(enters.map(told), [differs, differs, [], []])
  assert.ok(enters.every(e => e.ms < 2_500))
})
