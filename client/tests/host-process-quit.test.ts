/**
 * Quitting the app ends what the AI's programs still run on Windows (electron/host-process.ts stopHostProcessesAtQuit),
 * and always lets the app end. Played on a Mac or Linux: `win32` for the code, and Windows' own taskkill is a script of
 * that very name. What Windows then does with it is host-process-windows.test.ts.
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { startHostProcess, stopHostProcessesAtQuit } from '../electron/host-process'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const posixHost = { skip: process.platform === 'win32' ? 'the real taskkill: host-process-windows.test.ts' : false }

function playWindows(t: TestContext, taskkill: string) {
  const dir = makeTempDir('acb-host-quit-')
  const asked = path.join(dir, 'asked')
  const script = (name: string, body: string) => fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  script('C:\\Windows\\System32\\taskkill.exe', `echo "$@" >> '${asked}'\n${taskkill}`)
  script('C:\\tool.exe', 'exec sleep 30')
  const [platform, PATH, SystemRoot] = [process.platform, process.env.PATH, process.env.SystemRoot]
  Object.defineProperty(process, 'platform', { value: 'win32' })
  process.env.PATH = `${dir}:${PATH}`
  process.env.SystemRoot = 'C:\\Windows'
  const pids: number[] = []
  t.after(() => {
    Object.defineProperty(process, 'platform', { value: platform })
    process.env.PATH = PATH
    if (SystemRoot === undefined) delete process.env.SystemRoot; else process.env.SystemRoot = SystemRoot
    for (const pid of pids) try { process.kill(pid, 'SIGKILL') } catch { /* ended */ }
  })
  return {
    start(command = 'C:\\tool.exe') {
      const child = startHostProcess({ command, args: [], env: { PATH: process.env.PATH } })
      if (child.pid) pids.push(child.pid)
      return child
    },
    asked: () => fs.existsSync(asked) ? fs.readFileSync(asked, 'utf-8').trim().split('\n') : [],
  }
}

test('quitting ends every program still running, all in one go, and none that has ended or never started; quitting again is nothing', posixHost, async t => {
  const host = playWindows(t, '')
  stopHostProcessesAtQuit()
  assert.deepEqual(host.asked(), [], 'nothing runs: nothing is started, nothing is waited for')
  const [a, ended, b] = [host.start(), host.start(), host.start()]
  process.kill(ended.pid!, 'SIGKILL')
  await once(ended, 'exit')
  await once(host.start('C:\\gone.exe'), 'error')
  stopHostProcessesAtQuit()
  stopHostProcessesAtQuit()
  assert.deepEqual(host.asked(), [`/pid ${a.pid} /pid ${b.pid} /T /F`])
})

test('a taskkill that never answers does not keep the app from ending', posixHost, t => {
  const host = playWindows(t, 'exec sleep 20')
  host.start()
  const from = Date.now()
  stopHostProcessesAtQuit(2000)
  assert.ok(Date.now() - from < 10_000, 'it waited for the whole of it')
  assert.equal(host.asked().length, 1)
})

test('the app stops them last in will-quit, after every save, and never while quitting can still be called off', () => {
  const main = fs.readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf-8')
  assert.match(main, /app\.on\('will-quit', \(\) => \{ runQuitHooks\(quitHooks\.will\)\(\); stopHostProcessesAtQuit\(\) \}\)/)
  assert.equal(main.match(/stopHostProcessesAtQuit\(/g)?.length, 1)
})
