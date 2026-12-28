/**
 * 「裏で働くAIのモデル」 for Claude's helper jobs: the member's one choice as the CLI's exact model,
 * and the registry's fallback when this account cannot use it. The retry uses the failure recognised in
 * model-unavailable.ts; it never repeats the same model, and never retries more than once for a job.
 */
import { AGENTS, claudeCliModel, normalizeClaudeHelperModel } from '../../shared/agents/registry'

export interface HelperModels {
  readonly selected: string
  /** Absent when the selected model already is the fallback. */
  readonly fallback?: string
}

/** The helper setting's key → the exact CLI model, with the registry fallback beside it. */
export function claudeHelperModels(choice: unknown): HelperModels {
  const key = normalizeClaudeHelperModel(choice)
  const fallbackKey = AGENTS['claude-code'].fallbackModel
  return {
    selected: claudeCliModel(key),
    ...(fallbackKey && fallbackKey !== key ? { fallback: claudeCliModel(fallbackKey) } : {}),
  }
}

/** A throwing helper job: once on the selected model, once again on the fallback only for that one failure. */
export async function retryUnavailableModel<T>(
  models: HelperModels,
  run: (model: string) => Promise<T>,
  unavailable: (error: unknown) => boolean,
): Promise<T> {
  try {
    return await run(models.selected)
  } catch (error) {
    if (!models.fallback || !unavailable(error)) throw error
    return run(models.fallback)
  }
}

/** A helper job whose failure is its result (the browser operator): same retry, at the same boundary. */
export async function retryUnavailableModelResult<TJob extends { model: string }, TResult>(
  job: TJob,
  models: HelperModels,
  run: (job: TJob) => Promise<TResult>,
  unavailable: (result: TResult) => boolean,
): Promise<TResult> {
  const first = await run({ ...job, model: models.selected } as TJob)
  if (!models.fallback || !unavailable(first)) return first
  return run({ ...job, model: models.fallback } as TJob)
}
