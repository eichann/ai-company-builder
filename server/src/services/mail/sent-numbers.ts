/**
 * The number (Message-ID) a mail ACB sent really has. ACB gives each mail its own (`ourMessageId`), but the mail service may
 * put another in its place, and their answer then references a number ACB never heard of: nobody would see that it came. So the
 * sent copy is read once, by the id the send answered, and its number is kept with the send (`outbound_sends.sent_number`).
 *
 * Never part of the send: it runs after the send is settled, throws nothing and changes only that column. A copy that could
 * not be read now is read again at the member's next poll, before what came in is looked at.
 */
import { emailDomain, MESSAGE_ID_RE } from '../../../shared/core/mail'
import type { CompanyData, CompanyDataSource } from '../../ports/company-data'
import type { Clock } from '../../ports/clock'
import type { MailReader } from '../../ports/mail'
import { logError, logId, logWarn } from '../../lib/error-log'

/** The number ACB gives a mail it sends. */
export const ourMessageId = (sendId: string, from: string): string => `<acb.${sendId.replace(/[^A-Za-z0-9.-]/g, '')}@${emailDomain(from)}>`

/** A send older than this is not asked about any more. */
export const SENT_NUMBER_LOOK_BACK_MS = 7 * 24 * 60 * 60 * 1000
/**
 * At most this many copies are read in one look (one request each). The poll looks at what came in right after, and an answer
 * to a mail still unread is not matched later: so this is above what a member sends while the service is away, not a page size.
 */
export const SENT_NUMBERS_PER_LOOK = 50
/** Kept for a copy that is gone or carries no usable number: not asked again. */
export const NO_SENT_NUMBER = ''
const SENDS_LISTED = 500

/** The references of a message that came in, with ACB's own number beside each one a mail service gave a mail of ours. */
export function withOurNumbers(handle: CompanyData, references: readonly string[]): string[] {
  if (references.length === 0) return []
  const ours = handle.outbound.sendsNumbered(references).map(s => ourMessageId(s.id, s.fromEmail))
  return [...new Set([...references, ...ours])]
}

export function createSentNumbers(deps: { companyData: CompanyDataSource; clock: Clock; reader?: Pick<MailReader, 'getMessage'> }) {
  /** One look per member at a time: two at once never ask for the same copy twice. */
  const looking = new Map<string, Promise<void>>()

  async function look(companyId: string, userId: string, reader: Pick<MailReader, 'getMessage'>): Promise<void> {
    const handle = deps.companyData.forCompany(companyId)
    const listed = handle.outbound.sendsWithoutNumber(userId, new Date(deps.clock.nowMs() - SENT_NUMBER_LOOK_BACK_MS).toISOString(), SENDS_LISTED)
    if (listed.length === 0) return
    // A chat message has no such number (`channel: slack` is the stored value of outbound_message).
    const chat = new Set(handle.records.states(listed.map(s => s.messageId)).filter(s => {
      try { return (JSON.parse(s.fields) as { channel?: unknown }).channel === 'slack' } catch { return true }
    }).map(s => s.recordId))
    for (const s of listed.filter(x => !chat.has(x.messageId)).slice(0, SENT_NUMBERS_PER_LOOK)) {
      const copy = await reader.getMessage(companyId, userId, s.providerMessageId)
      // Not allowed, or the service does not answer: the next look asks again.
      if (!copy.ok && copy.reason !== 'not-found') return
      const number = copy.ok ? copy.value.messageIdHeader : null
      const usable = number !== null && MESSAGE_ID_RE.test(number)
      handle.outbound.setSentNumber(s.id, usable ? number : NO_SENT_NUMBER)
      if (!usable) logWarn('outbound-mail', 'a sent mail has no number to know its answer by', { message: logId(s.messageId) })
    }
  }

  return {
    /** Reads the numbers of this member's sent mails that are not known yet. Never throws. */
    async read(companyId: string, userId: string): Promise<void> {
      const reader = deps.reader
      if (!reader) return
      const key = `${companyId}\n${userId}`
      // The look going on listed the sends before this one was asked for: after it, what it did not know of is read.
      for (let running = looking.get(key); running; running = looking.get(key)) await running
      const mine = look(companyId, userId, reader)
        .catch(err => { logError('outbound-mail', 'the number of a sent mail was not read', err) })
        .finally(() => { looking.delete(key) })
      looking.set(key, mine)
      return mine
    },
  }
}
