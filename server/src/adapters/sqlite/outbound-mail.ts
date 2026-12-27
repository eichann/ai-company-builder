/**
 * SQLite storage of outbound mail (ports/outbound-mail.ts), limited to one
 * company: every statement binds `company_id = ?` with the handle's id.
 */
import type { StoredDraftBasis } from '../../../shared/core/reply-context'
import type Database from 'better-sqlite3'
import type { SendOutcome } from '../../../shared/core/send-outcome'
import { attachmentRecordOf, isAttachmentOrigin, RECIPIENT_SOURCES, SHA256_HEX_RE, type MailAttachment, type RecipientSource } from '../../../shared/core/mail'
import type {
  OutboundAttachmentRow, OutboundMailRepository, OutboundMailRow, OutboundRecipientRow, OutboundSendOutcome, OutboundSendRow,
} from '../../ports/outbound-mail'

type MailRow = {
  message_id: string; author_id: string; from_email: string; minutes_id: string | null; deal_id: string | null
  created_at: string; finished_at: string | null; body_deleted_at: string | null; to_member: string | null
}
type VersionRow = { message_id: string; version: number; to_json: string; cc_json: string; attachments_json: string | null; basis_json: string | null; actor_kind: string; created_at: string }
type AttachmentRow = { message_id: string; sha256: string; name: string; size: number; bytes: Buffer | null; added_by: string; added_at: string; bytes_deleted_at: string | null }
type SendRow = {
  id: string; message_id: string; version: number; hash: string; by_user: string; started_at: string; outcome: string
  reason: string | null; provider_message_id: string | null; finished_at: string | null
  source_key: string | null; resend_reason: string | null
}
type TypedRow = { ref: string; email: string; name: string | null }

const MAIL_COLUMNS = 'message_id, author_id, from_email, minutes_id, deal_id, created_at, finished_at, body_deleted_at, to_member'
const SEND_COLUMNS = 'id, message_id, version, hash, by_user, started_at, outcome, reason, provider_message_id, finished_at, source_key, resend_reason'

const toMail = (r: MailRow): OutboundMailRow => ({
  messageId: r.message_id, authorId: r.author_id, fromEmail: r.from_email, meetingId: r.minutes_id, bundleId: r.deal_id,
  createdAt: r.created_at, finishedAt: r.finished_at, bodyDeletedAt: r.body_deleted_at, toMember: r.to_member,
})
const SOURCES: readonly string[] = RECIPIENT_SOURCES
function recipientsOf(text: string): OutboundRecipientRow[] {
  try {
    const v = JSON.parse(text) as unknown
    if (!Array.isArray(v)) return []
    return v.flatMap((x: unknown) => {
      const o = x as Record<string, unknown>
      return o && typeof o.ref === 'string' && typeof o.email === 'string' && SOURCES.includes(o.source as string)
        ? [{ ref: o.ref, email: o.email, name: typeof o.name === 'string' ? o.name : null, source: o.source as RecipientSource }]
        : []
    })
  } catch {
    return []
  }
}
/** A version's kept basis, or null (none, or not readable). */
function basisOf(text: string | null): StoredDraftBasis | null {
  if (text === null) return null
  try {
    const v = JSON.parse(text) as StoredDraftBasis
    return v && Array.isArray(v.sources) && Array.isArray(v.unconfirmed) && Array.isArray(v.leftOut) ? v : null
  } catch { return null }
}

function recordOf(v: unknown): Pick<MailAttachment, 'record'> {
  const record = attachmentRecordOf(v)
  const words = (v as { words?: unknown } | undefined)?.words
  return record ? { record: { ...record, words: typeof words === 'string' ? words : record.digest } } : {}
}

function attachmentsOf(text: string | null): MailAttachment[] {
  if (!text) return []
  try {
    const v = JSON.parse(text) as unknown
    if (!Array.isArray(v)) return []
    return v.flatMap((x: unknown) => {
      const o = x as Record<string, unknown>
      return o && typeof o.name === 'string' && typeof o.size === 'number' && typeof o.sha256 === 'string' && SHA256_HEX_RE.test(o.sha256)
        ? [{ name: o.name, size: o.size, sha256: o.sha256, ...(isAttachmentOrigin(o.origin) ? { origin: o.origin } : {}), ...recordOf(o.record) }]
        : []
    })
  } catch {
    return []
  }
}
const toSend = (r: SendRow): OutboundSendRow => ({
  id: r.id, messageId: r.message_id, version: r.version, hash: r.hash, by: r.by_user, startedAt: r.started_at,
  outcome: r.outcome as OutboundSendOutcome, reason: r.reason, providerMessageId: r.provider_message_id, finishedAt: r.finished_at,
  sourceKey: r.source_key, resendReason: r.resend_reason,
})


/** A send's outcome as `outbound_sends.outcome` spells it: 送れていない is `refused` when the provider said so. */
function storedOutcome(o: SendOutcome): Exclude<OutboundSendOutcome, 'sending'> {
  if (o.state !== 'not-sent') return o.state
  return o.confirmedBy === 'outside' ? 'refused' : 'not-sent'
}
export function sqliteOutboundMailRepository(conn: Database.Database, companyId: string): OutboundMailRepository {
  return {
    insertMail(row) {
      conn.prepare(`INSERT INTO outbound_mails (company_id, ${MAIL_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(companyId, row.messageId, row.authorId, row.fromEmail, row.meetingId, row.bundleId, row.createdAt, row.finishedAt, row.bodyDeletedAt, row.toMember ?? null)
    },
    mail(messageId) {
      const r = conn.prepare(`SELECT ${MAIL_COLUMNS} FROM outbound_mails WHERE company_id = ? AND message_id = ?`).get(companyId, messageId) as MailRow | undefined
      return r ? toMail(r) : null
    },
    setFinished(messageId, at) {
      conn.prepare('UPDATE outbound_mails SET finished_at = ? WHERE company_id = ? AND message_id = ?').run(at, companyId, messageId)
    },
    setBundle(messageId, bundleId) {
      conn.prepare('UPDATE outbound_mails SET deal_id = ? WHERE company_id = ? AND message_id = ? AND deal_id IS NULL').run(bundleId, companyId, messageId)
    },
    finishedBefore(before, limit) {
      return (conn.prepare(`SELECT ${MAIL_COLUMNS} FROM outbound_mails
        WHERE company_id = ? AND finished_at IS NOT NULL AND finished_at < ? AND body_deleted_at IS NULL
        ORDER BY finished_at, message_id LIMIT ?`).all(companyId, before, limit) as MailRow[]).map(toMail)
    },
    unfinishedWithBody(after, limit) {
      return (conn.prepare(`SELECT ${MAIL_COLUMNS} FROM outbound_mails
        WHERE company_id = ? AND finished_at IS NULL AND body_deleted_at IS NULL AND message_id > ?
        ORDER BY message_id LIMIT ?`).all(companyId, after, limit) as MailRow[]).map(toMail)
    },
    markBodyDeleted(messageId, at) {
      conn.prepare('UPDATE outbound_mails SET body_deleted_at = ? WHERE company_id = ? AND message_id = ? AND body_deleted_at IS NULL').run(at, companyId, messageId)
      // What the AI looked up goes with the body (its lines may hold what was left out).
      conn.prepare('UPDATE outbound_mail_versions SET basis_json = NULL WHERE company_id = ? AND message_id = ?').run(companyId, messageId)
    },

    insertVersion(row) {
      // A version without files keeps the column null (as every version made before attachments).
      const files = row.attachments && row.attachments.length > 0 ? JSON.stringify(row.attachments.map(a => ({ name: a.name, size: a.size, sha256: a.sha256, ...(a.origin ? { origin: a.origin } : {}), ...(a.record ? { record: a.record } : {}) }))) : null
      conn.prepare('INSERT INTO outbound_mail_versions (company_id, message_id, version, to_json, cc_json, attachments_json, basis_json, actor_kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(companyId, row.messageId, row.version, JSON.stringify(row.to), JSON.stringify(row.cc), files, row.basis ? JSON.stringify(row.basis) : null, row.actorKind, row.createdAt)
    },
    version(messageId, version) {
      const r = conn.prepare('SELECT message_id, version, to_json, cc_json, attachments_json, basis_json, actor_kind, created_at FROM outbound_mail_versions WHERE company_id = ? AND message_id = ? AND version = ?')
        .get(companyId, messageId, version) as VersionRow | undefined
      return r ? {
        messageId: r.message_id, version: r.version, to: recipientsOf(r.to_json), cc: recipientsOf(r.cc_json), attachments: attachmentsOf(r.attachments_json), basis: basisOf(r.basis_json),
        actorKind: r.actor_kind === 'ai' ? 'ai' : 'human', createdAt: r.created_at,
      } : null
    },

    putAttachment(row) {
      conn.prepare(`INSERT INTO outbound_mail_attachments (company_id, message_id, sha256, name, size, content_type, bytes, added_by, added_at, bytes_deleted_at)
        VALUES (?, ?, ?, ?, ?, 'application/pdf', ?, ?, ?, NULL)
        ON CONFLICT (company_id, message_id, sha256) DO UPDATE SET bytes = excluded.bytes, bytes_deleted_at = NULL WHERE outbound_mail_attachments.bytes IS NULL`)
        .run(companyId, row.messageId, row.sha256, row.name, row.size, Buffer.from(row.bytes), row.addedBy, row.addedAt)
    },
    attachment(messageId, sha256) {
      const r = conn.prepare('SELECT message_id, sha256, name, size, bytes, added_by, added_at, bytes_deleted_at FROM outbound_mail_attachments WHERE company_id = ? AND message_id = ? AND sha256 = ?')
        .get(companyId, messageId, sha256) as AttachmentRow | undefined
      return r ? {
        messageId: r.message_id, sha256: r.sha256, name: r.name, size: r.size, bytes: r.bytes ? new Uint8Array(r.bytes) : null,
        addedBy: r.added_by, addedAt: r.added_at, bytesDeletedAt: r.bytes_deleted_at,
      } satisfies OutboundAttachmentRow : null
    },
    deletedAttachmentBytes(messageId) {
      return (conn.prepare('SELECT sha256, bytes_deleted_at FROM outbound_mail_attachments WHERE company_id = ? AND message_id = ? AND bytes IS NULL ORDER BY sha256')
        .all(companyId, messageId) as Array<{ sha256: string; bytes_deleted_at: string | null }>).map(r => ({ sha256: r.sha256, deletedAt: r.bytes_deleted_at }))
    },
    deleteAttachmentBytes(messageId, at, keep = []) {
      return conn.prepare(`UPDATE outbound_mail_attachments SET bytes = NULL, bytes_deleted_at = ?
        WHERE company_id = ? AND message_id = ? AND bytes IS NOT NULL AND sha256 NOT IN (SELECT value FROM json_each(?))`)
        .run(at, companyId, messageId, JSON.stringify(keep)).changes
    },
    idleDraftsWithFiles(before, after, limit) {
      return (conn.prepare(`SELECT DISTINCT a.message_id FROM outbound_mail_attachments a
        JOIN outbound_mails m ON m.company_id = a.company_id AND m.message_id = a.message_id
        WHERE a.company_id = ? AND a.bytes IS NOT NULL AND m.finished_at IS NULL AND a.message_id > ?
          AND NOT EXISTS (SELECT 1 FROM outbound_mail_versions v
            WHERE v.company_id = a.company_id AND v.message_id = a.message_id AND v.created_at >= ?)
          AND NOT EXISTS (SELECT 1 FROM outbound_sends s
            WHERE s.company_id = a.company_id AND s.message_id = a.message_id AND s.outcome IN ('sending', 'unknown', 'sent'))
        ORDER BY a.message_id LIMIT ?`).all(companyId, after, before, limit) as Array<{ message_id: string }>).map(r => r.message_id)
    },

    typedRecipients(messageId) {
      return (conn.prepare('SELECT ref, email, name FROM outbound_typed_recipients WHERE company_id = ? AND message_id = ? ORDER BY added_at, ref')
        .all(companyId, messageId) as TypedRow[]).map(r => ({ ref: r.ref, email: r.email, name: r.name, source: 'typed' as const }))
    },
    addTypedRecipient(messageId, row, by, at) {
      conn.prepare('INSERT OR IGNORE INTO outbound_typed_recipients (company_id, message_id, ref, email, name, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(companyId, messageId, row.ref, row.email, row.name, by, at)
    },

    startSend(row) {
      return conn.transaction(() => {
        const busy = conn.prepare("SELECT 1 FROM outbound_sends WHERE company_id = ? AND message_id = ? AND outcome IN ('sending', 'unknown', 'sent') LIMIT 1")
          .get(companyId, row.messageId)
        if (busy) return false
        conn.prepare(`INSERT INTO outbound_sends (company_id, ${SEND_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, 'sending', NULL, NULL, NULL, ?, ?)`)
          .run(companyId, row.id, row.messageId, row.version, row.hash, row.by, row.startedAt, row.sourceKey ?? null, row.resendReason ?? null)
        return true
      })()
    },
    finishSend(id, outcome, reason, providerMessageId, at) {
      // The provider's answer settles a send; only the person settles one that is 分からない (resolveSend).
      if (outcome.confirmedBy === 'member') throw new Error('outbound sends: a send is finished by the provider\'s answer, not by the person')
      return conn.prepare("UPDATE outbound_sends SET outcome = ?, reason = ?, provider_message_id = ?, finished_at = ? WHERE company_id = ? AND id = ? AND outcome = 'sending'")
        .run(storedOutcome(outcome), reason, providerMessageId, at, companyId, id).changes > 0
    },
    sendsWithoutNumber(userId, since, limit) {
      return conn.prepare(`SELECT id, message_id AS messageId, provider_message_id AS providerMessageId, started_at AS startedAt FROM outbound_sends
        WHERE company_id = ? AND by_user = ? AND outcome = 'sent' AND provider_message_id IS NOT NULL AND sent_number IS NULL AND started_at >= ?
        ORDER BY started_at DESC, rowid DESC LIMIT ?`).all(companyId, userId, since, limit) as Array<{ id: string; messageId: string; providerMessageId: string; startedAt: string }>
    },
    setSentNumber(id, number) {
      conn.prepare('UPDATE outbound_sends SET sent_number = ? WHERE company_id = ? AND id = ? AND sent_number IS NULL').run(number, companyId, id)
    },
    sendsNumbered(numbers) {
      const asked = numbers.filter(n => n !== '')
      if (asked.length === 0) return []
      return conn.prepare(`SELECT s.id, m.from_email AS fromEmail FROM outbound_sends s
        JOIN outbound_mails m ON m.company_id = s.company_id AND m.message_id = s.message_id
        WHERE s.company_id = ? AND s.sent_number IN (SELECT value FROM json_each(?))`).all(companyId, JSON.stringify(asked)) as Array<{ id: string; fromEmail: string }>
    },
    send(id) {
      const r = conn.prepare(`SELECT ${SEND_COLUMNS} FROM outbound_sends WHERE company_id = ? AND id = ?`).get(companyId, id) as SendRow | undefined
      return r ? toSend(r) : null
    },
    lastSend(messageId) {
      const r = conn.prepare(`SELECT ${SEND_COLUMNS} FROM outbound_sends WHERE company_id = ? AND message_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1`)
        .get(companyId, messageId) as SendRow | undefined
      return r ? toSend(r) : null
    },
    sendingBefore(before, limit) {
      return (conn.prepare(`SELECT ${SEND_COLUMNS} FROM outbound_sends WHERE company_id = ? AND outcome = 'sending' AND started_at <= ?
        ORDER BY started_at, rowid LIMIT ?`).all(companyId, before, limit) as SendRow[]).map(toSend)
    },
    interruptSend(id, at) {
      return conn.prepare("UPDATE outbound_sends SET outcome = 'unknown', reason = 'interrupted', finished_at = ? WHERE company_id = ? AND id = ? AND outcome = 'sending'")
        .run(at, companyId, id).changes > 0
    },
    resolveSend(id, outcome, at) {
      if (outcome.confirmedBy !== 'member') throw new Error('outbound sends: only what the person said settles an unknown send')
      conn.prepare("UPDATE outbound_sends SET outcome = ?, reason = 'resolved-by-person', finished_at = ? WHERE company_id = ? AND id = ? AND outcome = 'unknown'")
        .run(storedOutcome(outcome), at, companyId, id)
    },
    sendsForSource(sourceKey) {
      return (conn.prepare(`SELECT ${SEND_COLUMNS} FROM outbound_sends WHERE company_id = ? AND source_key = ? AND outcome IN ('sending', 'sent', 'unknown')
        ORDER BY started_at, rowid LIMIT 50`).all(companyId, sourceKey) as SendRow[]).map(toSend)
    },
    withStartedSend(messageIds) {
      if (messageIds.length === 0) return []
      return (conn.prepare(`SELECT DISTINCT message_id FROM outbound_sends WHERE company_id = ? AND outcome IN ('sending', 'sent', 'unknown')
        AND message_id IN (SELECT value FROM json_each(?))`).all(companyId, JSON.stringify(messageIds)) as Array<{ message_id: string }>).map(r => r.message_id)
    },
    startedSendRecipients(messageIds) {
      if (messageIds.length === 0) return []
      const rows = conn.prepare(`SELECT DISTINCT v.message_id, v.to_json, v.cc_json FROM outbound_sends s
        JOIN outbound_mail_versions v ON v.company_id = s.company_id AND v.message_id = s.message_id AND v.version = s.version
        WHERE s.company_id = ? AND s.outcome IN ('sending', 'sent', 'unknown') AND s.message_id IN (SELECT value FROM json_each(?))`)
        .all(companyId, JSON.stringify(messageIds)) as Array<{ message_id: string; to_json: string; cc_json: string }>
      const out = new Map<string, Set<string>>()
      for (const r of rows) {
        const set = out.get(r.message_id) ?? new Set<string>()
        for (const x of [...recipientsOf(r.to_json), ...recipientsOf(r.cc_json)]) set.add(x.email)
        out.set(r.message_id, set)
      }
      return [...out].map(([messageId, emails]) => ({ messageId, emails: [...emails] }))
    },
    setReceipt(messageId, receiptId) {
      conn.prepare('UPDATE outbound_mails SET receipt_id = ? WHERE company_id = ? AND message_id = ?').run(receiptId, companyId, messageId)
    },
    receiptsOf(recordIds) {
      if (recordIds.length === 0) return []
      return (conn.prepare(`SELECT receipt_id, message_id FROM outbound_mails WHERE company_id = ? AND receipt_id IN (SELECT value FROM json_each(?))`)
        .all(companyId, JSON.stringify(recordIds)) as Array<{ receipt_id: string; message_id: string }>).map(r => ({ receiptId: r.receipt_id, messageId: r.message_id }))
    },
    sendsBy(userId, since, limit) {
      return (conn.prepare(`SELECT ${SEND_COLUMNS} FROM outbound_sends WHERE company_id = ? AND by_user = ? AND started_at >= ? AND outcome IN ('sending', 'sent', 'unknown')
        ORDER BY started_at, rowid LIMIT ?`).all(companyId, userId, since, limit) as SendRow[]).map(toSend)
    },
    sendsStartedSince(userId, since) {
      return (conn.prepare('SELECT COUNT(*) AS n FROM outbound_sends WHERE company_id = ? AND by_user = ? AND started_at >= ?')
        .get(companyId, userId, since) as { n: number }).n
    },
    sentDomains() {
      const rows = conn.prepare(`SELECT s.message_id, v.to_json, v.cc_json FROM outbound_sends s
        JOIN outbound_mail_versions v ON v.company_id = s.company_id AND v.message_id = s.message_id AND v.version = s.version
        WHERE s.company_id = ? AND s.outcome = 'sent'`).all(companyId) as Array<{ message_id: string; to_json: string; cc_json: string }>
      const out = new Map<string, Set<string>>()
      for (const r of rows) {
        const set = out.get(r.message_id) ?? new Set<string>()
        for (const x of [...recipientsOf(r.to_json), ...recipientsOf(r.cc_json)]) set.add(x.email.slice(x.email.lastIndexOf('@') + 1).toLowerCase())
        out.set(r.message_id, set)
      }
      return [...out].map(([messageId, domains]) => ({ messageId, domains: [...domains] }))
    },
  }
}
