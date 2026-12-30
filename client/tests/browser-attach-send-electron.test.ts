/**
 * A file sent with no company Skill, by each way a page takes it, in a real Electron against fictional practice pages
 * (tests/browser-window-harness/attach-send.ts and attach-send-pages.ts). One code path for every page: nothing in the
 * app knows any of them. Judged by what the receiving server got. Runs where a window can be made (macOS in CI,
 * `client-tests.mjs` MACOS).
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

interface Row {
  error?: string
  attach?: { ok: boolean; why?: string }
  approved?: string[]
  records?: Array<[string, string | null]>
  cards: Array<Array<{ label: string; value: string }>>
  permits: unknown[]
  server: Array<{ path: string; real: boolean }>
}
let rows: Record<string, Row>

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
  const dir = makeTempDir('acb-attach-send-')
  fs.writeFileSync(path.join(dir, 'cert.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = op.test', '[ext]', 'subjectAltName = DNS:op.test'].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', path.join(dir, 'cert.cnf')], { stdio: 'ignore' })
  const port = await freePort()
  const electron = electronPath()
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(electron, [path.join(clientDir, 'tests/browser-window-harness/attach-send.ts')], {
      cwd: clientDir,
      env: electronEnv({ BROWSER_TEST_DIR: dir, BROWSER_TEST_PORT: String(port) }),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    stopWithTempDirs(child)
    let out = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { out += chunk })
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 330_000)
    child.on('close', () => { clearTimeout(timer); if (timedOut) reject(new Error(`the Electron harness did not finish:\n${out.slice(-4000)}`)); else resolve(out.slice(-4000)) })
  })
  const file = path.join(dir, 'result.json')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  fs.rmSync(dir, { recursive: true, force: true })
  assert.ok(text !== null, `no result from the Electron harness:\n${output}`)
  const result = JSON.parse(text) as { error?: string; rows: Record<string, Row> }
  rows = result.rows
  for (const [name, row] of Object.entries(rows ?? {})) console.log(`ATTACH ${name}: ${JSON.stringify(row)}`)
  assert.equal(result.error, undefined, result.error)
})

for (const name of ['form', 'on-select', 'hidden-field', 'renamed', 'clears-field', 'chooser', 'chooser-made', 'drop', 'drop-again']) {
  test(`${name}: the site gets the real file once, after a press of a card that names it`, { skip }, () => {
    const row = rows[name]!
    assert.equal(row.error, undefined, row.error)
    assert.equal(row.attach?.ok, true, JSON.stringify(row.attach))
    assert.deepEqual(row.server, [{ path: `/u/${name}`, real: true }], JSON.stringify(row.records))
    assert.equal(row.cards.length, 1)
    assert.ok(row.cards[0]!.some(i => i.value.startsWith('見本.txt\n')), JSON.stringify(row.cards))
    assert.equal(row.permits.length, 1)
  })
}

test('two empty parts: which one is meant is not known, so nothing is asked and nothing is sent', { skip }, () => {
  const row = rows['two-empty']!
  assert.deepEqual([row.server, row.cards, row.permits], [[], [], []])
  assert.equal(row.records?.[0]?.[0], 'refused')
})

test('a button that opens no chooser: nothing is attached, held or sent', { skip }, () => {
  const row = rows['button-without-chooser']!
  assert.deepEqual(row.attach, { ok: false, why: 'not-file' })
  assert.deepEqual([row.approved, row.server, row.cards], [[], [], []])
})

test('stopped before the chooser came: nothing is put into the page, held or sent', { skip }, () => {
  const row = rows['chooser-stopped']!
  assert.equal(row.attach?.ok, false, JSON.stringify(row.attach))
  assert.deepEqual([row.approved, row.server, row.cards], [[], [], []])
})

test('in a company Skill\'s run, a place with no field name takes no file and says so', { skip }, () => {
  for (const name of ['drop-skill', 'chooser-made-skill']) {
    const row = rows[name]!
    assert.deepEqual(row.attach, { ok: false, why: 'no-field' }, name)
    assert.deepEqual([row.approved, row.server, row.cards], [[], [], []], name)
  }
})

test('without the press the site gets nothing', { skip }, () => {
  const row = rows['not-pressed']!
  assert.equal(row.cards.length, 1)
  assert.deepEqual([row.server, row.permits], [[], []])
})
