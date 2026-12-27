// Which of a site's choices a table's words mean (shared/browser-choice-match.ts): the operator's CLI, closed and without
// tools, asked once. Whatever fails here is no answer: the rows are then left out with what can be chosen.
import { CHOICE_MATCH_LIMITS, choiceMatchMaterial, readChoiceMatch, type ChoiceMatch } from '../../../shared/browser-choice-match'
import type { BrowserBrowseDeps } from './browse'

export function wireChoiceMatch(deps: Pick<BrowserBrowseDeps, 'aiSwitch' | 'stopped' | 'operator' | 'cliPath' | 'parentEnv'>) {
  return async (input: ChoiceMatch & { companyId: string; signal: AbortSignal }): Promise<Array<string | null> | null> => {
    const operator = deps.operator()
    const may = () => deps.aiSwitch() && !deps.stopped(input.companyId) && !input.signal.aborted
    if (!operator || !may() || input.choices.length > CHOICE_MATCH_LIMITS.choices) return null
    const parentEnv = deps.parentEnv()
    const resolved = await operator.resolve(deps.cliPath(), parentEnv)
    if (!resolved.ok || !may()) return null
    const step = await operator.step({ cli: resolved.cli, model: operator.model, signal: input.signal, timeoutMs: CHOICE_MATCH_LIMITS.ms, parentEnv, prompt: 'choice-match', material: choiceMatchMaterial(input) })
    return step.ok && may() ? readChoiceMatch(step.text, input) : null
  }
}
