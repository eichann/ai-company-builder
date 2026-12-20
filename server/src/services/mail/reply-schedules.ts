/**
 * A meeting time settled by the member's own reply, put on her own calendar (owner decision 2026-12-16,
 * `.claude/rules/inbox.md` "A meeting time settled by her reply"). Her AI read the slot (the inbox's reply check made
 * the row `pending`); this puts it there through the core role 「予定を読む・入れる」 (`CalendarWriter`), with her own
 * permission, inviting nobody, and keeps the record's history: 「カレンダーに予定を入れました（12/23 10:00–10:30）」 with
 * ［元に戻す］ (the event deleted), or why not. The counterpart's own invitation wins: one already over the slot → none
 * made; one that comes later → ours removed (`scheduleAction`, the one decision).
 *
 * The row (`inbox_schedules`, one per 来た連絡) is the done record of the outside write: pending → creating (before
 * the call) → created (after the entry), compare-and-set at each step; the event's id is the same for every try
 * (`scheduleEventId`), so a retry after a lost answer finds the one event (`already`) and never makes a second.
 */
import { INBOX_ACTIONS, INBOX_ACTOR } from '../../../shared/core/core-types'
import { emailDomain, normalizeEmail } from '../../../shared/core/mail'
import { isFreeMailDomain } from '../../../shared/core/identity'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../../shared/core/calendar'
import {
  scheduleAction, scheduleEventTitle, SCHEDULE_WORDS, slotLabel, type ScheduleNeighbour, type ScheduleState,
} from '../../../shared/core/reply-schedule'
import type { LedgerValue } from '../../../shared/core/record-ledger'
import type { CalendarReader, CalendarWriter, CalendarWriteFailure } from '../../ports/calendar'
import type { Clock } from '../../ports/clock'
import type { CompanyData, CompanyDataSource } from '../../ports/company-data'
import type { InboxScheduleRow } from '../../ports/inbox'
import type { ServiceRecordWriter, ServiceWriteResult } from '../record-engine'
import { logCode, logErrorName, logId, logWarn, type Fixed } from '../../lib/error-log'

export interface ReplySchedulesDeps {
  companyData: CompanyDataSource
  writer: ServiceRecordWriter
  calendar: CalendarWriter
  /** Her own calendar's taken times (the core role 「予定を読む」), read right before an event is made. */
  busy: Pick<CalendarReader, 'busyBetween'>
  clock: Clock
  /** The company's inbox on (「使う機能」): while off, nothing of this reaches the outside (absent = on). */
  enabled?: (companyId: string) => boolean
}

/** Retries and the watch for the counterpart's invitation. */
export const REPLY_SCHEDULE_LIMITS = Object.freeze({
  /** Rows looked at per company and clock run. */
  perRun: 10,
  /** A write not reached (Google down, an answer lost): tried again after this, at most `maxAttempts` times. */
  retryMs: 10 * 60_000,
  maxAttempts: 6,
  /** An event made: the counterpart's invitation looked for again after this, until the meeting is over. */
  watchMs: 30 * 60_000,
  /** How long one worker holds a row (a few calls of at most 30 s each end well within it). */
  leaseMs: 5 * 60_000,
})

const NEVER = Number.MAX_SAFE_INTEGER

function fieldsOf(handle: CompanyData, id: string): { state: string | null; version: number; fields: Record<string, LedgerValue> } {
  const s = handle.records.states([id])[0]
  let fields: Record<string, LedgerValue> = {}
  try { fields = s ? JSON.parse(s.fields) as Record<string, LedgerValue> : {} } catch { fields = {} }
  return { state: s?.state ?? null, version: s?.version ?? 0, fields }
}

/**
 * Whose events count as the counterpart's: the address the message came from, and anyone at its company (an assistant
 * sends the invitation) unless that is free mail. A chat message has no address: then any other person's event over the
 * slot counts (`fromCounterpart`), the safe side — one event fewer, never two.
 */
function counterpartAddresses(fields: Record<string, LedgerValue>): string[] {
  const from = typeof fields.from_address === 'string' ? normalizeEmail(fields.from_address) : null
  if (!from) return []
  const domain = emailDomain(from)
  return domain && !isFreeMailDomain(domain) ? [from, `@${domain}`] : [from]
}

export function createReplySchedules(deps: ReplySchedulesDeps) {
  const inFlight = new Set<string>()
  /**
   * One member's rows one after another (in this process): two 来た連絡 settled for the same time at once would both find
   * it free before either event is made; one after the other, the second sees the first (her busy re-check).
   */
  const lanes = new Map<string, Promise<void>>()
  const pending = new Set<Promise<void>>()
  const track = (p: Promise<void>) => {
    pending.add(p)
    void p.finally(() => pending.delete(p))
  }

  const log = <W extends string>(what: Fixed<W>, r: ServiceWriteResult) => {
    if (!r.ok) logWarn('reply-schedules', what, { written: false, reason: logCode(r.reason) })
  }
  /** A history line; `told` = she hears it too (a notice), else a quiet one. */
  const note = (companyId: string, handle: CompanyData, interactionId: string, text: string, told = false) => {
    log('note', deps.writer.transition(companyId, {
      recordId: interactionId, action: told ? INBOX_ACTIONS.calendarConflict : INBOX_ACTIONS.calendarNoted,
      expectedVersion: fieldsOf(handle, interactionId).version, to: null, actor: INBOX_ACTOR, note: text, quiet: !told,
    }))
  }
  const move = (handle: CompanyData, row: InboxScheduleRow, from: ScheduleState[], change: Parameters<CompanyData['inbox']['moveSchedule']>[2]) =>
    handle.inbox.moveSchedule(row.interactionId, from, change, deps.clock.now())

  /** A write that did not happen: no permission → stop with a line; anything else → try again later, then give up quietly. */
  function failed(companyId: string, handle: CompanyData, row: InboxScheduleRow, reason: CalendarWriteFailure): void {
    if (reason === 'not-allowed') {
      if (move(handle, row, [row.state], { state: 'refused' })) note(companyId, handle, row.interactionId, SCHEDULE_WORDS.refused)
      return
    }
    const attempts = row.attempts + 1
    if (attempts >= REPLY_SCHEDULE_LIMITS.maxAttempts) {
      // A `creating` row given up: an event made by a try whose answer was lost may be there (Google unreachable six times
      // in a row, so it could not be taken away either). Logged without content; left to the member.
      if (row.state === 'creating') logWarn('reply-schedules', 'gave up creating', { tries: attempts, reason: logCode(reason), company: logId(companyId) })
      move(handle, row, [row.state], { state: 'skipped', attempts })
      return
    }
    move(handle, row, [row.state], { attempts, nextTryMs: deps.clock.nowMs() + REPLY_SCHEDULE_LIMITS.retryMs })
  }

  /**
   * Nothing is to be put (the 来た連絡 gone, the meeting begun, their invitation there): a `pending` row ends at once; a
   * `creating` one first takes away what an earlier try may have made (never an event without a line and an undo).
   */
  async function withdraw(companyId: string, handle: CompanyData, row: InboxScheduleRow, line: string | null, told = false): Promise<void> {
    if (row.state === 'creating') {
      const back = await deps.calendar.remove(companyId, row.userId, row.eventId)
      if (!back.ok) { failed(companyId, handle, row, back.reason); return }
    }
    if (move(handle, row, [row.state], { state: 'skipped' }) && line) note(companyId, handle, row.interactionId, line, told)
  }

  async function step(companyId: string, interactionId: string): Promise<void> {
    const handle = deps.companyData.forCompany(companyId)
    const seen = handle.inbox.schedule(interactionId)
    if (!seen || seen.startMs === null || seen.endMs === null) return
    if (seen.state !== 'pending' && seen.state !== 'creating' && seen.state !== 'created') return
    const nowMs = deps.clock.nowMs()
    // One worker per row at a time, across processes too: the row is taken for LEASE_MS by compare-and-set (a call ends
    // well within it); a worker that stops half-way leaves it to the clock after the lease.
    if (!handle.inbox.leaseSchedule(interactionId, seen.state, seen.nextTryMs, nowMs, nowMs + REPLY_SCHEDULE_LIMITS.leaseMs, deps.clock.now())) return
    const row = handle.inbox.schedule(interactionId)
    if (!row || row.startMs === null || row.endMs === null) return
    const interaction = handle.records.byIds([interactionId])[0]
    const cur = fieldsOf(handle, interactionId)
    const label = slotLabel(row.startMs, row.endMs, DEFAULT_COMPANY_TIME_ZONE)
    const addresses = counterpartAddresses(cur.fields)
    const neighbours = async (): Promise<ScheduleNeighbour[] | CalendarWriteFailure> => {
      const r = await deps.calendar.around(companyId, row.userId, row.startMs!, row.endMs!, addresses)
      if (!r.ok) return r.reason
      return r.events.map(e => ({ id: e.id, fromCounterpart: addresses.length > 0 ? e.withAddress : e.attendeeCount > 0 }))
    }

    if (row.state === 'created') {
      if (row.endMs <= nowMs) { move(handle, row, ['created'], { nextTryMs: NEVER }); return }
      const around = await neighbours()
      if (typeof around === 'string') { move(handle, row, ['created'], { nextTryMs: nowMs + REPLY_SCHEDULE_LIMITS.watchMs }); return }
      if (scheduleAction('created', row.eventId, around) === 'keep') { move(handle, row, ['created'], { nextTryMs: nowMs + REPLY_SCHEDULE_LIMITS.watchMs }); return }
      // Their invitation came: ours goes (owner: the invitation wins).
      const removed = await deps.calendar.remove(companyId, row.userId, row.eventId)
      if (!removed.ok) { move(handle, row, ['created'], { nextTryMs: nowMs + REPLY_SCHEDULE_LIMITS.watchMs }); return }
      if (move(handle, row, ['created'], { state: 'replaced' })) note(companyId, handle, interactionId, SCHEDULE_WORDS.replaced(label))
      return
    }
    // The 来た連絡 gone, no longer hers, or the meeting already begun: nothing is put.
    if (!interaction || interaction.removedAt !== null || cur.fields.assignee !== row.userId || row.startMs <= nowMs) {
      await withdraw(companyId, handle, row, null)
      return
    }
    // Every try asks again (a retry too): their invitation over the slot → none of ours.
    const around = await neighbours()
    if (typeof around === 'string') { failed(companyId, handle, row, around); return }
    if (scheduleAction('pending', row.eventId, around) === 'skip_invited') {
      await withdraw(companyId, handle, row, SCHEDULE_WORDS.skippedInvited(label))
      return
    }
    // Right before the event is made (owner decision 2026-12-16), on every try (a retry too: she may have booked the time
    // since): anything else of hers over the slot now → none made, and she is told (a line with a notice), never two
    // meetings at once. Not when our own event (ACB's id) is already over the slot — the taken times carry no id, so it
    // would count against itself; the create then finds it (`already`).
    if (!around.some(e => e.id === row.eventId)) {
      const taken = await deps.busy.busyBetween(companyId, row.userId, row.startMs, row.endMs, DEFAULT_COMPANY_TIME_ZONE)
      if (!taken.ok) {
        failed(companyId, handle, row, taken.reason === 'not-connected' ? 'not-allowed' : taken.reason === 'stopped' ? 'stopped' : 'unavailable')
        return
      }
      if (taken.busy.some(b => b.startMs < row.endMs! && b.endMs > row.startMs!)) {
        await withdraw(companyId, handle, row, SCHEDULE_WORDS.busy(label), true)
        return
      }
    }
    // The lookups took time: still hers, still ahead (never an event after its start).
    const fresh = fieldsOf(handle, interactionId)
    const live = handle.records.byIds([interactionId])[0]
    if (!live || live.removedAt !== null || fresh.fields.assignee !== row.userId || row.startMs <= deps.clock.nowMs()) {
      await withdraw(companyId, handle, row, null)
      return
    }
    // The intent is recorded before the call: from here every try uses the same id (never a second event).
    if (row.state === 'pending' && !move(handle, row, ['pending'], { state: 'creating' })) return
    const made = await deps.calendar.create(companyId, row.userId, {
      eventId: row.eventId,
      title: scheduleEventTitle(typeof cur.fields.counterpart_text === 'string' ? cur.fields.counterpart_text : null, interaction.title),
      // The record only: the subject is in the title, nothing of the mail here.
      description: `ACB の連絡への返事で決まった日時です（ACB が入れました。ほかの人は招待していません）。\n記録: ${interactionId}`,
      startMs: row.startMs, endMs: row.endMs, timeZone: DEFAULT_COMPANY_TIME_ZONE,
    })
    const now = handle.inbox.schedule(interactionId)
    if (!now || now.state !== 'creating') return
    if (!made.ok) { failed(companyId, handle, now, made.reason); return }
    // Its id was used and the event is gone (she deleted it): nothing is there to tell of or undo.
    if (made.outcome === 'gone') { move(handle, now, ['creating'], { state: 'skipped' }); return }
    // Written already by a try that stopped before the row moved (one event per 来た連絡, so one such entry): taken as it is.
    const written = handle.records.ledger(interactionId).filter(e => e.action === INBOX_ACTIONS.calendarAdded).at(-1)
    if (written) {
      move(handle, now, ['creating'], { state: 'created', entryVersion: written.version, nextTryMs: nowMs + REPLY_SCHEDULE_LIMITS.watchMs })
      return
    }
    const entry = deps.writer.transition(companyId, {
      recordId: interactionId, action: INBOX_ACTIONS.calendarAdded, expectedVersion: fieldsOf(handle, interactionId).version,
      // She hears it (the assignee, the inbox being the actor), with ［元に戻す］: its undo deletes exactly this event (afterAct).
      to: null, actor: INBOX_ACTOR, note: SCHEDULE_WORDS.added(label),
    })
    if (entry.ok) {
      move(handle, now, ['creating'], { state: 'created', entryVersion: entry.entry.version, nextTryMs: nowMs + REPLY_SCHEDULE_LIMITS.watchMs })
      return
    }
    log('calendar added', entry)
    // No entry to undo it by: the event goes again (never on her calendar without a line and an undo).
    await withdraw(companyId, handle, now, null)
  }

  function run(companyId: string, interactionId: string): Promise<void> {
    const key = `${companyId}:${interactionId}`
    if (inFlight.has(key)) return Promise.resolve()
    inFlight.add(key)
    const lane = `${companyId}:${deps.companyData.forCompany(companyId).inbox.schedule(interactionId)?.userId ?? ''}`
    const p = (lanes.get(lane) ?? Promise.resolve())
      .then(() => step(companyId, interactionId))
      .catch(err => logWarn('reply-schedules', 'step failed', { error: logErrorName(err) }))
      .finally(() => inFlight.delete(key))
    lanes.set(lane, p)
    void p.finally(() => { if (lanes.get(lane) === p) lanes.delete(lane) })
    track(p)
    return p
  }

  return {
    /** Her AI read one slot (the row is `pending`): put it on her calendar now (not awaited by the caller). */
    onScheduleRead(companyId: string, interactionId: string): void {
      if (deps.enabled && !deps.enabled(companyId)) return
      void run(companyId, interactionId)
    },

    /** The server clock: retries and the watch for the counterpart's invitation, a few rows per company and run. */
    async sweep(companyId: string): Promise<number> {
      if (deps.enabled && !deps.enabled(companyId)) return 0
      const handle = deps.companyData.forCompany(companyId)
      const due = handle.inbox.schedulesDue(['pending', 'creating', 'created'], deps.clock.nowMs(), REPLY_SCHEDULE_LIMITS.perRun)
      for (const row of due) await run(companyId, row.interactionId)
      return due.length
    },

    /**
     * The record engine's afterAct (also after an undo): the undo of 「カレンダーに予定を入れました」 deletes that event.
     * Only the entry this row made (its version), only while it is `created`.
     */
    afterAct(companyId: string, change: { type: string; entry: { recordId: string; action: string; actorId: string; reversesVersion?: number | null } }): void {
      if (change.type !== 'interaction' || change.entry.action !== 'undo') return
      const handle = deps.companyData.forCompany(companyId)
      const row = handle.inbox.schedule(change.entry.recordId)
      // Only her own undo (the engine allows no one else: UNDO_ONLY_BY_ASSIGNEE); her calendar is touched with her permission.
      if (!row || row.state !== 'created' || row.entryVersion === null || row.entryVersion !== change.entry.reversesVersion || change.entry.actorId !== row.userId) return
      track((async () => {
        const removed = await deps.calendar.remove(companyId, row.userId, row.eventId)
        if (removed.ok) move(handle, row, ['created'], { state: 'undone' })
        else note(companyId, handle, row.interactionId, SCHEDULE_WORDS.undoFailed)
      })().catch(err => logWarn('reply-schedules', 'undo failed', { error: logErrorName(err) })))
    },

    /** Tests: every call started has finished. */
    async whenIdle(): Promise<void> {
      while (pending.size > 0) await Promise.all([...pending])
    },
  }
}

export type ReplySchedules = ReturnType<typeof createReplySchedules>
