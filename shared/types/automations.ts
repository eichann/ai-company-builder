/**
 * API shape of 「自動の仕事」 with each one's 準備の答え (`GET /automations`, design memo 12-23 §4, PR 4): the same answer the
 * admin console, the app's inbox, the consulting AI and the kit read (shared/core/automation-readiness.ts).
 */
import type { AutomationReadinessCondition } from '../core/automation-readiness'
import type { JobOccurrenceState } from '../core/jobs'
import type { Readiness } from '../core/readiness'

export type { AutomationReadinessCondition }

export interface AutomationView {
  /** The job's id, or `step:<pluginId>:<step>` for a business plugin step nobody has been chosen to run yet. */
  id: string
  jobId: string | null
  /** The job's name as `GET /jobs` gives it to this viewer (the neutral name when they cannot read every place it names). */
  name: string
  /** A business plugin's step: the plugin's display name and the step. Absent from a job whose name is hidden from the viewer. */
  origin: { pluginId: string; pluginLabel: string; step: string } | null
  readiness: Readiness<AutomationReadinessCondition>
  /** The approved version's next slot (company time `YYYY-MM-DDTHH:MM`), as `JobView.nextSlot`. */
  nextSlot: string | null
  /** The newest occurrence this viewer may see: its slot and state, as `JobView.lastOccurrence`. */
  last: { slot: string; state: JobOccurrenceState } | null
}

export interface AutomationList {
  checkedAt: string
  automations: AutomationView[]
}
