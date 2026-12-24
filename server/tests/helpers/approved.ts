/**
 * Approved content for tests that call a sender's adapter directly (Gmail, Slack): the adapters take only a mail or a
 * reply the gate made (`src/services/approved-content.ts`), so these make one through the gate itself, over one fixed
 * version held in memory — never a cast.
 */
import { createHash } from 'node:crypto'
import type { FixedPayloadRepository, FixedPayloadRow } from '../../src/ports/fixed-payloads'
import { approveShown, chatReplyToSend, mailToSend, type ChatReplyToSend, type MailToSend } from '../../src/services/approved-content'
import { createFixedPayloads } from '../../src/services/fixed-payloads'
import { chatStartCanonical } from '../../shared/core/mail'

/** The real fixed-content service over an in-memory repository (the gate reads versions only through `createFixedPayloads`). */
export function memoryFixedPayloads() {
  const rows: FixedPayloadRow[] = []
  const repo: FixedPayloadRepository = {
    insert(r) {
      if (rows.some(x => x.ownerKind === r.ownerKind && x.ownerId === r.ownerId && x.version === r.version)) return false
      rows.push({ ...r, bodyDeletedAt: null })
      return true
    },
    latest: (kind, id) => rows.filter(r => r.ownerKind === kind && r.ownerId === id).sort((a, b) => b.version - a.version)[0] ?? null,
    at: (kind, id, version) => rows.find(r => r.ownerKind === kind && r.ownerId === id && r.version === version) ?? null,
    latestOf: () => [],
    clearBodies(kind, ids, at) {
      let n = 0
      for (const r of rows) if (r.ownerKind === kind && ids.includes(r.ownerId)) { r.canonical = null; r.bodyDeletedAt = at; n++ }
      return n
    },
  }
  return createFixedPayloads({ companyData: { forCompany: () => ({ fixedPayloads: repo }) } as never, clock: { now: () => '2026-12-18T00:00:00Z', nowMs: () => 0 } })
}

let owners = 0
function approvedOf(companyId: string, canonical: string) {
  const fixed = memoryFixedPayloads()
  const owner = `o${++owners}`
  const v = fixed.fix(companyId, 'outbound_message', owner, canonical)!
  const r = approveShown(fixed, companyId, 'outbound_message', owner, v.hash)
  if (!r.ok) throw new Error('approved helper')
  return r.approved
}

/** A Slack reply as the gate builds it from approved content: this thread, this text. */
export function approvedReply(ref: { channelId: string; threadTs: string }, text: string, companyId = 'c1'): ChatReplyToSend {
  const r = chatReplyToSend(approvedOf(companyId, JSON.stringify({ from: 'a@example.com', thread: { channel: ref.channelId, ts: ref.threadTs }, body: text })))
  if (!r.ok) throw new Error('approved helper')
  return r.reply
}

const PDF = new TextEncoder().encode('%PDF-1.7\nhelper')
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

/** A mail as the gate builds it: a new mail, a reply into thread `threadId`, or one carrying a PDF (the upload way). */
export function approvedMail(how: { threadId?: string; upload?: boolean } = {}, companyId = 'co'): MailToSend {
  const content = {
    from: 'a@example.com', to: ['b@example.com'], cc: [], subject: '件名', body: '本文',
    ...(how.threadId ? { reply: { threadId: how.threadId, inReplyTo: '<m1@example.com>', references: ['<m1@example.com>'] } } : {}),
    ...(how.upload ? { attachments: [{ name: 'a.pdf', size: PDF.byteLength, sha256: sha(PDF) }] } : {}),
  }
  const r = mailToSend(approvedOf(companyId, JSON.stringify(content)), { date: new Date(0), messageId: () => '<acb.1@example.com>', fileBytes: () => PDF })
  if (!r.ok) throw new Error('approved helper')
  return r.mail
}

/** A first message to one person at the chat service as the gate builds it from approved content. */
export function approvedStart(person: string, text: string, companyId = 'c1'): ChatReplyToSend {
  const r = chatReplyToSend(approvedOf(companyId, chatStartCanonical({ from: 'a@example.com', to: { person, email: 'b@example.com', name: null }, body: text })))
  if (!r.ok) throw new Error('approved helper')
  return r.reply
}
