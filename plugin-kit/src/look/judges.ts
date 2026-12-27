/**
 * The AIs that may look: the member's own Claude Code or Codex, started from the command (no hook, no agent's own
 * feature), so it is the same whichever of them made the screen. Each has no tool, no settings, no project file.
 * The model is a full name, not an alias: another model is another eye, to be tried first (exam.ts).
 */
import { accessSync, constants, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { CODEX_TEXT_OVERRIDES } from '../../../client/electron/agents/codex-overrides'
import { runAi, type AiRan } from '../run-ai'
import type { AskAi, Judge } from './judge'

/** Measured 3-15 seconds on Claude, 32 on Codex on a busy machine. */
const LONGEST_MS = 120_000

const within = (until = Infinity, longestMs = LONGEST_MS) => Math.max(1, Math.min(longestMs, until - Date.now()))

function read(ran: AiRan, answerIn: (line: Record<string, unknown>) => unknown): Record<string, unknown> {
  if (ran.late) throw new Error('時間内に答えませんでした')
  let answer: unknown
  for (const line of ran.lines) {
    try { answer = answerIn(JSON.parse(line) as Record<string, unknown>) ?? answer } catch { /* not a line of its answer */ }
  }
  if (typeof answer === 'string') try { answer = JSON.parse(answer) } catch { answer = undefined }
  if (typeof answer === 'object' && answer !== null) return answer as Record<string, unknown>
  throw new Error(ran.failed ?? 'AI の答えが読めません')
}

const claude: AskAi = async q => read(await runAi({
  command: 'claude', name: 'Claude Code', timeoutMs: within(q.until, q.longestMs),
  args: () => ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--disable-slash-commands',
    '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--json-schema', JSON.stringify(q.schema), '--model', q.model],
  input: `${JSON.stringify({ type: 'user', message: { role: 'user', content: [...(q.png ? [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: q.png.toString('base64') } }] : []), { type: 'text', text: q.text }] } })}\n`,
}), e => (e.type === 'result' && e.is_error !== true ? e.structured_output ?? e.result : undefined))

const codex: AskAi = async q => read(await runAi({
  command: 'codex', name: 'Codex', timeoutMs: within(q.until, q.longestMs),
  args: dir => {
    const [schema, picture] = [join(dir, 'schema.json'), join(dir, 'screen.png')]
    writeFileSync(schema, JSON.stringify(q.schema))
    if (q.png) writeFileSync(picture, q.png)
    return ['exec', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules', '-s', 'read-only', '--color', 'never', '--json',
      '--output-schema', schema, '-m', q.model,
      // Read-only still reads: a text on the screen could ask it to. The app's own list for an AI that only answers.
      ...CODEX_TEXT_OVERRIDES.flatMap(o => ['-c', o]),
      '-c', 'model_reasoning_effort=low', ...(q.png ? ['-i', picture] : []), '-']
  },
  input: q.text,
}), e => { const item = e.item as { type?: unknown; text?: unknown } | undefined; return e.type === 'item.completed' && item?.type === 'agent_message' ? item.text : undefined })

export const JUDGES: readonly Judge[] = [
  { id: 'claude', name: 'Claude Code', finder: 'claude-haiku-5-5', confirmer: 'claude-haiku-5-5', ask: claude },
  { id: 'codex', name: 'Codex', finder: 'gpt-6.3-astra', confirmer: 'gpt-6.3-astra', ask: codex },
]

/** Only that its command is there: started just to ask, it took over 20 seconds on a busy PC. One that does not work is found out by asking.
 * Windows: only a real program; npm's `.cmd` would put the arguments through cmd.exe, which reads them its own way. */
export const onThisPc = (judge: Judge): boolean => (process.env.PATH ?? '').split(delimiter).some(dir => {
  if (dir === '') return false
  try { accessSync(join(dir, process.platform === 'win32' ? `${judge.id}.exe` : judge.id), constants.X_OK); return true } catch { return false }
})

/** What each AI puts beside the commands it runs. */
const RUNS_THIS: Readonly<Record<string, string>> = { claude: 'CLAUDECODE', codex: 'CODEX_THREAD_ID' }
/** This command was started by that AI. */
export const runsThis = (judge: Judge, env: NodeJS.ProcessEnv = process.env): boolean => Boolean(env[RUNS_THIS[judge.id]])
/** The person's own word: an AI that is never handed a picture (`ACB_KIT_LOOK_WITHOUT=codex`). */
export const WITHOUT = 'ACB_KIT_LOOK_WITHOUT'

/**
 * Who may be handed the pictures, in order: the AI this command runs in is already used for this work, so it comes first,
 * the other only when that one does not work. Throws on a name it does not know: a slip must not hand them over after all.
 */
export function inOrder(env: NodeJS.ProcessEnv = process.env): Judge[] {
  const without = (env[WITHOUT] ?? '').split(',').map(w => w.trim().toLowerCase()).filter(Boolean)
  const unknown = without.find(w => !JUDGES.some(j => j.id === w))
  if (unknown) throw new Error(`${WITHOUT} の「${unknown}」が分かりません。${JUDGES.map(j => j.id).join(' か ')} と書いてください`)
  const here = (j: Judge) => (runsThis(j, env) ? 0 : 1)
  return JUDGES.filter(j => !without.includes(j.id)).sort((a, b) => here(a) - here(b))
}
