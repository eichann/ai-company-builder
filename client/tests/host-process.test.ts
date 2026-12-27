/**
 * The one place that starts and stops another program for the AI and the voice input (electron/host-process.ts): what a
 * Mac needs of it. Electron leaves Chromium's descriptors open in the main process (posix_spawn then fails with EBADF),
 * so a child starts through /bin/sh, which closes them first; nothing the caller hands over is ever shell source.
 */
import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ChildProcess, execFileSync, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { endOnceStopped, startHostProcess, stopHostProcess } from '../electron/host-process'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const mac = { skip: process.platform === 'darwin' ? false : 'a Mac\'s /bin/sh wrapper (dash cannot close descriptors over 9)' }
const NODE = process.execPath
const ENV = { PATH: '/usr/bin:/bin' }

function output(child: ReturnType<typeof startHostProcess>): Promise<string> {
  let out = ''
  child.stdout.on('data', (d: Buffer) => { out += d })
  return new Promise((resolve, reject) => { child.on('error', reject); child.on('close', () => resolve(out)) })
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const until = async (ok: () => boolean) => { for (let i = 0; i < 250 && !ok(); i++) await new Promise(r => setTimeout(r, 20)); return ok() }

test('a descriptor left open in the app is closed in the child, the standard three stay', mac, async () => {
  const child = startHostProcess({ command: '/bin/sh', args: ['-c', 'for n in 0 1 2 3 4 5 6 7 8 9 10 11 12; do [ -e /dev/fd/$n ] && echo $n; done; true'], env: ENV })
  await output(child)
  // Node leaves none open for a child, Chromium does: the very command started, again with 3 to 12 handed to it.
  const [shell, ...args] = child.spawnargs
  const leaked = Array.from({ length: 10 }, () => fs.openSync('/dev/null', 'r'))
  try {
    const again = spawn(shell, args, { env: ENV, stdio: ['ignore', 'pipe', 'inherit', ...leaked] })
    let out = ''
    again.stdout!.on('data', (d: Buffer) => { out += d })
    await new Promise(resolve => again.on('close', resolve))
    assert.deepEqual(out.trim().split('\n'), ['0', '1', '2'])
  } finally { for (const fd of leaked) fs.closeSync(fd) }
})

test('a start names the user it already is: that makes Node fork instead of posix_spawn, which fails under Electron (EBADF)', mac, async () => {
  const spawned = mock.method(ChildProcess.prototype as unknown as { spawn(options: { uid?: number }): unknown }, 'spawn')
  try {
    await output(startHostProcess({ command: '/usr/bin/true', args: [], env: ENV }))
    assert.deepEqual(spawned.mock.calls.map(c => c.arguments[0].uid), [process.getuid!()])
  } finally { spawned.mock.restore() }
})

test('arguments and the program\'s path reach the child exactly: none is read by the shell', mac, async () => {
  const dir = makeTempDir('acb-host-process-')
  const odd = path.join(dir, '社員 $(touch x) \'a\'')
  fs.symlinkSync(NODE, odd)
  const args = ['', 'a b', '$(touch planted)', '`id`', '"; touch planted; "', '日本語\n改行', '%PATH%', '*']
  const child = startHostProcess({ command: odd, args: ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', '--', ...args], cwd: dir, env: ENV })
  assert.deepEqual(JSON.parse(await output(child)), args)
  assert.deepEqual(fs.readdirSync(dir), [path.basename(odd)])
})

test('the child gets exactly the environment it is handed, never the app\'s', mac, async () => {
  process.env.ACB_PLANTED_FOR_HOST_PROCESS = 'planted'
  try {
    const child = startHostProcess({ command: NODE, args: ['-e', 'console.log(JSON.stringify(process.env))'], env: { ...ENV, GIVEN: '1' } })
    const env = JSON.parse(await output(child))
    // What /bin/sh and macOS add themselves.
    for (const own of ['PWD', 'SHLVL', '_', 'OLDPWD', '__CF_USER_TEXT_ENCODING']) delete env[own]
    assert.deepEqual(env, { ...ENV, GIVEN: '1' })
  } finally { delete process.env.ACB_PLANTED_FOR_HOST_PROCESS }
})

for (const [ownGroup, says] of [[true, 'with a group of its own, a stop takes what the program started too'], [false, 'without one, a stop ends the program alone (what it started is its own to end)']] as const) {
  test(says, mac, async () => {
    const child = startHostProcess({ command: NODE, args: ['-e', 'const c = require("child_process").spawn("/bin/sleep", ["30"], { stdio: "ignore" }); console.log(c.pid); setInterval(() => {}, 1000)'], env: ENV, ownGroup })
    let out = ''
    child.stdout.on('data', (d: Buffer) => { out += d })
    assert.ok(await until(() => out.includes('\n')))
    const grandchild = Number(out)
    const closed = new Promise(resolve => child.on('exit', resolve))
    try {
      assert.equal(Number(execFileSync('/bin/ps', ['-o', 'pgid=', '-p', String(child.pid)], { encoding: 'utf8' })) === child.pid, ownGroup)
      stopHostProcess(child, 'SIGKILL')
      await closed
      assert.equal(await until(() => !alive(grandchild)) , ownGroup)
    } finally { for (const pid of [child.pid!, grandchild]) if (alive(pid)) process.kill(pid, 'SIGKILL') }
  })
}

test('a Mac\'s program told to stop is left to whoever runs it (the Agent SDK ends it after the same 2 s)', { skip: process.platform === 'win32' }, async () => {
  const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, pid: 1, kill: () => assert.fail('not the app\'s to end') })
  endOnceStopped(child as unknown as ChildProcess, AbortSignal.abort(), 0)
  await new Promise(resolve => setTimeout(resolve, 20))
})
