// これを外すと起きる事故：送ったメールへの返事の中身が、届いていない人にまで見える（#1270）
/**
 * Who reads a mail — the mail area's one copy of the judgement (outbound-mail.md "Who reads a sent mail"; the levels
 * themselves are `shared/core/mail-visibility.ts`). `recordReader` asks it through the concerned rule
 * (approval-access.ts `concernedReadingOf` hands every mail row here and keeps only the approval requests' own rule),
 * so a sent mail, its 「やりとり」 and the 返事のお願い made from it read the same on every road.
 *
 * - an outbound draft by its author alone (outbound-mail.md "Drafts and versions": 「Only the author sees … a draft」;
 *   review #7). Once a send of it started (`sending`, `sent`, `unknown` in the send ledger — even while its record still
 *   says `draft`, or after an unknown send's draft was discarded) or its record left `draft` / `discarded`, it is a
 *   **sent mail**, read by the company's setting (`mailReading`, at read time — a change applies to every mail already
 *   sent): its parties — the sender (`requested_by`) and every member whose ACB email is in To / CC of a version whose
 *   send started — read all of it; the others at its place all of it (A), only that it was sent (B, `stub`) or nothing (C);
 * - a sent mail's 「やりとり」 (`outbound_mails.receipt_id`) by `receiptReading`: exactly as its mail until their reply is
 *   on it (`inbox.receivedOn`); from then on in full only by a member a received message on it reached (`inbox.reachedOf`),
 *   and at most as a stub by everyone else — received mail is its recipients' alone; any other interaction as before (full);
 * - a 返事のお願い (`MAIL_DERIVED_TYPES`) made from a 「やりとり」 (its `interaction` link) exactly as that 「やりとり」; any
 *   other as before (full).
 *
 * The place is the caller's to ask (`recordReader` asks it first); this decides only within it.
 */
import { normalizeEmail } from '../../../shared/core/mail'
import { mailReading, receiptReading, type MailReading, type MailVisibility } from '../../../shared/core/mail-visibility'
import type { CompanyDataSource } from '../../ports/company-data'
import type { RecordAccessRow } from '../../ports/records'
import type { Member } from '../access'
import { MAIL_DERIVED_TYPES, MAIL_RECEIPT_TYPE } from '../record-access'

/** What the rule needs to read a sent mail (outbound-mail.md "Who reads a sent mail"). */
export interface MailReadingDeps {
  /** The company's setting now (no row: `MAIL_VISIBILITY_DEFAULT`). */
  visibility(companyId: string): MailVisibility
  /** The member's ACB email (how a member in To / CC is recognised), null when not known. */
  emailOf(userId: string): string | null
}

/** Without the setting's reader (a service built alone): the narrowest reading — a sent mail is its sender's alone. */
export const NARROWEST_MAIL_READING: MailReadingDeps = { visibility: () => 'parties', emailOf: () => null }

/** Rows read in one go when a page of candidates is primed (well under SQLite's bound on parameters). */
const PRIME_CHUNK = 500

/** For one member: how they read a mail row — all of it, only that it was sent, nothing, or `'other'` (not a mail). */
export interface MailCheck {
  readingOf(row: RecordAccessRow): MailReading | 'other'
  /** Before asking many rows (a page of candidates): reads the facts for all of them at once. */
  prime(rows: readonly RecordAccessRow[]): void
}

export function mailReadingOf(companyData: CompanyDataSource, mail: MailReadingDeps = NARROWEST_MAIL_READING): (member: Member) => MailCheck {
  return member => {
    const handle = companyData.forCompany(member.companyId)
    const records = handle.records
    const level = mail.visibility(member.companyId)
    let myEmail: string | null | undefined
    const emailOfMe = () => (myEmail === undefined ? (myEmail = normalizeEmail(mail.emailOf(member.userId))) : myEmail)
    /** Per mail: all of it, only that it was sent, or nothing. */
    const mails = new Map<string, MailReading>()
    /** Per interaction: the mail it is the receipt of, or null (not a receipt). */
    const receipts = new Map<string, string | null>()
    const decideMails = (ids: string[]): void => {
      for (let i = 0; i < ids.length; i += PRIME_CHUNK) {
        const chunk = ids.slice(i, i + PRIME_CHUNK)
        for (const id of chunk) mails.set(id, null)
        // A send that started (sent, sending, unknown) makes it a sent mail, whatever its record's state says — the
        // sends 「すでに〇〇さんが送りました」/「送ろうとしました」 name.
        const started = new Set(handle.outbound.withStartedSend(chunk))
        const sent: Array<{ id: string; by: unknown }> = []
        for (const f of records.stateFields(chunk, ['requested_by'])) {
          const isSent = started.has(f.recordId) || (f.state !== 'draft' && f.state !== 'discarded')
          if (!isSent) mails.set(f.recordId, f.values.requested_by === member.userId ? 'full' : null)
          else sent.push({ id: f.recordId, by: f.values.requested_by })
        }
        if (sent.length === 0) continue
        const me = emailOfMe()
        const inTo = new Set(me === null ? [] : handle.outbound.startedSendRecipients(sent.map(x => x.id))
          .filter(r => r.emails.some(e => normalizeEmail(e) === me)).map(r => r.messageId))
        for (const x of sent) mails.set(x.id, mailReading(level, x.by === member.userId || inTo.has(x.id)))
      }
    }
    /** Receipts a received message on them reached this member on: read in full whatever the setting. */
    const reached = new Set<string>()
    /** Receipts holding a received message: the AI wrote its title / reason from their words — at most a stub for others. */
    const received = new Set<string>()
    const decideReceipts = (ids: string[]): void => {
      for (let i = 0; i < ids.length; i += PRIME_CHUNK) {
        const chunk = ids.slice(i, i + PRIME_CHUNK)
        for (const id of chunk) receipts.set(id, null)
        const of = handle.outbound.receiptsOf(chunk)
        for (const r of of) receipts.set(r.receiptId, r.messageId)
        if (of.length > 0) {
          for (const id of handle.inbox.reachedOf(of.map(r => r.receiptId), member.userId)) reached.add(id)
          for (const id of handle.inbox.receivedOn(of.map(r => r.receiptId))) received.add(id)
        }
      }
      const of = [...new Set(ids.map(id => receipts.get(id)).filter((m): m is string => !!m && !mails.has(m)))]
      if (of.length > 0) decideMails(of)
    }
    /** `ownWork`: a 返事のお願い of this member's (its assignee) — theirs to finish, read as its mail whatever came in. */
    const readingOfReceipt = (id: string, ownWork = false): MailReading | 'other' => {
      if (!receipts.has(id)) decideReceipts([id])
      const of = receipts.get(id)
      if (!of) return 'other'
      return receiptReading(mails.get(of) ?? null, reached.has(id), received.has(id) && !ownWork)
    }
    /** Per 返事のお願い: the 「やりとり」 it was made from (its `interaction` link), or null. */
    const derivedFrom = new Map<string, string | null>()
    /** The 返事のお願い this member is the assignee of. */
    const ownDerived = new Set<string>()
    const decideDerived = (ids: string[]): void => {
      for (let i = 0; i < ids.length; i += PRIME_CHUNK) {
        const chunk = ids.slice(i, i + PRIME_CHUNK)
        for (const id of chunk) derivedFrom.set(id, null)
        for (const l of records.linksFrom(chunk)) if (l.name === MAIL_RECEIPT_TYPE && l.targetId && !derivedFrom.get(l.sourceId)) derivedFrom.set(l.sourceId, l.targetId)
        for (const f of records.stateFields(chunk, ['assignee'])) if (f.values.assignee === member.userId) ownDerived.add(f.recordId)
      }
      const from = [...new Set(ids.map(id => derivedFrom.get(id)).filter((m): m is string => !!m && !receipts.has(m)))]
      if (from.length > 0) decideReceipts(from)
    }
    return {
      readingOf: row => {
        if (row.type === 'outbound_message') {
          if (!mails.has(row.id)) decideMails([row.id])
          return mails.get(row.id) ?? null
        }
        if (row.type === MAIL_RECEIPT_TYPE) return readingOfReceipt(row.id)
        if (MAIL_DERIVED_TYPES.includes(row.type)) {
          if (!derivedFrom.has(row.id)) decideDerived([row.id])
          const from = derivedFrom.get(row.id)
          // Its assignee (the sender, whose 返事待ち it is) keeps it: their own AI reads the thread only with their own
          // mailbox, so nothing of a reply that did not reach them is written on it (Codex review of F01).
          return from ? readingOfReceipt(from, ownDerived.has(row.id)) : 'other'
        }
        return 'other'
      },
      prime: rows => {
        decideMails([...new Set(rows.filter(r => r.type === 'outbound_message' && !mails.has(r.id)).map(r => r.id))])
        decideReceipts([...new Set(rows.filter(r => r.type === MAIL_RECEIPT_TYPE && !receipts.has(r.id)).map(r => r.id))])
        decideDerived([...new Set(rows.filter(r => MAIL_DERIVED_TYPES.includes(r.type) && !derivedFrom.has(r.id)).map(r => r.id))])
      },
    }
  }
}
