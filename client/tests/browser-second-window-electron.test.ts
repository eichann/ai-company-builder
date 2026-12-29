/**
 * A window the site opens beside its page (a picker, a detail) is worked by the AI with the actions it already has, and
 * nothing gets past the guards through it: only the operated host's, from a real press, one at a time; every write of it
 * held like the page's, from its first moment on; gone with the AI's use of the window. In the app's real window
 * (tests/browser-window-harness/second-window.ts).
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

type Result = Record<string, unknown> & { error?: string; got: string[] }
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
  const dir = makeTempDir('acb-second-window-')
  fs.writeFileSync(path.join(dir, 'cert.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = op.test', '[ext]', 'subjectAltName = DNS:op.test'].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', path.join(dir, 'cert.cnf')], { stdio: 'ignore' })
  const port = await freePort()
  const electron = electronPath()
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(electron, [path.join(clientDir, 'tests/browser-window-harness/second-window.ts')], {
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
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 330_000)
    child.on('close', () => { clearTimeout(timer); if (timedOut) reject(new Error(`the Electron harness did not finish:\n${out.slice(-4000)}`)); else resolve(out.slice(-4000)) })
  })
  const file = path.join(dir, 'result.json')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  fs.rmSync(dir, { recursive: true, force: true })
  assert.ok(text !== null, `no result from the Electron harness:\n${output}`)
  result = JSON.parse(text) as Result
  assert.equal(result.error, undefined, result.error)
})

const PICKER = ['q:名前', 'pin:暗証*']
/** Everything but reads and connections: which of those were made is the fifth test's. */
const POSTS = () => result.got.filter(g => !/^(GET|HEAD|UPGRADE) /.test(g))

test('the operator picks in the site\'s own window with its ordinary actions, and the page has the value', { skip }, () => {
  assert.equal(result.entered, true)
  assert.deepEqual(result.opened, { window: 'site-opened-new-window-now-shown', windows: 2, focused: false, onTop: false, login: true, titles: ['ブラウザ操作 — op.test', 'ブラウザ操作 — op.test（サイトが開いた小窓）'] })
  assert.deepEqual(result.screen, { drawn: true, mostlyBlue: true }, 'the picture is of the window shown')
  assert.equal(result.secondSeen, false, `the site's own window was on the screen (the first one: ${result.firstSeen})`)
  assert.equal(result.key, 'ok')
  assert.deepEqual(result.picked, { outcome: 'ok', window: 'new-window-closed-first-window-shown', windows: 1 })
  assert.equal(result.value, '青空文具')
  assert.deepEqual([result.whileEmpty, result.addressed], [{ sees: true, windows: 2 }, true])
  assert.deepEqual(result.frontAsked, { windows: 2, focused: false })
  assert.deepEqual(result.detail, { windows: 2, text: true })
  assert.deepEqual(result.back, { outcome: 'ok', window: 'new-window-closed-first-window-shown', windows: 1 })
})

test('a write of the second window is held for the run and answered by it; none reaches the site, not even one sent as it opens or as it closes', { skip }, () => {
  assert.deepEqual(result.heldInSecond, ['POST /in-second'])
  assert.equal(result.fulfilled, true)
  assert.deepEqual(POSTS(), [])
  assert.equal((result.closing as { windows: number }).windows, 1)
  // The run's later writes are not given up because of it.
  assert.deepEqual(result.detached, [])
})

test('a form sent into a window the site opened empty is stopped, told and never asked again as a read; one that reads opens', { skip }, () => {
  assert.deepEqual(result.formInto, { windows: 1, told: ['page-send-stopped'] })
  assert.ok(!result.got.some(g => g.includes('/posted-into')))
  assert.equal(result.readInto, true)
})

test('a held write\'s card and the look after it are read from the page that made it, whichever is shown; one that is gone, stuck or on another page by now is known as the operator last saw it, a password field as one', { skip }, () => {
  const from = result.from as Record<string, unknown>
  assert.deepEqual(from['/in-second'], { fields: PICKER, site: true, gone: false, behind: false, shows: false })
  assert.deepEqual(from['/from-first'], { fields: ['who:取引先'], site: false, gone: false, behind: true, shows: true })
  assert.deepEqual(from['/in-second later'], { fields: PICKER, site: true, gone: true, behind: false })
  // It sent, and closed itself a moment later.
  assert.deepEqual(from['/closing-soon'], { fields: PICKER, site: true, gone: true, behind: false })
  assert.deepEqual((from['/while-stuck'] as { fields: unknown }).fields, ['who:取引先'])
  assert.deepEqual((from['/moved-on'] as { fields: unknown }).fields, ['who:取引先'])
})

test('the second window saves no file, moves to no other site, keeps no connection open, opens no file dialog and is given no permission: each stopped and told, the window where it was, nothing at the other site', { skip }, () => {
  const at = 'https://op.test/pick'
  const stopped = (told: string[], page = '') => ({ told, at, windows: 2, page })
  assert.deepEqual({ ...(result.stops as object), この窓で聞く: 0, 元の窓で聞く: 0 }, {
    保存する: stopped(['download-not-saved']), よそを読む: stopped(['data-from-other-site-stopped']),
    よそへ移る: stopped(['move-to-other-site-stopped']), よそへ送られる: stopped(['move-to-other-site-stopped']), ファイルを選ぶ: stopped(['file-dialog-not-opened']),
    つなぐ: stopped([], 'つながらない'), 裏でつなぐ: stopped([], '裏で つながらない'), 許可を求める: stopped([], '許可 denied'), この窓で聞く: 0, 元の窓で聞く: 0,
  })
  // The person's own, once the AI let go of the window, are the only ones made.
  assert.deepEqual(result.got.filter(g => g.startsWith('UPGRADE')).sort(), ['UPGRADE /live-person', 'UPGRADE /live-person-shared'])
  assert.ok(!result.got.some(g => g.includes('other.test')), String(result.got))
})

test('a confirm is answered OK only in the window the operator pressed in: one that comes up in the other is cancelled', { skip }, () => {
  assert.equal((result.stops as Record<string, { page: string }>)['この窓で聞く'].page, '窓の答え true')
  assert.deepEqual([result.oks, result.asked], [['この窓で'], '元の答え false'])
})

test('no box of a second window ever comes up: cancelled, its gate on or not', { skip }, () => {
  assert.deepEqual(result.box, { boxes: 0, cancelled: true })
})

test('a print of the page never brings up the computer\'s print panel while the AI works, in either window, however it is asked: the keyboard stays with the person, the page goes on, and the operator hears it; the person\'s own print afterwards is theirs', { skip }, () => {
  const told = (name: string) => [name, ['print-stopped'], null, 0]
  assert.deepEqual((result.front as Record<string, unknown>).prints, [
    told('印刷する'), '印刷の後', told('命令で印刷する'), told('控えを印刷する'), ['取引先を探す', null, null, 0], told('一覧を印刷する'),
  ])
  assert.deepEqual(result.ownPrint, { printed: 1, boxes: 0 })
})

test('while the AI works, a page has only the ways of sending the gate is asked about, a window it opens too', { skip }, () => {
  assert.deepEqual((result.front as Record<string, unknown>).kinds, ['つなぎ方 undefined,undefined', 'undefined'])
})

test('no other window opens: from the second one, another site\'s, a second at once, one that sends, one no press asked for, one whose reading changes something', { skip }, () => {
  assert.deepEqual([result.deeper, result.otherSite, result.two, result.afterGo, result.posting, result.changing, result.again, result.late], [2, 1, 2, 1, 1, 1, 1, 1])
  assert.deepEqual(result.beside, { entered: true, told: ['new-window-not-opened'], windows: 1 }, 'nor beside a window that holds what it sends')
  assert.ok(!result.got.some(g => g.includes('/changes') || g.includes('deeper') || g.includes('again')))
})

test('a number of a window that is gone presses nothing on the page shown now', { skip }, () => {
  const r = result.staleRef as { outcome: string; why?: string }
  assert.deepEqual([r.outcome, r.why], ['refused', 'moved'])
  assert.equal(result.staleScreen, null, 'nor are its numbers drawn on a picture of that page')
})

test('the second window goes with the AI\'s use of the window, and with the window; the person\'s own page opens one of theirs', { skip }, () => {
  assert.deepEqual([result.beforeLeave, result.afterLeave, result.human, result.afterClose], [2, 1, 2, 0])
})

test('while the AI works, the site\'s own window lies behind every app\'s windows and never takes the keyboard, whoever opened the first and even when its page asks for the front; the person\'s own press shows it, still without the keyboard', { skip }, () => {
  // Behind: a level under the ordinary windows, which only a Mac has (browser-window-show.ts).
  const behind = process.platform === 'darwin'
  const each = {
    opened: { visible: true, behind, left: 0 }, asking: { visible: true, behind, left: 0 }, asked: { behind: false, keyboard: false },
  }
  const { typing, ai, person } = result.front as Record<string, unknown>
  assert.deepEqual([typing, ai, person], [true, each, each])
  assert.deepEqual((result.front as Record<string, unknown>).empty, { behind, keyboard: false }, 'one still empty is not brought')
})
