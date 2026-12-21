/**
 * The step gate's one answer (plugins.md "The gate of a step's run", ai-turns.md): a run's step
 * does not allow this operation, call, route or created type, whatever the reason (another plugin,
 * another company's, stopped, undeclared…). It names nothing.
 *
 * A leaf on purpose: the record engine's create (a core step's created types), the plugin
 * operation checks, AI runs, threads and the AI-token route all give it, and the operation checks
 * themselves use the record engine, so keeping it there made an import cycle.
 */
import { refuse } from './outcome'

export const NOT_IN_STEP = { error: 'この手順では使えない操作です', code: 'NOT_IN_STEP' } as const
/**
 * The refusal. `'write'`: a record write of a step's run nobody is at — it says what to do, so the run hands the wish to
 * its person (it names no record, type or step).
 */
export const notInStep = (of?: 'write') => refuse('forbidden', of === 'write'
  ? 'この手順が自動で進む間は、この操作はできません。もう一度は試さず、したかったことを、担当の人へのお願いとしてこの相談の最後に書いてください'
  : NOT_IN_STEP.error, { code: NOT_IN_STEP.code })
