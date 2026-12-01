// An outside work run on its responsible member's PC (server .claude/rules/outside-works.md "The responsible member's PC"):
// an event of the connector started it on the server; this app claims it (`POST /outside-work-claims`), its AI reads the
// work's one thread and leaves one draft through the work's own routes, and nothing else. The server lists, keeps the run
// and checks every call. What the renderer needs is here (ids, the queue's candidate); main's part is outside-work-runs.ts.
import { OUTSIDE_WORK_RUN_STEP } from '../../../shared/core/ai-runs'
import type { AiTurnCandidate } from './types'

export { OUTSIDE_WORK_RUN_STEP }

/** The runner's candidate id of a work: never a record's (no `-`-less prefix of a type) nor an occurrence's (`occ.`). */
const CANDIDATE_PREFIX = 'ow:'
export const WORK_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

/** The work's two tools: read its thread, leave its one draft (each reaches only the work the run holds). */
export const OUTSIDE_WORK_READ_TOOL = 'outside_work_read'
export const OUTSIDE_WORK_WRITE_TOOL = 'outside_work_write'
export const OUTSIDE_WORK_TOOLS: readonly string[] = [OUTSIDE_WORK_READ_TOOL, OUTSIDE_WORK_WRITE_TOOL]

/** One work the server says this member's PC may run now (`GET /me/outside-work-turns`). */
export interface QueuedOutsideWork {
  workId: string
  pluginId: string
  /** The kind of work's label (the business plugin's words). */
  label: string
  subject: string
}

export const isOutsideWorkCandidate = (id: string): boolean => id.startsWith(CANDIDATE_PREFIX) && WORK_ID_RE.test(id.slice(CANDIDATE_PREFIX.length))
/** The work's id of a candidate id (null: not a work's). */
export const outsideWorkIdOf = (id: string): string | null => (isOutsideWorkCandidate(id) ? id.slice(CANDIDATE_PREFIX.length) : null)

/** A work in the runner's queue: run like a job (after the records, never at their cost), its step `outside-work`. */
export function outsideWorkCandidate(t: QueuedOutsideWork): AiTurnCandidate {
  return { id: `${CANDIDATE_PREFIX}${t.workId}`, title: t.label, version: 1, state: 'open', job: true, outsideWork: true, notUrgent: true }
}

