/**
 * Starting a program on Windows (electron/host-process.ts): it is always named by its full path, and a `.cmd` gets its
 * arguments exactly. Run on Windows only (.github/workflows/windows.yml), with real `.cmd` files in the shape npm writes.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { endOnceStopped, isProgramFile, neverRan, startHostProcess, stopHostProcess, type HostProcessStart } from '../electron/host-process'
import { findCodex } from '../electron/agents/codex-rpc'
import { runClaudeWebReader } from '../electron/agents/claude-web-reader'
import { polishVoice, VOICE_MESSAGES } from '../electron/voice-polisher'
import { writeClaudeHandoff } from '../electron/handoff/claude'
import { CLAUDE_NOT_STARTED_WORDS } from '../shared/claude-sign-in'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const windows = { skip: process.platform === 'win32' ? false : 'starts a Windows program' }
const env = { PATH: path.dirname(process.execPath), SystemRoot: process.env.SystemRoot, PLANTED: 'expanded' }

function output(start: HostProcessStart): Promise<string> {
  const child = startHostProcess(start)
  let out = ''
  child.stdout.on('data', (d: Buffer) => { out += d })
  child.stdin.end()
  return new Promise((resolve, reject) => { child.on('error', reject); child.on('close', () => resolve(out)) })
}
/** npm's own shape: the batch file looks for `node` by its bare name and hands on `%*`. */
function shim(dir: string, name = 'tool.cmd'): string {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'tool.js'), 'console.log(JSON.stringify(process.argv.slice(2)))')
  fs.writeFileSync(path.join(dir, name), '@ECHO off\r\nSETLOCAL\r\nSET "_prog=node"\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%~dp0\\tool.js" %*\r\n')
  return path.join(dir, name)
}

test('Windows: a program not named by its full path is refused before anything starts, whether a file of that name is in the folder or not', windows, () => {
  const cwd = makeTempDir('acb-host-win-')
  fs.copyFileSync(process.execPath, path.join(cwd, 'tool.exe'))
  shim(cwd)
  for (const command of ['tool.exe', 'tool', 'tool.cmd', '.\\tool.exe', 'C:tool.exe', '\\tool.exe', 'node']) {
    assert.throws(() => startHostProcess({ command, args: [], cwd, env, batchThroughShell: true }), error => neverRan(error) && (error as NodeJS.ErrnoException).code === 'ENOENT', command)
  }
})

test('Windows: a program that is not there fails by itself, and stopping it is nothing', windows, async () => {
  const child = startHostProcess({ command: path.join(makeTempDir('acb-host-win-'), 'gone.exe'), args: [], env })
  const error = new Promise<NodeJS.ErrnoException>(resolve => child.on('error', resolve))
  child.kill()
  stopHostProcess(child, 'SIGKILL')
  assert.equal((await error).code, 'ENOENT')
})

test('Windows: a batch file gets every argument exactly, none read by cmd, from a folder of a name with spaces and signs', windows, async () => {
  const args = ['', 'a b', 'a&b', '%PLANTED%', '100%', '%PLANTED:~0,3%', '%%PLANTED%%', '^%PLANTED^%', '!PLANTED!', '"', 'a"b&echo "c', '""&echo x', '{"a":"b c","d":"%PLANTED%"}', 'x|more', '<in>out', '(y)', '^', 'back\\', 'q\\"uote', '\\\\', "it's", '日本語 テスト', '-c', 'model_provider="openai"', '*', ';,=']
  for (const name of ['山田 太郎', 'R&D (1)', "O'Neil ^x"]) {
    const command = shim(path.join(makeTempDir('acb-host-win-'), name))
    assert.deepEqual(JSON.parse(await output({ command, args, env, batchThroughShell: true })), args, name)
    // With nothing after it, the path alone is still one name.
    assert.deepEqual(JSON.parse(await output({ command, args: [], env, batchThroughShell: true })), [], name)
  }
})

test('Windows: what cannot be written for cmd is refused before anything starts: a line break in an argument, a % in the path', windows, () => {
  const dir = makeTempDir('acb-host-win-')
  const command = shim(dir)
  for (const arg of ['a\nb', 'a\r\nb', 'a\rb']) assert.throws(() => startHostProcess({ command, args: [arg], env, batchThroughShell: true }), { code: 'EINVAL' }, JSON.stringify(arg))
  assert.throws(() => startHostProcess({ command: shim(path.join(dir, '%PLANTED%')), args: [], env, batchThroughShell: true }), { code: 'EINVAL' })
})

test('Windows: cmd and the names a batch file looks up are not taken from the folder it works in', windows, async () => {
  const command = shim(makeTempDir('acb-host-win-'))
  const cwd = makeTempDir('acb-host-win-')
  fs.writeFileSync(path.join(cwd, 'node.cmd'), '@echo planted\r\n')
  fs.copyFileSync(process.execPath, path.join(cwd, 'cmd.exe')) // cmd itself too: Windows' own, by its place
  assert.deepEqual(JSON.parse(await output({ command, args: ['ok'], cwd, env, batchThroughShell: true })), ['ok'])
})

for (const [how, stop] of [
  ['stopHostProcess', child => stopHostProcess(child, 'SIGKILL')],
  ['its own kill (the Agent SDK\'s way)', child => { child.kill('SIGKILL') }],
  ['its signal', (_, abort) => abort.abort()],
] as Array<[string, (child: ReturnType<typeof startHostProcess>, abort: AbortController) => void]>) {
  test(`Windows: stopped by ${how}, a program ends with what it started, by Windows' own taskkill and not one in the app's folder`, windows, async () => {
    const cwd = makeTempDir('acb-host-win-')
    const before = process.cwd()
    fs.copyFileSync(process.execPath, path.join(cwd, 'taskkill.exe')) // fails on /pid, so only the program alone would end
    const abort = new AbortController()
    // Its child is `detached`: one that Node would not take down with itself.
    const child = startHostProcess({ command: process.execPath, args: ['-e', 'const c = require("child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: true, windowsHide: true }); console.log(c.pid); setInterval(() => {}, 1000)'], env, signal: abort.signal })
    child.on('error', () => { /* the signal's own AbortError */ })
    let out = ''
    child.stdout.on('data', (d: Buffer) => { out += d })
    while (!out.includes('\n')) await new Promise(r => setTimeout(r, 20))
    const grandchild = Number(out)
    const alive = () => { try { process.kill(grandchild, 0); return true } catch { return false } }
    process.chdir(cwd)
    try {
      const closed = new Promise(resolve => child.on('exit', resolve))
      stop(child, abort)
      await closed
      for (let i = 0; i < 250 && alive(); i++) await new Promise(r => setTimeout(r, 20))
      assert.equal(alive(), false)
    } finally { process.chdir(before); if (alive()) process.kill(grandchild) }
  })
}

test('Windows: a program told to stop has a moment to end by itself, then ends with what it started; one nobody stopped works on', windows, async () => {
  const dir = makeTempDir('acb-host-win-')
  const marks = (name: string) => path.join(dir, name)
  const size = (name: string) => (fs.existsSync(marks(name)) ? fs.statSync(marks(name)).size : 0)
  const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
  /** Its command writes on; the program itself ends only when its input is closed, 300 ms later, with 7. */
  const start = (name: string, stopped: AbortSignal) => {
    const command = `setInterval(() => require("fs").appendFileSync(${JSON.stringify(marks(name))}, "."), 40)`
    const child = startHostProcess({ command: process.execPath, args: ['-e', `require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(command)}], { stdio: "ignore", windowsHide: true }); process.stdin.on("end", () => setTimeout(() => process.exit(7), 300)).resume()`], env })
    endOnceStopped(child, stopped, 1000)
    return child
  }
  const stop = new AbortController(), other = new AbortController()
  const held = start('held', stop.signal), untouched = start('untouched', other.signal)
  try {
    for (let i = 0; i < 250 && !(size('held') && size('untouched')); i++) await wait(40)
    stop.abort()
    await wait(500)
    assert.equal(held.exitCode, null, 'it has its moment')
    await wait(2000)
    const at = size('held'), others = size('untouched')
    await wait(400)
    assert.equal(size('held'), at, 'its command ended with it')
    assert.ok(size('untouched') > others)
  } finally { stopHostProcess(held); stopHostProcess(untouched) }
  // Ending by itself in time, stopped or not, it is not cut off: its own exit code.
  for (const abort of [true, false]) {
    const ends = new AbortController()
    const child = startHostProcess({ command: process.execPath, args: ['-e', 'process.stdin.on("end", () => setTimeout(() => process.exit(7), 300)).resume()'], env })
    endOnceStopped(child, ends.signal, 1000)
    const code = new Promise(resolve => child.on('exit', resolve))
    child.stdin.end()
    if (abort) ends.abort()
    assert.equal(await code, 7)
  }
})

/** The app's end, played by a plain parent: it starts a program that runs a command, ends, and the command's marks go on or not. */
async function commandAfterQuit(atQuit: string): Promise<{ goesOn: boolean; quitMs: number }> {
  const dir = makeTempDir('acb-host-win-')
  const marks = path.join(dir, 'marks')
  const command = `setInterval(() => require("fs").appendFileSync(${JSON.stringify(marks)}, "."), 50)`
  const program = `const c = require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(command)}], { stdio: "ignore", detached: true, windowsHide: true }); require("fs").writeFileSync(${JSON.stringify(path.join(dir, 'pid'))}, String(c.pid)); setInterval(() => {}, 1000)`
  const parent = path.join(dir, 'parent.mts')
  fs.writeFileSync(parent, `import fs from 'node:fs'
import { startHostProcess, stopHostProcessesAtQuit } from ${JSON.stringify(new URL('../electron/host-process.ts', import.meta.url).href)}
for (let i = 0; i < 2; i++) startHostProcess({ command: process.execPath, args: ['-e', i ? 'setInterval(() => {}, 1000)' : ${JSON.stringify(program)}], env: process.env })
const wait = setInterval(() => {
  if (!fs.existsSync(${JSON.stringify(marks)})) return
  clearInterval(wait)
  const from = Date.now()
  ${atQuit}
  console.log(Date.now() - from)
  process.exit(0)
}, 20)
`)
  const size = () => fs.statSync(marks).size
  let grandchild = 0
  try {
    const ran = spawnSync(process.execPath, ['--import', 'tsx', parent], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf-8', timeout: 60_000 })
    assert.equal(ran.status, 0, ran.stderr)
    grandchild = Number(fs.readFileSync(path.join(dir, 'pid'), 'utf-8'))
    const before = size()
    await new Promise(r => setTimeout(r, 1500))
    return { goesOn: size() > before, quitMs: Number(ran.stdout) }
  } finally { try { process.kill(grandchild) } catch { /* ended */ } }
}

test('Windows: when the app quits, the command a program was running ends with it; without that, Windows lets it go on', windows, async t => {
  assert.equal((await commandAfterQuit('')).goesOn, true, 'the control: this command does outlive the app')
  // Twice: a second quit is nothing.
  const quit = await commandAfterQuit('stopHostProcessesAtQuit(); stopHostProcessesAtQuit()')
  t.diagnostic(`quitting waited ${quit.quitMs} ms`)
  assert.equal(quit.goesOn, false)
})

test('Windows: Codex is never taken from a folder of PATH that depends on the current one', windows, () => {
  const [here, full] = [makeTempDir('acb-host-win-'), makeTempDir('acb-host-win-')]
  for (const dir of [here, full]) fs.writeFileSync(path.join(dir, 'codex.exe'), '')
  const before = process.cwd()
  process.chdir(here)
  try { assert.equal(findCodex({ PATH: `.;${full}` }), path.join(full, 'codex.exe')) } finally { process.chdir(before) }
})

test('Windows: a program that may be started is a full path to a file', windows, () => {
  const dir = makeTempDir('acb-host-win-')
  fs.mkdirSync(path.join(dir, 'folder.exe'))
  assert.deepEqual([process.execPath, shim(dir), path.join(dir, 'folder.exe'), path.join(dir, 'gone.exe'), 'node.exe'].map(isProgramFile), [true, true, false, false, false])
})

test('Windows: a Claude Code that did not start is said as that by each use', { ...windows, timeout: 60_000 }, async () => {
  const cwd = makeTempDir('acb-host-win-')
  const { signal } = new AbortController()
  // Refused at once (not a full path), and gone when it is started.
  for (const cli of ['claude.cmd', path.join(cwd, 'gone.exe')]) {
    await assert.rejects(polishVoice(cli, cwd, 'x', signal, env), { message: VOICE_MESSAGES.spawnFailed }, cli)
    await assert.rejects(runClaudeWebReader({ host: { getCli: () => cli, env }, signal, cwd, timeoutMs: 20_000, model: 'm', input: { question: 'q', depth: 'normal' } } as never), { code: 'unavailable' }, cli)
    await assert.rejects(writeClaudeHandoff({ cli, cwd, env: env as Record<string, string>, signal, save() {}, input: { messages: [] } }), { message: CLAUDE_NOT_STARTED_WORDS }, cli)
  }
})
