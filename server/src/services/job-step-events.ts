/**
 * A business plugin's step started by an event (schema 7 `step_event`, design memo 「when 2b」 §14 / §15): today one event,
 * `minutes_read` — a meeting's minutes read for the first time — about the one open record of the step's type (`about`) the
 * meeting is linked to. The scan that makes its occurrences is job-events.ts `scanStepEventJob`; this file holds the rules it
 * and every later reader (the list, the claim, each call, the renew, the finish, the clock) share, so they say one thing:
 *
 * - **Whose record** (`aboutRecordOf`): the meeting's own links to live records of type `about` that are not in a final state —
 *   counted as they are, never as someone sees them (§8-2). Exactly one, or nothing runs (`STEP_ABOUT_UNCLEAR` at the scan).
 * - **Who sees an occurrence** (`stepEventShown`): someone who reads the meeting and that record now. Being one of the meeting's
 *   people is not asked (unlike the set watch's).
 * - **Whether it may still act** (`stepEventCondition`): the responsible person still sees it, and the meeting is still linked
 *   to exactly that record and no other (§15-1: also when another one was added).
 */
import { isStepEventTrigger, JOB_PLUGIN_STEP_SCHEMA, JOB_STEP_EVENT_LOCK, JOB_STEP_SITE_LOCK, type JobDefinition, type JobOutcomeCode, type JobStepEventTrigger } from '../../shared/core/jobs'
import { MEETING_TYPE } from '../../shared/core/minutes'
import type { CompanyData } from '../ports/company-data'
import type { JobOccurrenceRow } from '../ports/jobs'
import type { Member } from './access'
import { finalStatesOf, readable } from './job-set-watch'

export type StepEventDefinition = JobDefinition & { trigger: JobStepEventTrigger }

/** A business plugin's step started by an event (schema 7 with a `step_event` trigger). */
export function isStepEventDefinition(d: JobDefinition | null | undefined): d is StepEventDefinition {
  return !!d && d.schema === JOB_PLUGIN_STEP_SCHEMA && d.run.kind === 'plugin_step' && isStepEventTrigger(d.trigger)
}

/** The locks an app must name, every one, to be listed or handed this step's turn (`JOB_STEP_EVENT_LOCK`, `JOB_STEP_SITE_LOCK`). */
export function stepAppLocks(definition: JobDefinition): string[] {
  return [
    ...(isStepEventDefinition(definition) ? [JOB_STEP_EVENT_LOCK] : []),
    ...(definition.run.kind === 'plugin_step' && definition.run.siteReads ? [JOB_STEP_SITE_LOCK] : []),
  ]
}

/**
 * The one open record of type `about` the meeting is linked to now, by the meeting's own links: a live record of that type
 * whose state is not one of the type's final states. null when there is none or more than one (whose it is is unclear).
 */
export function aboutRecordOf(handle: CompanyData, meetingId: string, about: string): string | null {
  const open = openAboutRecordsOf(handle, meetingId, about)
  return open.length === 1 ? open[0] : null
}

/** Every live, open record of type `about` the meeting links to, whoever reads them (the scan asks whether all are readable). */
export function openAboutRecordsOf(handle: CompanyData, meetingId: string, about: string): string[] {
  const targets = [...new Set(handle.records.linksFrom([meetingId]).map(l => l.targetId).filter((id): id is string => !!id && id !== meetingId))]
  if (targets.length === 0) return []
  const final = finalStatesOf(handle, about)
  const live = handle.records.byIds(targets).filter(r => r.type === about && r.removedAt === null).map(r => r.id)
  const states = new Map(handle.records.states(live).map(s => [s.recordId, s.state]))
  return live.filter(id => !final.has(states.get(id) ?? ''))
}

/** Whether `member` sees a step event's occurrence: they read its meeting and its record now. */
export function stepEventShown(handle: CompanyData, member: Member, recordId: string, meetingId: string): boolean {
  const meeting = readable(handle, member, meetingId)
  return meeting !== null && meeting.type === MEETING_TYPE && readable(handle, member, recordId) !== null
}

/**
 * Why a step event's occurrence may not act now (the record-side part; the job's own — paused, stopped, accepted… — is the
 * caller's), or null: the responsible person still reads its meeting and record, and the meeting is still linked to exactly
 * that record (a record closed, unlinked, or another one linked since: it stops).
 */
export function stepEventCondition(handle: CompanyData, definition: StepEventDefinition, responsible: Member | null,
  occ: Pick<JobOccurrenceRow, 'eventRecordId' | 'eventMeetingId'>): JobOutcomeCode | null {
  const recordId = occ.eventRecordId
  const meetingId = occ.eventMeetingId
  if (!recordId || !meetingId || !responsible || !stepEventShown(handle, responsible, recordId, meetingId)) return 'EVENT_RECORD_GONE'
  if (aboutRecordOf(handle, meetingId, definition.trigger.about) !== recordId) return 'EVENT_RECORD_GONE'
  return null
}
