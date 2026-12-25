/** 「人に聞いて続ける」 (shared/core/run-questions.ts): what the server answers of a run's question to a colleague. */
import type { RunQuestionState } from '../core/run-questions'

/** What a claim hands to the AI that goes on with a run which waited, at every claim until the run is done. */
export type RunContinuation =
  | { soFar: string | null; answers: Array<{ question: string; answer: string; by: string; at: string }> }
  /** Its questions rest on something this member cannot read (or nobody can say they can): said, never shown. */
  | { withheld: true }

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
  /** ［聞く］ would send it now; false: only ［自分で答える］ and ［取り下げる］ are left. */
  canSend: boolean
  /** null: it rests on something this member cannot read. */
  question: string | null
  soFar: string | null
  createdAt: string
  sentAt: string | null
}
