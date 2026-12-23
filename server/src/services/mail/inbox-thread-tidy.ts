/**
 * One flow, one card (`shared/core/thread-tidy.ts`): reply drafts the thread left behind are put away or marked, put back
 * with ［戻す］ or when 「もう返した」 is taken back, and a new message of the other side joins the card it continues.
 */
import { INBOX_ACTIONS, INBOX_ACTOR } from '../../../shared/core/core-types'
import { dmChannelOf, draftFate, draftOfContact, flowKeyOfMessage, flowKeyOfRecord, foldTarget, markedStale, targetOf, tidiedAway, touchedByHand, THREAD_TIDY_WORDS, type FlowEvent, type FoldCandidate } from '../../../shared/core/thread-tidy'
import type { IncomingMessage, InboxDraftRestoreResult } from '../../../shared/types/inbox'
import type { CompanyData } from '../../ports/company-data'
import type { RecordRow } from '../../ports/records'
import { type Member, ok, refuse, type Outcome, VERSION_CONFLICT, THREAD_MATCH_MAX, isObject, fieldsOf, type InboxContext } from './inbox-core'

/** ［戻す］ on a draft that is no longer the one the flow put away (restored, changed or sent since). */
export const NOT_TIDIED = { error: 'この下書きは、もう片付けたときのままではありません。画面を読み直してください', code: 'NOT_TIDIED' }
/** ［戻す］ on a draft whose text is no longer kept. */
export const DRAFT_GONE = { error: 'この下書きの本文はもう残っていないため、戻せません', code: 'DRAFT_GONE' }

/** The note of the drafts 「もう返した」 discards: what `restoreDrafts` recognises them by. */
export const REPLIED_ELSEWHERE_NOTE = 'ほかの経路で返信済み（もう返した）'

export function createInboxThreadTidy(ctx: InboxContext) {
  const { deps, handleOf, notFound, disabled, featureOn, featureOff, readable, openWork, logFailure, incomingOf } = ctx
  /**
   * The 返事のお願い's prepared drafts still in 下書き — and, with `alsoThread`, every reply draft to its
   * 連絡 (the card's own, outbound-mail.md "Replies") — discarded: the reply went out elsewhere, so
   * none is offered to send a second time.
   */
  function discardDrafts(companyId: string, handle: CompanyData, replyRequestId: string, note: string, alsoThread = false): void {
    const links = handle.records.linksFrom([replyRequestId])
    const ids = new Set(links.filter(l => l.name === 'prepared' && l.targetId).map(l => l.targetId as string))
    const interactionId = links.find(l => l.name === 'interaction' && l.targetId)?.targetId
    if (alsoThread && interactionId) {
      for (const r of handle.records.candidates({ types: ['outbound_message'], link: { name: 'interaction', id: interactionId } }, 50)) ids.add(r.id)
    }
    // Only this 連絡's drafts (`draftOfContact`): a prepared link to another 連絡's draft never reaches it.
    const own = interactionId ? [...ids].filter(id => draftOfThisContact(handle, id, interactionId)) : []
    const started = new Set(handle.outbound.withStartedSend(own))
    for (const row of handle.records.byIds(own)) {
      if (row.type !== 'outbound_message' || row.removedAt !== null || started.has(row.id)) continue
      const cur = fieldsOf(handle, row.id)
      if (cur.state !== 'draft') continue
      logFailure('draft discarded', deps.writer.transition(companyId, {
        recordId: row.id, action: INBOX_ACTIONS.memberReplied, expectedVersion: cur.version, to: 'discarded',
        actor: INBOX_ACTOR, note, quiet: true,
      }))
    }
  }

  /**
   * 「もう返した」 undone (its entry, at `since`): the reply drafts that very action discarded come back to 下書き, so the
   * card offers them again — only a draft whose newest entry is still that discard (nothing changed it since) and whose
   * body is kept (never one finished by the mail service or cleared by retention). Nothing is sent: sending stays the
   * person's (records.md "The AI at the member's request").
   */
  function restoreDrafts(companyId: string, handle: CompanyData, replyRequestId: string, since: string): void {
    const links = handle.records.linksFrom([replyRequestId])
    const ids = new Set(links.filter(l => l.name === 'prepared' && l.targetId).map(l => l.targetId as string))
    const interactionId = links.find(l => l.name === 'interaction' && l.targetId)?.targetId
    if (interactionId) {
      for (const r of handle.records.candidates({ types: ['outbound_message'], link: { name: 'interaction', id: interactionId } }, 50)) ids.add(r.id)
    }
    for (const row of handle.records.byIds([...ids])) {
      if (row.type !== 'outbound_message' || row.removedAt !== null) continue
      const cur = fieldsOf(handle, row.id)
      if (cur.state !== 'discarded') continue
      const last = handle.records.ledger(row.id).at(-1)
      if (!last || last.action !== INBOX_ACTIONS.memberReplied || last.note !== REPLIED_ELSEWHERE_NOTE || last.at < since) continue
      const mail = handle.outbound.mail(row.id)
      if (!mail || mail.finishedAt !== null || mail.bodyDeletedAt !== null) continue
      logFailure('draft restored', deps.writer.transition(companyId, {
        recordId: row.id, action: INBOX_ACTIONS.draftRestored, expectedVersion: cur.version, to: 'draft',
        actor: INBOX_ACTOR, note: '「もう返した」を取り消したため、下書きに戻しました', quiet: true,
      }))
    }
  }

  /** Every reply draft of a 連絡: the card's own (its `interaction` link) and each 返事のお願い's prepared ones. */
  function draftIdsOf(handle: CompanyData, interactionId: string): string[] {
    const ids = new Set(handle.records.candidates({ types: ['outbound_message'], link: { name: 'interaction', id: interactionId } }, 50).map(r => r.id))
    for (const rr of handle.records.candidates({ types: ['reply_request'], link: { name: 'interaction', id: interactionId } }, 50)) {
      for (const l of handle.records.linksFrom([rr.id])) if (l.name === 'prepared' && l.targetId) ids.add(l.targetId)
    }
    return [...ids].filter(id => draftOfThisContact(handle, id, interactionId))
  }

  /** Is the draft one of this 連絡's (`draftOfContact`): asked of the draft itself, never through a capped list. */
  function draftOfThisContact(handle: CompanyData, draftId: string, interactionId: string): boolean {
    const own = handle.records.linksFrom([draftId]).filter(l => l.name === 'interaction' && l.targetId).map(l => l.targetId as string)
    if (own.length > 0) return draftOfContact(own, interactionId, false)
    const preparers = handle.records.linksTo([draftId]).filter(l => l.name === 'prepared').map(l => l.sourceId)
    const preparedHere = preparers.length > 0 && handle.records.linksFrom(preparers)
      .some(l => l.name === 'interaction' && l.targetId === interactionId)
    return draftOfContact(own, interactionId, preparedHere)
  }

  /**
   * The flow moved on (`shared/core/thread-tidy.ts`): each reply draft of this 連絡 still in 下書き is judged once — put
   * away as out of date (`draft_tidied`, its author's ［戻す］ brings it back), or, a draft a person touched, kept with
   * the note 「古いかも」. Nothing with a send started is touched. Quiet: the card shows it when read.
   */
  function tidyDrafts(companyId: string, handle: CompanyData, interactionId: string, event: FlowEvent, messageId: string): void {
    // The message that moved the flow is never what an earlier draft answered.
    const incoming = incomingOf(handle, interactionId).filter(m => m.messageId !== messageId)
    const ids = draftIdsOf(handle, interactionId)
    // Any send started (sending / sent / unknown), whatever the clock said when: never touched.
    const started = new Set(handle.outbound.withStartedSend(ids))
    for (const row of handle.records.byIds(ids)) {
      if (row.type !== 'outbound_message' || row.removedAt !== null) continue
      const cur = fieldsOf(handle, row.id)
      const ledger = handle.records.ledger(row.id)
      const madeAt = ledger[0]?.at ?? ''
      const fate = draftFate({
        state: cur.state, hasSend: started.has(row.id), touchedByHand: touchedByHand(ledger),
        targetAt: targetOf(incoming, madeAt), madeAt, authorId: handle.outbound.mail(row.id)?.authorId ?? null,
      }, event)
      if (fate === 'retire') {
        logFailure('draft tidied', deps.writer.transition(companyId, {
          recordId: row.id, action: INBOX_ACTIONS.draftTidied, expectedVersion: cur.version, to: 'discarded',
          actor: INBOX_ACTOR, note: THREAD_TIDY_WORDS.retired, quiet: true,
        }))
      } else if (fate === 'stale' && !markedStale(ledger, INBOX_ACTIONS.draftMaybeStale)) {
        logFailure('draft marked stale', deps.writer.transition(companyId, {
          recordId: row.id, action: INBOX_ACTIONS.draftMaybeStale, expectedVersion: cur.version, to: null,
          actor: INBOX_ACTOR, note: THREAD_TIDY_WORDS.stale, quiet: true,
        }))
      }
    }
  }

  /**
   * The card a new message of the other side joins in its flow (`foldTarget`), or null: the owner's own 来た連絡 of the
   * same Slack thread, Slack DM or mail conversation, read first by her own connector, still in front of her.
   */
  function foldInto(handle: CompanyData, msg: IncomingMessage, owner: string, reporterId: string): RecordRow | null {
    const key = flowKeyOfMessage(msg)
    if (key === null || owner !== reporterId) return null
    let ids: string[]
    const dm = msg.channel === 'chat' ? dmChannelOf(msg.messageId) : null
    if (dm) {
      // A DM: the card of the newest message that came in there (a DM is one conversation). Any time: two Slack messages
      // in the same millisecond, or one listed late, are judged by `foldTarget` against the card's newest.
      const last = handle.inbox.latestIncoming('chat', `${dm}:`, '', '~')
      ids = last ? [last.interactionId] : []
    } else {
      ids = handle.records.candidates({
        types: ['interaction'], fields: [{ name: 'thread_ref', values: [msg.threadRef ?? null] }, { name: 'assignee', values: [owner] }],
        notOwnerOnlyOfOthers: owner,
      }, THREAD_MATCH_MAX).map(r => r.id)
    }
    const rows = handle.records.byIds(ids).filter(r => r.type === 'interaction' && r.removedAt === null)
    const candidates: FoldCandidate[] = rows.map(row => {
      const cur = fieldsOf(handle, row.id)
      const messages = handle.inbox.messagesOf(row.id)
      const first = messages.find(x => x.sourceRef !== null && x.sourceRef === cur.fields.source_ref)
      const work = openWork(handle, row.id)
      return {
        id: row.id, flowKey: flowKeyOfRecord(cur.fields as { channel: unknown; message_id: unknown; thread_ref: unknown }),
        personalOwner: row.personalOwner, assignee: cur.fields.assignee, firstReporterId: first?.reporterId ?? null,
        state: cur.state, openWork: work.tasks + work.replies > 0,
        lastIncomingAt: messages.filter(x => x.direction === 'in').map(x => x.occurredAt).sort().at(-1) ?? null,
      }
    })
    const id = foldTarget(key, owner, reporterId, msg.occurredAt, candidates)
    return id ? rows.find(r => r.id === id) ?? null : null
  }

  return {
    discardDrafts, restoreDrafts, tidyDrafts, foldInto,
    /**
     * ［戻す］ on a reply draft the flow put away as out of date (`draft_tidied`, thread-tidy.ts): back to 下書き, as its
     * author. Only the author's own draft of this 連絡 (anyone else, another 連絡's, a missing one: the same 404), only
     * while that put-away is its newest entry at the version the card read, only with its body kept. Nothing is sent.
     */
    restoreDraft(member: Member, interactionId: string, draftId: string, body: unknown): Outcome<InboxDraftRestoreResult> {
      const handle = handleOf(member.companyId)
      if (!handle.records.settings().enabled) return disabled()
      if (!featureOn(member.companyId)) return featureOff()
      if (!readable(member, interactionId, 'interaction')) return notFound()
      const draft = readable(member, draftId, 'outbound_message')
      if (!draft || handle.outbound.mail(draftId)?.authorId !== member.userId || !draftOfThisContact(handle, draftId, interactionId)) return notFound()
      const expected = isObject(body) ? body.expectedVersion : undefined
      if (typeof expected !== 'number' || !Number.isInteger(expected)) return refuse('bad-request', 'expectedVersion が要ります', { code: 'BAD_REQUEST' })
      return deps.transactions.run((): Outcome<InboxDraftRestoreResult> => {
        const cur = fieldsOf(handle, draftId)
        if (cur.version !== expected) return refuse('conflict', VERSION_CONFLICT.error, { code: VERSION_CONFLICT.code, version: cur.version })
        if (cur.state !== 'discarded' || !tidiedAway(handle.records.ledger(draftId), INBOX_ACTIONS.draftTidied, INBOX_ACTOR.id)) {
          return refuse('conflict', NOT_TIDIED.error, { code: NOT_TIDIED.code, version: cur.version })
        }
        const mail = handle.outbound.mail(draftId)
        if (!mail || mail.finishedAt !== null || mail.bodyDeletedAt !== null) return refuse('conflict', DRAFT_GONE.error, { code: DRAFT_GONE.code })
        const r = deps.writer.transition(member.companyId, {
          recordId: draftId, action: INBOX_ACTIONS.draftTidyRestored, expectedVersion: cur.version, to: 'draft',
          actor: { id: member.userId, kind: 'human', source: null }, note: THREAD_TIDY_WORDS.restored, quiet: true,
        })
        if (!r.ok) return refuse('conflict', VERSION_CONFLICT.error, { code: VERSION_CONFLICT.code, version: cur.version })
        return ok({ draftId, state: 'draft', version: r.entry.version })
      })
    },
  }
}

export type InboxThreadTidy = ReturnType<typeof createInboxThreadTidy>
