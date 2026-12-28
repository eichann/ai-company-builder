/**
 * 「裏で働くAIのモデル」: the member's one choice for the helper jobs, and the redo on the registry's `fallbackModel`
 * when this account cannot use the chosen one (recognised in model-unavailable.ts). A job is redone at most once and
 * never on the same model; the second failure is the job's own answer, told to the member like any other.
 * Redoing is safe: no helper job sends or changes anything (the reader reads, the other two only answer).
 */
import { AGENTS, claudeCliModel, helperModelChoices, type AgentId } from '../../shared/agents/registry'
import { logWarn } from '../app-log'
import type { BrowserOperatorSession, BrowserOperatorStepJob, BrowserOperatorStepResult } from './claude-browser-operator'

export type HelperJob = 'webReader' | 'secondOpinion' | 'browserOperator'

/** The CLI model of a helper job: the member's choice for an agent that offers one, else the agent's `tasks` entry. */
export function helperModelOf(id: AgentId, job: HelperJob, choice: string | undefined): string {
  const agent = AGENTS[id]
  const chosen = helperModelChoices(agent).find(m => m.id === (choice ?? agent.defaultHelperModel))
  return chosen?.cliModel ?? agent.tasks[job] ?? ''
}

/** Claude Code's model to redo a job on, or undefined when the job already ran on it. */
function claudeFallbackFor(model: string): string | undefined {
  const fallback = claudeCliModel(AGENTS['claude-code'].fallbackModel)
  return fallback === model ? undefined : fallback
}

const switched = () => logWarn('helper-ai', 'this account cannot use the chosen model, so the job is redone on the fallback')

/** A job that throws (the Web reader, a second opinion). */
export async function redoOnFallback<TJob extends { model: string }, T>(job: TJob, run: (job: TJob) => Promise<T>): Promise<T> {
  try {
    return await run(job)
  } catch (error) {
    const fallback = claudeFallbackFor(job.model)
    if (!fallback || (error as { code?: unknown } | null)?.code !== 'model-unavailable') throw error
    switched()
    return run({ ...job, model: fallback })
  }
}

/** A job whose failure is its result (one step of the browser operator). */
export async function redoStepOnFallback(
  job: BrowserOperatorStepJob, run: (job: BrowserOperatorStepJob) => Promise<BrowserOperatorStepResult>,
): Promise<BrowserOperatorStepResult> {
  const first = await run(job)
  const fallback = claudeFallbackFor(job.model)
  if (first.ok || first.code !== 'model-unavailable' || !fallback) return first
  switched()
  return run({ ...job, model: fallback })
}

/** The operator kept for a piece of work: once a model was refused, the later steps go straight to the fallback. */
export function operatorWithFallback(session: BrowserOperatorSession): BrowserOperatorSession {
  let refused: string | null = null
  return {
    step(job) {
      const usable = job.model === refused ? claudeFallbackFor(job.model)! : job.model
      return redoStepOnFallback({ ...job, model: usable }, async asked => {
        const result = await session.step(asked)
        if (!result.ok && result.code === 'model-unavailable' && claudeFallbackFor(asked.model)) refused = asked.model
        return result
      })
    },
    close: () => session.close(),
  }
}
