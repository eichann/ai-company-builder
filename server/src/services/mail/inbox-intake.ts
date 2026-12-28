/**
 * A message comes in (inbox.md "Receiving"): checked, routed by the company's intake settings, joined to the 来た連絡
 * of its thread or made one, and the 返事のお願い it moves (their reply, her own); and our own first message we wait an
 * answer to.
 */
import { INBOX_ACTIONS, INBOX_ACTOR } from '../../../shared/core/core-types'
import { companyDomains, routeIncoming, type RoutedParty } from '../../../shared/core/intake-settings'
import { normalizeEmail } from '../../../shared/core/mail'
import type { LedgerValue } from '../../../shared/core/record-ledger'
import type { DraftSchedule } from '../../../shared/core/reply-schedule'
import { addressedToSender, answersThread, inOwnThread, isReplyOfOurs, ownReplyEnds, plainlyNoAnswer, REPLY_BACK_TO_HER, type OwnMessageSeen } from '../../../shared/core/reply-seen'
import { dmChannelOf, THREAD_TIDY_WORDS } from '../../../shared/core/thread-tidy'
import type { IncomingMessage, IncomingParty, InboxChannel, IntakeOutcome } from '../../../shared/types/inbox'
import type { CompanyData } from '../../ports/company-data'
import type { RecordRow } from '../../ports/records'
import { inAudience, onList, recordReader, placeOfRow, INBOX_LIMITS, SUBJECT_NONE, REPLIED_THERE, THREAD_MATCH_MAX, str, oneLine, fieldsOf, readMessage, type InboxContext } from './inbox-core'
import { logError, logWarn } from '../../lib/error-log'
import type { InboxOwnReply } from './inbox-own-reply'
import type { InboxThreadTidy } from './inbox-thread-tidy'
import { withOurNumbers } from './sent-numbers'

/** Added to that note when her own reply, seen there, ended her 返事のお願い (`shared/core/reply-seen.ts`). */
const SEEN_AND_CLOSED = '（返信を見たので終わりにしました）'

/** How a message of hers was matched to the 来た連絡 it continues (`shared/core/reply-seen.ts` `matched`). */
interface ThreadMatch {
  /** How many records its references or its pointer named: one, or nothing is sure. */
  matched: number
  /** By its thread pointer alone: it changes nothing unless it is her answer, and a chat message is not kept on it. */
  pointerOnly: boolean
}

/** How far back a member's unthreaded chat message counts as the reply to the last message of that DM (B4). */
const DM_REPLY_WINDOW_MS = 3 * 24 * 60 * 60 * 1000

/** A message we sent first and wait an answer to (outbound-mail.md "Waiting for their answer"). */
export interface OwnMessageAwaiting {
  companyId: string
  /** The sender: the 返事のお願い's assignee. */
  userId: string
  /** The interaction the mail service recorded for the sent mail. */
  interactionId: string
  channel: InboxChannel
  /** Our message's id in the inbox's terms (mail: the Message-ID we gave it). */
  messageId: string
  sourceRef: string
  occurredAt: string
  /** 返事の見込み (`wait_until`): the day the member picked, its morning. */
  waitUntil: string
  title: string
  /** 待っているもの: 「〇〇さんからの返事」. */
  waitingOn: string
  /** The first To address (名寄せ when the interaction has no 相手). */
  to: string | null
  /** The task the mail came from, when there is one. */
  taskId: string | null
}

/** What a 返事のお願い for a mail we sent first ends on (the AI checks their answer against it). */
export const AWAITED_END_CONDITION = '送ったメールに相手から返事が来て、こちらがすることがなくなったら終わり（返事の中身で、次にすることがあれば担当に渡す）'

export function createInboxIntake(ctx: InboxContext, after: Pick<InboxOwnReply, 'afterOwnReply' | 'afterSeenFirst'> & { tidyDrafts: InboxThreadTidy['tidyDrafts']; foldInto: InboxThreadTidy['foldInto'] }) {
  const { deps, clock, handleOf, featureOn, takesFor, settingsOf, memberOf, readable, counterpartOf, replyRequestsOf, followingUp, logFailure, writerKey, newestWriterOf, incomingOf, seenMessage } = ctx
  const { afterOwnReply, afterSeenFirst, tidyDrafts, foldInto } = after

  /** Parties with the member each is (the connector's word when it is a member here, else by address). */
  function matchParties(companyId: string, parties: readonly IncomingParty[], byEmail: Map<string, string>): RoutedParty[] {
    return parties.map(p => {
      const given = p.memberId && deps.roleOf(companyId, p.memberId) !== null ? p.memberId : null
      const email = normalizeEmail(p.address)
      return { address: email ?? p.address, memberId: given ?? (email ? byEmail.get(email) ?? null : null) }
    })
  }

  const addressList = (parties: readonly RoutedParty[]): string | null => {
    const kept = parties.slice(0, INBOX_LIMITS.keptAddresses).map(p => p.address).filter((a): a is string => !!a)
    if (kept.length === 0) return null
    const text = JSON.stringify(parties.length > kept.length ? [...kept, `+${parties.length - kept.length}`] : kept)
    return text.length <= 500 ? text : JSON.stringify(kept.slice(0, 5))
  }

  /** The assignee of the task a 返事のお願い came from (its `task` link: a mail we sent first from a task), if any. */
  function taskAssigneeOf(handle: CompanyData, replyRequestId: string): string[] {
    const task = handle.records.linksFrom([replyRequestId]).find(l => l.name === 'task' && l.targetId)?.targetId
    if (!task) return []
    const assignee = fieldsOf(handle, task).fields.assignee
    return typeof assignee === 'string' && assignee !== '' ? [assignee] : []
  }

  /**
   * What is known around her own message in this 来た連絡 (`shared/core/reply-seen.ts`): the sources report; this
   * gathers. ACB's own send — flagged, or a send of hers in flight there (`InboxDeps.sentByAcb`) —, the mail's
   * recipients against the sender, and her own mailbox's conversation pointer against the record's.
   */
  function ownMessageSeen(companyId: string, handle: CompanyData, interaction: RecordRow, msg: IncomingMessage, reporterId: string, how: ThreadMatch): OwnMessageSeen {
    const cur = fieldsOf(handle, interaction.id)
    let reachesSender: boolean | null = null
    let threadAgrees: boolean | null = null
    if (msg.channel === 'email') {
      const sender = newestWriterOf(handle, interaction.id, msg.occurredAt)
      reachesSender = !!sender && [...msg.to, ...(msg.cc ?? [])].some(p => writerKey(p.address) === sender)
      // A conversation id is its mailbox's: compared only when her own connector read the record's first message.
      const first = handle.inbox.messagesOf(interaction.id).find(m => m.sourceRef !== null && m.sourceRef === cur.fields.source_ref)
      const recordThread = str(cur.fields.thread_ref)
      if (first?.reporterId === reporterId && recordThread && msg.threadRef) threadAgrees = recordThread === msg.threadRef
    }
    const sentFromAcb = msg.sentFromAcb === true || (deps.sentByAcb?.(companyId, reporterId, msg) ?? false)
    // Who she wrote to (shared/core/reply-seen.ts `addressedToSender`): the thread's sender as the record keeps it
    // (whoever wrote its first message), her To / CC or the people her chat message mentions, the newest message held.
    const mail = msg.channel === 'email'
    const recordSender = str(cur.fields.from_address)
    const newest = handle.inbox.messagesOf(interaction.id).filter(m => m.occurredAt <= msg.occurredAt)
      .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt)).at(-1)
    const addressed = addressedToSender({
      // ACB's send, reported or (chat) its connector copy first — a card reply whose Slack event comes before ACB's own
      // report must still count: another member's mention in it would take its id, and the report would be a duplicate.
      // A mail is judged by its recipients whatever sent it (the rule ignores this for mail).
      channel: msg.channel, direct: msg.channel === 'chat' && dmChannelOf(msg.messageId) !== null, sentFromAcb,
      sender: recordSender === null ? null : mail ? normalizeEmail(recordSender) : recordSender,
      addressees: [...msg.to, ...(msg.cc ?? [])].map(p => mail ? normalizeEmail(p.address) : p.address).filter((a): a is string => !!a),
      newestIsTheirs: newest?.direction === 'in',
    })
    return {
      replierId: reporterId, occurredAt: msg.occurredAt, sentFromAcb,
      automated: msg.automated === true, matched: how.matched, reachesSender, threadAgrees, addressed,
    }
  }

  /** Who wrote a mail that came in, kept with it (`writerKey`); nothing for our own messages or chat. */
  const writerOf = (msg: IncomingMessage, outgoing: boolean): string | null =>
    !outgoing && msg.channel === 'email' ? writerKey(msg.from.address) : null

  /** A message that is nobody's reply (spec §7-3): an automatic answer, a list mail. */
  const byItself = (msg: IncomingMessage): boolean => msg.automated === true || msg.bulk === true

  /** When she last put this 返事のお願い back in her turn herself (`REPLY_BACK_TO_HER`), or null. */
  const backToHerAt = (handle: CompanyData, replyRequestId: string) =>
    handle.records.ledger(replyRequestId).filter(e => REPLY_BACK_TO_HER.includes(e.action)).at(-1)?.at ?? null

  /** The thread went on: a message answering one the interaction already has. false: matched by pointer alone, nothing done. */
  function continueThread(companyId: string, handle: CompanyData, interaction: RecordRow, msg: IncomingMessage, outgoing: boolean, reporterId: string, reached: string[], how: ThreadMatch = { matched: 1, pointerOnly: false }, sentWith: DraftSchedule | null = null): boolean {
    const at = clock.now()
    // Her own message: what is known about it, before it is kept (it must come after everything that came in).
    const own = outgoing ? ownMessageSeen(companyId, handle, interaction, msg, reporterId, how) : null
    // Not written to whoever wrote what came in (a message to someone else in a thread of several people), automatic, or
    // in another conversation of her mailbox (`isReplyOfOurs`): no reply of the company at all — nothing moves, no draft is put away, nothing of it is kept (a later judgement still sees the
    // thread waiting on her). The one rule (`addressedToSender`) for every path below: the 返事のお願い, 「返事は済み」 on
    // the tasks, thread-tidy's drafts, a message not judged yet. Matched by pointer alone: as unknown (false).
    if (own !== null && !isReplyOfOurs(own)) return !how.pointerOnly
    const answered = own !== null && answersThread(own, incomingOf(handle, interaction.id))
    const replies = replyRequestsOf(handle, interaction.id)
    // Who replied is named only when they can read the record (someone's own record never names another reader).
    const replier = outgoing ? memberOf(companyId, reporterId) : null
    const mayName = (id: string) => {
      const row = handle.records.byIds([id])[0]
      return !!replier && !!row && recordReader(replier, handle.scopes.listWithRules(), deps.concerned).record(row)
    }
    const ends = (r: ReturnType<typeof replyRequestsOf>[number]) => answered && own !== null
      && ownReplyEnds(own, { state: r.state, assignee: r.fields.assignee, readable: mayName(r.id), backToHerAt: backToHerAt(handle, r.id) })
    // Matched by its pointer alone: only her answer ending a 返事のお願い of hers does anything; else nothing is written or kept.
    if (how.pointerOnly && !replies.some(ends)) return false
    // A chat message matched by its pointer alone is not kept on the record: its id may still be another member's
    // mention in the same message (Slack lists the sender's own signal first), which must come in as theirs.
    if (!(how.pointerOnly && msg.channel === 'chat')) handle.inbox.insertMessage({
      channel: msg.channel, messageId: msg.messageId, interactionId: interaction.id, direction: outgoing ? 'out' : 'in', occurredAt: msg.occurredAt, seenAt: at,
      sourceRef: msg.sourceRef, reporterId, fromDigest: writerOf(msg, outgoing), automatic: !outgoing && byItself(msg),
    })
    // Who their message reached reads it, also on a sent mail's 「やりとり」 the company's setting keeps from others
    // (outbound-mail.md "Who reads a sent mail": received mail is never narrowed by it).
    if (!outgoing) handle.inbox.addReached(interaction.id, reached)
    if (outgoing) {
      // Someone of the company replied in the thread (spec §7-3: 返事と終わりは別 — the AI checks, or the setting ends it).
      const close = settingsOf(companyId).memberReply === 'close'
      // Her own answer moved a 返事のお願い of hers (ended it, or her AI checks it): a meeting time it settled may go on her calendar.
      let answeredHers = false
      for (const r of replies) {
        // Hers, owed by her, answered (shared/core/reply-seen.ts): ended as her 「もう返した」 would (owner request
        // 2026-12-16), whatever the company's 「社内の誰かが返信したとき」 — that rule is for a colleague's reply and for what is
        // not known; never for a message matched by its pointer alone, nor one plainly no answer (`plainlyNoAnswer`).
        const end = ends(r)
        const owed = r.state === 'preparing' || r.state === 'open'
        const closes = close && !(own !== null && plainlyNoAnswer(own, backToHerAt(handle, r.id)))
        const to = end ? 'closed' : how.pointerOnly ? null : closes ? 'closed' : owed ? 'checking' : null
        if (to === null) continue
        const moved = deps.writer.transition(companyId, {
          recordId: r.id, action: INBOX_ACTIONS.memberReplied, expectedVersion: r.version, to,
          fields: { trigger_kind: 'our_reply', trigger_ref: msg.sourceRef, ...(replier && mayName(r.id) ? { replied_by: replier.userId } : {}) },
          actor: INBOX_ACTOR, note: end ? `${REPLIED_THERE[msg.channel]}${SEEN_AND_CLOSED}` : REPLIED_THERE[msg.channel], quiet: to === 'checking',
        })
        logFailure('member reply', moved)
        if (moved.ok && answered && r.fields.assignee === reporterId) answeredHers = true
      }
      // Her reply went out there: her drafts made before it are out of date (put away, or 「古いかも」 when she touched
      // one: thread-tidy.ts) — never offered to send as they were. (What is no reply — `isReplyOfOurs` — never got here.)
      tidyDrafts(companyId, handle, interaction.id, { kind: 'our_reply', at: msg.occurredAt, by: reporterId }, msg.messageId)
      // Not judged yet (or 確認待ち): the member answered it themselves — nothing is left to do.
      const cur = fieldsOf(handle, interaction.id)
      // Not one written before their newest message (a Sent mail reported late): that message is still to be judged.
      const newestIn = incomingOf(handle, interaction.id).at(-1)
      const before = newestIn !== undefined && Date.parse(msg.occurredAt) < Date.parse(newestIn.occurredAt)
      if (replies.length === 0 && !before && (cur.state === 'received' || cur.state === 'unsure')) {
        logFailure('replied before judged', deps.writer.transition(companyId, {
          recordId: interaction.id, action: INBOX_ACTIONS.memberReplied, expectedVersion: cur.version, to: 'handled',
          fields: { needs_reply: false }, actor: INBOX_ACTOR, note: REPLIED_THERE[msg.channel], quiet: true,
        }))
      }
      // Tasks made from the message: did the reply finish them? (Their AI checks; owner FB #19.)
      afterOwnReply(companyId, handle, interaction.id, reporterId, msg.channel, answeredHers, sentWith)
      return true
    }
    // An automatic reply is no reply (spec §7-3).
    if (byItself(msg)) return true
    // 返事待ち, or a nudge being drafted or handed over after 返事の見込み passed (B5): the reply came.
    const waiting = replies.filter(r => r.state === 'waiting_reply' || ((r.state === 'preparing' || r.state === 'open') && followingUp(handle, r.id)))
    for (const r of waiting) {
      const moved = deps.writer.transition(companyId, {
        recordId: r.id, action: INBOX_ACTIONS.replyArrived, expectedVersion: r.version, to: 'checking',
        fields: { trigger_kind: 'their_reply', trigger_ref: msg.sourceRef }, actor: INBOX_ACTOR, note: '',
        // The assignee hears 「返事が来た」 (notice `reply_arrived`); the AI's check is their AI's turn.
        // A mail we sent first from a task: that task's assignee hears it too (a notice reaches only a reader).
        notify: [...(typeof r.fields.assignee === 'string' ? [r.fields.assignee] : []), ...taskAssigneeOf(handle, r.id)],
      })
      logFailure('reply arrived', moved)
      // A nudge drafted for it is no longer wanted: never offered to send.
      // The nudge's drafts: out of date now — put away or marked by the one rule below (never one a person touched, never one being sent).
    }
    // A newer message of theirs: a reply drafted for an earlier one is out of date (thread-tidy.ts).
    tidyDrafts(companyId, handle, interaction.id, { kind: 'their_message', at: msg.occurredAt }, msg.messageId)
    if (replies.length > 0) return true
    // Nothing open about it: a handled interaction is the AI's to judge again — and no longer the
    // member's 「済んだ」 (`settled_by`, interaction 6: what 今日終わったこと lists).
    const cur = fieldsOf(handle, interaction.id)
    if (cur.state === 'handled' && typeof cur.fields.assignee === 'string') {
      logFailure('continued', deps.writer.transition(companyId, {
        recordId: interaction.id, action: INBOX_ACTIONS.continued, expectedVersion: cur.version, to: 'received', actor: INBOX_ACTOR, note: '', quiet: true,
        ...(cur.fields.settled_by ? { fields: { settled_by: null } } : {}),
      }))
    }
    return true
  }

  /**
   * The member's own 来た連絡 in the thread her own message names by pointer (`inOwnThread`). Only her own records whose
   * first message her own connector read: never another member's, a department's, or one read from someone else's
   * mailbox. More than one is not sure (`answersThread` wants one).
   */
  function ownThreadOf(handle: CompanyData, msg: IncomingMessage, reporterId: string): RecordRow[] {
    const own = { replierId: reporterId, channel: msg.channel, threadRef: msg.threadRef ?? null }
    const found = handle.records.candidates({
      types: ['interaction'], fields: [{ name: 'thread_ref', values: [own.threadRef] }, { name: 'assignee', values: [reporterId] }],
      notOwnerOnlyOfOthers: reporterId,
    }, THREAD_MATCH_MAX)
    // Cut at the limit: another one of hers may lie past it, so which one it answers is not known.
    if (found.length >= THREAD_MATCH_MAX) return []
    return handle.records.byIds(found.map(r => r.id)).filter(row => {
      if (row.type !== 'interaction' || row.removedAt !== null) return false
      const cur = fieldsOf(handle, row.id)
      const first = handle.inbox.messagesOf(row.id).find(m => m.sourceRef !== null && m.sourceRef === cur.fields.source_ref)
      return inOwnThread(own, {
        personalOwner: row.personalOwner, assignee: cur.fields.assignee, channel: cur.fields.channel, threadRef: cur.fields.thread_ref,
        firstReporterId: first?.reporterId ?? null,
      })
    })
  }

  /**
   * One message (inbox.md "Receiving"), and what an answer among them starts. A copy already known is told of too: a
   * colleague's mailbox may have brought it first, and only its own reader's copy starts anything.
   */
  function receive(companyId: string, reporterId: string, raw: unknown, departmentOnly = false, sentWith: DraftSchedule | null = null): IntakeOutcome {
    const outcome = takeIn(companyId, reporterId, raw, departmentOnly, sentWith)
    const msg = outcome === 'skipped' || departmentOnly || !deps.replyCame ? null : readMessage(raw)
    if (msg) {
      try { deps.replyCame?.(companyId, reporterId, msg) } catch (err) { logError('inbox', 'a step an answer starts was not put down', err) }
    }
    return outcome
  }

  /**
   * Taking one message in: never throws; the outcome is a word, nothing of the message. `sentWith`: the meeting
   * time it was sent with (`receiveOwnReply` only).
   */
  function takeIn(companyId: string, reporterId: string, raw: unknown, departmentOnly = false, sentWith: DraftSchedule | null = null): IntakeOutcome {
    const msg = readMessage(raw)
    if (!msg) { logWarn('inbox', 'a message without the required pointers was skipped'); return 'skipped' }
    const handle = handleOf(companyId)
    if (!handle.records.settings().enabled) return 'skipped'
    // The inbox turned off: nothing comes in (Slack's signals, our own replies) until it is on again.
    if (!featureOn(companyId)) return 'skipped'
    if (deps.roleOf(companyId, reporterId) === null) return 'skipped'
    const known = seenMessage(handle, reporterId, msg)
    if (known) {
      // The same message in another member's mailbox (Bcc, a list): it reached them too.
      if (known.direction === 'in' && msg.outgoing !== true) handle.inbox.addReached(known.interactionId, [reporterId])
      return 'duplicate'
    }
    const settings = settingsOf(companyId)
    const members = deps.memberAddresses(companyId)
    const byEmail = new Map<string, string>()
    for (const m of members) { const e = normalizeEmail(m.email); if (e && !byEmail.has(e)) byEmail.set(e, m.userId) }
    const [from] = matchParties(companyId, [msg.from], byEmail)
    const to = matchParties(companyId, msg.to, byEmail)
    const cc = matchParties(companyId, msg.cc ?? [], byEmail)
    // Ours only when the connector says so: the member's own Sent label (Gmail), their own Slack
    // message, a mail ACB sent. A From header naming a member proves nothing (forwarded, spoofed):
    // such a message is neither ours nor theirs — it moves nothing and nothing of it is kept, so the
    // sender's own Sent copy (reported by that member) is still taken when it comes (audit B-M3).
    const outgoing = msg.outgoing === true
    if (!outgoing && from.memberId !== null) return 'skipped'

    // A thread the company already has: the same interaction — when it concerns its owner.
    const recipients = new Set([...to, ...cc].map(p => p.memberId).filter((m): m is string => !!m))
    const reporterAndRecipients = new Set([reporterId, ...recipients])
    const reporter = memberOf(companyId, reporterId)
    const inRowsAudience = (row: RecordRow, userId: string) => { const m = memberOf(companyId, userId); return m !== null && inAudience(row.audience, m) }
    const reporterReads = (row: RecordRow) => !!reporter && recordReader(reporter, handle.scopes.listWithRules(), deps.concerned).record(row)
    const eligible: RecordRow[] = []
    for (const id of handle.inbox.interactionsOf(msg.channel, msg.channel === 'email' ? withOurNumbers(handle, msg.references ?? []) : msg.references ?? [])) {
      const row = handle.records.byIds([id])[0]
      if (!row || row.removedAt !== null || row.type !== 'interaction') continue
      if (departmentOnly && row.personalOwner !== null) continue
      // Someone's own interaction takes the other side's message only when it reached its owner
      // (a reply that went to another member alone is not the owner's to hear of).
      if (!outgoing && row.personalOwner !== null && !reporterAndRecipients.has(row.personalOwner)) continue
      // A members-only one only when it reached someone on its list (never as if it were the company's).
      if (row.members !== null && ![...reporterAndRecipients].some(u => onList(row, u))) continue
      // One with an audience (records.md "Audiences") likewise: only when it reached someone in it.
      if (row.audience !== null && ![...reporterAndRecipients].some(u => inRowsAudience(row, u))) continue
      // The reporter's own message (their Sent mail, their own chat message) touches only a record
      // they read: another member's sent mail never moves someone else's records. Nothing is kept,
      // so the copy that reached the owner (their inbox) is still taken when it comes.
      // One exception: a member's own sent reply that went to the record's owner (To / CC of their
      // Sent mail — they did send it to her) counts in her own thread (owner FB #19).
      if (outgoing && !reporterReads(row) && !(row.personalOwner !== null && recipients.has(row.personalOwner))) continue
      eligible.push(row)
    }
    // Its references may name more than one 来た連絡 it may join (a thread that split): then none is sure to be the one it
    // answers. Only those counted: one it may not join is as unknown (its existence never changes the outcome).
    if (eligible.length > 0) {
      continueThread(companyId, handle, eligible[0], msg, outgoing, reporterId, [...reporterAndRecipients], { matched: eligible.length, pointerOnly: false }, sentWith)
      return 'continued'
    }
    // A member's plain (unthreaded) message in a chat DM answers the latest message they got there
    // within DM_REPLY_WINDOW_MS (Slack DMs are seldom threaded).
    if (outgoing && msg.channel === 'chat' && (msg.references ?? []).length === 0) {
      const dm = dmChannelOf(msg.messageId)
      const since = new Date(Date.parse(msg.occurredAt) - DM_REPLY_WINDOW_MS).toISOString()
      const last = dm ? handle.inbox.latestIncoming('chat', `${dm}:`, since, msg.occurredAt) : null
      const row = last ? handle.records.byIds([last.interactionId])[0] : undefined
      if (row && row.removedAt === null && row.type === 'interaction' && (row.personalOwner === null || row.personalOwner === reporterId)
        && (row.members === null || onList(row, reporterId)) && inRowsAudience(row, reporterId)) {
        continueThread(companyId, handle, row, msg, outgoing, reporterId, [...reporterAndRecipients], undefined, sentWith)
        return 'continued'
      }
    }
    // Her own message with no reference ACB knows, in the thread of a 来た連絡 of her own (a Slack thread whose root
    // never came in, a new mail in the same Gmail conversation): matched by its thread pointer, only after what came in.
    if (outgoing && !departmentOnly && msg.threadRef) {
      const rows = ownThreadOf(handle, msg, reporterId)
      if (rows.length === 1 && continueThread(companyId, handle, rows[0], msg, outgoing, reporterId, [...reporterAndRecipients], { matched: 1, pointerOnly: true }, sentWith)) return 'continued'
    }
    // What the company sends is not intake (a sent mail's receipt is the mail service's).
    if (outgoing) return 'skipped'

    const decision = routeIncoming(settings, {
      from, to, cc, reporterId, bulk: msg.bulk === true, automated: msg.automated === true, spam: msg.spam === true,
      // 社内どうし is mail's rule: a colleague's Slack DM or mention to the member is what chat intake is for.
      internalDomains: msg.channel === 'email' ? companyDomains(settings, members.map(m => m.email)) : [],
    })
    if (decision.kind === 'skip') return 'skipped'
    // The one it came to takes nothing in (「画面に出す物」) — also when another member's mailbox brought it.
    if (decision.kind === 'member' && (departmentOnly || !takesFor(companyId, decision.owner))) return 'skipped'

    const title = oneLine(msg.subject ?? '', INBOX_LIMITS.title) || SUBJECT_NONE
    const owner = decision.kind === 'member' ? memberOf(companyId, decision.owner) : null
    if (decision.kind === 'member' && !owner) return 'skipped'
    // One flow, one card (thread-tidy.ts): her own card of the same thread / DM / conversation, still in front of her,
    // takes the newer message (its history keeps the earlier ones) instead of a second card.
    if (owner && decision.kind === 'member' && decision.state === 'received' && !departmentOnly) {
      const into = foldInto(handle, msg, owner.userId, reporterId)
      if (into) {
        const cur = fieldsOf(handle, into.id)
        logFailure('flow joined', deps.writer.transition(companyId, {
          recordId: into.id, action: INBOX_ACTIONS.flowJoined, expectedVersion: cur.version, to: null,
          actor: INBOX_ACTOR, note: THREAD_TIDY_WORDS.joined, quiet: true,
        }))
        continueThread(companyId, handle, into, msg, false, reporterId, [...reporterAndRecipients])
        return 'continued'
      }
    }
    const fields: Record<string, LedgerValue> = {
      occurred_at: msg.occurredAt,
      channel: msg.channel === 'email' ? 'email' : 'chat',
      // Chat: the sender's name only (the app shows 「<name> から」; a Slack user id says nothing to a member).
      counterpart_text: msg.channel === 'chat'
        ? oneLine(msg.from.name ?? '', 200) || null
        : oneLine(msg.from.name ? `${msg.from.name} <${from.address ?? ''}>` : from.address ?? '', 200) || null,
      source_ref: msg.sourceRef,
      message_id: msg.messageId.slice(0, 500),
      thread_ref: msg.threadRef ?? null,
      from_address: (from.address ?? '').slice(0, 320) || null,
      to_addresses: addressList(to),
      cc_addresses: addressList(cc),
      intake_reason: decision.reason,
    }
    if (owner) { fields.assignee = owner.userId; fields.next_actor = owner.userId }
    const state = decision.kind === 'member' ? decision.state : 'unclaimed'
    const made = deps.writer.create(companyId, {
      type: 'interaction', title,
      ...(owner ? { personalOwner: owner.userId } : { folder: decision.kind === 'department' ? decision.folder : null }),
      fields,
      links: owner ? { counterpart: counterpartOf(owner, from.address) } : {},
      actor: INBOX_ACTOR,
      state,
      // 「届いた」 is the AI's turn and 「やることにしなかった」 nobody's: no notice. 確認待ち tells its owner (`intake_unsure`).
      quiet: state !== 'unsure',
    })
    if (!made.ok) { logFailure('interaction', made); return 'skipped' }
    handle.inbox.insertMessage({
      channel: msg.channel, messageId: msg.messageId, interactionId: made.record.id, direction: 'in', occurredAt: msg.occurredAt, seenAt: clock.now(),
      sourceRef: msg.sourceRef, reporterId, fromDigest: writerOf(msg, false), automatic: byItself(msg),
    })
    return 'created'
  }

  /**
   * We sent first and wait for their answer (outbound-mail.md "Waiting for their answer"): our own
   * message joins the interaction the mail service recorded for it (its id is what their reply
   * references), and a 返事のお願い starts in 返事待ち until `waitUntil` for the sender — placed like
   * the interaction, linked to it, its まとまり, the 相手 (the interaction's, else 名寄せ of `to`) and
   * the task the mail came from. From here the machinery is the usual one: their reply → `checking`,
   * silence past `waitUntil` → the clock's follow-up (B5). Never throws; null when nothing was made.
   */
  function awaitOwnMessage(input: OwnMessageAwaiting): string | null {
    const { companyId, userId } = input
    const handle = handleOf(companyId)
    if (!handle.records.settings().enabled) return null
    if (!featureOn(companyId)) return null
    const member = memberOf(companyId, userId)
    if (!member) return null
    const interaction = handle.records.byIds([input.interactionId])[0]
    if (!interaction || interaction.removedAt !== null || interaction.type !== 'interaction') return null
    if (handle.inbox.message(input.channel, input.messageId)) return null
    handle.inbox.insertMessage({
      channel: input.channel, messageId: input.messageId, interactionId: interaction.id, direction: 'out', occurredAt: input.occurredAt, seenAt: clock.now(),
      sourceRef: input.sourceRef, reporterId: userId,
    })
    const links = handle.records.linksFrom([interaction.id])
    const linked = (name: string) => links.filter(l => l.name === name && l.targetId).map(l => l.targetId as string).slice(0, 1)
    const counterpart = linked('counterpart').length > 0 ? linked('counterpart') : counterpartOf(member, input.to)
    // The task only when the sender reads it (the mail service checked; checked again here).
    const task = input.taskId ? readable(member, input.taskId, 'task') : null
    const made = deps.writer.create(companyId, {
      type: 'reply_request', title: oneLine(input.title, INBOX_LIMITS.title) || SUBJECT_NONE,
      ...placeOfRow(interaction),
      fields: {
        assignee: userId, occurred_at: input.occurredAt, wait_until: input.waitUntil,
        waiting_on: oneLine(input.waitingOn, 200) || null, end_condition: AWAITED_END_CONDITION,
      },
      links: { interaction: [interaction.id], counterpart, bundle: linked('bundle'), ...(task ? { task: [task.row.id] } : {}) },
      actor: { id: userId, kind: 'human', source: null }, state: 'waiting_reply',
      // The sender chose it on the send screen: nobody else's turn, nothing to tell.
      quiet: true,
    })
    if (!made.ok) { logFailure('awaited reply request', made); return null }
    return made.record.id
  }

  /**
   * A reply ACB sent for her (`ReplySent`), with the meeting time its AI chose when the sent version carried one: received
   * as any reply of hers; the time is used only if this message counts as her answer and her AI would be asked for the
   * time (`afterOwnReply`).
   */
  function receiveOwnReply(companyId: string, reporterId: string, raw: IncomingMessage, schedule: DraftSchedule | null): IntakeOutcome {
    const outcome = receive(companyId, reporterId, raw, false, schedule)
    if (outcome === 'duplicate' && schedule) afterSeenFirst(companyId, reporterId, raw, schedule)
    return outcome
  }

  return {
    receive, receiveOwnReply, awaitOwnMessage,
  }
}

export type InboxIntake = ReturnType<typeof createInboxIntake>
