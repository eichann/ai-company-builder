/**
 * 「人に聞いて続ける」 (owner decision 2026-12-26): in the middle of a business plugin's step the AI meets something the
 * step does not say, writes one question to one colleague and ends its run; the work's person reads it and presses
 * ［聞く］ (always: the AI sends nothing by itself), and the same work goes on once when the answer is there. No plugin declares anything for it. The rules here are the server's (services/run-questions.ts) and the words
 * the app shows; the wait itself knows nothing of questions (services/run-waits.ts).
 *
 * A question only asks for a fact: it has no due date, no assignee, no approval — such a field is refused, not ignored.
 *
 * Pure (shared/core).
 */
import { businessDaysAfter, inWorkingHours, workingFrom } from './business-days'
import { PLUGIN_RUN_STEP_SEPARATOR } from './plugin-run-step-name'

export const RUN_QUESTION_MAX = 300
export const RUN_ANSWER_MAX = 1000
/** The name of someone asked who does not use ACB. */
export const RUN_ASKED_NAME_MAX = 60
/** 「ここまでに済ませたこと」: the AI's note to its own next turn, which no person has seen off — for the run's own person alone. */
export const RUN_SO_FAR_MAX = 2000
/** Questions the AI of one run writes (its person asking another in place of one is not counted: each is their own press, and nobody is asked twice): past this the AI hands the work to its person as before. */
export const RUN_QUESTIONS_PER_RUN = 3
/** The run's failure code while it waits for an answer: a run waiting with another code waits for something else. */
export const WAITING_ANSWER_CODE = 'WAITING_ANSWER'

/**
 * The first app version that shows a question and takes its answer. null would close asking: no AI may ask and no
 * question is sent (the tests that ask give a version themselves).
 */
export const RUN_QUESTIONS_APP_VERSION: string | null = '0.10.0'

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

/** How often ACB reminds the one asked of a question they have not answered; the next time it tells the work's person instead. */
export const RUN_QUESTION_REMINDERS = 3
/**
 * Whether a question still open is due to be told again, the company's own time throughout (「YYYY-MM-DDTHH:MM」): one whole
 * business day after it was sent (outside working hours: after they next begin), then each business day from the morning. Days nobody looked (a server that was down)
 * are not made up for: it is one reminder a day at most, however many are owed.
 */
export function questionReminderDue(q: { sentAt: string; remindedAt: string | null }, now: string, companyHolidays: Iterable<string> = []): boolean {
  const holidays = [...companyHolidays]
  return inWorkingHours(now, holidays) && (q.remindedAt === null ? now >= businessDaysAfter(workingFrom(q.sentAt, holidays), 1, holidays) : now.slice(0, 10) > q.remindedAt.slice(0, 10))
}

/** From which states a question may become another (the database's trigger is made from it too). */
export const RUN_QUESTION_MOVES: Readonly<Record<RunQuestionState, readonly RunQuestionState[]>> = {
  proposed: ['open', 'answered'],
  open: ['answered', 'unknown', 'not_mine'],
  unknown: ['answered'],
  not_mine: ['answered'],
  answered: [],
}

/** What a run that may ask is on: a record at its turn, or what happened for one (services/plugins/step-arrivals.ts). Its person is the record's either way. */
const ASKING_SUBJECTS: readonly string[] = ['record', 'step-arrival']
/** Whether a run may ask at all: a business plugin's step on a record's work, never a correction, a core step, a job or another work. */
export function runMayAsk(run: { subject: { kind: string }; step: string; revises?: string | null }): boolean {
  return ASKING_SUBJECTS.includes(run.subject.kind) && run.step.includes(PLUGIN_RUN_STEP_SEPARATOR) && !run.revises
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

/**
 * Whom a question is for: a member of the company; someone who does not use ACB, by name only; or null: the AI does not
 * know who would, and the work's person finds out. ACB carries a question only to a member whose app shows it. For
 * anyone else the work's person asks or looks by themselves, and puts the answer in.
 */
export type RunAsked = { member: string } | { name: string } | null

/** `RunAsked` as sent: said outright, null too; undefined: not one. */
export function parseRunAsked(v: unknown): RunAsked | undefined {
  if (v === null) return null
  if (typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length !== 1) return undefined
  const { member, name } = v as { member?: unknown; name?: unknown }
  if (typeof member === 'string') return member !== '' && member.length <= 100 ? { member } : undefined
  const written = plainWords(name, RUN_ASKED_NAME_MAX)
  return written !== null && !/[\n\r\t]/.test(written) ? { name: written } : undefined
}

/** The member asked; null: nobody in ACB. */
export const memberAsked = (asked: RunAsked): string | null => (asked !== null && 'member' in asked ? asked.member : null)
/** The name of someone asked outside ACB; null: a member, or nobody. */
export const nameAsked = (asked: RunAsked): string | null => (asked !== null && 'name' in asked ? asked.name : null)

/** 「田中さん」; a name written with its own 「さん」「様」 stays as it is. */
export const calledPerson = (name: string | null): string => (name === null ? 'ほかのメンバー' : /(さん|様|先生)$/.test(name) ? name : `${name}さん`)

/**
 * The members a name the AI read (「田中さん」) may be of: by the whole name; else by a part of it — its family or given
 * name, or the start of one registered without a space. More than one: the name alone does not say whom. 「田中様」 is a
 * customer, never the member of that name.
 */
export function membersNamed<M extends { name: string | null }>(written: string, members: readonly M[]): M[] {
  const flat = (s: string) => s.normalize('NFKC').toLowerCase().trim().replace(/(さん|様|先生)$/, '')
  const joined = (s: string) => flat(s).replace(/\s+/g, '')
  const name = joined(written)
  if (name === '' || /様$/.test(written.normalize('NFKC').trim())) return []
  const whole = members.filter(m => joined(m.name ?? '') === name)
  if (whole.length > 0) return whole
  return members.filter((m) => {
    const parts = flat(m.name ?? '').split(/\s+/)
    return parts.length > 1 ? parts.includes(name) : name.length >= 2 && parts[0].startsWith(name)
  })
}

/** What a notice about a question says it is time for: its person to look at it, the one asked to answer, its person again once it came back. */
export const RUN_QUESTION_TOLD = ['proposed', 'open', 'back'] as const
export type RunQuestionTold = typeof RUN_QUESTION_TOLD[number]
export const runQuestionTold = (state: RunQuestionState): RunQuestionTold | null =>
  (state === 'proposed' || state === 'open' ? state : state === 'answered' ? null : 'back')

export interface RunQuestionAsk {
  to: RunAsked
  question: string
  soFar: string | null
}

// Line breaks and tabs are writing; other control characters are not.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ // eslint-disable-line no-control-regex

/** A person's or the AI's own words: trimmed, not empty, at most `max` characters; else null. */
export function plainWords(v: unknown, max: number): string | null {
  const text = typeof v === 'string' ? v.trim() : ''
  return text !== '' && text.length <= max && !CONTROL.test(text) ? text : null
}
