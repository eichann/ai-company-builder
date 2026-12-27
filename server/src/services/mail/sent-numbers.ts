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
/** A copy the service does not have yet: asked for again until this long after the send, then taken as gone. */
export const SENT_COPY_SETTLES_MS = 10 * 60 * 1000
/** One unreadable copy is passed over; this many in a row is the service not answering: the look ends. */
const FAILURES_IN_A_ROW = 3
/** The poll waits this long for a look, then goes on: every member's mail and the clock's other work are behind it. */
export const SENT_NUMBERS_WAIT_MS = 20_000

/** The references of a message that came in, with ACB's own number beside each one a mail service gave a mail of ours. */
export function withOurNumbers(handle: CompanyData, references: readonly string[]): string[] {
  if (references.length === 0) return []
  const ours = handle.outbound.sendsNumbered(references).map(s => ourMessageId(s.id, s.fromEmail))
  return [...new Set([...references, ...ours])]
}

/**
 * The number on the member's own copy of a mail they sent (null: it carries none), by the id the send answered. Only the
 * number comes here, nothing else of the copy (composition/inbox.ts asks the mail service).
 */
export type SentMailNumber = (companyId: string, userId: string, providerMessageId: string) => Promise<
  | { ok: true; number: string | null }
  | { ok: false; reason: 'not-found' | 'unavailable' | 'not-connected' | 'turned-off' | 'stopped' | 'choice-needed' }>

export function createSentNumbers(deps: { companyData: CompanyDataSource; clock: Clock; numberOf?: SentMailNumber }) {
  /** One look per member at a time: two at once never ask for the same copy twice. */
  const looking = new Map<string, Promise<void>>()

  async function look(companyId: string, userId: string, numberOf: SentMailNumber): Promise<void> {
    const handle = deps.companyData.forCompany(companyId)
    const listed = handle.outbound.sendsWithoutNumber(userId, new Date(deps.clock.nowMs() - SENT_NUMBER_LOOK_BACK_MS).toISOString(), SENDS_LISTED)
    if (listed.length === 0) return
    // Only a mail has such a number (a record that names no channel is one).
    const mails = new Set(handle.records.states(listed.map(s => s.messageId)).filter(s => {
      try { return ((JSON.parse(s.fields) as { channel?: unknown }).channel ?? 'email') === 'email' } catch { return false }
    }).map(s => s.recordId))
    let failures = 0
    for (const s of listed.filter(x => mails.has(x.messageId)).slice(0, SENT_NUMBERS_PER_LOOK)) {
      const copy = await numberOf(companyId, userId, s.providerMessageId).catch(() => ({ ok: false as const, reason: 'unavailable' as const }))
      if (!copy.ok && copy.reason === 'unavailable') {
        // Not kept, so asked again by the next look.
        if (++failures >= FAILURES_IN_A_ROW) return
        continue
      }
      // Not allowed: no other copy is asked for either.
      if (!copy.ok && copy.reason !== 'not-found') return
      failures = 0
      if (!copy.ok && deps.clock.nowMs() - Date.parse(s.startedAt) < SENT_COPY_SETTLES_MS) continue
      const number = copy.ok ? copy.number : null
      const usable = number !== null && MESSAGE_ID_RE.test(number)
      handle.outbound.setSentNumber(s.id, usable ? number : NO_SENT_NUMBER)
      if (!usable) logWarn('outbound-mail', 'a sent mail has no number to know its answer by', { message: logId(s.messageId) })
    }
  }

  /** Reads the numbers of this member's sent mails that are not known yet. Never throws. */
  async function read(companyId: string, userId: string): Promise<void> {
    const { numberOf } = deps
    if (!numberOf) return
    const key = `${companyId}\n${userId}`
    // The look going on listed the sends before this one was asked for: after it, what it did not know of is read.
    for (let running = looking.get(key); running; running = looking.get(key)) await running
    const mine = look(companyId, userId, numberOf)
      .catch(err => { logError('outbound-mail', 'the number of a sent mail was not read', err) })
      .finally(() => { looking.delete(key) })
    looking.set(key, mine)
    return mine
  }

  return {
    read,

    /**
     * `read`, waited for only so long. A look that goes on past it is harmless: all it writes is the number of a send that
     * has none, whenever it comes.
     */
    async readBriefly(companyId: string, userId: string): Promise<void> {
      let timer: ReturnType<typeof setTimeout> | undefined
      const enough = new Promise<void>(resolve => { timer = setTimeout(resolve, SENT_NUMBERS_WAIT_MS) })
      try { await Promise.race([read(companyId, userId), enough]) } finally { clearTimeout(timer) }
    },
  }
}
