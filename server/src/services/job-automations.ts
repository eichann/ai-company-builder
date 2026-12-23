/**
 * 「自動の仕事」 with each one's 準備の答え (`GET /automations`, design memo 12-23 §4, PR 4), built from what the jobs service
 * already answers this viewer (`GET /jobs`' views: names, states and occurrences filtered for them) and the business plugins'
 * triggered steps (services/plugins/plugin-step-jobs.ts `automationSteps`). The rule and its words are shared/core's
 * (`automationReadiness`); nothing here decides more than which facts go in.
 *
 * Who sees what: an owner / admin every live job and every triggered step, including steps nobody runs yet; anyone else the
 * jobs that name them (the list `GET /jobs` gives them) and no step without a job. A step's plugin label goes only with a job
 * whose name the viewer may read (never attached to a hidden one).
 */
import { automationReadiness } from '../../shared/core/automation-readiness'
import type { AutomationList, AutomationView } from '../../shared/types/automations'
import type { JobView } from '../../shared/types/jobs'

/** One triggered step of an installed business plugin (the plugins' answer, read only). */
export interface AutomationStepFact {
  pluginId: string
  pluginLabel: string
  step: string
  label: string
  /** Its live job, or null: nobody chosen to run it yet. */
  jobId: string | null
  /** Whether the step's gate lets its job run now. */
  runs: boolean
}

export function automationList(input: {
  viewer: { userId: string; isAdmin: boolean }
  /** The viewer's jobs as `GET /jobs` answers them, with whether the viewer may lift a pause (jobs.ts `mayResume`). */
  views: ReadonlyArray<JobView & { mayResume: boolean; pausedBy: string | null; aiStopped: boolean }>
  allJobsStopped: boolean
  steps: readonly AutomationStepFact[]
  /** The display name of a member of the company, or null. */
  nameOf: (userId: string) => string | null
  /** The name a job gets when the viewer cannot read every place it names. */
  hiddenName: string
  checkedAt: string
}): AutomationList {
  const { viewer, checkedAt } = input
  const stepOf = new Map(input.steps.filter(s => s.jobId !== null).map(s => [s.jobId as string, s]))
  const out: AutomationView[] = []
  for (const v of input.views) {
    const step = stepOf.get(v.id) ?? null
    const responsible = v.approved?.responsibleUserId ?? v.actingUserId
    const readiness = automationReadiness({
      viewerIsAdmin: viewer.isAdmin,
      viewerIsResponsible: responsible === viewer.userId,
      viewerMayResume: v.mayResume,
      pausedByViewer: v.pausedBy === viewer.userId,
      pauserName: v.pausedBy ? input.nameOf(v.pausedBy) : null,
      responsibleName: input.nameOf(responsible),
      noResponsible: false,
      stepRuns: step ? step.runs : null,
      paused: v.state === 'paused',
      pausedReason: v.pausedReason,
      allJobsStopped: input.allJobsStopped,
      aiStopped: v.aiStopped,
      approved: v.approvedVersion !== null,
      accepted: v.accepted,
      chainStopped: v.chainStopped?.why ?? null,
    }, checkedAt)
    out.push({
      id: v.id, jobId: v.id, name: v.name,
      origin: step && v.name !== input.hiddenName ? { pluginId: step.pluginId, pluginLabel: step.pluginLabel, step: step.step } : null,
      readiness,
      nextSlot: v.nextSlot ?? null,
      last: v.lastOccurrence ? { slot: v.lastOccurrence.dueSlot, state: v.lastOccurrence.state } : null,
    })
  }
  // Steps nobody runs yet: an owner / admin's to choose (the business screen's 「手順」); nobody else's to see.
  if (viewer.isAdmin) {
    for (const s of input.steps) {
      if (s.jobId !== null) continue
      out.push({
        id: `step:${s.pluginId}:${s.step}`, jobId: null, name: s.label,
        origin: { pluginId: s.pluginId, pluginLabel: s.pluginLabel, step: s.step },
        readiness: automationReadiness({
          viewerIsAdmin: true, viewerIsResponsible: false, viewerMayResume: true, pausedByViewer: false, pauserName: null, responsibleName: null, noResponsible: true, stepRuns: s.runs,
          paused: false, pausedReason: null, allJobsStopped: input.allJobsStopped, aiStopped: false, approved: false, accepted: false, chainStopped: null,
        }, checkedAt),
        nextSlot: null, last: null,
      })
    }
  }
  return { checkedAt, automations: out }
}
