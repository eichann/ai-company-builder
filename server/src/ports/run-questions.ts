/** The questions of runs to colleagues (services/run-questions.ts), each about one wait. Behind the company handle. */
import type { RunAsked, RunQuestionState } from '../../shared/core/run-questions'

export interface RunQuestionRow {
  id: string
  waitId: string
  askedBy: string
  /** Whom (a name outside ACB is '' once erased). */
  asked: RunAsked
  state: RunQuestionState
  /** null: erased. */
  question: string | null
  answer: string | null
  /** Who put the answer in: the one asked, or the work's person. */
  answeredBy: string | null
  /** The work's person says it is what the one asked told them. */
  heard: boolean
  /** Who read it and pressed ［聞く］; null: it did not go. */
  pressedBy: string | null
  createdAt: string
  sentAt: string | null
  answeredAt: string | null
  /** ACB reminds the one asked of it. */
  remind: boolean
  /** How often it has; one more than `RUN_QUESTION_REMINDERS` at most: its person was told that no answer came. */
  reminded: number
  /** When the one asked was last reminded of it. */
  remindedAt: string | null
}

export interface RunQuestionRepository {
  byId(id: string): RunQuestionRow | null
  /** What the wait waits for: the last of its questions. */
  ofWait(waitId: string): RunQuestionRow | null
  /** Whom the wait's questions were for, all of them. */
  askedIn(waitId: string): RunAsked[]
  /** With the member now, and still waited for, newest first, at most `limit`. */
  openTo(userId: string, limit: number): RunQuestionRow[]
  /** Open and waited for, with reminders on, oldest first; none of which its person was told that no answer came. */
  toRemind(max: number): RunQuestionRow[]
  /** When the member was last reminded of any question, one that is over too; null: never. */
  lastReminded(userId: string): string | null
  /** One more is told of an open question (`at`: to the one asked), if it was told `from` times and its reminders are on; false = not so. */
  remindedOnce(id: string, from: number, at: string | null): boolean
  /** No more reminders of it. */
  stopReminding(id: string): void
  /** A new one, the wait's last now, not sent: only `move` takes it to anyone. */
  propose(q: Pick<RunQuestionRow, 'id' | 'waitId' | 'askedBy' | 'asked' | 'createdAt'> & { question: string }): void
  /** Move it if it is still in `from`; false = it was not (nothing written). */
  move(id: string, from: RunQuestionState, to: RunQuestionState, change: Partial<Pick<RunQuestionRow, 'pressedBy' | 'sentAt' | 'answer' | 'answeredBy' | 'heard' | 'answeredAt' | 'remind'>>): boolean
  /** A member left the company: what is still with them goes back to the works' people. */
  giveBackFrom(userId: string): void
  /** The words of the waits of a record, and of the works linked with it: questions, answers, the names of those asked outside, what was done until then. */
  eraseWordsAbout(recordId: string): void
}
