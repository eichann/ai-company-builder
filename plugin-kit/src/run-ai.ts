/**
 * An AI's own command line (Claude Code, Codex), once, in an empty folder made for this one answer. What it may use
 * is said by the caller's arguments; how it is started, stopped in time and cleaned up is said here only.
 */
import { spawn, type ChildProcess } from 'node:child_process'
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

/** Stopped by a signal, the AI and its folder go with this process. */
const running = new Set<ChildProcess>()
const folders = new Set<string>()
process.on('exit', () => {
  for (const c of running) c.kill('SIGKILL')
  for (const d of folders) rmSync(d, { recursive: true, force: true })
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
    const child = spawn(run.command, run.args(dir), { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
    running.add(child)
    let out = ''
    let err = ''
    let late = false
    child.stdout.setEncoding('utf8').on('data', (d: string) => { out += d })
    child.stderr.setEncoding('utf8').on('data', (d: string) => { err = (err + d).slice(-2000) })
    child.stdin.on('error', () => {})
    child.stdin.end(run.input)
    const timer = setTimeout(() => { late = true; child.kill('SIGKILL') }, run.timeoutMs)
    const failed = await new Promise<string | null>(r => {
      child.once('error', e => r((e as NodeJS.ErrnoException).code === 'ENOENT' ? `${run.name}（${run.command}）がこの PC に見つかりません` : e.message))
      child.once('close', code => r(code === 0 ? null : `${run.name} が終了コード ${code ?? '（なし）'} で終わりました${err ? `: ${err.trim()}` : ''}`))
    })
    clearTimeout(timer)
    running.delete(child)
    return { lines: out.split('\n'), failed, late }
  } finally { rmSync(dir, { recursive: true, force: true }); folders.delete(dir) }
}
