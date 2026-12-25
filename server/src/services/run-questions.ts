/**
 * 「人に聞いて続ける」 (shared/core/run-questions.ts; owner decision 2026-12-26): the question a waiting run waits for. The
 * AI chooses whom it asks and what; whether it goes by itself, waits for its person's ［聞く］ or cannot be sent is decided
 * here, never by the app or the AI.
 *
 * What must hold, and what keeps it:
 * - **By itself only when all four hold** (`ask`): the one asked is a member of the company; they read the work and every
 *   record the run was shown, and nothing else was read (`knownTo`); it only asks (the body takes no other field); the
 *   work waits for nothing else (the database's one wait per work). Otherwise its person presses, having read it.
 * - **Never sent, pressed or not** (`canSend`): to someone who left, to an app that cannot show it, or naming a folder
 *   the one asked cannot see. Which of these it was is not said.
 * - **Goes on once**: the answer and the run's return are one transaction; a second answer, or one after the question was
 *   taken back, starts nothing.
 * - **Read again every time**: who may see a question, answer it or handle it is asked of the records as they are now.
 *
 * An answer is a fact for the AI: it approves nothing and changes no record. No HTTP route reaches this yet.
 */
import { goesOnWith, plainWords, RUN_ANSWER_MAX, RUN_QUESTION_MAX, RUN_QUESTIONS_PER_RUN, RUN_SO_FAR_MAX, type RunQuestionAsk, type RunQuestionState } from '../../shared/core/run-questions'
import { onlyHere } from '../../shared/core/run-reads'
import type { AskedQuestionView, RunContinuation, WaitingQuestionView } from '../../shared/types/run-questions'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { RunQuestionRow } from '../ports/run-questions'
import type { RunWaitRow } from '../ports/run-waits'
import type { Transactions } from '../ports/transactions'
import type { Member } from './access'
import { ok, refuse, type Outcome, type Refusal } from './outcome'
import { recordReader } from './record-access'
import type { RunWaits } from './run-waits'

export interface RunQuestionDeps {
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  transactions: Transactions
  waits: RunWaits
  /** The member as they are now; null: not (any more) in the company. */
  memberOf: (companyId: string, userId: string) => Member | null
  /** The member reads all of these records now; `whole`: with every value in them (records.ts `readsAll`). */
  reads: (member: Member, recordIds: readonly string[], whole: boolean) => boolean
  /** Whom the member stands in for today. */
  actsFor: (companyId: string, userId: string) => string[]
  /** The member's app shows a question and takes its answer (its version: `RUN_QUESTIONS_APP_VERSION`). */
  appAnswers: (companyId: string, userId: string) => boolean
  /** Something changed for these members: their apps read again. */
  changed: (companyId: string, userIds: string[]) => void
}

const NOT_FOUND = { error: '質問が見つかりません', code: 'QUESTION_NOT_FOUND' }
const OVER = { error: 'この質問は、もう終わっています', code: 'QUESTION_OVER' }
const CANNOT_SEND = { error: 'この質問は、このままでは送れません。自分で答えるか、取り下げてください', code: 'QUESTION_CANNOT_SEND' }
const LIST_MAX = 100

/** The AI's request: nothing but whom, what, what was done and what was read; another field (a due date…) is refused. */
function parseAsk(body: unknown): RunQuestionAsk | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  const b = body as Record<string, unknown>
  if (!Object.keys(b).every(k => ['to', 'question', 'soFar', 'reads'].includes(k))) return null
  const question = plainWords(b.question, RUN_QUESTION_MAX)
  const soFar = b.soFar === undefined || b.soFar === null ? null : plainWords(b.soFar, RUN_SO_FAR_MAX)
  if (typeof b.to !== 'string' || !b.to || b.to.length > 100 || question === null || (soFar === null && b.soFar !== undefined && b.soFar !== null)) return null
  return { to: b.to, question, soFar, onlyHere: onlyHere(b.reads) }
}

export function createRunQuestions(deps: RunQuestionDeps) {
  const { companyData, clock, ids, transactions, waits } = deps
  const missing = () => refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code })
  const over = () => refuse('conflict', OVER.error, { code: OVER.code })

  class Refused extends Error {
    constructor(readonly refusal: Refusal) { super('refused'); this.name = 'Refused' }
  }
  /** One transaction; a refusal inside rolls all of it back. */
  function together<T>(work: () => T): Outcome<T> {
    try { return ok(transactions.run(() => work() as never) as T) } catch (e) { if (e instanceof Refused) return e.refusal; throw e }
  }

  /** What the wait's words rest on is known and all theirs to read. */
  const restsOn = (companyId: string, wait: RunWaitRow) => [wait.recordId, ...companyData.forCompany(companyId).runWaits.opened(wait.runId)]
  const knownTo = (member: Member, wait: RunWaitRow): boolean => waits.known(member.companyId, wait.runId) && deps.reads(member, restsOn(member.companyId, wait), true)

  /** The run's own person read it all already; anyone else (a new person for the work, a stand-in) only what is known to be theirs. */
  const mayKnow = (member: Member, ...of: RunWaitRow[]): boolean => (of.every(w => w.userId === member.userId)
    ? of.every(w => deps.reads(member, restsOn(member.companyId, w), false)) : of.every(w => knownTo(member, w)))

  /** The question names a folder its person sees and the one asked does not. A folder its person cannot see either is not told to them. */
  function namesHidden(from: Member, to: Member, question: string): boolean {
    const scopes = companyData.forCompany(from.companyId).scopes.listWithRules()
    const theirs = recordReader(to, scopes)
    const own = recordReader(from, scopes)
    const flat = (s: string) => s.normalize('NFKC').toLowerCase()
    const text = flat(question)
    return scopes.some((s) => {
      const name = flat(s.path.split('/').at(-1) ?? '')
      return name.length >= 2 && text.includes(name) && own.file(s.path) && !theirs.file(s.path)
    })
  }

  function canSend(from: Member, toId: string, question: string | null): boolean {
    const to = deps.memberOf(from.companyId, toId)
    return to !== null && to.userId !== from.userId && question !== null && deps.appAnswers(from.companyId, toId) && !namesHidden(from, to, question)
  }

  /** The member goes on with this work now: the one it waits for, else its person now — or whoever stands in for them. */
  function handles(member: Member, wait: RunWaitRow): boolean {
    if (!deps.reads(member, [wait.recordId], false)) return false
    let fields: { assignee?: unknown; next_actor?: unknown } = {}
    try { fields = JSON.parse(companyData.forCompany(member.companyId).records.states([wait.recordId])[0]?.fields ?? '{}') as typeof fields } catch { return false }
    const holder = goesOnWith(wait.userId, fields)
    return holder !== null && [member.userId, ...deps.actsFor(member.companyId, member.userId)].includes(holder)
  }

  /** A question and its wait, for the work's person while it waits. */
  function forPerson(member: Member, id: unknown): { q: RunQuestionRow; wait: RunWaitRow } | Refusal {
    const handle = companyData.forCompany(member.companyId)
    const q = typeof id === 'string' ? handle.runQuestions.byId(id) : null
    const wait = q ? handle.runWaits.byId(q.waitId) : null
    if (!q || !wait || !handles(member, wait)) return missing()
    return wait.state === 'waiting' && q.state !== 'answered' ? { q, wait } : over()
  }

  /** Shown to the one asked: pressed, whoever pressed saw it off; by itself, only while they still read all it rests on. */
  function shownToAsked(member: Member, q: RunQuestionRow, wait: RunWaitRow): boolean {
    return q.askedTo === member.userId && q.question !== null && (q.pressedBy !== null || knownTo(member, wait))
  }

  function moved(companyId: string, q: RunQuestionRow, to: RunQuestionState, change: Parameters<ReturnType<CompanyDataSource['forCompany']>['runQuestions']['move']>[3]): void {
    if (!companyData.forCompany(companyId).runQuestions.move(q.id, q.state, to, change)) throw new Refused(over())
  }

  return {
    /** The AI asks: its turn ends and the question is kept, together. `open`: it went; `proposed`: its person presses ［聞く］. */
    ask(member: Member, run: { id: string; generation: number }, body: unknown): Outcome<{ id: string; state: 'open' | 'proposed' }> {
      const a = parseAsk(body)
      if (!a) return refuse('bad-request', `question is 1–${RUN_QUESTION_MAX} characters; nothing but to, question, soFar and reads`, { code: 'QUESTION_INVALID' })
      const to = deps.memberOf(member.companyId, a.to)
      if (!to || to.userId === member.userId) return refuse('bad-request', '聞ける相手は、会社のほかのメンバーだけです', { code: 'QUESTION_TO_WHOM' })
      const handle = companyData.forCompany(member.companyId)
      const asked = together(() => {
        if (handle.runWaits.ofRun(run.id).length >= RUN_QUESTIONS_PER_RUN) throw new Refused(refuse('conflict', `1つの仕事で聞けるのは${RUN_QUESTIONS_PER_RUN}回までです。担当者に任せてください`, { code: 'QUESTIONS_USED_UP' }))
        const entered = waits.enter(member, run, a)
        if (!entered.ok) throw new Refused(entered)
        const wait = entered.value
        const goes = canSend(member, to.userId, a.question) && knownTo(to, wait)
        const at = wait.createdAt
        const q: RunQuestionRow = {
          id: ids.newId(), waitId: wait.id, askedBy: member.userId, askedTo: to.userId, state: goes ? 'open' : 'proposed', question: a.question,
          answer: null, answeredBy: null, pressedBy: null, createdAt: at, sentAt: goes ? at : null, answeredAt: null,
        }
        handle.runQuestions.insert(q)
        return { id: q.id, state: goes ? 'open' as const : 'proposed' as const }
      })
      if (asked.ok) deps.changed(member.companyId, asked.value.state === 'open' ? [member.userId, to.userId] : [member.userId])
      return asked
    },

    /** ［聞く］: the work's person read the question and sends it. */
    press(member: Member, id: unknown): Outcome<{ state: 'open' }> {
      const pressed = together(() => {
        const found = forPerson(member, id)
        if ('ok' in found) throw new Refused(found)
        if (found.q.state !== 'proposed') throw new Refused(over())
        if (!mayKnow(member, found.wait) || !canSend(member, found.q.askedTo, found.q.question)) throw new Refused(refuse('conflict', CANNOT_SEND.error, { code: CANNOT_SEND.code }))
        moved(member.companyId, found.q, 'open', { pressedBy: member.userId, sentAt: clock.now() })
        return { state: 'open' as const, to: found.q.askedTo }
      })
      if (!pressed.ok) return pressed
      deps.changed(member.companyId, [member.userId, pressed.value.to])
      return ok({ state: 'open' })
    },

    /** The one asked answers. `used`: the work goes on with it; false: it was no longer waited for (kept, starts nothing). */
    answer(member: Member, id: unknown, body: unknown): Outcome<{ used: boolean }> {
      const text = plainWords((body as { text?: unknown } | null)?.text, RUN_ANSWER_MAX)
      if (text === null) return refuse('bad-request', `答えは1〜${RUN_ANSWER_MAX}文字で書いてください`, { code: 'ANSWER_INVALID' })
      const handle = companyData.forCompany(member.companyId)
      const done = together(() => {
        const q = typeof id === 'string' ? handle.runQuestions.byId(id) : null
        const wait = q ? handle.runWaits.byId(q.waitId) : null
        if (!q || !wait || !shownToAsked(member, q, wait)) throw new Refused(missing())
        if (q.state !== 'open') throw new Refused(over())
        moved(member.companyId, q, 'answered', { answer: text, answeredBy: member.userId, answeredAt: clock.now() })
        return { used: waits.goOn(member.companyId, wait.id), who: wait.userId }
      })
      if (!done.ok) return done
      deps.changed(member.companyId, [member.userId, done.value.who])
      return ok({ used: done.value.used })
    },

    /** ［分からない］［担当が違う］: back to the work's person; nobody else is asked, and the wait stays on. */
    handBack(member: Member, id: unknown, why: 'unknown' | 'not_mine'): Outcome<{ state: 'unknown' | 'not_mine' }> {
      const handle = companyData.forCompany(member.companyId)
      const done = together(() => {
        const q = typeof id === 'string' ? handle.runQuestions.byId(id) : null
        const wait = q ? handle.runWaits.byId(q.waitId) : null
        if (!q || !wait || !shownToAsked(member, q, wait)) throw new Refused(missing())
        if (q.state !== 'open' || wait.state !== 'waiting') throw new Refused(over())
        moved(member.companyId, q, why, {})
        return wait.userId
      })
      if (!done.ok) return done
      deps.changed(member.companyId, [member.userId, done.value])
      return ok({ state: why })
    },

    /** ［自分で答える］: the work's person says it themselves; the work goes on. */
    answerSelf(member: Member, id: unknown, body: unknown): Outcome<{ used: boolean }> {
      const text = plainWords((body as { text?: unknown } | null)?.text, RUN_ANSWER_MAX)
      if (text === null) return refuse('bad-request', `答えは1〜${RUN_ANSWER_MAX}文字で書いてください`, { code: 'ANSWER_INVALID' })
      const done = together(() => {
        const found = forPerson(member, id)
        if ('ok' in found) throw new Refused(found)
        moved(member.companyId, found.q, 'answered', { answer: text, answeredBy: member.userId, answeredAt: clock.now() })
        return { used: waits.goOn(member.companyId, found.wait.id), tell: [member.userId, found.wait.userId, ...(found.q.state === 'open' ? [found.q.askedTo] : [])] }
      })
      if (!done.ok) return done
      deps.changed(member.companyId, [...new Set(done.value.tell)])
      return ok({ used: done.value.used })
    },

    /** ［取り下げる］［やめる］: nothing goes on; the run stays stopped with its person. */
    takeBack(member: Member, id: unknown): Outcome<{ takenBack: true }> {
      const done = together(() => {
        const found = forPerson(member, id)
        if ('ok' in found) throw new Refused(found)
        if (!waits.cancel(member.companyId, found.wait.id)) throw new Refused(over())
        return [member.userId, ...(found.q.state === 'open' ? [found.q.askedTo] : [])]
      })
      if (!done.ok) return done
      deps.changed(member.companyId, done.value)
      return ok({ takenBack: true })
    },

    /** The questions with the member now. */
    askedOf(member: Member): Outcome<{ questions: AskedQuestionView[] }> {
      const handle = companyData.forCompany(member.companyId)
      const questions: AskedQuestionView[] = []
      for (const q of handle.runQuestions.openTo(member.userId, LIST_MAX)) {
        const wait = handle.runWaits.byId(q.waitId)
        if (!wait || wait.state !== 'waiting' || q.question === null || !shownToAsked(member, q, wait)) continue
        const work = deps.reads(member, [wait.recordId], false) ? handle.records.byIds([wait.recordId])[0] : undefined
        questions.push({ id: q.id, from: q.askedBy, question: q.question, work: work ? { id: work.id, title: work.title } : null, sentAt: q.sentAt ?? q.createdAt })
      }
      return ok({ questions })
    },

    /** What a work waits for, for its person; null: nothing, or not theirs. */
    waitedOn(member: Member, recordId: string): WaitingQuestionView | null {
      const handle = companyData.forCompany(member.companyId)
      const wait = handle.runWaits.waitingOn(recordId)
      const q = wait ? handle.runQuestions.ofWait(wait.id) : null
      if (!wait || !q || q.state === 'answered' || !handles(member, wait)) return null
      const may = mayKnow(member, wait)
      return {
        id: q.id, to: q.askedTo, state: q.state, canSend: q.state === 'proposed' && may && canSend(member, q.askedTo, q.question),
        question: may ? q.question : null, soFar: may ? wait.soFar : null, createdAt: q.createdAt, sentAt: q.sentAt,
      }
    },

    /** What a claim hands on with a run that waited (`RunContinuation`); null: it never did. */
    continuationOf(member: Member, runId: string): RunContinuation | null {
      const handle = companyData.forCompany(member.companyId)
      const gone = handle.runWaits.ofRun(runId).filter(w => w.state === 'resolved')
      if (gone.length === 0) return null
      if (!mayKnow(member, ...gone)) return { withheld: true }
      const answers = gone.flatMap((w) => {
        const q = handle.runQuestions.ofWait(w.id)
        return q && q.question !== null && q.answer !== null && q.answeredBy && q.answeredAt ? [{ question: q.question, answer: q.answer, by: q.answeredBy, at: q.answeredAt }] : []
      })
      return { soFar: gone.at(-1)!.soFar, answers }
    },
  }
}

export type RunQuestions = ReturnType<typeof createRunQuestions>
