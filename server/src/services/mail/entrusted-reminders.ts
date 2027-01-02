// これを外すと起きる事故：もう承認された人に、本人の名前で催促が届く。同じ催促が二度届く
/**
 * 任せた催促 (the rule: shared/core/entrusted-reminders.ts). The member is shown every text, colleague and time at once and
 * presses once (`entrust`); of a searched one (SEARCHED_READING) the texts and times alone, and each colleague a look names
 * is told to them before anything leaves to that one (`announce`). Then, when a round's time comes, someone looks at the thing outside (`startLook` → `answer`)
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
  judgeLook, judgePerson, ownerStop, sameReading, reminderCanonical, reminderContentOf, reminderContentProblem, isReminderSubject, reminderWatched, reminderSaid, reminderTimeMs,
  remindedOf, renderedReminders, sameSubject, isSearched, namedIn, firstSendAt, REMINDER_PERSON_ENDS, reminderNoticeText, REMINDER_CALM_HOLDS, REMINDER_LIMITS, REMINDER_REFUSALS,
  type ReminderContent, type ReminderEndReason, type ReminderHold, type ReminderNotice, type ReminderOwnerNow, type ReminderPerson, type ReminderPersonEnd, type ReminderRoster, type ReminderVerdict, type Standing,
} from '../../../shared/core/entrusted-reminders'
import { companyNow } from '../../../shared/core/calendar'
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
const NOTICE_KEY = /^entrusted_reminder:([^:]{1,100}):(?:end:([a-z_]{1,40})|round:(\d{1,2})|person:([^:]{1,100}):([a-z_]{1,40}):(\d{1,3})\.(\d{1,4}))$/
/** One notice per end, per round and per turn of a person left alone: its words are built when read (`noticeText`). */
const noticeKey = (reminderId: string, n: ReminderNotice) => `entrusted_reminder:${reminderId}:${n.of === 'end' ? `end:${n.why}` : n.of === 'person' ? `person:${n.member}:${n.why}:${n.step}.${n.turnNo}` : n.of === 'to' ? `person:${n.member}:${n.what}:0.${n.n}` : `round:${n.round}`}`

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

export interface ReminderPlan extends Pick<ReminderContent, 'title' | 'recordId' | 'subject' | 'subjectIn' | 'reading' | 'site' | 'steps' | 'onlyOne' | 'times' | 'texts' | 'waitHours'> {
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
  /** `turnSince`: whose turn it was when last seen, and since when. `quiet`: nothing more goes to them. `from`: of a searched one, the first instant one may leave for them. */
  people: Array<ReminderPerson & { turnSince: string | null; quiet: { at: string; why: string } | null; from?: string | null }>
  /** When it was last looked at and an answer came, and from when the next one may leave. */
  lastLookAt: string | null
  nextAt: string | null
  endedAt: string | null
  endReason: string | null
  endSaid: string | null
}

/** What an answer led to. `held` alone: nobody was reminded this time. */
export type AnswerResult =
  | { is: 'sends'; sends: Array<{ to: string; state: 'sent' | 'not_sent' | 'unknown' }>; held: ReminderHeld[] }
  | { is: 'held'; why: ReminderHold }
  | { is: 'ended'; why: string | null }
export interface ReminderHeld { to: string; why: ReminderHold }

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
  /** A searched one's people stand in no content: shown as one step of those seen so far, as released apps read it. */
  const withSeen = (shown: ReminderShown, rows: ReminderPersonRow[]): ReminderShown => (!isSearched(shown) || rows.length === 0 ? shown : {
    ...shown,
    steps: [{ number: null, name: '相手', asks: 'all', chosen: null, people: rows.map(p => ({ member: p.member, seenAs: p.name ?? '' })) }],
    people: rows.map(p => ({ member: p.member, name: p.name })),
  })
  const rosterOf = (companyId: string, self: string): ReminderRoster => ({ self, members: deps.members(companyId) })
  const tell = (companyId: string, userId: string, reminderId: string, notice: ReminderNotice): void => { deps.tell(companyId, userId, { reminderId, key: noticeKey(reminderId, notice), notice }) }
  const own = (who: ReminderOwner, id: string) => {
    const r = repo(who.companyId).byId(id)
    return r && r.userId === who.userId ? r : null
  }
  /** What it says goes with its record: shown only to an owner who reads that now. */
  const viewOf = (companyId: string, r: EntrustedReminderRow): ReminderView => {
    const reads = deps.readRecord(companyId, r.userId, r.recordId).is === 'read'
    const content = reads ? reminderContentOf(r.content) : null
    const sends = reads ? repo(companyId).sends(r.id) : []
    const waiting = r.endedAt === null ? repo(companyId).rounds(r.id).find(t => t.state === 'waiting') : undefined
    return {
      id: r.id, recordId: r.recordId, subject: reads ? r.subject : null, content: content && withSeen(shownOf(content), repo(companyId).people(r.id)),
      rounds: repo(companyId).rounds(r.id).map(t => ({ ...t, sends: sends.filter(x => x.round === t.round).map(({ step, to, nth, state, reason, settledAt }) => ({ step, to, nth, state, reason, settledAt })) })),
      lastLookAt: r.lookAnswered ? r.lookStartedAt : null, nextAt: waiting?.from ?? null,
      people: (reads ? repo(companyId).people(r.id) : []).map(p => ({
        step: p.step, member: p.member, turnSince: p.turn === 'on' ? p.since : null, quiet: p.quietAt === null || p.quietWhy === null ? null : { at: p.quietAt, why: p.quietWhy },
        ...(content && isSearched(content) ? { from: r.endedAt === null && p.turn === 'on' && p.since && p.quietAt === null ? firstSendAt(repo(companyId).rounds(r.id), p.since, content.waitHours) : null } : {}),
      })),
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
    // One that failed is not hidden by another whose turn is only a little later.
    const why = (failed && t.reason !== null && REMINDER_CALM_HOLDS.has(t.reason) ? null : t.reason) ?? (failed ? failed.reason ?? '' : sends.length > 0 ? null : r.subject === null ? 'no_subject' : 'not_looked')
    if (!repo(companyId).roundOver(r.id, t.round, why, deps.clock.now()) || r.endedAt !== null) return
    const last = repo(companyId).rounds(r.id).every(x => x.state === 'over')
    const missed = missedOf(why, sends)
    // Nobody looked again and again: told of the first and the last, and the list shows them all.
    const again = why === 'not_looked' && repo(companyId).rounds(r.id).some(x => x.round === t.round - 1 && x.state === 'over' && x.reason === 'not_looked')
    if (missed && (last || !again)) tell(companyId, r.userId, r.id, { of: 'round', round: t.round, ...missed, last })
    if (last) end(companyId, r, 'rounds_over', missed !== null)
  }

  const tellOf = (companyId: string, r: EntrustedReminderRow, p: Pick<ReminderPersonRow, 'member' | 'step' | 'turnNo'>, why: ReminderPersonEnd) =>
    tell(companyId, r.userId, r.id, { of: 'person', member: p.member, name: nameOf(companyId, r, p.member), why, step: p.step, turnNo: p.turnNo })
  /** As the member knows them: what was shown at the press, or told when they were first seen. */
  const nameOf = (companyId: string, r: EntrustedReminderRow, member: string): string | null =>
    reminderContentOf(r.content)?.people.find(x => x.member === member)?.name ?? repo(companyId).people(r.id).find(x => x.member === member)?.name ?? null
  /**
   * Nothing more to one person; the end when nobody is left. In the caller's transaction. An answer is of the steps they
   * were reminded in, not of a later one of theirs; one that may have arrived stops every step.
   */
  function quiet(companyId: string, r: EntrustedReminderRow, member: string, why: 'replied' | 'unsure_sent'): void {
    const reached = new Set(repo(companyId).sends(r.id).filter(x => x.to === member && x.state !== 'not_sent').map(x => x.step))
    const theirs = repo(companyId).people(r.id).filter(p => p.member === member && p.quietAt === null && (why === 'unsure_sent' || reached.has(p.step)))
    if (theirs.length === 0) return
    for (const p of theirs) repo(companyId).quiet(r.id, p, why, deps.clock.now())
    // Of a searched one nobody knows who comes next: it goes on looking, and they stay left in peace.
    const content = reminderContentOf(r.content)
    if (!(content && isSearched(content)) && repo(companyId).people(r.id).every(p => p.quietAt !== null)) return end(companyId, r, why)
    tellOf(companyId, r, theirs[theirs.length - 1], why)
  }

  /** Where the sender would reach `to` now; asked and not told is `unsure`. */
  const destinationOf = async (who: ReminderOwner, to: string) => {
    try {
      const at = await deps.sender.destination(who.companyId, who.userId, to)
      return at.is !== 'found' || at.destination !== '' ? at : { is: 'unsure' as const }
    } catch { return { is: 'unsure' as const } }
  }

  const stillStands = (who: ReminderOwner, c: Pick<ReminderContent, 'recordId' | 'watched'>, unmade = false) => ownerStop({
    member: isMember(who.companyId, who.userId), record: recordFor(who, c.recordId, unmade), hears: deps.hears(who.companyId, who.userId),
  }, c.watched) === null

  /** The record keeps another number already. None kept yet is fine: it is compared again before anything leaves. */
  const otherInRecord = (who: ReminderOwner, recordId: string, field: string | null, subject: string): boolean => {
    const record = deps.readRecord(who.companyId, who.userId, recordId)
    const kept = field === null || record.is !== 'read' ? null : record.fields[field] ?? null
    return kept !== null && kept !== '' && !sameSubject(kept, subject)
  }

  /**
   * The member has one in force of this number that may be the same thing: on the same site, or either of the two
   * names no site. Two that both name none are told apart by their records alone.
   */
  const heldElsewhere = (who: ReminderOwner, subject: string | null, site: string | undefined, but?: string): boolean =>
    subject !== null && repo(who.companyId).liveOf(who.userId).some(x => {
      if (x.id === but || x.subject?.trim() !== subject.trim()) return false
      const other = reminderContentOf(x.content)?.site
      return site === undefined ? other !== undefined : other === undefined || other === site
    })
  /** `unmade`: asked before the やること of a chase is made (`show` alone): there is no record to read yet. */
  const recordFor = (who: ReminderOwner, recordId: string, unmade: boolean): ReminderOwnerNow['record'] =>
    unmade ? { is: 'read', fields: {}, onlyOne: false } : deps.readRecord(who.companyId, who.userId, recordId)

  /** The content of a plan as the member is to see it, with the names of now; every person a member, none of them oneself. */
  async function contentOf(who: ReminderOwner, plan: ReminderPlan, unmade = false): Promise<ReminderAnswer<{ canonical: string; hash: string; content: ReminderContent }>> {
    const ready = await deps.sender.ready(who.companyId, who.userId).catch(() => 'unavailable' as const)
    const members = new Map(deps.members(who.companyId).map(m => [m.userId, m]))
    const record = recordFor(who, plan.recordId, unmade)
    if (!members.has(who.userId)) return no('not_found')
    if (record.is === 'gone') return no('no_record')
    if (ready === 'not-allowed') return no('not_allowed')
    const hears = deps.hears(who.companyId, who.userId)
    if (hears === 'no' || hears === 'off') return no(hears === 'off' ? 'hearing_off' : 'cannot_hear')
    if (ready !== 'ready' || record.is !== 'read' || hears !== 'yes') return no('cannot_check')
    const ids = [...new Set(plan.steps.flatMap(step => step.people.flatMap(p => p.member ?? [])))]
    if (ids.some(id => id === who.userId || !members.has(id))) return no('not_colleague')
    if (plan.onlyOne && !record.onlyOne) return no('not_only_one')
    const watched = reminderWatched(plan.watched, record.fields)
    if (!watched || (plan.subjectIn !== null && !reminderWatched([plan.subjectIn], record.fields))) return no('no_such_field')
    if (plan.subject !== null && otherInRecord(who, plan.recordId, plan.subjectIn, plan.subject)) return no('other_subject')
    if (heldElsewhere(who, plan.subject, plan.site)) return no('same_thing')
    const { title, recordId, subject, subjectIn, reading, site, steps, onlyOne, times, texts, waitHours } = plan
    const given: ReminderContent = {
      title, recordId, subject, subjectIn, ...(reading === undefined ? {} : { reading }), ...(site === undefined ? {} : { site }), steps, onlyOne, times, texts, waitHours, timeZone: deps.timeZoneOf(who.companyId),
      people: [...new Set(remindedOf(steps).map(p => p.member))].map(id => ({ member: id, name: members.get(id)!.name, destination: '' })), watched,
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

  /** `found`: where each one a searched page names is reached now, asked before the transaction; `missing`: why one is not. */
  interface Look { id: string; startedAt: string; subject: string; standing: Standing; askedBy?: string | null; found: Map<string, string>; missing: ReminderHold | null }
  type Go = ReminderPerson & { turnNo: number; nth: number }
  /** The last round anything was seen in found it nowhere, and no look has seen anybody's turn since. */
  function missedBefore(companyId: string, id: string, round: ReminderRoundRow | null): boolean {
    if (repo(companyId).people(id).some(p => p.turn === 'on')) return false
    const before = repo(companyId).rounds(id).filter(t => (t.state === 'over' || t.reason !== null) && t.round < (round?.round ?? Infinity) && t.reason !== 'unsure' && t.reason !== 'not_looked')
    return before.at(-1)?.reason === 'not_found'
  }
  /** The judgement of the look now, for `round`. */
  const judge = (companyId: string, r: EntrustedReminderRow, c: ReminderContent, look: Look, round: ReminderRoundRow | null): ReminderVerdict => judgeLook({
    nowMs: deps.clock.nowMs(), holidays: deps.holidaysOf(companyId), owner: ownerNow(companyId, r), content: c, subject: r.subject, round, look, missedBefore: missedBefore(companyId, r.id, round),
    roster: rosterOf(companyId, r.userId),
  })
  const reachedSends = (companyId: string, id: string, member: string) => repo(companyId).sends(id).filter(x => x.to === member && x.state !== 'not_sent')
  /** The judgement of one person whose turn it is, in `round`; `own`: their claim in it is this very one. */
  function judgeOne(companyId: string, r: EntrustedReminderRow, c: ReminderContent, person: ReminderPersonRow, round: number, own: boolean) {
    const to = person.member
    // Nobody confirmed a searched one's people: one of them gets no more than the texts in all, however often the turn comes back.
    const searched = isSearched(c)
    const had = reachedSends(companyId, r.id, to).filter(x => (searched || (x.step === person.step && x.turnNo === person.turnNo)) && !(own && x.round === round)).length
    return judgePerson({
      nowMs: deps.clock.nowMs(), content: c, entrustedAt: searched ? null : r.entrustedAt, isMember: isMember(companyId, to), since: person.since ?? deps.clock.now(), quiet: person.quietAt !== null, had,
      lately: repo(companyId).remindedSince({ recordId: r.recordId, subject: r.subject }, to, new Date(deps.clock.nowMs() - REMINDER_LIMITS.gapMs).toISOString(), own ? { id: r.id, round } : undefined),
    })
  }
  /** Read otherwise than entrusted. Texts cleared after the end say nothing either way: the end answers. */
  const readOtherwise = (r: EntrustedReminderRow, reading: string | undefined): boolean => {
    const content = reminderContentOf(r.content)
    return content !== null && !sameReading(content, reading)
  }
  const openRound = (companyId: string, id: string): ReminderRoundRow | null => {
    const now = deps.clock.nowMs()
    return repo(companyId).rounds(id).find(t => t.state === 'waiting' && now >= Date.parse(t.from) && now < Date.parse(t.until)) ?? null
  }
  const taken = (companyId: string, id: string, round: number) => new Set(repo(companyId).sends(id).filter(x => x.round === round).map(x => x.to))

  /** What the round says of it: somebody held back for a reason worth telling, else a name that was not taken. */
  const reasonOf = (held: ReminderHeld[], others: ReminderHold | null): ReminderHold | null =>
    held.find(h => !REMINDER_CALM_HOLDS.has(h.why))?.why ?? others ?? held[0]?.why ?? null

  /** Of a searched page's people: those kept already, and the new ones who can be reached and still fit. */
  function admit(companyId: string, id: string, turns: ReminderPerson[], look: Look): { turns: ReminderPerson[]; others: ReminderHold | null; moved: Set<string> } {
    const moved = new Set<string>()
    const kept = new Set(repo(companyId).people(id).map(p => p.member))
    const names = new Map(deps.members(companyId).map(m => [m.userId, m.name]))
    let others: ReminderHold | null = null
    const taken = turns.filter(({ step, member }) => {
      const destination = look.found.get(member)
      if (!kept.has(member)) {
        if (kept.size >= REMINDER_LIMITS.people) others = 'too_many'
        else if (destination === undefined) others = look.missing ?? 'unavailable'
        else { repo(companyId).addPerson(id, { step, member, name: names.get(member) ?? null, destination }); kept.add(member) }
      } else if (destination !== undefined && repo(companyId).moved(id, member, destination, look.startedAt)) moved.add(member)
      return kept.has(member)
    })
    return { turns: taken, others, moved }
  }

  /** Which turn of theirs each one is in, as kept: one whose number moves on began anew. */
  const turnsBefore = (companyId: string, id: string) => new Map(repo(companyId).people(id).map(p => [p.member, p.turnNo]))

  /** The member is told of each one a searched page waits for before anything leaves to them: once, by the look that begins their turn. */
  function announce(companyId: string, r: EntrustedReminderRow, c: ReminderContent, turns: ReminderPerson[], before: ReadonlyMap<string, number>, moved: ReadonlySet<string>): void {
    for (const at of turns) {
      const p = repo(companyId).people(r.id).find(x => x.step === at.step && x.member === at.member)
      if (!p || !p.since || p.turnNo === before.get(p.member) || p.quietAt !== null || reachedSends(companyId, r.id, p.member).length >= c.texts.length) continue
      tell(companyId, r.userId, r.id, { of: 'to', what: moved.has(p.member) ? 'moved' : 'next', member: p.member, name: p.name, n: p.turnNo })
    }
  }

  type Step = { result: AnswerResult } | { round: ReminderRoundRow; content: ReminderContent; go: Go[]; held: ReminderHeld[]; others: ReminderHold | null }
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
    const searched = isSearched(content)
    let turns = v.is === 'waiting' ? v.turns : null
    let others = v.is === 'waiting' ? v.others : null
    let moved: ReadonlySet<string> = new Set()
    const before = turnsBefore(companyId, id)
    if (turns && searched) {
      const admitted = admit(companyId, id, turns, look)
      turns = admitted.turns
      others = admitted.others ?? others
      moved = admitted.moved
    }
    if (turns) {
      // The first step at the first sight of anybody's turn: it was theirs when it was entrusted. Any later one began just now, as far as is known.
      const first = repo(companyId).people(id).every(p => p.since === null)
      repo(companyId).seeTurns(id, turns.map(p => ({ ...p, since: first && p.step === 0 && !searched ? r.entrustedAt : look.startedAt })))
      if (searched) announce(companyId, r, content, turns, before, moved)
    } else repo(companyId).turnsUnread(id)
    const stays = v.is === 'hold' ? v.why : v.hold ?? (turns?.length === 0 ? others : null)
    if (stays !== null || !turns || !round) {
      const why = stays ?? 'not_now'
      if (round) repo(companyId).holdRound(id, round.round, why)
      return { result: { is: 'held', why } }
    }
    const go: Go[] = []
    const held: ReminderHeld[] = []
    const had = taken(companyId, id, round.round)
    const people = repo(companyId).people(id)
    for (const at of turns) {
      if (had.has(at.member) || go.some(g => g.member === at.member)) continue
      const person = people.find(p => p.step === at.step && p.member === at.member)!
      const j = judgeOne(companyId, r, content, person, round.round, false)
      if ('hold' in j) held.push({ to: at.member, why: j.hold })
      else go.push({ ...at, turnNo: person.turnNo, nth: j.nth })
    }
    const why = reasonOf(held, others)
    repo(companyId).holdRound(id, round.round, why)
    return go.length > 0 ? { round, content, go, held, others } : { result: { is: 'held', why: why ?? 'not_now' } }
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
      } else if (state === 'sent' && r.endedAt === null) {
        const mine = repo(companyId).sends(id).find(x => x.round === round && x.to === to)
        // It may still wait, and nothing later would say so. After the last round the end does.
        const content = reminderContentOf(r.content)
        if (mine && content && isSearched(content)) tell(companyId, r.userId, id, { of: 'to', what: 'sent', member: to, name: nameOf(companyId, r, to), n: mine.nth, last: mine.nth >= r.texts })
        else if (mine && mine.nth >= r.texts && repo(companyId).rounds(id).some(t => t.state === 'waiting' && t.round !== round)) tellOf(companyId, r, { member: to, step: mine.step, turnNo: mine.turnNo }, 'last_sent')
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
      const unmade = plan.recordId === '' && plan.reading !== undefined
      const c = await contentOf(who, plan, unmade)
      if (!c.ok) return c
      // The sender was asked in between: what was read before that is answered only while it still stands.
      return stillStands(who, c.value.content, unmade) ? ok({ hash: c.value.hash, content: shownOf(c.value.content), rendered: renderedReminders(c.value.content) }) : no('changed')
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
      if (plan.recordId === '') return no('no_record')
      const c = await contentOf(who, plan)
      if (!c.ok) return c
      return deps.transactions.run((): ReminderAnswer<ReminderView> => {
        const meanwhile = kept()
        if (meanwhile) return meanwhile
        // The sender was asked in between: nothing it was made from may have ended or changed.
        if (!stillStands(who, c.value.content)) return no('changed')
        if (c.value.hash !== press.shownHash) return no('changed')
        const { recordId, subject, site, timeZone } = c.value.content
        // Their own only, asked again here: one may have been entrusted while the sender was asked.
        if (heldElsewhere(who, subject, site)) return no('same_thing')
        const at = (local: string) => new Date(reminderTimeMs(local, timeZone)).toISOString()
        const rounds = c.value.content.times.map(t => ({ from: at(t.from), until: at(t.until) }))
        const id = deps.ids.newId()
        const made = r.insert({ id, userId: who.userId, pressId: press.pressId, recordId, subject, content: c.value.canonical, hash: c.value.hash, entrustedAt: deps.clock.now(), texts: c.value.content.texts.length }, rounds,
          remindedOf(c.value.content.steps))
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
      const [, id = '', why, round, person, left, step, turnNo] = NOTICE_KEY.exec(key ?? '') ?? []
      const r = own(who, id)
      if (!r) return null
      const seen = viewOf(who.companyId, r)
      const title = seen.content?.title ?? null
      const sends = repo(who.companyId).sends(id)
      const unsent = (seen.content?.people ?? []).flatMap(p => (p.name === null || sends.some(x => x.to === p.member && x.state !== 'not_sent') ? [] : [p.name]))
      if (why !== undefined) {
        // One that may have arrived is told also when they had stopped it themselves meanwhile.
        if (r.endReason !== why && !(why === 'unsure_sent' && sends.some(x => x.state === 'unknown'))) return null
        return reminderNoticeText({ of: 'end', why: why as ReminderEndReason, ...(r.endReason === why && seen.endSaid !== null ? { said: seen.endSaid } : {}), ...(why === 'rounds_over' ? { unsent } : {}) }, title)
      }
      if (person !== undefined && (left === 'next' || left === 'moved' || left === 'sent')) {
        const p = repo(who.companyId).people(id).find(x => x.member === person)
        const n = Number(turnNo)
        const name = seen.content ? nameOf(who.companyId, r, person) : null
        if (left === 'sent') {
          return sends.some(x => x.to === person && x.nth === n && x.state === 'sent') ? reminderNoticeText({ of: 'to', what: 'sent', member: person, name, n, last: n >= r.texts }, title) : null
        }
        if (!p || p.turnNo < n) return null
        const c = reminderContentOf(r.content)
        // A time is said only while one may still leave to them in the turn it was told for; else what was done, alone.
        const due = c && r.endedAt === null && p.turnNo === n && p.turn !== 'off' && p.quietAt === null && reachedSends(who.companyId, id, person).length < c.texts.length
        const at = c && due && p.since ? firstSendAt(repo(who.companyId).rounds(id), p.since, c.waitHours) : undefined
        return reminderNoticeText({ of: 'to', what: left, member: person, name, n, ...(at === undefined ? {} : { at: at === null || !c ? null : companyNow(Date.parse(at), c.timeZone) }) }, title)
      }
      if (person !== undefined) {
        const of = { step: Number(step), turnNo: Number(turnNo) }
        const said = REMINDER_PERSON_ENDS.find(x => x === left)
        // Asked of what is kept: one taken back with its transaction has no words.
        const stands = said === 'last_sent' ? sends.some(x => x.to === person && x.step === of.step && x.turnNo === of.turnNo && x.state === 'sent' && x.nth >= r.texts)
          : repo(who.companyId).people(id).some(p => p.member === person && p.step === of.step && p.quietWhy === said)
        if (!said || !stands) return null
        return reminderNoticeText({ of: 'person', member: person, name: seen.content?.people.find(p => p.member === person)?.name ?? null, why: said, ...of }, title)
      }
      const t = seen.rounds.find(x => x.round === Number(round))
      const missed = t && t.state === 'over' ? missedOf(t.reason, sends.filter(x => x.round === t.round)) : null
      return !t || !missed ? null : reminderNoticeText({ of: 'round', round: t.round, ...missed, last: r.endedAt !== null || seen.rounds.every(x => x.state === 'over'), unsent }, title)
    },

    /** What is looked at outside, when it was not known at the press (its number came afterwards). Once: it never moves to another thing.
     * The answer names the one that stands, for the member to compare with what they were given outside. */
    setSubject(who: ReminderOwner, id: string, subject: string): ReminderAnswer<ReminderView> {
      const r = own(who, id)
      if (!r || r.endedAt !== null) return no('not_found')
      if (!isReminderSubject(subject)) return no('bad_subject')
      if (otherInRecord(who, r.recordId, reminderContentOf(r.content)?.subjectIn ?? null, subject)) return no('other_subject')
      if (heldElsewhere(who, subject, reminderContentOf(r.content)?.site, id)) return no('same_thing')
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
    startLook(who: ReminderOwner, id: string, reading?: string): ReminderAnswer<{ lookId: string }> {
      const r = own(who, id)
      if (!r) return no('not_found')
      // Before the look is kept: a PC that reads another way does not end the look of one that reads this way.
      if (readOtherwise(r, reading)) return no('other_reading')
      // Nothing newer is seen while one is on its way: it goes by the look that let it.
      if (repo(who.companyId).sends(id).some(t => t.state === 'sending')) return no('sending')
      const lookId = deps.ids.newId()
      return repo(who.companyId).startLook(id, lookId, deps.clock.now()) ? ok({ lookId }) : no('not_found')
    },

    /** What the look saw. Taken once; it may send, in the round whose time it is, to each whose turn it is. */
    async answer(who: ReminderOwner, id: string, lookId: string, seen: { subject: string; standing: Standing; reading?: string; askedBy?: string | null }): Promise<ReminderAnswer<AnswerResult>> {
      const { companyId } = who
      // A searched page's people are not known before: where each is reached is asked now, and all is judged after.
      const found = new Map<string, string>()
      let missing: ReminderHold | null = null
      const asked = own(who, id)
      const kept = reminderContentOf(asked?.content ?? null)
      if (asked && asked.endedAt === null && kept && isSearched(kept) && sameReading(kept, seen.reading) && seen.standing.is === 'waiting') {
        const named = namedIn(seen.standing.turn, rosterOf(companyId, who.userId)).turns
        for (const { member } of typeof named === 'string' ? [] : named) {
          const at = await destinationOf(who, member)
          if (at.is === 'found') found.set(member, at.destination)
          else missing = at.is === 'none' ? 'unreachable' : 'unavailable'
        }
      }
      const first = deps.transactions.run((): ReminderAnswer<Step & { look: Look }> => {
        const r = own(who, id)
        if (!r) return no('not_found')
        // Before it is taken: the look stays for the answer that is read the right way.
        if (readOtherwise(r, seen.reading)) return no('other_reading')
        if (r.lookStartedAt === null || !repo(companyId).takeAnswer(id, lookId)) return no('look_over')
        // A copy: what was judged is what is judged again.
        const look: Look = { id: lookId, startedAt: r.lookStartedAt, subject: seen.subject, standing: structuredClone(seen.standing), askedBy: seen.askedBy, found, missing }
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
      const { others } = first.value
      for (const { member: to } of first.value.go) {
        const destination = isSearched(content) ? repo(companyId).people(id).find(p => p.member === to)?.destination : content.people.find(p => p.member === to)!.destination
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
          if (!repo(companyId).claimSend(id, { round, to, step: go.step, turnNo: go.turnNo, nth: go.nth, lookId: look.id, at: deps.clock.now() })) return step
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
          if (v.is !== 'waiting' || v.hold !== null || !v.turns?.some(p => p.step === claimed.step && p.member === to) || person?.turn !== 'on') return false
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
          const reason = reasonOf(held, others)
          // Everyone whose turn it is had theirs, or gets none any more: the round is over before its time. One whose wait goes on may still get theirs in it.
          if (sends.length > 0 && others === null && held.every(h => h.why === 'enough' || h.why === 'quiet')) closeRound(companyId, r, { ...t, reason: null })
          // One judged later was fine: that does not hide who went without.
          else repo(companyId).holdRound(id, round, reason)
        }
        return sends.length > 0 ? ok({ is: 'sends', sends, held }) : ok({ is: 'held', why: reasonOf(held, others) ?? 'not_now' })
      })
    },

    /**
     * Someone (`from`, in the sender's own terms, as `ReminderSender.destination`) wrote in a conversation a reminder went into:
     * nothing more goes to them of what reached them already. Told by the conversation, never by whom the message was for, which
     * the service does not always say. What they wrote is not read, so a message about something else does it too; the member is told
     * and may entrust it again. Not for a member who took back that ACB hears of it.
     */
    heard(companyId: string, conversation: string, from: string): void {
      deps.transactions.run(() => {
        for (const r of repo(companyId).sentInto(conversation)) {
          const hears = deps.hears(companyId, r.userId)
          if (hears === 'no' || hears === 'off') continue
          const shown = reminderContentOf(r.content)?.people ?? []
          for (const p of [...shown, ...repo(companyId).people(r.id)]) if (p.destination === from) quiet(companyId, r, p.member, 'replied')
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
