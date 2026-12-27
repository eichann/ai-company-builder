/**
 * The mail area's entry (メール・受信・返事: the inbox, who reads a mail, the mail we send, the reply's
 * look-up): the only names code outside services/mail/ may import. Everything else in this folder is
 * used only inside it (tests/unit/service-areas.test.ts); a name joins here only when another area or the
 * wiring needs it.
 */
export { ACB_SEND_WINDOW_AFTER_MS, ACB_SEND_WINDOW_BEFORE_MS, createAcbSends, sentByAcb } from './acb-sends'
export { createContactThreads } from './contact-threads'
export { createEntrustedReminders } from './entrusted-reminders'
export { createInboxService, type InboxDeps } from './inbox'
export { mailReadingOf, NARROWEST_MAIL_READING, type MailReadingDeps } from './mail-reading'
export { createMailVisibilityService } from './mail-visibility'
export { memberReads, seenWorkFrom } from './message-work'
export { ATTACHMENT_BODY_MAX, createOutboundMailService, type OutboundMailDeps, type ReplySent } from './outbound-mail'
export { createReplyContextService } from './reply-context'
export { createReplySchedules } from './reply-schedules'
export { ourMessageId } from './sent-numbers'
export { createThreadService, threadPointerOf } from './threads'
export { createWritingSamples } from './writing-samples'
