/**
 * 「人に聞いて続ける」 (owner decision 2026-12-26): in the middle of a business plugin's step the AI meets something the
 * step does not say, asks one colleague one thing, ends its run, and the same work goes on once when the answer is
 * there. No plugin declares anything for it. The rules here are the server's (services/run-questions.ts) and the words
 * the app shows; the wait itself knows nothing of questions (services/run-waits.ts).
 *
 * A question only asks for a fact: it has no due date, no assignee, no approval — such a field is refused, not ignored.
 *
 * Pure (shared/core).
 */
import { PLUGIN_RUN_STEP_SEPARATOR } from './plugin-run-step-name'

export const RUN_QUESTION_MAX = 300
export const RUN_ANSWER_MAX = 1000
/** 「ここまでに済ませたこと」: for whoever goes on with the work and their AI, never for the one who is asked. */
export const RUN_SO_FAR_MAX = 2000
/** Questions of one run: past this the AI hands the work to its person as before. */
export const RUN_QUESTIONS_PER_RUN = 3
/** The run's failure code while it waits for an answer: a run waiting with another code waits for something else. */
export const WAITING_ANSWER_CODE = 'WAITING_ANSWER'

/**
 * The first app version that shows a question and takes its answer. null: none yet, so no question is ever sent; set
 * by the change that brings the card.
 */
export const RUN_QUESTIONS_APP_VERSION: string | null = null

/** A wait of a run: it ends once, by something to go on with (`resolved`) or without (`cancelled`). */
export const RUN_WAIT_STATES = ['waiting', 'resolved', 'cancelled'] as const
export type RunWaitState = typeof RUN_WAIT_STATES[number]

/**
 * proposed: its person has not pressed ［聞く］; open: with the one asked; answered; unknown (「分からない」) and
 * not_mine (「担当が違う」): back with the work's person, the wait still on. Taken back is not a state of its own: it
 * is its wait `cancelled`.
 */
export const RUN_QUESTION_STATES = ['proposed', 'open', 'answered', 'unknown', 'not_mine'] as const
export type RunQuestionState = typeof RUN_QUESTION_STATES[number]

/** From which states a question may become another (the database's trigger is made from it too). */
export const RUN_QUESTION_MOVES: Readonly<Record<RunQuestionState, readonly RunQuestionState[]>> = {
  proposed: ['open', 'answered'],
  open: ['answered', 'unknown', 'not_mine'],
  unknown: ['answered'],
  not_mine: ['answered'],
  answered: [],
}

/** Whether a run may ask at all: a business plugin's step on a record's turn, never a correction, a core step, a job or another work. */
export function runMayAsk(run: { subject: { kind: string }; step: string; revises?: string | null }): boolean {
  return run.subject.kind === 'record' && run.step.includes(PLUGIN_RUN_STEP_SEPARATOR) && !run.revises
}

/**
 * Who goes on with a run that waited: the member it waited for while the work is still theirs, else whoever it is
 * assigned to now. Never merely 「次にやる人」 beside them: the one who answered may be that.
 */
export function goesOnWith(waitedFor: string, fields: { assignee?: unknown; next_actor?: unknown }): string | null {
  if (fields.assignee === waitedFor || fields.next_actor === waitedFor) return waitedFor
  const id = fields.assignee ?? fields.next_actor
  return typeof id === 'string' ? id : null
}

export interface RunQuestionAsk {
  to: string
  question: string
  soFar: string | null
  /** The app says nothing was read outside this server (`onlyHere`); absent from it, false. */
  onlyHere: boolean
}

// Line breaks and tabs are writing; other control characters are not.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ // eslint-disable-line no-control-regex

/** A person's or the AI's own words: trimmed, not empty, at most `max` characters; else null. */
export function plainWords(v: unknown, max: number): string | null {
  const text = typeof v === 'string' ? v.trim() : ''
  return text !== '' && text.length <= max && !CONTROL.test(text) ? text : null
}
