/**
 * The record a run works on, whatever started it. Who may see what a run makes, what it holds up and how far it goes on
 * follow from that record, so they ask here and never tell a run by its kind: a kind left out would loosen them silently.
 */
import type { AiRunSubjectKind } from '../../shared/core/ai-runs'
import type { StepArrivalRepository } from '../ports/step-arrivals'

type Kept = { readonly stepArrivals: Pick<StepArrivalRepository, 'byId'> }

/** Every kind says it: a new one does not compile until it does. null: it is about no record of its own. */
const RECORD_OF: { readonly [K in AiRunSubjectKind]: (kept: Kept, id: string) => string | null } = {
  record: (_, id) => id,
  'step-arrival': (kept, id) => kept.stepArrivals.byId(id)?.recordId ?? null,
  occurrence: () => null,
  'outside-work': () => null,
  work: () => null,
}

export function recordOfRun(kept: Kept, run: { subject: { kind: AiRunSubjectKind; id: string } }): string | null {
  // A kind only a newer build knows (this one put back over its rows): about no record here.
  return RECORD_OF[run.subject.kind]?.(kept, run.subject.id) ?? null
}
