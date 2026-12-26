/**
 * A write run's held page write when the window's DevTools connection goes (agent-browser.md "Writes within frames, in the
 * app"), in a real Electron window against a fictional local HTTPS site (tests/browser-window-harness/write-detach.ts).
 * Chromium lets go of every request paused under DevTools Fetch when the connection goes, past the request hook it already
 * passed: before the fix the page's original then reached the site without a permit (cut before the permit) or after the
 * run's copy (two writes). Whatever the moment and the way it goes, the site gets the permitted copy once or nothing.
 * Runs where a window can be made (macOS in CI, `client-tests.mjs` MACOS).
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

interface Case {
  when: 'before-permit' | 'sending' | 'after-answer'
  how: 'detach' | 'close' | 'reload'
  kind: 'fetch' | 'keepalive' | 'form'
  entered: boolean
  permits: number
  reports: string[]
  copies: number
  originals: number
  records: string[]
  page: unknown
}
interface Landed { url: string; text: string | null }
interface Lost { how: string; kind: string; entered: boolean; reached: boolean; answers: string[]; attached: boolean; alive: boolean; handed: number; before: number; after: number; told: boolean[] }
interface HeldReads { kind: string; who: string | null; entered: boolean; held: boolean; loading: boolean; ms: number; field: string | null; address: string | null; route: string[][] | null; sameLogin: boolean; login: boolean; page: unknown; byElectron: { read: boolean; ms: number } }
interface Result { error?: string; cases: Case[]; reads: HeldReads[]; gone: Lost[]; uncut: { answer: unknown; formLanded: Landed; redirectLanded: Landed; fetchRedirect: unknown; copies: number; originals: number; records: string[] } }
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
  const dir = makeTempDir('acb-write-detach-')
  fs.writeFileSync(path.join(dir, 'cert.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = op.test', '[ext]', 'subjectAltName = DNS:op.test'].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', path.join(dir, 'cert.cnf')], { stdio: 'ignore' })
  const port = await freePort()
  const electron = electronPath()
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(electron, [path.join(clientDir, 'tests/browser-window-harness/write-detach.ts')], {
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
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 320_000)
    child.on('close', () => { clearTimeout(timer); if (timedOut) reject(new Error(`the Electron harness did not finish:\n${out.slice(-4000)}`)); else resolve(out.slice(-4000)) })
  })
  const file = path.join(dir, 'result.json')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  fs.rmSync(dir, { recursive: true, force: true })
  assert.ok(text !== null, `no result from the Electron harness:\n${output}`)
  result = JSON.parse(text) as Result
  assert.equal(result.error, undefined, result.error)
})

const label = (c: Case) => `${c.kind} cut ${c.when} by ${c.how}`

test('whenever and however the window\'s DevTools connection goes, the site gets the permitted copy once or nothing — never the page\'s own original', { skip }, () => {
  assert.equal(result.cases.length, 9)
  for (const c of result.cases) {
    assert.equal(c.entered, true, label(c))
    assert.equal(c.originals, 0, `${label(c)}: the page's original reached the site (${JSON.stringify(c)})`)
    assert.ok(c.copies <= 1, `${label(c)}: two copies`)
    if (c.copies === 1) assert.ok(c.permits >= 1, `${label(c)}: a copy without a permit`)
  }
})

test('a write the page itself gave up or left behind before it was parked, refused or parked all the same, never reaches the site, while the connection lives and after the window closed; one the connection went under does, and is told so', { skip }, t => {
  assert.equal(result.gone.length, 14)
  // All of them first: a failure below hides none of what was measured.
  for (const g of result.gone) t.diagnostic(JSON.stringify(g))
  const refused = (g: Lost) => g.answers.some(a => a.startsWith('Fetch.continueRequest: ') && !a.endsWith(': ok'))
  assert.ok(result.gone.some(g => g.how !== 'detach' && refused(g)), 'one of them at least was gone before it was parked')
  for (const g of result.gone) {
    const of = JSON.stringify(g)
    // Chromium may still park a write its page let go of (`keepalive`): it is held as any other.
    assert.deepEqual([g.entered, g.reached], [true, true], of)
    if (refused(g)) assert.equal(g.handed, 0, of)
    // Nothing of it can have left: nothing is said of it, then or when the window closes.
    if (g.how !== 'detach' && g.how !== 'second-closes' && refused(g)) assert.deepEqual(g.told, [], of)
    if (g.before + g.after > 0) assert.ok(g.told.includes(true), `it reached the site and nothing said so: ${of}`)
    // The window itself went, and its connection with it: whether it had left is for the run to be told (above).
    if (g.how === 'second-closes') continue
    if (g.how === 'detach') { assert.deepEqual([g.before, g.told], [1, [true]], of); continue }
    assert.deepEqual([g.attached, g.alive], [true, true], of)
    assert.deepEqual([g.before, g.after], [0, 0], of)
  }
})

test('while a page\'s write is held, a form\'s too, what is asked of the page is answered at once: its fields\' names, whom it goes through, whose login it is; the page is changed by none of it and sees none', { skip }, t => {
  assert.equal(result.reads.length, 4)
  for (const r of result.reads) t.diagnostic(JSON.stringify(r))
  assert.ok(result.reads.some(r => r.kind === 'form' && r.loading), 'a page whose form is held counts as loading')
  // The control: by Electron's own way a page whose form is held is not read at all, one whose fetch is held is.
  assert.deepEqual(result.reads.map(r => [r.kind, r.byElectron.read]), [['form', false], ['form', false], ['fetch', true], ['fetch', true]])
  for (const r of result.reads) {
    const of = JSON.stringify(r)
    assert.deepEqual([r.entered, r.held, r.field, r.address], [true, true, '件名', '/ask'], of)
    assert.deepEqual(r.route, [['1次承認', '見本 花子'], ['2次承認', '見本 太郎']], of)
    assert.deepEqual([r.login, r.sameLogin], r.who === null ? [false, false] : [true, true], of)
    assert.ok(r.ms < 4_000, `${of}: waited`)
    assert.deepEqual(r.page, { touched: '', changed: 0, more: 0, mine: 'its own' }, of)
  }
})

test('cut before the permit nothing reaches the site, and the write is said not sent (no original can have gone)', { skip }, () => {
  for (const c of result.cases.filter(x => x.when === 'before-permit')) {
    assert.equal(c.copies + c.originals, 0, label(c))
    assert.deepEqual(c.records, ['not-sent'], label(c))
    // A permit already given is reported not sent (the server's unit is used; nothing reached the site).
    assert.deepEqual(c.reports, ['not_sent'], label(c))
  }
})

test('a write never says "not sent" when it reached the site, and a copy cut on its way keeps its own result', { skip }, () => {
  for (const c of result.cases) {
    if (c.copies > 0) assert.notEqual(c.records[0], 'not-sent', label(c))
  }
  const sending = result.cases.find(c => c.when === 'sending' && c.how === 'detach' && c.kind === 'fetch')!
  assert.deepEqual(sending.records, ['done'], 'the copy answered after the cut is done, not unknown')
  assert.deepEqual(sending.reports, ['done'])
})

test('uncut, the page still gets the site\'s answer through its held write (its flow goes on): a fetch\'s answer, a form\'s page at the address it posted to, a 303 to a relative address followed from there', { skip }, () => {
  const n = result.cases.length
  assert.deepEqual(result.uncut.answer, { status: 201, body: { id: 7, name: `w${n}` } })
  assert.equal(result.uncut.formLanded.url, 'https://op.test/w/save')
  assert.deepEqual(JSON.parse(result.uncut.formLanded.text ?? 'null'), { id: 7, name: `f${n}` })
  // The answer is given at the parked pause: a relative Location is still read from the address the page posted to.
  assert.deepEqual(result.uncut.redirectLanded, { url: 'https://op.test/w/done', text: 'done page' })
  assert.deepEqual(result.uncut.fetchRedirect, { url: 'https://op.test/w/done', status: 200, text: 'done page' })
  assert.equal(result.uncut.copies, 4)
  assert.equal(result.uncut.originals, 0)
  assert.deepEqual(result.uncut.records, ['done', 'done', 'done', 'done'])
})
