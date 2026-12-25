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
 * How a message travels is `ReminderSender`'s. Never logged: texts, names, what was seen.
 */
import {
  judgeReminder, ownerStop, reminderCanonical, reminderContentOf, reminderContentProblem, reminderTimeMs, REMINDER_LIMITS, REMINDER_REFUSALS,
  type ReminderContent, type ReminderEndReason, type ReminderHold, type ReminderNotice, type ReminderVerdict, type Standing,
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

export interface EntrustedReminderDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  ids: IdGenerator
  members: (companyId: string) => Array<{ userId: string; name: string | null }>
  /** The member reads this record now. */
  readsRecord: (companyId: string, userId: string, recordId: string) => boolean
  /** ACB would hear of an answer to this member (`heard`): without it a reminder could go to someone who answered. */
  hears: (companyId: string, userId: string) => boolean
  timeZoneOf: (companyId: string) => string
  /** The company's own days off (`YYYY-MM-DD`). */
  holidaysOf: (companyId: string) => string[]
  sender: ReminderSender
  /** Keeps a notice for the member. Called inside the transaction of what it tells: it writes a row, and pushes nothing itself (an async one does not compile). */
  tell: (companyId: string, userId: string, notice: { reminderId: string; notice: ReminderNotice }) => undefined
}

/** The member, from their own session. */
export interface ReminderOwner { companyId: string; userId: string }

export interface ReminderPlan {
  title: string
  recordId: string
  subject: string | null
  recipients: string[]
  rounds: ReminderContent['rounds']
}

export interface ReminderView {
  id: string
  recordId: string
  subject: string | null
  /** Null once the texts were cleared, or while its record is not the owner's to read. */
  content: ReminderContent | null
  rounds: ReminderRoundRow[]
  endedAt: string | null
  endReason: string | null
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
  const ownerNow = (companyId: string, r: EntrustedReminderRow) => ({
    member: isMember(companyId, r.userId), readsRecord: deps.readsRecord(companyId, r.userId, r.recordId), hears: deps.hears(companyId, r.userId),
  })
  const own = (who: ReminderOwner, id: string) => {
    const r = repo(who.companyId).byId(id)
    return r && r.userId === who.userId ? r : null
  }
  /** What it says goes with its record: not shown to an owner who no longer reads that. */
  const viewOf = (companyId: string, r: EntrustedReminderRow, reads = deps.readsRecord(companyId, r.userId, r.recordId)): ReminderView => ({
    id: r.id, recordId: r.recordId, subject: reads ? r.subject : null, content: reads ? reminderContentOf(r.content) : null, rounds: repo(companyId).rounds(r.id), endedAt: r.endedAt, endReason: r.endReason,
  })

  /** Ends it once and, unless they did it or are gone, tells them. In the caller's transaction. */
  function end(companyId: string, r: EntrustedReminderRow, why: ReminderEndReason, silent = false): void {
    if (repo(companyId).end(r.id, why, deps.clock.now()) && why !== 'person' && why !== 'owner_gone' && !silent) {
      deps.tell(companyId, r.userId, { reminderId: r.id, notice: { of: 'end', why } })
    }
  }
  /** No round left to come: it is over. True when it is. */
  const lastDone = (companyId: string, id: string) => repo(companyId).rounds(id).every(t => t.state !== 'waiting' && t.state !== 'sending')

  /** A round that did not go out: told, once, with the end when it was the last. */
  function tellMissed(companyId: string, r: EntrustedReminderRow, round: number, what: 'skipped' | 'not_sent', why: string): void {
    const last = lastDone(companyId, r.id)
    // Ended meanwhile: what ended it was told already.
    if (r.endedAt === null) deps.tell(companyId, r.userId, { reminderId: r.id, notice: { of: 'round', round, what, why, last } })
    if (last) end(companyId, r, 'rounds_over', true)
  }

  /** The content of a plan as the member is to see it, with the names of now; every person a member, none of them oneself. */
  function contentOf(who: ReminderOwner, plan: ReminderPlan): ReminderAnswer<{ canonical: string; hash: string; content: ReminderContent }> {
    const members = new Map(deps.members(who.companyId).map(m => [m.userId, m]))
    if (!members.has(who.userId) || !deps.readsRecord(who.companyId, who.userId, plan.recordId)) return no('not_found')
    if (!deps.hears(who.companyId, who.userId)) return no('cannot_hear')
    if (plan.recipients.some(id => id === who.userId || !members.has(id))) return no('not_colleague')
    const given: ReminderContent = {
      title: plan.title, recordId: plan.recordId, subject: plan.subject, rounds: plan.rounds, timeZone: deps.timeZoneOf(who.companyId),
      recipients: plan.recipients.map(id => ({ member: id, name: members.get(id)!.name })),
    }
    const problem = reminderContentProblem(given, deps.clock.nowMs(), deps.holidaysOf(who.companyId))
    if (problem) return { ok: false, refused: 'bad_plan', say: problem }
    const canonical = reminderCanonical(given)
    return ok({ canonical, hash: hashCanonical(canonical), content: reminderContentOf(canonical)! })
  }

  interface Look { id: string; startedAt: string; subject: string; standing: Standing }
  /** The judgement now, for `round` (or the one whose time it is). */
  function judge(companyId: string, r: EntrustedReminderRow, look: Look, round: ReminderRoundRow | null): ReminderVerdict {
    return judgeReminder({
      nowMs: deps.clock.nowMs(), owner: ownerNow(companyId, r), subject: r.subject,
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
      end(companyId, r, v.why)
      return { result: { is: 'ended', why: v.why } }
    }
    if (v.is === 'hold' || !round) {
      const why = v.is === 'hold' ? v.why : 'not_now'
      if (round) repo(companyId).holdRound(id, round.round, why)
      return { result: { is: 'held', why } }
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
        else deps.tell(companyId, r.userId, { reminderId: id, notice: { of: 'end', why: 'unsure_sent' } })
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
    show(who: ReminderOwner, plan: ReminderPlan): ReminderAnswer<{ hash: string; content: ReminderContent }> {
      const c = contentOf(who, plan)
      return c.ok ? ok({ hash: c.value.hash, content: c.value.content }) : c
    },

    /** The member's one press on what they were shown. `pressId`: the app's id of the press; again, it is the same reminder. */
    entrust(who: ReminderOwner, plan: ReminderPlan, press: { shownHash: string; pressId: string }): ReminderAnswer<ReminderView> {
      if (!/^[A-Za-z0-9_-]{8,100}$/.test(press.pressId)) return no('bad_press')
      return deps.transactions.run((): ReminderAnswer<ReminderView> => {
        const r = repo(who.companyId)
        const before = r.byPress(who.userId, press.pressId)
        if (before) return before.hash === press.shownHash ? ok(viewOf(who.companyId, before)) : no('changed')
        const c = contentOf(who, plan)
        if (!c.ok) return c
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

    /** The member's own, in force. */
    listOwn(who: ReminderOwner): ReminderView[] {
      return repo(who.companyId).liveOf(who.userId).map(r => viewOf(who.companyId, r))
    },

    /** What is looked at outside, when it was not known at the press (its number came afterwards). Once: it never moves to another thing. */
    setSubject(who: ReminderOwner, id: string, subject: string): ReminderAnswer<null> {
      const r = own(who, id)
      if (!r) return no('not_found')
      if (r.subject === subject) return ok(null)
      if (typeof subject !== 'string' || subject.trim() === '' || subject.length > REMINDER_LIMITS.subject || !repo(who.companyId).setSubject(id, subject)) {
        return no('subject_fixed')
      }
      return ok(null)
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
      const { look } = first.value

      const ready = await deps.sender.ready(companyId, who.userId).catch(() => 'unavailable' as const)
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
        if (!repo(companyId).claimRound(id, step.round.round, { to: step.to, lookId: look.id, at: deps.clock.now() })) return { result: { is: 'held', why: 'not_now' } }
        return step
      })
      if ('result' in claimed) return ok(claimed.result)

      const { round: { round }, to } = claimed
      const body = reminderContentOf(repo(companyId).byId(id)?.content ?? null)?.rounds[round - 1]?.body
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
          answer = await deps.sender.send({ companyId, from: who.userId, to, body }, { beforeSend })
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
      for (const cut of repo(companyId).sendingBefore(new Date(now - REMINDER_INTERRUPTED_MS).toISOString(), PAGE)) {
        settle(companyId, cut.id, cut.round, { ok: false, kind: 'unknown', reason: 'interrupted' })
      }
      for (let page = repo(companyId).live('', PAGE); page.length > 0; page = repo(companyId).live(page[page.length - 1].id, PAGE)) {
        for (const { id } of page) {
          deps.transactions.run(() => {
            const r = repo(companyId).byId(id)
            if (!r || r.endedAt !== null) return
            const gone = ownerStop(ownerNow(companyId, r))
            if (gone) return end(companyId, r, gone)
            for (const t of repo(companyId).rounds(id)) {
              if (t.state !== 'waiting' || now < Date.parse(t.until)) continue
              const why = t.reason ?? (r.subject === null ? 'no_subject' : 'not_looked')
              if (repo(companyId).skipRound(id, t.round, why, deps.clock.now())) tellMissed(companyId, r, t.round, 'skipped', why)
            }
          })
        }
      }
      repo(companyId).clearContent(new Date(now - REMINDER_TEXT_DAYS * 86_400_000).toISOString(), deps.clock.now())
    },
  }
}

export type EntrustedReminders = ReturnType<typeof createEntrustedReminders>
