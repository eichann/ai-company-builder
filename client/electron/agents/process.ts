import { logError, logInfo, logWarn } from '../app-log'
import { startHostProcess } from '../host-process'
import { agentEnv } from './agent-env'

interface SpawnInput {
  command: string
  args: string[]
  cwd?: string
  env?: Record<string, string | undefined>
  signal?: AbortSignal
  /** Never log the child's stderr (it is still read, so the child cannot block on a full pipe). */
  quiet?: boolean
}

function logOrDrain(child: ReturnType<typeof startHostProcess>, quiet: boolean | undefined) {
  if (quiet) {
    child.on('error', () => {})
    child.stderr?.resume()
    return
  }
  child.on('error', (err) => logError('agent-process', 'child process error', err))
  // The child's stderr can carry the prompt, a file's text or a sign-in's output: only its size is logged.
  child.stderr?.on('data', (data: Buffer) => logWarn('agent-process', 'child wrote to stderr', { bytes: data.length }))
}

// The consultation's AI starts here (Claude Code via the SDK's spawnClaudeCodeProcess, Codex app-server, hand-off
// writers, the sign-in), so this is where its environment is cut down to the allowlist (agent-env.ts) — after the SDK
// and the provider have merged in process.env. How a program starts on each system is host-process.ts.
export function spawnAgentProcess(input: SpawnInput) {
  if (process.platform === 'win32' && !input.quiet) logInfo('agent-process', 'spawning (win32)', { args: input.args.length })
  const child = startHostProcess({
    command: input.command, args: input.args, cwd: input.cwd, env: agentEnv(input.env ?? process.env), signal: input.signal, batchThroughShell: true,
  })
  logOrDrain(child, input.quiet)
  return child
}
