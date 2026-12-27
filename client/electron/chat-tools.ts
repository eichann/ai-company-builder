import { tool } from 'ai'
import { z } from 'zod'
import * as fs from 'fs/promises'
import * as path from 'path'
import { exec } from 'child_process'
import crypto from 'crypto'
import { checkWritePath, decideGitDirWrite, decideRecordEdit, decideReservedWrite, decideToolWrite, keepBeforePersonalWrite, notePersonalWrite, type WriteGuard } from './write-guard'
import { osAbilities } from './os-abilities'
import { onInputRefused, startHostProcess, stopHostProcess } from './host-process'
import { findWindowsGitBash } from './windows-git-bash'
import { agentEnv } from './agents/agent-env'
import { withoutBrokerEnv } from '../shared/broker-env'
import { categorizeTool, type GuardReason, type ToolDecision, type ToolEventTracker } from '../shared/agent-events'
import { AGENT_STOP_MESSAGES, type ToolStopCheck } from '../shared/agent-stop'
import { AllowedRoots } from './allowed-roots'
import { readVerifiedDir, withVerifiedFile, writeVerifiedFile } from './verified-files'

// Approval callback type (optional, injected from chat-server)
export type RequestApproval = (
  toolName: string,
  toolInput: Record<string, unknown>,
  toolUseId: string,
) => Promise<{ approved: boolean }>

// ============================================================================
// Path Validation
// ============================================================================

function validatePath(filePath: string, workingDirectory: string): string {
  const resolved = path.resolve(workingDirectory, filePath)
  if (!resolved.startsWith(workingDirectory + path.sep) && resolved !== workingDirectory) {
    throw new Error(`Access denied: path "${filePath}" is outside working directory`)
  }
  return resolved
}

/**
 * Where this turn's file tools may open things (Codex audit #6, 2026-12-13). The name check above
 * alone followed links: a link in the company folder to another company's copy, a former member's,
 * or ~ was read for the AI. `companyRoot`: the turn's company folder; `allowed`: the places the app
 * lets the member open now (main's AllowedRoots).
 */
export interface ToolPlaces {
  companyRoot?: string
  allowed?: { validate(inputPath: string): string }
}

/**
 * Throws unless `absolute` — where it is opened, every link resolved (an ancestor's too) — stays
 * inside the company folder (the folder itself when `base` is not inside it) and the app's places.
 * The same check as the renderer's paths (allowed-roots.ts): its refusal is LINK_ESCAPE_MESSAGE.
 * Asked right before each open. Residual: a link swapped between this check and the open.
 */
function openCheck(base: string, places: ToolPlaces = {}): (absolute: string) => void {
  const company = places.companyRoot ? path.resolve(places.companyRoot) : undefined
  const bound = new AllowedRoots()
  bound.add(company && (base === company || base.startsWith(company + path.sep)) ? company : base)
  return absolute => {
    bound.validate(absolute)
    places.allowed?.validate(absolute)
  }
}

// ============================================================================
// AI action log (shared/agent-events.ts)
// ============================================================================

/**
 * One call of an API-key tool in the action log: `decide` once the tool knows
 * (refusals are recorded at once), then `run` the work, which records how it
 * ended. Without a tracker it only runs.
 */
function logCall(events: ToolEventTracker | undefined, tool: string, input: Record<string, unknown>, cwd?: string, toolStop?: ToolStopCheck) {
  const call = { tool, input, cwd }
  let id: string | undefined
  return {
    decide(decision: ToolDecision, guardReason?: GuardReason) { id = events?.decide(id, call, decision, guardReason) },
    /** The emergency stop (agent-stop.md): a stopped kind is refused and recorded as `stopped`. */
    refuseIfStopped() {
      const kind = toolStop?.(categorizeTool(tool))
      if (!kind) return
      id = events?.decide(id, call, 'stopped')
      throw new Error(AGENT_STOP_MESSAGES.toolRefused(kind === 'all' ? null : kind))
    },
    async run<T>(work: () => Promise<T>, failed?: (value: T) => boolean): Promise<T> {
      if (!id) id = events?.decide(undefined, call, 'auto-allowed')
      try {
        const value = await work()
        if (id) events?.finish(id, failed?.(value) ? 'error' : 'ok')
        return value
      } catch (error) {
        if (id) events?.finish(id, 'error')
        throw error
      }
    },
  }
}

// ============================================================================
// Output Truncation
// ============================================================================

/**
 * The first `maxBytes` of a file as text, without reading the rest: a
 * multi-GB file (a video, a dump) was read whole into memory before being cut.
 * Only a regular file (a folder or device answers with an error).
 */
export async function readFileHead(absPath: string, maxBytes: number): Promise<string> {
  // Opened bound to its real location (verified-files.ts): no link swapped in, no hard link.
  return withVerifiedFile(absPath, async (handle, stat) => {
    const buf = Buffer.alloc(Math.min(stat.size, maxBytes + 1))
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0)
    const text = buf.subarray(0, Math.min(bytesRead, maxBytes)).toString('utf-8')
    return bytesRead > maxBytes || stat.size > maxBytes ? `${text}\n... (truncated)` : text
  })
}

function truncate(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf-8') <= maxBytes) return text
  const buf = Buffer.from(text, 'utf-8')
  const truncated = buf.subarray(0, maxBytes).toString('utf-8')
  return truncated + '\n... (truncated)'
}

// ============================================================================
// Tool Factory
// ============================================================================

const readFileSchema = z.object({
  path: z.string().describe('File path relative to working directory'),
})

const writeFileSchema = z.object({
  path: z.string().describe('File path relative to working directory'),
  content: z.string().describe('Content to write'),
})

const listDirectorySchema = z.object({
  path: z
    .string()
    .default('.')
    .describe('Directory path relative to working directory (default: ".")'),
})

/** The commands here are written for sh, and the guards read them as sh's: where there is none, none is run. */
export const NO_COMMANDS_HERE = 'この PC に Git for Windows が入っていないため、コマンドを実行できません（ファイルの読み書きはできます）。管理者に相談して入れてもらい、アプリを開き直してください。別の方法を試さず、このことをユーザーに伝えてください。'

/** What runs a command: the system's own sh, Git for Windows' bash by its full path, or nothing. */
const commandShell = (): string | null => (osAbilities().commandsRunInShAlone ? 'sh' : findWindowsGitBash(process.env))

const COMMAND_TIMEOUT_MS = 30_000
const COMMAND_MAX_OUTPUT = 1024 * 1024 // 1 MB
type CommandEnd = (error: { code?: number | string | null } | null, stdout: string, stderr: string) => void

/**
 * `exec` for Git for Windows' bash. Not `exec` itself: past a limit it waits for whatever still holds the output, and what
 * bash started may go on after bash is ended. Here the answer comes once bash itself has ended.
 */
export function runInGitBash(bash: string, command: string, cwd: string, env: NodeJS.ProcessEnv, ended: CommandEnd, limitMs = COMMAND_TIMEOUT_MS): void {
  // The space makes Node quote the command whatever is in it: unquoted, this bash's start would expand its `*` before bash reads it.
  const child = startHostProcess({ command: bash, args: ['-c', ` ${command}`], cwd, env })
  const said = { stdout: '', stderr: '' }
  let failed: { code: string } | null = null
  let told = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const end = (error: { code?: number | string | null } | null) => {
    if (told) return
    told = true
    clearTimeout(timer)
    child.stdout.destroy()
    child.stderr.destroy()
    ended(error, said.stdout, said.stderr)
  }
  const stop = (code: string) => {
    if (failed) return
    failed = { code }
    if (child.exitCode !== null || child.signalCode !== null) { end(failed); return }
    child.once('exit', () => end(failed))
    stopHostProcess(child)
  }
  timer = setTimeout(() => stop('timeout'), limitMs)
  for (const name of ['stdout', 'stderr'] as const) {
    child[name].setEncoding('utf8').on('data', (text: string) => {
      if (said[name].length + text.length > COMMAND_MAX_OUTPUT) stop('too much output')
      else said[name] += text
    })
  }
  // It is given no input: one that ends without reading has not failed.
  onInputRefused(child, () => {})
  child.stdin.end()
  child.once('error', error => end({ code: (error as NodeJS.ErrnoException).code }))
  child.once('close', code => end(failed ?? (code === 0 ? null : { code })))
}

const executeCommandSchema = z.object({
  command: z.string().describe('Shell command to execute'),
})

export function createFileSystemTools(workingDirectory: string, requestApproval?: RequestApproval, writeGuard?: WriteGuard, events?: ToolEventTracker, turnEnv?: Record<string, string>, toolStop?: ToolStopCheck, places?: ToolPlaces) {
  const opens = openCheck(path.resolve(workingDirectory), places)
  const shell = commandShell()
  return {
    readFile: tool({
      description:
        'Read the contents of a file at the given path (relative to the working directory).',
      inputSchema: readFileSchema,
      execute: async ({ path: filePath }) => {
        const log = logCall(events, 'readFile', { path: filePath }, undefined, toolStop)
        log.refuseIfStopped()
        return log.run(async () => {
          const absPath = validatePath(filePath, workingDirectory)
          opens(absPath)
          return readFileHead(absPath, 50_000) // 50 KB limit
        })
      },
    }),

    writeFile: tool({
      description:
        'Write content to a file at the given path (relative to the working directory). Creates parent directories if needed.',
      inputSchema: writeFileSchema,
      execute: async ({ path: filePath, content }) => {
        const log = logCall(events, 'writeFile', { path: filePath }, undefined, toolStop)
        log.refuseIfStopped()
        // Read-only folder: refuse before asking the member to approve it. Without a guard, git's own
        // folder is still refused (write-guard.ts decideGitDirWrite).
        const absolute = validatePath(filePath, workingDirectory)
        opens(absolute)
        const guarded = writeGuard ? checkWritePath(writeGuard, absolute) : decideGitDirWrite('Write', { file_path: absolute }, workingDirectory)
        if (guarded?.deny) { log.decide('guard-denied', guarded.code); throw new Error(guarded.message) }
        // Record files: state & co. only through the record tools (records.md).
        const recordEdit = decideRecordEdit(writeGuard, 'Write', { file_path: validatePath(filePath, workingDirectory), content }, workingDirectory)
        if (recordEdit.deny) { log.decide('guard-denied', recordEdit.code); throw new Error(recordEdit.message) }
        const reserved = await decideReservedWrite(writeGuard, 'Write', { file_path: validatePath(filePath, workingDirectory) }, workingDirectory)
        if (reserved.deny) { log.decide('guard-denied', reserved.code); throw new Error(reserved.message) }
        if (requestApproval) {
          const result = await requestApproval('writeFile', { path: filePath }, crypto.randomUUID())
          log.decide(result.approved ? 'member-allowed' : 'member-denied')
          if (!result.approved) throw new Error('ユーザーにより拒否されました')
          // Stopped while the member was deciding.
          log.refuseIfStopped()
        }
        // A `.personal` file (never synced): its current version kept first, or nothing is written.
        const kept = await keepBeforePersonalWrite(writeGuard, 'Write', { file_path: absolute }, workingDirectory)
        if (kept.deny) { log.decide('guard-denied', kept.code); throw new Error(kept.message) }
        return log.run(async () => {
          const absPath = validatePath(filePath, workingDirectory)
          // Again: the member's approval may have taken minutes.
          opens(absPath)
          await fs.mkdir(path.dirname(absPath), { recursive: true })
          // The folder made may have been swapped meanwhile: checked again, then a new file renamed over the name.
          opens(absPath)
          await writeVerifiedFile(absPath, content)
          notePersonalWrite(writeGuard, 'Write', { file_path: absPath }, workingDirectory)
          return `File written: ${filePath}`
        })
      },
    }),

    listDirectory: tool({
      description:
        'List files and directories at the given path (relative to the working directory). Hidden files (starting with .) are excluded.',
      inputSchema: listDirectorySchema,
      execute: async ({ path: dirPath }) => {
        const log = logCall(events, 'listDirectory', { path: dirPath }, undefined, toolStop)
        log.refuseIfStopped()
        return log.run(async () => {
          const absPath = validatePath(dirPath, workingDirectory)
          opens(absPath)
          const entries = await readVerifiedDir(absPath)
          const items = entries
            .filter((e) => !e.name.startsWith('.'))
            .map((e) => ({
              name: e.name,
              type: e.isDirectory() ? 'directory' : 'file',
            }))
          return JSON.stringify(items, null, 2)
        })
      },
    }),

    executeCommand: tool({
      // Said before a call too: a refused one takes one of the turn's steps.
      description: shell
        ? 'Execute a shell command in the working directory. Use for build, test, or inspection tasks. Dangerous commands are blocked.'
        : `Not available on this PC: do not call it. ${NO_COMMANDS_HERE}`,
      inputSchema: executeCommandSchema,
      execute: async ({ command }) => {
        const log = logCall(events, 'executeCommand', { command }, undefined, toolStop)
        log.refuseIfStopped()
        if (!shell) { log.decide('guard-denied'); throw new Error(NO_COMMANDS_HERE) }
        let guarded = decideToolWrite(writeGuard, 'Bash', { command }, workingDirectory)
        if (!guarded.deny) guarded = await decideReservedWrite(writeGuard, 'Bash', { command }, workingDirectory)
        if (guarded.deny) { log.decide('guard-denied', guarded.code); throw new Error(guarded.message) }
        if (requestApproval) {
          const result = await requestApproval('executeCommand', { command }, crypto.randomUUID())
          log.decide(result.approved ? 'member-allowed' : 'member-denied')
          if (!result.approved) throw new Error('ユーザーにより拒否されました')
          log.refuseIfStopped()
        }

        // Block dangerous command patterns
        const DANGEROUS_PATTERNS = [
          // Destructive file operations
          /\brm\s+(-[a-zA-Z]*f[a-zA-Z]*\s+|.*--force)/,  // rm with -f or --force
          /\brm\s+(-[a-zA-Z]*r[a-zA-Z]*\s+)/,             // rm with -r (recursive)
          /\bmkfs\b/,                                       // format filesystem
          /\bdd\s+if=/,                                     // disk dump
          /\b(chmod|chown)\s+(-R\s+)?[0-7]*\s+\//,         // chmod/chown on root paths
          // Fork bombs and resource exhaustion
          /:\(\)\s*\{/,                                     // bash fork bomb
          /\bfork\s*bomb\b/i,
          /while\s+true.*do/,                               // infinite loops
          // System destruction
          /\b(shutdown|reboot|halt|poweroff)\b/,
          /\binit\s+[06]\b/,
          /\bsystemctl\s+(stop|disable|mask)\b/,
          // Dangerous writes
          />\s*\/dev\/sd/,                                  // write to block devices
          />\s*\/etc\//,                                    // overwrite system config
          /\bcurl\b.*\|\s*(ba)?sh\b/,                      // pipe curl to shell
          /\bwget\b.*\|\s*(ba)?sh\b/,
          // Credential/key theft
          /\bcat\b.*\.(ssh|gnupg|aws|kube)/,               // read sensitive dirs
          /\bcp\b.*\.ssh\//,
          // Network exfiltration
          /\bnc\s+-[a-zA-Z]*l/,                            // netcat listen
          /\bsudo\b/,                                       // privilege escalation
          // Escape working directory via subshell
          /\bcd\s+\.\.\//,                                  // cd ../
          /\bcd\s+\//,                                      // cd to absolute path outside workdir
        ]

        const commandLower = command.toLowerCase()
        for (const pattern of DANGEROUS_PATTERNS) {
          if (pattern.test(commandLower)) {
            log.decide('guard-denied', 'dangerous-command')
            throw new Error(`Blocked: command matches dangerous pattern`)
          }
        }

        // A command that changes a `.personal` file (never synced): its current version kept first, or nothing runs.
        const kept = await keepBeforePersonalWrite(writeGuard, 'Bash', { command }, workingDirectory)
        if (kept.deny) { log.decide('guard-denied', kept.code); throw new Error(kept.message) }
        let exitedWithError = false
        return log.run(() => new Promise<string>((resolve) => {
          const env = agentEnv({ ...withoutBrokerEnv(process.env), ...turnEnv, FORCE_COLOR: '0' })
          const ended: CommandEnd = (error, stdout, stderr) => {
            const out = truncate(stdout, 10_000) // 10 KB
            const err = truncate(stderr, 5_000) // 5 KB

            if (error) {
              exitedWithError = true
              resolve(
                `Exit code: ${error.code ?? 1}\n` +
                  (out ? `stdout:\n${out}\n` : '') +
                  (err ? `stderr:\n${err}` : ''),
              )
            } else {
              notePersonalWrite(writeGuard, 'Bash', { command }, workingDirectory)
              resolve(out || '(no output)')
            }
          }
          if (shell === 'sh') exec(command, { cwd: workingDirectory, timeout: COMMAND_TIMEOUT_MS, maxBuffer: COMMAND_MAX_OUTPUT, env }, ended)
          else runInGitBash(shell, command, workingDirectory, env, ended)
        }), () => exitedWithError)
      },
    }),
  }
}
