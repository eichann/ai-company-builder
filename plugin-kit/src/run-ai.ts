/**
 * An AI's own command line (Claude Code, Codex), once, in an empty folder made for this one answer. What it may use
 * is said by the caller's arguments; how it is started, stopped in time and cleaned up is said here only.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export interface AiRun {
  command: string
  /** What a person calls it. */
  name: string
  /** Its arguments; files it needs are written in `dir` (gone afterwards), outside the empty folder it works in. */
  args: (dir: string) => string[]
  input: string
  timeoutMs: number
}
export interface AiRan {
  /** What it printed, by lines. */
  lines: string[]
  /** Why it did not end well, in a person's words. */
  failed: string | null
  /** Stopped for its time. */
  late: boolean
}

/**
 * An AI starts programs of its own (its command is often a small starter): all of them are one group, stopped together.
 * A group of its own does not hear the terminal's Ctrl+C, so this process passes it on.
 */
const GROUPS = process.platform !== 'win32'
function stop(child: ChildProcess): void {
  if (!child.pid) return
  try {
    if (GROUPS) process.kill(-child.pid, 'SIGKILL')
    // Waited for: it is also asked while this process ends. By its full path: a bare name is looked for in the plugin's folder first.
    else if (spawnSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 }).status !== 0) child.kill('SIGKILL')
  } catch { /* already gone */ }
}
/** A folder of this PC's temporary ones that cannot be removed is no news to the person, and never the reason something failed. */
export function tidy(dir: string): void {
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* left to the system */ }
}
const onInt = () => process.exit(130)
const onTerm = () => process.exit(143)

/** Stopped by a signal, the AI and its folder go with this process. */
const running = new Set<ChildProcess>()
const folders = new Set<string>()
process.on('exit', () => {
  for (const c of running) stop(c)
  for (const d of folders) tidy(d)
})

export async function runAi(run: AiRun): Promise<AiRan> {
  const dir = mkdtempSync(join(tmpdir(), 'acb-kit-ai-'))
  folders.add(dir)
  try {
    const cwd = join(dir, 'empty')
    mkdirSync(cwd)
    const env = { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }
    // Started from inside another Claude Code (an FDE's own): this one is not its child.
    for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k === 'CLAUDE_CODE_ENTRYPOINT') delete env[k as keyof typeof env]
    const child = spawn(run.command, run.args(dir), { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: GROUPS })
    if (running.size === 0) process.once('SIGINT', onInt).once('SIGTERM', onTerm).once('SIGHUP', onTerm)
    running.add(child)
    let out = ''
    let err = ''
    let late = false
    child.stdout.setEncoding('utf8').on('data', (d: string) => { out += d })
    child.stderr.setEncoding('utf8').on('data', (d: string) => { err = (err + d).slice(-2000) })
    child.stdin.on('error', () => {})
    child.stdin.end(run.input)
    let timer: NodeJS.Timeout | undefined
    const failed = await new Promise<string | null>(r => {
      // Not waiting for its end to be told: a program that got away from the group can hold the pipes open for ever.
      timer = setTimeout(() => {
        late = true
        stop(child)
        for (const s of [child.stdin, child.stdout, child.stderr]) s.destroy()
        child.unref()
        r(`${run.name} が時間内に答えませんでした`)
      }, run.timeoutMs)
      child.once('error', e => r((e as NodeJS.ErrnoException).code === 'ENOENT' ? `${run.name}（${run.command}）がこの PC に見つかりません` : e.message))
      child.once('close', code => r(code === 0 ? null : `${run.name} が終了コード ${code ?? '（なし）'} で終わりました${err ? `: ${err.trim()}` : ''}`))
    })
    clearTimeout(timer)
    running.delete(child)
    if (running.size === 0) process.off('SIGINT', onInt).off('SIGTERM', onTerm).off('SIGHUP', onTerm)
    return { lines: out.split('\n'), failed, late }
  } finally { tidy(dir); folders.delete(dir) }
}
