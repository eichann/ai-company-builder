/**
 * The inbox (来た連絡, stage 3 B2, `.claude/rules/inbox.md`): messages that
 * came in by mail or chat become `interaction` records, and the AI's
 * judgement of one becomes a `reply_request` (返事のお願い).
 *
 * Noticing is the server's job, judging the member's PC's:
 * - `receive` is the one entry point every core connector calls for one
 *   message (Slack from its events; Gmail through `poll`, which the server
 *   clock runs). It reads the core role (`mail` / `read`), never a service
 *   by name: a connector registers its `InboxSource` under its connector id.
 * - The routing rules are the company's intake settings
 *   (shared/core/intake-settings.ts `routeIncoming`): the To person's own
 *   record (持ち主だけ), CC told nothing, 確認待ち, the department's turn for a
 *   shared address, internal mail and newsletters left out.
 * - One interaction per thread per company: a message id is taken once, a
 *   message answering a known one joins its interaction; a reply from the
 *   other side moves a 返事待ち to the AI's check (`reply_arrived`), a reply
 *   from someone of the company ends it or has the AI check it (setting).
 * - No body is ever stored: pointers, ids, times, the subject and the
 *   addresses on the owner's own record.
 *
 * No leaks: an interaction or reply request is read through `recordReader`
 * (owner-only: its owner alone, admins included); a record the caller cannot
 * read gets exactly the missing record's answer. Lists answer only the
 * caller's own.
 *
 * The inbox is one service made of parts, each in its own file and changed for one reason: inbox-core.ts (what they all
 * read), inbox-intake.ts (a message comes in), inbox-own-reply.ts (after her own reply: its tasks and meeting time),
 * inbox-thread-tidy.ts (drafts the thread left behind; one flow, one card), inbox-triage.ts (the AI's turn and
 * 「返事が要る」), inbox-lists.ts (部署の番, やることにしなかった一覧), inbox-mailbox.ts (archived in the mailbox, both
 * ways), inbox-polling.ts (reading the mailboxes), inbox-settings.ts (the intake settings). This file only puts them
 * together.
 */
import { createInboxContext, type InboxDeps } from './inbox-core'
import { createInboxIntake } from './inbox-intake'
import { createInboxLists } from './inbox-lists'
import { createInboxMailbox } from './inbox-mailbox'
import { createInboxOwnReply } from './inbox-own-reply'
import { createInboxPolling } from './inbox-polling'
import { createInboxSettings } from './inbox-settings'
import { createInboxThreadTidy, REPLIED_ELSEWHERE_NOTE } from './inbox-thread-tidy'
import { createInboxTriage } from './inbox-triage'
import { threadPointerOf } from './threads'

export { INBOX_LIMITS, NOT_AI_TURN, type InboxDeps } from './inbox-core'
export { AWAITED_END_CONDITION, type OwnMessageAwaiting } from './inbox-intake'
export { NOT_UNCLAIMED } from './inbox-lists'
export { ARCHIVE_MESSAGES_MAX, archivedPartlyNote, archivedThereNote, LEFT_CHECK_MAX, leftInboxNote, unarchiveFailedNote } from './inbox-mailbox'
export { NEEDS_CHECK, NOT_FROM_THIS_REPLY, REPLIED_DONE, REPLY_NOTED } from './inbox-own-reply'
export { INBOX_NOT_CONNECTED, INBOX_POLL_OVERLAP_MS } from './inbox-polling'
export { INBOX_SETTINGS_FORBIDDEN } from './inbox-settings'
export { DRAFT_GONE, NOT_TIDIED } from './inbox-thread-tidy'
export {
  ALREADY_MADE, NEEDS_REPLY_NOTE, NOT_AI_NO_REPLY, PERSON_DECIDED, REPLY_NOT_PICKED_NOTE, SOURCE_GONE_CLOSED_NOTE, SOURCE_GONE_NOTE,
  SOURCE_GONE_REASONS,
} from './inbox-triage'

export function createInboxService(deps: InboxDeps) {
  const ctx = createInboxContext(deps)
  const { handleOf, settingsOf } = ctx
  const tidy = createInboxThreadTidy(ctx)
  const { discardDrafts, restoreDrafts } = tidy
  const ownReply = createInboxOwnReply(ctx)
  const intake = createInboxIntake(ctx, { afterOwnReply: ownReply.afterOwnReply, afterSeenFirst: ownReply.afterSeenFirst, tidyDrafts: tidy.tidyDrafts, foldInto: tidy.foldInto })
  const { receive, receiveOwnReply, awaitOwnMessage } = intake
  const mailbox = createInboxMailbox(ctx)
  const { mailboxFollowUp } = mailbox
  const polling = createInboxPolling(ctx, intake, mailbox)
  const settings = createInboxSettings(ctx)
  const triage = createInboxTriage(ctx, ownReply)
  const lists = createInboxLists(ctx)

  return {
    settingsOf,
    internalDomains: settings.internalDomains,
    insideAddress: settings.insideAddress,
    registerSource: polling.registerSource,
    readSentNumbers: polling.readSentNumbers,
    receive,
    receiveOwnReply,
    awaitOwnMessage,
    replyTimeWouldBePut: ownReply.replyTimeWouldBePut,

    /**
     * The engine wrote an action (composition.ts `afterAct`): the person's 「もう返した」 (a reply ACB
     * cannot see) drops every reply draft for that 返事のお願い, as a reply seen in the thread does.
     */
    afterAct(companyId: string, change: { type: string; entry: { recordId: string; action: string; actorId: string; actorKind: string; fromState: string | null; toState: string | null; reversesVersion?: number | null; askedBy?: string | null } }): void {
      // A close by the mailbox's owner archives the mail there too, when they allowed it (2026-11-05).
      try { mailboxFollowUp(companyId, change) } catch { /* the action stands */ }
      if (change.type !== 'reply_request') return
      // 「もう返した」 taken back (［取り消す］, the person's or after their AI's): the drafts it discarded come back.
      if (change.entry.action === 'undo') {
        const handle = handleOf(companyId)
        const reversed = handle.records.ledger(change.entry.recordId).find(e => e.version === change.entry.reversesVersion)
        if (reversed?.action === 'replied_elsewhere') restoreDrafts(companyId, handle, change.entry.recordId, reversed.at)
        return
      }
      if (change.entry.action !== 'replied_elsewhere') return
      discardDrafts(companyId, handleOf(companyId), change.entry.recordId, REPLIED_ELSEWHERE_NOTE, true)
    },

    whenIdle: mailbox.whenIdle,
    connect: polling.connect,
    poll: polling.poll,
    pollCompany: polling.pollCompany,
    status: polling.status,
    backfill: polling.backfill,
    setAside: lists.setAside,
    department: lists.department,
    claim: lists.claim,
    item: triage.item,
    judge: triage.judge,
    drafted: triage.drafted,
    /** The mail service's own id of the mail a message came as; null for a chat. */
    mailAt(sourceRef: string): string | null {
      const at = threadPointerOf({ source_ref: sourceRef })
      return at?.kind === 'mail' ? at.messageId : null
    },
    afterFailedTriage: triage.afterFailedTriage,
    settleStuck: triage.settleStuck,
    needsReply: triage.needsReply,
    restoreDraft: tidy.restoreDraft,
    replyCheck: ownReply.replyCheck,
    view: settings.view,
    update: settings.update,
  }
}

export type InboxService = ReturnType<typeof createInboxService>
