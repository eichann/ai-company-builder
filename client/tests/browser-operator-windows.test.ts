/**
 * 「ブラウザ操作」's operator on Windows: its CLI is found and accepted, starts with an environment built from nothing in
 * Windows' own names, answers, and a stop takes what it started. The rules are checked everywhere; the starts only on
 * Windows (.github/workflows/windows.yml), with a small program compiled there in the CLI's place: a script cannot stand
 * in for it, since only a real .exe is ever started.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { isFullPath } from '../electron/host-process'
import { windowsClaudePaths } from '../electron/services/claude-cli'
import { resolveClaudeBrowserOperatorCli, runClaudeBrowserOperatorStep, type BrowserOperatorCli } from '../electron/agents/claude-browser-operator'
import { browserOperatorArgs, browserOperatorEnv } from '../shared/browser-operator'
import { AGENTS } from '../shared/agents/registry'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const MODEL = AGENTS['claude-code'].tasks.browserOperator!
const FLOOR = AGENTS['claude-code'].browserOperatorCli!.min
const windows = { skip: process.platform === 'win32' ? false : 'starts a Windows program' }

/** The app's environment, with what an operator must never get. */
const SECRETS = {
  ANTHROPIC_API_KEY: 'sk-ant-PLANTED-3d8e', CLAUDE_CONFIG_DIR: 'C:\\PLANTED-5b17', CLAUDE_CODE_USE_BEDROCK: 'PLANTED-1', AWS_SECRET_ACCESS_KEY: 'PLANTED-91c2',
  GITHUB_TOKEN: 'ghp-PLANTED-7f3a', OPENAI_API_KEY: 'sk-PLANTED-0a11', APPDATA: 'C:\\PLANTED-app', ComSpec: 'C:\\PLANTED-cmd.exe', PSModulePath: 'C:\\PLANTED-ps', HOME: 'C:\\PLANTED-home',
}

// ---- The rules (every system) ----

test('Windows: the environment is the closed list in its own names, whatever case the parent\'s have; nothing else of the app\'s', () => {
  const env = browserOperatorEnv(
    { ...SECRETS, Path: 'C:\\member\\tools', USERPROFILE: 'C:\\Users\\テスト 社員', SYSTEMROOT: 'C:\\Windows', TEMP: 'C:\\member-temp', Https_Proxy: 'http://proxy.example:8080' },
    { pathDirs: ['C:\\Users\\テスト 社員\\.local\\bin'], tmpdir: 'D:\\step', windows: true })
  assert.deepEqual(env, {
    PATH: 'C:\\Users\\テスト 社員\\.local\\bin;C:\\Windows\\System32', TEMP: 'D:\\step', TMP: 'D:\\step', USERPROFILE: 'C:\\Users\\テスト 社員', SystemRoot: 'C:\\Windows',
    LANG: 'en_US.UTF-8', HTTPS_PROXY: 'http://proxy.example:8080',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
  })
})

test('a full path names one file: on Windows with its drive or its share, never by the current folder or drive, never a name for PATH', () => {
  for (const p of ['C:\\Users\\テスト 社員\\.local\\bin\\claude.exe', 'd:/tools/claude.exe', '\\\\server\\share\\claude.exe']) assert.equal(isFullPath(p, 'win32'), true, p)
  for (const p of ['claude.exe', 'C:claude.exe', '\\claude.exe', '/usr/bin/claude', '..\\claude.exe', '']) assert.equal(isFullPath(p, 'win32'), false, p)
  assert.equal(isFullPath('/usr/local/bin/claude', 'darwin'), true)
  for (const p of ['claude', 'C:\\claude.exe', '']) assert.equal(isFullPath(p, 'darwin'), false, p)
})

test('Windows: every place a real .exe can be comes before any .cmd, npm\'s own package among them', () => {
  const paths = windowsClaudePaths('C:\\Users\\社員')
  assert.ok(paths.includes('C:\\Users\\社員\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe'))
  const kinds = paths.map(p => path.win32.extname(p))
  assert.ok(kinds.indexOf('.cmd') > kinds.lastIndexOf('.exe'), kinds.join())
  assert.ok(paths.every(p => isFullPath(p, 'win32')))
})

// ---- The starts (Windows only) ----

/** The CLI's place: `--version`; else it writes down what it got and plays `scenario.txt`. Its child writes a line every 50 ms. */
const FAKE = String.raw`
using System; using System.Collections; using System.Collections.Generic; using System.Diagnostics; using System.IO; using System.Text; using System.Threading; using System.Web.Script.Serialization;
class Fake {
  static void Main(string[] args) {
    string self = Process.GetCurrentProcess().MainModule.FileName, here = Path.GetDirectoryName(self);
    if (args.Length == 1 && args[0] == "--version") { Console.WriteLine("${FLOOR} (Claude Code)"); return; }
    if (args.Length == 1 && args[0] == "--child") {
      File.WriteAllText(Path.Combine(here, "child.pid"), Process.GetCurrentProcess().Id.ToString());
      for (int i = 0; i < 1200; i++) { File.AppendAllText(Path.Combine(here, "beats"), "."); Thread.Sleep(50); }
      return;
    }
    string scenario = File.ReadAllText(Path.Combine(here, "scenario.txt")).Trim();
    var json = new JavaScriptSerializer(); json.MaxJsonLength = 50000000;
    var stdin = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false)).ReadToEnd();
    var env = new Dictionary<string, string>();
    foreach (DictionaryEntry e in Environment.GetEnvironmentVariables()) env[(string)e.Key] = (string)e.Value;
    File.WriteAllText(Path.Combine(here, "call.json"), json.Serialize(new { argv = args, cwd = Environment.CurrentDirectory, env = env, stdin = stdin }), new UTF8Encoding(false));
    if (scenario != "answer") {
      Process.Start(new ProcessStartInfo(self, "--child") { UseShellExecute = false, CreateNoWindow = true });
      while (!File.Exists(Path.Combine(here, "child.pid"))) Thread.Sleep(20);
    }
    var stdout = Console.OpenStandardOutput();
    Action<object> say = o => { var b = new UTF8Encoding(false).GetBytes(json.Serialize(o) + "\n"); stdout.Write(b, 0, b.Length); stdout.Flush(); };
    string model = args[Array.IndexOf(args, "--model") + 1];
    say(new { type = "system", subtype = "init", cwd = Environment.CurrentDirectory, model = model, permissionMode = "dontAsk", tools = new string[0], mcp_servers = new string[0] });
    if (scenario == "tool") say(new { type = "assistant", message = new { content = new object[] { new { type = "tool_use", name = "Bash" } } } });
    if (scenario != "answer") { Thread.Sleep(60000); return; }
    say(new { type = "result", subtype = "success", is_error = false, result = "読めました" });
  }
}`

let bin = ''
let parent: Record<string, string | undefined> = {}
const at = (name: string) => path.join(bin, name)
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

before(() => {
  if (windows.skip) return
  bin = path.join(fs.realpathSync.native(makeTempDir('acb-operator-win-')), 'テスト 社員', 'bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.writeFileSync(at('fake.cs'), `\uFEFF${FAKE}`)
  execFileSync(path.join(process.env.SystemRoot!, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), ['/nologo', '/r:System.Web.Extensions.dll', '/out:claude.exe', 'fake.cs'], { cwd: bin, stdio: 'inherit' })
  // The one inherited name the starts need beside the profile; the profile is an empty one (nobody's login).
  parent = { ...SECRETS, Path: process.env.Path ?? process.env.PATH, SystemRoot: process.env.SystemRoot, USERPROFILE: path.dirname(bin) }
})
after(() => { try { const pid = Number(fs.readFileSync(at('child.pid'), 'utf8')); if (pid && alive(pid)) process.kill(pid) } catch { /* none */ } })

async function resolved(file = at('claude.exe')): Promise<BrowserOperatorCli> {
  const r = await resolveClaudeBrowserOperatorCli(file, FLOOR, parent)
  assert.ok(r.ok, JSON.stringify(r))
  return r.cli
}
const step = (cli: BrowserOperatorCli, timeoutMs = 30_000, signal = new AbortController().signal) =>
  runClaudeBrowserOperatorStep({ cli, model: MODEL, material: { page: '見積書 "A" 100%' }, signal, timeoutMs, parentEnv: parent })
const play = (scenario: string) => { fs.writeFileSync(at('scenario.txt'), scenario); for (const f of ['child.pid', 'beats', 'call.json']) fs.rmSync(at(f), { force: true }) }

test('Windows: the operator starts from a path with a space and Japanese, gets its arguments and material exactly, and its answer is read', windows, async () => {
  play('answer')
  assert.deepEqual(await step(await resolved()), { ok: true, text: '読めました' })
  const call = JSON.parse(fs.readFileSync(at('call.json'), 'utf8')) as { argv: string[]; cwd: string; env: Record<string, string>; stdin: string }
  assert.deepEqual(call.argv, browserOperatorArgs(MODEL))
  assert.equal(JSON.parse(JSON.parse(call.stdin).message.content[0].text).page, '見積書 "A" 100%')
  assert.ok(!JSON.stringify(call).includes('PLANTED'), 'no secret or setting of the app reaches it')
  // What Node itself always hands a Windows program (libuv `required_vars`): the computer's and the member's names, no more.
  const system = ['HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'SYSTEMDRIVE', 'USERDOMAIN', 'USERNAME', 'WINDIR']
  assert.deepEqual(Object.keys(call.env).map(k => k.toUpperCase()).filter(k => !system.includes(k)).sort(), [
    'CLAUDE_CODE_DISABLE_AUTO_MEMORY', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'DISABLE_AUTOUPDATER', 'LANG', 'PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERPROFILE'])
  assert.equal(fs.existsSync(call.cwd) || fs.existsSync(call.env.TEMP), false, 'its folders are gone')
})

test('Windows: a step out of time, stopped by its person or asking for a tool ends with what the CLI started; nothing is written afterwards', windows, async () => {
  const cli = await resolved()
  for (const [scenario, code] of [['hang', 'timeout'], ['hang', 'cancelled'], ['tool', 'tool-asked']] as const) {
    play(scenario)
    const person = new AbortController()
    const running = step(cli, code === 'timeout' ? 8000 : 30_000, person.signal)
    if (code === 'cancelled') { for (let i = 0; i < 1000 && !fs.existsSync(at('beats')); i++) await wait(20); person.abort() }
    assert.deepEqual(await running, { ok: false, code })
    const pid = Number(fs.readFileSync(at('child.pid'), 'utf8'))
    for (let i = 0; i < 250 && alive(pid); i++) await wait(20)
    assert.equal(alive(pid), false, `${code}: the CLI's own child is gone`)
    const beats = fs.statSync(at('beats')).size
    await wait(300)
    assert.equal(fs.statSync(at('beats')).size, beats, `${code}: nothing written after the stop`)
    const call = JSON.parse(fs.readFileSync(at('call.json'), 'utf8')) as { cwd: string }
    assert.equal(fs.existsSync(call.cwd), false, `${code}: its folder is gone`)
  }
})

test('Windows: a .cmd is refused before anything starts, a missing file and a bare name are not looked for elsewhere', windows, async () => {
  fs.writeFileSync(at('claude.cmd'), `@echo ran> "${at('ran')}"\r\n@echo ${FLOOR}\r\n`)
  assert.deepEqual(await resolveClaudeBrowserOperatorCli(at('claude.cmd'), FLOOR, parent), { ok: false, code: 'start-failed' })
  assert.equal(fs.existsSync(at('ran')), false)
  for (const p of [at('none.exe'), 'claude.exe', 'claude.cmd']) assert.deepEqual(await resolveClaudeBrowserOperatorCli(p, FLOOR, parent), { ok: false, code: 'cli-missing' }, p)
})

/** The real Claude Code, not signed in (`ACB_REAL_CLAUDE`: its .exe): it must take the closed start whole and say so itself. */
const real = process.env.ACB_REAL_CLAUDE
test('Windows: the real Claude Code starts closed (its init passes every check) and only lacks a login', { skip: windows.skip || (real ? false : 'ACB_REAL_CLAUDE is not set') }, async () => {
  const cli = await resolved(real)
  assert.deepEqual(await step(cli, 60_000), { ok: false, code: 'not-signed-in' })
})
