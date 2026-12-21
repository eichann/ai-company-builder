/**
 * The runner's `Workspace` on a Cloudflare container (Durable Object–owned, `ctx.container`, Sandbox SDK 1.0 shape).
 * Stage 0 (12-19/20) decided its form:
 * - work runs in the background and leaves its exit code, output and answer in files, because a request does not
 *   outlive the work; the host's alarm polls them (and the poll itself keeps the container awake);
 * - everything in the container is gone when it sleeps or is destroyed: the host reads the answer out before it lets
 *   the container go, and a poll that finds no work says `lost`;
 * - every command has a time limit (`timeout` in the container, a short one for the host's own commands): a CLI
 *   without its login once never answered.
 */
import type { Bytes } from '../../src/bytes'
import type { CliCommand, HomeFiles, Workspace, WorkState } from '../../src/ports'
import { isRecordPath } from '../../src/work-memory'

export const RUN_DIR = '/workspace/run'
const CTL_DIR = '/workspace/ctl'
const OUT_CAP = 256 * 1024
const ANSWER_CAP = 64 * 1024
const ERR_CAP = 2_000
const HOST_COMMAND_S = 30
const HOME = '/root'
/** A record pattern: a path under the CLIs' own folders, `*` only inside a name (付録F; never a step up, never a space). */
const RECORD_PATTERN_RE = /^\.(?:claude|codex)\/[A-Za-z0-9._*/-]{1,300}$/

const dec = new TextDecoder()
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')

/** One short command of the host's (never the AI's): its exit code and output, under a time limit. */
export async function hostExec(c: Container, argv: string[], opts: { cwd?: string; stdin?: Bytes; env?: Record<string, string> } = {}): Promise<{ exitCode: number; stdout: string }> {
  const p = await c.exec(['timeout', '-k', '5', String(HOST_COMMAND_S), ...argv], {
    cwd: opts.cwd ?? '/workspace', env: { HOME: '/root', ...(opts.env ?? {}) }, ...(opts.stdin ? { stdin: 'pipe' as const } : {}),
  })
  if (opts.stdin && p.stdin) {
    const w = p.stdin.getWriter()
    await w.write(opts.stdin)
    await w.close()
  }
  const o = await p.output()
  return { exitCode: o.exitCode, stdout: stripAnsi(dec.decode(o.stdout)) }
}

/** Writes a file in the container (its folder made), only its owner may read it when `secret`. */
export async function writeFile(c: Container, path: string, bytes: Bytes, secret = false): Promise<void> {
  const r = await hostExec(c, ['bash', '-c', `umask ${secret ? '077' : '022'} && mkdir -p "$(dirname "$1")" && cat > "$1"`, 'write', path], { stdin: bytes })
  if (r.exitCode !== 0) throw new Error('WRITE_FAILED')
}

export async function readFile(c: Container, path: string, cap: number): Promise<string | null> {
  const r = await hostExec(c, ['bash', '-c', 'test -f "$1" && head -c "$2" "$1"', 'read', path, String(cap)])
  return r.exitCode === 0 ? r.stdout : null
}

/** A whole file or why not: `missing`, `too-large` (never cut), `failed` (the command did not answer as expected). */
export async function readWholeFile(c: Container, path: string, cap: number): Promise<{ ok: true; text: string } | { ok: false; why: 'missing' | 'too-large' | 'failed' }> {
  try {
    const r = await hostExec(c, ['bash', '-c', 'test -f "$1" || exit 3; s=$(stat -c %s "$1") || exit 5; [ "$s" -le "$2" ] || exit 4; cat "$1"', 'read', path, String(cap)])
    if (r.exitCode === 0) return { ok: true, text: r.stdout }
    return { ok: false, why: r.exitCode === 3 ? 'missing' : r.exitCode === 4 ? 'too-large' : 'failed' }
  } catch {
    return { ok: false, why: 'failed' }
  }
}

export function containerWorkspace(c: Container): Workspace {
  return {
    async prepare(files) {
      const r = await hostExec(c, ['bash', '-c', `rm -rf -- ${RUN_DIR} ${CTL_DIR} && mkdir -p ${RUN_DIR} ${CTL_DIR}`])
      if (r.exitCode !== 0) throw new Error('PREPARE_FAILED')
      for (const f of files) {
        // The paths were checked (shelf rules, fixed input names): still, nothing may leave the run folder.
        if (f.path.split('/').some(s => s === '' || s === '.' || s === '..')) throw new Error('BAD_PATH')
        await writeFile(c, `${RUN_DIR}/${f.path}`, f.bytes)
      }
    },

    async start(command: CliCommand) {
      // What an earlier command of this run left (its exit, its output, its answer) never reads as this one's (付録F: a turn
      // that starts over runs a second command in the same sandbox).
      const answer = command.answerFile && !command.answerFile.split('/').some(s => s === '' || s === '.' || s === '..') ? `${RUN_DIR}/${command.answerFile}` : ''
      const cleared = await hostExec(c, ['bash', '-c', 'rm -f -- "$@"', 'clear', `${CTL_DIR}/pid`, `${CTL_DIR}/exit`, `${CTL_DIR}/out`, `${CTL_DIR}/err`, ...(answer ? [answer] : [])])
      if (cleared.exitCode !== 0) throw new Error('START_FAILED')
      // The command is `timeout … <cli>`: `timeout` puts itself and the CLI in a process group of its own, whose id is
      // its pid — the one `stop` signals. The wrapper waits for it and leaves the exit code.
      const script = `"$@" > ${CTL_DIR}/out 2> ${CTL_DIR}/err < /dev/null & echo $! > ${CTL_DIR}/pid; wait $!; echo $? > ${CTL_DIR}/exit`
      // The answer file's path is the CLI's (relative to the run folder): kept for poll, before the CLI starts.
      await writeFile(c, `${CTL_DIR}/answer-path`, new TextEncoder().encode(command.answerFile ?? '') as Bytes)
      await c.exec(['setsid', 'bash', '-c', script, 'work', ...command.argv], {
        cwd: RUN_DIR, env: { HOME: '/root', ...command.env }, stdout: 'ignore', stderr: 'ignore',
      })
    },

    async poll(): Promise<WorkState> {
      if (!c.running) return { state: 'lost' }
      const started = await hostExec(c, ['test', '-f', `${CTL_DIR}/pid`])
      if (started.exitCode !== 0) return { state: 'lost' }
      const exit = await readFile(c, `${CTL_DIR}/exit`, 16)
      if (exit === null) return { state: 'running' }
      const answerPath = (await readFile(c, `${CTL_DIR}/answer-path`, 200))?.trim() ?? ''
      return {
        state: 'exited',
        exitCode: Number.parseInt(exit.trim(), 10),
        stdout: (await readFile(c, `${CTL_DIR}/out`, OUT_CAP)) ?? '',
        answer: answerPath ? await readFile(c, `${RUN_DIR}/${answerPath}`, ANSWER_CAP) : null,
        stderrHead: ((await readFile(c, `${CTL_DIR}/err`, ERR_CAP)) ?? '').slice(0, ERR_CAP),
      }
    },

    async readHome(patterns: string[], maxBytes: number) {
      if (!c.running || !patterns.every(p => RECORD_PATTERN_RE.test(p) && !p.split('/').some(s => s === '' || s === '.' || s === '..'))) return { ok: false as const, code: 'FAILED' as const }
      // The regular files (never a link) the patterns name, with their sizes: listed first, so nothing is read past the cap.
      const listed = await hostExec(c, ['bash', '-c', 'shopt -s nullglob; cd "$HOME" || exit 3; for p in "$@"; do for f in $p; do [ -f "$f" ] && [ ! -L "$f" ] && printf "%s\t%s\n" "$(stat -c %s "$f")" "$f"; done; done', 'list', ...patterns])
      if (listed.exitCode !== 0) return { ok: false as const, code: 'FAILED' as const }
      const entries = listed.stdout.split('\n').filter(Boolean).map(l => { const [size, path] = l.split('\t'); return { size: Number(size), path } })
      if (entries.length === 0) return { ok: false as const, code: 'MISSING' as const }
      if (!entries.every(e => Number.isFinite(e.size) && isRecordPath(e.path))) return { ok: false as const, code: 'FAILED' as const }
      if (entries.reduce((n, e) => n + e.size, 0) > maxBytes) return { ok: false as const, code: 'TOO_LARGE' as const }
      const files: HomeFiles = []
      for (const e of entries) {
        const read = await readWholeFile(c, `${HOME}/${e.path}`, maxBytes)
        if (!read.ok) return { ok: false as const, code: read.why === 'too-large' ? 'TOO_LARGE' as const : 'FAILED' as const }
        files.push({ path: e.path, text: read.text })
      }
      return { ok: true as const, files }
    },

    async writeHome(files: HomeFiles) {
      // Checked again here (the store checked them when they were kept): under the CLIs' own folders only, only its owner reads.
      if (!files.every(f => isRecordPath(f.path))) throw new Error('BAD_PATH')
      for (const f of files) await writeFile(c, `${HOME}/${f.path}`, new TextEncoder().encode(f.text) as Bytes, true)
    },

    async stop() {
      if (!c.running) return
      await hostExec(c, ['bash', '-c', `p=$(cat ${CTL_DIR}/pid 2>/dev/null) || exit 0; kill -TERM -- "-$p" "$p" 2>/dev/null; sleep 3; kill -KILL -- "-$p" "$p" 2>/dev/null; exit 0`])
    },
  }
}
