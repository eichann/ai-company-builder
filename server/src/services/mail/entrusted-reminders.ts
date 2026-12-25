// これを外すと起きる事故：もう承認された人に、本人の名前で催促が届く。同じ催促が二度届く
/**
 * 任せた催促 (the rule: shared/core/entrusted-reminders.ts). The member is shown every text, colleague and time at once and
 * presses once (`entrust`). Then, when a round's time comes, someone looks at the thing outside (`startLook` → `answer`)
 * and, only if it still waits on a colleague who was shown, that round's text leaves in the member's name.
 *
 * - **An answer is the only thing that sends.** The clock (`sweep`) never does: it passes over the rounds whose time went by.
 * - **Judged three times by one function** (`judgeReminder`): when the answer comes, in the transaction that takes the
 *   round's one right to send (`waiting` → `sending`), and right before it leaves (`beforeSend`, no await after it).
 * - **At most once.** An answer nobody can read is `unknown`: never sent again, and the rounds after it stop.
 * - **Nothing goes quiet.** A round that did not go out and every end but the member's own `stop` are told in the same
 *   transaction (`tell`).
 *
 * - **What cannot be told now** (`unsure`) ends nothing and sends nothing: a round waits for it until its own end. Only right
 *   before it leaves, its one right taken, that round is over unsent (`not_sent`) and told; the next ones stay.
 *
 * How a message travels is `ReminderSender`'s. Never logged: texts, names, what was seen.
 */
import {
  judgeLook, judgePerson, ownerStop, reminderCanonical, reminderContentOf, reminderContentProblem, isReminderSubject, reminderWatched, reminderSaid, reminderTimeMs,
  renderedReminders, reminderNoticeText, REMINDER_CALM_HOLDS, REMINDER_LIMITS, REMINDER_REFUSALS,
  type ReminderContent, type ReminderEndReason, type ReminderHold, type ReminderNotice, type ReminderOwnerNow, type ReminderPerson, type ReminderVerdict, type Standing,
} from '../../../shared/core/entrusted-reminders'
import { provenNotSent, sendOutcomeOf, type SendFailureKind } from '../../../shared/core/send-outcome'
import type { Clock, IdGenerator } from '../../ports/clock'
import type { CompanyDataSource } from '../../ports/company-data'
import type { EntrustedReminderRow, ReminderPersonRow, ReminderRoundRow, ReminderSender, ReminderSendRow } from '../../ports/entrusted-reminders'
import { reminderToSend } from '../approved-content'
import type { Transactions } from '../../ports/transactions'
import { hashCanonical } from '../../lib/content-hash'
import { logError, logId } from '../../lib/error-log'

/** Far above any live send: one still `sending` after this was cut off by a stopped process. */
export const REMINDER_INTERRUPTED_MS = 15 * 60_000
/** Its texts are cleared this long after its end; the times, the people's ids and the results stay. */
export const REMINDER_TEXT_DAYS = 30
const PAGE = 200
const NOTICE_KEY = /^entrusted_reminder:([^:]{1,100}):(?:end:([a-z_]{1,40})|round:(\d{1,2})|person:([^:]{1,100}):([a-z_]{1,40}))$/
/** One notice per end, per round and per person left alone: its words are built when read (`noticeText`). */
const noticeKey = (reminderId: string, n: ReminderNotice) => `entrusted_reminder:${reminderId}:${n.of === 'end' ? `end:${n.why}` : n.of === 'person' ? `person:${n.member}:${n.why}` : `round:${n.round}`}`

export interface EntrustedReminderDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  ids: IdGenerator
  members: (companyId: string) => Array<{ userId: string; name: string | null }>
  /** The record as this member reads it now, with every field its type declares. `gone`: known not to be theirs to read; `unsure`: it cannot be told now. */
  readRecord: (companyId: string, userId: string, recordId: string) => ReminderOwnerNow['record']
  /** ACB would hear of an answer to this member (`heard`): without it a reminder could go to someone who answered. */
  hears: (companyId: string, userId: string) => ReminderOwnerNow['hears']
  timeZoneOf: (companyId: string) => string
  /** The company's own days off (`YYYY-MM-DD`). */
  holidaysOf: (companyId: string) => string[]
  sender: ReminderSender
  /** Keeps a notice for the member. Called inside the transaction of what it tells: it writes a row, and pushes nothing itself (an async one does not compile). */
  tell: (companyId: string, userId: string, notice: { reminderId: string; key: string; notice: ReminderNotice }) => undefined
}

/** The member, from their own session. */
export interface ReminderOwner { companyId: string; userId: string }

export interface ReminderPlan extends Pick<ReminderContent, 'title' | 'recordId' | 'subject' | 'subjectIn' | 'steps' | 'onlyOne' | 'times' | 'texts' | 'waitHours'> {
  /** The names of the record's fields the texts were written from; their values are read here, never given. */
  watched: string[]
}

/**
 * What a screen needs of the content: not where the sender reaches them, and of the watched fields their names alone — a
 * value may come from what this member reads no more. None: a change of what the texts were written from is not noticed,
 * and the screen says so.
 */
export type ReminderShown = Omit<ReminderContent, 'people' | 'watched'> & { people: Array<{ member: string; name: string | null }>; watched: string[] }
export type ReminderRoundView = ReminderRoundRow & { sends: Array<Pick<ReminderSendRow, 'step' | 'to' | 'nth' | 'state' | 'reason' | 'settledAt'>> }

export interface ReminderView {
  id: string
  recordId: string
  /** What is looked at outside now, also when it was known only after the press (`content.subject` null): the member compares it. */
  subject: string | null
  /** Null once the texts were cleared, or unless its record is known to be the owner's to read. */
  content: ReminderShown | null
  rounds: ReminderRoundView[]
  /** `turnSince`: whose turn it was when last seen, and since when. `quiet`: nothing more goes to them. */
  people: Array<ReminderPerson & { turnSince: string | null; quiet: { at: string; why: string } | null }>
  endedAt: string | null
  endReason: string | null
  endSaid: string | null
}

/** What an answer led to. `held` alone: nobody was reminded this time. */
export type AnswerResult =
  | { is: 'sends'; sends: Array<{ to: string; state: 'sent' | 'not_sent' | 'unknown' }>; held: ReminderHeld[] }
  | { is: 'held'; why: ReminderHold }
  | { is: 'ended'; why: string | null }
/** `to` null: somebody who was not shown, or could not be told apart. */
export interface ReminderHeld { to: string | null; why: ReminderHold }

/** `refused` is the word a caller decides by; `say` is for the member. */
export type ReminderAnswer<T> = { ok: true; value: T } | { ok: false; refused: keyof typeof REMINDER_REFUSALS | 'bad_plan'; say: string }
const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value })
const no = (refused: keyof typeof REMINDER_REFUSALS) => ({ ok: false as const, refused, say: REMINDER_REFUSALS[refused] })

export function createEntrustedReminders(deps: EntrustedReminderDeps) {
  const repo = (companyId: string) => deps.companyData.forCompany(companyId).entrustedReminders
  const isMember = (companyId: string, userId: string) => deps.members(companyId).some(m => m.userId === userId)
  const ownerNow = (companyId: string, r: EntrustedReminderRow): ReminderOwnerNow => ({
    member: isMember(companyId, r.userId), record: deps.readRecord(companyId, r.userId, r.recordId), hears: deps.hears(companyId, r.userId),
  })
  const shownOf = (c: ReminderContent): ReminderShown => ({ ...c, people: c.people.map(p => ({ member: p.member, name: p.name })), watched: Object.keys(c.watched) })
  const tell = (companyId: string, userId: string, reminderId: string, notice: ReminderNotice): void => { deps.tell(companyId, userId, { reminderId, key: noticeKey(reminderId, notice), notice }) }
  const own = (who: ReminderOwner, id: string) => {
    const r = repo(who.companyId).byId(id)
    return r && r.userId === who.userId ? r : null
  }
  /** What it says goes with its record: shown only to an owner who reads that now. */
  const viewOf = (companyId: string, r: EntrustedReminderRow): ReminderView => {
    const reads = deps.readRecord(companyId, r.userId, r.recordId).is === 'read'
    const content = reads ? reminderContentOf(r.content) : null
    const sends = repo(companyId).sends(r.id)
    return {
      id: r.id, recordId: r.recordId, subject: reads ? r.subject : null, content: content && shownOf(content),
      rounds: repo(companyId).rounds(r.id).map(t => ({ ...t, sends: sends.filter(x => x.round === t.round).map(({ step, to, nth, state, reason, settledAt }) => ({ step, to, nth, state, reason, settledAt })) })),
      people: repo(companyId).people(r.id).map(p => ({ step: p.step, member: p.member, turnSince: p.turn === 'on' ? p.since : null, quiet: p.quietAt === null || p.quietWhy === null ? null : { at: p.quietAt, why: p.quietWhy } })),
      endedAt: r.endedAt, endReason: r.endReason, endSaid: reads ? r.endSaid : null,
    }
  }

  /** Ends it once and, unless they did it or are gone, tells them. In the caller's transaction. */
  function end(companyId: string, r: EntrustedReminderRow, why: ReminderEndReason, silent = false, said: string | null = null): void {
    if (repo(companyId).end(r.id, why, said, deps.clock.now()) && why !== 'person' && why !== 'owner_gone' && !silent) {
      tell(companyId, r.userId, r.id, { of: 'end', why, ...(said === null ? {} : { said }) })
    }
  }
  /** What the member is told of a round that is over; null: all is as it should be. */
  const missedOf = (why: string | null, sends: ReadonlyArray<Pick<ReminderSendRow, 'state'>>): { what: 'skipped' | 'not_sent' | 'partly'; why: string } | null =>
    why === null || REMINDER_CALM_HOLDS.has(why) ? null
      : { what: sends.some(x => x.state !== 'not_sent') ? 'partly' : sends.length > 0 ? 'not_sent' : 'skipped', why }

  /** The round is over: told once when it reminded nobody, or not everybody, unless all is as it should be; and the end when it was the last. */
  function closeRound(companyId: string, r: EntrustedReminderRow, t: ReminderRoundRow): void {
    const sends = repo(companyId).sends(r.id).filter(x => x.round === t.round)
    const failed = sends.find(x => x.state === 'not_sent')
    const why = t.reason ?? (failed ? failed.reason ?? '' : sends.length > 0 ? null : r.subject === null ? 'no_subject' : 'not_looked')
    if (!repo(companyId).roundOver(r.id, t.round, why, deps.clock.now()) || r.endedAt !== null) return
    const last = repo(companyId).rounds(r.id).every(x => x.state === 'over')
    const missed = missedOf(why, sends)
    if (missed) tell(companyId, r.userId, r.id, { of: 'round', round: t.round, ...missed, last })
    if (last) end(companyId, r, 'rounds_over', missed !== null)
  }

  /** Nothing more to one person; the end when nobody is left. In the caller's transaction. */
  function quiet(companyId: string, r: EntrustedReminderRow, member: string, why: 'replied' | 'unsure_sent'): void {
    if (!repo(companyId).quiet(r.id, member, why, deps.clock.now())) return
    if (repo(companyId).people(r.id).every(p => p.quietAt !== null)) return end(companyId, r, why)
    tell(companyId, r.userId, r.id, { of: 'person', member, name: reminderContentOf(r.content)?.people.find(p => p.member === member)?.name ?? null, why })
  }

  /** Where the sender would reach `to` now; asked and not told is `unsure`. */
  const destinationOf = async (who: ReminderOwner, to: string) => {
    try {
      const at = await deps.sender.destination(who.companyId, who.userId, to)
      return at.is !== 'found' || at.destination !== '' ? at : { is: 'unsure' as const }
    } catch { return { is: 'unsure' as const } }
  }

  const stillStands = (who: ReminderOwner, c: Pick<ReminderContent, 'recordId' | 'watched'>) => ownerStop({
    member: isMember(who.companyId, who.userId), record: deps.readRecord(who.companyId, who.userId, c.recordId), hears: deps.hears(who.companyId, who.userId),
  }, c.watched) === null

  /** The content of a plan as the member is to see it, with the names of now; every person a member, none of them oneself. */
  async function contentOf(who: ReminderOwner, plan: ReminderPlan): Promise<ReminderAnswer<{ canonical: string; hash: string; content: ReminderContent }>> {
    const ready = await deps.sender.ready(who.companyId, who.userId).catch(() => 'unavailable' as const)
    const members = new Map(deps.members(who.companyId).map(m => [m.userId, m]))
    const record = deps.readRecord(who.companyId, who.userId, plan.recordId)
    if (!members.has(who.userId)) return no('not_found')
    if (record.is === 'gone') return no('no_record')
    if (ready === 'not-allowed') return no('not_allowed')
    const hears = deps.hears(who.companyId, who.userId)
    if (hears === 'no' || hears === 'off') return no(hears === 'off' ? 'hearing_off' : 'cannot_hear')
    if (ready !== 'ready' || record.is !== 'read' || hears !== 'yes') return no('cannot_check')
    const ids = [...new Set(plan.steps.flatMap(step => step.people.map(p => p.member)))]
    if (ids.some(id => id === who.userId || !members.has(id))) return no('not_colleague')
    if (plan.onlyOne && !record.onlyOne) return no('not_only_one')
    const watched = reminderWatched(plan.watched, record.fields)
    if (!watched || (plan.subjectIn !== null && !reminderWatched([plan.subjectIn], record.fields))) return no('no_such_field')
    const { title, recordId, subject, subjectIn, steps, onlyOne, times, texts, waitHours } = plan
    const given: ReminderContent = {
      title, recordId, subject, subjectIn, steps, onlyOne, times, texts, waitHours, timeZone: deps.timeZoneOf(who.companyId),
      people: ids.map(id => ({ member: id, name: members.get(id)!.name, destination: '' })), watched,
    }
    const problem = reminderContentProblem(given, deps.clock.nowMs(), deps.holidaysOf(who.companyId))
    if (problem) return { ok: false, refused: 'bad_plan', say: problem }
    for (const p of given.people) {
      const at = await destinationOf(who, p.member)
      if (at.is !== 'found') return no(at.is === 'none' ? 'unreachable' : 'cannot_check')
      p.destination = at.destination
    }
    const canonical = reminderCanonical(given)
    return ok({ canonical, hash: hashCanonical(canonical), content: reminderContentOf(canonical)! })
  }

  interface Look { id: string; startedAt: string; subject: string; standing: Standing }
  type Go = ReminderPerson & { nth: number }
  /** The judgement of the look now, for `round`. */
  const judge = (companyId: string, r: EntrustedReminderRow, c: ReminderContent, look: Look, round: ReminderRoundRow | null): ReminderVerdict => judgeLook({
    nowMs: deps.clock.nowMs(), holidays: deps.holidaysOf(companyId), owner: ownerNow(companyId, r), content: c, subject: r.subject, round, look,
  })
  /** The judgement of one person whose turn it is, in `round`; `own`: their claim in it is this very one. */
  function judgeOne(companyId: string, r: EntrustedReminderRow, c: ReminderContent, person: ReminderPersonRow, round: number, own: boolean) {
    const to = person.member
    const had = repo(companyId).sends(r.id).filter(x => x.to === to && x.step === person.step && x.state !== 'not_sent' && !(own && x.round === round)).length
    return judgePerson({
      nowMs: deps.clock.nowMs(), content: c, entrustedAt: r.entrustedAt, isMember: isMember(companyId, to), since: person.since ?? deps.clock.now(), quiet: person.quietAt !== null, had,
      lately: repo(companyId).remindedSince({ recordId: r.recordId, subject: r.subject }, to, new Date(deps.clock.nowMs() - REMINDER_LIMITS.gapMs).toISOString(), own ? { id: r.id, round } : undefined),
    })
  }
  const openRound = (companyId: string, id: string): ReminderRoundRow | null => {
    const now = deps.clock.nowMs()
    return repo(companyId).rounds(id).find(t => t.state === 'waiting' && now >= Date.parse(t.from) && now < Date.parse(t.until)) ?? null
  }
  const taken = (companyId: string, id: string, round: number) => new Set(repo(companyId).sends(id).filter(x => x.round === round).map(x => x.to))

  /** What the member would want to know of first. */
  const worst = (held: ReminderHeld[]): ReminderHold | null => held.find(h => !REMINDER_CALM_HOLDS.has(h.why))?.why ?? held[0]?.why ?? null

  type Step = { result: AnswerResult } | { round: ReminderRoundRow; content: ReminderContent; go: Go[]; held: ReminderHeld[] }
  /** Judges and carries out what is not a send: whose turn it is now, an end, or why not this time. In a transaction. */
  function decide(companyId: string, id: string, look: Look): Step {
    const r = repo(companyId).byId(id)
    const content = reminderContentOf(r?.content ?? null)
    if (!r || !content || r.endedAt !== null) return { result: { is: 'ended', why: r?.endReason ?? null } }
    // Another look began while this one was being carried out: what it sees counts.
    if (r.lookId !== look.id) return { result: { is: 'held', why: 'stale' } }
    const round = openRound(companyId, id)
    const v = judge(companyId, r, content, look, round)
    if (v.is === 'stop') {
      const { standing } = look
      end(companyId, r, v.why, false, (standing.is === 'done' || standing.is === 'cannot_go_on') && v.why === standing.is ? reminderSaid(standing.said) : null)
      return { result: { is: 'ended', why: v.why } }
    }
    const turns = v.is === 'waiting' ? v.turns : null
    if (turns) {
      // The first step at the first sight of anybody's turn: it was theirs when it was entrusted. Any later one began just now, as far as is known.
      const first = repo(companyId).people(id).every(p => p.since === null)
      repo(companyId).seeTurns(id, turns.now.map(p => ({ ...p, since: first && p.step === 0 ? r.entrustedAt : look.startedAt })))
    } else repo(companyId).turnsUnread(id)
    const stays = v.is === 'hold' ? v.why : v.hold
    if (stays !== null || !turns || !round) {
      const why = stays ?? 'not_now'
      if (round) repo(companyId).holdRound(id, round.round, why)
      return { result: { is: 'held', why } }
    }
    const go: Go[] = []
    const held: ReminderHeld[] = turns.strangers.map(why => ({ to: null, why }))
    const had = taken(companyId, id, round.round)
    const people = repo(companyId).people(id)
    for (const at of turns.now) {
      if (had.has(at.member) || go.some(g => g.member === at.member)) continue
      const j = judgeOne(companyId, r, content, people.find(p => p.step === at.step && p.member === at.member)!, round.round, false)
      if ('hold' in j) held.push({ to: at.member, why: j.hold })
      else go.push({ ...at, nth: j.nth })
    }
    const why = worst(held)
    repo(companyId).holdRound(id, round.round, why)
    return go.length > 0 ? { round, content, go, held } : { result: { is: 'held', why: why ?? 'not_now' } }
  }

  /** What became of one being sent. Settled already (the clock made it `unknown`): nothing more is done. */
  function settle(companyId: string, id: string, round: number, to: string, answer: { ok: true; ref: string | null } | { ok: false; kind: SendFailureKind; reason: string }): 'sent' | 'not_sent' | 'unknown' {
    return deps.transactions.run(() => {
      const outcome = sendOutcomeOf(answer)
      const state = outcome.state === 'sent' ? 'sent' as const : provenNotSent(outcome) ? 'not_sent' as const : 'unknown' as const
      const r = repo(companyId).byId(id)
      if (!r || !repo(companyId).settleSend(id, round, to, { state, reason: answer.ok ? null : answer.reason, sentRef: answer.ok ? answer.ref : null, at: deps.clock.now() })) return 'unknown'
      if (state === 'unknown') {
        // Also when it was stopped meanwhile: something may have reached them.
        if (r.endedAt === null) quiet(companyId, r, to, 'unsure_sent')
        else tell(companyId, r.userId, id, { of: 'end', why: 'unsure_sent' })
      } else if (state === 'not_sent') {
        const gone = r.endedAt === null ? ownerStop(ownerNow(companyId, r), reminderContentOf(r.content)?.watched ?? {}) : null
        if (gone) end(companyId, r, gone)
      }
      return state
    })
  }

  return {
    /** What the member's screen shows before the press, and its hash. Keeps nothing. */
    async show(who: ReminderOwner, plan: ReminderPlan): Promise<ReminderAnswer<{ hash: string; content: ReminderShown; rendered: ReturnType<typeof renderedReminders> }>> {
      const c = await contentOf(who, plan)
      if (!c.ok) return c
      // The sender was asked in between: what was read before that is answered only while it still stands.
      return stillStands(who, c.value.content) ? ok({ hash: c.value.hash, content: shownOf(c.value.content), rendered: renderedReminders(c.value.content) }) : no('changed')
    },

    /** The member's one press on what they were shown. `pressId`: the app's id of the press; again, it is the same reminder. */
    async entrust(who: ReminderOwner, plan: ReminderPlan, press: { shownHash: string; pressId: string }): Promise<ReminderAnswer<ReminderView>> {
      if (!/^[A-Za-z0-9_-]{8,100}$/.test(press.pressId)) return no('bad_press')
      const r = repo(who.companyId)
      const kept = (): ReminderAnswer<ReminderView> | null => {
        const before = r.byPress(who.userId, press.pressId)
        return before && (before.hash === press.shownHash ? ok(viewOf(who.companyId, before)) : no('changed'))
      }
      const already = kept()
      if (already) return already
      const c = await contentOf(who, plan)
      if (!c.ok) return c
      return deps.transactions.run((): ReminderAnswer<ReminderView> => {
        const meanwhile = kept()
        if (meanwhile) return meanwhile
        // The sender was asked in between: nothing it was made from may have ended or changed.
        if (!stillStands(who, c.value.content)) return no('changed')
        if (c.value.hash !== press.shownHash) return no('changed')
        const { recordId, subject, timeZone } = c.value.content
        const at = (local: string) => new Date(reminderTimeMs(local, timeZone)).toISOString()
        const rounds = c.value.content.times.map(t => ({ from: at(t.from), until: at(t.until) }))
        const id = deps.ids.newId()
        const made = r.insert({ id, userId: who.userId, pressId: press.pressId, recordId, subject, content: c.value.canonical, hash: c.value.hash, entrustedAt: deps.clock.now(), texts: c.value.content.texts.length }, rounds,
          c.value.content.steps.flatMap((step, i) => step.people.map(p => ({ step: i, member: p.member }))))
        if (!made) return no('in_force')
        return ok(viewOf(who.companyId, r.byId(id)!))
      })
    },

    /** The member's own, newest first: in force, and ended while their texts are kept. */
    listOwn(who: ReminderOwner): ReminderView[] {
      return repo(who.companyId).recentOf(who.userId, new Date(deps.clock.nowMs() - REMINDER_TEXT_DAYS * 86_400_000).toISOString()).map(r => viewOf(who.companyId, r))
    },

    /** A notice's words for `member` now, or null: not theirs, or not what became of it. Its title only while its record is theirs to read. */
    noticeText(who: ReminderOwner, key: string | null): string | null {
      const [, id = '', why, round, person, left] = NOTICE_KEY.exec(key ?? '') ?? []
      const r = own(who, id)
      if (!r) return null
      const seen = viewOf(who.companyId, r)
      const title = seen.content?.title ?? null
      if (why !== undefined) {
        // One that may have arrived is told also when they had stopped it themselves meanwhile.
        if (r.endReason !== why && !(why === 'unsure_sent' && seen.rounds.some(t => t.sends.some(x => x.state === 'unknown')))) return null
        return reminderNoticeText({ of: 'end', why: why as ReminderEndReason, ...(r.endReason === why && seen.endSaid !== null ? { said: seen.endSaid } : {}) }, title)
      }
      if (person !== undefined) {
        if ((left !== 'replied' && left !== 'unsure_sent') || !seen.people.some(p => p.member === person && p.quiet?.why === left)) return null
        return reminderNoticeText({ of: 'person', member: person, name: seen.content?.people.find(p => p.member === person)?.name ?? null, why: left }, title)
      }
      const t = seen.rounds.find(x => x.round === Number(round))
      const missed = t && t.state === 'over' ? missedOf(t.reason, t.sends) : null
      return !t || !missed ? null : reminderNoticeText({ of: 'round', round: t.round, ...missed, last: r.endedAt !== null || seen.rounds.every(x => x.state === 'over') }, title)
    },

    /** What is looked at outside, when it was not known at the press (its number came afterwards). Once: it never moves to another thing.
     * The answer names the one that stands, for the member to compare with what they were given outside. */
    setSubject(who: ReminderOwner, id: string, subject: string): ReminderAnswer<ReminderView> {
      const r = own(who, id)
      if (!r || r.endedAt !== null) return no('not_found')
      if (!isReminderSubject(subject)) return no('bad_subject')
      if (r.subject !== subject && !repo(who.companyId).setSubject(id, subject)) return no('subject_fixed')
      return ok(viewOf(who.companyId, own(who, id)!))
    },

    /** Stops it, at any time. A round already on its way cannot be called back (`rounds` says so: `sending`). */
    stop(who: ReminderOwner, id: string): ReminderAnswer<ReminderView> {
      return deps.transactions.run((): ReminderAnswer<ReminderView> => {
        const r = own(who, id)
        if (!r) return no('not_found')
        end(who.companyId, r, 'person')
        return ok(viewOf(who.companyId, own(who, id)!))
      })
    },

    /** A look at the thing begins now, by the server's clock. The newest look is the one whose answer counts. */
    startLook(who: ReminderOwner, id: string): ReminderAnswer<{ lookId: string }> {
      if (!own(who, id)) return no('not_found')
      // Nothing newer is seen while one is on its way: it goes by the look that let it.
      if (repo(who.companyId).sends(id).some(t => t.state === 'sending')) return no('sending')
      const lookId = deps.ids.newId()
      return repo(who.companyId).startLook(id, lookId, deps.clock.now()) ? ok({ lookId }) : no('not_found')
    },

    /** What the look saw. Taken once; it may send, in the round whose time it is, to each whose turn it is. */
    async answer(who: ReminderOwner, id: string, lookId: string, seen: { subject: string; standing: Standing }): Promise<ReminderAnswer<AnswerResult>> {
      const { companyId } = who
      const first = deps.transactions.run((): ReminderAnswer<Step & { look: Look }> => {
        const r = own(who, id)
        if (!r) return no('not_found')
        if (r.lookStartedAt === null || !repo(companyId).takeAnswer(id, lookId)) return no('look_over')
        // A copy: what was judged is what is judged again.
        const look: Look = { id: lookId, startedAt: r.lookStartedAt, subject: seen.subject, standing: structuredClone(seen.standing) }
        return ok({ ...decide(companyId, id, look), look })
      })
      if (!first.ok) return first
      if ('result' in first.value) return ok(first.value.result)
      const { look, content, round: { round } } = first.value
      const ready = await deps.sender.ready(companyId, who.userId).catch(() => 'unavailable' as const)
      if (ready === 'not-allowed') {
        return deps.transactions.run((): ReminderAnswer<AnswerResult> => {
          const step = decide(companyId, id, look)
          if ('result' in step) return ok(step.result)
          end(companyId, repo(companyId).byId(id)!, 'not_allowed')
          return ok({ is: 'ended', why: 'not_allowed' })
        })
      }

      const sends: Array<{ to: string; state: 'sent' | 'not_sent' | 'unknown' }> = []
      let { held } = first.value
      for (const { member: to } of first.value.go) {
        const { destination } = content.people.find(p => p.member === to)!
        const reach = ready === 'ready' ? await destinationOf(who, to) : { is: 'unsure' as const }
        const claimed = deps.transactions.run((): Step | (Go & { is: 'go' }) => {
          // Judged again, whole: whatever was awaited, what let it may be gone.
          const step = decide(companyId, id, look)
          if ('result' in step) return step
          const go = step.go.find(g => g.member === to)
          if (step.round.round !== round || !go) return step
          if (reach.is !== 'found' || reach.destination !== destination) {
            const why = reach.is === 'none' || reach.is === 'found' ? 'destination_changed' : 'unavailable'
            repo(companyId).holdRound(id, round, why)
            return { ...step, held: [...step.held, { to, why }] }
          }
          if (!repo(companyId).claimSend(id, { round, to, step: go.step, nth: go.nth, lookId: look.id, at: deps.clock.now() })) return step
          // Somebody else is still without theirs: were this cut off here, the round would say so when it passes.
          if (step.go.length > 1) repo(companyId).holdRound(id, round, 'unavailable')
          return { is: 'go', ...go }
        })
        if ('result' in claimed) {
          if (sends.length === 0) return ok(claimed.result)
          // Those still to come are not forgotten: the round stays open for them, and is told of when it passes.
          if (claimed.result.is === 'held') held = [...held, { to, why: claimed.result.why }]
          break
        }
        if (!('is' in claimed)) { held = [...held.filter(h => h.to !== to), ...claimed.held.filter(h => h.to === to)]; continue }

        // Built by the gate from what was entrusted alone: its text to this person, and where they were shown to be reached.
        const message = reminderToSend(deps.companyData, companyId, { reminderId: id, round, to })
        /** This very claim still stands, and all that let it still holds. */
        const beforeSend = () => {
          const r = repo(companyId).byId(id)
          const mine = repo(companyId).sends(id).find(x => x.round === round && x.to === to)
          const now = repo(companyId).rounds(id).find(t => t.round === round)
          if (!r || r.endedAt !== null || now?.state !== 'waiting' || mine?.state !== 'sending' || mine.lookId !== look.id) return false
          const v = judge(companyId, r, content, look, now)
          const person = repo(companyId).people(id).find(p => p.step === claimed.step && p.member === to)
          if (v.is !== 'waiting' || v.hold !== null || !v.turns?.now.some(p => p.step === claimed.step && p.member === to) || person?.turn !== 'on') return false
          const j = judgeOne(companyId, r, content, person, round, true)
          return 'nth' in j && j.nth === claimed.nth
        }
        let answer: Awaited<ReturnType<ReminderSender['send']>>
        if (message === null) answer = { ok: false, kind: 'not-sent', reason: 'no-text' }
        else {
          try {
            answer = await deps.sender.send(companyId, who.userId, message, { beforeSend })
          } catch (err) {
            logError('entrusted-reminders', 'send threw', err, { reminder: logId(id) })
            answer = { ok: false, kind: 'unknown', reason: 'error' }
          }
        }
        sends.push({ to, state: settle(companyId, id, round, to, answer) })
      }
      return deps.transactions.run((): ReminderAnswer<AnswerResult> => {
        const r = repo(companyId).byId(id)!
        const t = repo(companyId).rounds(id).find(x => x.round === round)
        if (r.endedAt === null && t?.state === 'waiting') {
          const reason = worst(held)
          // Everyone whose turn it is had theirs, or needs none now: the round is over before its time.
          if (sends.length > 0 && (reason === null || REMINDER_CALM_HOLDS.has(reason))) closeRound(companyId, r, { ...t, reason: null })
          // One judged later was fine: that does not hide who went without.
          else repo(companyId).holdRound(id, round, reason)
        }
        return sends.length > 0 ? ok({ is: 'sends', sends, held }) : ok({ is: 'held', why: worst(held) ?? 'not_now' })
      })
    },

    /**
     * Someone wrote to the member, from the place `destination` (the sender's own terms, as in `ReminderSender`): nothing more goes to them of what reached them already. What they wrote is not read, so a
     * message about something else does it too; the member is told and may entrust it again.
     */
    heard(companyId: string, userId: string, destination: string): void {
      deps.transactions.run(() => {
        for (const r of repo(companyId).liveOf(userId)) {
          const sends = repo(companyId).sends(r.id)
          for (const { member } of reminderContentOf(r.content)?.people.filter(p => p.destination === destination) ?? []) {
            if (sends.some(t => t.to === member)) quiet(companyId, r, member, 'replied')
          }
        }
      })
    },

    /** In the transaction that takes them out of the company: invited back, nothing they had entrusted goes on. */
    ownerLeft(companyId: string, userId: string): void {
      for (const r of repo(companyId).liveOf(userId)) end(companyId, r, 'owner_gone')
    },

    /** The company's data was put back from a copy: what was sent after it is not known here any more, so nothing goes on. */
    stopAfterRestore(companyId: string): void {
      deps.transactions.run(() => {
        for (let page = repo(companyId).live('', PAGE); page.length > 0; page = repo(companyId).live(page[page.length - 1].id, PAGE)) {
          for (const r of page) end(companyId, r, 'restored')
        }
      })
    },

    /** The clock's part: sends nothing. Rounds whose time went by, sends cut off, owners who may not go on, old texts. */
    sweep(companyId: string): void {
      const now = deps.clock.nowMs()
      // One that cannot be carried out never keeps the others from being looked at; it is tried again next time.
      const each = (id: string, run: () => void) => {
        try { run() } catch (err) { logError('entrusted-reminders', 'sweep of one failed', err, { reminder: logId(id) }) }
      }
      for (const cut of repo(companyId).sendingBefore(new Date(now - REMINDER_INTERRUPTED_MS).toISOString(), PAGE)) {
        each(cut.id, () => { settle(companyId, cut.id, cut.round, cut.to, { ok: false, kind: 'unknown', reason: 'interrupted' }) })
      }
      for (let page = repo(companyId).live('', PAGE); page.length > 0; page = repo(companyId).live(page[page.length - 1].id, PAGE)) {
        for (const { id } of page) {
          each(id, () => deps.transactions.run(() => {
            const r = repo(companyId).byId(id)
            if (!r || r.endedAt !== null) return
            const gone = ownerStop(ownerNow(companyId, r), reminderContentOf(r.content)?.watched ?? {})
            if (gone) return end(companyId, r, gone)
            const onTheWay = new Set(repo(companyId).sends(id).filter(x => x.state === 'sending').map(x => x.round))
            for (const t of repo(companyId).rounds(id)) if (t.state === 'waiting' && now >= Date.parse(t.until) && !onTheWay.has(t.round)) closeRound(companyId, r, t)
          }))
        }
      }
      repo(companyId).clearContent(new Date(now - REMINDER_TEXT_DAYS * 86_400_000).toISOString(), deps.clock.now())
    },
  }
}

export type EntrustedReminders = ReturnType<typeof createEntrustedReminders>
