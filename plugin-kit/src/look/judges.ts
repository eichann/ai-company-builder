/**
 * The AIs that may look: the member's own Claude Code or Codex, started from the command (no hook, no agent's own
 * feature), so it is the same whichever of them made the screen. Each has no tool, no settings, no project file.
 * The model is a full name, not an alias: another model is another eye, to be tried first (exam.ts).
 */
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CODEX_TEXT_OVERRIDES } from '../../../client/electron/agents/codex-overrides'
import { runAi, type AiRan } from '../run-ai'
import type { AskAi, Judge } from './judge'

/** Measured 3-15 seconds on Claude, 32 on Codex on a busy machine. */
const LONGEST_MS = 120_000

function read(ran: AiRan, answerIn: (line: Record<string, unknown>) => unknown): Record<string, unknown> {
  if (ran.late) throw new Error(`AI が ${LONGEST_MS / 60_000} 分で答えませんでした`)
  let answer: unknown
  for (const line of ran.lines) {
    try { answer = answerIn(JSON.parse(line) as Record<string, unknown>) ?? answer } catch { /* not a line of its answer */ }
  }
  if (typeof answer === 'string') try { answer = JSON.parse(answer) } catch { answer = undefined }
  if (typeof answer === 'object' && answer !== null) return answer as Record<string, unknown>
  throw new Error(ran.failed ?? 'AI の答えが読めません')
}

const claude: AskAi = async q => read(await runAi({
  command: 'claude', name: 'Claude Code', timeoutMs: LONGEST_MS,
  args: () => ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--disable-slash-commands',
    '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--json-schema', JSON.stringify(q.schema), '--model', q.model],
  input: `${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: q.png.toString('base64') } }, { type: 'text', text: q.text }] } })}\n`,
}), e => (e.type === 'result' && e.is_error !== true ? e.structured_output ?? e.result : undefined))

const codex: AskAi = async q => read(await runAi({
  command: 'codex', name: 'Codex', timeoutMs: LONGEST_MS,
  args: dir => {
    const [schema, picture] = [join(dir, 'schema.json'), join(dir, 'screen.png')]
    writeFileSync(schema, JSON.stringify(q.schema))
    writeFileSync(picture, q.png)
    return ['exec', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules', '-s', 'read-only', '--color', 'never', '--json',
      '--output-schema', schema, '-m', q.model,
      // Read-only still reads: a text on the screen could ask it to. The app's own list for an AI that only answers.
      ...CODEX_TEXT_OVERRIDES.flatMap(o => ['-c', o]),
      '-c', 'model_reasoning_effort=low', '-i', picture, '-']
  },
  input: q.text,
}), e => { const item = e.item as { type?: unknown; text?: unknown } | undefined; return e.type === 'item.completed' && item?.type === 'agent_message' ? item.text : undefined })

export const JUDGES: readonly Judge[] = [
  { id: 'claude', name: 'Claude Code', finder: 'claude-haiku-5-5', confirmer: 'claude-haiku-5-5', ask: claude },
  { id: 'codex', name: 'Codex', finder: 'gpt-6.3-astra', confirmer: 'gpt-6.3-astra', ask: codex },
]

export const onThisPc = (judge: Judge): boolean => spawnSync(judge.id, ['--version'], { stdio: 'ignore', timeout: 20_000 }).status === 0
