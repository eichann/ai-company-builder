/**
 * What the operator AI can do on a page besides pressing and typing — scroll, go to words, wait for words, see what cannot be
 * used now — in a real Electron window against a fictional local HTTPS site (tests/browser-window-harness/operator-tools.ts).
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
import { electronEnv } from './electron-env'
import { electronPath, skip } from './real-electron'

const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

interface About { length: number; truncated: boolean; before: number; after: number; first: boolean; answer: boolean; last: boolean }
interface Act { outcome: string; why?: string; scrolled?: { result: string; place?: { at: number; of: number } } }
interface Result {
  error?: string
  top: About; atAnswer: About; unknown: Act; found: Act; foundOnScreen: boolean; places: Act[]; upAgain: Act; upAtTop: Act; down: [Act, number]
  sideByRef: [Act, boolean[]]; feed: { went: string[]; last: boolean; tops: boolean[] }
  sought: Act[]
  one: { before: boolean; went: Act; after: boolean; left: boolean; onScreen: boolean }
  off: string[]; offActs: string[]; offTouched: string[]; onAct: string
  waitCut: [string, boolean]; waited: string; waitedText: boolean
  focusTold: string[]; tagEnter: Act; tags: string; others: string[]; heard: string[]; tabbedTo: string[]; refused: string[]; untouched: string[]
  asked: Array<{ kind: string; text: string; answered?: string }>; askedPage: string[]; askedInPreview: [string[], string[]]; password: string
  heldFirst: number; reachedWhileHeld: string[]; appHeard: number; askedPressed: unknown; heldForm: Array<[string, boolean]>
  pressed: string[]; scrolledAfterOk: string; held: string[]; reached: string[]
  hands: { did: Array<[string, string]>; held: string[] }
  frames: Record<'atLoad' | 'added' | 'again' | 'drawn', { left: number; clean: boolean }> & { said: string[]; reloadedBack: number; allowed: { left: number; clean: boolean } }
}
let r: Result

const freePort = () => new Promise<number>((resolve, reject) => {
  const server = net.createServer()
  server.listen(0, '127.0.0.1', () => { const { port } = server.address() as net.AddressInfo; server.close(() => resolve(port)) })
  server.on('error', reject)
})

before(async () => {
  if (skip) return
  const dir = makeTempDir('acb-operator-tools-')
  fs.writeFileSync(path.join(dir, 'cert.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = op.test', '[ext]', 'subjectAltName = DNS:op.test'].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', path.join(dir, 'cert.cnf')], { stdio: 'ignore' })
  const port = await freePort()
  const electron = electronPath()
  const output = await new Promise<string>(resolve => {
    const child = spawn(electron, [path.join(clientDir, 'tests/browser-window-harness/operator-tools.ts')], {
      cwd: clientDir,
      env: electronEnv({ BROWSER_TEST_DIR: dir, BROWSER_TEST_PORT: String(port) }),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    stopWithTempDirs(child)
    let out = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { out += chunk })
    const timer = setTimeout(() => child.kill('SIGKILL'), 300_000)
    child.on('close', () => { clearTimeout(timer); resolve(out.slice(-4000)) })
  })
  const file = path.join(dir, 'result.json')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  fs.rmSync(dir, { recursive: true, force: true })
  assert.ok(text !== null, `no result from the Electron harness:\n${output}`)
  r = JSON.parse(text) as Result
  assert.equal(r.error, undefined, r.error)
})

test('of a page too long to give whole, the operator gets the part around the screen, and how much is before and after', { skip }, () => {
  assert.deepEqual({ ...r.top, after: r.top.after > 0 }, { length: 30_000, truncated: true, before: 0, after: true, first: true, answer: false, last: false })
  assert.deepEqual({ ...r.atAnswer, before: r.atAnswer.before > 0 }, { ...r.atAnswer, before: true, length: 30_000, truncated: true, first: false, answer: true })
})

test('words are gone to wherever they are, whatever their width and markup; again goes to the next place, and words that are not there say so', { skip }, () => {
  assert.deepEqual(r.unknown, { outcome: 'refused', why: 'no-such-text' })
  assert.deepEqual(r.found, { outcome: 'ok', scrolled: { result: 'moved', place: { at: 1, of: 1 } } })
  assert.equal(r.foundOnScreen, true)
  assert.deepEqual(r.places.map(p => p.scrolled?.place), [{ at: 1, of: 2 }, { at: 2, of: 2 }, { at: 1, of: 2 }])
})

test('words deep in one long piece of text are gone to, and the part of the text given is the one around them', { skip }, () => {
  assert.deepEqual(r.one, { before: false, went: { outcome: 'ok', scrolled: { result: 'moved', place: { at: 1, of: 1 } } }, after: true, left: true, onScreen: true })
})

test('a scroll goes one screenful, and says when there is no more that way', { skip }, () => {
  assert.equal(r.upAgain.scrolled?.result, 'moved')
  assert.equal(r.upAtTop.scrolled?.result, 'already-at-end')
  assert.equal(r.down[0].scrolled?.result, 'moved')
  assert.ok(r.down[1] > 60 && r.down[1] < 100, `went ${r.down[1]}% of the screen`)
})

test('a pane is scrolled by an element or a point in it, alone, to the end of what it loads', { skip }, () => {
  assert.deepEqual(r.sideByRef, [{ outcome: 'ok', scrolled: { result: 'moved' } }, [false, true]])
  assert.equal(r.feed.went.at(-1), 'already-at-end')
  assert.equal(r.feed.last, true)
  assert.deepEqual(r.feed.tops, [true, false])
})

test('what cannot be used now is shown last with its mark, and is never pressed, chosen or typed into', { skip }, () => {
  assert.deepEqual(r.off, ['button 使える', 'button 送る', 'button 送る off', 'select 種類 off', 'textbox 件名 off'])
  assert.deepEqual(r.offActs, ['disabled', 'disabled', 'disabled'])
  assert.deepEqual(r.offTouched, [])
  assert.equal(r.onAct, 'ok')
})

test('words a list has not loaded yet are gone on down for, to its end', { skip }, () => {
  assert.deepEqual(r.sought, [{ outcome: 'ok', scrolled: { result: 'moved', place: { at: 1, of: 1 } } }, { outcome: 'refused', why: 'no-such-text' }])
})

test('a wait for words ends when they appear, and at once when the run is stopped', { skip }, () => {
  assert.deepEqual(r.waitCut, ['failed', true])
  assert.equal(r.waited, 'ok')
  assert.equal(r.waitedText, true)
})

test('what a scroll makes the page write is held like any write, and a scroll lets nothing through that a confirm\'s OK holds back', { skip }, () => {
  assert.deepEqual(r.pressed, ['ok'])
  assert.equal(r.scrolledAfterOk, 'ok')
  assert.deepEqual(r.held, ['POST /seen'])
  assert.deepEqual(r.reached, [])
})

test('whatever a drag or a delete key made the page send, it is held like any write: nothing of it reaches the site', { skip }, () => {
  const all = ['drop', 'slide', 'delete']
  assert.deepEqual(r.hands.did, all.map(what => [what, 'ok']))
  assert.deepEqual([...new Set(r.hands.held)], all.map(what => `/did/${what}`))
  assert.deepEqual(r.reached, [])
})

test('a key goes to what the operator was shown as having the focus, and the page hears it as a person\'s', { skip }, () => {
  assert.deepEqual(r.focusTold, ['名前'])
  assert.equal(r.tagEnter.outcome, 'ok')
  assert.equal(r.tags, '[見本 花子]')
  assert.deepEqual(r.others, ['ok', 'ok', 'ok'])
  assert.deepEqual(r.heard, ['Enter', 'ArrowDown', 'Escape', 'Tab'])
  assert.deepEqual(r.tabbedTo, ['種類'])
})

test('no key goes to a select\'s list, a file field, a frame, a password, or a button the page moved the focus to meanwhile', { skip }, () => {
  assert.deepEqual(r.refused, ['use-select', 'file', 'frame', 'moved'])
  assert.deepEqual(r.untouched, [])
  assert.equal(r.password, 'password')
})

test('Enter that sends is a press: what it sends is held whole before the site gets anything, and no window of the app hears the key', { skip }, () => {
  assert.equal(r.heldFirst, 1)
  assert.deepEqual(r.reachedWhileHeld, [])
  assert.deepEqual(r.heldForm, [['POST /sent', true]])
  assert.equal(r.appHeard, 0)
})

test('a confirm behind Enter gets the approved work\'s one OK, told, and is cancelled everywhere else', { skip }, () => {
  assert.deepEqual(r.asked, [{ kind: 'confirm', text: '消しますか？', answered: 'ok' }])
  assert.deepEqual(r.askedPage, ['asked true'])
  assert.deepEqual(r.askedPressed, { role: 'button', name: '消す', row: 'same' })
  assert.deepEqual(r.askedInPreview, [['cancelled'], ['asked false']])
})

test('an empty frame the window refused is taken out as the operator takes the page, and again after the guard stopped on one; a drawn one stays', { skip }, () => {
  const { said, ...seen } = r.frames
  assert.deepEqual(seen, {
    reloadedBack: 1,
    allowed: { left: 1, clean: false },
    atLoad: { left: 0, clean: true },
    added: { left: 1, clean: false },
    again: { left: 0, clean: true },
    drawn: { left: 1, clean: false },
  }, said.join('\n'))
})
