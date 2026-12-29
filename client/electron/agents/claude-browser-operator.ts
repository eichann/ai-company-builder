/**
 * 「ブラウザ操作」's operator on Claude Code (agent-browser.md "The operator and the preview", design
 * memo §33.1): the member's own CLI with the Team login, started fresh for ONE step of the preview —
 * no tools, no MCP server (`--strict-mcp-config` with none given), no settings of the member's
 * (`--setting-sources ""`, `--safe-mode`), no slash commands, no session file, one turn — in a new
 * empty folder, with an environment built from nothing (`browserOperatorEnv`),
 * the material as one stream-json user message on stdin (with the screen image beside it for the
 * window tools: `operatorInput`). A piece of work asks one start again and again instead (`openClaudeBrowserOperator`):
 * the same arguments and checks, a new user message per step.
 *
 * - The CLI is resolved once per request to its real path (a regular, executable file) and that
 *   path is used for every step: nothing is looked up on PATH again.
 * - The version floor only (`browserOperatorCli.min`, owner decision 2026-11-21: no per-version gate).
 * - The company's managed settings and Anthropic's server-pushed settings are trusted as the company's
 *   own (owner decision 2026-11-21, final): nothing is checked before the start; a hook they run is
 *   not a reason to stop. The member's own settings are cut by the arguments and checked in `init`.
 * - Every start: the `system`/`init` message must show the closed start (`operatorInitProblem`), once;
 *   any `tool_use` / `server_tool_use`, a line over 2 MB or a stream over 4 MB, no answer in time —
 *   SIGKILL, and the request ends. Nothing it reads or writes is logged.
 */
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { compareCliVersions, parseCliVersion } from '../../shared/agents/cli-version'
import {
  BROWSER_OPERATOR_IMAGE_MAX_BYTES, BROWSER_OPERATOR_LIMITS, browserOperatorArgs, browserOperatorEnv, operatorInitProblem,
  type BrowserOperatorFailure, type BrowserOperatorImage, type BrowserOperatorRefusal, type BrowserOperatorPrompt,
} from '../../shared/browser-operator'
import { operatorSessionMaterial, operatorSessionShows, operatorSightAfter, withoutPicture, type OperatorSight } from '../../shared/browser-operator-session'
import { isFullPath, isProgramFile, neverRan, onInputRefused, startHostProcess, stopHostProcess } from '../host-process'
import { isClaudeModelUnavailableText } from './model-unavailable'

/** The CLI fixed for one request: its real path and the folders its PATH needs. */
export interface BrowserOperatorCli {
  readonly path: string
  readonly pathDirs: readonly string[]
}

export type BrowserOperatorResolved = { ok: true; cli: BrowserOperatorCli } | { ok: false; code: BrowserOperatorRefusal }

export interface BrowserOperatorStepJob {
  cli: BrowserOperatorCli
  model: string
  /** Data for the operator, sent as JSON on stdin — never an instruction slot. */
  material: unknown
  signal: AbortSignal
  timeoutMs: number
  /** Where HOME / USER / LOGNAME and the proxy variables come from (the app's own environment). */
  parentEnv: Readonly<Record<string, string | undefined>>
  /** Which fixed system prompt (the preview's when absent; the window tools': `browse`). Everything else is the same closed start. */
  prompt?: BrowserOperatorPrompt
  /**
   * The screen as the member's window shows it (the window tools only): sent beside the material on stdin and nowhere else
   * — never a file, a log, the server or the consultation AI; dropped with the step.
   */
  image?: BrowserOperatorImage | null
}

/**
 * The one stream-json line the operator's stdin gets (`--input-format stream-json`): a user message whose first block is
 * the material as JSON text (data, never an instruction slot) and, when given, the screen image as a base64 JPEG block.
 * An image over `BROWSER_OPERATOR_IMAGE_MAX_BYTES` is left out (the text alone still goes), never cut.
 */
export function operatorInput(material: unknown, image?: BrowserOperatorImage | null): string {
  const content: unknown[] = [{ type: 'text', text: JSON.stringify(material) }]
  if (image && image.mediaType === 'image/jpeg' && image.data.length > 0 && image.data.length <= BROWSER_OPERATOR_IMAGE_MAX_BYTES) {
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: Buffer.from(image.data).toString('base64') } })
  }
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`
}

/** `unseen`: the picture it was given did not go along (one that stays gets it when it is needed), so it can point at nothing in it. */
export type BrowserOperatorStepResult = { ok: true; text: string; unseen?: true } | { ok: false; code: BrowserOperatorFailure | 'cancelled' }

/** An operator that stays for a whole piece of work (`openClaudeBrowserOperator`). */
export interface BrowserOperatorSession {
  step(job: BrowserOperatorStepJob): Promise<BrowserOperatorStepResult>
  close(): Promise<void>
}

type Start = typeof startHostProcess

const VERSION_TIMEOUT_MS = 10_000
const WINDOWS = process.platform === 'win32'

/** A step's folder goes with it. Windows refuses to remove one a program is still ending in, so it is tried again for a while. */
const removeFolder = (dir: string) => fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }).catch(() => {})

/** The folder of the `node` a `#!…node` script needs, or undefined when it is not such a script. */
async function nodeDirFor(script: string, original: string, parentPath: string | undefined): Promise<string | null | undefined> {
  let head = ''
  try {
    const handle = await fs.open(script, 'r')
    try {
      const buffer = Buffer.alloc(256)
      const { bytesRead } = await handle.read(buffer, 0, 256, 0)
      head = buffer.subarray(0, bytesRead).toString('utf8')
    } finally { await handle.close() }
  } catch { return null }
  if (!head.startsWith('#!')) return undefined
  const line = head.slice(2).split('\n')[0].trim()
  if (!/\bnode\b/.test(line)) return undefined
  const direct = line.split(/\s+/)[0]
  if (direct.startsWith('/') && direct.endsWith('/node')) return isProgramFile(direct) ? dirname(await fs.realpath(direct)) : null
  // `#!/usr/bin/env node`: the node next to the CLI (nvm, volta…), else the first on the app's PATH.
  const candidates = [dirname(original), dirname(script), ...(parentPath ?? '').split(delimiter).filter(Boolean)]
  for (const dir of candidates) {
    const node = join(dir, 'node')
    if (isProgramFile(node)) return dirname(await fs.realpath(node))
  }
  return null
}

function readVersion(cli: BrowserOperatorCli, parentEnv: BrowserOperatorStepJob['parentEnv'], cwd: string, start: Start): Promise<{ out: string; timedOut?: boolean; neverRan?: boolean }> {
  return new Promise(resolve => {
    let out = ''
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const env = browserOperatorEnv(parentEnv, { pathDirs: cli.pathDirs, tmpdir: cwd, windows: WINDOWS })
    let child: ReturnType<Start>
    try { child = start({ command: cli.path, args: ['--version'], cwd, env, ownGroup: true }) } catch (error) { resolve({ out: '', neverRan: neverRan(error) }); return }
    const done = (ended: { timedOut?: boolean; neverRan?: boolean }) => { if (!settled) { settled = true; clearTimeout(timer); resolve({ out, ...ended }) } }
    timer = setTimeout(() => { stopHostProcess(child, 'SIGKILL'); done({ timedOut: true }) }, VERSION_TIMEOUT_MS)
    child.stdout.on('data', (chunk: Buffer) => { if (out.length < 4096) out += chunk.toString() })
    child.stderr.resume()
    child.stdin.end()
    child.on('error', error => done({ neverRan: neverRan(error) }))
    child.on('close', code => done({ neverRan: neverRan(code) }))
  })
}

/**
 * The CLI for one request (design memo §33 1-2, 1-5): the app's `claude` resolved to its real path,
 * a regular executable file (else `cli-missing`), at least the floor (`--version` unreadable or
 * older: `cli-too-old`; no answer in time: `cli-slow`; it does not run: `cli-unusable`). On Windows a program itself (`.exe`) only: a `.cmd` alone is an older package (services/claude-cli.ts),
 * and cmd.exe would read the operator's fixed prompt as its own words (`cli-too-old`).
 */
export async function resolveClaudeBrowserOperatorCli(
  cliPath: string, floor: string, parentEnv: BrowserOperatorStepJob['parentEnv'], start: Start = startHostProcess,
): Promise<BrowserOperatorResolved> {
  if (!isFullPath(cliPath)) return { ok: false, code: 'cli-missing' }
  let real: string
  try { real = await fs.realpath(cliPath) } catch { return { ok: false, code: 'cli-missing' } }
  if (!isProgramFile(real)) return { ok: false, code: 'cli-missing' }
  if (WINDOWS && !/\.exe$/i.test(real)) return { ok: false, code: 'cli-too-old' }
  const nodeDir = WINDOWS ? undefined : await nodeDirFor(real, cliPath, parentEnv.PATH)
  if (nodeDir === null) return { ok: false, code: 'cli-unusable' }
  const cli: BrowserOperatorCli = { path: real, pathDirs: [dirname(real), ...(nodeDir ? [nodeDir] : [])] }
  const minimum = parseCliVersion(floor)
  const dir = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'acb-operator-')))
  try {
    const answer = await readVersion(cli, parentEnv, dir, start)
    const version = parseCliVersion(answer.out)
    if (answer.neverRan) return { ok: false, code: 'cli-unusable' }
    if (!version && answer.timedOut) return { ok: false, code: 'cli-slow' }
    if (!minimum || !version || compareCliVersions(version, minimum) < 0) return { ok: false, code: 'cli-too-old' }
  } finally {
    await removeFolder(dir)
  }
  return { ok: true, cli }
}

/** One stream-json message → nothing, the answer, or why to stop. Exported for tests. */
export function readOperatorMessage(
  message: unknown, state: { init: boolean; text?: string }, expected: { cwd: string; model: string },
): BrowserOperatorFailure | undefined {
  const m = message as { type?: string; subtype?: string; message?: { content?: unknown }; is_error?: boolean; result?: unknown } | null
  if (!m || typeof m !== 'object') return 'init-mismatch'
  if (m.type === 'system' && m.subtype === 'init') {
    if (state.init) return 'init-mismatch'
    state.init = true
    return operatorInitProblem(m as Record<string, unknown>, expected) ? 'init-mismatch' : undefined
  }
  // Other system messages (a managed hook's, trusted as the company's own) may come before init.
  if (m.type === 'system') return undefined
  if (!state.init) return 'init-mismatch'
  if (m.type === 'assistant') {
    const content = Array.isArray(m.message?.content) ? m.message!.content as Array<{ type?: string }> : []
    return content.some(part => part?.type === 'tool_use' || part?.type === 'server_tool_use') ? 'tool-asked' : undefined
  }
  if (m.type === 'result') {
    if (m.is_error || m.subtype !== 'success' || typeof m.result !== 'string') {
      const text = typeof m.result === 'string' ? m.result : ''
      if (isClaudeModelUnavailableText(text)) return 'model-unavailable'
      return /log ?in|authenticat|api key/i.test(text) ? 'not-signed-in' : 'bad-answer'
    }
    state.text = m.result
  }
  return undefined
}

/**
 * The CLI is about to put its own summary in the place of what it was told, or did (`compact_boundary`): what the person
 * forbade, the company's steps and which words were the page's own are then no longer there as they were given.
 */
const forgets = (message: unknown): boolean => {
  const m = message as { type?: unknown; subtype?: unknown; status?: unknown } | null
  return m?.type === 'system' && (m.subtype === 'compact_boundary' || m.status === 'compacting')
}

/** The CLI started for the operator: asked once, or again and again (`last`: nothing follows, so its end is waited for). */
interface OperatorProcess {
  ask(job: Pick<BrowserOperatorStepJob, 'material' | 'image' | 'signal' | 'timeoutMs'>, last: boolean): Promise<BrowserOperatorStepResult>
  /** Ended with everything it started. Every answer but `ok` ends it by itself. */
  stop(): Promise<void>
  stopped(): boolean
  /** It ended because it was about to forget what it was told (`forgets`). */
  forgot(): boolean
}

/** Starts it in new empty folders of its own, removed when it ends (realpath: macOS /var → /private/var). Null: not started. */
async function startOperator(job: Pick<BrowserOperatorStepJob, 'cli' | 'model' | 'parentEnv' | 'prompt'>, start: Start): Promise<OperatorProcess | null> {
  const cwd = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'acb-operator-')))
  let tmp: string
  try {
    tmp = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'acb-operator-tmp-')))
  } catch {
    await removeFolder(cwd)
    return null
  }
  const removeFolders = async () => { await removeFolder(cwd); await removeFolder(tmp) }
  let child: ReturnType<Start>
  try {
    const env = browserOperatorEnv(job.parentEnv, { pathDirs: job.cli.pathDirs, tmpdir: tmp, windows: WINDOWS })
    child = start({ command: job.cli.path, args: browserOperatorArgs(job.model, job.prompt), cwd, env, ownGroup: true })
  } catch {
    await removeFolders()
    return null
  }
  const expected = { cwd, model: job.model }
  let ended: Promise<void> | null = null
  let asked = 0
  let bytes = 0
  let forgot = false
  /** The one question on its way: what its answer showed so far, and how it ends. */
  let turn: { state: { init: boolean; text?: string }; last: boolean; end(result: BrowserOperatorStepResult): void } | null = null
  const lines = createInterface({ input: child.stdout })
  const stop = () => (ended ??= (() => {
    lines.close()
    // Whatever the outcome, nothing the CLI started (a hook's child too) outlives it: its whole group ends.
    stopHostProcess(child, 'SIGKILL')
    turn?.end({ ok: false, code: 'cancelled' })
    return removeFolders()
  })())
  child.on('error', () => { turn?.end({ ok: false, code: 'start-failed' }); void stop() })
  onInputRefused(child, () => { turn?.end({ ok: false, code: 'start-failed' }); void stop() })
  child.stdout.on('data', (chunk: Buffer) => {
    // Counted from one question to the next: what it writes while nothing is asked is held to the same limit.
    if ((bytes += chunk.length) <= BROWSER_OPERATOR_LIMITS.outputBytes) return
    if (turn) turn.end({ ok: false, code: 'bad-answer' })
    else void stop()
  })
  lines.on('line', line => {
    if (!line.trim()) return
    // Between two questions the CLI says nothing that counts, but that it forgets.
    if (!turn) {
      let said: unknown
      try { said = JSON.parse(line) } catch { return }
      if (forgets(said)) void stop()
      return
    }
    if (Buffer.byteLength(line) > BROWSER_OPERATOR_LIMITS.lineBytes) { turn.end({ ok: false, code: 'bad-answer' }); return }
    let message: unknown
    try { message = JSON.parse(line) } catch { turn.end({ ok: false, code: 'bad-answer' }); return }
    // Told something before this question: it would answer without it.
    if (asked > 1 && forgets(message)) { forgot = true; turn.end({ ok: false, code: 'bad-answer' }); return }
    // Asked again, the same start answers: its `init` may come once more (checked like the first) or not at all.
    if (asked > 1 && !turn.state.init && (message as { type?: unknown } | null)?.type !== 'system') turn.state.init = true
    const problem = readOperatorMessage(message, turn.state, expected)
    if (problem) turn.end({ ok: false, code: problem })
    else if (!turn.last && turn.state.text !== undefined) turn.end({ ok: true, text: turn.state.text })
  })
  // Drained, never recorded: it may carry the material.
  child.stderr.resume()
  child.on('close', () => {
    if (turn) turn.end(!turn.state.init ? { ok: false, code: 'start-failed' } : turn.state.text === undefined ? { ok: false, code: 'bad-answer' } : { ok: true, text: turn.state.text })
    void stop()
  })
  return {
    stopped: () => ended !== null,
    forgot: () => forgot,
    stop,
    async ask(q, last) {
      if (ended || turn) return { ok: false, code: 'start-failed' }
      asked++
      bytes = 0
      const result = await new Promise<BrowserOperatorStepResult>(resolve => {
        const cancel = () => turn?.end({ ok: false, code: 'cancelled' })
        const timer = setTimeout(() => turn?.end({ ok: false, code: 'timeout' }), q.timeoutMs)
        turn = {
          state: { init: false }, last,
          end(answer) {
            turn = null
            clearTimeout(timer)
            q.signal.removeEventListener('abort', cancel)
            resolve(answer)
          },
        }
        if (q.signal.aborted) { cancel(); return }
        q.signal.addEventListener('abort', cancel, { once: true })
        const input = operatorInput(q.material, q.image)
        if (last) child.stdin.end(input)
        else child.stdin.write(input)
      })
      if (last || !result.ok) await stop()
      return result
    },
  }
}

/** One step: one fresh CLI start, its answer text, or why it stopped (the child is killed). */
export async function runClaudeBrowserOperatorStep(job: BrowserOperatorStepJob, start: Start = startHostProcess): Promise<BrowserOperatorStepResult> {
  if (job.signal.aborted) return { ok: false, code: 'cancelled' }
  const operator = await startOperator(job, start)
  return operator ? operator.ask(job, true) : { ok: false, code: 'start-failed' }
}

/**
 * One operator for a whole piece of work: the same closed start, asked step after step, so it remembers the pages it saw.
 * It is told whole what one fresh start would be, then only what changed (`operatorSessionMaterial`), with the picture of
 * the screen when it is needed (`operatorSessionShows`). An answer that fails
 * in any way ends it; the next step starts a new one, told everything again from the app's own history. So does one about to
 * forget what it was told, in the same step: a long piece of work is no failure. What is no step of
 * the work (pointing at a value, reading) is asked of a fresh start as before, and never reaches this one. `close` ends it:
 * nothing of it is kept, and nothing is asked of it after.
 */
export function openClaudeBrowserOperator(start: Start = startHostProcess): BrowserOperatorSession {
  let running: { operator: OperatorProcess; told: unknown; sight: OperatorSight | null } | null = null
  let closed = false
  return {
    async step(job) {
      if (job.prompt !== 'work-preview' && job.prompt !== 'work') return runClaudeBrowserOperatorStep(job, start)
      if (closed || job.signal.aborted) return { ok: false, code: 'cancelled' }
      const until = performance.now() + job.timeoutMs
      const ask = async (): Promise<BrowserOperatorStepResult> => {
        if (running?.operator.stopped()) running = null
        if (!running) {
          const operator = await startOperator({ ...job, prompt: 'work-session' }, start)
          if (!operator) return { ok: false, code: 'start-failed' }
          if (closed) { await operator.stop(); return { ok: false, code: 'cancelled' } }
          running = { operator, told: null, sight: null }
        }
        const now = running
        const shows = operatorSessionShows(now.sight, job.material)
        const material = operatorSessionMaterial(now.told, job.material)
        now.told = job.material
        const answer = await now.operator.ask({
          ...job, material: shows ? material : withoutPicture(material), image: shows ? job.image : null, timeoutMs: Math.max(1, until - performance.now()),
        }, false)
        if (answer.ok) now.sight = operatorSightAfter(now.sight, job.material, answer.text)
        // Only one told something before forgets, so the new one, asked for the first time, is the last of this step.
        if (now.operator.forgot() && !closed && !job.signal.aborted) return ask()
        return answer.ok && job.image && !shows ? { ...answer, unseen: true } : answer
      }
      return ask()
    },
    async close() {
      closed = true
      await running?.operator.stop()
      running = null
    },
  }
}
