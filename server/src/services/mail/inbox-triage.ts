/**
 * Whether a message needs a reply: the AI's turn on it (what it sees, its judgement, a turn that cannot finish because
 * the original is gone, and the sweep of ones stuck), and the member's own 「返事が要る」 over the AI's 「要らない」.
 */
import { INBOX_ACTIONS, INBOX_ACTOR } from '../../../shared/core/core-types'
import { aiClosedAsNoReply } from '../../../shared/core/interaction-closure'
import type { LedgerValue } from '../../../shared/core/record-ledger'
import { isDateValue } from '../../../shared/core/record-types'
import { replyTarget } from '../../../shared/core/task-settings'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../../shared/core/calendar'
import type { InboxItemView, InboxJudgementResult, InboxNeedsReplyResult } from '../../../shared/types/inbox'
import type { ThreadUnavailableReason } from '../../../shared/types/threads'
import type { CompanyData } from '../../ports/company-data'
import type { RecordRow } from '../../ports/records'
import { type Member, ok, refuse, type Outcome, recordReader, readableRows, placeOfRow, type ServiceActor, NOT_AI_TURN, VERSION_CONFLICT, INBOX_LIMITS, SUBJECT_NONE, REPLIED_THERE, str, isObject, oneLine, fieldsOf, type InboxContext } from './inbox-core'
import { memberReads, seenWorkFrom } from './message-work'
import { logCode, logWarn } from '../../lib/error-log'
import type { InboxOwnReply } from './inbox-own-reply'

export const PERSON_DECIDED = { error: '人が「やることにする」と決めた連絡です。AI はやることにしないにはできません', code: 'PERSON_DECIDED' }

/** 「返事が要る」 on a message that is not one the AI closed as 「返事は要らない」 by itself, or not the member's own. */
export const NOT_AI_NO_REPLY = { error: 'この連絡は、AI が「返事は要らない」とした、あなたの連絡ではありません', code: 'NOT_AI_NO_REPLY' }
/** 「返事が要る」 on a message something was already made from (a 返事のお願い, a task). */
export const ALREADY_MADE = { error: 'この連絡からは、もう返事のお願いかタスクができています', code: 'ALREADY_MADE' }
/** The 返事のお願い's first entry when the member made it with 「返事が要る」. */
export const NEEDS_REPLY_NOTE = '返事が要るとしました'

/**
 * The original is gone (inbox.md "When the original is gone"): deleted, or no longer visible to the member, or the message
 * never had a pointer to it. No retry of the AI's turn can read it, so it goes to its person. Every other reason
 * (not connected, turned off, stopped, a passing error) can change, and the AI's turn is retried as before.
 */
export const SOURCE_GONE_REASONS: readonly ThreadUnavailableReason[] = ['not-found', 'no-thread']
/** The AI's turn on a message (client/shared/ai-turn-steps/inbox-triage.ts). */
const TRIAGE_STEP = 'inbox-triage'
/** How often the sweep asks again about a message whose original still reads, and how many it asks about per company and pass. */
const STUCK_ASK_AGAIN_MS = 24 * 60 * 60 * 1000
const STUCK_PER_PASS = 20
const STUCK_PAGE = 500
/** The channels the thread reading knows (services/mail/threads.ts): only there does 「no pointer」 mean none will ever come. */
const READ_CHANNELS = new Set(['email', 'chat', 'slack'])
/** The note when the original is gone and the message leaves the list (「AI が済ませたもの」, 経緯). */
export const SOURCE_GONE_CLOSED_NOTE = '元の連絡が見つからないため、やることから外しました（消されたか、見られなくなっています）'
/** The same for a message a person put back: 確認待ち (the person reads it in 経緯 and on the 確認待ち row). */
export const SOURCE_GONE_NOTE = '元の連絡が見つからないため、AI では判断できませんでした（消されたか、見られなくなっています）'

/** The note when a business's step drafted the reply. */
export const DRAFTED_BY_STEP_NOTE = '業務の手順で、AI が返事の下書きを作りました'

/** To the AI: the member turned 返事のお願い off, so its judgement made none (there is nothing to draft for). */
export const REPLY_NOT_PICKED_NOTE = 'メンバーが「使う記録」で返事のお願いをオフにしているため、返事のお願いは作りませんでした。下書きも作らず、ここで終わってください。'

export function createInboxTriage(ctx: InboxContext, ownReply: { replyCheckTasks: InboxOwnReply['replyCheckTasks'] }) {
  const { deps, clock, handleOf, notFound, disabled, featureOn, featureOff, memberOf, readable, counterpartOf, replyRequestsOf, followingUp } = ctx
  const { replyCheckTasks } = ownReply

  /** When the sweep last asked about a stuck message (this process only: `settleStuck`). */
  const stuckAskedAt = new Map<string, number>()
  /** The last message each company's sweep looked at (absent: from the start). */
  const stuckAfter = new Map<string, string>()

  /** A person put this message into 届いた (「やることにする」, an undo …; not 「自分の担当にする」): it is never set aside over them. */
  function putBackByPerson(handle: CompanyData, recordId: string): boolean {
    const into = [...handle.records.ledger(recordId)].reverse().find(e => e.toState === 'received' && e.fromState !== 'received')
    return !!into && into.actorKind === 'human' && into.action !== INBOX_ACTIONS.claimed
  }

  /**
   * What every 返事のお願い made for this message starts with, whoever makes it (the AI's judgement, the member's 「返事が要る」):
   * the message's place (never wider), when it came, the company's 目安 for it, and its links — the message, its まとまり,
   * the 相手 (名寄せ again: a 相手 made since the message came is found now, identity.md resolveAddress).
   */
  function replyRequestBase(member: Member, handle: CompanyData, row: RecordRow, fields: Record<string, LedgerValue>) {
    const settings = deps.taskSettings(member.companyId)
    const occurred = str(fields.occurred_at) ?? clock.now()
    const guideline = replyTarget(occurred, settings.reply, settings.companyHolidays.map(h => h.date)).date
    const links = handle.records.linksFrom([row.id])
    const linked = (name: string) => links.filter(l => l.name === name && l.targetId).map(l => l.targetId as string).slice(0, 1)
    const counterpart = linked('counterpart').length > 0 ? linked('counterpart') : counterpartOf(member, str(fields.from_address))
    return { place: placeOfRow(row), occurred, guideline, links: { interaction: [row.id], counterpart, bundle: linked('bundle') } }
  }

  /** The interaction itself, or a 返事のお願い's interaction — both read by the member; else null. */
  function interactionFor(member: Member, handle: CompanyData, recordId: string): RecordRow | null {
    const own = readable(member, recordId, 'interaction')
    if (own) return own.row
    const request = readable(member, recordId, 'reply_request')
    if (!request) return null
    const linked = handle.records.linksFrom([request.row.id]).find(l => l.name === 'interaction' && l.targetId)
    return linked ? readable(member, linked.targetId, 'interaction')?.row ?? null : null
  }

  /** What the AI sees of an interaction: pointers, its state, what was made for it — only what the member reads. */
  function itemView(member: Member, handle: CompanyData, row: RecordRow): InboxItemView {
    const { state, version, fields } = fieldsOf(handle, row.id)
    const reader = recordReader(member, handle.scopes.listWithRules(), deps.concerned)
    const live = (ids: string[]) => readableRows(reader, member, handle.records, handle.records.byIds(ids))
    const tasks = live(handle.records.candidates({ types: ['task'], link: { name: 'interaction', id: row.id } }, 20).map(r => r.id))
    const requests = replyRequestsOf(handle, row.id)
    const readableRequests = new Set(live(requests.map(r => r.id)).map(r => r.id))
    const cp = handle.records.linksFrom([row.id]).find(l => l.name === 'counterpart' && l.targetId)
    const counterpart = cp ? live([cp.targetId as string])[0] ?? null : null
    return {
      recordId: row.id, channel: str(fields.channel), threadRef: str(fields.thread_ref), sourceRef: str(fields.source_ref),
      messages: handle.inbox.messagesOf(row.id).map(m => ({ messageId: m.messageId, direction: m.direction, occurredAt: m.occurredAt })),
      state, version, title: row.title,
      replyRequests: requests.filter(r => readableRequests.has(r.id)).map(r => ({ id: r.id, state: r.state })),
      tasks: tasks.map(t => ({ id: t.id, title: t.title })),
      counterpart: counterpart ? { id: counterpart.id, title: counterpart.title } : null,
      ...(state === 'replied' ? { replyCheck: {
        tasks: replyCheckTasks(member, handle, row.id),
        // Her AI is asked whether her reply settled one meeting time (the time zone the answer is read in).
        ...(() => {
          const asking = handle.inbox.schedule(row.id)
          return asking?.state === 'reading' && fields.assignee === member.userId ? { schedule: { timeZone: DEFAULT_COMPANY_TIME_ZONE, ask: asking.asked } } : {}
        })(),
      } } : {}),
    }
  }

  /** What a 返事のお願い is in the AI's turn for (B5): the item view tells the PC's AI. */
  function requestView(handle: CompanyData, id: string): NonNullable<InboxItemView['request']> {
    const { state, version, fields } = fieldsOf(handle, id)
    const purpose = state === 'checking' ? 'check_reply' : state === 'preparing' ? (followingUp(handle, id) ? 'follow_up' : 'draft') : 'none'
    return {
      id, state, version, purpose, waitUntil: str(fields.wait_until), due: str(fields.due), endCondition: str(fields.end_condition), triggerKind: str(fields.trigger_kind),
    }
  }

  return {
    /** What the AI judges by (no body; the thread itself is A4's `GET /api/records-ai/threads/:recordId`). */
    item(member: Member, recordId: string): Outcome<InboxItemView> {
      const handle = handleOf(member.companyId)
      if (!handle.records.settings().enabled) return disabled()
      // The interaction itself, or a 返事のお願い and its interaction (B5: with why it is the AI's turn).
      const row = interactionFor(member, handle, recordId)
      if (!row) return notFound()
      const view = itemView(member, handle, row)
      return ok(row.id !== recordId ? { ...view, request: requestView(handle, recordId) } : view)
    },

    /**
     * The AI's judgement of an interaction in its turn (records-ai-inbox):
     * a 返事のお願い (with its end condition and due — the message's own
     * deadline, else the company's 目安), handled, やることにしない (never
     * over a person's 「やることにする」), or 確認待ち.
     */
    judge(member: Member, actor: ServiceActor, recordId: string, body: unknown): Outcome<InboxJudgementResult> {
      const handle = handleOf(member.companyId)
      if (!handle.records.settings().enabled) return disabled()
      if (!featureOn(member.companyId)) return featureOff()
      const found = readable(member, recordId, 'interaction')
      if (!found) return notFound()
      const bad = (error: string) => refuse('bad-request', error, { code: 'BAD_REQUEST' })
      if (!isObject(body)) return bad('本文の形が正しくありません')
      const outcome = body.outcome
      if (outcome !== 'reply' && outcome !== 'no_reply' && outcome !== 'set_aside' && outcome !== 'unsure' && outcome !== 'task') {
        return bad('outcome は reply / no_reply / set_aside / unsure / task のどれかです')
      }
      if (typeof body.expectedVersion !== 'number' || !Number.isInteger(body.expectedVersion)) return bad('expectedVersion が要ります')
      const reason = typeof body.reason === 'string' ? oneLine(body.reason, INBOX_LIMITS.reason) : ''
      if (reason === '') return bad('reason（判断のわけ）が要ります')
      const endCondition = typeof body.endCondition === 'string' ? body.endCondition.normalize('NFC').trim().slice(0, INBOX_LIMITS.endCondition) : ''
      if (body.deadline !== undefined && !isDateValue(body.deadline)) return bad('deadline は YYYY-MM-DD か YYYY-MM-DDTHH:MM です')
      const title = typeof body.title === 'string' ? oneLine(body.title, INBOX_LIMITS.title) : ''
      const deadlineNote = typeof body.deadlineNote === 'string' ? oneLine(body.deadlineNote, INBOX_LIMITS.deadlineNote) : ''

      const cur = fieldsOf(handle, recordId)
      if (cur.state !== 'received' || cur.fields.assignee !== member.userId) return refuse('conflict', NOT_AI_TURN.error, { code: NOT_AI_TURN.code })
      if (body.expectedVersion !== cur.version) return refuse('conflict', VERSION_CONFLICT.error, { code: VERSION_CONFLICT.code, version: cur.version })
      // task: the AI made it (records_create, owner-only) and it names this message as its もとの連絡.
      let taskId: string | null = null
      if (outcome === 'task') {
        const task = readable(member, body.taskId, 'task')
        const links = task ? handle.records.linksFrom([task.row.id]) : []
        if (!task || !links.some(l => l.name === 'interaction' && l.targetId === recordId)) {
          return bad('taskId には、この連絡を「もとの連絡」（interaction）につないだタスクを指定してください')
        }
        taskId = task.row.id
      }
      if (outcome === 'set_aside') {
        // A person's 「やることにする」 / 「自分の担当にする」 wins over the AI (the latest move into 届いた).
        if (putBackByPerson(handle, recordId)) return refuse('conflict', PERSON_DECIDED.error, { code: PERSON_DECIDED.code })
      }

      // The member already answered in the thread (the newest message is ours): no 返事のお願い.
      const seen = handle.inbox.messagesOf(recordId)
      const alreadyReplied = outcome === 'reply' && seen.length > 0 && seen[seen.length - 1].direction === 'out'
      let replyRequestId: string | null = null
      let notPicked = false
      if (outcome === 'reply' && !alreadyReplied) {
        const existing = replyRequestsOf(handle, recordId)[0]
        if (existing) {
          replyRequestId = existing.id
        } else if (deps.ownAiMakes?.(member, actor, { type: 'reply_request', interactionId: recordId })) {
          // The member does not have the AI pick out replies of their own: the message is closed as judged, with no 返事のお願い.
          notPicked = true
        } else {
          const base = replyRequestBase(member, handle, found.row, cur.fields)
          const made = deps.writer.create(member.companyId, {
            type: 'reply_request', title: title || found.row.title,
            ...base.place,
            fields: {
              assignee: member.userId, occurred_at: base.occurred, end_condition: endCondition || null,
              due: typeof body.deadline === 'string' ? body.deadline : base.guideline, guideline_due: base.guideline, due_note: deadlineNote || null,
            },
            links: base.links,
            actor, note: reason,
            // 「準備中」 is the AI's turn (the reply's draft): the person hears of it when it is handed over.
            quiet: true,
          })
          if (!made.ok) return refuse('conflict', '返事のお願いを作れませんでした', { code: 'NOT_CREATED', reason: made.reason })
          replyRequestId = made.record.id
        }
      }
      const handled = outcome === 'reply' || outcome === 'no_reply' || outcome === 'task'
      const to = handled ? 'handled' : outcome === 'set_aside' ? 'excluded' : 'unsure'
      const moved = deps.writer.transition(member.companyId, {
        recordId, action: INBOX_ACTIONS.judged, expectedVersion: cur.version, to, actor,
        note: alreadyReplied ? `${reason}（${REPLIED_THERE[cur.fields.channel === 'chat' ? 'chat' : 'email']}）`
          : notPicked ? `${reason}（返事のお願いをオフにしているため、作りませんでした）` : reason,
        fields: handled ? { needs_reply: outcome === 'reply' && !alreadyReplied && !notPicked } : {},
        quiet: to !== 'unsure',
      })
      if (!moved.ok) return refuse('conflict', VERSION_CONFLICT.error, { code: VERSION_CONFLICT.code })
      // A message without a subject gets the owner's AI's short title — never over a subject it came with.
      const aiTitle = title.slice(0, INBOX_LIMITS.aiTitle).trim()
      if (aiTitle !== '' && found.row.title === SUBJECT_NONE && found.row.personalOwner === member.userId) {
        deps.writer.retitle(member.companyId, recordId, SUBJECT_NONE, aiTitle)
      }
      return ok({ interactionId: recordId, state: to, replyRequestId, taskId, ...(alreadyReplied ? { alreadyReplied: true } : {}), ...(notPicked ? { note: REPLY_NOT_PICKED_NOTE } : {}) })
    },

    /**
     * A step's run drafted the reply to a message (services/plugins/step-arrivals.ts): the message is judged as needing one
     * and its 返事のお願い is the member's now, as after their own AI's draft. Nothing when somebody moved it meanwhile.
     */
    drafted(member: Member, recordId: string, draftId: string): void {
      const handle = handleOf(member.companyId)
      const found = readable(member, recordId, 'interaction')
      if (!found || !featureOn(member.companyId)) return
      const cur = fieldsOf(handle, recordId)
      if (cur.fields.assignee !== member.userId) return
      const by = { actor: INBOX_ACTOR, note: DRAFTED_BY_STEP_NOTE }
      const existing = replyRequestsOf(handle, recordId).filter(r => r.fields.assignee === member.userId)
      for (const r of existing) {
        if (r.state !== 'preparing' && r.state !== 'checking') continue
        const moved = deps.writer.transition(member.companyId, { recordId: r.id, action: INBOX_ACTIONS.draftedByStep, expectedVersion: r.version, to: 'open', fields: { next_actor: member.userId }, ...by, notify: [member.userId] })
        if (!moved.ok) logWarn('inbox', 'a drafted reply was not handed over', { reason: logCode(moved.reason) })
      }
      if (cur.state !== 'received') return
      if (existing.length === 0) {
        const base = replyRequestBase(member, handle, found.row, cur.fields)
        const made = deps.writer.create(member.companyId, {
          type: 'reply_request', title: found.row.title, ...base.place, state: 'open', createOnlyState: true,
          fields: { assignee: member.userId, next_actor: member.userId, occurred_at: base.occurred, due: base.guideline, guideline_due: base.guideline },
          links: { ...base.links, prepared: [draftId] }, ...by,
        })
        if (!made.ok) { logWarn('inbox', 'no 返事のお願い for a drafted reply', { reason: logCode(made.reason) }); return }
      }
      const moved = deps.writer.transition(member.companyId, { recordId, action: INBOX_ACTIONS.judged, expectedVersion: cur.version, to: 'handled', fields: { needs_reply: true }, ...by, quiet: true })
      if (!moved.ok) logWarn('inbox', 'a drafted reply left its message to be judged', { reason: logCode(moved.reason) })
    },

    /**
     * After the member's AI could not finish its turn on a message in 届いた (the run finished as failed: services/ai-runs.ts
     * `afterFailed`, wired in composition.ts) and for one already stuck (`settleStuck`): when the original thread is gone
     * (`SOURCE_GONE_REASONS`), nobody can do anything with it, so the inbox moves it to やることにしなかった with
     * `SOURCE_GONE_CLOSED_NOTE`, telling nobody: it is listed in 「AI が済ませたもの」 with 「決めることに戻す」 (owner decision
     * 2026-12-10). One a person put back into 届いた (やることにする, an undo …) is never taken out again: it goes to them
     * as 確認待ち with `SOURCE_GONE_NOTE` and the `intake_unsure` notice. Anything
     * else (the thread reads, a reason that can pass, the message moved on meanwhile, not the member's turn) changes
     * nothing — so does a run of another step, and one left waiting to be reconciled (an outside result nobody knows: a
     * person looks at the run first). Returns whether it moved the message.
     */
    async afterFailedTriage(member: Member, run: { recordId: string; step: string; state?: string }): Promise<boolean> {
      if (!deps.threadUnreadable || run.step !== TRIAGE_STEP || run.state === 'waiting_reconcile') return false
      const recordId = run.recordId
      const handle = handleOf(member.companyId)
      if (!handle.records.settings().enabled || !featureOn(member.companyId)) return false
      if (!readable(member, recordId, 'interaction')) return false
      const before = fieldsOf(handle, recordId)
      if (before.state !== 'received' || before.fields.assignee !== member.userId) return false
      const reason = await deps.threadUnreadable(member, recordId)
      if (reason === null || !SOURCE_GONE_REASONS.includes(reason)) return false
      // A message of a source the thread reading does not know has no pointer it reads, but is not gone.
      if (reason === 'no-thread' && !READ_CHANNELS.has(String(before.fields.channel ?? ''))) return false
      // At the version read before the thread was asked: anything that moved it meanwhile (the AI, the person) wins.
      const putBack = putBackByPerson(handle, recordId)
      const moved = deps.writer.transition(member.companyId, {
        recordId, action: INBOX_ACTIONS.judged, expectedVersion: before.version, actor: INBOX_ACTOR,
        ...(putBack ? { to: 'unsure', note: SOURCE_GONE_NOTE } : { to: 'excluded', note: SOURCE_GONE_CLOSED_NOTE, quiet: true }),
      })
      if (!moved.ok && moved.reason !== 'stale') logWarn('inbox', 'source gone: not moved', { reason: logCode(moved.reason) })
      return moved.ok
    },

    /**
     * Messages already stuck in 届いた (the server clock, beside the mail poll): the app does not start a failed turn again
     * by itself, so one whose AI run stopped is asked about here — the same check and move as `afterFailedTriage`, whose
     * reads are the member's own. Asked once per server start and then once a day, `STUCK_PER_PASS` per company and pass.
     */
    async settleStuck(companyId: string, between: () => Promise<void> = async () => {}): Promise<number> {
      if (!deps.threadUnreadable || !deps.stoppedRun || !featureOn(companyId)) return 0
      const handle = handleOf(companyId)
      if (!handle.records.settings().enabled) return 0
      let moved = 0
      let asked = 0
      // One page a pass, going on from where the last one stopped: many messages nobody can settle never hide the others.
      const page = handle.records.candidatePage({ types: ['interaction'], states: ['received'] }, stuckAfter.get(companyId) ?? null, STUCK_PAGE)
      if (page.length < STUCK_PAGE) stuckAfter.delete(companyId)
      else stuckAfter.set(companyId, page[page.length - 1].id)
      for (const [i, { id }] of page.entries()) {
        if (asked >= STUCK_PER_PASS) { stuckAfter.set(companyId, page[i - 1].id); break }
        const key = `${companyId}:${id}`
        if (clock.nowMs() - (stuckAskedAt.get(key) ?? -Infinity) < STUCK_ASK_AGAIN_MS) continue
        if (!deps.stoppedRun(companyId, id, TRIAGE_STEP)) continue
        const assignee = fieldsOf(handle, id).fields.assignee
        const member = typeof assignee === 'string' ? memberOf(companyId, assignee) : null
        if (!member) continue
        stuckAskedAt.set(key, clock.nowMs())
        asked += 1
        if (await this.afterFailedTriage(member, { recordId: id, step: TRIAGE_STEP }).catch(() => false)) moved += 1
        await between()
      }
      return moved
    },

    /**
     * 「返事が要る」 (owner decision 2026-12-03, inbox.md "返事が要る"): on a message of 「AI が済ませたもの」 the AI closed as
     * 「返事は要らない」, the member decides a reply is needed — a 返事のお願い for it, made by the member (actor human, note
     * 「返事が要るとしました」, told to nobody), placed like the message, 目安 as its due; in 準備中 when their 自動で進める is
     * on (the AI drafts it, never judging the need again: interaction-closure.ts `actionRefusedByHistory`), else 対応中
     * (their turn at once). The message itself is not moved. Unreadable → the missing record's 404; readable but not
     * the assignee's, or not closed so by the AI (`aiClosedAsNoReply`, the list's own rule) → 409 NOT_AI_NO_REPLY; another
     * version → 409 VERSION_CONFLICT; anything already made from it → 409 ALREADY_MADE (with the 返事のお願い's id only when
     * the member reads it). Checked and made in one transaction: two presses never make two, and a reply of ours that
     * reached the thread since the list (the message's version does not move) is seen.
     */
    needsReply(member: Member, recordId: string, body: unknown): Outcome<InboxNeedsReplyResult> {
      const handle = handleOf(member.companyId)
      if (!handle.records.settings().enabled) return disabled()
      if (!featureOn(member.companyId)) return featureOff()
      const state = (deps.autoRunFor?.(member.companyId, member.userId) ?? true) ? 'preparing' : 'open'
      return deps.transactions.run((): Outcome<InboxNeedsReplyResult> => {
        const found = readable(member, recordId, 'interaction')
        if (!found) return notFound()
        const expected = isObject(body) ? body.expectedVersion : undefined
        if (typeof expected !== 'number' || !Number.isInteger(expected)) return refuse('bad-request', 'expectedVersion が要ります', { code: 'BAD_REQUEST' })
        const cur = fieldsOf(handle, recordId)
        if (cur.fields.assignee !== member.userId) return refuse('conflict', NOT_AI_NO_REPLY.error, { code: NOT_AI_NO_REPLY.code })
        if (cur.version !== expected) return refuse('conflict', VERSION_CONFLICT.error, { code: VERSION_CONFLICT.code, version: cur.version })
        // Work made from it as the member sees it — the list's own judgement (message-work.ts), any state, never capped:
        // her 返事のお願い is always hers to read, so one press never makes a second; work only others read changes nothing.
        const made = seenWorkFrom(handle, [found.row], memberReads(member, handle, deps.typeOff ?? (() => false), deps.concerned)).get(recordId) ?? []
        if (made.length > 0) {
          const own = made.find(r => r.type === 'reply_request')
          return refuse('conflict', ALREADY_MADE.error, { code: ALREADY_MADE.code, ...(own ? { replyRequestId: own.id } : {}) })
        }
        const closed = aiClosedAsNoReply({
          state: cur.state, entries: handle.records.ledger(recordId), assignee: member.userId, madeWork: false,
          repliedInThread: () => handle.inbox.messagesOf(recordId).some(m => m.direction === 'out'),
        })
        if (!closed) return refuse('conflict', NOT_AI_NO_REPLY.error, { code: NOT_AI_NO_REPLY.code })
        const base = replyRequestBase(member, handle, found.row, cur.fields)
        const created = deps.writer.create(member.companyId, {
          type: 'reply_request', title: found.row.title,
          ...base.place,
          fields: { assignee: member.userId, occurred_at: base.occurred, due: base.guideline, guideline_due: base.guideline },
          links: base.links,
          actor: { id: member.userId, kind: 'human', source: null }, note: NEEDS_REPLY_NOTE, state, createOnlyState: true,
          // The member pressed it: nobody else to tell (準備中 is the AI's turn; 対応中 is theirs, on their screen now).
          quiet: true,
        })
        if (!created.ok) return refuse('conflict', '返事のお願いを作れませんでした', { code: 'NOT_CREATED', reason: created.reason })
        return ok({ interactionId: recordId, replyRequestId: created.record.id, state, version: created.entry.version })
      })
    },
  }
}

export type InboxTriage = ReturnType<typeof createInboxTriage>
