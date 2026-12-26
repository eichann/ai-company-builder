/**
 * Starting a program on Windows (electron/host-process.ts): it is always named by its full path, and a `.cmd` gets its
 * arguments exactly. Run on Windows only (.github/workflows/windows.yml), with real `.cmd` files in the shape npm writes.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { startHostProcess, stopHostProcess, type HostProcessStart } from '../electron/host-process'
import { findCodex } from '../electron/agents/codex-rpc'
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
    assert.throws(() => startHostProcess({ command, args: [], cwd, env, batchThroughShell: true }), { code: 'ENOENT' }, command)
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

test('Windows: Codex is never taken from a folder of PATH that depends on the current one', windows, () => {
  const [here, full] = [makeTempDir('acb-host-win-'), makeTempDir('acb-host-win-')]
  for (const dir of [here, full]) fs.writeFileSync(path.join(dir, 'codex.exe'), '')
  const before = process.cwd()
  process.chdir(here)
  try { assert.equal(findCodex({ PATH: `.;${full}` }), path.join(full, 'codex.exe')) } finally { process.chdir(before) }
})
