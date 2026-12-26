/**
 * 「人に聞いて続ける」 (shared/core/run-questions.ts; owner decision 2026-12-26): the question a waiting run waits for. The
 * AI chooses whom it asks and what; the work's own person reads it and presses ［聞く］, every time.
 *
 * What must hold, and what keeps it:
 * - **Nothing goes without a person's press**: the AI only `propose`s (there is no way to write a sent one), and the
 *   database holds no question that left with nobody named as having pressed.
 * - **What was read is what goes** (`press`): the press says whom and what its person saw; anything else is not sent.
 * - **Only its person** (`handles`), or whoever stands in for them, by their own hand: never an AI's token (`byHand`).
 * - **Never sent, pressed or not** (`canSend`): to someone who left, to an app that cannot show it, or naming a folder
 *   the one asked cannot see. Which of these it was is not said.
 * - **A folder's name reaches nobody who cannot see it** (`textFor`): whoever reads, sends or goes on with a question of
 *   another's AI gets no text that names a folder its writer sees and they do not — nor is told that this is why.
 * - **The work's person now always gets it going**: a question may be withheld from them, never ［取り下げる］, after which
 *   the AI goes on for them (`takeBack`).
 * - **Goes on once**: the answer and the run's return are one transaction; a second answer, or one after the question was
 *   taken back, starts nothing.
 * - **Only words a person has read change hands**: a sent question and its answer go with the work; one not sent yet stays
 *   with the member whose AI wrote it, and the member they stood in for; the AI's own note (`soFar`) with the run's person.
 *
 * An answer is a fact for the AI: it approves nothing and changes no record. No HTTP route reaches this yet.
 */
import { goesOnWith, plainWords, RUN_ANSWER_MAX, RUN_QUESTION_MAX, RUN_QUESTIONS_PER_RUN, RUN_SO_FAR_MAX, type RunQuestionAsk, type RunQuestionState } from '../../shared/core/run-questions'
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
  /** The work as the member reads it now; null: they do not. */
  workOf: (member: Member, recordId: string) => { title: string } | null
  /** Whom the member stands in for today. */
  actsFor: (companyId: string, userId: string) => string[]
  /** Who stood in for the member at a past moment; null: nobody did. */
  stoodInFor: (companyId: string, userId: string, at: string) => string | null
  /** The member's app shows a question and takes its answer (its version: `RUN_QUESTIONS_APP_VERSION`). */
  appAnswers: (companyId: string, userId: string) => boolean
  /** Something changed for these members: their apps read again. */
  changed: (companyId: string, userIds: string[]) => void
}

const NOT_FOUND = { error: '質問が見つかりません', code: 'QUESTION_NOT_FOUND' }
const OVER = { error: 'この質問は、もう終わっています', code: 'QUESTION_OVER' }
const CANNOT_SEND = { error: 'この質問は、このままでは送れません。自分で答えるか、取り下げてください', code: 'QUESTION_CANNOT_SEND' }
const CHANGED = { error: '見ていた内容と違うので、送っていません。もう一度確かめてください', code: 'QUESTION_CHANGED' }
const WITHHELD = { error: 'この質問は使えません。取り下げると、仕事を先へ進められます', code: 'QUESTION_WITHHELD' }
const LIST_MAX = 100

/** Who does it: a person in the app, never an AI's token (the routes' own word, as the record engine's `ActorInput`). */
type By = { kind: 'human' | 'ai' }

/** The AI's request: nothing but whom, what and what was done; another field (a due date…) is refused. */
function parseAsk(body: unknown): RunQuestionAsk | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  const b = body as Record<string, unknown>
  if (!Object.keys(b).every(k => ['to', 'question', 'soFar'].includes(k))) return null
  const question = plainWords(b.question, RUN_QUESTION_MAX)
  const soFar = b.soFar === undefined || b.soFar === null ? null : plainWords(b.soFar, RUN_SO_FAR_MAX)
  if (typeof b.to !== 'string' || !b.to || b.to.length > 100 || question === null || (soFar === null && b.soFar !== undefined && b.soFar !== null)) return null
  return { to: b.to, question, soFar }
}

export function createRunQuestions(deps: RunQuestionDeps) {
  const { companyData, clock, ids, transactions, waits } = deps
  const missing = () => refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code })
  const over = () => refuse('conflict', OVER.error, { code: OVER.code })
  const withheld = () => refuse('conflict', WITHHELD.error, { code: WITHHELD.code })

  class Refused extends Error {
    constructor(readonly refusal: Refusal) { super('refused'); this.name = 'Refused' }
  }
  /** One transaction; a refusal inside rolls all of it back. */
  function together<T>(work: () => T): Outcome<T> {
    try { return ok(transactions.run(() => work() as never) as T) } catch (e) { if (e instanceof Refused) return e.refusal; throw e }
  }

  /** A person's own act: `together`, and refused to an AI's token. */
  const byHand = <T>(by: By, work: () => T): Outcome<T> =>
    by.kind === 'human' ? together(work) : refuse('forbidden', 'この操作は本人が画面から行ってください', { code: 'NOT_ALLOWED' })

  /** The member themselves, and whom they stand in for today. */
  const people = (member: Member): string[] => [member.userId, ...deps.actsFor(member.companyId, member.userId)]

  /**
   * The words name a folder their writer sees and `to` does not. One the writer cannot see either is not told to them; of
   * a writer who left (null) it is not known what they could see, so any counts.
   */
  function namesHidden(from: Member | null, to: Member, words: string): boolean {
    const scopes = companyData.forCompany(to.companyId).scopes.listWithRules()
    const theirs = recordReader(to, scopes)
    const own = from && recordReader(from, scopes)
    const flat = (s: string) => s.normalize('NFKC').toLowerCase()
    const text = flat(words)
    return scopes.some((s) => {
      const name = flat(s.path.split('/').at(-1) ?? '')
      return name.length >= 2 && text.includes(name) && (!own || own.file(s.path)) && !theirs.file(s.path)
    })
  }

  /**
   * The question's words for a member who goes on with the work; null: withheld from them, or erased. Its writer's own
   * always. Another's: once a person sent or answered it, and before that — still the AI's own words, written from what
   * the writer reads — only for whom the writer stood in, or whoever stands in for the writer. Never with a folder's name they cannot see.
   */
  function textFor(member: Member, q: RunQuestionRow, wait: RunWaitRow): string | null {
    if (q.question === null || wait.userId === member.userId) return q.question
    const theirs = q.pressedBy !== null || q.state === 'answered'
      || people(member).some(p => p === wait.userId || deps.stoodInFor(member.companyId, p, q.createdAt) === wait.userId)
    return theirs && !namesHidden(deps.memberOf(member.companyId, wait.userId), member, q.question) ? q.question : null
  }

  /** Whether it may go. `from` presses it, having read it: a name only its writer sees never gets this far (`textFor`). */
  function canSend(from: Member, toId: string, question: string): boolean {
    const to = deps.memberOf(from.companyId, toId)
    return to !== null && to.userId !== from.userId && deps.appAnswers(from.companyId, toId) && !namesHidden(from, to, question)
  }

  /** The member goes on with this work now: the one it waits for, else its person now — or whoever stands in for them. */
  function handles(member: Member, wait: RunWaitRow): boolean {
    if (deps.workOf(member, wait.recordId) === null) return false
    let fields: { assignee?: unknown; next_actor?: unknown } = {}
    try { fields = JSON.parse(companyData.forCompany(member.companyId).records.states([wait.recordId])[0]?.fields ?? '{}') as typeof fields } catch { return false }
    const holder = goesOnWith(wait.userId, fields)
    return holder !== null && people(member).includes(holder)
  }

  /** A question and its wait, for the work's person while it waits; else refused. */
  function forPerson(member: Member, id: unknown): { q: RunQuestionRow; wait: RunWaitRow } {
    const handle = companyData.forCompany(member.companyId)
    const q = typeof id === 'string' ? handle.runQuestions.byId(id) : null
    const wait = q ? handle.runWaits.byId(q.waitId) : null
    if (!q || !wait || !handles(member, wait)) throw new Refused(missing())
    if (wait.state !== 'waiting' || q.state === 'answered') throw new Refused(over())
    return { q, wait }
  }

  /** Shown to the one asked once it was sent, and only to them. */
  const shownToAsked = (member: Member, q: RunQuestionRow): boolean => q.askedTo === member.userId && q.question !== null && q.pressedBy !== null

  function moved(companyId: string, q: RunQuestionRow, to: RunQuestionState, change: Parameters<ReturnType<CompanyDataSource['forCompany']>['runQuestions']['move']>[3]): void {
    if (!companyData.forCompany(companyId).runQuestions.move(q.id, q.state, to, change)) throw new Refused(over())
  }

  return {
    /** The AI writes a question: its turn ends and the question is kept, together. It goes to nobody until its person presses. */
    ask(member: Member, run: { id: string; generation: number }, body: unknown): Outcome<{ id: string }> {
      const a = parseAsk(body)
      if (!a) return refuse('bad-request', `question is 1–${RUN_QUESTION_MAX} characters; nothing but to, question and soFar`, { code: 'QUESTION_INVALID' })
      const to = deps.memberOf(member.companyId, a.to)
      if (!to || to.userId === member.userId) return refuse('bad-request', '聞ける相手は、会社のほかのメンバーだけです', { code: 'QUESTION_TO_WHOM' })
      const handle = companyData.forCompany(member.companyId)
      const asked = together(() => {
        if (handle.runWaits.ofRun(run.id).length >= RUN_QUESTIONS_PER_RUN) throw new Refused(refuse('conflict', `1つの仕事で聞けるのは${RUN_QUESTIONS_PER_RUN}回までです。担当者に任せてください`, { code: 'QUESTIONS_USED_UP' }))
        const entered = waits.enter(member, run, a)
        if (!entered.ok) throw new Refused(entered)
        const id = ids.newId()
        handle.runQuestions.propose({ id, waitId: entered.value.id, askedBy: member.userId, askedTo: to.userId, question: a.question, createdAt: entered.value.createdAt })
        return { id }
      })
      if (asked.ok) deps.changed(member.companyId, [member.userId])
      return asked
    },

    /** ［聞く］: the work's person read the question and sends it. `seen`: whom and what their screen showed, to the letter. */
    press(member: Member, by: By, id: unknown, seen: unknown): Outcome<{ state: 'open' }> {
      const pressed = byHand(by, () => {
        const { q, wait } = forPerson(member, id)
        if (q.state !== 'proposed') throw new Refused(over())
        const question = textFor(member, q, wait)
        if (question === null) throw new Refused(withheld())
        const s = (seen ?? {}) as { to?: unknown; question?: unknown }
        if (s.to !== q.askedTo || s.question !== question) throw new Refused(refuse('conflict', CHANGED.error, { code: CHANGED.code }))
        if (!canSend(member, q.askedTo, question)) throw new Refused(refuse('conflict', CANNOT_SEND.error, { code: CANNOT_SEND.code }))
        moved(member.companyId, q, 'open', { pressedBy: member.userId, sentAt: clock.now() })
        return q.askedTo
      })
      if (!pressed.ok) return pressed
      deps.changed(member.companyId, [member.userId, pressed.value])
      return ok({ state: 'open' })
    },

    /** The one asked answers. `used`: the work goes on with it; false: it was no longer waited for (kept, starts nothing). */
    answer(member: Member, by: By, id: unknown, body: unknown): Outcome<{ used: boolean }> {
      const text = plainWords((body as { text?: unknown } | null)?.text, RUN_ANSWER_MAX)
      if (text === null) return refuse('bad-request', `答えは1〜${RUN_ANSWER_MAX}文字で書いてください`, { code: 'ANSWER_INVALID' })
      const handle = companyData.forCompany(member.companyId)
      const done = byHand(by, () => {
        const q = typeof id === 'string' ? handle.runQuestions.byId(id) : null
        const wait = q ? handle.runWaits.byId(q.waitId) : null
        if (!q || !wait || !shownToAsked(member, q)) throw new Refused(missing())
        if (q.state !== 'open') throw new Refused(over())
        moved(member.companyId, q, 'answered', { answer: text, answeredBy: member.userId, answeredAt: clock.now() })
        return { used: waits.goOn(member.companyId, wait.id), who: wait.userId }
      })
      if (!done.ok) return done
      deps.changed(member.companyId, [member.userId, done.value.who])
      return ok({ used: done.value.used })
    },

    /** ［分からない］［担当が違う］: back to the work's person; nobody else is asked, and the wait stays on. */
    handBack(member: Member, by: By, id: unknown, why: 'unknown' | 'not_mine'): Outcome<{ state: 'unknown' | 'not_mine' }> {
      const handle = companyData.forCompany(member.companyId)
      const done = byHand(by, () => {
        const q = typeof id === 'string' ? handle.runQuestions.byId(id) : null
        const wait = q ? handle.runWaits.byId(q.waitId) : null
        if (!q || !wait || !shownToAsked(member, q)) throw new Refused(missing())
        if (q.state !== 'open' || wait.state !== 'waiting') throw new Refused(over())
        moved(member.companyId, q, why, {})
        return wait.userId
      })
      if (!done.ok) return done
      deps.changed(member.companyId, [member.userId, done.value])
      return ok({ state: why })
    },

    /** ［自分で答える］: the work's person says it themselves; the work goes on. */
    answerSelf(member: Member, by: By, id: unknown, body: unknown): Outcome<{ used: boolean }> {
      const text = plainWords((body as { text?: unknown } | null)?.text, RUN_ANSWER_MAX)
      if (text === null) return refuse('bad-request', `答えは1〜${RUN_ANSWER_MAX}文字で書いてください`, { code: 'ANSWER_INVALID' })
      const done = byHand(by, () => {
        const found = forPerson(member, id)
        if (textFor(member, found.q, found.wait) === null) throw new Refused(withheld())
        moved(member.companyId, found.q, 'answered', { answer: text, answeredBy: member.userId, answeredAt: clock.now() })
        return { used: waits.goOn(member.companyId, found.wait.id), tell: [member.userId, found.wait.userId, ...(found.q.state === 'open' ? [found.q.askedTo] : [])] }
      })
      if (!done.ok) return done
      deps.changed(member.companyId, [...new Set(done.value.tell)])
      return ok({ used: done.value.used })
    },

    /**
     * ［取り下げる］［やめる］: nothing is waited for any more. The run stays stopped with the member it stopped for; taken back
     * by another (the work changed hands, a stand-in, someone back from an absence), it is the AI's again, for them.
     */
    takeBack(member: Member, by: By, id: unknown): Outcome<{ takenBack: true }> {
      const done = byHand(by, () => {
        const found = forPerson(member, id)
        if (!waits.cancel(member.companyId, found.wait.id)) throw new Refused(over())
        if (found.wait.userId !== member.userId) waits.passOn(member.companyId, found.wait.runId)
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
        if (!wait || wait.state !== 'waiting' || q.question === null || !shownToAsked(member, q)) continue
        const work = deps.workOf(member, wait.recordId)
        questions.push({ id: q.id, from: q.askedBy, question: q.question, work: work ? { id: wait.recordId, title: work.title } : null, sentAt: q.sentAt ?? q.createdAt })
      }
      return ok({ questions })
    },

    /** What a work waits for, for its person; null: nothing, or not theirs. */
    waitedOn(member: Member, recordId: string): WaitingQuestionView | null {
      const handle = companyData.forCompany(member.companyId)
      const wait = handle.runWaits.waitingOn(recordId)
      const q = wait ? handle.runQuestions.ofWait(wait.id) : null
      if (!wait || !q || q.state === 'answered' || !handles(member, wait)) return null
      const question = textFor(member, q, wait)
      return {
        id: q.id, to: q.askedTo, state: q.state, canSend: q.state === 'proposed' && question !== null && canSend(member, q.askedTo, question),
        question, soFar: wait.userId === member.userId ? wait.soFar : null, createdAt: q.createdAt, sentAt: q.sentAt,
      }
    },

    /** What a claim hands on with a run that waited (`RunContinuation`); null: it never did. */
    continuationOf(member: Member, runId: string): RunContinuation | null {
      const handle = companyData.forCompany(member.companyId)
      const gone = handle.runWaits.ofRun(runId).filter(w => w.state === 'resolved')
      if (gone.length === 0) return null
      const answers = gone.flatMap((w) => {
        const q = handle.runQuestions.ofWait(w.id)
        const question = q && textFor(member, q, w)
        if (!q || question === null || q.answer === null || !q.answeredBy || !q.answeredAt) return []
        // Written to the member it waited for: to another person of the work, as any words with a folder's name in them.
        if (w.userId !== member.userId && namesHidden(deps.memberOf(member.companyId, q.answeredBy), member, q.answer)) return []
        return [{ question, answer: q.answer, by: q.answeredBy, at: q.answeredAt }]
      })
      const last = gone.at(-1)!
      return { soFar: last.userId === member.userId ? last.soFar : null, answers }
    },
  }
}

export type RunQuestions = ReturnType<typeof createRunQuestions>
