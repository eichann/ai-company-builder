/**
 * A program of a test's own, standing in for one the app starts (Claude Code…): written in JavaScript, started by its
 * full path the way the app starts the real one, the same on every system.
 *
 * A Mac runs the script by its first line. Windows runs only an `.exe` (the app refuses anything else for most uses), so
 * there a small launcher, made once per test file by the compiler Windows brings, runs the script beside it with node:
 * the same arguments, input, output, environment and exit code. Stopping it takes node with it, as `taskkill /T` does.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const windows = process.platform === 'win32'

/** `name.exe` starts `node name.js` (node's place in `name.node`), its own arguments handed on as they were written. */
const LAUNCHER = String.raw`
using System; using System.Diagnostics; using System.IO; using System.Text;
class Launcher {
  static int Main() {
    string self = Process.GetCurrentProcess().MainModule.FileName, line = Environment.CommandLine;
    int end = line.StartsWith("\"") ? line.IndexOf('"', 1) + 1 : (line + " ").IndexOf(' ');
    string node = File.ReadAllText(Path.ChangeExtension(self, ".node"), Encoding.UTF8);
    var start = new ProcessStartInfo(node, "\"" + Path.ChangeExtension(self, ".js") + "\"" + line.Substring(end)) { UseShellExecute = false };
    using (var child = Process.Start(start)) { child.WaitForExit(); return child.ExitCode; }
  }
}`

let launcher: string | undefined
function madeLauncher(): string {
  if (launcher) return launcher
  const dir = makeTempDir('acb-fake-program-')
  fs.writeFileSync(path.join(dir, 'launcher.cs'), LAUNCHER)
  const compiler = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  execFileSync(compiler, ['/nologo', '/out:launcher.exe', 'launcher.cs'], { cwd: dir, stdio: 'pipe' })
  return (launcher = path.join(dir, 'launcher.exe'))
}

/** What a program called `name` is called on this computer's disk. */
export const programName = (name: string): string => (windows ? `${name}.exe` : name)

/**
 * Writes the program `name` into `dir`; answers its full path. `source`: CommonJS, its arguments from `process.argv[2]` on.
 * `firstLine`: how a Mac finds node for it (this test's own node, unless the test is about that).
 */
export function writeFakeProgram(dir: string, name: string, source: string, firstLine = `#!${process.execPath}`): string {
  const file = path.join(dir, programName(name))
  if (!windows) {
    fs.writeFileSync(file, `${firstLine}\n${source}`, { mode: 0o755 })
    return file
  }
  fs.writeFileSync(path.join(dir, `${name}.js`), source)
  fs.writeFileSync(path.join(dir, `${name}.node`), process.execPath)
  fs.copyFileSync(madeLauncher(), file)
  return file
}
