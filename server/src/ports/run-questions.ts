/** The questions of runs to colleagues (services/run-questions.ts), each about one wait. Behind the company handle. */
import type { RunQuestionState } from '../../shared/core/run-questions'

export interface RunQuestionRow {
  id: string
  waitId: string
  askedBy: string
  askedTo: string
  state: RunQuestionState
  /** null: erased. */
  question: string | null
  answer: string | null
  answeredBy: string | null
  /** Who sent it with a press; null: it went by itself. */
  pressedBy: string | null
  createdAt: string
  sentAt: string | null
  answeredAt: string | null
}

export interface RunQuestionRepository {
  byId(id: string): RunQuestionRow | null
  ofWait(waitId: string): RunQuestionRow | null
  /** With the member now, newest first, at most `limit`. */
  openTo(userId: string, limit: number): RunQuestionRow[]
  insert(row: RunQuestionRow): void
  /** Move it if it is still in `from`; false = it was not (nothing written). */
  move(id: string, from: RunQuestionState, to: RunQuestionState, change: Partial<Pick<RunQuestionRow, 'pressedBy' | 'sentAt' | 'answer' | 'answeredBy' | 'answeredAt'>>): boolean
  /** A member left the company: what is still with them goes back to the works' people. */
  giveBackFrom(userId: string): void
  /** The words of a record's own waits, and of every run that opened it: questions, answers, what was done until then. */
  eraseWordsAbout(recordId: string): void
}
