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
import { ChildProcess, spawn, spawnSync, type ChildProcessWithoutNullStreams, type SpawnOptions } from 'node:child_process'
import { accessSync, constants, fstatSync, openSync, statSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import { logErrorKind, logWarn } from './app-log'

export interface HostProcessStart {
  /** Its full path. Windows refuses anything else; on a Mac /bin/sh would look a bare name up on `env`'s PATH. */
  command: string
  args: readonly string[]
  cwd?: string
  /** The program's whole environment. Never left out: Node would hand over the app's own. */
  env: Readonly<Record<string, string | undefined>>
  /** Aborted: the program is stopped. */
  signal?: AbortSignal
  /**
   * The program gets a process group of its own, and `stopHostProcess` ends all of it: for one whose children must not
   * outlive it. Without it, a stop ends the program alone, which ends what it started in its own way (a Mac;
   * on Windows a stop always ends all of it).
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

/**
 * Whether this names a program that may be started: a full path to a file that can be executed. Found is not started:
 * a file that passes may still not run (`neverRan`).
 */
export function isProgramFile(file: string): boolean {
  if (!isFullPath(file)) return false
  try { accessSync(file, constants.X_OK) } catch { return false }
  // Windows keeps some programs' names as links it will not describe: what is there and cannot be read counts.
  try { return statSync(file).isFile() } catch { return process.platform === 'win32' }
}

/**
 * Whether what a start threw, a child's `error` or its exit code says that the program never ran, so that installing it
 * again is what helps. On a Mac /bin/sh is what starts, so there it is the shell's own answer: 126 (the file cannot be
 * executed) or 127 (it, or the `env` program its first line asks for, is not there). A first line naming a full path
 * that is gone ends with 1, as any failure of the program itself: not told apart.
 */
export function neverRan(said: unknown): boolean {
  if (typeof said === 'number') return process.platform !== 'win32' && (said === 126 || said === 127)
  return said instanceof Error && String((said as NodeJS.ErrnoException).syscall).startsWith('spawn')
}

/** How long a program that takes no more input may go on before that alone is its failure. */
const END_AFTER_REFUSED_INPUT_MS = 3000

/**
 * Writing to a program failed. That alone does not say what went wrong: one that never ran, was not signed in or gave up
 * closes its input first and ends a moment later, in either order. So its end decides, told by the caller's own `error`,
 * `exit` or `close`; `goesOn` is called only for a program still there after the wait.
 */
export function onInputRefused(child: ChildProcess, goesOn: () => void, waitMs = END_AFTER_REFUSED_INPUT_MS): void {
  let refused = false
  child.stdin?.on('error', () => {
    if (refused) return
    refused = true
    const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) goesOn() }, waitMs)
    child.once('exit', () => clearTimeout(timer))
  })
}

const CLOSE_INHERITED_THEN_EXEC =
  'for f in /dev/fd/*; do n="${f##*/}"; [ "$n" -gt 2 ] 2>/dev/null && eval "exec $n>&-" 2>/dev/null || true; done; exec "$0" "$@"'

const ownGroups = new WeakSet<ChildProcess>()
/** Windows: started and not known to have ended. Until Node reports the end it holds the process, so the number stays its own. */
const runningOnWindows = new Set<ChildProcess>()

export function startHostProcess(start: HostProcessStart): ChildProcessWithoutNullStreams {
  const options = { cwd: start.cwd, env: { ...start.env }, signal: start.signal, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] } satisfies SpawnOptions
  if (process.platform === 'win32') {
    const child = startOnWindows(start, options)
    // Windows gives a program no sign to end by itself, so what it started would go on alone. Whoever stops it (the
    // Agent SDK, the signal above) stops all of it.
    child.kill = signal => { stopHostProcess(child, signal as NodeJS.Signals | undefined); return true }
    if (child.pid) {
      runningOnWindows.add(child)
      child.once('exit', () => { runningOnWindows.delete(child) })
    }
    return child
  }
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

/** A program of Windows itself, named by its place (the app's own environment says where Windows is; it is never handed on). */
function windowsSystemProgram(name: string): string {
  const root = process.env.SystemRoot
  return win32.join(root && isFullPath(root, 'win32') ? root : 'C:\\Windows', 'System32', name)
}

/** The start was refused before anything ran; `code` reads like a system error's (a file that is not there: ENOENT). */
const notStarted = (code: 'ENOENT' | 'EINVAL', why: string) => Object.assign(new Error(`not started: ${why}`), { code, syscall: 'spawn' })

/**
 * Not `detached`: on Windows that opens a console window, and the program would outlive the app. The program is always
 * named by its full path; anything else is refused here (thrown), whoever asks.
 */
function startOnWindows(start: HostProcessStart, options: SpawnOptions): ChildProcessWithoutNullStreams {
  if (!isFullPath(start.command, 'win32')) throw notStarted('ENOENT', 'the program is not named by its full path')
  if (!start.batchThroughShell || !/\.(cmd|bat)$/i.test(start.command)) {
    return spawn(start.command, start.args, options) as ChildProcessWithoutNullStreams
  }
  return spawn(windowsSystemProgram('cmd.exe'), ['/d', '/e:on', '/v:off', '/s', '/c', windowsBatchLine(start.command, start.args)], {
    // The batch file's own `node` is looked for on PATH, as the member's terminal would find it, not in `cwd`.
    ...options, env: { ...options.env, NoDefaultCurrentDirectoryInExePath: '1' }, windowsVerbatimArguments: true,
  }) as ChildProcessWithoutNullStreams
}

/**
 * What cmd.exe is given after `/s /c` to run a `.cmd` / `.bat` with exactly these arguments. cmd reads the line, and the
 * batch file's `%*` reads it again, so every argument stays inside quotes throughout: a quote is doubled (never closing
 * them), backslashes before one are too, and a `%` is followed by an empty expansion so that no name is ever read after
 * it. The whole is quoted once more, which `/s` takes off. (The Rust standard library quotes batch files this way.)
 * A line break ends the line for cmd whatever is around it: such an argument is refused.
 */
export function windowsBatchLine(command: string, args: readonly string[]): string {
  if (/["%\r\n\0]/.test(command)) throw notStarted('EINVAL', 'the batch file\'s path cannot be written for cmd.exe')
  if (args.some(a => /[\r\n\0]/.test(a))) throw notStarted('EINVAL', 'an argument with a line break cannot be given to a batch file')
  const quote = (a: string) => `"${a.replace(/(\\*)("|$)/g, (_, slashes: string, q: string) => slashes + slashes + (q ? '""' : '')).replace(/%/g, '%%cd:~,%')}"`
  return `"${[`"${command}"`, ...args.map(quote)].join(' ')}"`
}

/** Stops a program started here, the way it was started. On Windows always with what it started (a `.cmd` runs under cmd.exe). */
export function stopHostProcess(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM'): void {
  if (process.platform === 'win32') {
    // Never started, or ended: its number may already be another program's.
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
    const killer = spawn(windowsSystemProgram('taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    const alone = () => { if (child.exitCode === null && child.signalCode === null) ChildProcess.prototype.kill.call(child, signal) }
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

/** How long a program that was told to stop has to end by itself. The Agent SDK gives it the same on a Mac. */
const END_BY_ITSELF_MS = 2000

/**
 * Once `stopped` is aborted, the program has a moment to end by itself; then the app ends it with all it started. On
 * Windows only: there the Agent SDK waits 5 s more before it asks for that, and the program works on meanwhile. On a Mac
 * the SDK does it in time (SIGTERM). A program that ends without a stop is never touched.
 */
export function endOnceStopped(child: ChildProcess, stopped: AbortSignal | undefined, waitMs = END_BY_ITSELF_MS): void {
  if (process.platform !== 'win32' || !stopped) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const end = () => { timer = setTimeout(() => stopHostProcess(child), waitMs) }
  if (stopped.aborted) end(); else stopped.addEventListener('abort', end, { once: true })
  child.once('exit', () => { clearTimeout(timer); stopped.removeEventListener('abort', end) })
}

/** How long quitting may wait for Windows to end what still runs; after it the app ends all the same. */
const QUIT_WAIT_MS = 3000

/**
 * The app ends now: the last thing it does, once everything is saved. Windows takes the programs started here down with
 * the app, but not what they started (a command the AI was running would go on alone), so all of it is ended first, and
 * waited for: a taskkill left behind would end with the app too. It cuts a command off as a stop in the consultation does.
 * On a Mac nothing is done: a program is told by whoever runs it (the Agent SDK, at exit) and ends its own commands.
 * An app that crashes or is killed does not get here.
 */
export function stopHostProcessesAtQuit(waitMs = QUIT_WAIT_MS): void {
  if (runningOnWindows.size === 0) return
  const pids = [...runningOnWindows].flatMap(child => ['/pid', String(child.pid)])
  runningOnWindows.clear()
  const { error, status } = spawnSync(windowsSystemProgram('taskkill.exe'), [...pids, '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: waitMs })
  if (error || status !== 0) logWarn('host-process', 'what still ran could not be ended before quitting', error ? { error: logErrorKind(error) } : { exit: status })
}
