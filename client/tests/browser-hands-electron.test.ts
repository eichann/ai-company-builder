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
  console.log(JSON.stringify(result, null, 1))
  assert.equal(result.error, undefined, String(result.error))
})

for (const place of ['behind', 'front']) {
  test(`${place}: no key reaches the app's menu, the computer or the clipboard; the page hears each`, { skip }, () => {
    const said = result[place], app = said.app as Said
    assert.deepEqual([app.menu, app.quits, app.visible, app.minimized, app.otherVisible, app.clipboard], [[], [], true, false, true, '本人の物'])
    for (const [name, took] of Object.entries(said.heard as Record<string, string[]>)) assert.equal(took.filter(t => t.startsWith('key ') && t.endsWith(' true')).length, 1, name)
  })
}
