/**
 * 「ブラウザ操作」's operator on Claude Code (agent-browser.md "The operator and the preview", design
 * memo §33.1): the member's own CLI with the Team login, started fresh for ONE step of the preview —
 * no tools, no MCP server (`--strict-mcp-config` with none given), no settings of the member's
 * (`--setting-sources ""`, `--safe-mode`), no slash commands, no session file, one turn — in a new
 * empty folder, with an environment built from nothing (`browserOperatorEnv`),
 * the material as one stream-json user message on stdin (with the screen image beside it for the
 * window tools: `operatorInput`).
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
import type { BrowserOperatorToolset } from '../../shared/browser-operator-toolsets'
import { isFullPath, isProgramFile, neverRan, onInputRefused, startHostProcess, stopHostProcess } from '../host-process'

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
  /** The window tools' tool set (this PC's setting; agent-browser.md "The operator's tool sets"); absent: `current`. */
  toolset?: BrowserOperatorToolset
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

export type BrowserOperatorStepResult = { ok: true; text: string } | { ok: false; code: BrowserOperatorFailure | 'cancelled' }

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
      return /log ?in|authenticat|api key/i.test(text) ? 'not-signed-in' : 'bad-answer'
    }
    state.text = m.result
  }
  return undefined
}

/** One step: one fresh CLI start, its answer text, or why it stopped (the child is killed). */
export async function runClaudeBrowserOperatorStep(job: BrowserOperatorStepJob, start: Start = startHostProcess): Promise<BrowserOperatorStepResult> {
  if (job.signal.aborted) return { ok: false, code: 'cancelled' }
  // A new empty working folder and TMPDIR for every step, removed afterwards (realpath: macOS /var → /private/var).
  const cwd = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'acb-operator-')))
  let tmp: string
  try {
    tmp = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'acb-operator-tmp-')))
  } catch {
    await removeFolder(cwd)
    return { ok: false, code: 'start-failed' }
  }
  try {
    return await new Promise<BrowserOperatorStepResult>(resolve => {
      const env = browserOperatorEnv(job.parentEnv, { pathDirs: job.cli.pathDirs, tmpdir: tmp, windows: WINDOWS })
      let child: ReturnType<Start>
      try {
        child = start({ command: job.cli.path, args: browserOperatorArgs(job.model, job.prompt, job.toolset), cwd, env, ownGroup: true })
      } catch {
        resolve({ ok: false, code: 'start-failed' })
        return
      }
      const state: { init: boolean; text?: string } = { init: false }
      const expected = { cwd, model: job.model }
      let bytes = 0
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const lines = createInterface({ input: child.stdout })
      const finish = (result: BrowserOperatorStepResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        job.signal.removeEventListener('abort', cancel)
        lines.close()
        // Whatever the outcome, nothing the CLI started (a hook's child too) outlives the step: its whole group ends.
        stopHostProcess(child, 'SIGKILL')
        resolve(result)
      }
      function cancel() { finish({ ok: false, code: 'cancelled' }) }
      timer = setTimeout(() => finish({ ok: false, code: 'timeout' }), job.timeoutMs)
      job.signal.addEventListener('abort', cancel, { once: true })
      child.on('error', () => finish({ ok: false, code: 'start-failed' }))
      onInputRefused(child, () => finish({ ok: false, code: 'start-failed' }))
      child.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.length
        if (bytes > BROWSER_OPERATOR_LIMITS.outputBytes) finish({ ok: false, code: 'bad-answer' })
      })
      lines.on('line', line => {
        if (settled || !line.trim()) return
        if (Buffer.byteLength(line) > BROWSER_OPERATOR_LIMITS.lineBytes) { finish({ ok: false, code: 'bad-answer' }); return }
        let message: unknown
        try { message = JSON.parse(line) } catch { finish({ ok: false, code: 'bad-answer' }); return }
        const stop = readOperatorMessage(message, state, expected)
        if (stop) finish({ ok: false, code: stop })
      })
      // Drained, never recorded: it may carry the material.
      child.stderr.resume()
      child.on('close', () => {
        if (settled) return
        if (!state.init) finish({ ok: false, code: 'start-failed' })
        else if (state.text === undefined) finish({ ok: false, code: 'bad-answer' })
        else finish({ ok: true, text: state.text })
      })
      child.stdin.end(operatorInput(job.material, job.image))
    })
  } finally {
    await removeFolder(cwd)
    await removeFolder(tmp)
  }
}
