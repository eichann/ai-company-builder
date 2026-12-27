/** 「人に聞いて続ける」 (shared/core/run-questions.ts): what the server answers of a run's question to a colleague. */
import type { RunAsked, RunQuestionState } from '../core/run-questions'

/** What a claim hands to the AI that goes on with a run which waited, at every claim until the run is done. */
export interface RunContinuation {
  /** Only for the member the run was for; null for a new person of the work or a stand-in. */
  soFar: string | null
  /**
   * For whoever goes on with the work: a person read each question before it went, or before answering it. For another than
   * the member the run was for, one that names a folder they cannot see is left out (`withheld`).
   */
  answers: Array<{
    question: string
    answer: string
    /** Who put the answer in. */
    by: string
    /** Their name; null: no account any more. */
    byName: string | null
    /** Whom they say they heard it from; null: nobody named. */
    heardFrom: RunAsked
    /** The name of whom they heard it from. */
    heardFromName: string | null
    at: string
  }>
  /** Questions given up on: no answer comes to them. For another than the member who asked, only those shown to them anyway. */
  unanswered: string[]
  /** How many answers came that whoever goes on is not shown: the AI is told so, never left to think there was none. */
  withheld: number
}

export const RUN_QUESTION_REMINDER_STATES = ['offered', 'on', 'none', 'unanswered'] as const
export type RunQuestionReminders = typeof RUN_QUESTION_REMINDER_STATES[number]

/** A question with the member now. */
export interface AskedQuestionView {
  id: string
  /** Whose AI asks. */
  from: string
  /** Their name; null: no account any more. */
  fromName: string | null
  question: string
  /** The work it is about, only while the member reads it. */
  work: { id: string; title: string } | null
  sentAt: string
}

/** The question a work waits for, as the work's own person sees it. */
export interface WaitingQuestionView {
  id: string
  /** The work. */
  recordId: string
  workTitle: string
  /** null: for its person to find out — or, with `question` null, a name withheld with it. */
  to: RunAsked
  /** The name of whom it asks, a member's or someone outside's; null: nobody named, or not known any more. */
  toName: string | null
  state: Exclude<RunQuestionState, 'answered'>
  /** ［聞く］ would send it now; false: only ［自分で答える］ and ［取り下げる］ are left (the latter alone when `question` is null). */
  canSend: boolean
  /** Its person may pass the text on as it is when they ask by themselves; false: they say it in their own words. */
  canCopy: boolean
  /** null: it cannot be shown to this member (the screen says no more than that): only ［取り下げる］ is left, and the AI goes on. */
  question: string | null
  /** The members its person cannot ask next: asked already, and those the work is with. Absent: this server asks no other. */
  notTo?: string[]
  /** Taken back by this member, the work is the AI's again (it stopped for another); false or absent: it stays stopped with them. */
  aiGoesOn?: boolean
  soFar: string | null
  createdAt: string
  sentAt: string | null
  /**
   * ACB's own reminders to the one asked. `offered`: sent from a card that says so, it is reminded of; `on`: it is; `none`: it
   * is not (stopped, or sent without); `unanswered`: all were told and no answer came, so its person looks at it again.
   * Absent: a server that reminds nobody.
   */
  reminders?: RunQuestionReminders
}

/**
 * `GET /run-questions`, and `questions` of 「決めること」 (`DECIDE_QUESTIONS_QUERY`): what others' AIs ask the member, and
 * what the member's own works wait for.
 */
export interface MemberQuestions {
  asked: AskedQuestionView[]
  waiting: WaitingQuestionView[]
}
