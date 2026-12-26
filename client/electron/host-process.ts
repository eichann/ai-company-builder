/**
 * Starting and stopping another program from the main process: the AI agents' CLIs and the voice input's helper. The
 * one place that knows how the operating systems differ in it (architecture-boundaries.test.ts keeps every other file
 * from starting one by itself). It decides nothing about what a program may have: the caller hands over the whole
 * environment, chosen for its own use (agents/agent-env.ts for a consultation and its one-shots, `browserOperatorEnv`
 * for the browser operator), and nothing is added here.
 *
 * On a Mac: Electron leaves Chromium's descriptors open in this process, and posix_spawn then fails with EBADF. So the
 * standard three are repaired, `uid` makes Node fork and exec, and /bin/sh closes the rest before it becomes the program.
 * Arguments stay positional: nothing a caller hands over is shell source. Windows has no such problem and no /bin/sh.
 */
import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams, type SpawnOptions } from 'node:child_process'
import { fstatSync, openSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import { logWarn } from './app-log'

export interface HostProcessStart {
  command: string
  args: readonly string[]
  cwd?: string
  /** The program's whole environment. Never left out: Node would hand over the app's own. */
  env: Readonly<Record<string, string | undefined>>
  signal?: AbortSignal
  /**
   * The program gets a process group of its own, and `stopHostProcess` ends all of it: for one whose children must not
   * outlive it. Without it, a stop ends the program alone, which ends what it started in its own way.
   */
  ownGroup?: boolean
  /** Windows: a `.cmd` / `.bat` may be run by cmd.exe. Without it, one does not start. */
  batchThroughShell?: boolean
}

/**
 * A path that names one file whatever the current folder and drive are, never something to look up on PATH. On Windows
 * `\claude.exe` and `C:claude.exe` depend on the current drive or folder: not full. A share (`\\server\…`) is.
 */
export function isFullPath(file: string, platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' ? win32.isAbsolute(file) && win32.parse(file).root.length > 1 : posix.isAbsolute(file)
}

const CLOSE_INHERITED_THEN_EXEC =
  'for f in /dev/fd/*; do n="${f##*/}"; [ "$n" -gt 2 ] 2>/dev/null && eval "exec $n>&-" 2>/dev/null || true; done; exec "$0" "$@"'

const ownGroups = new WeakSet<ChildProcess>()

export function startHostProcess(start: HostProcessStart): ChildProcessWithoutNullStreams {
  const options = { cwd: start.cwd, env: { ...start.env }, signal: start.signal, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] } satisfies SpawnOptions
  if (process.platform === 'win32') return startOnWindows(start, options)
  for (const fd of [0, 1, 2]) {
    try { fstatSync(fd) } catch {
      logWarn('host-process', 'standard fd invalid, reopening as /dev/null', { fd })
      openSync('/dev/null', fd === 0 ? 'r' : 'w')
    }
  }
  const child = spawn('/bin/sh', ['-c', CLOSE_INHERITED_THEN_EXEC, start.command, ...start.args], {
    ...options, detached: start.ownGroup, ...(process.getuid ? { uid: process.getuid() } : {}),
  }) as ChildProcessWithoutNullStreams
  if (start.ownGroup) ownGroups.add(child)
  return child
}

/** Not `detached`: on Windows that opens a console window, and the program would outlive the app. */
function startOnWindows(start: HostProcessStart, options: SpawnOptions): ChildProcessWithoutNullStreams {
  if (!start.batchThroughShell || !/\.(cmd|bat)$/i.test(start.command)) {
    return spawn(start.command, start.args, options) as ChildProcessWithoutNullStreams
  }
  // Quote the command and any args with spaces, then run verbatim through
  // cmd.exe so paths like C:\Users\My Name\...\claude.cmd work.
  const quoted = [start.command, ...start.args].map(a => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a)).join(' ')
  return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', quoted], { ...options, windowsVerbatimArguments: true }) as ChildProcessWithoutNullStreams
}

/** Stops a program started here, the way it was started. On Windows always with what it started (a `.cmd` runs under cmd.exe). */
export function stopHostProcess(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM'): void {
  if (process.platform === 'win32' && child.pid) {
    // An ended program's number may already be another program's.
    if (child.exitCode !== null || child.signalCode !== null) return
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    const alone = () => { if (child.exitCode === null && child.signalCode === null) child.kill(signal) }
    killer.on('error', alone)
    killer.on('exit', code => { if (code !== 0) alone() })
    return
  }
  if (child.pid && ownGroups.has(child)) {
    // Also after the program itself has ended: what it started may still run.
    try { process.kill(-child.pid, signal); return } catch { /* the group is gone */ }
  }
  child.kill(signal)
}
