/**
 * A business plugin's step started by `when:` as a scheduled job (design memo 「きっかけで動く手順」 §0 / §13-7): the server makes
 * one schema-7 job per such step of an installed plugin, and the clock, the occurrence made once, the responsible person's
 * consent, the PC's claim and the missed policy are the jobs' own. This is the one translation of the declaration into that
 * job's definition, so the server, the admin console and the kit read the same thing.
 *
 * Pure (server/tests/unit/core-purity.test.ts).
 */
import {
  JOB_NAME_MAX, JOB_PLUGIN_STEP_SCHEMA, JOB_STEP_CHECK_KIND, parseJobDefinition,
  type JobDefinitionResult, type JobStepProcedure,
} from './jobs'
import type { PluginStep } from './plugin-declaration'
import { STEP_RUNS_PER_DAY_DEFAULT } from './triggers'

/** How long one run of a triggered step may take (the job's `limits.minutes`). */
export const STEP_RUN_MINUTES = 30

/** The job's name: the step's label on one line, cut to a job's name length. */
function jobName(label: string): string {
  // eslint-disable-next-line no-control-regex
  const one = label.normalize('NFC').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  return [...one].slice(0, JOB_NAME_MAX).join('').trim()
}

/**
 * The job definition of a triggered step: run for `actingUser` (the step's one responsible person, design §2 / §12-1) on their
 * PC, at the step's time, with its missed policy; the step's tools, actions and creates as the run's ceiling, its procedure
 * pinned by content (`procedure`, read by the server). Read back through `parseJobDefinition`, so what it returns is what a
 * stored version would be — a step that is not a triggered `ai_turn` one, or whose words a job cannot hold, is refused there.
 */
export function triggeredStepJob(input: {
  pluginId: string
  stepName: string
  step: PluginStep
  procedure: JobStepProcedure
  actingUser: string
}): JobDefinitionResult {
  const { step } = input
  if (!step.when || !step.missed || step.start !== 'ai_turn') return { ok: false, problems: ['step.NOT_TRIGGERED'] }
  return parseJobDefinition({
    schema: JOB_PLUGIN_STEP_SCHEMA,
    name: jobName(step.label),
    actingUser: input.actingUser,
    trigger: step.when.time,
    check: { kind: JOB_STEP_CHECK_KIND },
    run: {
      kind: 'plugin_step', plugin: input.pluginId, step: input.stepName, procedure: input.procedure,
      tools: [...step.tools], actions: [...(step.actions ?? [])], creates: [...(step.creates ?? [])],
    },
    placement: 'a',
    missed: { ...step.missed },
    grant: {
      tools: [], creates: [], routes: [], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none',
      limits: { minutes: STEP_RUN_MINUTES, runsPerDay: STEP_RUNS_PER_DAY_DEFAULT },
    },
  })
}
