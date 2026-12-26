/**
 * Quitting the app ends what the AI's programs still run on Windows (electron/host-process.ts stopHostProcessesAtQuit),
 * and always lets the app end. Played on a Mac or Linux: `win32` for the code, and Windows' own taskkill is a script of
 * that very name. What Windows then does with it is host-process-windows.test.ts.
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { startHostProcess, stopHostProcessesAtQuit } from '../electron/host-process'
import { app } from './ipc-harness/fake-electron.ts'
import { loadMain } from './ipc-harness/main-harness.ts'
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
    saw: () => fs.readFileSync(path.join(dir, 'C:\\Windows\\System32\\taskkill.exe.saw'), 'utf-8'),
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

test('a taskkill that could not end them is told in the log, and the app goes on ending', posixHost, t => {
  const warned = t.mock.method(console, 'warn', () => {})
  const host = playWindows(t, 'exit 1')
  host.start()
  stopHostProcessesAtQuit()
  assert.match(warned.mock.calls.map(c => c.arguments.join(' ')).join(), /could not be ended.*exit=1/)
})

test('a taskkill that never answers does not keep the app from ending', posixHost, t => {
  const host = playWindows(t, 'exec sleep 20')
  host.start()
  const from = Date.now()
  stopHostProcessesAtQuit(2000)
  assert.ok(Date.now() - from < 10_000, 'it waited for the whole of it')
  assert.equal(host.asked().length, 1)
})

test('the app stops them after its last saves, and not while quitting can still be called off', posixHost, async t => {
  const h = await loadMain()
  t.after(() => h.shutdown())
  await h.signInAs('u-quit', ['co-1'])
  const session = { id: 'chat-1', companyId: 'co-1', title: '相談', messages: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }
  await h.invoke('chatHistory:saveSession', 'co-1', session)
  await h.invoke('chatHistory:patchSession', 'co-1', 'chat-1', { title: 'last words' })
  const saved = `grep -rql 'last words' '${h.userData}' && echo saved || echo unsaved`
  assert.equal(execFileSync('/bin/sh', ['-c', saved], { encoding: 'utf-8' }), 'unsaved\n', 'still waiting to be written')
  const host = playWindows(t, `(${saved}) >> "$0.saw"`)
  host.start()
  app.emit('before-quit') // the window may still answer 「閉じない」
  assert.deepEqual(host.asked(), [])
  app.emit('will-quit')
  assert.equal(host.asked().length, 1)
  assert.equal(host.saw(), 'saved\n')
})
