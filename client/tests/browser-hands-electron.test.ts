/**
 * The operator's hands in a real Electron window (electron/browser-window-input.ts): what a page takes of each, and that none
 * reaches the app's menu, the computer or the person's clipboard. Behind every window, as the operator's is, and in front.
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
type Said = Record<string, unknown>
let result: Record<string, Said>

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
  result = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(result.error, undefined, String(result.error))
})

for (const place of ['behind', 'front']) {
  test(`${place}: no key reaches the app's menu, the computer or the clipboard; the page hears each`, { skip }, () => {
    const said = result[place], app = said.app as Said
    assert.deepEqual([app.menu, app.quits, app.visible, app.minimized, app.otherVisible, app.clipboard], [[], [], true, false, true, '本人の物'])
    for (const [name, took] of Object.entries(said.heard as Record<string, string[]>)) assert.equal(took.filter(t => t.startsWith('key ') && t.endsWith(' true')).length, 1, name)
  })
  test(`${place}: a drag drops where it is let go, and one that is stopped drops and presses nothing`, { skip }, () => {
    const said = result[place] as Record<string, [boolean, string[]]>
    assert.deepEqual([said.dragPage[0], said.dragPage[1].filter(t => /^drop|dragend/.test(t))], [true, ['drop 札', 'dragend']])
    assert.deepEqual([said.dragOwn[0], said.dragOwn[1].includes('up 600,300')], [true, true])
    for (const cut of [said.dragStopped, said.dragPageStopped]) assert.deepEqual([cut[0], cut[1].includes('up -20,-20'), cut[1].filter(t => /^drop|^click \w/.test(t))], [false, true, []])
  })
  test(`${place}: a key edits the text of a field as it does for a person`, { skip }, () => {
    assert.deepEqual(result[place].text, {
      all: 'X', undo: 'いろは にほへ', shiftLeft: 'いろは にX', lineStart: 'Xいろは にほへ', lineAll: 'X', word: 'one Xtwo', wordGone: 'one ', lineGone: '',
      back: 'ab', del: 'ab', space: 'abc ', home: 'Xabc', enter: 'abc\nX', newline: 'abc\nX', two: '一\n二',
    })
  })
}
