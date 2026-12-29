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
  type JobDefinitionResult, type JobStepProcedure, type JobStepRun, type JobTrigger,
} from './jobs'
import { isTriggeredStep, type PluginStep } from './plugin-declaration'
import { commonSiteReads } from './step-site-reads'
import { STEP_RUNS_PER_DAY_DEFAULT, type PluginStepJobWhen } from './triggers'

/**
 * The most a run of a triggered step's job may do (the C4 gate's step): the installed step narrowed by what its responsible
 * person accepted (`run`) — tools, actions, creates and 業務の関数 each the two lists' common part (`[]` stays nothing, never "any"), and
 * no connector role (no person is there to use a key). A step with no `actions` / `creates` gives none here: a timed step
 * declares both (plugin-flow-declaration.ts).
 */
export function jobStepCeiling(installed: PluginStep, run: Pick<JobStepRun, 'tools' | 'actions' | 'creates' | 'computes' | 'siteReads'>): PluginStep {
  const both = (a: readonly string[] | undefined, b: readonly string[]) => (a ?? []).filter(x => b.includes(x))
  return {
    ...installed,
    tools: both(installed.tools, run.tools),
    actions: both(installed.actions, run.actions),
    creates: both(installed.creates, run.creates),
    computes: both(installed.computes, run.computes ?? []),
    // A job writes no file.
    programs: [],
    siteReads: commonSiteReads(installed.siteReads, run.siteReads),
    connectorRoles: [],
  }
}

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
/** The job trigger a step's `when` is (a time, or since 2c a meeting's minutes about one of the plugin's types). */
export function stepWhenTrigger(when: PluginStepJobWhen): JobTrigger {
  return when.kind === 'time' ? when.time : { kind: 'step_event', event: when.event, about: when.about }
}

export function triggeredStepJob(input: {
  pluginId: string
  stepName: string
  step: PluginStep
  procedure: JobStepProcedure
  actingUser: string
}): JobDefinitionResult {
  const { step } = input
  if (!isTriggeredStep(step) || step.start !== 'ai_turn') return { ok: false, problems: ['step.NOT_TRIGGERED'] }
  return parseJobDefinition({
    schema: JOB_PLUGIN_STEP_SCHEMA,
    name: jobName(step.label),
    actingUser: input.actingUser,
    trigger: stepWhenTrigger(step.when),
    check: { kind: JOB_STEP_CHECK_KIND },
    run: {
      kind: 'plugin_step', plugin: input.pluginId, step: input.stepName, procedure: input.procedure,
      tools: [...step.tools], actions: [...(step.actions ?? [])], creates: [...(step.creates ?? [])],
      ...(step.computes?.length ? { computes: [...step.computes] } : {}),
      ...(step.siteReads?.length ? { siteReads: step.siteReads } : {}),
    },
    placement: 'a',
    missed: { ...step.missed },
    grant: {
      tools: [], creates: [], routes: [], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none',
      limits: { minutes: STEP_RUN_MINUTES, runsPerDay: STEP_RUNS_PER_DAY_DEFAULT },
    },
  })
}
