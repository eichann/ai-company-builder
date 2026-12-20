/**
 * After the member's own reply (owner FB #19, inbox.md "A meeting time settled by her reply"): whether it finished the
 * tasks made from the message, and the meeting time it settled — read by her AI, or the one her AI chose for the reply.
 */
import { INBOX_ACTIONS, INBOX_ACTOR } from '../../../shared/core/core-types'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../../shared/core/calendar'
import { draftScheduleSlot, mayReadTime, parseScheduleReading, scheduleEventId, SCHEDULE_WORDS, settledSlot, type DraftSchedule, type ScheduleReading } from '../../../shared/core/reply-schedule'
import type { IncomingMessage, InboxChannel, InboxReplyCheckResult, IntakeOutcome } from '../../../shared/types/inbox'
import type { CompanyData } from '../../ports/company-data'
import { type Member, ok, refuse, type Outcome, recordReader, readableRows, type ServiceActor, NOT_AI_TURN, VERSION_CONFLICT, INBOX_LIMITS, REPLIED_THERE, str, isObject, oneLine, fieldsOf, type InboxContext } from './inbox-core'

export const NOT_FROM_THIS_REPLY = { error: 'この連絡から作った、あなたが担当でまだ終わっていないタスクだけを扱えます', code: 'NOT_FROM_THIS_REPLY' }
export const NEEDS_CHECK = { error: '「確かめてから」のタスクは、確かめる人の OK で完了します。open にしてください', code: 'NEEDS_CHECK' }

/** A task the member's reply may have finished (owner FB #19): open, theirs to work on — not 準備中 (the AI's), not waiting for acceptance or a check. */
const REPLY_CHECK_TASK_STATES = ['todo', 'in_progress', 'waiting']
/** The note on a task the member's reply did not finish (owner FB #19). */
export const REPLY_NOTED = '返事は済み'
/** The note on a task the member's reply finished (the notice `replied_done` says it to them). */
export const REPLIED_DONE = '返事をしたので完了にしました'
/** The most tasks one reply check decides. */
const REPLY_CHECK_MAX = 20

export function createInboxOwnReply(ctx: InboxContext, receive: (companyId: string, reporterId: string, raw: unknown) => IntakeOutcome) {
  const { deps, clock, handleOf, notFound, disabled, featureOn, featureOff, settingsOf, memberOf, readable, replyRequestsOf, logFailure, writerKey, newestWriterOf } = ctx
  /**
   * The tasks the member's own reply may have finished (owner FB #19): made from this message (its
   * `interaction` link), the member's (assignee), readable by them, open and theirs to work on
   * (`REPLY_CHECK_TASK_STATES`). Never another's task.
   */
  function replyCheckTasks(member: Member, handle: CompanyData, interactionId: string) {
    const reader = recordReader(member, handle.scopes.listWithRules(), deps.concerned)
    const ids = handle.records.candidates({ types: ['task'], link: { name: 'interaction', id: interactionId } }, 50).map(r => r.id)
    return readableRows(reader, member, handle.records, handle.records.byIds(ids))
      .filter(r => r.type === 'task')
      .map(r => ({ row: r, ...fieldsOf(handle, r.id) }))
      .filter(t => t.fields.assignee === member.userId && REPLY_CHECK_TASK_STATES.includes(t.state ?? ''))
      .map(t => ({ id: t.row.id, title: t.row.title, state: t.state, version: t.version, canComplete: t.fields.when_done !== 'check' }))
  }

  /**
   * The member's own reply was seen in the thread (owner FB #19): tasks made from the message that are
   * still theirs to do become their AI's check — the interaction goes to 「返事のあとを確かめる」
   * (`replied`, an AI turn on their PC, run when the app opens) — or, with their 自動で進める off,
   * each gets the note 「返事は済み」 and the member decides. Only the interaction's own assignee's
   * reply, only from 対応済み.
   */
  /**
   * The meeting time the reply being received was sent with (`receiveOwnReply`): set only for that one synchronous
   * `receive` of that one message, so nothing else can settle it.
   */
  let sentWithSlot: DraftSchedule | null = null

  /**
   * Her reply carried the meeting time her AI chose (inbox.md "A meeting time the AI chose for a reply"): used instead of
   * reading the sent reply — the same rule as a time read (`settledSlot`), on a row `reading` for her. Not usable → her AI
   * reads the reply as before.
   */
  function settleFromDraft(companyId: string, handle: CompanyData, interactionId: string, schedule: DraftSchedule): void {
    const at = clock.now()
    const settled = draftScheduleSlot(schedule, { timeZone: DEFAULT_COMPANY_TIME_ZONE, nowMs: Date.parse(at) })
    if (!settled.ok) return
    if (handle.inbox.moveSchedule(interactionId, ['reading'], { state: 'pending', startMs: settled.slot.startMs, endMs: settled.slot.endMs, nextTryMs: 0 }, at)) {
      deps.onScheduleRead?.(companyId, interactionId)
    }
  }

  function afterOwnReply(companyId: string, handle: CompanyData, interactionId: string, replierId: string, channel: InboxChannel, answeredHers = false): void {
    const cur = fieldsOf(handle, interactionId)
    // Another reply of hers while her AI is asked for the time: what it read before this one is stale (a corrected time).
    const asking = handle.inbox.schedule(interactionId)
    if (asking?.state === 'reading' && asking.userId === replierId) handle.inbox.askScheduleAgain(interactionId, clock.now())
    if (cur.state !== 'handled' || cur.fields.assignee !== replierId) return
    const member = memberOf(companyId, replierId)
    if (!member) return
    const tasks = replyCheckTasks(member, handle, interactionId)
    const autoRun = deps.autoRunFor?.(companyId, replierId) ?? true
    // Her reply answered a 返事のお願い of hers: her AI also reads whether it settled a meeting time — only when ACB may
    // put it on her calendar, her AI runs by itself (below), and the one rule lets this 来た連絡 be read (`mayReadTime`: none
    // read before; a row still `reading` — she checked it herself, 自分で確かめる — is asked again with this reply; one whose
    // last reply only offered times, `proposed`, is read for their pick).
    const earlier = handle.inbox.schedule(interactionId)
    const readTime = answeredHers && (deps.calendarWritable?.(companyId, replierId) ?? false) && mayReadTime(earlier, replierId)
    if (tasks.length === 0 && !readTime) return
    if (autoRun) {
      const moved = deps.writer.transition(companyId, {
        recordId: interactionId, action: INBOX_ACTIONS.replySeen, expectedVersion: cur.version, to: 'replied',
        actor: INBOX_ACTOR, note: REPLIED_THERE[channel], quiet: true,
      })
      logFailure('reply check', moved)
      if (moved.ok && readTime) {
        const now = clock.now()
        // Asked again after proposals: back to `reading` (compare-and-set: a second copy of this reply finds it moved), one
        // more `ask` so nothing read before counts, and started now (`createdAt`: the time ACB sent with it may still settle
        // it when her Sent mail of this reply came in first, `receiveOwnReply`).
        if (earlier?.state === 'proposed') {
          if (handle.inbox.moveSchedule(interactionId, ['proposed'], { state: 'reading', createdAt: now }, now)) handle.inbox.askScheduleAgain(interactionId, now)
        } else handle.inbox.startSchedule({ interactionId, userId: replierId, state: 'reading', eventId: scheduleEventId(companyId, interactionId), createdAt: now })
        // This very reply carried the time her AI chose: that time, once the reply counted as her answer (above).
        if (sentWithSlot) settleFromDraft(companyId, handle, interactionId, sentWithSlot)
      }
      return
    }
    for (const t of tasks) {
      logFailure('reply noted', deps.writer.transition(companyId, {
        recordId: t.id, action: INBOX_ACTIONS.replyNoted, expectedVersion: t.version, to: null, actor: INBOX_ACTOR,
        note: `${REPLY_NOTED}（${REPLIED_THERE[channel]}）`, quiet: true,
      }))
    }
  }

  return {
    replyCheckTasks, afterOwnReply,
    /**
     * A reply ACB sent for her (`ReplySent`), with the meeting time its AI chose when the sent version carried one: received
     * as any reply of hers; the time is used only if this message counts as her answer and her AI would be asked for the
     * time (`afterOwnReply`).
     */
    receiveOwnReply(companyId: string, reporterId: string, raw: IncomingMessage, schedule: DraftSchedule | null): IntakeOutcome {
      sentWithSlot = schedule
      let outcome: IntakeOutcome
      try { outcome = receive(companyId, reporterId, raw) } finally { sentWithSlot = null }
      // Her Sent mail / Slack's signal of this very message came in first (the time then not known): when that is what
      // started her AI's reading of the time (her row, started once it was seen), the time she sent settles it instead.
      if (outcome === 'duplicate' && schedule) {
        const handle = handleOf(companyId)
        const known = handle.inbox.message(raw.channel, raw.messageId)
        const row = known?.direction === 'out' ? handle.inbox.schedule(known.interactionId) : null
        // …and only while it is her newest message there: a reply she sent after it (a correction) is what counts.
        const newestOut = known ? handle.inbox.messagesOf(known.interactionId).filter(x => x.direction === 'out').at(-1) : undefined
        if (known && row?.state === 'reading' && row.userId === reporterId && row.createdAt >= known.seenAt && newestOut?.messageId === known.messageId) {
          settleFromDraft(companyId, handle, known.interactionId, schedule)
        }
      }
      return outcome
    },

    /**
     * Whether her reply to this 来た連絡, sent now to `recipients` (a mail's To / CC; none for Slack), would have its meeting
     * time put on her calendar (audit H04: the draft's card says so only then) — `afterOwnReply`'s `readTime` and
     * `continueThread`'s `answeredHers` as they stand before it goes: the inbox on, ACB may write her calendar, her 自動で進める
     * on, the 来た連絡 hers and 対応済み, no time read for it before (a row still `reading` is asked again), a 返事のお願い she
     * still owes on it (準備中 / 対応中: her reply moves it whatever it says — one she already answered moves only when the
     * reply is read so, unknown before it goes; with the company's 「社内の誰かが返信したとき」 = 終わりにする, any open one of hers), and for a mail: one message came in and its writer is among `recipients`
     * (`ownMessageSeen`'s `reachesSender`). A forecast that fails closed: what happens is decided when the reply is seen.
     */
    replyTimeWouldBePut(companyId: string, userId: string, interactionId: string, recipients: readonly string[]): boolean {
      if (!featureOn(companyId)) return false
      if (!(deps.calendarWritable?.(companyId, userId) ?? false)) return false
      if (!(deps.autoRunFor?.(companyId, userId) ?? true)) return false
      const handle = handleOf(companyId)
      const cur = fieldsOf(handle, interactionId)
      if (cur.state !== 'handled' || cur.fields.assignee !== userId) return false
      if (!mayReadTime(handle.inbox.schedule(interactionId), userId)) return false
      if (cur.fields.channel === 'email') {
        // As when it is seen: written to the 来た連絡's sender (`addressedToSender`) and to the writer of their newest mail
        // (`reachesSender`).
        const to = new Set(recipients.map(a => writerKey(a)))
        const sender = newestWriterOf(handle, interactionId)
        const first = writerKey(str(cur.fields.from_address))
        if (!sender || !first || !to.has(sender) || !to.has(first)) return false
      }
      // 「社内の誰かが返信したとき」 = 終わりにする: her reply (sent now, after any 「やり直す」) ends any open one of hers too.
      const anyOpen = settingsOf(companyId).memberReply === 'close'
      return replyRequestsOf(handle, interactionId).some(r => r.fields.assignee === userId && (anyOpen || r.state === 'preparing' || r.state === 'open'))
    },

    /**
     * The member's AI after their own reply (owner FB #19, records-ai-inbox `reply-check`): each task
     * made from this message is completed (`done`: the reply finished it; the member is told
     * 「返事をしたので完了にしました」 and may undo it, the entry being their AI's) or keeps a note
     * (`open`: 「返事は済み」). Server-side guard: only on an interaction in 「返事のあとを確かめる」 whose
     * assignee is the member, only the tasks `replyCheckTasks` lists — anything else refuses the
     * whole request before anything is written. Completes, never archives; then the message is
     * handled again.
     */
    replyCheck(member: Member, actor: ServiceActor, recordId: string, body: unknown): Outcome<InboxReplyCheckResult> {
      const handle = handleOf(member.companyId)
      if (!handle.records.settings().enabled) return disabled()
      if (!featureOn(member.companyId)) return featureOff()
      const found = readable(member, recordId, 'interaction')
      if (!found) return notFound()
      const bad = (error: string) => refuse('bad-request', error, { code: 'BAD_REQUEST' })
      if (!isObject(body) || !Array.isArray(body.tasks)) return bad('tasks（タスクごとの判断）が要ります')
      if (typeof body.expectedVersion !== 'number' || !Number.isInteger(body.expectedVersion)) return bad('expectedVersion が要ります')
      if (body.tasks.length > REPLY_CHECK_MAX) return bad(`一度に決められるのは ${REPLY_CHECK_MAX} 件までです`)
      const decisions: Array<{ taskId: string; outcome: 'done' | 'open'; note: string }> = []
      for (const d of body.tasks as unknown[]) {
        if (!isObject(d) || typeof d.taskId !== 'string' || (d.outcome !== 'done' && d.outcome !== 'open')) return bad('tasks の各項目は { taskId, outcome: done | open } です')
        const taskId = d.taskId
        if (decisions.some(x => x.taskId === taskId)) return bad('同じタスクが二度あります')
        decisions.push({ taskId, outcome: d.outcome, note: typeof d.note === 'string' ? oneLine(d.note, INBOX_LIMITS.reason) : '' })
      }
      const cur = fieldsOf(handle, recordId)
      if (cur.state !== 'replied' || cur.fields.assignee !== member.userId) return refuse('conflict', NOT_AI_TURN.error, { code: NOT_AI_TURN.code })
      if (body.expectedVersion !== cur.version) return refuse('conflict', VERSION_CONFLICT.error, { code: VERSION_CONFLICT.code, version: cur.version })
      // A meeting time her reply settled: read only when asked (the row is `reading`); strict, before anything is written.
      const reading = handle.inbox.schedule(recordId)
      let slotRead: ScheduleReading | null = null
      if (reading?.state === 'reading' && reading.userId === member.userId && body.schedule !== undefined) {
        const parsed = parseScheduleReading(body.schedule)
        if ('error' in parsed) return bad(parsed.error)
        slotRead = parsed
      }
      // The guard: the member's own open tasks from this very message — nothing else, checked before any write.
      const eligible = new Map(replyCheckTasks(member, handle, recordId).map(t => [t.id, t]))
      for (const d of decisions) {
        const t = eligible.get(d.taskId)
        if (!t) return refuse('conflict', NOT_FROM_THIS_REPLY.error, { code: NOT_FROM_THIS_REPLY.code })
        if (d.outcome === 'done' && !t.canComplete) return refuse('conflict', NEEDS_CHECK.error, { code: NEEDS_CHECK.code })
      }
      const results: InboxReplyCheckResult['tasks'] = []
      for (const d of decisions) {
        const t = eligible.get(d.taskId)!
        const r = d.outcome === 'done'
          ? deps.writer.transition(member.companyId, {
            recordId: t.id, action: INBOX_ACTIONS.repliedDone, expectedVersion: t.version, to: 'done', actor,
            note: d.note ? `${REPLIED_DONE}（${d.note}）` : REPLIED_DONE,
            // Her own AI did it: she is told (「返事をしたので完了にしました」, with ［元に戻す］).
            notify: [member.userId],
          })
          : deps.writer.transition(member.companyId, {
            recordId: t.id, action: INBOX_ACTIONS.replyNoted, expectedVersion: t.version, to: null, actor,
            note: d.note ? `${REPLY_NOTED}（${d.note}）` : REPLY_NOTED, quiet: true,
          })
        logFailure('reply check task', r)
        results.push({ taskId: t.id, outcome: d.outcome, ok: r.ok, ...(r.ok ? { version: r.entry.version } : {}) })
      }
      const moved = deps.writer.transition(member.companyId, {
        recordId, action: INBOX_ACTIONS.replyChecked, expectedVersion: cur.version, to: 'handled', actor, quiet: true,
      })
      logFailure('reply checked', moved)
      // The meeting time: exactly one unambiguous slot → put on her calendar (pending, then the writer); anything else → nothing.
      let schedule: InboxReplyCheckResult['schedule']
      let pickedMeanwhile = false
      if (moved.ok && reading?.state === 'reading' && reading.userId === member.userId) {
        const at = clock.now()
        // A time read before another reply of hers (`ask` behind the row's): not put — she may have corrected it.
        const stale = slotRead?.outcome === 'one' && slotRead.ask !== reading.asked
        const settled = stale ? { ok: false as const, why: 'unclear' as const }
          : slotRead ? settledSlot(slotRead, { timeZone: DEFAULT_COMPANY_TIME_ZONE, nowMs: Date.parse(at) }) : { ok: false as const, why: 'none' as const }
        if (settled.ok) {
          if (handle.inbox.moveSchedule(recordId, ['reading'], { state: 'pending', startMs: settled.slot.startMs, endMs: settled.slot.endMs, nextTryMs: 0 }, at)) {
            schedule = 'pending'
            deps.onScheduleRead?.(member.companyId, recordId)
          }
        } else if (slotRead?.outcome === 'proposed' && slotRead.ask === reading.asked) {
          // Her reply only offered times: nothing settled, nothing said; the reply that takes their pick may be read.
          if (handle.inbox.moveSchedule(recordId, ['reading'], { state: 'proposed' }, at)) {
            schedule = 'proposed'
            // Their pick came in while this check ran (the 来た連絡 was 「返事のあとを確かめる」, so it did not go back to the
            // AI then): with nothing open about it, it is the AI's to judge now — never left unseen.
            const newest = handle.inbox.messagesOf(recordId).at(-1)
            const now = fieldsOf(handle, recordId)
            if (newest?.direction === 'in' && replyRequestsOf(handle, recordId).length === 0 && now.state === 'handled') {
              const back = deps.writer.transition(member.companyId, {
                recordId, action: INBOX_ACTIONS.continued, expectedVersion: now.version, to: 'received', actor: INBOX_ACTOR, note: '', quiet: true,
              })
              logFailure('continued', back)
              if (back.ok) pickedMeanwhile = true
            }
          }
        } else if (handle.inbox.moveSchedule(recordId, ['reading'], { state: 'skipped' }, at)) {
          schedule = 'skipped'
          // Read but not usable (two candidates, no end, a past or impossible date): her history says so. Nothing settled: silent.
          if (settled.why !== 'none') {
            const now = fieldsOf(handle, recordId)
            logFailure('schedule unread', deps.writer.transition(member.companyId, {
              recordId, action: INBOX_ACTIONS.calendarNoted, expectedVersion: now.version, to: null, actor: INBOX_ACTOR, note: SCHEDULE_WORDS.unread, quiet: true,
            }))
          }
        }
      }
      // Not archived there: the AI completed those tasks (owner: the AI's judgement alone never archives).
      // The member's own close (自分で確かめる, a task they complete) does.
      return ok({ interactionId: recordId, state: pickedMeanwhile ? 'received' : moved.ok ? 'handled' : 'replied', tasks: results, ...(schedule ? { schedule } : {}) })
    },
  }
}

export type InboxOwnReply = ReturnType<typeof createInboxOwnReply>
