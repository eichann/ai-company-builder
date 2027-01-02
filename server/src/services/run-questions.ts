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
 *   Written from that member's own mailbox (a run a mail's answer started), it stays with them alone until then.
 *
 * Whom ACB cannot ask — someone who does not use it, a member whose app cannot show it, nobody the AI could name — the
 * work's person asks or looks by themselves and puts the answer in (`answerSelf`, `heard`): it is kept as put in by them,
 * never as the other's own. A wait has no time limit, and stays on its person's list (`waitedBy`) until it ends.
 *
 * Its person asks another (`askAnother`) when it came back, or cannot go to whom the AI named: a new question of the same
 * wait, pressed as any other; the one before stays as it was. The wait's last question is the one that counts.
 *
 * Whose turn a question is, is told once (`tell`: a notice about no record, which says nothing of the work or the question,
 * and is gone when the turn is over: `noticeOf`).
 *
 * **Reminders** (`remind`; owner 2026-12-27): of a question not answered, ACB tells the one asked again, in its own name and
 * of its own accord: once a business day at most, however many questions, three times a question; then its person that no
 * answer came. Only of one sent from a card that said so, until its person stops it (`stopReminders`), and only while it is
 * waited for and still theirs to see. What was told is on the question, so a run of the clock that comes twice tells once.
 *
 * An answer is a fact for the AI: it approves nothing and changes no record.
 */
import { companyNow } from '../../shared/core/calendar'
import { openToEveryone } from '../../shared/core/permissions'
import { calledPerson, goesOnWith, memberAsked, membersNamed, nameAsked, parseRunAsked, plainWords, questionReminderDue, RUN_QUESTION_REMINDERS, RUN_ANSWER_MAX, RUN_QUESTION_MAX, RUN_QUESTIONS_APP_VERSION, RUN_QUESTIONS_PER_RUN, RUN_SO_FAR_MAX, runMayAsk, runQuestionTold, type RunAsked, type RunQuestionAsk, type RunQuestionState } from '../../shared/core/run-questions'
import type { AskedQuestionView, MemberQuestions, RunContinuation, RunQuestionReminders, WaitingQuestionView } from '../../shared/types/run-questions'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { RunQuestionRow } from '../ports/run-questions'
import type { RunWaitRow } from '../ports/run-waits'
import type { Transactions } from '../ports/transactions'
import type { Member } from './access'
import { ok, refuse, type Outcome, type Refusal } from './outcome'
import { recordReader } from './record-access'
import { NOT_WAITABLE, type RunWaits } from './run-waits'

export interface RunQuestionDeps {
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  transactions: Transactions
  waits: RunWaits
  /** The member as they are now; null: not (any more) in the company. */
  memberOf: (companyId: string, userId: string) => Member | null
  /** The company's members now. */
  membersOf: (companyId: string) => string[]
  /** The work as the member reads it now; null: they do not. */
  workOf: (member: Member, recordId: string) => { title: string } | null
  /** A person's name, a member still or not; null: no account. */
  nameOf: (userId: string) => string | null
  /** Whom the member stands in for today. */
  actsFor: (companyId: string, userId: string) => string[]
  /** Who stood in for the member at a past moment; null: nobody did. */
  stoodInFor: (companyId: string, userId: string, at: string) => string | null
  /** The member's app shows a question and takes its answer (its version: `RUN_QUESTIONS_APP_VERSION`). */
  appAnswers: (companyId: string, userId: string) => boolean
  timeZoneOf: (companyId: string) => string
  /** The company's own holidays. */
  holidaysOf: (companyId: string) => string[]
  /**
   * What started the run, when something that happened for its record did; null: the record's own turn. `mail`: its AI read
   * its person's own mailbox, so what it wrote is nobody else's to read before a person sends or answers it.
   */
  startedByHappening: (companyId: string, runId: string) => 'mail' | 'other' | null
  /** The work's person gave up on what this run waited for: whether what started the run is over by it (it has no 「もう一度」). In that change's transaction. */
  givenUp: (companyId: string, runId: string) => boolean
  /** Something changed for these members: their apps read again. */
  changed: (companyId: string, userIds: string[]) => void
}

const NOT_FOUND = { error: '質問が見つかりません', code: 'QUESTION_NOT_FOUND' }
const OVER = { error: 'この質問は、もう終わっています', code: 'QUESTION_OVER' }
const CANNOT_SEND = { error: 'この質問は、このままでは送れません。自分で答えるか、取り下げてください', code: 'QUESTION_CANNOT_SEND' }
const CANNOT_SEND_TO = { error: 'この人には、ACB から送れません。ほかの人を選ぶか、自分で聞いて答えを入れてください', code: 'QUESTION_CANNOT_SEND' }
const TO_WHOM = { error: 'この人には聞けません。ほかの人を選んでください', code: 'QUESTION_TO_WHOM' }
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
  const to = parseRunAsked(b.to)
  if (to === undefined || question === null || (soFar === null && b.soFar !== undefined && b.soFar !== null)) return null
  return { to, question, soFar }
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
   * Whether words name a folder: by its name. A name of a single letter counts only where written as a folder (in brackets,
   * beside a slash or 「フォルダ」, or its whole path), and not as part of a longer word (「会社フォルダ」 is not 「社」) or of a
   * date (「1/3」).
   */
  function writes(text: string, path: string): boolean {
    const name = path.split('/').at(-1) ?? ''
    if (name.length !== 1) return name !== '' && text.includes(name)
    const x = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // The letters that would make the neighbour and the name one word.
    const word = ['[\\p{sc=Han}々]', '[\\p{sc=Katakana}ー]', '[\\p{sc=Latin}\\p{N}]'].find(c => new RegExp(c, 'u').test(name))
    const starts = word ? `(?<!${word})` : ''
    const ends = word ? `(?!${word})` : ''
    const number = /\p{N}/u.test(name)
    return [
      `「${x}」`, `『${x}』`, `【${x}】`, `"${x}"`, `“${x}”`,
      `${starts}${x}/${number ? '(?!\\p{N})' : ''}`,
      `${number ? '(?<!\\p{N})' : ''}/${x}${ends}`,
      `${starts}${x}フォルダ`, `${starts}${x}のフォルダ`,
      ...(path.includes('/') ? [path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')] : []),
    ].some(way => new RegExp(way, 'u').test(text))
  }

  /**
   * The words name a folder their writer sees and `to` does not. One the writer cannot see either is not told to them; of
   * a writer who left (null) it is not known what they could see, so any counts. `to` null: someone who is no member,
   * who sees only what is open to everyone.
   */
  function namesHidden(companyId: string, from: Member | null, to: Member | null, words: string): boolean {
    const scopes = companyData.forCompany(companyId).scopes.listWithRules()
    const theirs = to && recordReader(to, scopes)
    const own = from && recordReader(from, scopes)
    const flat = (s: string) => s.normalize('NFKC').toLowerCase()
    const text = flat(words)
    return scopes.some((s) => {
      return writes(text, flat(s.path)) && (!own || own.file(s.path)) && !(theirs ? theirs.file(s.path) : openToEveryone(scopes, companyId, s.path))
    })
  }

  /**
   * The question's words for a member who goes on with the work; null: withheld from them, or erased. Its writer's own
   * always. Another's: once a person sent or answered it, and before that — still the AI's own words, written from what
   * the writer reads — only for whom the writer stood in, or whoever stands in for the writer, and nobody when it was written
   * from the writer's own mailbox. Never with a folder's name they cannot see.
   */
  function textFor(member: Member, q: RunQuestionRow, wait: RunWaitRow): string | null {
    if (q.question === null || wait.userId === member.userId) return q.question
    const theirs = q.pressedBy !== null || q.state === 'answered'
      || (deps.startedByHappening(member.companyId, wait.runId) !== 'mail' && people(member).some(p => p === wait.userId || deps.stoodInFor(member.companyId, p, q.createdAt) === wait.userId))
    // The name of someone outside is the AI's words too.
    return theirs && !namesHidden(member.companyId, deps.memberOf(member.companyId, wait.userId), member, `${q.question}\n${nameAsked(q.asked) ?? ''}`) ? q.question : null
  }

  /** Whether ACB may take it to the one asked. `from` presses it, having read it: a name only its writer sees never gets this far (`textFor`). */
  function canSend(from: Member, asked: RunAsked, question: string): boolean {
    const to = deps.memberOf(from.companyId, memberAsked(asked) ?? '')
    return to !== null && to.userId !== from.userId && deps.appAnswers(from.companyId, to.userId) && !namesHidden(from.companyId, from, to, question)
  }

  /** The member goes on with this work now: the one it waits for, else its person now — or whoever stands in for them. */
  function handles(member: Member, wait: RunWaitRow): boolean {
    const holder = holderOf(member.companyId, wait)
    return holder !== null && people(member).includes(holder) && deps.workOf(member, wait.recordId) !== null
  }

  /** Who goes on with this work now; null: nobody it is assigned to. */
  function holderOf(companyId: string, wait: RunWaitRow): string | null {
    try {
      return goesOnWith(wait.userId, JSON.parse(companyData.forCompany(companyId).records.states([wait.recordId])[0]?.fields ?? '{}') as { assignee?: unknown; next_actor?: unknown })
    } catch { return null }
  }

  /** A question and its wait, for the work's person while it waits (`late`: also once it waits no more); else refused. */
  function forPerson(member: Member, id: unknown, late = false): { q: RunQuestionRow; wait: RunWaitRow } {
    const handle = companyData.forCompany(member.companyId)
    const q = typeof id === 'string' ? handle.runQuestions.byId(id) : null
    const wait = q ? handle.runWaits.byId(q.waitId) : null
    if (!q || !wait || !handles(member, wait)) throw new Refused(missing())
    if ((wait.state !== 'waiting' && !late) || q.state === 'answered' || handle.runQuestions.ofWait(wait.id)?.id !== q.id) throw new Refused(over())
    return { q, wait }
  }

  /**
   * Tells whose turn the question is now, once: the one asked, else whoever goes on with the work (and stands in for them
   * today). In the caller's transaction; the push that follows it reads the notices again too.
   */
  function tell(companyId: string, wait: RunWaitRow, q: Pick<RunQuestionRow, 'id' | 'askedBy' | 'asked' | 'state'>): string[] {
    const told = runQuestionTold(q.state)
    if (told === null) return []
    const asked = memberAsked(q.asked)
    return write(companyId, told === 'open' ? (asked === null ? [] : [asked]) : itsPeople(companyId, wait), `run_question:${q.id}:${told}`)
  }

  /** Whoever goes on with the work, and stands in for them today. */
  function itsPeople(companyId: string, wait: RunWaitRow): string[] {
    const holder = holderOf(companyId, wait) ?? wait.userId
    return [holder, deps.stoodInFor(companyId, holder, clock.now())].filter((u): u is string => u !== null)
  }

  /** One notice each, about no record; its words are made when it is read (`noticeOf`). */
  function write(companyId: string, to: string[], dedupeKey: string): string[] {
    const users = [...new Set(to)]
    const createdAt = clock.now()
    companyData.forCompany(companyId).notifications.insert(users.map(userId => ({
      id: ids.newId(), userId, kind: 'run_question', recordId: '', recordVersion: 0, action: '', actorId: null, actorKind: 'ai' as const,
      dedupeKey, createdAt, readAt: null,
    })))
    return users
  }

  const local = (companyId: string, iso: string) => companyNow(Date.parse(iso), deps.timeZoneOf(companyId))

  /** Its person was told that no answer came: theirs to look at again, though the one asked may still answer. */
  const unanswered = (q: RunQuestionRow): boolean => q.state === 'open' && q.reminded > RUN_QUESTION_REMINDERS

  const remindersOf = (q: RunQuestionRow): RunQuestionReminders =>
    (q.state !== 'open' ? 'offered' : unanswered(q) ? 'unanswered' : q.remind ? 'on' : 'none')

  /** The members its person cannot ask next: no one is asked twice, nor whom the work is with. */
  const notTo = (member: Member, wait: RunWaitRow): string[] =>
    [...new Set([member.userId, wait.userId, ...companyData.forCompany(member.companyId).runQuestions.askedIn(wait.id).flatMap(a => memberAsked(a) ?? [])])]

  /** Whose apps read again, with the work's person's: the one asked, while the question is with them. */
  const withAsked = (q: RunQuestionRow): string[] => {
    const to = memberAsked(q.asked)
    return q.state === 'open' && to !== null ? [to] : []
  }

  /** Taken back by the member, the run is the AI's again: it stopped for another. Said on the card, done by `takeBack`. */
  const aiGoesOn = (member: Member, wait: RunWaitRow): boolean =>
    wait.userId !== member.userId && deps.startedByHappening(member.companyId, wait.runId) === null

  /** The name of whom a question names; null: nobody, or not known any more. */
  function nameOfAsked(asked: RunAsked): string | null {
    const member = memberAsked(asked)
    return member !== null ? deps.nameOf(member) : nameAsked(asked)
  }

  /** What a wait waits for, as the work's person sees it; null: nothing, or not theirs. */
  function viewFor(member: Member, wait: RunWaitRow): WaitingQuestionView | null {
    const q = companyData.forCompany(member.companyId).runQuestions.ofWait(wait.id)
    if (!q || q.state === 'answered' || !handles(member, wait)) return null
    const question = textFor(member, q, wait)
    const to = question === null && nameAsked(q.asked) !== null ? null : q.asked
    return {
      id: q.id, recordId: wait.recordId, workTitle: deps.workOf(member, wait.recordId)?.title ?? '', to, toName: nameOfAsked(to), state: q.state,
      canSend: q.state === 'proposed' && question !== null && canSend(member, q.asked, question),
      canCopy: question !== null && !namesHidden(member.companyId, member, deps.memberOf(member.companyId, memberAsked(q.asked) ?? ''), question),
      question, notTo: notTo(member, wait), aiGoesOn: aiGoesOn(member, wait), soFar: wait.userId === member.userId ? wait.soFar : null, createdAt: q.createdAt, sentAt: q.sentAt,
      reminders: remindersOf(q),
    }
  }

  /**
   * Shown to the one asked once it was sent, and only to them — while it names no folder closed to them since. Its person
   * goes on seeing it with them, and answers or takes it back.
   */
  const shownToAsked = (member: Member, q: RunQuestionRow): boolean => memberAsked(q.asked) === member.userId && q.question !== null && q.pressedBy !== null
    && !namesHidden(member.companyId, deps.memberOf(member.companyId, q.askedBy), member, q.question)

  /** What is with the member now, newest first. */
  function withThem(member: Member): Array<{ q: RunQuestionRow; wait: RunWaitRow; question: string }> {
    const handle = companyData.forCompany(member.companyId)
    return handle.runQuestions.openTo(member.userId, LIST_MAX).flatMap((q) => {
      const wait = handle.runWaits.byId(q.waitId)
      return wait && wait.state === 'waiting' && q.question !== null && shownToAsked(member, q) ? [{ q, wait, question: q.question }] : []
    })
  }

  /** The questions with the member now. */
  function askedOf(member: Member): AskedQuestionView[] {
    return withThem(member).flatMap(({ q, wait, question }) => {
      const work = deps.workOf(member, wait.recordId)
      return [{ id: q.id, from: q.askedBy, fromName: deps.nameOf(q.askedBy), question, work: work ? { id: wait.recordId, title: work.title } : null, sentAt: q.sentAt ?? q.createdAt }]
    })
  }

  /** Everything the member's works wait for, oldest first, however long it has been. */
  const waitedBy = (member: Member): WaitingQuestionView[] =>
    companyData.forCompany(member.companyId).runWaits.allWaiting().flatMap(wait => viewFor(member, wait) ?? [])

  /** The words of the reminder of a day: what is still with the member of what they were last reminded of that day; null: nothing. */
  function remindedNow(member: Member, day: string): { questionId: string; text: string } | null {
    const still = withThem(member).filter(({ q }) => q.remindedAt !== null && local(member.companyId, q.remindedAt).slice(0, 10) === day)
    const oldest = still.at(-1)?.q
    if (!oldest) return null
    return { questionId: oldest.id, text: still.length > 1 ? `AI からの質問が${still.length}件、返事を待っています` : `${calledPerson(deps.nameOf(oldest.askedBy))}の AI からの質問が、返事を待っています` }
  }

  function moved(companyId: string, q: RunQuestionRow, to: RunQuestionState, change: Parameters<ReturnType<CompanyDataSource['forCompany']>['runQuestions']['move']>[3]): void {
    if (!companyData.forCompany(companyId).runQuestions.move(q.id, q.state, to, change)) throw new Refused(over())
  }

  /**
   * The question leaves by its person's press, and the one asked is told. The apps that read again beside theirs. `seen`:
   * their card said that ACB reminds the one asked; of any other question it does not.
   */
  function send(member: Member, q: RunQuestionRow, wait: RunWaitRow, seen: { reminders?: unknown }): string[] {
    moved(member.companyId, q, 'open', { pressedBy: member.userId, sentAt: clock.now(), remind: seen.reminders === true })
    return tell(member.companyId, wait, { ...q, state: 'open' })
  }

  /**
   * Whom the AI named: it writes a member's id or a name in one place, so a name that is one member's is them (its person
   * sees the full name before pressing). null: several have it, and who they are is not said.
   */
  function whom(companyId: string, asked: RunAsked): { asked: RunAsked } | null {
    const name = nameAsked(asked)
    if (name === null) return { asked }
    if (deps.memberOf(companyId, name)) return { asked: { member: name } }
    const found = membersNamed(name, deps.membersOf(companyId).map(id => ({ id, name: deps.nameOf(id) })))
    return found.length > 1 ? null : { asked: found.length === 1 ? { member: found[0].id } : asked }
  }

  /** How many questions the AI of this run may still write; 0 while no app shows one (`RUN_QUESTIONS_APP_VERSION`). */
  const leftFor = (companyId: string, run: { id: string; subject: { kind: string }; step: string; revises?: string | null }): number =>
    (RUN_QUESTIONS_APP_VERSION === null || !runMayAsk(run) ? 0 : Math.max(0, RUN_QUESTIONS_PER_RUN - companyData.forCompany(companyId).runWaits.ofRun(run.id).length))

  return {
    leftFor,

    /** The AI writes a question: its turn ends and the question is kept, together. It goes to nobody until its person presses. */
    ask(member: Member, run: { id: string; generation: number }, body: unknown): Outcome<{ id: string }> {
      // While no app shows a question, nothing waits for one.
      if (RUN_QUESTIONS_APP_VERSION === null) return refuse('forbidden', NOT_WAITABLE.error, { code: NOT_WAITABLE.code })
      const parsed = parseAsk(body)
      const named = parsed && whom(member.companyId, parsed.to)
      if (parsed && !named) return refuse('bad-request', '同じ名前の人が複数います。記録で見た人の id にするか、名前なしにしてください', { code: 'QUESTION_WHICH_ONE' })
      const a = parsed && named && { ...parsed, to: named.asked }
      if (!a) return refuse('bad-request', `question is 1–${RUN_QUESTION_MAX} characters; nothing but to, question and soFar`, { code: 'QUESTION_INVALID' })
      const to = memberAsked(a.to)
      if (to !== null && (to === member.userId || !deps.memberOf(member.companyId, to))) return refuse('bad-request', 'その人には聞けません。ほかのメンバーか、ACB を使っていない人の名前にしてください', { code: TO_WHOM.code })
      const handle = companyData.forCompany(member.companyId)
      const asked = together(() => {
        if (handle.runWaits.ofRun(run.id).length >= RUN_QUESTIONS_PER_RUN) throw new Refused(refuse('conflict', `1つの仕事で聞けるのは${RUN_QUESTIONS_PER_RUN}回までです。担当者に任せてください`, { code: 'QUESTIONS_USED_UP' }))
        const entered = waits.enter(member, run, a)
        if (!entered.ok) throw new Refused(entered)
        const id = ids.newId()
        handle.runQuestions.propose({ id, waitId: entered.value.id, askedBy: member.userId, asked: a.to, question: a.question, createdAt: entered.value.createdAt })
        return { id, told: tell(member.companyId, entered.value, { id, askedBy: member.userId, asked: a.to, state: 'proposed' }) }
      })
      if (!asked.ok) return asked
      deps.changed(member.companyId, [...new Set([member.userId, ...asked.value.told])])
      return ok({ id: asked.value.id })
    },

    /** ［聞く］: the work's person read the question and sends it. `seen`: whom and what their screen showed, to the letter. */
    press(member: Member, by: By, id: unknown, seen: unknown): Outcome<{ state: 'open' }> {
      const pressed = byHand(by, () => {
        const { q, wait } = forPerson(member, id)
        if (q.state !== 'proposed') throw new Refused(over())
        const question = textFor(member, q, wait)
        if (question === null) throw new Refused(withheld())
        const s = (seen ?? {}) as { to?: unknown; question?: unknown; reminders?: unknown }
        const to = parseRunAsked(s.to)
        if (to === undefined || memberAsked(to) !== memberAsked(q.asked) || nameAsked(to) !== nameAsked(q.asked) || s.question !== question) throw new Refused(refuse('conflict', CHANGED.error, { code: CHANGED.code }))
        if (!canSend(member, q.asked, question)) throw new Refused(refuse('conflict', CANNOT_SEND.error, { code: CANNOT_SEND.code }))
        return send(member, q, wait, s)
      })
      if (!pressed.ok) return pressed
      deps.changed(member.companyId, [member.userId, ...pressed.value])
      return ok({ state: 'open' })
    },

    /**
     * ［聞く］ of another member, chosen by the work's person: the same words, as a new question of the same wait. Not while
     * one is with somebody. `seen`: whom they chose, and the question their screen showed, to the letter.
     */
    askAnother(member: Member, by: By, id: unknown, seen: unknown): Outcome<{ id: string }> {
      const s = (seen ?? {}) as { to?: unknown; question?: unknown; reminders?: unknown }
      const asked = parseRunAsked(s.to)
      const to = memberAsked(asked ?? null)
      if (asked === undefined || to === null) return refuse('bad-request', TO_WHOM.error, { code: TO_WHOM.code })
      const done = byHand(by, () => {
        const { q, wait } = forPerson(member, id)
        if (q.state === 'open') throw new Refused(over())
        const question = textFor(member, q, wait)
        if (question === null) throw new Refused(withheld())
        if (s.question !== question) throw new Refused(refuse('conflict', CHANGED.error, { code: CHANGED.code }))
        if (notTo(member, wait).includes(to)) throw new Refused(refuse('conflict', TO_WHOM.error, { code: TO_WHOM.code }))
        if (!canSend(member, asked, question)) throw new Refused(refuse('conflict', CANNOT_SEND_TO.error, { code: CANNOT_SEND_TO.code }))
        const { runQuestions } = companyData.forCompany(member.companyId)
        const next = ids.newId()
        runQuestions.propose({ id: next, waitId: wait.id, askedBy: q.askedBy, asked, question, createdAt: clock.now() })
        return { id: next, tell: send(member, runQuestions.byId(next)!, wait, s) }
      })
      if (!done.ok) return done
      deps.changed(member.companyId, [member.userId, ...done.value.tell])
      return ok({ id: done.value.id })
    },

    /** ［知らせを止める］: the one asked is reminded of it no more. The question stays with them, and waited for. */
    stopReminders(member: Member, by: By, id: unknown): Outcome<{ stopped: true }> {
      const done = byHand(by, () => {
        const { q } = forPerson(member, id)
        if (q.state !== 'open') throw new Refused(over())
        companyData.forCompany(member.companyId).runQuestions.stopReminding(q.id)
      })
      if (!done.ok) return done
      deps.changed(member.companyId, [member.userId])
      return ok({ stopped: true })
    },

    /**
     * The clock's part: whoever has not answered is told again, all their questions in one notice; after the last time, or
     * when the question is no longer theirs to see, its person is told that no answer came. The notices written.
     */
    remind(companyId: string): number {
      const now = local(companyId, clock.now())
      const holidays = deps.holidaysOf(companyId)
      const { runQuestions, runWaits } = companyData.forCompany(companyId)
      const told = transactions.run(() => {
        const people: string[] = []
        const again = new Map<string, RunQuestionRow[]>()
        for (const q of runQuestions.toRemind(RUN_QUESTION_REMINDERS)) {
          if (!questionReminderDue({ sentAt: local(companyId, q.sentAt!), remindedAt: q.remindedAt && local(companyId, q.remindedAt) }, now, holidays)) continue
          const wait = runWaits.byId(q.waitId)
          // Nobody to take the answer (its person left, the work is gone or nobody's): nothing is told or counted until there is.
          const holder = wait && deps.memberOf(companyId, holderOf(companyId, wait) ?? '')
          if (!wait || !holder || deps.workOf(holder, wait.recordId) === null || !waits.holding(companyId, wait)) continue
          const asked = deps.memberOf(companyId, memberAsked(q.asked) ?? '')
          if (q.reminded < RUN_QUESTION_REMINDERS && asked && shownToAsked(asked, q)) {
            again.set(asked.userId, [...again.get(asked.userId) ?? [], q])
            continue
          }
          for (let n = q.reminded; n <= RUN_QUESTION_REMINDERS; n++) runQuestions.remindedOnce(q.id, n, null)
          people.push(...write(companyId, itsPeople(companyId, wait), `run_question:${q.id}:late`))
        }
        for (const [userId, questions] of again) {
          // Today's was told, of whatever question, one that is over by now too: these wait for the next business day.
          const last = runQuestions.lastReminded(userId)
          if (last !== null && local(companyId, last).slice(0, 10) === now.slice(0, 10)) continue
          const at = clock.now()
          for (const q of questions) runQuestions.remindedOnce(q.id, q.reminded, at)
          people.push(...write(companyId, [userId], `run_question:${now.slice(0, 10)}:again`))
        }
        return people
      })
      if (told.length > 0) deps.changed(companyId, [...new Set(told)])
      return told.length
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
    handBack(member: Member, by: By, id: unknown, why: unknown): Outcome<{ state: 'unknown' | 'not_mine' }> {
      if (why !== 'unknown' && why !== 'not_mine') return refuse('bad-request', '「分からない」か「担当が違う」のどちらかを選んでください', { code: 'HAND_BACK_INVALID' })
      const handle = companyData.forCompany(member.companyId)
      const done = byHand(by, () => {
        const q = typeof id === 'string' ? handle.runQuestions.byId(id) : null
        const wait = q ? handle.runWaits.byId(q.waitId) : null
        if (!q || !wait || !shownToAsked(member, q)) throw new Refused(missing())
        if (q.state !== 'open' || wait.state !== 'waiting') throw new Refused(over())
        moved(member.companyId, q, why, {})
        return [wait.userId, ...tell(member.companyId, wait, { ...q, state: why })]
      })
      if (!done.ok) return done
      deps.changed(member.companyId, [...new Set([member.userId, ...done.value])])
      return ok({ state: why })
    },

    /**
     * ［自分で答える］: the work's person puts the answer in; the work goes on. `heard`: they asked by themselves, and it is
     * what the one asked told them; else their own words, or what they found out. `used` false, as in `answer`: the work
     * went on while they wrote.
     */
    answerSelf(member: Member, by: By, id: unknown, body: unknown): Outcome<{ used: boolean }> {
      const text = plainWords((body as { text?: unknown } | null)?.text, RUN_ANSWER_MAX)
      const heard = (body as { heard?: unknown } | null)?.heard ?? false
      if (text === null || typeof heard !== 'boolean') return refuse('bad-request', `答えは1〜${RUN_ANSWER_MAX}文字で書いてください`, { code: 'ANSWER_INVALID' })
      const done = byHand(by, () => {
        const found = forPerson(member, id, true)
        if (textFor(member, found.q, found.wait) === null) throw new Refused(withheld())
        // Nobody was named, or the work is the one asked's by now: there is no other to have heard it from.
        const told = heard && found.q.asked !== null && memberAsked(found.q.asked) !== member.userId
        moved(member.companyId, found.q, 'answered', { answer: text, answeredBy: member.userId, heard: told, answeredAt: clock.now() })
        return { used: waits.goOn(member.companyId, found.wait.id), tell: [member.userId, found.wait.userId, ...withAsked(found.q)] }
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
        if (!deps.givenUp(member.companyId, found.wait.runId) && aiGoesOn(member, found.wait)) waits.passOn(member.companyId, found.wait.runId)
        return [member.userId, ...withAsked(found.q)]
      })
      if (!done.ok) return done
      deps.changed(member.companyId, done.value)
      return ok({ takenBack: true })
    },

    /** After an entry of a record is written: the question of a turn the work has left is with nobody any more. */
    workMoved(companyId: string, entry: Parameters<RunWaits['workMoved']>[1]): void {
      const wait = transactions.run(() => waits.workMoved(companyId, entry))
      const q = wait && companyData.forCompany(companyId).runQuestions.ofWait(wait.id)
      // The work's readers hear of the entry itself; the one asked may not be one.
      if (q && withAsked(q).length > 0) deps.changed(companyId, withAsked(q))
    },

    /** What a run was started by is over: its question is with nobody any more. In that change's transaction. */
    turnOver(companyId: string, runId: string): void {
      const wait = waits.turnOver(companyId, runId)
      const q = wait && companyData.forCompany(companyId).runQuestions.ofWait(wait.id)
      if (wait) deps.changed(companyId, [...new Set([wait.userId, ...(q ? withAsked(q) : [])])])
    },

    /** What a work waits for, for its person; null: nothing, or not theirs. */
    waitedOn(member: Member, recordId: string): WaitingQuestionView | null {
      const wait = companyData.forCompany(member.companyId).runWaits.waitingOn(recordId)
      return wait && viewFor(member, wait)
    },

    askedOf,
    waitedBy,
    /** Both lists at once. */
    mine: (member: Member): MemberQuestions => ({ asked: askedOf(member), waiting: waitedBy(member) }),

    /**
     * The words of a notice of `tell`, for the member now, and the question it opens; null: it is no longer their turn, or
     * no longer theirs to see. Nothing of the work or the question is in them: they go on the lock screen.
     */
    noticeOf(member: Member, dedupeKey: string | null): { questionId: string; text: string } | null {
      const [, id = '', told = ''] = (dedupeKey ?? '').split(':')
      if (told === 'again') return remindedNow(member, id)
      const handle = companyData.forCompany(member.companyId)
      const q = handle.runQuestions.byId(id)
      const wait = q ? handle.runWaits.byId(q.waitId) : null
      if (!q || wait?.state !== 'waiting') return null
      if (told === 'late') {
        return unanswered(q) && memberAsked(q.asked) !== member.userId && viewFor(member, wait)?.id === id
          ? { questionId: id, text: `${calledPerson(nameOfAsked(q.asked))}から、AI の質問への返事がまだありません` } : null
      }
      if (runQuestionTold(q.state) !== told) return null
      // Once reminded of, the reminder stands in its place.
      if (told === 'open') return q.remindedAt === null && shownToAsked(member, q) ? { questionId: id, text: `${calledPerson(deps.nameOf(q.askedBy))}の AI からの質問です` } : null
      const now = viewFor(member, wait)
      if (now?.id !== id) return null
      if (now.question === null) return { questionId: id, text: 'AI の質問で、仕事が止まっています' }
      if (now.to === null) return { questionId: id, text: 'AI だけでは分からないことがあり、仕事が止まっています' }
      const to = calledPerson(now.toName)
      return { questionId: id, text: q.state === 'unknown' ? `AI の質問は、${to}には分からないとのことです` : q.state === 'not_mine' ? `AI の質問は、${to}の担当ではないとのことです` : `AI が${to}に聞きたいことがあります` }
    },

    /** What a claim hands on with a run that waited (`RunContinuation`); null: it never did. */
    continuationOf(member: Member, runId: string): RunContinuation | null {
      const handle = companyData.forCompany(member.companyId)
      const ended = handle.runWaits.ofRun(runId).filter(w => w.state !== 'waiting').map(w => ({ w, q: handle.runQuestions.ofWait(w.id) }))
      const last = ended.at(-1)?.w
      if (!last) return null
      // One given up on (［取り下げる］, or 「もう一度」 past it) has no answer to wait for: said, so that it is not asked again.
      const unanswered = ended.flatMap(({ w, q }) => (q && q.state !== 'answered' ? textFor(member, q, w) ?? [] : []))
      const gone = ended.filter(({ w, q }) => w.state === 'resolved' || q?.state === 'answered')
      const answers = gone.flatMap(({ w, q }) => {
        const question = q && textFor(member, q, w)
        if (!q || question === null || q.answer === null || !q.answeredBy || !q.answeredAt) return []
        // Another's words: by what the receiver sees now, whatever their writer sees by now. One's own are as written.
        if (q.answeredBy !== member.userId && namesHidden(member.companyId, null, member, q.answer)) return []
        const heardFrom = q.heard ? q.asked : null
        return [{ question, answer: q.answer, by: q.answeredBy, byName: deps.nameOf(q.answeredBy), heardFrom, heardFromName: nameOfAsked(heardFrom), at: q.answeredAt }]
      })
      return { soFar: last.userId === member.userId ? last.soFar : null, answers, unanswered, withheld: gone.length - answers.length }
    },
  }
}

export type RunQuestions = ReturnType<typeof createRunQuestions>
