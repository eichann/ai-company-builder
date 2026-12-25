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
  judgeReminder, ownerStop, reminderCanonical, reminderContentOf, reminderContentProblem, isReminderSubject, reminderBasis, reminderNoticeText, reminderSaid, reminderTimeMs, REMINDER_LIMITS, REMINDER_REFUSALS,
  type ReminderContent, type ReminderEndReason, type ReminderHold, type ReminderNotice, type ReminderOwnerNow, type ReminderVerdict, type Standing,
} from '../../../shared/core/entrusted-reminders'
import { provenNotSent, sendOutcomeOf, type SendFailureKind } from '../../../shared/core/send-outcome'
import type { Clock, IdGenerator } from '../../ports/clock'
import type { CompanyDataSource } from '../../ports/company-data'
import type { EntrustedReminderRow, ReminderRoundRow, ReminderSender } from '../../ports/entrusted-reminders'
import type { Transactions } from '../../ports/transactions'
import { hashCanonical } from '../../lib/content-hash'
import { logError, logId } from '../../lib/error-log'

/** Far above any live send: one still `sending` after this was cut off by a stopped process. */
export const REMINDER_INTERRUPTED_MS = 15 * 60_000
/** Its texts are cleared this long after its end; the times, the people's ids and the results stay. */
export const REMINDER_TEXT_DAYS = 30
const PAGE = 200
const NOTICE_KEY = /^entrusted_reminder:([^:]{1,100}):(?:end:([a-z_]{1,40})|round:(\d{1,2}))$/
/** One notice per end and per round: its words are built when read (`noticeText`). */
const noticeKey = (reminderId: string, n: ReminderNotice) => `entrusted_reminder:${reminderId}:${n.of === 'end' ? `end:${n.why}` : `round:${n.round}`}`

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

export interface ReminderPlan {
  title: string
  recordId: string
  subject: string | null
  recipients: string[]
  /** The names of the record's fields the texts were written from; their values are read here, never given. */
  basis: string[]
  rounds: ReminderContent['rounds']
}

/** What a screen needs of the content: not where the sender reaches them. `watchesSource` false: the plan named no field, so a change of what the texts were
 * written from is not noticed, and the screen says so. */
export type ReminderShown = Omit<ReminderContent, 'recipients'> & { recipients: Array<{ member: string; name: string | null }>; watchesSource: boolean }
export type ReminderRoundView = Pick<ReminderRoundRow, 'round' | 'from' | 'until' | 'state' | 'reason' | 'to' | 'settledAt'>

export interface ReminderView {
  id: string
  recordId: string
  /** What is looked at outside now, also when it was known only after the press (`content.subject` null): the member compares it. */
  subject: string | null
  /** Null once the texts were cleared, or unless its record is known to be the owner's to read. */
  content: ReminderShown | null
  rounds: ReminderRoundView[]
  endedAt: string | null
  endReason: string | null
  endSaid: string | null
}

/** What an answer led to. `held`: nothing was sent this time. */
export type AnswerResult = { is: 'sent' | 'not_sent' | 'unknown'; round: number } | { is: 'ended'; why: string | null } | { is: 'held'; why: ReminderHold }

/** `refused` is the word a caller decides by; `say` is for the member. */
export type ReminderAnswer<T> = { ok: true; value: T } | { ok: false; refused: keyof typeof REMINDER_REFUSALS | 'bad_plan'; say: string }
const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value })
const no = (refused: keyof typeof REMINDER_REFUSALS) => ({ ok: false as const, refused, say: REMINDER_REFUSALS[refused] })

export function createEntrustedReminders(deps: EntrustedReminderDeps) {
  const repo = (companyId: string) => deps.companyData.forCompany(companyId).entrustedReminders
  const isMember = (companyId: string, userId: string) => deps.members(companyId).some(m => m.userId === userId)
  const ownerNow = (companyId: string, r: EntrustedReminderRow): ReminderOwnerNow => ({
    member: isMember(companyId, r.userId), record: deps.readRecord(companyId, r.userId, r.recordId), hears: deps.hears(companyId, r.userId),
    basis: reminderContentOf(r.content)?.basis ?? {},
  })
  const shownOf = (c: ReminderContent): ReminderShown => ({ ...c, recipients: c.recipients.map(p => ({ member: p.member, name: p.name })), watchesSource: Object.keys(c.basis).length > 0 })
  const tell = (companyId: string, userId: string, reminderId: string, notice: ReminderNotice): void => {
    deps.tell(companyId, userId, { reminderId, key: noticeKey(reminderId, notice), notice })
  }
  const own = (who: ReminderOwner, id: string) => {
    const r = repo(who.companyId).byId(id)
    return r && r.userId === who.userId ? r : null
  }
  /** What it says goes with its record: shown only to an owner who reads that now. */
  const viewOf = (companyId: string, r: EntrustedReminderRow): ReminderView => {
    const reads = deps.readRecord(companyId, r.userId, r.recordId).is === 'read'
    const content = reads ? reminderContentOf(r.content) : null
    return {
      id: r.id, recordId: r.recordId, subject: reads ? r.subject : null, content: content && shownOf(content),
      rounds: repo(companyId).rounds(r.id).map(({ round, from, until, state, reason, to, settledAt }) => ({ round, from, until, state, reason, to, settledAt })),
      endedAt: r.endedAt, endReason: r.endReason, endSaid: reads ? r.endSaid : null,
    }
  }

  /** Ends it once and, unless they did it or are gone, tells them. In the caller's transaction. */
  function end(companyId: string, r: EntrustedReminderRow, why: ReminderEndReason, silent = false, said: string | null = null): void {
    if (repo(companyId).end(r.id, why, said, deps.clock.now()) && why !== 'person' && why !== 'owner_gone' && !silent) {
      tell(companyId, r.userId, r.id, { of: 'end', why, ...(said === null ? {} : { said }) })
    }
  }
  /** No round left to come: it is over. True when it is. */
  const lastDone = (companyId: string, id: string) => repo(companyId).rounds(id).every(t => t.state !== 'waiting' && t.state !== 'sending')

  /** A round that did not go out: told, once, with the end when it was the last. */
  function tellMissed(companyId: string, r: EntrustedReminderRow, round: number, what: 'skipped' | 'not_sent', why: string): void {
    const last = lastDone(companyId, r.id)
    // Ended meanwhile: what ended it was told already.
    if (r.endedAt === null) tell(companyId, r.userId, r.id, { of: 'round', round, what, why, last })
    if (last) end(companyId, r, 'rounds_over', true)
  }

  /** Where the sender would reach `to` now; asked and not told is `unsure`. */
  const destinationOf = async (who: ReminderOwner, to: string) => {
    try {
      const at = await deps.sender.destination(who.companyId, who.userId, to)
      return at.is !== 'found' || at.destination !== '' ? at : { is: 'unsure' as const }
    } catch { return { is: 'unsure' as const } }
  }

  /** The content of a plan as the member is to see it, with the names of now; every person a member, none of them oneself. */
  async function contentOf(who: ReminderOwner, plan: ReminderPlan): Promise<ReminderAnswer<{ canonical: string; hash: string; content: ReminderContent }>> {
    const members = new Map(deps.members(who.companyId).map(m => [m.userId, m]))
    const record = deps.readRecord(who.companyId, who.userId, plan.recordId)
    if (!members.has(who.userId) || record.is === 'gone') return no('no_record')
    const hears = deps.hears(who.companyId, who.userId)
    if (hears === 'no') return no('cannot_hear')
    if (record.is !== 'read' || hears !== 'yes') return no('cannot_check')
    if (plan.recipients.some(id => id === who.userId || !members.has(id))) return no('not_colleague')
    const ready = await deps.sender.ready(who.companyId, who.userId).catch(() => 'unavailable' as const)
    if (ready !== 'ready') return no(ready === 'not-allowed' ? 'not_allowed' : 'cannot_check')
    const basis = reminderBasis(plan.basis, record.fields)
    if (!basis) return no('no_such_field')
    const given: ReminderContent = {
      title: plan.title, recordId: plan.recordId, subject: plan.subject, rounds: plan.rounds, timeZone: deps.timeZoneOf(who.companyId),
      recipients: plan.recipients.map(id => ({ member: id, name: members.get(id)!.name, destination: '' })), basis,
    }
    const problem = reminderContentProblem(given, deps.clock.nowMs(), deps.holidaysOf(who.companyId))
    if (problem) return { ok: false, refused: 'bad_plan', say: problem }
    for (const p of given.recipients) {
      const at = await destinationOf(who, p.member)
      if (at.is !== 'found') return no(at.is === 'none' ? 'unreachable' : 'cannot_check')
      p.destination = at.destination
    }
    const canonical = reminderCanonical(given)
    return ok({ canonical, hash: hashCanonical(canonical), content: reminderContentOf(canonical)! })
  }

  interface Look { id: string; startedAt: string; subject: string; standing: Standing }
  /** The judgement now, for `round` (or the one whose time it is). */
  function judge(companyId: string, r: EntrustedReminderRow, look: Look, round: ReminderRoundRow | null): ReminderVerdict {
    return judgeReminder({
      nowMs: deps.clock.nowMs(), holidays: deps.holidaysOf(companyId), timeZone: reminderContentOf(r.content)?.timeZone ?? deps.timeZoneOf(companyId), owner: ownerNow(companyId, r), subject: r.subject,
      recipients: reminderContentOf(r.content)?.recipients.map(p => p.member) ?? [], isMember: id => isMember(companyId, id), round, look,
    })
  }
  const openRound = (companyId: string, id: string): ReminderRoundRow | null => {
    const now = deps.clock.nowMs()
    return repo(companyId).rounds(id).find(t => t.state === 'waiting' && now >= Date.parse(t.from) && now < Date.parse(t.until)) ?? null
  }

  type Step = { result: AnswerResult } | { round: ReminderRoundRow; to: string }
  /** Judges and carries out what is not a send: an end, or why not this time. In a transaction. */
  function decide(companyId: string, id: string, look: Look): Step {
    const r = repo(companyId).byId(id)
    if (!r || r.endedAt !== null) return { result: { is: 'ended', why: r?.endReason ?? null } }
    // Another look began while this one was being carried out: what it sees counts.
    if (r.lookId !== look.id) return { result: { is: 'held', why: 'stale' } }
    const round = openRound(companyId, id)
    const v = judge(companyId, r, look, round)
    if (v.is === 'stop') {
      const { standing } = look
      end(companyId, r, v.why, false, (standing.is === 'done' || standing.is === 'cannot_go_on') && v.why === standing.is ? reminderSaid(standing.said) : null)
      return { result: { is: 'ended', why: v.why } }
    }
    if (v.is === 'hold' || !round) {
      const why = v.is === 'hold' ? v.why : 'not_now'
      if (round) repo(companyId).holdRound(id, round.round, why)
      return { result: { is: 'held', why } }
    }
    // Entrusted again, or about the same thing from another record: the same person is not asked twice in a row.
    if (repo(companyId).remindedSince({ recordId: r.recordId, subject: r.subject }, v.to, new Date(deps.clock.nowMs() - REMINDER_LIMITS.gapMs).toISOString())) {
      repo(companyId).holdRound(id, round.round, 'too_soon')
      return { result: { is: 'held', why: 'too_soon' } }
    }
    return { round, to: v.to }
  }

  /** What became of a round being sent. False: it was settled already (the clock made it `unknown`), nothing more is done. */
  function settle(companyId: string, id: string, round: number, answer: { ok: true; ref: string | null } | { ok: false; kind: SendFailureKind; reason: string }): 'sent' | 'not_sent' | 'unknown' {
    return deps.transactions.run(() => {
      const outcome = sendOutcomeOf(answer)
      const state = outcome.state === 'sent' ? 'sent' as const : provenNotSent(outcome) ? 'not_sent' as const : 'unknown' as const
      const reason = answer.ok ? null : answer.reason
      const r = repo(companyId).byId(id)
      if (!r || !repo(companyId).settleRound(id, round, { state, reason, sentRef: answer.ok ? answer.ref : null, at: deps.clock.now() })) return 'unknown'
      if (state === 'unknown') {
        // Also when it was stopped meanwhile: something may have reached them.
        if (r.endedAt === null) end(companyId, r, 'unsure_sent')
        else tell(companyId, r.userId, id, { of: 'end', why: 'unsure_sent' })
      } else if (state === 'not_sent') {
        const gone = ownerStop(ownerNow(companyId, r))
        if (gone) end(companyId, r, gone)
        else tellMissed(companyId, r, round, 'not_sent', reason ?? '')
      } else if (r.endedAt === null && lastDone(companyId, id)) end(companyId, r, 'rounds_over')
      return state
    })
  }

  return {
    /** What the member's screen shows before the press, and its hash. Keeps nothing. */
    async show(who: ReminderOwner, plan: ReminderPlan): Promise<ReminderAnswer<{ hash: string; content: ReminderShown }>> {
      const c = await contentOf(who, plan)
      return c.ok ? ok({ hash: c.value.hash, content: shownOf(c.value.content) }) : c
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
        const { basis } = c.value.content
        if (ownerStop({ member: isMember(who.companyId, who.userId), record: deps.readRecord(who.companyId, who.userId, plan.recordId), hears: deps.hears(who.companyId, who.userId), basis })) return no('changed')
        if (c.value.hash !== press.shownHash) return no('changed')
        const { recordId, subject, timeZone } = c.value.content
        const at = (local: string) => new Date(reminderTimeMs(local, timeZone)).toISOString()
        const rounds = c.value.content.rounds.map(t => ({ from: at(t.from), until: at(t.until) }))
        const id = deps.ids.newId()
        const made = r.insert({ id, userId: who.userId, pressId: press.pressId, recordId, subject, content: c.value.canonical, hash: c.value.hash, entrustedAt: deps.clock.now() }, rounds)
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
      const [, id = '', why, round] = NOTICE_KEY.exec(key ?? '') ?? []
      const r = own(who, id)
      if (!r) return null
      const seen = viewOf(who.companyId, r)
      const title = seen.content?.title ?? null
      if (why !== undefined) {
        // One that may have arrived is told also when they had stopped it themselves meanwhile.
        if (r.endReason !== why && !(why === 'unsure_sent' && seen.rounds.some(t => t.state === 'unknown'))) return null
        return reminderNoticeText({ of: 'end', why: why as ReminderEndReason, ...(r.endReason === why && seen.endSaid !== null ? { said: seen.endSaid } : {}) }, title)
      }
      const t = seen.rounds.find(x => x.round === Number(round))
      if (t?.state !== 'skipped' && t?.state !== 'not_sent') return null
      return reminderNoticeText({ of: 'round', round: t.round, what: t.state, why: t.reason ?? '', last: r.endedAt !== null || lastDone(who.companyId, id) }, title)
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
      // Nothing newer is seen while a round is on its way: that round goes by the look that let it.
      if (repo(who.companyId).rounds(id).some(t => t.state === 'sending')) return no('sending')
      const lookId = deps.ids.newId()
      return repo(who.companyId).startLook(id, lookId, deps.clock.now()) ? ok({ lookId }) : no('not_found')
    },

    /** What the look saw. Taken once; it may send the round whose time it is. */
    async answer(who: ReminderOwner, id: string, lookId: string, seen: { subject: string; standing: Standing }): Promise<ReminderAnswer<AnswerResult>> {
      const { companyId } = who
      const first = deps.transactions.run((): ReminderAnswer<Step & { look: Look }> => {
        const r = own(who, id)
        if (!r) return no('not_found')
        if (r.lookStartedAt === null || !repo(companyId).takeAnswer(id, lookId)) return no('look_over')
        // A copy: what was judged is what is judged again.
        const look: Look = { id: lookId, startedAt: r.lookStartedAt, subject: seen.subject, standing: { ...seen.standing } }
        return ok({ ...decide(companyId, id, look), look })
      })
      if (!first.ok) return first
      if ('result' in first.value) return ok(first.value.result)
      const { look, to: person } = first.value

      const ready = await deps.sender.ready(companyId, who.userId).catch(() => 'unavailable' as const)
      const shown = reminderContentOf(repo(companyId).byId(id)?.content ?? null)
      const destination = shown?.recipients.find(p => p.member === person)?.destination ?? ''
      const reach = ready === 'ready' ? await destinationOf(who, person) : { is: 'unsure' as const }
      const claimed = deps.transactions.run((): Step => {
        const step = decide(companyId, id, look)
        if ('result' in step) return step
        if (ready === 'not-allowed') {
          end(companyId, repo(companyId).byId(id)!, 'not_allowed')
          return { result: { is: 'ended', why: 'not_allowed' } }
        }
        if (ready !== 'ready') {
          repo(companyId).holdRound(id, step.round.round, 'unavailable')
          return { result: { is: 'held', why: 'unavailable' } }
        }
        if (reach.is !== 'found' || reach.destination !== destination) {
          const why = reach.is === 'unsure' ? 'unavailable' : 'destination_changed'
          repo(companyId).holdRound(id, step.round.round, why)
          return { result: { is: 'held', why } }
        }
        if (!repo(companyId).claimRound(id, step.round.round, { to: step.to, lookId: look.id, at: deps.clock.now() })) return { result: { is: 'held', why: 'not_now' } }
        return step
      })
      if ('result' in claimed) return ok(claimed.result)

      const { round: { round }, to } = claimed
      const body = shown?.rounds[round - 1]?.body
      /** This very claim still stands, and all that let it still holds. */
      const beforeSend = () => {
        const r = repo(companyId).byId(id)
        const now = repo(companyId).rounds(id).find(t => t.round === round)
        if (!r || r.endedAt !== null || now?.state !== 'sending' || now.lookId !== look.id || now.to !== to) return false
        const v = judge(companyId, r, look, now)
        return v.is === 'send' && v.to === to
      }
      let answer: Awaited<ReturnType<ReminderSender['send']>>
      if (body === undefined) answer = { ok: false, kind: 'not-sent', reason: 'no-text' }
      else {
        try {
          answer = await deps.sender.send({ companyId, from: who.userId, to, destination, body }, { beforeSend })
        } catch (err) {
          logError('entrusted-reminders', 'send threw', err, { reminder: logId(id) })
          answer = { ok: false, kind: 'unknown', reason: 'error' }
        }
      }
      return ok({ is: settle(companyId, id, round, answer), round })
    },

    /**
     * `from` wrote to the member: every reminder that went to them stops. What they wrote is not read, so a message about
     * something else stops it too; the member is told and may entrust it again.
     */
    heard(companyId: string, userId: string, from: string): void {
      deps.transactions.run(() => {
        for (const r of repo(companyId).liveOf(userId)) {
          if (repo(companyId).rounds(r.id).some(t => t.to === from)) end(companyId, r, 'replied')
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
        each(cut.id, () => { settle(companyId, cut.id, cut.round, { ok: false, kind: 'unknown', reason: 'interrupted' }) })
      }
      for (let page = repo(companyId).live('', PAGE); page.length > 0; page = repo(companyId).live(page[page.length - 1].id, PAGE)) {
        for (const { id } of page) {
          each(id, () => deps.transactions.run(() => {
            const r = repo(companyId).byId(id)
            if (!r || r.endedAt !== null) return
            const gone = ownerStop(ownerNow(companyId, r))
            if (gone) return end(companyId, r, gone)
            for (const t of repo(companyId).rounds(id)) {
              if (t.state !== 'waiting' || now < Date.parse(t.until)) continue
              const why = t.reason ?? (r.subject === null ? 'no_subject' : 'not_looked')
              if (repo(companyId).skipRound(id, t.round, why, deps.clock.now())) tellMissed(companyId, r, t.round, 'skipped', why)
            }
          }))
        }
      }
      repo(companyId).clearContent(new Date(now - REMINDER_TEXT_DAYS * 86_400_000).toISOString(), deps.clock.now())
    },
  }
}

export type EntrustedReminders = ReturnType<typeof createEntrustedReminders>
