/**
 * The person watching the AI work in a site's window, measured in a real window (tests/browser-window-harness/watch.ts): the
 * keyboard never leaves ACB, their own press and key do not reach the page, the AI's press does; the glow and the pointer are on
 * the screen from the AI's start to its end, watched or not, and in none of the AI's pictures.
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

type Seen = { down: number; clicks: unknown[][]; width: number; height: number; shown: string }
/** Points of the light along three edges, around the pointer's place, and where neither is. */
interface Lit { edges: number[]; pointer: number; away: number }
interface Result {
  error?: string; typing: boolean; entered: boolean; before: Seen; pressed: Seen & { outcome: string; left: number }; typed: string
  covered: unknown; asked: unknown; personWhileAi: unknown; after: unknown; personAfter: { down: number; key: number }
  shown: Record<'start' | 'unwatched' | 'stays' | 'pressed' | 'dialog', Lit>; pictures: Record<string, string>; aiSees: number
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
  const dir = makeTempDir('acb-watch-')
  fs.writeFileSync(path.join(dir, 'cert.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = op.test', '[ext]', 'subjectAltName = DNS:op.test'].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', path.join(dir, 'cert.cnf')], { stdio: 'ignore' })
  const port = await freePort()
  const electron = electronPath()
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(electron, [path.join(clientDir, 'tests/browser-window-harness/watch.ts')], {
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

test('asking to watch, and every action after, leaves the keyboard in ACB', { skip }, () => {
  assert.equal(result.typing, true, 'the person was typing in ACB (the measure is live)')
  assert.equal(result.entered, true)
  assert.deepEqual(result.asked, { visible: true, focused: false, left: 0 })
  assert.equal(result.pressed.left, 0)
})

test('the AI presses the button through the layer, and the page is laid out as before', { skip }, () => {
  assert.deepEqual(result.covered, { layers: 1, focusable: false })
  assert.equal(result.pressed.outcome, 'ok')
  assert.deepEqual([result.pressed.down, result.pressed.clicks[0]!.slice(2)], [1, [true, 'BUTTON']])
  assert.deepEqual([result.pressed.width, result.pressed.height, result.pressed.shown], [result.before.width, result.before.height, 'visible'])
})

test('the person\'s own press and key do not reach the page while the AI has it, and do once it is theirs', { skip }, () => {
  assert.deepEqual(result.personWhileAi, { down: 0, key: 0, focused: false, appKeeps: true })
  assert.deepEqual(result.after, { layers: 0, focusable: true })
  assert.ok(result.personAfter.down > 0 && result.personAfter.key > 0, `the system's press and key do reach an uncovered page (else the measure above says nothing): ${JSON.stringify(result.personAfter)}`)
})

for (const [stage, words] of [
  ['start', 'as the AI takes the window, before its first action'],
  ['unwatched', 'at what it pressed, though nobody pressed ［見る］'],
  ['stays', 'still there between two actions, once ［見る］ is pressed'],
  ['pressed', 'at the button it pressed'],
  ['dialog', 'at the field it typed into, over the page\'s own modal dialog'],
] as const) {
  test(`on the screen: the bright frame, and the pointer ${words}`, { skip }, () => {
    if (result.pictures[stage]) console.log(`[watch ${stage}.jpg] ${result.pictures[stage]}`)
    const { edges, pointer, away } = result.shown[stage]
    // Of the 8 x 8 points looked at on each edge, the frame's bright line is at least half.
    assert.ok(edges.every(n => n >= 32), `the frame is bright on every side: ${JSON.stringify(result.shown[stage])}`)
    assert.ok(pointer >= 100, `the pointer is there: ${JSON.stringify(result.shown[stage])}`)
    assert.equal(away, 0, 'the page shows through elsewhere')
  })
}

test('the AI\'s picture of the page holds neither the frame nor the pointer', { skip }, () => {
  assert.equal(result.aiSees, 0)
})
