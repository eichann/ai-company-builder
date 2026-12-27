/**
 * Many fields in one answer (`fill`, shared/browser-operator-answer.ts) in the app's real window: forty fields of a page
 * that counts them as they are typed go in on one answer; a row whose own words change takes more answers; a page that
 * saves by itself, asks something, or turns a field into a password field ends it there with a true count, and nothing
 * after it is entered (tests/browser-window-harness/fill.ts).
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

interface Told { do: string; outcome: string; why?: string; filled: number; of: number; pageWrite?: string; typed?: string; dialogs?: unknown[]; changed?: unknown[] }
interface Form { entered: boolean; end: string; history: Told[]; values: string[]; totals: string | null; heard: string | null; plain: string | null; held: number; saved: number; ms: number; fills: number; logged: number; trail: Array<{ fill?: unknown }> }
interface Result { error?: string; forty: Form; rows: Form; autosave: Form; turns: Form; asks: Form; cuts: Form; back: Form; clears: Form; hears: Form; screens: Form; unpicks: Form; inside: { entered: boolean; clean: boolean; framesUnread?: number; elements: number; text: string; presses: unknown[] } }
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

test('forty fields, a date and a choice among them, go in on one answer while the page counts them; each is read back', { skip }, t => {
  const r = result.forty
  t.diagnostic(`forty fields in ${r.ms} ms`)
  assert.deepEqual([r.entered, r.end, r.fills, r.logged], [true, 'answer', 1, 40], JSON.stringify(r))
  assert.deepEqual([r.history[0].outcome, r.history[0].filled, r.history[0].of], ['ok', 40, 40])
  assert.deepEqual(r.values, [...Array(38).fill('1,500'), '2027-01-20', '継続'])
  assert.equal(r.totals, '入った数 39')
})

test('a row whose own words change as it is typed into: it stops there with a true count, and the rest goes in on the next answers, each field once', { skip }, t => {
  const r = result.rows
  t.diagnostic(`eight fields of four rows in ${r.fills} answers`)
  assert.ok(r.history.slice(0, -1).every(h => h.outcome === 'refused' && h.why === 'moved'), JSON.stringify(r))
  assert.equal(r.history.reduce((n, h) => n + h.filled, 0), 8)
  assert.deepEqual([r.values, r.totals], [Array.from({ length: 4 }, () => ['2', '1500']).flat(), '合計 12000'])
})

test('a page that saves by itself, asks something, or turns a field into a password field: it stops there, the count true, the fields after it empty, nothing sent', { skip }, () => {
  const { autosave, turns, asks } = result
  const at = (r: Form) => [r.history[0].outcome, r.history[0].filled, r.history[0].of]
  assert.deepEqual(at(autosave), ['stopped', 3, 6], JSON.stringify(autosave))
  assert.equal(autosave.history[0].pageWrite, 'page-wrote')
  assert.deepEqual([autosave.held, autosave.saved, autosave.values.slice(3)], [1, 0, ['', '', '']])
  assert.deepEqual(at(asks), ['stopped', 3, 6], JSON.stringify(asks))
  assert.equal(asks.history[0].dialogs?.length, 1)
  assert.deepEqual(asks.values.slice(3), ['', '', ''])
  // The page now asks for a sign-in: the operator is not asked again, and the card's row has the count.
  assert.deepEqual([turns.fills, turns.trail.map(s => s.fill)], [0, [{ names: ['欄一', '欄丁'], of: 6 }]], JSON.stringify(turns))
  assert.deepEqual(turns.values, ['見本', '見本', '', '', '', ''])
})

test('fields that a later one emptied or put back are not counted and are named; the date and the rest stand', { skip }, () => {
  const r = result.clears
  assert.deepEqual([r.history[0].outcome, r.history[0].filled, r.history[0].of], ['stopped', 3, 5], JSON.stringify(r))
  assert.deepEqual(r.values, ['', '見本', '2027-01-20', '新規', '見本'])
  assert.deepEqual(r.trail[0].fill, { names: ['個数', '納期', '備考'], of: 5, gone: ['品名', '区分'] })
})

test('typed again after a fill whose save was lost: a page made with React hears nothing and each is told as not known to be saved; opened again (also the screen its `#` names), it hears each field once and holds it', { skip }, () => {
  for (const r of [result.hears, result.screens]) {
    assert.equal(r.heard, '品名=見本 納期=2027-01-20', JSON.stringify(r))
    assert.equal(r.totals, '品名=見本 納期=2027-01-20')
    assert.deepEqual(r.values, ['見本', '2027-01-20'])
    assert.deepEqual((r.history as Array<{ do: string; outcome: string; saved?: string }>).map(h => [h.do, h.outcome, h.saved ?? null]), [
      ['fill', 'stopped', null], ['type', 'stopped', 'unknown-reopen'], ['type', 'stopped', 'unknown-reopen'], ['go', 'ok', null], ['type', 'ok', null], ['type', 'ok', null]])
  }
  assert.equal(result.screens.plain, '|入口の画面', 'an address the operator goes to by itself is as it was')
})

test('a choice the page puts back a moment later: not counted, and nothing after it is entered', { skip }, () => {
  const r = result.unpicks
  assert.deepEqual([r.history[0].outcome, r.history[0].filled, r.history[0].typed], ['stopped', 1, 'value-changed'], JSON.stringify(r))
  assert.deepEqual(r.values, ['見本', '新規', ''])
})

test('a field that takes only part of it, or that the page puts back to what it was: not counted, and nothing after it is entered', { skip }, () => {
  for (const [form, typed, third] of [[result.cuts, 'value-cut', '見'], [result.back, 'value-changed', '900']] as const) {
    assert.deepEqual([form.history[0].outcome, form.history[0].filled, form.history[0].typed], ['stopped', 2, typed], JSON.stringify(form))
    assert.deepEqual(form.values, ['見本', '見本', third, '', '', ''])
  }
})

test('a page with frames, one of a site the window refuses among them: the operator works on, is told how many it cannot read, and a press into one does nothing', { skip }, () => {
  const refused = { ok: false, why: 'frame' }
  assert.deepEqual(result.inside, { entered: true, clean: true, framesUnread: 3, elements: 0, text: '注文', presses: [refused, refused, refused] })
})
