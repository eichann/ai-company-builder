/**
 * The door's mail tools for one call (design 「共通の口」 12/22 §4-2; ToolsOf `mail`): the member's own mail with the
 * counterparts of one record they read now — never the whole mailbox.
 *
 * - The addresses come from the record's counterparts as the record's own source gives them (`contactsOf`, the same
 *   one outbound mail's recipients use), read now. None → nothing is read (an empty filter would be the whole mailbox).
 * - A list asks the reader with those addresses, received and sent alike, and the door checks every message again
 *   (From, To or Cc among them): the reader's filter is a provider query, not the door's word.
 * - A thread has no filter at the reader: only its messages with the addresses in From, To or Cc are handed out.
 * - The cursor is the door's (the record, the addresses and the time it was asked for, and each list's page token):
 *   another record's or another address set's cursor is refused.
 * - After the reads (awaits), before anything leaves: the record's counterparts right (`still`) and the caller
 *   (`stillNow`: the token, the member) asked again. Nothing is stored, nothing of a message is logged.
 */
import { normalizeEmail } from '../../../shared/core/mail'
import { hashCanonical } from '../../lib/content-hash'
import type { DoorMailAddress, DoorMailMessage, DoorMailSummary } from '../../../shared/types/door-mail'
import type { MailAddress, MailAddressFilter, MailReader, MailReadFailure, MailSummary } from '../../ports/mail'
import { ok, refuse, refused, type MailReadTools, type Outcome } from './operation'

/** Whoever the call runs as. */
type Person = { companyId: string; userId: string }

/** The counterparts of a record the member reads, from its own source; `still`: the same right, asked again later. */
export type RecordContacts = { ok: true; contacts: ReadonlyArray<{ email: string | null }>; still: () => boolean } | { ok: false; reason: string }

export interface MailToolsDeps<M extends Person = Person> {
  /** メールを読む (the role, resolved per company): the member's own mailbox with their own permission. */
  reader: MailReader
  /** The record's counterparts (services/plugins/plugin-import.ts `recordContacts`), read now as the member. */
  contactsOf(member: M, recordId: string): Promise<RecordContacts>
  nowMs(): number
}

/** At most this many messages per list and page. */
export const MAIL_PAGE_MAX = 25
/** The most counterparts' addresses one call reads with. */
const MAX_ADDRESSES = 20
const DAY_MS = 24 * 60 * 60 * 1000

export const MAIL_NO_COUNTERPART = { error: 'この記録には、メールの相手のアドレスがありません。相手を登録してから、もう一度試してください', code: 'MAIL_NO_COUNTERPART' }
export const MAIL_READ_OFF = { error: 'メールを読む許可が、まだ無いか、オフになっています。設定でメールを読むことを許可してください', code: 'MAIL_READ_OFF' }
export const MAIL_READ_STOPPED = { error: 'この会社では、いまメールを読めません。管理者に相談してください', code: 'MAIL_READ_STOPPED' }
export const MAIL_UNAVAILABLE = { error: 'メールの相手先が混み合っています。少し待ってから、もう一度試してください', code: 'MAIL_UNAVAILABLE' }

function failure(reason: MailReadFailure) {
  if (reason === 'not-connected' || reason === 'turned-off') return refuse('forbidden', MAIL_READ_OFF.error, { code: MAIL_READ_OFF.code })
  if (reason === 'stopped' || reason === 'choice-needed') return refuse('forbidden', MAIL_READ_STOPPED.error, { code: MAIL_READ_STOPPED.code })
  if (reason === 'unavailable') return refuse('unavailable', MAIL_UNAVAILABLE.error, { code: MAIL_UNAVAILABLE.code })
  return refused()
}

/** Every address of a message (From, To, Cc), normalized. */
const addressesOf = (m: Pick<MailSummary, 'from' | 'to' | 'cc'>) =>
  [...(m.from ? [m.from] : []), ...m.to, ...m.cc].map(a => normalizeEmail(a.email)).filter((e): e is string => e !== null)
const view = (a: MailAddress): DoorMailAddress => ({ email: a.email, name: a.name })
const mailSummaryOf = (m: MailSummary, direction: DoorMailSummary['direction']): DoorMailSummary => ({
  id: m.id, threadId: m.threadId, direction, from: m.from ? view(m.from) : null, to: m.to.map(view), cc: m.cc.map(view), subject: m.subject, receivedAt: m.receivedAt,
})

/** The cursor: which record and addresses it is for, from when, and each list's next page (null: that list is done). */
interface Cursor { r: string; a: string; t: number; inbox: string | null; sent: string | null }
const encode = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString('base64url')
function decode(raw: string): Cursor | null {
  try {
    const c = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<Cursor>
    const page = (v: unknown) => v === null || (typeof v === 'string' && v.length > 0 && v.length <= 500)
    return typeof c.r === 'string' && typeof c.a === 'string' && typeof c.t === 'number' && Number.isFinite(c.t) && page(c.inbox) && page(c.sent) ? c as Cursor : null
  } catch { return null }
}
const keyOf = (addresses: readonly string[]) => hashCanonical([...addresses].sort().join('\n')).slice(7, 39)

export function createMailTools<M extends Person>(deps: MailToolsDeps<M>, member: M, stillNow: () => boolean): MailReadTools {
  /** The record's counterparts' addresses now, never empty; or the refusal. */
  async function counterparts(recordId: string): Promise<{ addresses: MailAddressFilter; set: ReadonlySet<string>; still: () => boolean } | ReturnType<typeof refuse>> {
    const r = await deps.contactsOf(member, recordId)
    if (!r.ok) return refused()
    const unique = [...new Set(r.contacts.map(c => normalizeEmail(c.email)).filter((e): e is string => e !== null))].slice(0, MAX_ADDRESSES)
    if (unique.length === 0) return refuse('bad-request', MAIL_NO_COUNTERPART.error, { code: MAIL_NO_COUNTERPART.code })
    const [first, ...rest] = unique
    return { addresses: [first, ...rest], set: new Set(unique), still: r.still }
  }
  /** After an await, before anything leaves: the record's counterparts right and the caller, asked again. */
  const holds = (still: () => boolean) => still() && stillNow()

  return {
    async messages({ recordId, days, cursor }): Promise<Outcome<{ messages: DoorMailSummary[]; cursor: string | null }>> {
      const c = await counterparts(recordId)
      if (!('addresses' in c)) return c
      const key = keyOf(c.addresses)
      const prior = cursor === undefined ? null : decode(cursor)
      if (cursor !== undefined && (!prior || prior.r !== recordId || prior.a !== key)) return refused()
      const afterMs = prior?.t ?? deps.nowMs() - days * DAY_MS
      const lists = [['inbox', prior ? prior.inbox : undefined], ['sent', prior ? prior.sent : undefined]] as const
      const next: { inbox: string | null; sent: string | null } = { inbox: null, sent: null }
      const found = new Map<string, DoorMailSummary>()
      for (const [label, page] of lists) {
        if (page === null) continue // that list was read to its end
        const r = await deps.reader.listMessages(member.companyId, member.userId, { afterMs, withAddresses: c.addresses, max: MAIL_PAGE_MAX, label, ...(page ? { pageToken: page } : {}) })
        if (!r.ok) return failure(r.reason)
        next[label] = r.value.nextPageToken
        for (const m of r.value.messages) {
          // The door's own check: a message without the counterparts is not handed out, whatever the reader answered.
          if (!found.has(m.id) && addressesOf(m).some(a => c.set.has(a))) found.set(m.id, mailSummaryOf(m, label === 'sent' ? 'sent' : 'received'))
        }
      }
      if (!holds(c.still)) return refused()
      const messages = [...found.values()].sort((a, b) => (b.receivedAt ?? '').localeCompare(a.receivedAt ?? ''))
      const more = next.inbox !== null || next.sent !== null
      return ok({ messages, cursor: more ? encode({ r: recordId, a: key, t: afterMs, ...next }) : null })
    },

    async thread({ recordId, threadId }) {
      const c = await counterparts(recordId)
      if (!('addresses' in c)) return c
      const r = await deps.reader.getThread(member.companyId, member.userId, threadId)
      if (!r.ok) return failure(r.reason)
      if (!holds(c.still)) return refused()
      const own = r.value.messages.filter(m => addressesOf(m).some(a => c.set.has(a)))
      if (own.length === 0) return refused()
      const messages: DoorMailMessage[] = own.map(m => ({
        // From a counterpart: received; otherwise the member's side wrote it (their own mailbox, their own thread).
        ...mailSummaryOf(m, m.from && c.set.has(normalizeEmail(m.from.email) ?? '') ? 'received' : 'sent'),
        text: m.text, truncated: m.truncated,
      }))
      return ok({ messages, more: r.value.more || own.length < r.value.messages.length })
    },
  }
}
