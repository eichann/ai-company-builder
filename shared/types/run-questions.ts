/** 「人に聞いて続ける」 (shared/core/run-questions.ts): what the server answers of a run's question to a colleague. */
import type { RunQuestionState } from '../core/run-questions'

/** What a claim hands to the AI that goes on with a run which waited, at every claim until the run is done. */
export interface RunContinuation {
  /** Only for the member the run was for; null for a new person of the work or a stand-in. */
  soFar: string | null
  /**
   * For whoever goes on with the work: a person read each question before it went, or before answering it. For another than
   * the member the run was for, one that names a folder they cannot see is left out.
   */
  answers: Array<{ question: string; answer: string; by: string; at: string }>
}

/** A question with the member now. */
export interface AskedQuestionView {
  id: string
  /** Whose AI asks. */
  from: string
  question: string
  /** The work it is about, only while the member reads it. */
  work: { id: string; title: string } | null
  sentAt: string
}

/** The question a work waits for, as the work's own person sees it. */
export interface WaitingQuestionView {
  id: string
  to: string
  state: Exclude<RunQuestionState, 'answered'>
  /** ［聞く］ would send it now; false: only ［自分で答える］ and ［取り下げる］ are left (the latter alone when `question` is null). */
  canSend: boolean
  /** null: it cannot be shown to this member (the screen says no more than that): only ［取り下げる］ is left, and the AI goes on. */
  question: string | null
  soFar: string | null
  createdAt: string
  sentAt: string | null
}
