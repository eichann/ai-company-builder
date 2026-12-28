/**
 * The operator's drag and its select and delete keys in a real Electron window (electron/browser-window-input.ts): what a
 * page takes of each, and that nothing reaches the app's menu, the person's clipboard or the keyboard's focus.
 */
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeTempDir, stopWithTempDirs } from '../../shared/testing/temp-dirs'
import { electronEnv } from './electron-env'
import { electronPath, skip } from './real-electron'

const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
let r: Record<string, unknown>

before(async () => {
  if (skip) return
  const dir = makeTempDir('acb-hands-')
  const child = spawn(electronPath(), [path.join(clientDir, 'tests/browser-hands/app.ts')], { cwd: clientDir, stdio: ['ignore', 'pipe', 'pipe'], env: electronEnv({ HANDS_DIR: dir }) })
  stopWithTempDirs(child)
  let out = ''
  child.stdout.on('data', c => { out += c })
  child.stderr.on('data', c => { out += c })
  const timer = setTimeout(() => child.kill('SIGKILL'), 120_000)
  await new Promise(resolve => child.on('close', resolve))
  clearTimeout(timer)
  const file = path.join(dir, 'result.json')
  assert.ok(fs.existsSync(file), `no result:\n${out.slice(-3000)}`)
  r = JSON.parse(fs.readFileSync(file, 'utf8'))
  console.log(JSON.stringify(r))
  assert.equal(r.error, undefined, String(r.error))
})

test('the select and delete keys edit a field as a person\'s do', { skip }, () => {
  assert.deepEqual(
    [r.all, r.cleared, r.back, r.del, r.left, r.right, r.up, r.down, r.home, r.end, r.toHome, r.toEnd],
    ['X', '', 'ab', 'bc', 'aX', 'Xc', 'abX', 'Xcd', 'one\nXtwo', 'oneX\ntwo', 'one\nX', 'X\ntwo'],
  )
})

test('a drag selects words, slides and carries; one that may not be dropped or is stopped is let go without either', { skip }, () => {
  assert.deepEqual(r.select, [true, 'abcdef'])
  assert.deepEqual(r.slide, [true, ['held', 'up 600,300']])
  const [carried, heard] = r.carry as [boolean, string[]]
  assert.deepEqual([carried, heard.filter(l => l.startsWith('drop'))], [true, ['drop 札']])
  assert.deepEqual([(r.shut as [boolean, string[]])[0], (r.shut as [boolean, string[]])[1].filter(l => l.startsWith('drop'))], [false, []])
  assert.equal((r.cut as [boolean, string[]])[0], false)
  assert.ok(!(r.cut as [boolean, string[]])[1].includes('up 600,300'))
  // Nothing is left held down: the press after them is an ordinary one.
  assert.deepEqual(r.after, ['held', 'up 370,180'])
  const [slid, slidSaid, took, tookSaid] = r.zoomed as [boolean, string[], boolean, string[]]
  assert.deepEqual([slid, slidSaid, took, tookSaid.filter(l => l.startsWith('drop'))], [true, ['held', 'up 600,300'], true, ['drop 札']])
})

test('nothing of it reaches the app\'s menu, the clipboard or the keyboard\'s focus', { skip }, () => {
  assert.deepEqual(r.unhandled, [11, 11])
  assert.deepEqual(r.app, { menu: [], focused: false, clipboardSame: true })
})
